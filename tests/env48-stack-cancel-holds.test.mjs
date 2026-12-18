// Environment 48: abilities on the stack, casts cancelled from inside, and hold defaults by card type (2026-12-18).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision } from '../server/magic/decide.mjs';
import { targetCancel, cancelledCastLine } from '../server/magic/play.mjs';
import { defaultHoldActions } from '../server/magic/plans.mjs';
import { magicMinTokens, magicTimeoutMs } from '../server/llm.mjs';

const board = [
  { name: 'Steve', is_you: true, life: 16, hand: [{ id: 'p3', name: 'Fatal Push', mana_cost: '{B}' }, { id: 'p91', name: 'Wooded Foothills', is_land: true }],
    battlefield: [{ id: 'p4', name: 'Nethergoyf', power: '5', toughness: '6', tapped: true }] },
  { name: 'Steven', life: 3, hand: [], battlefield: [] },
];
const phoenixText = "At the beginning of combat on your turn, if you've cast three or more instant and sorcery spells this turn, return this card from your graveyard to the battlefield.";

test('a trigger on the stack is the card\'s ability, and its controller is not called its target', () => {
  const out = renderDecision({ message: 'Play instants and activated abilities', context: 'T8 Combat/Begin Combat (Steven)', board,
    choices: [{ id: 'p3', name: 'Fatal Push', action: 'cast' }],
    stack: [{ owner: 'Steven', name: 'Arclight Phoenix', source_card: 'Arclight Phoenix', ability_text: phoenixText, targets: [{ name: 'Steven', id: 'p2' }] },
      { owner: 'Steven', name: 'Lava Dart', targets: [{ name: 'Steve (you)', id: 'p1' }] }] });
  const line = out.split('\n').find(l => l.startsWith('Stack:'));
  assert.match(line, /^Stack: Arclight Phoenix's ability \(Steven's\) — At the beginning of combat/u);
  assert.doesNotMatch(line, /ability \(Steven's\) → Steven/u);
  assert.match(line, /Lava Dart/u);
});

test('passing the target of a spell he started is told back with what was offered, and counted', () => {
  const casting = { id: 'p3', name: 'Fatal Push', action: 'cast' };
  const p = { message: 'Select a creature', required: false, can_cancel: true, board, choices: [{ id: 'p4', name: 'Nethergoyf', target_type: 'permanent' }] };
  const c = { ...targetCancel(casting, p, { n: 81, turn: 8 }), times: 3 };
  assert.equal(cancelledCastLine(c), 'You started casting p3 Fatal Push and passed at "Select a creature", so it was cancelled. '
    + 'The only choice offered was p4 Nethergoyf (your permanent). That is 3 times this turn.');
  assert.equal(targetCancel(null, p), null, 'nothing being cast');
  assert.equal(targetCancel(casting, { ...p, message: 'Play spells and abilities', action_type: 'GAME_SELECT' }), null, 'a priority stop is not inside the cast');
});

test('a hold without actions defaults by card type', () => {
  assert.deepEqual(defaultHoldActions([{ id: 'p3' }], board), ['cast', 'activate']);
  assert.deepEqual(defaultHoldActions([{ id: 'p91' }], board), ['play_land']);
  assert.deepEqual(defaultHoldActions([{ id: 'p3' }, { id: 'p91' }], board), ['play_land', 'cast', 'activate']);
  const unflagged = [{ ...board[0], hand: [{ id: 'p14', name: 'Mountain' }] }, board[1]];
  assert.deepEqual(defaultHoldActions([{ id: 'p14' }], unflagged), ['play_land', 'cast', 'activate'], 'no is_land and no cost: unknown, all three');
});

test('the Magic token floor is a setting, and the timeout grows with it', () => {
  assert.equal(magicMinTokens({}), 4096);
  assert.equal(magicMinTokens({ MAGIC_MIN_TOKENS: '8192' }), 8192);
  assert.equal(magicMinTokens({ MAGIC_MIN_TOKENS: 'lots' }), 4096);
  assert.equal(magicMinTokens({ MAGIC_MIN_TOKENS: '100000' }), 32768);
  assert.equal(magicTimeoutMs({}), 120000);
  assert.equal(magicTimeoutMs({ MAGIC_MIN_TOKENS: '8192' }), 240000);
});
