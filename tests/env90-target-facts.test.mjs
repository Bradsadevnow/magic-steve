// Environment 90: the environment-89 harness report (2026-12-24, 11 games).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { creatureOnlyRemoval, noTargetNote, revealedHandLine } from '../server/magic/target-facts.mjs';

const SHRIEKMAW = ['Fear', 'When {this} enters, destroy target nonartifact, nonblack creature.', "Evoke {1}{B} (You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters the battlefield.)"];
const INVERSION = ['Target creature gets +3/-3 and loses all creature types until end of turn.', 'Changeling (This card is every creature type.)'];
const elves = { id: 'p12', name: 'Llanowar Elves', card_types: ['Creature'], power: 1, toughness: 1 };
const gideon = { id: 'p8', name: 'Gideon, Ally of Zendikar', card_types: ['Planeswalker'], loyalty: 5 };
const board = (theirs = [], hand = []) => [{ name: 'Steve', is_you: true, life: 14, hand, battlefield: [elves], library_size: 40 }, { name: 'Mage', life: 13, hand_size: 4, battlefield: theirs, library_size: 40 }];
const cast = { id: 'p15', name: 'Nameless Inversion', action: 'cast', mana_cost: '{1}{B}' };

test('removal that needs a creature is told apart from everything else', () => {
  assert.equal(creatureOnlyRemoval(SHRIEKMAW), 'destroy target nonartifact, nonblack creature');
  assert.match(creatureOnlyRemoval(INVERSION), /^Target creature gets \+3\/-3/);
  for (const other of [
    ['{this} deals 3 damage to any target.'], ['Destroy target creature or planeswalker.'], ['Destroy target artifact or creature.'],
    ['Target creature gets +4/+4 and gains trample until end of turn.'], ['Return target creature card from your graveyard to your hand.'],
    ['{T}: {this} deals 1 damage to target creature.'], ['−3: Destroy target creature.'], ['Whenever {this} attacks, destroy target creature.'],
    ['Choose two —: • Target player loses X life.: • Target creature gets -X/-X until end of turn.'], ['Scavenge {0} ({0}, Exile this card from your graveyard: Put counters on target creature.)'],
  ]) assert.equal(creatureOnlyRemoval(other), null, other[0]);
});

test('the note shows only while no opponent has a creature (14-38-27 #54: Inversion at Gideon, three times)', () => {
  assert.match(noTargetNote(cast, INVERSION, board([gideon])), /NO OPPOSING CREATURE NOW \(a planeswalker is not one\)/);
  assert.equal(noTargetNote(cast, INVERSION, board([gideon, { ...elves, id: 'p40' }])), '');
  assert.equal(noTargetNote({ ...cast, action: 'land' }, INVERSION, board()), '');
  const p = { context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN', action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', board: board([gideon], [{ ...cast, rules: INVERSION }]), choices: [cast] };
  assert.match(renderDecision(p), /Nameless Inversion \(cast.*\[NO OPPOSING CREATURE NOW.*\] -> "p15"/);
});

test('a revealed hand says whose it is (14-38-27 #18: he answered with his own Garruk)', () => {
  const p = { action_type: 'GAME_TARGET', response_type: 'index', message: 'Select a nonland card', required: true, board: board([], [{ id: 'p10', name: 'Garruk Wildspeaker' }]),
    stack: [{ owner: 'Steve', name: 'Thoughtseize', rules: ['Target player reveals their hand. You choose a nonland card from it. That player discards that card. You lose 2 life.'], targets: [{ name: 'Mage', id: 'p1' }] }],
    choices: [{ index: 0, id: 'p6', name: 'Evolutionary Leap', target_type: 'card' }] };
  assert.equal(revealedHandLine(p), "These cards are in Mage's hand, revealed by your Thoughtseize. They are not yours. Mage discards the one you pick.");
  assert.equal(revealedHandLine({ ...p, choices: [{ index: 0, id: 'p10', name: 'Garruk Wildspeaker', target_type: 'card' }] }), null, 'his own cards');
  const refused = validateReply({ choice: 'p10' }, p).error;
  assert.match(refused, /is in your hand, but it is not a target here: the game asks "Select a nonland card"/);
  assert.doesNotMatch(refused, /can't be played or paid/);
});

test('attacking with some of them: the prompt says how, and ids in "choice" are read (13-57-58 #76)', () => {
  const attacker = id => ({ id, name: 'Tarmogoyf', choice_type: 'attacker', power: '6', toughness: '7' });
  const p = { context: 'T6 Combat/Declare Attackers (Steve)', action_type: 'GAME_SELECT', response_type: 'select', message: 'Select attackers', board: board(), choices: [attacker('p16'), attacker('p27'), attacker('p42'), { id: 'all', name: 'All attack', choice_type: 'special' }] };
  assert.match(renderDecision(p), /To attack with only some of them, list their ids: \{"attackers": "p16,p27"/);
  assert.deepEqual(validateReply({ choice: 'p16,p42' }, p).args, { attackers: 'p16,p42' });
  assert.equal(validateReply({ choice: 'p16,p99' }, p).ok, false);
});

test('a "why" left open whose object closes before the choice is read (14-04-39 #81, 14-08-42 #115)', () => {
  const said = parseReply('{"why": "I need mana. depends_on": ["p12"]} , "choice": "p12"}');
  assert.equal(said.reply.choice, 'p12');
  assert.equal(said.repaired, 'unclosed_string');
  assert.equal(parseReply('```json\n{"why": "Cast it. depends_on": ["p10", "p69"]}\n"choice": "p12"\n}\n```').reply.choice, 'p12');
});

test('three criterion spellings with one meaning are read (13-57-58 #13, 14-30-53 #10, 14-23-51 #14)', () => {
  const op = (type, parent, extra) => ({ op: 'establish', type, for: parent, text: type, ...extra });
  const seats = board([], [{ id: 'p15', name: 'Ohran Viper', rules: [] }]);
  for (const [criterion, want] of [
    [{ cast1: 'Ohran Viper' }, { kind: 'cast', name: 'Ohran Viper' }], [{ 1: 'cast', name: 'Ohran Viper' }, { kind: 'cast', name: 'Ohran Viper' }],
    [{ kind: 'control', name: 'land', count: 2 }, { kind: 'control', type: 'land', count: 2 }],
  ]) {
    const made = applyOps(createLedger({ commander: true }), [op('strategy', 'goal1'), op('objective', 'strategy1', { criteria: [{ kind: 'control', type: 'creature', count: 3 }] }),
      op('plan', 'objective1'), op('task', 'plan1', { criteria: [criterion] })], { turn: 1, planning: 1, decision: 1, board: seats });
    assert.deepEqual(made.rejected, [], JSON.stringify(criterion));
    const read = made.ledger.entries.find(e => e.type === 'task').versions.at(-1).criteria[0];
    for (const [k, v] of Object.entries(want)) assert.equal(read[k], v, JSON.stringify(read));
  }
});
