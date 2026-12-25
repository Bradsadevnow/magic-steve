// Environment 89: blocks and plans the environment-88 harness report refused, read as meant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, zoneCount } from '../server/magic/plans.mjs';
import { parseReply } from '../server/magic/decide.mjs';
import { blockOptions } from '../server/magic/block-assignment.mjs';

const board = (mine = [], theirs = [], extra = {}) => [
  { is_you: true, name: 'Steve', life: 20, hand_size: 5, hand: [], battlefield: mine, graveyard: [], exile: [], ...extra },
  { name: 'Mage', life: 20, hand_size: 4, battlefield: theirs, graveyard: [], exile: [] },
];
const strategy = extra => ({ op: 'establish', type: 'strategy', for: 'goal1', text: 'Develop the board', ...extra });
const objective = extra => ({ op: 'establish', type: 'objective', for: 'strategy1', text: 'Get ahead', ...extra });
const run = (ops, b = board()) => applyOps(createLedger({ commander: true }), ops, { turn: 1, planning: 1, decision: 1, board: b });
const entry = (made, type) => made.ledger.entries.filter(e => e.type === type).at(-1);

test('a blocker says what it can and can\'t block', () => {
  const viper = { id: 'p12', name: 'Ohran Viper', rules: [] };
  const mystic = { id: 'p31', name: 'Stoneforge Mystic', rules: [] };
  const thopter = { id: 'p38', name: 'Ornithopter', rules: ['Flying'] };
  const p = attackers => ({ board: board([viper], [mystic, thopter]), incoming_attackers: attackers, choices: [{ id: 'p12', name: 'Ohran Viper', choice_type: 'blocker' }] });
  assert.equal(blockOptions(p([mystic, thopter]), viper), ' — can block p31 Stoneforge Mystic; can\'t block p38 Ornithopter (flying)');
  assert.equal(blockOptions(p([thopter]), viper), ' — can\'t block any attacker: p38 Ornithopter (flying)');
  assert.equal(blockOptions(p([mystic]), viper), '');
});

test('an assumption\'s unreadable, empty or not-yet-shown check leaves it unverified and the strategy stands', () => {
  for (const criteria of [[], [{ kind: 'control', type: 'artifact', count: 1, player: 'opponent' }], [{ kind: 'mystery' }]]) {
    const made = run([strategy({ assumptions: [{ text: 'They rely on artifacts', criteria }] })]);
    assert.deepEqual(made.rejected, [], JSON.stringify(criteria));
    const a = entry(made, 'strategy').versions[0].assumptions[0];
    assert.equal(a.criteria, undefined);
    assert.ok(a.check_left_out);
  }
  const against = run([strategy({ assumptions: [{ text: 'They have no creatures', criteria: [{ kind: 'control', type: 'creature', max: 0, player: 'opponent' }] }] })],
    board([], [{ id: 'p9', name: 'Goblin Guide', card_types: ['Creature'], type_line: 'Creature — Goblin', power: 2, toughness: 2 }]));
  assert.match(against.rejected[0].error, /already contradicted/);
});

test('a made-up parent label is the one open parent, never a refused one or a ledger id', () => {
  const crit = { criteria: [{ kind: 'life', player: 'opponent', max: 0 }] };
  assert.equal(entry(run([strategy(), objective({ for: 'strat_mid', ...crit })]), 'objective').parent, 'strategy1');
  assert.equal(run([strategy(), objective({ for: 'strategy9', ...crit })]).rejected.length, 1);
  assert.equal(run([strategy(), strategy({ text: 'x'.repeat(5000) }), objective({ for: 'strat_mid', ...crit })]).rejected.length, 2);
});

test('fields nothing reads are still refused when the parent was read from a label', () => {
  const made = run([strategy(), objective({ for: 'strat_mid', criteria: [{ kind: 'life', player: 'opponent', max: 0 }], mystery: 'x' })]);
  assert.match(made.rejected[0].error, /"mystery" was not read/);
});

test('objectives: a cast permanent is one more on the board, a met life floor is kept, a timed one is still refused', () => {
  const cast = entry(run([strategy(), objective({ criteria: [{ kind: 'cast', name: 'Garruk Wildspeaker' }] })]), 'objective').versions[0].criteria[0];
  assert.deepEqual([cast.kind, cast.count], ['control', 1]);
  const second = entry(run([strategy(), objective({ criteria: [{ kind: 'cast', name: 'Tarmogoyf' }] })], board([{ id: 'p3', name: 'Tarmogoyf' }])), 'objective').versions[0].criteria[0];
  assert.equal(second.count, 2, 'casting another one');
  assert.match(run([strategy(), objective({ criteria: [{ kind: 'cast', name: 'Thoughtseize' }] })]).rejected[0].error, /"cast" criteria are not for objectives/);
  const life = { criteria: [{ kind: 'life', player: 'you', min: 15 }] };
  assert.equal(entry(run([strategy(), objective({ text: 'Keep life high', ...life })]), 'objective').versions[0].mode, 'maintain');
  assert.match(run([strategy(), objective({ text: 'Stay above 15 through their next combat', ...life })]).rejected[0].error, /already met right now/);
});

test('hand size counts, playing a land is not a cast, and a missing count is one', () => {
  assert.equal(zoneCount({ kind: 'zone_count', player: 'opponent', zone: 'hand', max: 3 }, board()).count, 4);
  assert.deepEqual(run([strategy(), objective({ criteria: [{ kind: 'zone_count', player: 'opponent', zone: 'hand', max: 3 }] })]).rejected, []);
  const base = [strategy(), objective({ criteria: [{ kind: 'life', player: 'opponent', max: 0 }] }), { op: 'establish', type: 'plan', for: 'objective1', text: 'Develop mana' }];
  const task = (text, criteria) => run([...base, { op: 'establish', type: 'task', for: 'plan1', text, criteria }]);
  assert.equal(entry(task('Play Caves of Koilos', [{ kind: 'cast', name: 'Caves of Koilos' }]), 'task').versions[0].criteria[0].kind, 'control');
  assert.equal(entry(task('Play Treetop Village', [{ kind: 'control', name: 'Treetop Village' }]), 'task').versions[0].criteria[0].count, 1);
  assert.equal(task('Play Caves of Koilos or Llanowar Wastes', [{ kind: 'control', name: 'Caves of Koilos' }, { kind: 'control', name: 'Llanowar Wastes' }]).rejected.length, 1, 'one of each would be another task');
});

test('{"cast", {...}} is read as the kind and its fields', () => {
  const reply = parseReply('{"think": "x", "ops": [{"op": "establish", "type": "task", "for": "plan1", "text": "Cast it", "criteria": [{"cast", {"name": "Nameless Inversion"}}]}]}');
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.reply.ops[0].criteria, [{ cast: { name: 'Nameless Inversion' } }]);
});
