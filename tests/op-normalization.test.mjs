// Environment 39: deterministic alias normalization before validation, with provenance; conflicts and ambiguity
// refused with what to send instead; duplicate active tasks flagged, not merged (synthetic copies of Gemma 12B's
// game 2026-12-18_16-59-14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, cardReference, createLedger, duplicateTasks, normalizeOp, renderLedger } from '../server/magic/plans.mjs';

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
  assert.deepEqual(fresh.applied[0].normalization.transforms, ['op "task" read as establish type task', '"id": "task9" dropped (new entries are numbered by the ledger)']);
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
