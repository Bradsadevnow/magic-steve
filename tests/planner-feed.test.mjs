import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { ledgerDiff, ledgerFeed, plannerModel } from '../public/js/planner-feed.js';

const board = [{ is_you: true, name: 'Steve', hand: [], battlefield: [] }];
const turn1 = applyOps(createLedger({ commander: true }), [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide' },
  { op: 'establish', type: 'objective', for: 'strategy1', text: 'Three creatures', criteria: [{ kind: 'control', type: 'creature', count: 3 }] },
  { op: 'establish', type: 'plan', for: 'objective1', text: 'Ramp, then engines' },
  { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Wood Elves', criteria: [{ kind: 'cast', name: 'Wood Elves' }] },
  { op: 'establish', type: 'policy', text: 'Save removal', kind: 'open' },
], { turn: 1, board, planning: 1 }).ledger;
const turn2 = applyOps(turn1, [
  { op: 'complete', id: 'task1', why: 'Wood Elves resolved' },
  { op: 'revise', id: 'plan1', text: 'Ramp into Huntmaster', why: 'drew it' },
  { op: 'abandon', id: 'strategy1', why: 'They wiped the board' },
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Rebuild with tokens', why: 'board is empty' },
], { turn: 2, board, planning: 2 }).ledger;

test('the planner pop-out shows the live tree and shelves of what got done and dropped', () => {
  const m = plannerModel(turn2, [{ n: 9, schedule: { tasks: [] } }]);
  assert.deepEqual(m.tree.map(e => `${e.id}:${e.depth}`), ['goal1:0', 'strategy2:1', 'policy1:0']);
  assert.deepEqual(m.done.map(e => e.id), ['task1']);
  assert.equal(m.done[0].why, 'Wood Elves resolved');
  assert.deepEqual(m.dropped.map(e => e.id).sort(), ['objective1', 'plan1', 'strategy1'], 'abandoning a strategy drops what hung off it');
  assert.equal(m.dropped.find(e => e.id === 'strategy1').why, 'They wiped the board');
});

test('the feed reads newest first, his closes before his new entries within a turn', () => {
  const feed = ledgerFeed(turn2);
  assert.equal(feed[0].turn, 2);
  const t2 = feed.filter(f => f.turn === 2).map(f => `${f.id} ${f.op}`);
  assert.ok(t2.indexOf('strategy2 established') < t2.indexOf('strategy1 abandoned'), 'newest first: the new strategy above the one it replaced');
  assert.ok(t2.indexOf('plan1 revised') < t2.indexOf('task1 completed'));
  assert.equal(feed.find(f => f.id === 'plan1' && f.op === 'revised').text, 'Ramp into Huntmaster');
  assert.equal(feed.find(f => f.id === 'plan1' && f.op === 'established').text, 'Ramp, then engines', 'an establish row keeps the words it was born with');
});

test('a ledger update is diffed into the changes the window animates', () => {
  assert.deepEqual(ledgerDiff(turn1, turn2), { added: ['strategy2'], completed: ['task1'], dropped: ['strategy1', 'objective1', 'plan1'], revised: [] });
  const revisedOnly = applyOps(turn1, [{ op: 'revise', id: 'plan1', text: 'Ramp into Huntmaster', why: 'drew it' }], { turn: 2, board, planning: 2 }).ledger;
  assert.deepEqual(ledgerDiff(turn1, revisedOnly).revised, ['plan1']);
  assert.deepEqual(ledgerDiff(null, turn2), { added: [], completed: [], dropped: [], revised: [] }, 'the first look at a game animates nothing');
});
