import assert from 'node:assert/strict';
import test from 'node:test';
import { counterWords, faceHtml, keywords, landChange, landLines, landMana, missingMana, rulesText, untold } from '../public/js/card-tile.js';

const land = (name, rules, tapped = false) => ({ name, rules, tapped });
const island = land('Island', ['{T}: Add {U}.']);
const vents = land('Steam Vents', ['{T}: Add {U}.']);   // under Harbinger of the Seas
const bolt = { name: 'Lightning Bolt', mana_cost: '{R}', rules: ['{this} deals 3 damage to any target.'] };

test('a card in hand says which color is missing, and stays quiet when unsure', () => {
  assert.equal(missingMana(bolt, { battlefield: [island, vents] }), 'No red mana');
  assert.equal(missingMana(bolt, { battlefield: [land('Mountain', ['{T}: Add {R}.'], true)] }), 'Red mana is tapped');
  assert.equal(missingMana(bolt, { battlefield: [land('Mountain', ['{T}: Add {R}.'])] }), '');
  assert.equal(missingMana(bolt, { battlefield: [island], mana_pool: { red: 1 } }), '', 'floating red counts');
  assert.equal(missingMana(bolt, { battlefield: [island, land('Mana Confluence', ['{T}, Pay 1 life: Add one mana of any color.'])] }), '');
  assert.equal(missingMana({ name: 'Flare', mana_cost: '{U}{U}', rules: ['You may sacrifice a creature rather than pay this spell\'s mana cost.'] }, { battlefield: [] }), '');
});

test('a land says what it taps for once something has changed it', () => {
  const card = { name: 'Steam Vents', type_line: 'Land — Island Mountain', oracle_text: 'As Steam Vents enters, you may pay 2 life.' };
  assert.equal(landMana(vents.rules), '{U}');
  assert.equal(landChange('{U}', card), 'Taps for {U} now');
  assert.equal(landChange('{U}{R}', card), '');
  assert.equal(landChange('{U}', null), '', 'nothing is claimed before the catalog answers');
  assert.deepEqual(landLines(['{T}: Add {C}.', '{2}, {T}: Draw a card.'], 'Bonders\' Enclave'), ['{2}, {T}: Draw a card.']);
});

test('rules read as sentences, Sagas drop the chapters already told, and crowded cards keep their keywords', () => {
  assert.deepEqual(rulesText(['<i>Flying</i>', '{this} can&#39;t block.'], 'Skaab, the Late'), ['Flying', 'Skaab can\'t block.']);
  assert.deepEqual(untold(['I — One', 'II — Two', 'III — Three'], 2), ['II — Two', 'III — Three']);
  assert.deepEqual(keywords(['Flying, vigilance', 'Ward {2}', 'When this enters, draw a card.']), ['Flying', 'Vigilance', 'Ward 2']);
  assert.deepEqual(counterWords({ name: 'Bear', counters: { '+1/+1': 2, loyalty: 3 }, rules: [] }), ['+1/+1 ×2']);
});

test('the face escapes what the game sends and shows words only at the size that has room', () => {
  const c = { name: 'Bad <b>', cost: '{1}{R}', lines: ['Flying', 'Deals 3 <script> damage.'], pt: '2/2' };
  const full = faceHtml(c);
  assert.doesNotMatch(full, /<script>|Bad <b>/u);
  assert.match(full, /Deals 3/u);
  assert.match(full, /cf-pt">2\/2/u);
  assert.doesNotMatch(faceHtml(c, 'words'), /Deals 3/u);
  assert.match(faceHtml(c, 'words'), /Flying/u);
});
