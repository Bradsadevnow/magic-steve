import test from 'node:test';
import assert from 'node:assert/strict';
import { plannerAudit } from '../server/magic/planner-audit.mjs';

test('the audit pins the exact decision across ledger, board, policy, recall and execution', () => {
  const earlier = { revision: 3, entries: [{ id: 'strategy1' }] };
  const later = { revision: 5, entries: [{ id: 'strategy2' }] };
  const board = [{ name: 'Steve', life: 13 }, { name: 'Mage', life: 8 }];
  const trace = { versions: { ledger_revision: 3 }, entries: [{ id: 'policy1', outcome: 'SKIP', checks: [{ reason: 'Wrong phase' }] }] };
  const recordedRecall = { state_revision: 14, injected_text: 'Old memory' };
  const history = {
    finalLedger: { revision: 6, entries: [] },
    decisions: [
      { n: 42, turn: 3, observation: 'O14', state_revision: 14, visible_state: { board }, policy_trace: trace, recall: recordedRecall,
        audit: { execution: [{ actor: 'steve', attempt: 2, receipt: 'r1', warden: 'ACCEPT', authorized: { args: { choice: 'p18' } },
          bridge: { status: 'accepted', gameSeq: 99 } }] },
        attempts: [{ n: 1, result: 'illegal', parsed: { choice: 'p999' }, error: 'Unknown card' },
          { n: 2, result: 'ok', parsed: { choice: 'p18' } }],
        choices: [{ id: 'p18', name: 'Ornithopter' }], outcome: 'chose_after_retry' },
      { n: 43, turn: 3, state_revision: 15, visible_state: { board: [{ name: 'Steve', life: 7 }] },
        audit: { before: { revision: 15, ledger: later } }, outcome: 'auto_passed', recall: { injected_text: 'New memory' } },
    ],
    plans: [{ n: 1, at_decision: 40, ledger_after: earlier }, { n: 2, at_decision: 43, ledger_after: later }],
    observations: [{ observation: 'O14', revision: 14, board, changed_facts: ['life'] }],
    events: [{ at_decision: 42, event_count: 1, history: 'Cast confirmed' }, { at_decision: 43, event_count: 1, history: 'Another event' }],
  };
  const replay = plannerAudit(history, 42);
  const live = plannerAudit(history);
  assert.deepEqual(replay.frame.ledger, earlier);
  assert.deepEqual(replay.overview, { source: 'final', ledger: history.finalLedger });
  assert.deepEqual(live.overview, replay.overview);
  assert.deepEqual(replay.frame.before.board, board);
  assert.deepEqual(replay.frame.before.changes, ['life']);
  assert.deepEqual(replay.frame.trace, trace);
  assert.deepEqual(replay.frame.recall, recordedRecall);
  assert.equal(replay.frame.attempts[0].request.choice, 'p999');
  assert.equal(replay.frame.execution[0].authorized.args.choice, 'p18');
  assert.equal(replay.frame.execution[0].bridge.gameSeq, 99);
  assert.equal(replay.frame.events[0].history, 'Cast confirmed');
  assert.equal(replay.frame.following.events[0].history, 'Another event');
  assert.deepEqual(replay.timeline[0].flags, ['Retry', 'Execution issue']);
  assert.equal(replay.timeline[1].routine, true);
  assert.deepEqual(live, plannerAudit(history, 43), 'Live and Replay select from the same records');
  assert.deepEqual(live.frame.ledger, later);
  assert.equal(live.frame.recall.injected_text, 'New memory');
  assert.equal(plannerAudit(history, 99).frame, null);
});

test('a missing historical snapshot stays missing and the recorded prompt can still be read', () => {
  const decision = { n: 42, turn: 3, state_revision: 11, prompt_revision: 12,
    visible_state: { board: ['earlier board'] }, choice: 'unrelated',
    prompt: '=== GOALS & PLANS ===\nRecorded intent\n\n=== DECISION ===\nPick a target',
    policy_trace: { versions: { ledger_revision: 10 }, compliance: { overall_disposition: 'HOLD' } },
    recall: { state_revision: 11, injected_text: 'Stale recall' }, outcome: 'invalid_fallback' };
  const { frame, timeline } = plannerAudit({
    decisions: [decision, { n: 43, visible_state: { board: ['future board'] } }],
    plans: [{ at_decision: 39, ledger_after: { revision: 9 } },
      { at_decision: 43, ledger_after: { revision: 10 } }],
    observations: [{ revision: 13, board: ['future observation'] }],
  }, 42);
  assert.equal(frame.before.board, null);
  assert.equal(frame.ledger, null);
  assert.equal(frame.ledgerText, 'Recorded intent');
  assert.equal(frame.recall, null);
  assert.deepEqual(timeline[0].flags, ['Execution issue', 'Plan or policy conflict']);
});

test('env 33: the Planner carries the exact tracker, task badges, and the game task numbers', () => {
  const tracker = ['▶ ready: task1 Cast Bowmasters → "p11"', 'A ready task is an option, not an order: answer the board first.'];
  const history = { decisions: [
    { n: 1, turn: 1, message: 'Play spells and abilities', outcome: 'chose', decided_by: 'steve', serves: 'task1',
      schedule: { tasks: [], tracker, outcome: { kind: 'took_ready', task: 'task1', deferred: [] } } },
    { n: 2, turn: 1, message: 'Play spells and abilities', outcome: 'chose', decided_by: 'steve', serves: 'none',
      schedule: { tasks: [], tracker: [], outcome: { kind: 'other_move', task: null, deferred: ['task2'], defer: 'threat', dependency_violation: 'task3' } } },
    { n: 3, turn: 2, message: 'Play spells and abilities', outcome: 'chose', decided_by: 'steve', schedule: { tasks: [], outcome: { kind: 'none_ready', task: null, deferred: [] } } },
  ] };
  const one = plannerAudit(history, 1);
  assert.deepEqual(one.frame.tracker, tracker, 'the lines he saw, verbatim');
  assert.deepEqual(plannerAudit(history, 2).frame.tracker, []);
  assert.deepEqual(one.timeline.map(t => t.task), [{ kind: 'took_ready', task: 'task1', defer: null }, { kind: 'other_move', task: null, defer: 'threat' }, null]);
  assert.ok(one.timeline[1].flags.includes('Ahead of plan'));
  assert.deepEqual([one.tasks.ready_decisions, one.tasks.took_ready, one.tasks.deferred_with_reason, one.tasks.dependency_violations, one.tasks.serves_a_task],
    [2, 1, 1, 1, 1]);
  assert.equal(plannerAudit({ decisions: [{ n: 1, turn: 1 }] }).tasks, null, 'no schedule, no numbers');
});

test('env 34: the attempt a decision belongs to sits beside, never over, the Warden execution steps', () => {
  const row = { n: 5, turn: 3, message: 'Choose spell or ability to play', outcome: 'chose', decided_by: 'steve',
    attempts: [{ n: 1, parsed: { choice: '0' }, result: 'ok', warden: 'ACCEPT', move: { verb: 'mtg_choose', args: { choice: '0' } } }],
    execution: { id: 'x1', task: 'task2', step: 'ability', credited: false, divergence: { at: 5, kind: 'ability', intended: '-2', chose: '+1: Create' } },
    execution_closed: [{ id: 'x0', task: 'task1', result: 'canceled' }] };
  const { frame, timeline } = plannerAudit({ decisions: [row] }, 5);
  assert.ok(Array.isArray(frame.execution), 'Warden execution steps intact');
  assert.equal(frame.attempt.id, 'x1');
  assert.deepEqual(frame.attemptsClosed, [{ id: 'x0', task: 'task1', result: 'canceled' }]);
  assert.deepEqual(timeline[0].execution, { id: 'x1', task: 'task2', step: 'ability', credited: false });
  assert.ok(timeline[0].flags.includes('Task divergence'));
});

test('cognitive debugger surfaces recorded rationale, provenance, automatic passes, and contradiction/outcome flags', () => {
  const history = {
    plans: [
      {
        n: 2, at_decision: 1, turn: 1, trigger: { reason: 'scheduled_review' },
        ledger_after: { revision: 4, entries: [] },
        applied: [{ op: 'establish', id: 'strategy1', type: 'strategy', text: 'Control board', why: 'Hold interaction' }],
        rejected: [{ op: { op: 'establish', type: 'plan' }, admission: 'contradicted', error: 'Indestructible', premise_assessment: { status: 'contradicted', rule_ref: '702.12b' } }],
        rolled_back: true,
      },
    ],
    decisions: [
      {
        n: 1, turn: 1, message: 'Play instants and activated abilities', outcome: 'passed', decided_by: 'steve',
        choices: [{ id: 'p9', name: 'Solitude', action: 'cast' }],
        attempts: [{ n: 1, result: 'ok', parsed: { choice: 'no', why: 'Hold Solitude for Mage next threat.', serves: 'none' } }],
        premise_contradictions: [{ entry: 'task1', reason: 'Ketramose is indestructible' }],
      },
      {
        n: 2, turn: 1, message: 'Play instants and activated abilities', outcome: 'auto_passed', decided_by: 'auto',
        choices: [],
        schedule: { tasks: [{ id: 'task1', status: 'missed_window', reason: 'window "before_blockers" closed' }] },
        outcome_assessments: [{ execution_result: 'unknown', expected_effect: 'Ketramose removed', observed_state: 'Remains', premise_assessment: 'contradicted', planner_review: 'requested' }],
      },
    ],
  };

  const d1 = plannerAudit(history, 1);
  assert.equal(d1.frame.move, 'passed');
  assert.deepEqual(d1.frame.choices, [{ id: 'p9', name: 'Solitude', action: 'cast' }]);
  assert.equal(d1.frame.reasoning.is_automatic, false);
  assert.equal(d1.frame.reasoning.rationale, 'Hold Solitude for Mage next threat.');
  assert.equal(d1.frame.planner_provenance.n, 2);
  assert.equal(d1.frame.planner_provenance.ran_here, true);
  assert.equal(d1.frame.planner_provenance.ledger_revision, 4);
  assert.equal(d1.frame.planner_provenance.rolled_back, true);
  assert.ok(d1.timeline[0].flags.includes('Premise contradiction'));

  const d2 = plannerAudit(history, 2);
  assert.equal(d2.frame.reasoning.is_automatic, true);
  assert.equal(d2.frame.reasoning.rationale, null);
  assert.equal(d2.frame.planner_provenance.ran_here, false);
  assert.equal(d2.frame.planner_provenance.at_decision, 1);
  assert.ok(d2.timeline[1].flags.includes('Outcome mismatch'));
  assert.ok(d2.timeline[1].flags.includes('Missed window'));
});
