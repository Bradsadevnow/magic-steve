import assert from 'node:assert/strict';
import test from 'node:test';
import { validateReply } from '../server/magic/decide.mjs';
import { abilityChoice, checkPayment } from '../server/magic/mana-payment.mjs';

const land = (id, name, rule) => ({ id, name, tapped: false, is_land: true, card_types: ['Land'], rules: [rule] });
const speaker = { name: 'Formidable Speaker', index: 1, action: 'activate', id: 'p48', playable_abilities: ['{1}, {T}: Untap another target permanent.'] };
const ask = (choices = [speaker]) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', pass_legal: true, choices,
  board: [{ name: 'Claude', is_you: true, hand: [], mana_pool: {}, battlefield: [land('p1', 'Forest', '{T}: Add {G}.'), land('p2', 'Mountain', '{T}: Add {R}.'), { id: 'p48', name: 'Formidable Speaker', tapped: false, card_types: ['Creature'], rules: ['{T}: Add {G}.', '{1}, {T}: Untap another target permanent.'] }] }] });

// 2026-12-30_19-59-51, round 6: the basic Forest was named twice and refused twice, and the main phase was lost.
test('a named land pays an activated ability', () => {
  const move = validateReply({ choice: 'p48', mana_plan: 'p2', auto_tap: false, why: 'keep the Forest' }, ask());
  assert.equal(move.ok, true, move.error);
  assert.equal(move.args.mana_plan, 'p2');
  assert.equal(abilityChoice(ask(), '1').mana_cost, '{1}');
});

test('a source that taps itself for the ability can’t pay for it too', () => {
  const check = checkPayment({ choice: 'p48', mana_plan: 'p48', auto_tap: false }, ask());
  assert.equal(check.ok, false);
  assert.match(check.message, /taps itself/u);
});

test('a land isn’t named to pay for its own ability', () => {
  const nexus = { name: 'Inkmoth Nexus', index: 0, action: 'activate', id: 'p5', playable_abilities: ['{1}: {this} becomes a 1/1 creature.'] };
  const p = ask([nexus]);
  p.board[0].battlefield.push(land('p5', 'Inkmoth Nexus', '{T}: Add {C}.'));
  const move = validateReply({ choice: 'p5', mana_plan: 'p5', auto_tap: false, why: 'x' }, p);
  assert.equal(move.ok, false);
  assert.match(move.error, /its own ability.*"mana_plan": "p1"/u);
  assert.doesNotMatch(move.error, /p5 Inkmoth/u);
});

test('a plan on something that costs nothing is dropped, not refused', () => {
  const play = { name: 'Island', index: 0, action: 'land', id: 'p9', playable_abilities: ['Play Island'] };
  const move = validateReply({ choice: 'p9', mana_plan: 'p1', auto_tap: false, why: 'land' }, ask([play]));
  assert.equal(move.ok, true, move.error);
  assert.equal(move.args.mana_plan, undefined);
  assert.equal(move.plan_set_aside.name, 'Island');
});

test('with two abilities on the card no plan is sent, because the bridge would take the first', () => {
  const two = { ...speaker, playable_abilities: [...speaker.playable_abilities, '{3}: Draw a card.'] };
  assert.equal(abilityChoice(ask([two]), 'p48'), null);
  const move = validateReply({ choice: 'p48', mana_plan: 'p2', auto_tap: false, why: 'x' }, ask([two]));
  assert.equal(move.ok, true, move.error);
  assert.equal(move.args.mana_plan, undefined);
});
