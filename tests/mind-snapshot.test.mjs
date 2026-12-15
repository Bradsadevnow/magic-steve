import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionSnapshot, followState, ledgerTree, parseLedgerText, promptSection } from '../public/js/mind-snapshot.js';

const ledgerAt = (strategy, task) => `=== GOALS & PLANS ===
Goal, strategy, objectives, plans, tasks and policies:
  goal1: Win the current game
  ${strategy} for goal1: Go wide
  objective1 for ${strategy}: Board | confirm [{"kind":"control","type":"creature","count":3}]
  plan1 for objective1: Ramp then engines
  task1 for plan1: Cast Wood Elves [completed]
  ${task} for plan1: Cast Lathril | confirm [{"kind":"cast","name":"Lathril, Blade of the Elves"}] | after task1
  policy1 [hold: p25 Poison the Cup]: Save removal
  Flag plan1: p13 Huntmaster left the battlefield.

=== DECISION ===
Decision: Play spells`;

const history = {
  decisions: [
    { n: 3, turn: 2, decided_by: 'steve', message: 'Play', prompt: ledgerAt('strategy1', 'task2'), attempts: [{ result: 'ok', move: { args: { choice: 'p4' } }, parsed: { why: 'go' } }],
      schedule: { tasks: [{ id: 'task2', status: 'ready', choices: ['p4'] }], ready: 1, blocked: 0, outcome: { kind: 'took_ready', task: 'task2', deferred: [] } }, lessons_cited: [7] },
    { n: 4, turn: 2, decided_by: 'auto', outcome: 'auto_passed', attempts: [] },
    { n: 9, turn: 3, decided_by: 'steve', message: 'Play', prompt: ledgerAt('strategy2', 'task5'), attempts: [] },
  ],
  plans: [{ n: 1, at_decision: 3, applied: [{ op: 'establish', id: 'task2' }] }, { n: 2, at_decision: 9, applied: [] }],
  recalls: [{ kind: 'decision', n: 3, shown: [7], selected: [{ id: 7, rank: 1, injected: true }] }, { kind: 'decision', n: 9, shown: [], selected: [] }],
};

test('the planner reads the ledger back exactly as the prompt showed it', () => {
  const text = promptSection(ledgerAt('strategy1', 'task2'), 'GOALS & PLANS');
  assert.ok(!text.includes('DECISION'));
  const { entries, flags } = parseLedgerText(text);
  assert.deepEqual(entries.map(e => [e.id, e.type, e.parent, e.status, e.after]), [
    ['goal1', 'goal', null, 'active', []], ['strategy1', 'strategy', 'goal1', 'active', []], ['objective1', 'objective', 'strategy1', 'active', []],
    ['plan1', 'plan', 'objective1', 'active', []], ['task1', 'task', 'plan1', 'completed', []], ['task2', 'task', 'plan1', 'active', ['task1']],
    ['policy1', 'policy', null, 'active', []]]);
  assert.equal(entries[1].text, 'Go wide');
  assert.equal(entries[5].criteria[0].name, 'Lathril, Blade of the Elves');
  assert.equal(entries[6].cards, 'hold: p25 Poison the Cup');
  assert.deepEqual(flags, ['plan1: p13 Huntmaster left the battlefield.']);
  assert.deepEqual(ledgerTree(entries).map(e => `${e.id}:${e.depth}`), ['goal1:0', 'strategy1:1', 'objective1:2', 'plan1:3', 'task1:4', 'task2:4', 'policy1:0']);
});

test('rewinding to a decision shows that decision\'s world, not the latest', () => {
  const at3 = decisionSnapshot(history, 3);
  assert.ok(at3.ledger.tree.some(e => e.id === 'strategy1') && !at3.ledger.tree.some(e => e.id === 'strategy2'));
  assert.equal(at3.ledger.tree.find(e => e.id === 'task2').schedule.status, 'ready');
  assert.equal(at3.planning.n, 1, 'the planning call that ran right before #3');
  assert.deepEqual(at3.cited, [7]);
  assert.deepEqual(at3.stages.map(s => s.key), ['observe', 'plan', 'schedule', 'recall', 'decide', 'checks'], 'runtime order');
  assert.equal(at3.stages.find(s => s.key === 'schedule').shadow, true);
  const at4 = decisionSnapshot(history, 4);
  assert.equal(at4.ledger.carried, true, 'an auto-pass had no prompt: it shows the last ledger he saw, marked');
  assert.equal(at4.ledger.seen_at, 3);
  assert.equal(at4.recall, null);
  const at9 = decisionSnapshot(history, 9);
  assert.ok(at9.ledger.tree.some(e => e.id === 'task5'));
  assert.equal(decisionSnapshot(history, 99), null);
});

test('live follows the newest decision; replay holds and counts what arrived', () => {
  assert.deepEqual(followState({ mode: 'live', selected: 3, list: [3, 9] }), { mode: 'live', selected: 9, waiting: 0 });
  assert.deepEqual(followState({ mode: 'replay', selected: 3, list: [3, 9, 12, 15], pinnedAt: 9 }), { mode: 'replay', selected: 3, waiting: 2 });
});
