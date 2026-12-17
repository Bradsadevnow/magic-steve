import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOps, createLedger, renderLedger } from '../server/magic/plans.mjs';
import { manaValue, scheduleOutcome, scheduleTasks, taskMetrics, trackerLines } from '../server/magic/scheduler.mjs';
import { outcomeText } from '../public/js/task-scheduler.js';
import { scheduleView } from '../public/js/task-scheduler.js';

const board = (hand, battlefield) => [{ is_you: true, name: 'Steve', commanders: ['Lathril, Blade of the Elves'], hand, battlefield }];
// As XMage sends them on the battlefield: no is_land, no tapped:false.
const lands = n => [...Array.from({ length: n }, (_, i) => ({ id: `p${90 + i}`, name: 'Forest' })), { id: 'p99', name: 'Swamp', tapped: true }];

function ledgerWith(ops) {
  const r = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Board', criteria: [{ kind: 'control', type: 'creature', count: 3 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Ramp then engines' },
    ...ops,
  ], { turn: 3, board: board([], []) });
  assert.deepEqual(r.rejected, []);
  return r.ledger;
}

test('tasks can wait on other tasks, carried through revise and shown in the ledger', () => {
  const ledger = ledgerWith([
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Huntmaster', criteria: [{ kind: 'cast', name: 'Lys Alana Huntmaster' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Lathril', after: ['task1'], criteria: [{ kind: 'cast', name: 'Lathril, Blade of the Elves' }] },
  ]);
  assert.match(renderLedger(ledger), /task2 for plan1: Cast Lathril \| confirm .* \| after task1/u);
  const revised = applyOps(ledger, [{ op: 'revise', id: 'task2', text: 'Cast Lathril next', why: 'clearer' }], { turn: 3 }).ledger;
  assert.deepEqual(revised.entries.find(e => e.id === 'task2').versions.at(-1).after, ['task1']);
  const bad = applyOps(ledger, [{ op: 'establish', type: 'plan', for: 'objective1', text: 'x', after: ['task1'] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'y', after: ['task9'], criteria: [{ kind: 'cast', name: 'Elvish Mystic' }] }], { turn: 3 });
  assert.equal(bad.rejected.length, 2);
});

test('the shadow scheduler sorts tasks by what XMage offers, and never judges a pass', () => {
  assert.equal(manaValue('{2}{G}{G}'), 4);
  assert.equal(manaValue('{X}{G}'), 1);
  const ledger = ledgerWith([
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Huntmaster', criteria: [{ kind: 'cast', name: 'Lys Alana Huntmaster' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Lathril', after: ['task1'], criteria: [{ kind: 'cast', name: 'Lathril, Blade of the Elves' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Beast Whisperer', criteria: [{ kind: 'cast', name: 'Beast Whisperer' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Archdruid', criteria: [{ kind: 'cast', name: 'Elvish Archdruid' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Have five Elves', criteria: [{ kind: 'control', subtype: 'Elf', count: 5 }] },
  ]);
  const p = {
    choices: [{ id: 'p13', name: 'Lys Alana Huntmaster', action: 'cast' }, { id: 'p4', name: 'Lathril, Blade of the Elves', action: 'activate', playable_abilities: ['Cast Lathril, Blade of the Elves'] }],
    board: board([{ id: 'p13', name: 'Lys Alana Huntmaster', mana_cost: '{2}{G}{G}' }, { id: 'p20', name: 'Beast Whisperer', mana_cost: '{4}{G}{G}' }], lands(4)),
  };
  const s = scheduleTasks(ledger, p);
  assert.deepEqual(s.tasks.map(t => [t.id, t.status, t.choices ?? t.reason]), [
    ['task1', 'ready', ['p13']],
    ['task2', 'blocked', 'waiting on task1'],
    ['task3', 'blocked', 'Beast Whisperer: needs 6 mana, 4 untapped lands'],
    ['task4', 'blocked', 'Elvish Archdruid: not in hand'],
    ['task5', 'pursuing', 'the board has not reached it yet'],
  ]);
  assert.deepEqual([s.ready, s.blocked, s.pursuing], [1, 3, 1]);
  assert.deepEqual(scheduleOutcome(s, { verb: 'mtg_choose', args: { choice: 'p13' } }), { kind: 'took_ready', task: 'task1', deferred: [] });
  assert.deepEqual(scheduleOutcome(s, { verb: 'mtg_pass', args: {} }), { kind: 'passed', task: null, deferred: ['task1'] });
  assert.equal(scheduleTasks(createLedger({ commander: false }), p), null, 'only the Commander ledger has tasks');

  const view = scheduleView([{ n: 1, schedule: { ...s, outcome: { kind: 'passed', deferred: ['task1'] } } }, { n: 2 },
    { n: 3, schedule: { ...s, outcome: { kind: 'took_ready', task: 'task1', deferred: [] } } }]);
  assert.equal(view.latest.n, 3);
  assert.deepEqual(view.tally, { took_ready: 1, passed: 1, other_move: 0, none_ready: 0 });
});

test('env 33: the task tracker shows every ready task as an option, blocked and pursuing reasons, and only verified completions', () => {
  const ledger = ledgerWith([
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Huntmaster', criteria: [{ kind: 'cast', name: 'Lys Alana Huntmaster' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Lathril', after: ['task1'], criteria: [{ kind: 'cast', name: 'Lathril, Blade of the Elves' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Elvish Mystic', criteria: [{ kind: 'cast', name: 'Elvish Mystic' }] },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Have five Elves', criteria: [{ kind: 'control', subtype: 'Elf', count: 5 }] },
  ]);
  const p = {
    choices: [{ id: 'p13', name: 'Lys Alana Huntmaster', action: 'cast' }, { id: 'p5', name: 'Elvish Mystic', action: 'cast' },
      { id: 'p4', name: 'Lathril, Blade of the Elves', action: 'activate', playable_abilities: ['Cast Lathril, Blade of the Elves'] }],
    board: board([{ id: 'p13', name: 'Lys Alana Huntmaster', mana_cost: '{2}{G}{G}' }, { id: 'p5', name: 'Elvish Mystic', mana_cost: '{G}' }], lands(4)),
  };
  const s = scheduleTasks(ledger, p);
  const policyTrace = { entries: [{ id: 'policy1', outcome: 'MATCH', strength: 'prefer', kind: 'hold', text: 'Keep Mystic for later', cards: [{ id: 'p5', name: 'Elvish Mystic' }] },
    { id: 'policy2', outcome: 'NO_MATCH', strength: 'must', kind: 'avoid', text: 'Never cast Huntmaster', cards: [{ id: 'p13' }] }] };
  const lines = trackerLines(s, ledger, policyTrace);
  assert.deepEqual(lines.slice(0, 5), [
    '▶ ready: task1 Cast Huntmaster → "p13"',
    '▶ ready: task3 Cast Elvish Mystic → "p5"',
    '   ⚠ policy1 (prefer hold) covers this card: "Keep Mystic for later". The policy still governs; a ready task doesn\'t override it.',
    '⏸ blocked: task2 Cast Lathril — waiting on task1',
    '… pursuing: task4 Have five Elves — the board has not reached it yet',
  ]);
  assert.match(lines.join('\n'), /2 tasks are ready; they are listed in plan order, not by priority/u, 'no implied priority');
  assert.match(lines.join('\n'), /"defer": "threat", "better", "save" or "changed"/u);
  assert.doesNotMatch(lines.join('\n'), /policy2/u, 'only policies that apply here');

  // Choosing the action is not completion: nothing is done until the game's evidence confirms it.
  assert.doesNotMatch(lines.join('\n'), /✓ done/u);
  const t1 = ledger.entries.find(e => e.id === 'task1');
  const after = structuredClone(ledger);
  Object.assign(after.entries.find(e => e.id === 'task1'), { status: 'completed',
    ending: { by: 'engine', verification: 'confirmed', evidence: [{ line: 'Steve cast Lys Alana Huntmaster' }] } });
  assert.ok(t1.status === 'active');
  const next = scheduleTasks(after, p);
  const nextLines = trackerLines(next, after, null);
  assert.match(nextLines.join('\n'), /✓ done: task1 Cast Huntmaster \(the game shows: Steve cast Lys Alana Huntmaster\)/u);
  assert.match(nextLines.join('\n'), /▶ ready: task2 Cast Lathril → "p4" \(after task1 ✓\)/u, 'dependencies shown on ready tasks');

  // Deferral reasons, dependency violations, and the game's numbers.
  const other = scheduleOutcome(s, { verb: 'mtg_choose', args: { choice: 'p99' } }, 'none', 'threat');
  assert.deepEqual(other, { kind: 'other_move', task: null, deferred: ['task1', 'task3'], defer: 'threat', serves: 'none' });
  assert.match(outcomeText(other), /his call: an immediate threat/u);
  const early = scheduleOutcome(s, { verb: 'mtg_choose', args: { choice: 'p4' } }, 'task2', 'sooner');
  assert.equal(early.dependency_violation, 'task2');
  assert.equal(early.defer_raw, 'sooner', 'an unknown reason is kept, not trusted');
  assert.match(outcomeText(early), /ahead of its plan \(task2\)/u);
  const took = scheduleOutcome(s, { verb: 'mtg_choose', args: { choice: 'p13' } }, 'task1');
  const m = taskMetrics([
    { schedule: { outcome: took }, decided_by: 'steve', serves: 'task1' },
    { schedule: { outcome: other }, decided_by: 'steve', serves: 'none' },
    { schedule: { outcome: early }, decided_by: 'steve', serves: 'task2' },
  ], after);
  assert.deepEqual(m, { ready_decisions: 3, took_ready: 1, deferred: 2, deferred_with_reason: 1, defer_reasons: { threat: 1 },
    dependency_violations: 1, created: 4, completed_verified: 1, completed_with_plan: 0, abandoned_by_steve: 0, closed_otherwise: 0,
    still_active: 3, decisions_with_tasks: 3, serves_a_task: 2 });
  assert.deepEqual(trackerLines({ tasks: [] }, ledger), [], 'nothing to show, no block');
});
