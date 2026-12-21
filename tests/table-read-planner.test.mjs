// The Planner's Table read (Brad, 2026-12-21): frozen per-decision snapshots and checks sorted by kind, not verdict.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tableReadModel, CHECK_KINDS } from '../server/magic/table-read.mjs';
import { plannerAudit } from '../server/magic/planner-audit.mjs';
import { seatFacts, pressure, combatHits } from '../server/magic/table-view.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';

const seat = (name, life, power, extra = {}) => ({ name, life, out: false, hand: 5, creatures: power ? 1 : 0, power, ready_power: power,
  dealt_you_game: 0, dealt_you_last_round: 0, dealt_you_two_rounds: 0, ...extra });
const danger = { life: 15, incoming: 24, immediate: true, sustained: true, danger: true, rounds: 2, rate: 7.5,
  blockers: [{ id: 'p138', name: 'Centaur Vinecrasher', power: 1 }], byOpponent: [], lastRound: 5, sources: [] };
const snap = (over = {}) => ({
  turn: 6, pressure: danger, spends: ['p8'],
  seats: [seat('SaskiaMage2', 48, 9, { dealt_you_game: 20, dealt_you_two_rounds: 14 }), seat('RikuMage3', 40, 6, { dealt_you_two_rounds: 1 }), seat('OsgirMage1', -2, 0, { out: true })],
  read: {
    SaskiaMage2: { assessment: { threat: 'low', why: 'she is busy', turn: 6, seen: { life: 48, power: 9, out: 1 } }, intent: { intent: 'avoid', why: 'keep her off me', turn: 6 } },
    RikuMage3: { assessment: { threat: 'medium', why: 'mirror', turn: 3, seen: { life: 40, power: 1, out: 0 } }, intent: null },
  },
  ...over,
});

test('each check is a kind with a tone; deviation is something to investigate, survival deferral is good', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(CHECK_KINDS).map(([k, v]) => [k, v.tone])), {
    survival_risk: 'danger', belief_discrepancy: 'question', stale_assessment: 'question', intent_deviation: 'investigate', adaptive_execution: 'good' });
  const m = tableReadModel(snap(), { message: 'Play spells and abilities', choices: [{ id: 'p8', name: 'Hearthhull, the Worldseed' }], chosen: 'p8' });
  const kinds = m.checks.map(c => c.kind);
  assert.deepEqual(kinds, ['survival_risk', 'belief_discrepancy', 'stale_assessment']);
  assert.match(m.checks[0].text, /Chose Hearthhull, the Worldseed, whose cost taps or sacrifices his creatures, with 1 untapped to block, while 24 damage could reach his 15 life/u);
  assert.match(m.checks[1].text, /Rated SaskiaMage2 a low threat, but their attacks dealt him the most over the last two rounds \(14\)/u);
  assert.match(m.checks[2].text, /RikuMage3: written T3, now T6; power 1 → 6; 1 player knocked out since/u);
  assert.equal(m.opponents.find(o => o.name === 'RikuMage3').unread, true);
  assert.equal(m.opponents.find(o => o.name === 'OsgirMage1').out, true);

  const deferred = tableReadModel(snap(), { message: 'Play spells and abilities', choices: [], chosen: null, defer: 'survival' });
  assert.deepEqual(deferred.checks.map(c => c.kind), ['belief_discrepancy', 'stale_assessment', 'adaptive_execution'].sort((a, b) => Object.keys(CHECK_KINDS).indexOf(a) - Object.keys(CHECK_KINDS).indexOf(b)));
  const attack = tableReadModel(snap({ pressure: { ...danger, danger: false, immediate: false, sustained: false } }), {
    message: 'Select a player, planeswalker, or battle to attack', choices: [{ id: 'p2', name: 'SaskiaMage2', target_type: 'player' }], chosen: 'p2' });
  assert.match(attack.checks.find(c => c.kind === 'intent_deviation').text, /Attacked SaskiaMage2, marked "avoid" at T6 \(keep her off me\)\. Worth a look/u);
  assert.equal(attack.checks.some(c => c.kind === 'survival_risk'), false);
});

test('a read written on the board stamps what it saw', () => {
  const board = [{ name: 'Steve', is_you: true, life: 20, battlefield: [] },
    { name: 'SaskiaMage2', life: 40, battlefield: [{ id: 'p9', name: 'Goblin', power: 4, toughness: 4 }] }];
  const ledger = applyOps(createLedger({ commander: true }), [{ op: 'assess', player: 'SaskiaMage2', threat: 'high', why: 'four power' }], { turn: 4, board }).ledger;
  assert.deepEqual(ledger.table.SaskiaMage2.assessment.seen, { life: 40, power: 4, out: 0 });
});

test('the audit serves each decision its own frozen read, never a later one, and timeline checks by kind', () => {
  const history = 'Turn 13 (SaskiaMage2):\n  Combat Damage:\n    - Steve lost 10 life\n';
  const board = [{ name: 'Steve', is_you: true, life: 15, battlefield: [{ id: 'p138', name: 'Centaur Vinecrasher', power: 1, toughness: 1 }] },
    { name: 'SaskiaMage2', life: 48, battlefield: [{ id: 'p40', name: 'Goblin', power: 16, toughness: 16 }] }];
  const hits = combatHits(history);
  const frozen = { turn: 6, seats: seatFacts(board, hits, { players: 2 }), pressure: pressure(board, hits, { players: 2 }), spends: ['p8'],
    read: { SaskiaMage2: { assessment: { threat: 'high', why: 'she hit me', turn: 5 }, intent: null } } };
  const later = structuredClone(frozen);
  later.read.SaskiaMage2.assessment = { threat: 'low', why: 'rewritten later', turn: 9 };
  const decisions = [
    { n: 137, turn: 6, message: 'Play spells and abilities', choices: [{ id: 'p8', name: 'Hearthhull, the Worldseed' }], table_read: frozen,
      attempts: [{ n: 1, result: 'ok', parsed: { choice: 'p8' }, move: { verb: 'mtg_choose', args: { choice: 'p8' } } }] },
    { n: 150, turn: 9, message: 'Play spells and abilities', choices: [], table_read: later, attempts: [] },
  ];
  const audit = plannerAudit({ decisions, plans: [] }, 137);
  assert.equal(audit.frame.tableRead.opponents[0].assessment.why, 'she hit me');
  assert.deepEqual(audit.frame.tableRead.checks.map(c => c.kind), ['survival_risk']);
  assert.deepEqual(audit.timeline.find(t => t.n === 137).table_checks, [{ kind: 'survival_risk', label: 'Survival risk', tone: 'danger' }]);
  assert.equal(audit.frame.tableRead.pressure.immediate, true);
  assert.equal(audit.frame.tableRead.pressure.blockers[0].id, 'p138');
});
