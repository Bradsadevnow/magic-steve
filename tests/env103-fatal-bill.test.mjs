// Environment 103: "yes" to a bill that loses the game unpaid is never refused for his visible mana. "no" loses anyway.
// From the seven Pact upkeeps refused on environment 95 (first: 2026-12-26_07-28-40 #25).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReply } from '../server/magic/decide.mjs';

const forest = id => ({ id, name: 'Forest', card_types: ['Land'], rules: ['{T}: Add {G}.'], tapped: false });
const TEXT = "At the beginning of your next upkeep, pay {2}{G}{G}. If you don't, you lose the game.";
const debt = { id: 'd1', source: "Summoner's Pact", kind: 'pact', cost: '{2}{G}{G}', fatal: true, status: 'due', bill: 's1', loss: 'you lose the game', when: 'next upkeep' };
const bill = (lands, extra = {}) => ({ action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', message: 'Pay {2}{G}{G}?', context: 'T3 Beginning/Upkeep (Steve)',
  choices: [], obligations: [debt], stack: [{ name: "Summoner's Pact", owner: 'Steve', source_id: 's1', ability_text: TEXT }],
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [], graveyard: [], battlefield: Array.from({ length: lands }, (_, i) => forest(`l${i}`)) }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }], ...extra });

test('"yes" to a Pact bill goes through even when his visible mana looks short', () => {
  const move = validateReply({ choice: 'yes', why: 'pay it' }, bill(2));
  assert.equal(move.ok, true);
  assert.deepEqual(move.args, { choice: 'yes' });
});

test('it goes through when the tracker missed the debt or is off', () => {
  assert.equal(validateReply({ choice: 'yes' }, bill(2, { obligations: [] })).ok, true);
  assert.equal(validateReply({ choice: 'yes' }, bill(2, { obligations: undefined })).ok, true);
});

test('"no" to a Pact he can pay is still refused', () => {
  assert.match(validateReply({ choice: 'no' }, bill(4)).error ?? '', /loses you the game/u);
});

test('an optional payment he cannot make is still refused', () => {
  const draw = { message: 'Pay {2}{G}{G} and draw a card?', obligations: [], stack: [{ name: 'Rock', owner: 'Steve', source_id: 'r', ability_text: 'You may pay {2}{G}{G}. If you do, draw a card.' }] };
  assert.match(validateReply({ choice: 'yes' }, bill(2, draw)).error ?? '', /Visible mana cannot pay/u);
  assert.match(validateReply({ choice: 'yes' }, bill(2, { obligations: [], stack: [{ name: "Summoner's Pact", owner: 'Mage', source_id: 's1', ability_text: TEXT }] })).error ?? '', /Visible mana cannot pay/u);
});
