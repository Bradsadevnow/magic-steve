// Full-art card faces on the Table (Brad, 2026-12-18): the words each face shows, and which cards stay tiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardColors, cleanRules, faceWords, frameTint, isBasicLand, manaPips, textSize } from '../public/js/card-face.js';

test('basic lands stay tiles; every other card gets a face', () => {
  for (const n of ['Mountain', 'Snow-Covered Swamp', 'Wastes']) assert.equal(isBasicLand(n), true, n);
  for (const n of ['Wooded Foothills', 'Underground Mortuary', 'Fatal Push', '']) assert.equal(isBasicLand(n), false, n);
});

test('mana pips and frame colors come from the cost, or from the mana a land adds', () => {
  assert.deepEqual(manaPips('{1}{R}{G/P}'), ['1', 'R', 'G/P']);
  assert.deepEqual(cardColors('{1}{R}{G/P}'), ['R', 'G']);
  assert.deepEqual(cardColors('', '({T}: Add {B} or {G}.) This land enters tapped.'), ['B', 'G']);
  assert.deepEqual(cardColors('', '{T}, Pay 1 life, Sacrifice this land: Search your library'), []);
  assert.equal(frameTint(['B']), 'black');
  assert.equal(frameTint(['B', 'G']), 'multi');
  assert.equal(frameTint([]), 'colorless');
});

test('a face prefers Oracle text, and cleans XMage\'s rules when there is none', () => {
  const push = { name: 'Fatal Push', mana_cost: '{B}', rules: ['Destroy target creature if it has mana value 2 or less.: Revolt &mdash; Destroy that creature', ': ', 'ICON_BADA permanent left'] };
  assert.equal(cleanRules(push.rules), 'Destroy target creature if it has mana value 2 or less.\nRevolt — Destroy that creature');
  const info = { type_line: 'Instant', oracle_text: 'Destroy target creature if it has mana value 2 or less.' };
  assert.deepEqual(faceWords(push, info), { title: 'Fatal Push', cost: '{B}', typeLine: 'Instant', text: info.oracle_text });
});

test('a stack ability is its source\'s ability, with only the ability\'s text', () => {
  const w = faceWords({ name: 'Arclight Phoenix' }, null, { ability: 'At the beginning of combat on your turn, return this card.' });
  assert.equal(w.title, "Arclight Phoenix's ability");
  assert.equal(w.typeLine, 'Triggered ability');
  assert.equal(w.cost, '');
});

test('long text gets a smaller size class', () => {
  assert.equal(textSize('Flash'), 'short');
  assert.equal(textSize('x'.repeat(400)), 'epic');
});
