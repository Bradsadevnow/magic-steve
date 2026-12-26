// Environment 97: "choose a card name" offers the opponent's deck, and a block written in the wrong field still counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { shortlistNames, withShortNames } from '../server/magic/card-names.mjs';

const every = Array.from({ length: 31683 }, (_, index) => ({ index, description: `Card ${index}` }));
Object.assign(every[20558], { description: 'Psychic Frog' });
Object.assign(every[26963], { description: 'Tamiyo, Inquisitive Student' });
Object.assign(every[507], { description: 'Akoum Firebird' });
Object.assign(every[900], { description: 'Memnite' });
const naming = (extra = {}) => ({ action_pending: true, action_type: 'GAME_CHOOSE_CHOICE', response_type: 'index', message: 'Choose a nonland card name', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices: every,
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [], battlefield: [{ id: 'p1', name: 'Memnite', card_types: ['Creature'] }] }, { name: 'Mage', life: 20, battlefield: [{ id: 'q1', name: 'Tamiyo, Inquisitive Student', card_types: ['Creature'] }] }], ...extra });
const cards = [{ name: 'Psychic Frog', count: 4 }, { name: 'Tamiyo, Inquisitive Student // Tamiyo, Seasoned Scholar', count: 3 }, { name: 'Island', count: 5 }];

test('only the opponent\'s cards are listed, with the bridge\'s own index', () => {
  const p = shortlistNames(naming(), { cards });
  assert.deepEqual(p.choices.map(c => [c.index, c.description]), [[26963, 'Tamiyo, Inquisitive Student (3 in their deck; on the battlefield)'], [20558, 'Psychic Frog (4 in their deck)']]);
  assert.match(renderDecision(p), /cards in your opponent's deck[^\n]*2 of 31683/u);
  assert.ok(renderDecision(p).length < 6000);
  for (const said of ['20558', 'Psychic Frog', 'psychic frog (4 in their deck)']) assert.deepEqual(validateReply({ choice: said }, p).args, { choice: '20558' });
  assert.deepEqual(validateReply({ choice: 'Tamiyo, Inquisitive Student' }, p).args, { choice: '26963' });
  assert.equal(validateReply({ choice: 'Akoum Firebird' }, p).ok, false);
});

test('the naming card says what it stops, and which names that would affect', () => {
  const list = ['Psychic Frog', 'Stoneforge Mystic', 'Lightning Bolt', 'Grave Titan', 'Colossus Hammer', 'Path to Exile', 'Goblin Charbelcher'].map((description, index) => ({ index: 31000 + index, description }));
  const p = shortlistNames(naming({ choices: [...every, ...list], stack: [{ name: 'Phyrexian Revoker', owner: 'Steve' }] }), { cards: list.map(c => ({ name: c.description, count: 4 })) });
  const marked = p.choices.filter(c => /has an activated ability/u.test(c.description)).map(c => c.card_name);
  assert.equal(marked.length, p.choices.length, 'Lightning Bolt and Grave Titan would do nothing, so they are left out');
  assert.deepEqual([...new Set(marked)].sort(), ['Colossus Hammer', 'Goblin Charbelcher', 'Psychic Frog', 'Stoneforge Mystic']);
  assert.match(renderDecision(p), /Phyrexian Revoker: "[^"]*Activated abilities of sources with the chosen name can't be activated[^"]*" Only cards with an activated ability are listed/u);
});

test('without a decklist he gets the cards in view; other prompts are untouched', () => {
  assert.deepEqual(shortlistNames(naming()).choices.map(c => c.index), [26963]);
  const bare = naming();
  delete bare.board[1].battlefield;
  assert.deepEqual(shortlistNames(bare).choices.map(c => c.index), [900]);
  const type = naming({ message: 'Choose a creature type' });
  assert.equal(shortlistNames(type, { cards }), type);
  const short = naming({ choices: every.slice(0, 5) });
  assert.equal(shortlistNames(short, { cards }), short);
});

test('every read of the prompt is shortened alike, so it never looks like a new decision', async () => {
  const bridge = withShortNames({ call: async () => naming(), readChoice: async () => naming(), readObservation: 'as is' }, { cards });
  assert.deepEqual(await bridge.call('pass_priority', {}), await bridge.readChoice());
  assert.equal(bridge.readObservation, 'as is');
});

const blocking = attackers => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Select blockers', context: 'T5 Combat/Declare Blockers (Mage)',
  choices: ['p13', 'p14'].map((id, index) => ({ id, index, name: 'Squire', choice_type: 'blocker', power: '1', toughness: '2' })), incoming_attackers: attackers,
  board: [{ name: 'Steve', is_you: true, life: 14, battlefield: ['p13', 'p14'].map(id => ({ id, name: 'Squire', card_types: ['Creature'], power: '1', toughness: '2', rules: [] })) }, { name: 'Mage', life: 18, battlefield: [] }] });
const token = id => ({ id, name: 'Construct Token', power: '7', toughness: '7', rules: [] });

test('a complete block counts whichever field it is in', () => {
  const two = blocking([token('p91'), token('p92')]);
  const sent = reply => validateReply(reply, two).args?.blockers;
  assert.equal(sent({ blocker: 'p13:p91' }), 'p13:p91');
  assert.equal(sent({ choice: 'p13:p91' }), 'p13:p91');
  assert.equal(sent({ choice: 'p13:p91, p14:p92' }), 'p13:p91,p14:p92');
  assert.equal(sent({ blockers: 'p13:p91', choice: 'p13' }), 'p13:p91');
  assert.equal(validateReply({ choice: 'p13' }, two).ok, false, 'two attackers: which one is his to say');
  assert.equal(validateReply({ choice: 'p99:p91' }, two).ok, false);
  assert.equal(validateReply({ choice: 'p13:p91,p13:p92' }, two).ok, false, 'one creature, one attacker');
  assert.equal(validateReply({ choice: 'no' }, two).args?.blockers, undefined);
  const one = blocking([token('p91')]);
  assert.equal(validateReply({ choice: 'p13' }, one).args.blockers, 'p13:p91');
  assert.equal(validateReply({ blockers: 'p13,p14' }, one).args.blockers, 'p13:p91,p14:p91');
  assert.match(validateReply({ choice: 'p13' }, blocking([{ ...token('p91'), rules: ['Flying'] }])).error, /flying/u);
});
