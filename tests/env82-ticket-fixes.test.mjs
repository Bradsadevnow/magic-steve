import test from 'node:test';
import assert from 'node:assert/strict';

import { parseReply, validateReply } from '../server/magic/decide.mjs';
import { applyOps, createLedger, sameIntent } from '../server/magic/plans.mjs';

// Environment 82 (2026-12-23): the harness report's environment-80 tickets, each from a recorded case in
// 2026-12-23_22-39-11 or 2026-12-23_23-02-51 where what Gemma meant was plain and the harness refused it anyway.
const me = (over = {}) => ({
  name: 'Steve', is_you: true, is_active: true, life: 20, library_size: 50, hand_size: 2,
  hand: [{ id: 'p23', name: 'Boseiju, Who Endures' }, { id: 'p56', name: 'Underground Mortuary', is_land: true, card_types: ['Land'] }],
  battlefield: [{ id: 'p10', name: 'Ragavan, Nimble Pilferer', power: 2, toughness: 1, card_types: ['Creature'] },
    { id: 'p8', name: 'Mountain', is_land: true, card_types: ['Land'] }],
  graveyard: [], exile: [], ...over,
});
const them = { name: 'Mage', is_you: false, life: 8, library_size: 50, hand_size: 4, battlefield: [{ id: 'p90', name: 'Blood Moon', card_types: ['Enchantment'] }, { id: 'p91', name: 'Blood Moon', card_types: ['Enchantment'] }] };
const board = () => [me(), them];
const base = [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Aggressive early pressure' },
  { op: 'establish', type: 'objective', for: 'strategy1', text: 'Remove both Blood Moons', criteria: [{ kind: 'control', name: 'Blood Moon', max: 0, player: 'opponent' }] },
];

test('three JSON slips are repaired instead of refused', () => {
  const unquoted = parseReply('```json\n{"think":"The keep was redundant.","ops:[]}\n```');
  assert.equal(unquoted.ok, true);
  assert.deepEqual(unquoted.reply.ops, []);
  const merged = parseReply('{"ops":[{"op":"assess","player":"Mage","threat":"medium","why":"a comeback.","},"op":"intend","player":"Mage","intent":"disrupt","why":"tempo."}]}');
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.reply.ops.map(o => o.op), ['assess', 'intend']);
  const bareKind = parseReply('{"ops":[{"op":"establish","type":"task","for":"plan1","text":"Cast Ajani","criteria":[{"cast","name":"Ajani, Nacatl Pariah"}]}]}');
  assert.equal(bareKind.ok, true);
  assert.deepEqual(bareKind.reply.ops[0].criteria, [{ kind: 'cast', name: 'Ajani, Nacatl Pariah' }]);
  assert.equal(bareKind.repaired, 'shape_slips');
});

test('a plan that repeats an open sibling is refused by name, and the plan limit says what is open and how to close it', () => {
  let r = applyOps(createLedger({ commander: true }), [...base,
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Use Boseiju or Haywire Mite to destroy a Blood Moon' },
  ], { turn: 3, board: board(), planning: 1 });
  assert.deepEqual(r.rejected, []);
  const again = applyOps(r.ledger, [{ op: 'establish', type: 'plan', for: 'objective1', text: 'Use Boseiju or Haywire Mite to destroy a Blood Moon.' }], { turn: 4, board: board(), planning: 2 });
  assert.match(again.rejected[0].error, /^plan1 already says "Use Boseiju or Haywire Mite to destroy a Blood Moon"\. Keep or revise plan1/u);
  for (const text of ['Cast Ragavan and attack', 'Hold up Boseiju for their turn', 'Channel Boseiju at end of turn']) {
    r = applyOps(r.ledger, [{ op: 'establish', type: 'plan', for: 'objective1', text }], { turn: 4, board: board(), planning: 3 });
    assert.deepEqual(r.rejected, [], text);
  }
  const full = applyOps(r.ledger, [{ op: 'establish', type: 'plan', for: 'objective1', text: "Use Dellian Fel's -1 to chip damage" }], { turn: 5, board: board(), planning: 4 });
  assert.match(full.rejected[0].error, /^Close an active plan first: all 4 are open \(plan1 "Use Boseiju/u);
  assert.match(full.rejected[0].error, /\{"op": "abandon", "id": "plan1", "why": "\.\.\."\}/u);
  assert.equal(sameIntent('Cast Boseiju targeting a Blood Moon', 'Cast Boseiju to destroy a Blood Moon, then use the other'), false);
});

test('small shape slips in planning ops are read as meant', () => {
  const r = applyOps(createLedger({ commander: true }), [
    base[0],
    // "for" written as the type word, with one strategy open.
    { op: 'establish', type: 'objective', for: 'strategy', text: 'A board presence of 3+ creatures', criteria: [{ kind: 'control', count: 3 }] },
    // An id on an assessment.
    { op: 'assess', player: 'Mage', threat: 'low', why: 'No creatures.', id: 'assessment_mage_low' },
    // A card id with its name misspelled.
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Develop lands' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Play Underground Mortuary', criteria: [{ kind: 'control', name: 'p56 Underground Mortary', count: 1 }] },
    // A policy lifetime written as an object.
    { op: 'establish', type: 'policy', text: 'Protect Ragavan this turn', kind: 'protect', strength: 'prefer', cards: ['p10'], scope: { decisions: ['priority'] }, when: ['early_game'], bind: { turn: 'turn', priority: 1 } },
  ], { turn: 3, board: board(), planning: 1 });
  assert.deepEqual(r.rejected.map(x => x.error), []);
  const objective = r.ledger.entries.find(e => e.type === 'objective');
  assert.equal(objective.parent, 'strategy1');
  assert.equal(objective.versions.at(-1).criteria[0].type, 'creature');
  assert.match(objective.versions.at(-1).criteria[0].normalized, /type "creature" taken from the text/u);
  assert.equal(r.ledger.entries.find(e => e.type === 'task').versions.at(-1).criteria[0].name, 'Underground Mortuary');
  assert.equal(r.ledger.entries.find(e => e.type === 'policy').versions.at(-1).lifetime.bind, 'turn');
  // Still refused: a type the text doesn't settle, and a name that is really another card.
  const vague = applyOps(createLedger({ commander: true }), [base[0],
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Get ahead on board', criteria: [{ kind: 'control', count: 3 }] }], { turn: 3, board: board(), planning: 1 });
  assert.match(vague.rejected[0].error, /Use control with one name/u);
  const other = applyOps(createLedger({ commander: true }), [base[0], { op: 'establish', type: 'objective', for: 'strategy1', text: 'Board', criteria: [{ kind: 'control', name: 'p56 Urza\'s Saga', count: 1 }] }], { turn: 3, board: board(), planning: 1 });
  assert.match(other.rejected[0].error, /p56 is Underground Mortuary, not Urza's Saga/u);
});

test('an illegal choice says which mistake it was', () => {
  const p = { action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context: 'T4 Precombat Main (Steve)', board: board(),
    choices: [{ id: 'p13', name: 'Haywire Mite', action: 'cast' }, { id: 'p35', name: 'Swamp', action: 'land' }] };
  assert.match(validateReply({ why: 'Do it.', choice: 'task9' }, p).error, /That is an entry in your plan, not a choice/u);
  assert.match(validateReply({ why: 'Do it.', choice: 'p23' }, p).error, /p23 Boseiju, Who Endures is in your hand, but nothing is offered for it right now/u);
  assert.match(validateReply({ why: 'Do it.', choice: 'task_9_logic_p13' }, p).error, /It contains "p13", which is legal: answer with that id alone\./u);
});
