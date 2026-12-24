// Environment 87: a cast line judges a land's restricted mana against that card (game 2026-12-24_02-19-19).
import test from 'node:test';
import assert from 'node:assert/strict';
import { landMana, paymentNote } from '../server/magic/decide.mjs';
import { spellFacts } from '../server/magic/payment-context.mjs';

const chosen = (id, name, type, extra) => ({ id, name, tapped: false, card_types: ['Land'], rules: ['As {this} enters, choose a creature type.', '{T}: Add {C}.', extra, `Chosen type: ${type}`] });
const cavern = (type = 'Eldrazi') => chosen('p10', 'Cavern of Souls', type, "{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type, and that spell can't be countered.");
const courtyard = (type = 'Eldrazi') => chosen('p33', 'Secluded Courtyard', type, '{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type or activate an ability of a creature source of the chosen type.');
const temple = { id: 'p13', name: 'Eldrazi Temple', tapped: false, card_types: ['Land'], rules: ['{T}: Add {C}.', '{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.'] };

test('Cavern and Courtyard on Eldrazi pay an Eldrazi creature\'s {R}, and nothing else\'s', () => {
  const field = [cavern(), temple, courtyard()];
  const note = paymentNote(field, {});
  assert.match(note('{1}{C}{R}', spellFacts('Eldrazi Linebreaker')), /payable from your untapped lands \(using restricted mana this spell qualifies for\)/);
  assert.match(note('{R}', spellFacts('Lightning Bolt')), /not payable .*missing \{R\}/);
  // Named Drone, an Eldrazi Linebreaker can't use them.
  assert.match(paymentNote([cavern('Drone'), temple, courtyard('Drone')], {})('{1}{C}{R}', spellFacts('Eldrazi Linebreaker')), /not payable .*missing \{R\}/);
});

test('without the spell, restricted mana is never stated as missing', () => {
  const note = paymentNote([cavern(), temple], {});
  assert.match(note('{1}{C}{R}'), /maybe payable: p10 Cavern of Souls's one mana of any color only to cast a creature spell/);
  assert.deepEqual(landMana(cavern(), [cavern()]).restricted, ["one mana of any color only to cast a creature spell of the chosen type, and that spell can't be countered"]);
});
