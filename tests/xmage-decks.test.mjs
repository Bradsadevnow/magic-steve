import test from 'node:test';
import assert from 'node:assert/strict';
import { deckColors } from '../server/magic/workshop.mjs';
import { cleanName, sharedShare } from '../tools/import-xmage-decks.mjs';

const card = (name, cost, type = 'Creature') => [name.toLowerCase(), { name, cost, type }];
const catalog = { byName: new Map([
  card('Noble Hierarch', '{G}'), card('Forest', '', 'Basic Land — Forest'), card('Talisman of Resilience', '{2}', 'Artifact'),
  card('Dismember', '{1}{B/P}{B/P}', 'Instant'), card('Kitchen Finks', '{1}{G/W}{G/W}'), card('Lightning Bolt', '{R}', 'Instant'),
  card('Ornithopter', '{0}', 'Artifact Creature'), card('Blood Crypt', '', 'Land — Swamp Mountain'),
  card('Thought-Knot Seer', '{3}{C}'), card('Eldrazi Linebreaker', '{1}{C}{R}'),
]) };
const list = (...names) => names.map(name => ({ count: 4, name }));

test('deck colors come from what the spells cost, not what lands and mana creatures make', () => {
  // Noble Hierarch makes W/U/G but costs G; lands and colorless artifacts add nothing.
  assert.equal(deckColors(list('Noble Hierarch', 'Forest', 'Talisman of Resilience', 'Blood Crypt'), catalog), 'G');
  // A Phyrexian pip is paid with life: Dismember alone is colorless.
  assert.equal(deckColors(list('Lightning Bolt', 'Dismember'), catalog), 'R');
  // A hybrid pip adds nothing when the deck already plays one of its colors, and both colors when it plays neither.
  assert.equal(deckColors(list('Noble Hierarch', 'Kitchen Finks'), catalog), 'G');
  assert.equal(deckColors(list('Lightning Bolt', 'Kitchen Finks'), catalog), 'WRG');
  assert.equal(deckColors(list('Ornithopter'), catalog), '');
  // A {C} pip is colorless mana of its own, shown first: Eldrazi with a red splash reads ◇R.
  assert.equal(deckColors(list('Thought-Knot Seer', 'Eldrazi Linebreaker'), catalog), 'CR');
  assert.equal(deckColors(list('Thought-Knot Seer'), catalog), 'C');
});

test('XMage file names read as deck names', () => {
  assert.equal(cleanName('Death-S-Shadow.dck'), "Death's Shadow");
  assert.equal(cleanName('Goryo-S-Vengeance.dck'), "Goryo's Vengeance");
  assert.equal(cleanName('4-5c-Omnath.dck'), '4-5c Omnath');
  assert.equal(cleanName('Gruul-Basking-Broodscale-Combo.dck'), 'Gruul Basking Broodscale Combo');
  assert.equal(cleanName('Abzan Midrange TDtB ST Apr 2015.mwDeck.dck'), 'Abzan Midrange TDtB ST Apr 2015');
});

test('duplicates are judged by shared cards, copies counted, over the larger list', () => {
  const a = [{ count: 4, name: 'Lightning Bolt' }, { count: 56, name: 'Mountain' }];
  assert.equal(sharedShare(a, a), 1);
  assert.equal(sharedShare(a, [{ count: 2, name: 'lightning bolt' }, { count: 28, name: 'Mountain' }]), 0.5);
  assert.equal(sharedShare(a, [{ count: 60, name: 'Island' }]), 0);
});
