// Environment 85: the payment gaps the environment-83 harness report showed (Eldrazi batch, 2026-12-23).
import test from 'node:test';
import assert from 'node:assert/strict';
import { noteManaChoice, paymentLines, validateReply } from '../server/magic/decide.mjs';
import { pendingMana } from '../server/magic/mana-payment.mjs';
import { modifierExcludes, mvThreshold, spellFacts } from '../server/magic/payment-context.mjs';

const TERRITORY = ['As {this} enters, choose a creature type.', '{T}: Add {C}.',
  '{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type.', 'Chosen type: Eldrazi'];
const territory = (id, tapped = false) => ({ id, name: 'Unclaimed Territory', tapped, card_types: ['Land'], rules: TERRITORY });
const HERALD = 'Colorless spells you cast with mana value 7 or greater cost {1} less to cast.';
const board = field => [{ name: 'Steve', is_you: true, battlefield: field, hand: [] }, { name: 'Mage', battlefield: [] }];
const picker = (field, casting) => ({ action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose spell or ability to play: Unclaimed Territory',
  choices: [{ index: 0, description: '{T}: Add {C}.' }, { index: 1, description: TERRITORY[2] }], board: board(field), casting });

test('identical same-name lands stand for each other; lands that differ stay unknown', () => {
  const casting = { id: 'p16', name: 'Wastescape Battlemage', action: 'cast', cost: '{1}{C}', spell: spellFacts('Wastescape Battlemage') };
  assert.equal(pendingMana(picker([territory('p14'), territory('p38')], casting)).card?.id, 'p14');
  const other = { ...territory('p38'), rules: [...TERRITORY.slice(0, 3), 'Chosen type: Drone'] };
  assert.equal(pendingMana(picker([territory('p14'), other], casting)).card, null, 'a different chosen type is a different land');
});

test('any-color mana paid into a cost with no matching pip counts as generic, and the stranding mode is refused', () => {
  const field = [territory('p14'), territory('p38')];
  const casting = { id: 'p16', name: 'Wastescape Battlemage', action: 'cast', cost: '{1}{C}', spell: spellFacts('Wastescape Battlemage'),
    untapped: ['p14', 'p38'], manaSources: field, initialMana: [] };
  const first = picker(field, casting);
  assert.match(paymentLines(first, casting).join('\n'), /"1" \{T\} → one mana of any color\. Keeps the spell payable\./);
  noteManaChoice(casting, first, { choice: '1' });
  assert.ok(casting.chosen.p14, 'the colored mana is recorded');
  const second = picker([territory('p14', true), territory('p38')], casting);
  const text = paymentLines(second, casting).join('\n');
  assert.match(text, /Still owed: \{C\}\./);
  assert.match(text, /"0" \{T\} → \{C\}\. Keeps the spell payable\./);
  assert.match(text, /"1" \{T\} → one mana of any color\. Leaves the cost unpayable\./);
  const refused = validateReply({ choice: '1', why: 'pay the kicker' }, second);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /still owed \{C\}.*Choose "0" instead/);
  assert.equal(validateReply({ choice: '0', why: 'x' }, second).ok, true);
});

test('a cost modifier is ignored when its own text excludes the spell', () => {
  assert.equal(modifierExcludes(HERALD, spellFacts('Wastescape Battlemage')), true, 'mana value 2 is under 7');
  assert.equal(modifierExcludes(HERALD, spellFacts('World Breaker')), false);
  assert.equal(modifierExcludes(HERALD, spellFacts('Lightning Bolt')), true, 'not colorless');
  assert.equal(modifierExcludes(HERALD, spellFacts("Kozilek's Command")), false, 'an X spell has no fixed mana value');
  assert.equal(modifierExcludes('Noncreature spells cost {1} more to cast.', spellFacts('Thought-Knot Seer')), true);
  assert.equal(modifierExcludes('Spells your opponents cast cost {1} more to cast.', spellFacts('Lightning Bolt')), false);
  assert.equal(mvThreshold(HERALD), 7);
  assert.equal(spellFacts('Chalice of the Void').xBaseMv, 0);
});

test('an X below a mana-value modifier\'s threshold is checked exactly, with restricted mana judged against the spell', () => {
  const field = [territory('p44')];
  const spell = spellFacts('Chalice of the Void');
  const casting = { id: 'p60', name: 'Chalice of the Void', action: 'cast', cost: '{X}{X}', spell, xThreshold: { mv: 7, base: spell.xBaseMv } };
  const p = { action_type: 'GAME_GET_AMOUNT', message: 'Announce the value for {X}{X} (source: Chalice of the Void)', board: board(field), casting, min: 0, max: 99 };
  assert.match(validateReply({ amount: 1, why: 'x' }, p).error, /X up to 0; X = 1 cannot be paid/);
  assert.equal(validateReply({ amount: 0, why: 'x' }, p).ok, true);
  assert.equal(validateReply({ amount: 4, why: 'x' }, p).ok, true, 'at mana value 8 the discount may apply: not refused');
  // Announcing an X that reaches the threshold makes the rest of the payment uncertain.
  const announced = { ...casting };
  noteManaChoice(announced, p, { amount: 4 });
  assert.equal(announced.costUncertain, true);
  const small = { ...casting };
  noteManaChoice(small, p, { amount: 1 });
  assert.equal(small.costUncertain, undefined);
  assert.equal(small.cost, '{2}', 'X = 1 on {X}{X} is {2}, not {1}{1}');
});
