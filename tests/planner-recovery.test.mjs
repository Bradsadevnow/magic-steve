// Environment 38: life criteria, broken-op salvage with retries he can act on, and alternative casting modes
// (synthetic copies of Gemma 12B's games 2026-12-18_16-46-03 and 16-52-40).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, observeCommander } from '../server/magic/plans.mjs';
import { brokenOpHint, salvageOps } from '../server/magic/play.mjs';
import { castModes, renderDecision } from '../server/magic/decide.mjs';
import { scheduleTasks } from '../server/magic/scheduler.mjs';

const board = (oppLife = 20) => [{ is_you: true, name: 'Steve', life: 20, hand: [], battlefield: [] }, { is_you: false, name: 'Mage', life: oppLife, battlefield: [] }];
const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Aggressive burn' };

test('env 38: "Reduce Mage\'s life to 0" is expressible, and completes on the visible life total', () => {
  const made = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'objective', for: 'strategy1', text: "Reduce Mage's life to 0", criteria: [{ kind: 'life', player: 'opponent', max: 0 }] },
    // "min" is covered by a goal still ahead of him: an objective already true is refused (environment 52).
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Climb back to 25', criteria: [{ kind: 'life', player: 'you', min: 25 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Bolt face' },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Gain life with lifelink' },
  ], { planning: 1, decision: 1, board: board() });
  assert.deepEqual(made.rejected, []);
  assert.deepEqual(made.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria, [{ kind: 'life', player: 'opponent', max: 0 }]);
  const objectives = found => found.map(x => x.id).filter(id => id.startsWith('objective'));
  assert.deepEqual(objectives(observeCommander(made.ledger, { board: board(2), decision: 2 })), [], 'at 2 life they are not at 0, and he is still at 20');
  assert.deepEqual(objectives(observeCommander(made.ledger, { board: board(0), decision: 3 })), ['objective1']);
  for (const bad of [{ kind: 'life', player: 'opponent' }, { kind: 'life', player: 'opponent', max: 0, min: 1 }, { kind: 'life', player: 'table', max: 0 }]) {
    const r = applyOps(createLedger({ commander: true }), [strategy, { op: 'establish', type: 'objective', for: 'strategy1', text: 'x', criteria: [bad] }], { planning: 1, board: board() });
    // A word that isn't a player ("table") is refused by naming the players at the table (four-player Commander, 2026-12-21).
    assert.match(r.rejected[0].error, /A life criterion is \{"kind": "life"|"table" is not an opponent at this table/);
  }
});

test('env 38: a life task is pursued, not ready, and the scheduler does not read it as a card', () => {
  const made = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Burn out', criteria: [{ kind: 'life', player: 'opponent', max: 0 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Bolt face' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Get them to 5', criteria: [{ kind: 'life', player: 'opponent', max: 5 }] },
  ], { planning: 1, board: board() });
  assert.deepEqual(made.rejected, []);
  const s = scheduleTasks(made.ledger, { board: board(), choices: [{ id: 'p1', name: 'Lightning Bolt', action: 'cast' }] });
  assert.equal(s.tasks[0].status, 'pursuing');
});

test('env 38: count 0 means max 0, and the reading is recorded', () => {
  // The opponent has a creature, so "no creatures" is still ahead (an objective already true is refused, environment 52).
  const b = board();
  b[1].battlefield = [{ id: 'm1', name: 'Llanowar Elves', card_types: ['Creature'] }];
  const r = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Establish early pressure', criteria: [{ kind: 'control', type: 'creature', count: 0, player: 'opponent' }] },
  ], { planning: 1, board: b });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria,
    [{ kind: 'control', player: 'opponent', type: 'creature', max: 0, untapped: false, exclude: '', normalized: 'count 0 read as max 0' }]);
});

test('env 38 replay: the recorded broken reply keeps its good ops and names the broken one with the shape he meant', () => {
  const raw = '```json\n{"ops":[{"op":"establish","type":"objective","for":"strategy1","text":"Reduce Mage\'s life to 0","criteria":[{"kind":"control","player":"opponent","life_total","max":0}]},'
    + '{"op":"establish","type":"plan","for":"objective1","text":"Cast a burn spell to pressure the opponent"},'
    + '{"op":"establish","type":"policy","text":"Burn {face} first","kind":"open"}]}\n```';
  const s = salvageOps(raw);
  assert.equal(s.ops.length, 2, 'braces inside strings do not split ops');
  assert.equal(s.broken.length, 1);
  assert.equal(s.broken[0].index, 0);
  assert.match(s.broken[0].fragment, /"life_total","max":0/);
  assert.equal(brokenOpHint(s.broken[0].fragment),
    '"life_total" has no value: every key needs one, like "life_total": 3; a life total is its own criterion: {"kind": "life", "player": "opponent", "max": 0}');
  assert.equal(salvageOps('no json here'), null);
  const cut = salvageOps('{"ops":[{"op":"keep","id":"plan1"},{"op":"establish","type":"plan"');
  assert.deepEqual([cut.ops.length, cut.broken[0].error], [1, 'the op never closed']);
});

test('env 38: options name the other ways a card can be cast', () => {
  assert.deepEqual(castModes(['{this} deals 3 damage to any target.', 'Suspend 1&mdash;{R} (Rather than cast this card…)']),
    ['or suspend 1 for {R}: cast free at your next upkeep, not now']);
  assert.deepEqual(castModes(['Suspend 3—{1}{G}']), ['or suspend 3 for {1}{G}: cast free after 3 of your upkeeps, not now']);
  assert.deepEqual(castModes(['Evoke {W}{W}']), ['or evoke for {W}{W}: sacrificed as it enters']);
  assert.deepEqual(castModes(['Spectacle {R}']), ['or spectacle for {R} if an opponent lost life this turn']);
  const p = {
    action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T1 Precombat Main (Steve)',
    board: [{ is_you: true, name: 'Steve', life: 20, battlefield: [{ id: 'p13', name: 'Mountain', tapped: false }],
      hand: [{ id: 'p14', name: 'Rift Bolt', mana_cost: '{2}{R}', rules: ['{this} deals 3 damage to any target.', 'Suspend 1&mdash;{R} (Rather than cast this card from your hand, you may pay {R} and exile it with a time counter on it.)'] }] },
    { is_you: false, name: 'Mage', life: 20, battlefield: [] }],
    choices: [{ id: 'p14', name: 'Rift Bolt', action: 'cast', mana_cost: '{2}{R}' }],
  };
  // Environment 45: each cost also says whether his untapped lands pay it.
  assert.match(renderDecision(p), /Rift Bolt \(cast, \{2\}\{R\} — not payable from your untapped lands \(they make 1; missing more mana\), or suspend 1 for \{R\} — payable from your untapped lands: cast free at your next upkeep, not now\) -> "p14"/);
});
