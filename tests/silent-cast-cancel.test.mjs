// 2026-12-21: Kozilek's Command at X = 1 for "exile target creature with mana value X or less" when the only creature
// was Fear of Missing Out (mana value 2). XMage dropped the spell after the modes with nothing logged, and Steve cast it
// the same way 16 times (2026-12-21_13-53-05_knowledge, decisions 57-129). Boards here mirror decisions 58-61.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, noteManaChoice } from '../server/magic/decide.mjs';
import { silentCancel, cancelledCastLine } from '../server/magic/play.mjs';
import { manaValueTargetNote } from '../server/magic/mode-choice.mjs';
import { cardManaValue } from '../server/magic/static-facts.mjs';

const command = { id: 'p13', name: "Kozilek's Command", mana_cost: '{X}{C}{C}', playable: true,
  rules: ['Choose two &mdash;: &bull Target player creates X 0/1 colorless Eldrazi Spawn creature tokens with "Sacrifice this token: Add {C}.": &bull Target player scries X, then draws a card.: &bull Exile target creature with mana value X or less.: &bull Exile up to X target cards from graveyards.: '] };
const fear = { id: 'p35', name: 'Fear of Missing Out', card_types: ['Enchantment', 'Creature'], power: '2', toughness: '3', summoning_sick: true,
  rules: ['When {this} enters, discard a card, then draw a card.'] };
const board = (hand = [command]) => [
  { name: 'Mage', life: 18, library_size: 49, hand_size: 3, battlefield: [fear, { id: 'p58', name: 'Polluted Delta', is_land: true }], graveyard: [] },
  { name: 'Steve', is_you: true, is_active: true, life: 17, library_size: 47, hand,
    battlefield: [{ id: 'p40', name: 'Forest', is_land: true }, { id: 'p62', name: "Urza's Power Plant", is_land: true },
      { id: 'p15', name: 'Talisman of Resilience', rules: ['{T}: Add {C}.', '{T}: Add {B}. {this} deals 1 damage to you.', '{T}: Add {G}. {this} deals 1 damage to you.'] }] },
];
const priority = (hand) => ({ action_type: 'GAME_SELECT', message: 'Play instants and activated abilities', context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  board: board(hand), stack: [{ owner: 'Steve', name: 'Trinisphere' }], choices: [{ id: 'p13', name: "Kozilek's Command", action: 'cast', mana_cost: '{X}{C}{C}' }] });
const modes0 = [{ index: 0, description: 'Target player creates X 0/1 colorless Eldrazi Spawn creature tokens with "Sacrifice this token: Add {C}."' },
  { index: 1, description: 'Target player scries X, then draws a card.' }, { index: 2, description: 'Exile target creature with mana value X or less.' },
  { index: 3, description: 'Exile up to X target cards from graveyards.' }, { index: 4, description: 'Cancel' }];
const modes1 = [modes0[0], modes0[1], { index: 2, description: '4. Exile up to X target cards from graveyards.' }, { index: 3, description: 'Cancel' }];

test('a battlefield permanent shows its cost and mana value from the catalog', () => {
  const out = renderDecision(priority([command]));
  assert.match(out, /p35 Fear of Missing Out \{1\}\{R\} \(MV 2\) 2\/3/u);
  assert.doesNotMatch(out, /Polluted Delta \{/u, 'lands get no cost');
  assert.equal(cardManaValue({ name: 'Not A Real Card Name' }), null, 'unknown cards claim nothing');
});

test('the X announcement says what X each opposing creature needs and that X = 1 reaches none', () => {
  const out = renderDecision({ action_type: 'GAME_GET_AMOUNT', message: "Announce the value for {X} (source: Kozilek's Command)", response_type: 'amount',
    context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', board: board(), min: 0, max: 1,
    casting: { id: 'p13', name: "Kozilek's Command", action: 'cast', cost: '{X}{C}{C}' } });
  assert.match(out, /"Exile target creature with mana value X or less\.": p35 Fear of Missing Out is mana value 2, so it needs X = 2 or more\./u);
});

test('at the X announcement an available own target does not imply a cancelled cast', () => {
  const state = board();
  state[1].battlefield = [
    { id: 'p40', name: 'Forest', is_land: true },
    { id: 'p61', name: 'Wastes', is_land: true },
    { id: 'p62', name: 'Wastes', is_land: true },
    { id: 'p99', name: 'Walking Ballista', card_types: ['Creature', 'Artifact'], power: '1', toughness: '1' },
  ];
  const p = { action_type: 'GAME_GET_AMOUNT', message: "Announce the value for {X} (source: Kozilek's Command)", response_type: 'amount',
    context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', board: state, min: 0, max: 1,
    casting: { id: 'p13', name: "Kozilek's Command", action: 'cast', cost: '{X}{C}{C}' } };
  const out = renderDecision(p);
  assert.match(out, /only your own p99 Walking Ballista \(MV 0\) would be a legal target/u);
  assert.doesNotMatch(out, /this mode has no legal target/u);
});

test('at the mode choice, a known X marks the mode with no legal target', () => {
  const casting = { id: 'p13', name: "Kozilek's Command", action: 'cast', cost: '{X}{C}{C}' };
  noteManaChoice(casting, { message: "Announce the value for {X} (source: Kozilek's Command)", board: board(), casting }, { amount: 1 });
  assert.equal(casting.x, 1);
  assert.equal(casting.cost, '{1}{C}{C}');
  const out = renderDecision({ action_type: 'GAME_CHOOSE_ABILITY', message: "Choose mode (selected 0 of 2, min 2): Kozilek's Command",
    context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', board: board(), choices: modes0, casting });
  assert.match(out, /Exile target creature with mana value X or less\. \(at X = 1 no opposing creature has mana value 1 or less \(p35 Fear of Missing Out \(MV 2\)\), so this mode has no legal target and the game cancels the spell\) -> "2"/u);
  assert.equal(manaValueTargetNote('Exile target creature with mana value X or less.', 2, board(), cardManaValue).legal, true);
  noteManaChoice(casting, { message: "Choose mode (selected 0 of 2, min 2): Kozilek's Command", choices: modes0 }, { choice: '2' });
  noteManaChoice(casting, { message: "Choose mode (selected 1 of 2, min 2): Kozilek's Command", choices: modes1 }, { choice: '2' });
  assert.deepEqual(casting.modes, ['Exile target creature with mana value X or less.', 'Exile up to X target cards from graveyards.']);
});

test('back at priority with the card in hand and nothing logged, the cancel is told with the reason', () => {
  const casting = { id: 'p13', name: "Kozilek's Command", action: 'cast', x: 1,
    modes: ['Exile target creature with mana value X or less.', 'Exile up to X target cards from graveyards.'] };
  const c = silentCancel(casting, priority([command]), '', { n: 61, turn: 4 });
  assert.equal(c.kind, 'silent');
  assert.equal(c.cause, 'no_legal_target');
  assert.equal(cancelledCastLine({ ...c, times: 2 }),
    "You started casting p13 Kozilek's Command (X = 1; modes: Exile target creature with mana value X or less. + Exile up to X target cards from graveyards.) "
    + 'and the game cancelled it before casting finished: it is still in your hand. '
    + 'Why: "Exile target creature with mana value X or less." at X = 1 no opposing creature has mana value 1 or less (p35 Fear of Missing Out (MV 2)), '
    + 'so this mode has no legal target and the game cancels the spell. That is 2 times this turn. Change X or the modes, or choose another action.');
  assert.equal(silentCancel(casting, priority([command]), "Steve cast Kozilek's Command"), null, 'logged as cast');
  assert.equal(silentCancel(casting, priority([]), ''), null, 'left the hand');
  const onStack = { ...priority([command]), stack: [{ owner: 'Steve', name: "Kozilek's Command" }] };
  assert.equal(silentCancel(casting, onStack, ''), null, 'on the stack');
  assert.equal(silentCancel({ ...casting, action: 'activate' }, priority([command]), ''), null, 'activations are not judged');
  const paid = silentCancel({ id: 'p13', name: "Kozilek's Command", action: 'cast', x: 2 }, priority([command]),
    '[System] Spell cancelled — not enough mana to complete payment.');
  assert.match(paid.why, /The game log says: "Spell cancelled — not enough mana to complete payment\."/u);
});

test('a choice cancelled twice this turn is marked on its legal-choice line, and stays legal', () => {
  const p = priority([command]);
  const marked = renderDecision(p, { cancelledChoices: new Map([['p13', { times: 2, why: 'no legal target at X = 1' }]]) });
  assert.match(marked, /-> "p13".*\[the game cancelled this 2 times this turn \(no legal target at X = 1\); check what has changed before trying again\]/u);
  const once = renderDecision(p, { cancelledChoices: new Map([['p13', { times: 1 }]]) });
  assert.doesNotMatch(once, /the game cancelled this/u);
});
