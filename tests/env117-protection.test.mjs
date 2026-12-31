// Environment 117: a black creature isn't offered an attacker with protection from black (2026-12-31_18-19-44, rounds 4 and 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENV_VERSION } from '../server/magic/decide.mjs';
import { blockError, blockOptions } from '../server/magic/block-assignment.mjs';

const attackers = rules => [{ id: 'p19', name: 'Mirran Crusader', power: '3', toughness: '3' }, { id: 'p63', name: 'Human Token', power: '2', toughness: '2' }].map((a, i) => ({ ...a, rules: i ? [] : rules }));
const asked = (colors, rules = ['Double strike', 'Protection from black and from green']) => ({ incoming_attackers: attackers(rules), choices: [{ id: 'p11', name: 'Blood Artist', choice_type: 'blocker' }],
  board: [{ name: 'Steve', is_you: true, battlefield: [{ id: 'p11', name: 'Blood Artist', colors, rules: [], card_types: ['Creature'] }] }, { name: 'Guest', battlefield: attackers(rules) }] });

test('environment 117', () => assert.ok(ENV_VERSION >= 117));

test('protection from a color stops a blocker of that color, and only that color', () => {
  assert.equal(blockOptions(asked('B'), { id: 'p11' }), ' — can block p63 Human Token; can\'t block p19 Mirran Crusader (protection from black)');
  assert.match(blockError(asked('B'), ['p11:p19']), /protection from black, and Blood Artist is black/u);
  assert.equal(blockError(asked('B'), ['p11:p63']), null);
  for (const colors of ['W', '', undefined]) { assert.equal(blockOptions(asked(colors), { id: 'p11' }), ''); assert.equal(blockError(asked(colors), ['p11:p19']), null); }
  assert.match(blockError(asked('WG'), ['p11:p19']), /protection from green/u);
});

test('only the creature\'s own keyword counts', () => {
  for (const line of ['{W}: {this} gains protection from black until end of turn.', 'Other creatures you control have protection from black.', 'Protection from artifacts', '{this} gains protection from the color of your choice until end of turn.']) assert.equal(blockError(asked('B', [line]), ['p11:p19']), null, line);
  for (const line of ['Flying, protection from black', 'Protection from black <i>(This creature can\'t be blocked by anything black.)</i>']) assert.ok(blockError(asked('B', [line]), ['p11:p19']), line);
});

test('what was last on the stack keeps its place beside the board', () => {
  const page = readFileSync(new URL('../public/stream.html', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /stackbox\$\{now \? '' : ' gone'\}/u, '`gone` is a player who is out, drawn huge over the board');
  assert.match(page, /setTimeout\(letGo, LINGER\)/u);
});
