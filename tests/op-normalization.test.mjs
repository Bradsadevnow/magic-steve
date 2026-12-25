// Environment 39: deterministic alias normalization before validation, with provenance; conflicts and ambiguity
// refused with what to send instead; duplicate active tasks flagged, not merged (synthetic copies of Gemma 12B's
// game 2026-12-18_16-59-14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, cardReference, createLedger, duplicateTasks, normalizeOp, renderLedger } from '../server/magic/plans.mjs';

const current = (e) => e.versions.at(-1);
const board = [{ is_you: true, name: 'Steve', life: 20, hand: [{ id: 'p15', name: "Mishra's Bauble" }, { id: 'p53', name: 'Lightning Bolt' }], battlefield: [] },
  { is_you: false, name: 'Mage', life: 20, battlefield: [] }];
const bauble = { kind: 'cast', name: "Mishra's Bauble" };
function base() {
  return applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Aggressive burn' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Chip damage', criteria: [{ kind: 'life', player: 'opponent', max: 17 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Cycle, then burn' },
    { op: 'establish', type: 'task', for: 'plan1', text: "Cast Mishra's Bauble", criteria: [bauble] },
  ], { planning: 1, decision: 1, board }).ledger;
}

test('env 39: "reason" is read as "why" before validation, with the original, the reading and the outcome recorded', () => {
  const recorded = { op: 'abandon', id: 'plan1', reason: "Mishra's Bauble is already in the graveyard." };
  const r = applyOps(base(), [recorded], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  const close = r.applied.find(x => x.id === 'plan1');
  assert.equal(close.why, "Mishra's Bauble is already in the graveyard.");
  assert.deepEqual(close.normalization, {
    original: recorded,
    normalized: { op: 'abandon', id: 'plan1', why: "Mishra's Bauble is already in the graveyard." },
    transforms: ['"reason" read as "why"'], outcome: 'applied',
  });
  assert.equal(r.ledger.entries.find(e => e.id === 'plan1').status, 'abandoned');
});

test('env 39: different "why" and "reason" are refused, never chosen between; equal ones are fine', () => {
  const r = applyOps(base(), [{ op: 'abandon', id: 'plan1', why: 'Bauble is gone', reason: 'Racing instead' }], { planning: 2, board });
  assert.match(r.rejected[0].error, /Both "why" and "reason" are given with different text on plan1\. Send one "why"\./);
  assert.equal(r.rejected[0].normalization.outcome, 'rejected');
  assert.equal(r.rejected[0].normalization.normalized, null);
  const same = applyOps(base(), [{ op: 'abandon', id: 'plan1', why: 'Bauble is gone', reason: 'Bauble is gone' }], { planning: 2, board });
  assert.deepEqual(same.rejected, []);
});

test('env 39: "note" is "why" only as a closing op\'s sole text', () => {
  assert.deepEqual(normalizeOp({ op: 'abandon', id: 'task1', note: 'Bauble is gone' }).op, { op: 'abandon', id: 'task1', why: 'Bauble is gone' });
  assert.deepEqual(normalizeOp({ op: 'abandon', id: 'task1', reason: 'gone', note: 'Task 4 was for Bauble' }).op,
    { op: 'abandon', id: 'task1', why: 'gone', note: 'Task 4 was for Bauble' }, 'with a reason, the note stays a note');
  assert.deepEqual(normalizeOp({ op: 'revise', id: 'task1', text: 'x', note: 'n' }).transforms, [], 'not on a revise');
});

test('env 39: "update" and "remove" are read as revise and abandon, and still pass every check', () => {
  const r = applyOps(base(), [{ op: 'remove', id: 'task1', reason: 'cast already' }], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.applied[0].normalization.transforms, ['op "remove" read as "abandon"', '"reason" read as "why"']);
  const noWhy = applyOps(base(), [{ op: 'remove', id: 'task1' }], { planning: 2, board });
  assert.match(noWhy.rejected[0].error, /Explain why task1 ended: add "why" to the abandon op/);
  const upd = applyOps(base(), [{ op: 'update', id: 'plan1', text: 'Cycle with Bauble first', why: 'no land this turn' }], { planning: 2, board });
  assert.deepEqual(upd.rejected, []);
  assert.equal(upd.ledger.entries.find(e => e.id === 'plan1').versions.at(-1).text, 'Cycle with Bauble first');
});

test('env 39: "op": "task" establishes a task only when nothing else is meant; ambiguity says what to send', () => {
  const ok = applyOps(base(), [{ op: 'task', for: 'plan1', text: 'Cast Lightning Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] }], { planning: 2, board });
  assert.deepEqual(ok.rejected, []);
  assert.deepEqual(ok.applied[0].normalization.transforms, ['op "task" read as establish type task']);
  const typed = applyOps(base(), [{ op: 'task', id: 'task3', type: 'cast', for: 'plan1', text: "Cast Mishra's Bauble", criteria: [bauble] }], { planning: 2, board });
  assert.match(typed.rejected[0].error, /"op": "task" with "type": "cast" is ambiguous\. To add a task, use \{"op": "establish", "type": "task", \.\.\.\}; "cast" belongs in "criteria"/);
  const existing = applyOps(base(), [{ op: 'task', id: 'task1', for: 'plan1', text: 'Cast Boltwave', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] }], { planning: 2, board });
  assert.match(existing.rejected[0].error, /names task1, which already exists\. To change it use \{"op": "revise", "id": "task1"/);
  const fresh = applyOps(base(), [{ op: 'task', id: 'task9', for: 'plan1', text: 'Cast Lightning Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] }], { planning: 2, board });
  assert.deepEqual(fresh.applied[0].normalization.transforms, ['op "task" read as establish type task']);
  assert.deepEqual(fresh.applied[0].label, { label: 'task9', assigned: 'task2' }, 'env 40: the id is a reply-local label');
  const unchecked = applyOps(base(), [{ op: 'task', for: 'plan1', text: 'Cast a burn spell' }], { planning: 2, board });
  assert.match(unchecked.rejected[0].error, /A task needs "criteria": a list of 1 to 3 objects, each with "kind"/, 'the normalized op still meets the contract');
});

test('env 39: "report" names complete as the op that does that', () => {
  const r = applyOps(base(), [{ report: 'task1', status: 'success' }], { planning: 2, board });
  assert.match(r.rejected[0].error, /A missing "op" is not an op .*To record that task1 is done, use \{"op": "complete", "id": "task1", "why": "\.\.\."\}/);
});

test('env 39: closing what this answer already closed by cascade is a recorded no-op', () => {
  const r = applyOps(base(), [{ op: 'abandon', id: 'plan1', why: 'Bauble is gone' }, { op: 'abandon', id: 'task1', reason: 'Bauble is gone' }], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  const noop = r.applied.find(x => x.id === 'task1' && x.noop);
  assert.equal(noop.noop, 'already abandoned by an earlier op in this answer');
  const later = applyOps(r.ledger, [{ op: 'abandon', id: 'task1', why: 'again' }], { planning: 3, board });
  assert.match(later.rejected[0].error, /task1 is already abandoned/, 'from an earlier answer it is still refused');
});

test('env 39: a bare id resolves to the visible card it is', () => {
  assert.deepEqual(cardReference('p53', board), { name: 'Lightning Bolt', instance: 'p53', ref_from: 'p53' });
  assert.match(cardReference('p99', board).error, /"p99" is an id that isn't visible now/);
});

test('env 39: duplicate active tasks under one parent are flagged in the ledger, instance-aware, never merged', () => {
  const r = applyOps(base(), [
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cycle Bauble', criteria: [bauble], after: ['task1'] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Bolt p53', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Bolt any', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
  ], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(duplicateTasks(r.ledger), [['task1', 'task2']], 'p53 and any Bolt are different instances');
  const text = renderLedger(r.ledger);
  assert.match(text, /task1 for plan1: Cast Mishra's Bauble .*\[duplicate of task2: same criteria; keep one, abandon the rest\]/);
  assert.equal(r.ledger.entries.filter(e => e.type === 'task' && e.status === 'active').length, 4, 'nothing merged');
});

// Environment 40: reply-local labels and card-instance "after" (game 2026-12-18_17-15-35).
import { scheduleTasks } from '../server/magic/scheduler.mjs';

function closedHistory() {
  // objective2 and plan2 exist and are closed, so his labels "objective2"/"plan2" collide with history.
  const l = applyOps(base(), [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Old milestone', criteria: [{ kind: 'life', player: 'opponent', max: 15 }] },
  ], { planning: 2, board }).ledger;
  const p = applyOps(l, [{ op: 'establish', type: 'plan', for: 'objective2', text: 'Old plan' }], { planning: 3, board }).ledger;
  return applyOps(p, [{ op: 'abandon', id: 'objective2', why: 'done with it' }], { planning: 4, board }).ledger;
}

test('env 40: an id on an establish labels it for this reply; later references resolve to what it became', () => {
  const r = applyOps(closedHistory(), [
    { op: 'establish', type: 'objective', id: 'objective2', for: 'strategy1', text: 'Apply direct damage', criteria: [{ kind: 'life', player: 'opponent', max: 10 }] },
    { op: 'establish', type: 'plan', id: 'plan2', for: 'objective2', text: 'Bolt face' },
    { op: 'establish', type: 'task', for: 'plan2', text: 'Cast p53 Lightning Bolt', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }] },
  ], { planning: 5, board });
  assert.deepEqual(r.rejected, []);
  const [obj, plan, task] = r.applied.filter(x => x.op === 'establish');
  assert.deepEqual(obj.label, { label: 'objective2', assigned: 'objective3' });
  assert.deepEqual(plan.label, { label: 'plan2', assigned: 'plan3' });
  assert.deepEqual(plan.resolution, [{ field: 'for', original: 'objective2', resolved: 'objective3', outcome: 'label_resolved', op_outcome: 'applied' }]);
  assert.equal(r.ledger.entries.find(e => e.id === 'plan3').parent, 'objective3');
  assert.equal(r.ledger.entries.find(e => e.id === task.id).parent, 'plan3');
  assert.equal(r.ledger.entries.find(e => e.id === 'objective2').status, 'abandoned', 'the ledger stays the authority on ids');
});

test('env 40: a refused establish never lets later ops fall through to an older entry with that id', () => {
  const ledger = closedHistory();
  const r = applyOps(ledger, [
    { op: 'establish', type: 'objective', id: 'objective2', for: 'strategy1', text: 'No criteria, refused' },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Bolt face' },
    { op: 'abandon', id: 'objective2', why: 'x' },
  ], { planning: 5, board });
  assert.equal(r.applied.length, 0);
  assert.equal(r.rejected.length, 3);
  assert.match(r.rejected[1].error, /"for": "objective2" names the entry this reply tried to establish as objective2, which was refused\. It does not mean objective2 from earlier in the game/);
  assert.deepEqual(r.rejected[1].resolution, [{ field: 'for', original: 'objective2', resolved: null, outcome: 'label_failed', op_outcome: 'rejected' }]);
  assert.match(r.rejected[2].error, /tried to establish as objective2, which was refused/);
});

test('env 40: duplicate labels, labels on active entries, and forward references are refused', () => {
  const dup = applyOps(base(), [
    { op: 'establish', type: 'task', id: 'task7', for: 'plan1', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
    { op: 'establish', type: 'task', id: 'task7', for: 'plan1', text: 'Bauble', criteria: [bauble] },
  ], { planning: 2, board });
  assert.equal(dup.applied.length, 0);
  assert.match(dup.rejected[0].error, /"id": "task7" labels 2 new entries in this reply/);
  const live = applyOps(base(), [{ op: 'establish', type: 'plan', id: 'plan1', for: 'objective1', text: 'Another plan' }], { planning: 2, board });
  assert.match(live.rejected[0].error, /"id": "plan1" is already your plan "Cycle, then burn"\. Leave "id" out to add a new plan, or revise plan1\./);
  const early = applyOps(base(), [
    { op: 'establish', type: 'task', for: 'plan9', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
    { op: 'establish', type: 'plan', id: 'plan9', for: 'objective1', text: 'Later plan' },
  ], { planning: 2, board });
  assert.match(early.rejected[0].error, /"for": "plan9" is established later in this reply/);
});

test('env 40: a label that the ledger also assigns to another new entry in this reply is not a collision', () => {
  const r = applyOps(base(), [
    { op: 'establish', type: 'plan', id: 'plan5', for: 'objective1', text: 'Burn face' },          // ledger: plan2
    { op: 'establish', type: 'plan', id: 'plan2', for: 'objective1', text: 'Clear blockers' },     // ledger: plan3, label plan2 shadows the new plan2
    { op: 'establish', type: 'task', for: 'plan2', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
  ], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  assert.equal(r.ledger.entries.find(e => e.type === 'task' && current(e).text === 'Bolt').parent, 'plan3', 'his label wins inside his reply');
});

test('env 40: "after" a card id names the one task in the same plan that uses that card, and completion stays verified', () => {
  const ledger = applyOps(base(), [{ op: 'establish', type: 'task', for: 'plan1', text: 'Bolt p53', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }] }], { planning: 2, board }).ledger;
  const r = applyOps(ledger, [{ op: 'establish', type: 'task', for: 'plan1', text: 'Then Bauble', criteria: [bauble], after: ['p53'] }], { planning: 3, board });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.applied[0].resolution, [{ field: 'after', original: 'p53', resolved: 'task2', outcome: 'card_resolved', op_outcome: 'applied' }]);
  const added = r.ledger.entries.find(e => e.id === r.applied[0].id);
  assert.deepEqual(current(added).after, ['task2'], 'stored as the task, never the card');
  // The Bolt leaving his hand is not completion: the dependent waits until task2 is completed.
  const gone = [{ ...board[0], hand: [{ id: 'p15', name: "Mishra's Bauble" }], graveyard: [{ id: 'p53', name: 'Lightning Bolt' }] }, board[1]];
  const s = scheduleTasks(r.ledger, { board: gone, choices: [] });
  assert.notEqual(s.tasks.find(t => t.id === added.id).status, 'ready');
});

test('env 40: "after" a card id is refused outside the plan, when unmatched, or when two tasks name it', () => {
  const two = applyOps(base(), [
    { op: 'establish', type: 'task', for: 'plan1', text: 'Bolt face', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Bolt to 17', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }, { kind: 'life', player: 'opponent', max: 17 }] },
  ], { planning: 2, board }).ledger;
  const amb = applyOps(two, [{ op: 'establish', type: 'task', for: 'plan1', text: 'Then Bauble', criteria: [bauble], after: ['p53'] }], { planning: 3, board });
  assert.match(amb.rejected[0].error, /"after": "p53" matches task2 and task3 in plan1\. Name the task id\./);
  const none = applyOps(base(), [{ op: 'establish', type: 'task', for: 'plan1', text: 'Then', criteria: [bauble], after: ['p53'] }], { planning: 2, board });
  assert.match(none.rejected[0].error, /"after": "p53" is a card, and no task in plan1 names that card\. "after" lists task ids/);
  const other = applyOps(base(), [
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Other plan' },
    { op: 'establish', type: 'task', for: 'plan2', text: 'Bolt', criteria: [{ kind: 'cast', name: 'p53 Lightning Bolt' }] },
  ], { planning: 2, board }).ledger;
  const cross = applyOps(other, [{ op: 'establish', type: 'task', for: 'plan1', text: 'Then', criteria: [bauble], after: ['p53'] }], { planning: 3, board });
  assert.match(cross.rejected[0].error, /no task in plan1 names that card/, 'a task in another plan is not eligible');
});

// Environment 41: no field is silently dropped; no speculative ids are advertised or trusted (game 2026-12-18_17-47-36).
import { renderPlanning } from '../server/magic/plans.mjs';

test('env 41: a field nothing reads refuses the op and rolls it back, naming the field and what is read', () => {
  const ledger = base();
  const r = applyOps(ledger, [
    { op: 'establish', type: 'policy', text: 'Hold Bolt', kind: 'hold', release: { mana: 20 }, cards: ['p53'], scope: { decisions: ['priority'] }, when: ['early_game'], source: 'standard_burn_play' },
  ], { planning: 2, board });
  assert.equal(r.applied.length, 0);
  assert.match(r.rejected[0].error, /^"source" was not read on this establish policy, so it would be lost and the op is refused\. source: "sources" takes knowledge, memory or rule ids/);
  assert.match(r.rejected[0].error, /Fields read here: .*"kind".*"cards"/);
  assert.deepEqual(r.rejected[0].unread_fields, ['source']);
  assert.equal(r.ledger.entries.some(e => e.type === 'policy'), false, 'rolled back');
  assert.equal(JSON.stringify(r.ledger), JSON.stringify(applyOps(ledger, [], { planning: 2, board }).ledger), 'the ledger is as if the op never ran');
});

test('env 41: nested fields are tracked too, and an echo of the entry\'s own text is not a loss', () => {
  const nested = applyOps(base(), [
    { op: 'establish', type: 'policy', text: 'Hold Bolt', kind: 'hold', release: { mana: 20 }, cards: ['p53'], scope: { decisions: ['priority'], zone: 'hand' }, when: ['early_game'] },
  ], { planning: 2, board });
  assert.deepEqual(nested.rejected[0].unread_fields, ['scope.zone']);
  const echo = applyOps(base(), [{ op: 'abandon', id: 'task1', text: "Cast Mishra's Bauble", why: 'drawn out' }], { planning: 2, board });
  assert.deepEqual(echo.rejected, []);
  const other = applyOps(base(), [{ op: 'abandon', id: 'task1', text: 'Something else', why: 'drawn out' }], { planning: 2, board });
  assert.deepEqual(other.rejected[0].unread_fields, ['text']);
});

test('env 41: criteria fields outside their schema are refused, and an uncounted selector is recorded', () => {
  const cast = applyOps(base(), [{ op: 'establish', type: 'task', for: 'plan1', text: 'Opponent casts', criteria: [{ kind: 'cast', name: 'Lightning Bolt', player: 'opponent' }] }], { planning: 2, board });
  assert.match(cast.rejected[0].error, /"player" is not read on a cast criterion, so it would be lost\. .*cast counts your own casts/);
  const narrow = applyOps(base(), [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'A Bolt-proof body', criteria: [{ kind: 'control', name: 'Tarmogoyf', type: 'creature', count: 1 }] }], { planning: 2, board });
  assert.equal(narrow.ledger.entries.at(-1).versions[0].criteria[0].normalized, 'type "creature" not counted: name is narrower');
});

test('env 41: "requirements", "plan_id", "objective_id" and a type-less establish are read only where unambiguous', () => {
  assert.deepEqual(normalizeOp({ op: 'establish', type: 'plan', for: 'objective1', text: 't', requirements: ['p1'] }).op.requires, ['p1']);
  assert.match(normalizeOp({ op: 'establish', type: 'plan', requires: ['p1'], requirements: ['p2'] }).error, /Both "requires" and "requirements"/);
  const ids = normalizeOp({ op: 'establish', type: 'plan', objective_id: 'objective1', text: 't', plan_id: 'plan3' });
  assert.deepEqual([ids.op.id, ids.op.for], ['plan3', 'objective1']);
  assert.match(normalizeOp({ op: 'establish', type: 'plan', for: 'objective2', objective_id: 'objective1' }).error, /"for": "objective2" and "objective_id": "objective1" differ/);
  const typed = normalizeOp({ op: 'establish', id: 'objective5', for: 'strategy1', text: 't' });
  assert.equal(typed.op.type, 'objective');
  assert.deepEqual(typed.transforms, ['"type" read as "objective" from "id": "objective5"']);
  assert.equal(normalizeOp({ op: 'establish', id: 'new_plan', text: 't' }).op.type, undefined, 'a label that names no type gives none');
});

test('env 41: the prompt advertises no future ids; a guessed id after a refused establish of its type is refused', () => {
  const text = renderPlanning({ ledger: base(), boardText: 'Board: test.', turn: 1 });
  assert.doesNotMatch(text, /Next free ids/);
  assert.match(text, /give it a label of your own in "id" and use that label; the ledger numbers it/);
  // The first plan is refused, so the second becomes plan2. "for": "plan2" is a guess and must not bind to it.
  const r = applyOps(base(), [
    { op: 'establish', type: 'plan', for: 'objective9', text: 'Refused plan' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Admitted plan' },
    { op: 'establish', type: 'task', for: 'plan2', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
  ], { planning: 2, board });
  assert.equal(r.ledger.entries.find(e => e.id === 'plan2').versions[0].text, 'Admitted plan');
  assert.match(r.rejected[1].error, /"for": "plan2" isn't in your ledger \(a plan establish earlier in this reply was refused, so new plan numbers can't be predicted\)/);
  assert.equal(r.rejected[1].resolution[0].outcome, 'speculative_id');
  // With nothing refused the numbering holds; the match is recorded as unlabelled.
  const ok = applyOps(base(), [
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Admitted plan' },
    { op: 'establish', type: 'task', for: 'plan2', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] },
  ], { planning: 2, board });
  assert.deepEqual(ok.rejected, []);
  assert.equal(ok.applied[1].resolution[0].outcome, 'unlabelled_new_entry');
});

test('env 41: a parent refusal says what the named parent is and lists the open ones', () => {
  const closed = applyOps(base(), [{ op: 'abandon', id: 'plan1', why: 'gone' }], { planning: 2, board }).ledger;
  const r = applyOps(closed, [{ op: 'establish', type: 'task', for: 'plan1', text: 'Bolt', criteria: [{ kind: 'cast', name: 'Lightning Bolt' }] }], { planning: 3, board });
  assert.match(r.rejected[0].error, /A task needs "for": an active plan id\. plan1 is abandoned\. There is no open plan; establish one first\./);
  const p = applyOps(base(), [{ op: 'establish', type: 'plan', for: 'objective7', text: 'x' }], { planning: 2, board });
  assert.match(p.rejected[0].error, /"objective7" is not an entry\. Open objectives: objective1 "Chip damage"\./);
});

test('env 41: lessons cited on an op are kept with what it did', () => {
  const r = applyOps(base(), [{ op: 'keep', id: 'plan1', why: 'still the line', lessons: ['m96'] }], { planning: 2, board });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.applied[0].lessons, ['m96']);
});

// Environment 42: the prompt teaches labels by example, and "source" is "sources" only for a list of source ids.
import { readFileSync } from 'node:fs';

test('env 44: the planning prompt\'s operation shapes are slots only: no example text, ids, cards or tags to copy', () => {
  const prompt = readFileSync(new URL('../server/magic/prompts/commander-planning.md', import.meta.url), 'utf8');
  const shapes = prompt.split('\n').filter(l => l.startsWith('{"op"') || l.startsWith('{"kind"'));
  assert.equal(shapes.length, 14, 'environment 52 added the counters criterion; 57 the temporal objective; 66 swapped keep for assess and intend');
  // Fixed vocabulary, not example content: "until" is a mode name, like "establish" is an op (environment 57).
  const literal = new Set(['establish', 'revise', 'keep', 'assess', 'intend', 'strategy', 'objective', 'plan', 'task', 'policy', 'goal1', 'control', 'life', 'cast', 'zone_count', 'counters', 'opponent', 'until']);
  for (const line of shapes) {
    for (const [, value] of line.matchAll(/":"([^"]*)"/gu)) assert.ok(literal.has(value) || /^<[^<>]+>$/u.test(value), `"${value}" in ${line}`);
    for (const [, value] of line.matchAll(/\["([^"]*)"\]/gu)) assert.match(value, /^<[^<>]+>$/u, line);
  }
  assert.doesNotMatch(prompt, /\b(strategy|objective|plan|task|policy)[1-9]\b|\bp\d+\b|\bm\d+\b|k\d+@r\d+|new_[a-z]+/u, 'no example ids or labels');
  assert.doesNotMatch(renderPlanning({ ledger: base(), boardText: 'Board: test.', turn: 1 }).split('\n').slice(-3).join('\n'), /new_|Next free/u);
});

test('env 44: a slot copied as written is refused, not applied', () => {
  const r = applyOps(base(), [
    { op: 'establish', type: 'task', for: 'plan1', text: '<one action>', criteria: [{ kind: 'cast', name: '<card name>' }] },
    { op: 'establish', type: 'objective', for: '<strategy ID or label>', text: 'x', criteria: [{ kind: 'life', player: 'opponent', max: 0 }] },
  ], { planning: 2, board });
  assert.equal(r.applied.length, 0);
  assert.equal(r.rejected.length, 2);
  const plan = applyOps(base(), [{ op: 'establish', type: 'plan', for: 'objective1', text: '<how you get there>' }], { planning: 2, board });
  assert.match(plan.rejected[0].error, /"text" is "<how you get there>", a slot from the operation shapes copied as written/);
});

test('env 44: criteria keyed by kind are read where the shape fixes the meaning, and still checked', () => {
  const life = normalizeOp({ op: 'establish', type: 'objective', criteria: { life: { player: 'opponent', max: 4 } } });
  assert.deepEqual(life.op.criteria, [{ kind: 'life', player: 'opponent', max: 4 }]);
  assert.deepEqual(life.transforms, ['criteria keyed by "life" read as [{"kind": "life", ...}]']);
  assert.deepEqual(normalizeOp({ op: 'establish', type: 'task', criteria: { cast: 'p14' } }).op.criteria, [{ kind: 'cast', name: 'p14' }]);
  assert.deepEqual(normalizeOp({ op: 'establish', type: 'task', criteria: { cast: { card: 'p29' } } }).op.criteria, [{ kind: 'cast', name: 'p29' }]);
  assert.deepEqual(normalizeOp({ op: 'establish', type: 'task', criteria: { kind: 'cast', name: 'Lightning Bolt' } }).op.criteria, [{ kind: 'cast', name: 'Lightning Bolt' }]);
  assert.deepEqual(normalizeOp({ op: 'establish', type: 'task', criteria: [{ life: { player: 'opponent', max: 0 } }] }).op.criteria, [{ kind: 'life', player: 'opponent', max: 0 }]);
  // Not fixed by the shape: left as sent, and refused with what was sent and what is taken.
  const count = { op: 'establish', type: 'objective', for: 'strategy1', text: 'board', criteria: { count: { card_type: 'creature', player: 'self' }, min: 1 } };
  assert.deepEqual(normalizeOp(count).transforms, []);
  const r = applyOps(base(), [count], { planning: 2, board });
  assert.match(r.rejected[0].error, /"criteria" must be a list of 1 to 3 objects, each with "kind" \("control", "life", "cast", "zone_count" or "counters"\) and that kind's fields\. You sent an object with "count", "min"\./);
  // Read, then still checked by the schema and the evidence rules.
  const objCast = applyOps(base(), [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Eidolon', criteria: { cast: 'p14' } }], { planning: 2, board });
  assert.match(objCast.rejected[0].error, /"cast" criteria are not for objectives: .* an objective is checked on the board/);
  const extra = applyOps(base(), [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Burn', criteria: { life: { player: 'opponent', max: 4, by: 'burn' } } }], { planning: 2, board });
  assert.match(extra.rejected[0].error, /"by" is not read on a life criterion/);
  const ok = applyOps(base(), [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Burn to 4', criteria: { life: { player: 'opponent', max: 4 } } }], { planning: 2, board });
  assert.deepEqual(ok.rejected, []);
  assert.deepEqual(ok.applied[0].normalization.transforms, ['criteria keyed by "life" read as [{"kind": "life", ...}]']);
  const noKind = applyOps(base(), [{ op: 'establish', type: 'task', for: 'plan1', text: 'x', criteria: [{ name: 'Lightning Bolt' }] }], { planning: 2, board });
  assert.match(noKind.rejected[0].error, /Criterion 1 has no "kind" \(it has "name"\)/);
});

test('env 42: "source" is read as "sources" only when every item is a source id', () => {
  const ids = normalizeOp({ op: 'establish', type: 'policy', source: ['m98', 'k3@r1'] });
  assert.deepEqual(ids.op.sources, ['m98', 'k3@r1']);
  assert.deepEqual(ids.transforms, ['"source" read as "sources" (every item is a source id)']);
  assert.equal(normalizeOp({ op: 'establish', type: 'policy', source: ['knowledge'] }).op.source[0], 'knowledge', 'free text is left to be refused');
  assert.equal(normalizeOp({ op: 'establish', type: 'policy', source: 'standard_burn_play' }).op.sources, undefined);
  assert.match(normalizeOp({ op: 'establish', type: 'policy', source: ['m98'], sources: ['m97'] }).error, /Both "sources" and "source"/);
});
