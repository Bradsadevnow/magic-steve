// Mulligans (Brad, 2026-12-23): what a mulligan costs, and what an opening hand's own mana does by turn. Hands are from
// the overnight Abzan Armor batch, where Gemma mulliganed to three cards in four games.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mulliganLines, openingManaLines, openingManaPlan } from '../server/magic/opening-mana.mjs';
import { mulliganCoverage } from '../server/memory-extraction.mjs';
import { renderDecision } from '../server/magic/decide.mjs';

const land = (name, rules) => ({ name, is_land: true, ...(rules && { rules }) });
const spell = (name, mana_cost, rules = [], pt = null) => ({ name, mana_cost, rules, ...(pt && { power: pt[0], toughness: pt[1] }) });
const plains = land('Plains', ['{T}: Add {W}.']);
const swamp = land('Swamp', ['{T}: Add {B}.']);
const forest = land('Forest', ['{T}: Add {G}.']);
const farmland = land('Overgrown Farmland', ['{this} enters tapped unless you control two or more other lands.', '{T}: Add {G}.', '{T}: Add {W}.']);
const temple = land('Temple of Malady', ['{this} enters tapped.', 'When {this} enters, scry 1.', '{T}: Add {B} or {G}.']);
const mire = land('Twilight Mire', ['{T}: Add {C}.', '{B/G}, {T}: Add {B}{B}, {B}{G}, or {G}{G}.']);
const solRing = spell('Sol Ring', '{1}', ['{T}: Add {C}{C}.']);
const signet = spell('Selesnya Signet', '{2}', ['{1}, {T}: Add {G}{W}.']);
const battlement = spell('Overgrown Battlement', '{1}{G}', ['Defender', '{T}: Add {G} for each creature you control with defender.'], ['0', '4']);
const shalai = spell('Shalai, Voice of Plenty', '{3}{W}', ['Flying'], ['3', '4']);
const formation = spell('Assault Formation', '{1}{G}', ['Each creature you control assigns combat damage equal to its toughness rather than its power.']);
const citadel = land('Sandsteppe Citadel', ['{this} enters tapped.', '{T}: Add {W}, {B}, or {G}.']);

test('a mulligan says what he holds, what it leaves, and what it costs; the first one is free', () => {
  const paid = mulliganLines('Mulligan down to 5 cards?', 6).join('\n');
  assert.match(paid, /You hold 6 cards\. "no" keeps them/u);
  assert.match(paid, /draws a new random 7, and puts 2 cards of it on the bottom: you start with 5 cards/u);
  assert.match(paid, /costs 1 card for the whole game: 6 now, 5 after\. A mulligan never gives you more cards/u);
  const free = mulliganLines('Mulligan for free, draw another 7 cards?', 7).join('\n');
  assert.match(free, /This mulligan is free: you keep all 7/u);
  assert.match(free, /each later one puts one more card on the bottom \(6, then 5/u);
  assert.deepEqual(mulliganLines('Select a card (1 more) to put on the bottom of your library', 7), []);
});

test('Sol Ring and a tapped dual are mana on time: the hand he sent back casts two 4-drops on turn 3', () => {
  const plan = openingManaPlan([plains, farmland, solRing, shalai], ['Felothar the Steadfast']);
  assert.deepEqual(plan.manaByTurn, [2, 3, 4, 4]);
  assert.equal(plan.spells.find(s => s.name === 'Sol Ring').turn, 1);
  assert.equal(plan.spells.find(s => s.name === 'Shalai, Voice of Plenty').turn, 3);
  assert.deepEqual(plan.conditions, ['Overgrown Farmland needs 2 other lands down to enter untapped']);
});

test('a rock never pays for itself, and a Signet\'s {1} comes from another source', () => {
  // One tapped land and Sol Ring: the land pays for the Ring, so Assault Formation's {G} waits for turn 3.
  const ring = openingManaPlan([citadel, solRing, formation], []);
  assert.equal(ring.spells.find(s => s.name === 'Assault Formation').turn, 3);
  // A one-land hand can't cast a Signet at all.
  const one = openingManaPlan([temple, signet, battlement], []);
  assert.equal(one.spells.find(s => s.name === 'Selesnya Signet').turn, null);
  assert.equal(one.spells.find(s => s.name === 'Overgrown Battlement').turn, null);
});

test('a mana creature helps from the turn after it lands', () => {
  const plan = openingManaPlan([forest, swamp, battlement, shalai], []);
  assert.equal(plan.spells.find(s => s.name === 'Overgrown Battlement').turn, 2);
  assert.deepEqual(plan.manaByTurn.slice(0, 3), [1, 2, 3]);
});

test('a filter land\'s ability is conditional: the harness can\'t pay with it yet', () => {
  const lines = openingManaLines([plains, swamp, mire, battlement], []).join('\n');
  assert.match(lines, /Conditional, only through Twilight Mire's filter ability/u);
  assert.match(lines, /Overgrown Battlement \{1\}\{G\} on turn 2/u);
});

test('the mulligan prompt carries both sections in place of the first-land-drop check', () => {
  const rendered = renderDecision({ action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', message: 'Mulligan down to 6 cards?', context: 'Round 1 ()',
    board: [{ is_you: true, name: 'Steve', life: 40, hand: [plains, farmland, solRing, shalai], battlefield: [] }], choices: [] }, { feasibility: true });
  assert.match(rendered, /=== MULLIGAN ===\nYou hold 4 cards/u);
  assert.match(rendered, /=== OPENING HAND MANA ===\nThis hand has 2 lands and 1 mana piece \(Sol Ring\)/u);
  assert.doesNotMatch(rendered, /Printed spell costs covered|usually wants 3 or 4/u);
});

test('mulligan coverage names what a deck\'s mulligan beliefs leave out', () => {
  const m = fact => ({ category: 'mulligan', fact });
  assert.match(mulliganCoverage([m('Steve believes the ideal opening hand has 3-4 lands.'), m('Steve believes he should mulligan one-land hands.')])[0].why,
    /the weakest hand still worth keeping, or how the bar changes at six or five cards/u);
  assert.deepEqual(mulliganCoverage([m('Steve believes the ideal hand has 3 lands.'), m('Steve believes three lands is the default keep.'),
    m('Steve believes he should mulligan one-land hands.'), m('Steve believes at six cards a two-land hand with a play is a keep.')]), []);
});
