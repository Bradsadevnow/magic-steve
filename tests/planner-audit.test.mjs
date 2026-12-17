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
