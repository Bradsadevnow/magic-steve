// Environment 65 (2026-12-21): the table made plain for the model, from the first finished four-player game.
import test from 'node:test';
import assert from 'node:assert/strict';
import { combatHits, readableHistory, tableGlance, lastTurns, recentNote } from '../server/magic/table-view.mjs';
import { renderDecision, decodeEntities } from '../server/magic/decide.mjs';

const history = [
  'Turn 25 (PerrieMage3):',
  '  Combat Damage:',
  '    - Steve lost 3 life',
  'Turn 26 (AesiMage1):',
  '  Precombat Main:',
  '    - AesiMage1 cast Sporemound',
  '  Combat Damage:',
  '    - PerrieMage3 lost 5 life',
  '    - PerrieMage3 lost 4 life',
  '    - Steve lost 2 life',
  'Turn 27 (Steve):',
  '  Precombat Main:',
  '    - Steve lost 1 life',
].join('\n');

test('combat damage on a player\'s own turn is that player\'s attack, with a total', () => {
  assert.deepEqual(combatHits(history), [
    { turn: 25, from: 'PerrieMage3', to: 'Steve', amount: 3 },
    { turn: 26, from: 'AesiMage1', to: 'PerrieMage3', amount: 5 },
    { turn: 26, from: 'AesiMage1', to: 'PerrieMage3', amount: 4 },
    { turn: 26, from: 'AesiMage1', to: 'Steve', amount: 2 },
  ]);
  const text = readableHistory(history, { you: 'Steve' });
  assert.match(text, /AesiMage1's attack: PerrieMage3 lost 9 life \(2 hits\)/u);
  assert.match(text, /AesiMage1's attack: Steve \(you\) lost 2 life/u);
  // Life lost outside combat keeps its own line, with no attacker.
  assert.match(text, /Precombat Main:\n {4}- Steve lost 1 life/u);
  assert.equal(lastTurns(history, 1), 'Turn 27 (Steve):\n  Precombat Main:\n    - Steve lost 1 life');
  assert.match(recentNote(4), /round N is turns 4N-3 to 4N/u);
});

const seat = (name, extra = {}) => ({ name, life: 30, library_size: 80, hand_size: 3, battlefield: [], ...extra });
const board = [
  seat('Steve', { is_you: true, is_active: true, battlefield: [
    { id: 'p8', name: 'Lathril, Blade of the Elves', power: 2, toughness: 3, summoning_sick: true },
    { id: 'p101', name: 'Elf Warrior Token', power: 1, toughness: 1 },
  ] }),
  seat('AesiMage1', { battlefield: [
    { id: 'p78', name: 'Beast Token', power: 4, toughness: 4, tapped: true },
    { id: 'p98', name: 'Beast Token', power: 4, toughness: 4, tapped: true },
    { id: 'p12', name: 'Rampaging Baloths', power: 6, toughness: 6, summoning_sick: true, rules: ['Trample', 'Landfall &mdash; Whenever a land you control enters, create a 4/4 green Beast creature token.'] },
  ] }),
  seat('PerrieMage3', { life: -13, has_left: true }),
];

test('the glance says who has what and whose attacks hit whom', () => {
  const lines = tableGlance(board, combatHits(history), { players: 3 }).join('\n');
  assert.match(lines, /^Steve \(you\): 30 life · 2 creatures, 3 power \(3 untapped\)/mu);
  assert.match(lines, /AesiMage1: 30 life · 3 creatures, 14 power \(6 untapped\) · 3 cards in hand · attacks dealt this game: PerrieMage3 9, you 2/u);
  assert.match(lines, /PerrieMage3: OUT OF THE GAME/u);
  assert.match(lines, /Steve \(you\):.*taken from attacks: PerrieMage3 3, AesiMage1 2/u);
});

test('attack decisions: sides are labelled, "All attack" names its creatures, and the sick commander is called out', () => {
  const text = renderDecision({
    action_type: 'GAME_SELECT', context: 'T9 Combat', message: 'Select attackers', response_type: 'select', board,
    choices: [{ id: 'p101', name: 'Elf Warrior Token', choice_type: 'attacker', power: '1', toughness: '1' }, { id: 'all', name: 'All attack', choice_type: 'special' }],
  }, { recent: history, hits: combatHits(history) });
  assert.ok(text.indexOf('══ YOUR SIDE: Steve (you) ══') < text.indexOf('══ OPPONENT: AesiMage1 ══'));
  assert.match(text, /All attack = only p101 Elf Warrior Token \(every creature that can attack\) -> "all"/u);
  assert.match(text, /Can't attack this combat: p8 Lathril, Blade of the Elves \(summoning sick\)\./u);
  assert.match(text, /\(AesiMage1\) \[TAPPED\] 2× Beast Token \(ids p78, p98\) 4\/4/u);
  assert.match(text, /\(AesiMage1\) \[UNTAPPED, SUMMONING SICK: can still block\] p12 Rampaging Baloths/u);
  assert.match(text, /Landfall — Whenever/u);
  assert.doesNotMatch(text, /&mdash;/u);
  assert.match(text, /=== TABLE AT A GLANCE ===/u);
});

test('choosing whom to attack gets the history and the glance, without the mana block', () => {
  const text = renderDecision({
    action_type: 'GAME_TARGET', context: 'T9 Combat', message: 'Select a player, planeswalker, or battle to attack', response_type: 'select', board,
    choices: [{ id: 'p1', name: 'AesiMage1', target_type: 'player' }],
  }, { recent: history, hits: combatHits(history) });
  assert.match(text, /=== RECENT TURNS ===/u);
  assert.match(text, /AesiMage1's attack: PerrieMage3 lost 9 life/u);
  assert.match(text, /=== TABLE AT A GLANCE ===/u);
  assert.doesNotMatch(text, /=== MANA AVAILABLE ===/u);
  assert.equal(decodeEntities('a &bull b &amp; c &#8212;'), 'a • b & c —');
});

test('a spell\'s target pick gets the glance, so the threat is in view when choosing what to remove', () => {
  const text = renderDecision({
    action_type: 'GAME_TARGET', context: 'T5 Main', message: 'Select a nonland permanent an opponent controls', response_type: 'select', board,
    choices: [{ id: 'p12', name: 'Rampaging Baloths', target_type: 'permanent', controller: 'AesiMage1' }],
  }, { hits: combatHits(history) });
  assert.match(text, /=== TABLE AT A GLANCE ===\n[\s\S]*AesiMage1: .*attacks dealt this game: PerrieMage3 9, you 2/u);
});

// Environment 70 (2026-12-22_00-06-58 #49): a dozen empty "Precombat Main:" headers, and repeats of a step header.
test('readable history drops step headers with nothing under them and merges a repeated header', async () => {
  const { readableHistory } = await import('../server/magic/table-view.mjs');
  const text = ['Turn 6 (Steve):', '  Precombat Main:', '  Precombat Main:', '  Precombat Main:', '    - Steve played Arch of Orazca',
    '  Precombat Main:', '    - Steve cast Stonecoil Serpent', '  Combat Damage:', 'Turn 7 (Mage):', '  Draw:'].join('\n');
  assert.equal(readableHistory(text), ['Turn 6 (Steve):', '  Precombat Main:', '    - Steve played Arch of Orazca', '    - Steve cast Stonecoil Serpent', 'Turn 7 (Mage):'].join('\n'));
});
