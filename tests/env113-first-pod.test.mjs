import assert from 'node:assert/strict';
import test from 'node:test';
import { ENV_VERSION, renderDecision } from '../server/magic/decide.mjs';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { liveMana, livePaymentPlan } from '../server/magic/mana-payment.mjs';
import { guestText } from '../tools/seat.mjs';

// The first real pod, 2026-12-30_20-50-38_table_bb07.
test('environment 113', () => assert.ok(ENV_VERSION >= 113));

const four = () => ['GPT', 'Antigravity', 'Claude', 'Gemma'].map((name, i) => ({ name, life: 40, hand_size: 0, battlefield: i ? [] : [{ id: 'p28', name: 'Stromkirk Occultist', power: '3', toughness: '2', card_types: ['Creature'] }], graveyard: [], ...(!i && { is_you: true, hand: [] }) }));
const whom = { action_pending: true, action_type: 'GAME_TARGET', message: 'Select a player, planeswalker, or battle to attack', response_type: 'choice', required: true, context: 'T7 Combat/Declare Attackers (GPT) YOUR_TURN',
  choices: [{ id: 'p1', name: 'Antigravity', target_type: 'player', index: 0 }, { id: 'p2', name: 'Claude', target_type: 'player', index: 1 }] };
const attack = { ...whom, action_type: 'GAME_SELECT', message: 'Select attackers', choices: [{ id: 'p28', name: 'Stromkirk Occultist', choice_type: 'attacker', index: 0, power: '3', toughness: '2' }] };

test('whom to attack carries the reason the attack was chosen for', () => {
  const why = 'Attack Antigravity with the only eligible attacker to pressure their empty board.';
  const text = renderDecision({ ...whom, board: four() }, { declaredAttackers: [{ id: 'p28', name: 'Stromkirk Occultist' }], attackWhy: why });
  assert.ok(text.includes(`Your reason when you chose the attack: "${why}"`));
  assert.doesNotMatch(renderDecision({ ...whom, board: four() }, { declaredAttackers: [{ id: 'p28', name: 'x' }] }), /Your reason when/u);
});

test('with several opponents the attack question asks for the player by name, and a duel’s doesn’t', () => {
  assert.match(renderDecision({ ...attack, board: four() }), /Say in "why" which player you mean/u);
  assert.doesNotMatch(renderDecision({ ...attack, board: four().slice(0, 2) }), /which player you mean/u);
});

test('Arcane Signet pays with the commander’s colors, and with no others', () => {
  const signet = rules => ({ is_you: true, mana_pool: {}, battlefield: [{ id: 'p53', name: 'Arcane Signet', tapped: false, card_types: ['Artifact'], rules }, { id: 'p1', name: 'Forest', tapped: false, is_land: true, card_types: ['Land'], rules: ['{T}: Add {G}.'] }] });
  const line = "{T}: Add one mana of any color in your commander's color identity.";
  const read = liveMana(signet([line, "Your commander's colors: {W}{R}{G}"]));
  assert.equal(read.unknown, false);
  assert.ok(livePaymentPlan('{1}{R}', read));
  assert.equal(livePaymentPlan('{1}{U}', read), null);
  assert.equal(liveMana(signet([line])).unknown, true, 'an older bridge: as before');
});

/** A direct seat on a scripted bridge: `script` is what each answer leads to. */
function seat(t, script, { history = [] } = {}) {
  let at = 0, snap = 0;
  const board = () => [{ name: 'Claude', is_you: true, life: 40, hand: script[at].hand ?? [], battlefield: [{ id: 'p5', name: 'Grave-Reaver' }, { id: 'p6', name: 'Diviner' }], graveyard: [] }, { name: 'GPT', life: 40, battlefield: [] }, { name: 'Gemma', life: 40, battlefield: [] }];
  const chair = createHumanSeat({ name: 'Claude', pollMs: 2, beatMs: 1, bridge: { call: async tool => {
    if (tool === 'get_action_choices') return script[at].over ? { game_over: true } : { action_pending: true, ...script[at] };
    if (tool === 'choose_action') { at++; return script[at].over ? { game_over: true } : { action_pending: true, ...script[at] }; }
    if (tool === 'get_game_state') return { available: true, snapshot_id: ++snap, turn: 5, players: board() };
    if (tool === 'get_game_history') return { cursor: at, history: history[at] ?? '' };
    return {};
  } } });
  const asked = async before => { for (let i = 0; i < 500; i++) { const v = chair.view(); if (v.prompt && v.prompt.id !== before) return v; await new Promise(r => setTimeout(r, 4)); } throw new Error('never asked'); };
  t.after(() => chair.finish());
  void chair.run().catch(() => {});
  return { chair, asked };
}
const main = more => ({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T5 Postcombat Main/Postcombat Main (Claude) YOUR_MAIN', stack: [], ...more });
const cultivate = { id: 'p168', name: 'Cultivate', action: 'cast', index: 0 }, other = { id: 'p142', name: 'Millikin', action: 'cast', index: 1 };

test('a direct seat hears that the game cancelled its spell', async t => {
  const s = seat(t, [main({ choices: [cultivate, other], hand: [cultivate, other] }), main({ choices: [other], hand: [cultivate, other] }), { over: true }], { history: ['', '[System] Spell cancelled — not enough mana to complete payment.'] });
  const first = await s.asked();
  s.chair.act(first.prompt.id, { choice: 'p168' });
  const next = await s.asked(first.prompt.id);
  assert.match(next.error, /casting p168 Cultivate and the game cancelled it.*not enough mana.*isn't on offer right now/u);
  assert.match(guestText(next, {}), /cancelled it/u);
});

test('a spell that was cast says nothing', async t => {
  const s = seat(t, [main({ choices: [cultivate], hand: [cultivate] }), main({ choices: [other], hand: [other] }), { over: true }], { history: ['', 'Claude cast Cultivate'] });
  const first = await s.asked();
  s.chair.act(first.prompt.id, { choice: 'p168' });
  assert.equal((await s.asked(first.prompt.id)).error, null);
});

test('whom to attack names the creature it is about', async t => {
  const pick = main({ message: 'Select attackers', context: 'T8 Combat/Declare Attackers (Claude)', choices: ['p5', 'p6'].map((id, index) => ({ id, name: id, choice_type: 'attacker', index })) });
  const s = seat(t, [pick, whom, { ...pick, choices: pick.choices.slice(1) }, whom, { over: true }]);
  const first = await s.asked();
  s.chair.act(first.prompt.id, { attackers: 'p5,p6' });
  const one = await s.asked(first.prompt.id);
  assert.match(one.prompt.note, /whom p5 Grave-Reaver attacks/u);
  s.chair.act(one.prompt.id, { choice: 'p1' });
  assert.match((await s.asked(one.prompt.id)).prompt.note, /whom p6 Diviner attacks/u);
});
