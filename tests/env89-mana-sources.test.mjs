// Environment 89: cast lines count what the bridge taps (environment-88 harness report, 2026-12-24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { activationNote, landMana, paymentNote } from '../server/magic/decide.mjs';

const land = (id, name, rules, extra = {}) => ({ id, name, tapped: false, card_types: ['Land'], rules, ...extra });
const mine = (counters = { mining: 1 }) => land('p13', 'Gemstone Mine', ['{this} enters with three mining counters on it.', '{T}, Remove a mining counter from {this}: Add one mana of any color. If there are no mining counters on {this}, sacrifice it.'], { counters });
const canopy = land('p68', 'Horizon Canopy', ['{T}, Pay 1 life: Add {G}.', '{T}, Pay 1 life: Add {W}.', '{1}, {T}, Sacrifice {this}: Draw a card.']);
const caves = land('p11', 'Caves of Koilos', ['{T}: Add {C}.', '{T}: Add {W} or {B}. {this} deals 1 damage to you.']);
const APE = "{1}{G}: Treetop Village becomes a 3/3 green Ape creature with trample until end of turn. It's still a land.";
const treetop = (extra = {}) => land('p24', 'Treetop Village', ['{this} enters tapped.', '{T}: Add {G}.', APE.replace('Treetop Village', '{this}')], extra);
const birds = (extra = {}) => ({ id: 'p7', name: 'Birds of Paradise', tapped: false, card_types: ['Creature'], power: 0, toughness: 1, rules: ['Flying', '{T}: Add one mana of any color.'], ...extra });
const forest = land('p1', 'Forest', []);

test('Gemstone Mine and Horizon Canopy are read (2026-12-24_12-37-01 #4: "they make 0; missing {G}")', () => {
  assert.match(paymentNote([mine()])('{G}'), /^ — payable from your untapped lands/);
  assert.match(paymentNote([caves, mine()])('{1}{B}'), /^ — payable/);
  assert.deepEqual(landMana(canopy, [canopy]).colors, ['G', 'W']);
  assert.match(landMana(canopy, [canopy]).condition, /pay 1 life/);
  assert.equal(landMana(mine({}), [mine({})]), null, 'no counter left, no mana');
});

test('an untapped mana creature counts, and a summoning-sick or missing one does not', () => {
  assert.match(paymentNote([caves, birds()])('{1}{G}'), /payable from your untapped lands plus Birds of Paradise/);
  assert.match(paymentNote([caves, birds({ summoning_sick: true })])('{1}{G}'), /not payable .*missing \{G\}/);
  assert.match(paymentNote([caves, birds()])('{2}{G}'), /not payable from your untapped lands and Birds of Paradise \(they make 1, plus 1 from those; missing more mana\)/);
  assert.match(paymentNote([treetop({ card_types: ['Land', 'Creature'] })])('{G}'), /payable .*plus Treetop Village/, 'an animated land still taps');
});

test('a source the bridge could tap but the reader can\'t read is "maybe", never "not payable"', () => {
  const odd = land('p5', 'Odd Land', ['{T}: Add an amount of {G} nobody can read.']);
  assert.match(paymentNote([odd])('{G}'), /maybe payable: p5 Odd Land's mana isn't read here/);
});

test('activating Treetop again, or paying for it with itself, says so', () => {
  const c = { id: 'p24', name: 'Treetop Village', action: 'activate' };
  const onStack = [{ owner: 'Steve', source_id: 'p24', ability_text: APE }];
  assert.match(activationNote(c, APE, { battlefield: [treetop(), forest, caves], pool: {}, stack: onStack }), /waiting on the stack: again adds nothing/);
  assert.match(activationNote(c, APE, { battlefield: [treetop({ card_types: ['Land', 'Creature'] }), forest, caves], pool: {}, stack: [] }), /already a creature this turn/);
  assert.match(activationNote(c, APE, { battlefield: [treetop(), caves], pool: {}, stack: [] }), /can't be paid now: \{1\}\{G\} needs Treetop Village itself tapped/);
  assert.equal(activationNote(c, APE, { battlefield: [treetop(), forest, caves], pool: {}, stack: [] }), '');
  assert.equal(activationNote({ ...c, id: 'p25' }, APE, { battlefield: [treetop({ id: 'p25' }), forest, caves], pool: {}, stack: onStack }), '', 'a second Treetop is its own creature');
});
