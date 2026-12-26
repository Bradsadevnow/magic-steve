// Environment 100: creatures pay for convoke and graveyard cards for delve, and he is told what that costs him.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentCheck, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { spellFacts } from '../server/magic/payment-context.mjs';
import { startedCasting } from '../server/magic/play.mjs';

const land = (id, name, color) => ({ id, name, is_land: true, card_types: ['Land'], rules: [`{T}: Add {${color}}.`], tapped: false });
const body = (id, name, power = 1, extra = {}) => ({ id, name, card_types: ['Creature'], rules: [], power: String(power), toughness: '1', tapped: false, summoning_sick: false, ...extra });
const convoke = (field, cost = '{2}{R}{R}') => paymentCheck(field)(cost, spellFacts('Stoke the Flames'));
const mountains = n => Array.from({ length: n }, (_, i) => land(`m${i}`, 'Mountain', 'R'));

test('convoke counts creatures after lands, weakest first, and says they cannot block', () => {
  const r = convoke([...mountains(3), body('a', 'Goblin Guide', 2), body('b', 'Ornithopter', 0)]);
  assert.equal(r.state, 'payable');
  assert.match(r.note, /convoke: 1 of your creatures taps \(Ornithopter\) and can't block/u);
  assert.doesNotMatch(convoke([...mountains(4), body('a', 'Goblin Guide', 2)]).note, /convoke/u, 'lands alone pay');
  assert.equal(convoke([...mountains(3), body('a', 'Goblin Guide', 2, { tapped: true })]).state, 'not_payable');
  assert.equal(convoke([...mountains(3), body('a', 'Goblin Guide', 2, { summoning_sick: true })]).state, 'payable', 'summoning sick is fine');
});

test('a creature pays a color only if it is that color', () => {
  const field = c => [land('w', 'Wastes', 'C'), land('w2', 'Wastes', 'C'), land('m', 'Mountain', 'R'), c];
  assert.equal(convoke(field(body('a', 'Goblin Guide', 2))).state, 'payable');
  const elf = convoke(field(body('a', 'Young Wolf', 1)));
  assert.equal(elf.state, 'not_payable');
  assert.match(elf.note, /missing \{R\}, even tapping 1 creature for convoke/u);
  assert.equal(convoke(field(body('t', 'Goblin Token', 1, { token: true }))).state, 'unchecked', 'an old bridge sends no color');
  assert.equal(convoke(field(body('t', 'Goblin Token', 1, { token: true, colors: 'R' }))).state, 'payable');
  assert.equal(paymentCheck(field(body('a', 'Goblin Guide', 2)))('{2}{R}{R}', spellFacts('Lightning Bolt')).state, 'not_payable', 'no convoke, no change');
});

test('delve pays generic only and says what leaves the graveyard', () => {
  const yard = n => Array.from({ length: n }, (_, i) => ({ id: `g${i}`, name: 'Opt', rules: ['Scry 1.'] }));
  const say = (lands, graveyard) => paymentCheck(Array.from({ length: lands }, (_, i) => land(`i${i}`, 'Island', 'U')), {}, graveyard)('{5}{U}{U}', spellFacts('Murktide Regent'));
  assert.match(say(2, yard(6)).note, /delve: exiles 5 of the 6 cards in your graveyard for \{5\}, your mana pays \{U\}\{U\}/u);
  assert.match(say(4, yard(3)).note, /exiles 3 of the 3 cards.*pays \{U\}\{U\}\{2\}/u);
  assert.equal(say(1, yard(9)).state, 'not_payable');
  assert.match(say(3, yard(2)).note, /even exiling 2 graveyard cards for delve/u);
  assert.match(say(7, yard(1)).note, /delve: exiles 1/u, 'the bridge exiles before it taps lands');
  assert.doesNotMatch(say(7, []).note, /delve/u);
  assert.match(say(2, [...yard(4), { id: 'f', name: 'Think Twice', rules: ['Flashback {2}{U}'] }]).note, /could still use/u);
});

const CHORD = { id: 'p39', name: 'Chord of Calling', mana_cost: '{X}{G}{G}{G}', card_types: ['Instant'], rules: ['Convoke (Your creatures can help cast this spell.)', 'Search your library for a creature card with mana value X or less, put it onto the battlefield, then shuffle.'] };
const main = field => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  choices: [{ id: 'p39', name: CHORD.name, action: 'cast', mana_cost: CHORD.mana_cost }], stack: [],
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [CHORD], graveyard: [], battlefield: field }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }] });
const forests = n => Array.from({ length: n }, (_, i) => land(`f${i}`, 'Forest', 'G'));

test('Chord of Calling: creatures count toward X, and an X past all of it is refused', () => {
  const field = [...forests(4), body('a', 'Young Wolf'), body('b', 'Young Wolf')];
  assert.match(renderDecision(main(field)), /affordable X = 0–3/u);
  const casting = startedCasting(main(field), { args: { choice: 'p39' } }, 'x', 'steve', 1);
  assert.equal(casting.helped, true);
  const ask = { ...main(field), action_type: 'GAME_GET_AMOUNT', response_type: 'amount', message: 'Announce the value for {X} (source: Chord of Calling)', choices: [], min: 0, max: 99, casting };
  assert.equal(validateReply({ amount: 3 }, ask).ok, true);
  assert.match(validateReply({ amount: 4 }, ask).error, /X up to 3; X = 4 cannot be paid/u);
  assert.match(renderDecision(ask), /counting 2 creatures that can each pay \{1\}/u);
});

test('another cost modifier keeps X unverified', () => {
  const field = [...forests(4), body('a', 'Young Wolf'), { id: 't', name: 'Thalia', card_types: ['Creature'], power: '2', toughness: '1', tapped: true, rules: ['Noncreature spells cost {1} more to cast.'] }];
  const casting = startedCasting(main(field), { args: { choice: 'p39' } }, 'x', 'steve', 1);
  assert.equal(casting.costUncertain, true);
  assert.equal(casting.helped, undefined);
});
