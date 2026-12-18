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
  const unchecked = applyOps(base(), [{ op: 'task', for: 'plan1', text: 'Cast Lightning Bolt' }], { planning: 2, board });
  assert.match(unchecked.rejected[0].error, /Supply one to three observable criteria/, 'the normalized op still meets the contract');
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
