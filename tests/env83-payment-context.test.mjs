// Environment 83: one payment context for every payment decision (game 2026-12-24_01-09-18, Wastescape Battlemage).
import test from 'node:test';
import assert from 'node:assert/strict';
import { additionalCostLines, noteManaChoice, paymentLines, validateReply } from '../server/magic/decide.mjs';
import { liveManaAbilities } from '../server/magic/mana-payment.mjs';
import { addCosts, creatureTypeLines, restrictionAllows, spellFacts, totalCost } from '../server/magic/payment-context.mjs';
import { landLabel } from '../server/magic/static-facts.mjs';

const TEMPLE = ['{T}: Add {C}.', '{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.'];
const courtyard = (type, id = 'p19') => ({ id, name: 'Secluded Courtyard', tapped: false, card_types: ['Land'], rules: ['As {this} enters, choose a creature type.', '{T}: Add {C}.',
  '{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type or activate an ability of a creature source of the chosen type.', `Chosen type: ${type}`] });
const temple = { id: 'p18', name: 'Eldrazi Temple', tapped: false, card_types: ['Land'], rules: TEMPLE };
const forest = { id: 'p27', name: 'Forest', tapped: false, card_types: ['Land'] };
const battlemage = () => ({ id: 'p22', name: 'Wastescape Battlemage', action: 'cast', cost: '{1}{C}', spell: spellFacts('Wastescape Battlemage'), started_at: 1 });
const board = field => [{ name: 'Steve', is_you: true, battlefield: field, hand: [], mana_pool: {} }, { name: 'Mage', battlefield: [] }];
const kickerAsk = (field, casting, cost = '{G}', label = 'Kicker') => ({ action_type: 'GAME_ASK', response_type: 'boolean', message: `Pay ${label} ${cost} ?`, choices: [], board: board(field), casting });

test('spend restrictions are judged against the spell being cast', () => {
  const mage = spellFacts('Wastescape Battlemage');
  assert.equal(mage.colorless, true);
  assert.deepEqual(mage.subtypes, ['Eldrazi', 'Wizard']);
  assert.equal(restrictionAllows('to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.', mage), true);
  assert.equal(restrictionAllows('to cast colorless Eldrazi spells', spellFacts('Lightning Bolt')), false);
  assert.equal(restrictionAllows('to cast a creature spell of the chosen type', mage, courtyard('Drone')), false);
  assert.equal(restrictionAllows('to cast a creature spell of the chosen type', mage, courtyard('Eldrazi')), true);
  assert.equal(restrictionAllows('to cast a creature spell of the chosen type', mage, { rules: [] }), null, 'no chosen type is unknown, never yes');
  assert.equal(restrictionAllows('to cast instant and sorcery spells', spellFacts('Lightning Bolt')), true);
  // Without a spell the ability stays unverified, as before.
  assert.equal(liveManaAbilities(temple, [temple])[1].options, null);
  assert.deepEqual(liveManaAbilities(temple, [temple], mage)[1].options, [['C', 'C']]);
  assert.equal(liveManaAbilities(temple, [temple], spellFacts('Lightning Bolt'))[1].refused, true);
});

test('a kicker is priced against the whole cost, and a yes that strands the spell is refused', () => {
  const field = [temple, courtyard('Drone')];
  const ask = kickerAsk(field, battlemage());
  const lines = additionalCostLines(ask).lines.join('\n');
  assert.match(lines, /Casting: Wastescape Battlemage \(colorless Creature — Eldrazi Wizard\)\./);
  assert.match(lines, /"yes" adds \{G\} \(kicker\): total \{1\}\{C\}\{G\} — not payable \(missing \{G\}\)/);
  assert.match(lines, /"no": total \{1\}\{C\} — payable/);
  assert.match(lines, /Can't pay for this spell: p19 Secluded Courtyard's one mana of any color .*its chosen type is Drone/);
  const refused = validateReply({ choice: 'yes', why: 'exile their Signet' }, ask);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /would make Wastescape Battlemage cost \{1\}\{C\}\{G\}.*missing \{G\}.*answer "no"/);
  assert.equal(validateReply({ choice: 'no', why: 'x' }, ask).ok, true);
  // A Forest makes the kicker payable: Temple's {C}{C} (it's a colorless Eldrazi) and the Forest's {G}.
  const withForest = kickerAsk([temple, courtyard('Drone'), forest], battlemage());
  assert.match(additionalCostLines(withForest).lines.join('\n'), /"yes" adds \{G\} \(kicker\): total \{1\}\{C\}\{G\} — payable \(.*Eldrazi Temple \{C\}\{C\}.*Forest \{G\}/);
  assert.equal(validateReply({ choice: 'yes', why: 'x' }, withForest).ok, true);
});

test('the cost accumulates: each yes adds, multikicker counts each time, an alternative cost replaces the printed', () => {
  const casting = battlemage();
  const field = [temple, forest];
  noteManaChoice(casting, kickerAsk(field, casting), { choice: 'yes' });
  noteManaChoice(casting, kickerAsk(field, casting, '{1}{U}'), { choice: 'no' });
  assert.equal(totalCost(casting), '{1}{C}{G}');
  const multi = { id: 'p9', name: 'Test', action: 'cast', cost: '{G}' };
  noteManaChoice(multi, kickerAsk(field, multi, '{1}{G}', 'Multikicker'), { choice: 'yes' });
  noteManaChoice(multi, kickerAsk(field, multi, '{1}{G}', 'Multikicker'), { choice: 'yes' });
  assert.equal(totalCost(multi), '{2}{G}{G}{G}');
  assert.match(paymentLines(kickerAsk(field, multi, '{1}{G}', 'Multikicker')).join('\n'), /Cost so far: \{G\} printed \+ \{1\}\{G\} ×2 multikicker = \{2\}\{G\}\{G\}\{G\}/);
  const dash = { id: 'p5', name: 'Ragavan, Nimble Pilferer', action: 'cast', cost: '{R}' };
  noteManaChoice(dash, { action_type: 'GAME_CHOOSE_ABILITY', choices: [{ index: 0, description: 'Cast with Dash alternative cost: {1}{R}' }, { index: 1, description: 'Cast with no alternative cost: {R}' }] }, { choice: '0' });
  assert.equal(totalCost(dash), '{1}{R}');
  assert.equal(addCosts('{1}{C}', '{G}', '{1}{U}'), '{2}{C}{U}{G}');
  assert.equal(addCosts('{X}{R}'), null);
});

test('a mana choice says which modes keep the spell payable', () => {
  const casting = { ...battlemage(), additions: [{ label: 'kicker', cost: '{G}' }], untapped: ['p18', 'p27'], manaSources: [temple, forest] };
  const p = { action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose which mana to produce from Eldrazi Temple (tapping to pay for a spell)',
    choices: [{ index: 0, description: TEMPLE[0] }, { index: 1, description: TEMPLE[1] }], board: board([temple, forest]), casting };
  const text = paymentLines(p, casting).join('\n');
  assert.match(text, /Cost so far: \{1\}\{C\} printed \+ \{G\} kicker = \{1\}\{C\}\{G\}\./);
  assert.match(text, /Payable from here: yes/);
  assert.match(text, /"0" \{T\} → \{C\}\. Leaves the cost unpayable\./);
  assert.match(text, /"1" \{T\} → \{C\}\{C\}\. Keeps the spell payable\./);
  // A colored spell can't use Temple's {C}{C}: the mode is named as unusable for it.
  const bolt = { id: 'p3', name: 'Lightning Bolt', action: 'cast', cost: '{R}', spell: spellFacts('Lightning Bolt'), untapped: ['p18'], manaSources: [temple] };
  const boltText = paymentLines({ ...p, board: board([temple]), casting: bolt }, bolt).join('\n');
  assert.match(boltText, /"1" .*\{C\}\{C\}.*This mana can't be spent on Lightning Bolt\./);
});

test('a creature-type question says what the type is for, counts the deck, and takes any type as text', () => {
  const pending = { id: 'p19', name: 'Secluded Courtyard', tapped: false, rules: courtyard('x').rules.slice(0, 3) };
  const p = { action_type: 'GAME_CHOOSE_CHOICE', message: 'Choose a creature type', respond_with: 'choice=0, choice=1, etc. or text=Name (not yes/no)',
    choices: [{ index: 0, description: 'Elemental' }, { index: 1, description: 'Drone' }], board: board([pending]) };
  const deck = { cards: [{ count: 4, name: 'Thought-Knot Seer' }, { count: 3, name: 'Wastescape Battlemage' }, { count: 4, name: 'Glaring Fleshraker' }, { count: 20, name: 'Wastes' }] };
  const lines = creatureTypeLines(p, deck).join('\n');
  assert.match(lines, /chosen type for p19 Secluded Courtyard/);
  assert.match(lines, /Naming a type creates no creature/);
  assert.match(lines, /Eldrazi 11 \(/);
  assert.match(lines, /Not in the list but yours to name: Eldrazi, Wizard\. Answer with \{"text": "Eldrazi"\}/);
  assert.deepEqual(validateReply({ text: 'Eldrazi', why: 'x' }, p).args, { text: 'Eldrazi' });
  assert.deepEqual(validateReply({ choice: 'text=Eldrazi', why: 'x' }, p).args, { text: 'Eldrazi' });
  assert.deepEqual(validateReply({ choice: 'Drone', why: 'x' }, p).args, { choice: '1' }, 'a listed name goes by its index');
  assert.deepEqual(validateReply({ choice: '0', why: 'x' }, p).args, { choice: '0' });
  assert.equal(creatureTypeLines({ ...p, message: 'Choose a color' }, deck), null);
});

test('a land shows its chosen creature type on the board', () => {
  assert.equal(landLabel(courtyard('Drone')), 'p19 Secluded Courtyard [chosen type: Drone]');
});
