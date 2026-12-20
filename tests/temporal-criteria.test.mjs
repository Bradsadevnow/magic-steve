// Environment 57 (Brad, 2026-12-20): an objective says how its criteria relate to time. Achieve, maintain,
// preserve until an event, verify at an event. The recorded refusals this answers: 2026-12-20_17-21-56 plans #24, #31
// and #32, "Keep our life above zero through Mage's next combat", refused because his life was already above zero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, observeCommander, renderLedger, temporalEvent } from '../server/magic/plans.mjs';

const board = ({ life = 20, oppLife = 20, mine = [] } = {}) => [
  { is_you: true, name: 'Steve', life, hand: [], battlefield: mine },
  { is_you: false, name: 'Mage', life: oppLife, battlefield: [] },
];
const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize, then win with Kozilek' };
const survive = { op: 'establish', type: 'objective', id: 'live', for: 'strategy1', text: "Keep our life above zero through Mage's next combat",
  criteria: [{ kind: 'life', player: 'you', min: 1 }] };
const plan = { op: 'establish', type: 'plan', for: 'live', text: 'Chump with Thought Vessel' };
const clock = (turn, active, phase, step) => ({ turn, active, phase, step });

function ledgerWith(objective, b = board()) {
  const made = applyOps(createLedger({ commander: true }), [strategy, objective, plan], { planning: 1, decision: 1, board: b, turn: 13 });
  return made;
}
const objective = made => made.ledger.entries.find(e => e.type === 'objective');

test('the recorded survival goal is refused as achieve, and the refusal names until', () => {
  const made = ledgerWith(survive);
  assert.match(made.rejected[0]?.error ?? '', /already met right now \(your life is already 20\).*"mode": "until" with "until": "end_of_opponent_combat"/su);
});

test('until end_of_opponent_combat: accepted while true, completes when that combat ends, with the event as evidence', () => {
  const made = ledgerWith({ ...survive, mode: 'until', until: 'end_of_opponent_combat' });
  assert.deepEqual(made.rejected, []);
  const v = objective(made).versions.at(-1);
  assert.deepEqual([v.mode, v.until], ['until', 'end_of_opponent_combat']);
  assert.match(renderLedger(made.ledger), /keep true until end_of_opponent_combat \[\{"kind":"life"/u);
  const L = made.ledger;
  const see = (c, b = board({ life: 9 })) => observeCommander(L, { board: b, turn: c.turn, decision: 5, observation: 'O1', revision: 1, clock: c }).map(x => [x.id, x.status]);
  assert.deepEqual(see(clock(13, 'Steve', 'Postcombat Main', 'Postcombat Main')), [], 'his own turn: anchored, nothing yet');
  assert.deepEqual(see(clock(13, 'Mage', 'Precombat Main', 'Precombat Main')), []);
  assert.deepEqual(see(clock(13, 'Mage', 'Combat', 'Declare Blockers')), [], 'combat started, not over');
  const done = see(clock(13, 'Mage', 'Combat', 'End Combat'));
  assert.deepEqual(done.find(([id]) => id === 'objective1'), ['objective1', 'completed']);
  const ending = objective(made).ending;
  assert.equal(ending.evidence.at(-1).event, 'end_of_opponent_combat');
  assert.equal(ending.evidence[0].life, 9);
});

test('until fails the moment it stops holding, and records what the board showed', () => {
  const made = ledgerWith({ ...survive, mode: 'until', until: 'end_of_opponent_combat' });
  const found = observeCommander(made.ledger, { board: board({ life: 0 }), decision: 6, clock: clock(13, 'Mage', 'Combat', 'Combat Damage') });
  assert.deepEqual(found.find(x => x.id === 'objective1')?.status, 'failed');
  assert.deepEqual(objective(made).ending.evidence[0].observed, { life: 0 });
  assert.equal(made.ledger.entries.find(e => e.type === 'plan').status, 'failed', 'its plan closes with it');
});

test('an unreadable criterion is never a violation', () => {
  const made = ledgerWith({ ...survive, mode: 'maintain' });
  assert.deepEqual(made.rejected, []);
  const noLife = board();
  delete noLife[0].life;
  assert.deepEqual(observeCommander(made.ledger, { board: noLife, decision: 7 }).filter(x => x.id === 'objective1'), []);
  assert.equal(objective(made).status, 'active');
});

test('maintain never completes by itself and fails when it breaks', () => {
  const kozilek = { id: 'p4', name: 'Kozilek, the Great Distortion', card_types: ['Creature'], power: '12', toughness: '12', tapped: false };
  const keep = { op: 'establish', type: 'objective', id: 'live', for: 'strategy1', text: 'Keep Kozilek on the battlefield', mode: 'maintain',
    criteria: [{ kind: 'control', name: 'Kozilek, the Great Distortion', count: 1 }] };
  const made = ledgerWith(keep, board({ mine: [kozilek] }));
  assert.deepEqual(made.rejected, []);
  for (let n = 0; n < 3; n++) observeCommander(made.ledger, { board: board({ mine: [kozilek] }), decision: 8 + n, clock: clock(14 + n, 'Steve', 'End', 'End Turn') });
  assert.equal(objective(made).status, 'active');
  observeCommander(made.ledger, { board: board(), decision: 12 });
  assert.equal(objective(made).status, 'failed');
  assert.deepEqual(objective(made).ending.evidence[0].observed, { count: 0 });
});

test('verify is checked once at its event, whatever happens before, and may be false when set', () => {
  const swing = { op: 'establish', type: 'objective', id: 'live', for: 'strategy1', text: 'Have them at 10 or less by my next turn', mode: 'verify', until: 'my_next_turn',
    criteria: [{ kind: 'life', player: 'opponent', max: 10 }] };
  const made = ledgerWith(swing);
  assert.deepEqual(made.rejected, [], 'false now is fine for verify');
  observeCommander(made.ledger, { board: board({ oppLife: 8 }), decision: 9, clock: clock(13, 'Steve', 'Combat', 'Combat Damage') });
  observeCommander(made.ledger, { board: board({ oppLife: 14 }), decision: 10, clock: clock(13, 'Mage', 'Precombat Main', 'Precombat Main') });
  assert.equal(objective(made).status, 'active', 'met once in between does not count');
  observeCommander(made.ledger, { board: board({ oppLife: 14 }), decision: 11, clock: clock(14, 'Steve', 'Beginning', 'Upkeep') });
  assert.equal(objective(made).status, 'failed');
  assert.equal(objective(made).ending.evidence.at(-1).event, 'my_next_turn');
});

test('shapes that are refused, each with what to send instead', () => {
  const cases = [
    [{ ...survive, mode: 'until' }, /needs "until": one of end_of_combat, end_of_opponent_combat/u],
    [{ ...survive, mode: 'until', until: 'next_combat' }, /\("next_combat" isn't\)/u],
    [{ ...survive, mode: 'maintain', until: 'end_of_turn' }, /maintain has no end event/u],
    [{ ...survive, mode: 'forever' }, /"mode" is one of achieve, maintain, until, verify/u],
    [{ ...survive, criteria: [{ kind: 'life', player: 'you', min: 30 }], mode: 'maintain' }, /don't hold on the board now/u],
  ];
  for (const [op, error] of cases) assert.match(ledgerWith(op).rejected[0]?.error ?? '', error, JSON.stringify(op));
  const task = applyOps(ledgerWith({ ...survive, mode: 'maintain' }).ledger,
    [{ op: 'establish', type: 'task', for: 'plan1', text: 'Block with Vessel', mode: 'maintain', criteria: [{ kind: 'life', player: 'you', min: 1 }] }],
    { planning: 2, board: board(), turn: 13 });
  assert.match(task.rejected[0]?.error ?? '', /belong to objectives; a task is one thing that happens/u);
});

test('events: end of turn, the next turns, and the next combat, from the anchor', () => {
  const at = (until, steps) => {
    const entry = {};
    return steps.map(s => Boolean(temporalEvent(entry, until, s, board())));
  };
  const anchor = clock(5, 'Steve', 'Precombat Main', 'Precombat Main');
  assert.deepEqual(at('end_of_turn', [anchor, clock(5, 'Steve', 'End', 'End Turn'), clock(5, 'Mage', 'Beginning', 'Upkeep')]), [false, false, true]);
  assert.deepEqual(at('opponent_next_turn', [anchor, clock(5, 'Mage', 'Beginning', 'Upkeep')]), [false, true]);
  assert.deepEqual(at('my_next_turn', [anchor, clock(5, 'Mage', 'Beginning', 'Upkeep'), clock(6, 'Steve', 'Beginning', 'Upkeep')]), [false, false, true]);
  assert.deepEqual(at('end_of_combat', [anchor, clock(5, 'Steve', 'Combat', 'Declare Attackers'), clock(5, 'Steve', 'Postcombat Main', 'Postcombat Main')]), [false, false, true]);
  assert.deepEqual(at('end_of_opponent_combat', [anchor, clock(5, 'Steve', 'Combat', 'Declare Attackers'), clock(5, 'Steve', 'Combat', 'End Combat'),
    clock(5, 'Mage', 'Combat', 'Declare Attackers'), clock(5, 'Mage', 'Postcombat Main', 'Postcombat Main')]), [false, false, false, false, true],
    'his own combat does not count');
  assert.deepEqual(at('end_of_combat', [clock(5, 'Mage', 'Combat', 'Declare Blockers'), clock(5, 'Mage', 'Combat', 'Combat Damage'), clock(5, 'Mage', 'Combat', 'End Combat')]), [false, false, true],
    'set during a combat, it is that combat');
  assert.equal(temporalEvent({}, 'end_of_turn', { turn: 5 }, board()), null, 'no active player, no reading');
});

test('a revise that only changes the mode is a change, not a keep', () => {
  const made = ledgerWith({ ...survive, mode: 'maintain' });
  const r = applyOps(made.ledger, [{ op: 'revise', id: 'objective1', mode: 'until', until: 'end_of_turn', why: 'only this turn matters' }], { planning: 2, board: board(), turn: 13 });
  assert.deepEqual(r.applied.map(a => a.op), ['revise']);
  const v = r.ledger.entries.find(e => e.id === 'objective1').versions.at(-1);
  assert.deepEqual([v.mode, v.until], ['until', 'end_of_turn']);
});
