// Environment 118: what cost Claude Code a level up and nearly a Monument against Claude on the web (2026-12-31_18-39-04 #32, #104).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ENV_VERSION, validateReply } from '../server/magic/decide.mjs';
import { abilityChoice } from '../server/magic/mana-payment.mjs';
import { playGame } from '../server/magic/play.mjs';

const mana = (id, name, rule, types = ['Land']) => ({ id, name, tapped: false, summoning_sick: false, is_land: types[0] === 'Land', card_types: types, rules: [rule] });
const ability = text => ({ name: 'Joraga Treespeaker', index: 0, action: 'activate', id: 'p12', playable_abilities: [text] });
const LEVEL = 'Level up {1}{G} <i>({1}{G}: Put a level counter o...';
const monument = { name: 'Eldrazi Monument', index: 1, action: 'cast', id: 'p38', mana_cost: '{5}', card_types: ['Artifact'] };
const ask = choices => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', pass_legal: true, context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices,
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [{ id: 'p38', name: 'Eldrazi Monument', mana_cost: '{5}' }], mana_pool: {}, battlefield: [
    ...['p1', 'p2', 'p3', 'p4', 'p5'].map(id => mana(id, 'Forest', '{T}: Add {G}.')), mana('p41', 'Elvish Archdruid', '{T}: Add {G} for each Elf you control.', ['Creature'])] }, { name: 'Guest', life: 20, battlefield: [] }] });

test('environment 118', () => assert.ok(ENV_VERSION >= 118));

test('the cost in a keyword\'s reminder text isn\'t counted again', () => {
  const cost = text => abilityChoice(ask([ability(text)]), 'p12')?.mana_cost;
  assert.equal(cost(LEVEL), '{1}{G}');
  assert.equal(cost('Equip {2} <i>({2}: Attach to target creature you control. Equip only as a sorcery.)</i>'), '{2}');
  assert.equal(cost('{1}{G}, {T}: Draw a card.'), '{1}{G}');
  assert.equal(abilityChoice(ask([ability('Outlast {W} <i>({W}, {T}: Put a +1/+1 counter on this creature.)</i>')]), 'p12').taps, true);
  const move = validateReply({ choice: 'p12', mana_plan: 'p1,p2', auto_tap: false, why: 'x' }, ask([ability(LEVEL)]));
  assert.equal(move.ok, true, move.error);
});

test('"auto_tap": true with no plan is the same as saying nothing', () => {
  const move = validateReply({ choice: 'p12', auto_tap: true, why: 'x' }, ask([ability(LEVEL)]));
  assert.equal(move.ok, true, move.error);
  assert.equal(move.args.auto_tap, undefined);
});

const play = async replies => {
  const sent = [], rows = [];
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return { ...ask([monument]), context: 'T3 Postcombat Main (Steve)' };
    if (name === 'choose_action') { sent.push(args); return { game_over: true }; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    return name === 'get_game_log' ? { log: '', cursor: 1 } : {};
  } };
  await playGame({ bridge, mode: 'planning', callModel: async ({ maxTokens }) => ({ content: JSON.stringify(maxTokens === 600 ? { ops: [] } : replies.shift()) }), record: { decision: row => rows.push(row), receipt() {}, events() {}, appendLog() {}, plan() {} } });
  return { sent, rows };
};

test('after "leave mana_plan out", leaving it out works', async () => {
  const { sent, rows } = await play([{ why: 'x', choice: 'p38', mana_plan: 'p41', auto_tap: false }, { why: 'x', choice: 'p38' }]);
  assert.match(rows[0].attempts[0].error, /Leave mana_plan out/u);
  assert.equal(sent[0].choice, 'p38');
});

test('a plan that is only short is still held to strict payment', async () => {
  const { sent, rows } = await play([{ why: 'x', choice: 'p38', mana_plan: 'p1', auto_tap: false }, { why: 'x', choice: 'p38', auto_tap: true }]);
  assert.match(rows[0].attempts[1].error, /Keep strict mana payment/u);
  assert.equal(sent[0].choice, 'no');
});
