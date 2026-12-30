import assert from 'node:assert/strict';
import test from 'node:test';
import { blockOptions } from '../server/magic/block-assignment.mjs';
import { ENV_VERSION } from '../server/magic/decide.mjs';
import { answerArgs } from '../server/magic/human-seat.mjs';
import { howTo } from '../tools/seat.mjs';

// The third real pod, 2026-12-30_22-21-54_table_4abb, from the players' own flags.
test('environment 114', () => assert.ok(ENV_VERSION >= 114));

const blocker = (id, name) => ({ id, name, choice_type: 'blocker', power: '3', toughness: '3' });
const blocks = (rules, ...blockers) => ({ action_type: 'GAME_SELECT', choices: blockers,
  incoming_attackers: [{ id: 'p5', name: 'Lathril, Blade of the Elves', power: '2', toughness: '3' }, { id: 'p9', name: 'Elf Warrior', power: '1', toughness: '1' }],
  board: [{ battlefield: [{ id: 'p5', name: 'Lathril, Blade of the Elves', rules: ['Menace'] }, ...blockers.map((b, i) => ({ ...b, rules: rules[i] ?? [] }))] }] });

test('a lone creature isn’t offered an attacker with menace', () => {
  const p = blocks([], blocker('p29', 'Voracious Bibliophile'));
  assert.equal(blockOptions(p, p.choices[0]), ' — can block p9 Elf Warrior; can\'t block p5 Lathril, Blade of the Elves (menace: it takes two blockers)');
});

test('two creatures are, unless the second can’t block it either', () => {
  const two = blocks([], blocker('p29', 'Bibliophile'), blocker('p30', 'Bear'));
  assert.equal(blockOptions(two, two.choices[0]), '');
  const drone = blocks([[], ['This token can block only creatures with flying.']], blocker('p29', 'Bibliophile'), blocker('p30', 'Drone'));
  assert.match(blockOptions(drone, drone.choices[0]), /can't block p5 .*menace/u);
});

test('a block on an attacker going at somebody else is refused', () => {
  const p = { ...blocks([], blocker('p29', 'Bibliophile')), combat: [{ attackers: [{ id: 'p5' }] }, { attackers: [{ id: 'p9' }] }, { attackers: [{ id: 'p44' }] }] };
  assert.deepEqual(answerArgs({ blockers: 'p29:p9' }, p), { blockers: 'p29:p9' });
  assert.throws(() => answerArgs({ blockers: 'p29:p44' }, p), /can’t be made/u);
});

test('a creature type that isn’t listed goes to the game by name', () => {
  const p = { action_type: 'GAME_CHOOSE_CHOICE', message: 'Choose a creature type', choices: [{ index: 0, description: 'Elf' }], note: "Showing 1 types. Use choose_action(text='TypeName') for any other type." };
  assert.deepEqual(answerArgs({ choice: 'Goblin' }, p), { text: 'Goblin' });
  assert.deepEqual(answerArgs({ choice: '0' }, p), { choice: '0' });
  assert.throws(() => answerArgs({ choice: 'p12' }, p), /isn’t one of the choices/u);
  assert.throws(() => answerArgs({ choice: 'Goblin' }, { ...p, action_type: 'GAME_TARGET' }), /isn’t one of the choices/u);
  assert.match(howTo(p), /text <any name>/u);
});
