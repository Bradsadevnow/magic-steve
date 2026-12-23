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

// Environment 71 (2026-12-22_00-06-58): the opening hand's land count, and the read checks asked of the planner.
test('a one-land opening hand says so first, and a nonbasic land reads its own mana', async () => {
  const { landRulesMana, openingLandLine } = await import('../server/magic/decide.mjs');
  const arch = { name: 'Arch of Orazca', is_land: true, rules: ['Ascend (If you control ten or more permanents, you get the city\'s blessing for the rest of the game.)', '{T}: Add {C}.', '{5}, {T}: Draw a card. Activate only if you have the city\'s blessing.'] };
  assert.equal(landRulesMana(arch), 'C');
  assert.equal(landRulesMana({ name: 'Gate', is_land: true, rules: ['This land enters tapped.', '{T}: Add {B} or {G}.'] }), null, 'a tapped land is not first-drop mana');
  assert.equal(landRulesMana({ name: 'Dual', is_land: true, rules: ['{T}: Add {G} or {W}.'] }), 'GW');
  const hand = [arch, ...['Desecrate Reality', 'Duplicant', 'Palladium Myr', 'Thran Dynamo', 'Ugin, the Ineffable', 'Stonecoil Serpent'].map(name => ({ name, mana_cost: '{4}' }))];
  assert.equal(openingLandLine(hand, 'Mulligan for free, draw another 7 cards?'),
    'This hand has 1 land in 7 cards. A Commander hand usually wants 3 or 4: with fewer, you need to draw a land on most of your first turns to cast anything. This mulligan is free: you draw a new 7 and keep all of them.');
  assert.equal(openingLandLine([arch, arch, arch, ...hand.slice(1, 5)], 'Mulligan?'), 'This hand has 3 lands in 7 cards.');
});

test('the planner is asked about a low-rated top attacker and a read the facts have moved past', async () => {
  const { readQuestions } = await import('../server/magic/table-read.mjs');
  const { createLedger, renderPlanning } = await import('../server/magic/plans.mjs');
  const seats = [
    { name: 'InspiritMage2', life: 40, power: 5, creatures: 5, out: false, dealt_you_two_rounds: 9, dealt_you_game: 9 },
    { name: 'LeinoreMage1', life: 40, power: 6, creatures: 3, out: false, dealt_you_two_rounds: 3, dealt_you_game: 3 },
  ];
  const read = {
    InspiritMage2: { assessment: { threat: 'low', why: 'Small board', turn: 5, seen: { life: 40, power: 5, out: 0 } } },
    LeinoreMage1: { assessment: { threat: 'low', why: 'Small board', turn: 5, seen: { life: 40, power: 3, out: 0 } } },
  };
  assert.deepEqual(readQuestions({ turn: 6, seats, read }), [
    'You rated InspiritMage2 a low threat, but their attacks dealt you the most over the last two rounds (9).',
    'Your read of LeinoreMage1 may be out of date: their power 3 → 6.',
  ]);
  const ledger = createLedger({ commander: true });
  ledger.table = { InspiritMage2: { ...read.InspiritMage2, intent: { intent: 'ignore', why: 'x', turn: 5 } }, LeinoreMage1: { ...read.LeinoreMage1, intent: { intent: 'ignore', why: 'x', turn: 5 } } };
  const board = [{ name: 'Steve', is_you: true, life: 28, battlefield: [] }, { name: 'InspiritMage2', life: 40, battlefield: [] }, { name: 'LeinoreMage1', life: 40, battlefield: [] }];
  const text = renderPlanning({ ledger, boardText: 'Board.', recent: '', turn: 6, players: 3, board, seats });
  assert.match(text, /Check your read against the facts:\n {2}You rated InspiritMage2 a low threat/u);
  assert.match(text, /Answer each with a fresh "assess" for that opponent/u);
  assert.doesNotMatch(renderPlanning({ ledger, boardText: 'Board.', recent: '', turn: 6, players: 3, board }), /Check your read/u, 'no seats, no questions');
});

// Environment 78 (Brad, 2026-12-23): decision 302 of 2026-12-23_15-19-45. His read of Satya saw 6 power; Satya attacked
// him with 14. The drift sits beside the read in every prompt, and one shift triggers one re-read.
test('a read whose opponent moved past it says so beside the read, and triggers one re-read', async () => {
  const { readShift } = await import('../server/magic/table-read.mjs');
  const { tableReadText } = await import('../server/magic/plans.mjs');
  const { commanderPlanningTrigger } = await import('../server/magic/play.mjs');
  const wagon = { id: 'p41', name: 'Bespoke Battlewagon', power: 5, toughness: 6 };
  const satya = { id: 'p6', name: 'Satya', power: 3, toughness: 5 };
  const strider = { id: 'p49', name: 'Woe Strider', power: 3, toughness: 2 };
  const miner = { id: 'p189', name: 'Aethergeode Miner', power: 3, toughness: 1 };
  const board = [{ is_you: true, name: 'Steve', life: 37, battlefield: [] },
    { name: 'SatyaMage2', life: 17, battlefield: [wagon, satya, strider, miner] },
    { name: 'TevalMage3', life: 32, battlefield: [{ id: 'p147', name: 'Consuming Aberration', power: 15, toughness: 15 }] }];
  const ledger = createLedger({ commander: true });
  ledger.table = {
    SatyaMage2: { assessment: { threat: 'medium', why: 'many are currently tapped', turn: 10, planning: 23, seen: { life: 17, power: 6, out: 0 } }, history: [] },
    TevalMage3: { assessment: { threat: 'high', why: 'a 15/15', turn: 10, planning: 23, seen: { life: 32, power: 15, out: 0 } }, history: [] },
  };
  const shifts = readShift(board, ledger.table);
  assert.deepEqual(shifts.map(s => s.name), ['SatyaMage2']);
  assert.match(tableReadText(ledger, board), /SatyaMage2: threat medium \(round 10: many are currently tapped\); no intent yet · since this read: their power 6 → 14/u);
  assert.doesNotMatch(tableReadText(ledger, board), /TevalMage3[^\n]*since this read/u);
  const p = { action_type: 'GAME_SELECT', message: 'Select blockers', context: 'T10 Combat/Declare Blockers (SatyaMage2)', board: board.map(s => s.is_you ? { ...s, hand: [] } : s) };
  const trig = commanderPlanningTrigger(p, { ready: true, lastReview: 10, readShifts: shifts });
  assert.equal(trig.reason, 'table_read_stale');
  assert.deepEqual(trig.read_shifts, [{ name: 'SatyaMage2', why: ['their power 6 → 14'] }]);
  assert.equal(commanderPlanningTrigger(p, { ready: true, lastReview: 10, readShifts: [] }).reason, 'no_review_due');
});
