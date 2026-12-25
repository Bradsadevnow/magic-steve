// Environment 91: payments, cast-or-cycle labels, dead activations and planner slips (environment-90 harness report).
import test from 'node:test';
import assert from 'node:assert/strict';
import { deadActivation, onlyPass, paymentLines, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { readHandChoices } from '../server/magic/hand-choices.mjs';
import { castChoice, checkPayment } from '../server/magic/mana-payment.mjs';
import { watchSuspend } from '../server/magic/suspends.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';

const land = (id, name, rules, extra = {}) => ({ id, name, tapped: false, is_land: true, card_types: ['Land'], rules, ...extra });
const mountain = land('p11', 'Mountain', ['{T}: Add {R}.']);
const wraith = { id: 'p1', name: 'Street Wraith', mana_cost: '{3}{B}{B}', power: '3', toughness: '4', card_types: ['Creature'], rules: ['Cycling&mdash;Pay 2 life.'] };
const bolt = { id: 'p2', name: 'Rift Bolt', mana_cost: '{2}{R}', card_types: ['Sorcery'], rules: ['{this} deals 3 damage to any target.', 'Suspend 1&mdash;{R}'] };
const APE = "{1}{G}: {this} becomes a 3/3 green Ape creature with trample until end of turn. It's still a land.";
const treetop = land('p24', 'Treetop Village', ['{T}: Add {G}.', APE]);
const PENDEL = '{T}: Target 1/1 creature gets +1/+2 until end of turn.';
const pendelhaven = land('p25', 'Pendelhaven', ['{T}: Add {G}.', PENDEL]);

const select = (choices, { hand = [], battlefield = [], theirs = [] } = {}) => ({
  action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  choices, stack: [], board: [{ name: 'Steve', is_you: true, life: 12, hand, battlefield, graveyard: [], exile: [], mana_pool: {} },
    { name: 'Mage', is_you: false, life: 20, hand_size: 4, battlefield: theirs, graveyard: [], exile: [] }],
});
const line = (p, id) => renderDecision(p).split('\n').find(l => l.endsWith(`-> "${id}"`) || l.includes(`-> "${id}"`));

test('a card that can be cast or suspended is a cast again, with its cost', () => {
  const p = readHandChoices(select([{ id: 'p2', index: 0, name: 'Rift Bolt', action: 'activate', playable_abilities: ['Cast Rift Bolt', 'Suspend 1-{R}'] }], { hand: [bolt], battlefield: [mountain] }));
  assert.match(line(p, 'p2'), /cast, \{2\}\{R\} — not payable.*or suspend 1 for \{R\} — payable/);
  assert.ok(castChoice(p, 'p2'));
  assert.equal(watchSuspend(p, 'p2').name, 'Rift Bolt');
});

test('casting and cycling are both on the line, and a cycling-only card stays an activation', () => {
  const both = readHandChoices(select([{ id: 'p1', index: 0, name: 'Street Wraith', action: 'activate', playable_abilities: ['Cast Street Wraith', 'Cycling&mdash;Pay 2 life'], power: '3', toughness: '4' }], { hand: [wraith], battlefield: [mountain] }));
  assert.match(line(both, 'p1'), /cast, \{3\}\{B\}\{B\}.*or use its ability instead: Cycling—Pay 2 life/);
  assert.match(checkPayment({ choice: 'p1', mana_plan: 'p11', auto_tap: false }, both).message, /Leave mana_plan out/);
  const only = readHandChoices(select([{ id: 'p1', index: 0, name: 'Street Wraith', action: 'activate', playable_abilities: ['Cycling-Pay 2 life'] }], { hand: [wraith] }));
  assert.match(line(only, 'p1'), /activate: Cycling-Pay 2 life/);
  assert.equal(onlyPass(only), false);
});

test('an ability on a permanent or from the graveyard is left as the bridge sent it', () => {
  const p = select([{ id: 'p24', index: 0, name: 'Treetop Village', action: 'activate', playable_abilities: [APE] }], { battlefield: [treetop, mountain] });
  assert.equal(readHandChoices(p), p);
});

test('Treetop Village paying for itself is refused, and with nothing else priority is passed (2026-12-24_15-27-02 #146)', () => {
  const ape = { id: 'p24', index: 0, name: 'Treetop Village', action: 'activate', playable_abilities: [APE] };
  const stuck = select([ape], { battlefield: [treetop, mountain] });
  assert.match(deadActivation(stuck, ape), /can't be paid now/);
  assert.match(validateReply({ choice: 'p24', why: 'x' }, stuck).error, /p24 does nothing now: can't be paid now.*answer "no" to pass/);
  assert.equal(onlyPass(stuck), true);
  const fine = select([ape], { battlefield: [treetop, mountain, land('p12', 'Forest', ['{T}: Add {G}.'])] });
  assert.equal(deadActivation(fine, ape), null);
  assert.equal(validateReply({ choice: 'p24', why: 'x' }, fine).ok, true);
  assert.equal(onlyPass(fine), false);
  const alsoCast = select([ape, { id: 'p2', index: 1, name: 'Rift Bolt', action: 'cast', mana_cost: '{2}{R}' }], { hand: [bolt], battlefield: [treetop, mountain] });
  assert.equal(onlyPass(alsoCast), false, 'another choice keeps the decision his');
});

test('Pendelhaven with no 1/1 in play is not a decision', () => {
  const c = { id: 'p25', index: 0, name: 'Pendelhaven', action: 'activate', playable_abilities: [PENDEL] };
  assert.equal(onlyPass(select([c], { battlefield: [pendelhaven] })), true);
  assert.equal(onlyPass(select([c], { battlefield: [pendelhaven], theirs: [{ id: 'p40', name: 'Memnite', power: '1', toughness: '1', card_types: ['Creature'] }] })), false);
});

test('a color question in the middle of a payment names the spell and its cost (2026-12-24_20-07-04 #213)', () => {
  const p = { ...select([], { battlefield: [mountain] }), action_type: 'GAME_CHOOSE_CHOICE', response_type: 'index', message: 'Select a color of mana to add 1 of it',
    choices: [{ index: 0, description: 'White' }], casting: { name: 'Esper Charm', action: 'cast', id: 'p9', cost: '{W}{U}{B}' } };
  const text = paymentLines(p).join('\n');
  assert.match(text, /Esper Charm/);
  assert.match(text, /\{W\}\{U\}\{B\}/);
  assert.match(text, /not what Esper Charm does/);
});

const planned = (ops, { life = 12, seats = 1 } = {}) => {
  const board = [{ name: 'Steve', is_you: true, life, hand: [{ id: 'p60', name: 'Hypnotic Specter', card_types: ['Creature'], rules: [] }], battlefield: [], graveyard: [], exile: [] },
    ...Array.from({ length: seats }, (_, i) => ({ name: `Mage${i || ''}`, is_you: false, life: 20, battlefield: [], graveyard: [], exile: [] }))];
  return applyOps(createLedger({ commander: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Win by board' }, ...ops], { turn: 1, planning: 1, decision: 1, board });
};
const objective = extra => ({ op: 'establish', type: 'objective', for: 'strategy1', text: "Survive the opponent's next turn", criteria: [{ kind: 'life', player: 'you', min: 1 }], ...extra });
const newest = (made, type) => made.ledger.entries.find(e => e.type === type)?.versions.at(-1);

test("surviving the opponent's next turn is a goal with an end, however he spells the end", () => {
  for (const extra of [{}, { mode: 'until', until: 'end_of_opponent_turn' }, { mode: 'until', until: "end_of_opponent_next_turn" }]) {
    const made = planned([objective(extra)]);
    assert.deepEqual(made.rejected, [], JSON.stringify(extra));
    assert.match(JSON.stringify(newest(made, 'objective')), /"until":"my_next_turn"/);
  }
  assert.equal(planned([objective({ mode: 'until', until: 'end_of_opponent_turn' })], { seats: 3 }).rejected.length, 1, 'with three opponents it names no one moment');
  assert.equal(planned([objective({ criteria: [{ kind: 'life', player: 'you', min: 15 }], mode: 'until', until: 'end_of_opponent_turn' })]).rejected.length, 1, 'a floor he is under is still refused');
});

test('"min" and "count" creatures, a task that names its cast, and a note beside a why are read', () => {
  for (const c of [{ kind: 'control', type: 'creature', min: 3 }, { kind: 'count', type: 'creature', min: 3 }]) {
    const made = planned([objective({ text: 'Build a board', criteria: [c] })]);
    assert.deepEqual(made.rejected, [], JSON.stringify(c));
    assert.equal(newest(made, 'objective').criteria[0].count, 3);
  }
  const chain = text => [objective({ text: 'Build a board', criteria: [{ kind: 'control', type: 'creature', count: 1 }] }), { op: 'establish', type: 'plan', for: 'objective1', text: 'Play threats' }, { op: 'establish', type: 'task', for: 'plan1', text }];
  const cast = planned(chain('Cast Hypnotic Specter using p12, p13, and p10.'));
  assert.deepEqual(cast.rejected, []);
  assert.equal(newest(cast, 'task').criteria[0].name, 'Hypnotic Specter');
  assert.equal(planned(chain('Cast a big creature')).rejected.length, 1);
  const first = planned(chain('Cast Hypnotic Specter'));
  const revised = applyOps(first.ledger, [{ op: 'revise', id: 'plan1', text: 'Play threats fast', why: 'Low on life.', note: 'Refined.' }], { turn: 1, planning: 2, decision: 2 });
  assert.deepEqual(revised.rejected, []);
});
