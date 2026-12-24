// Environment 88: two reply shapes from the environment-87 harness report, read as meant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReply } from '../server/magic/decide.mjs';

test('an answer written as JSON inside "choice" is read as those fields (2026-12-24_02-30-28 #47)', () => {
  const p = { action_type: 'GAME_GET_MULTI_AMOUNT', response_type: 'multi_amount', message: 'Assign combat damage among creatures blocking Eldrazi Linebreaker',
    items: [{ default: 2, min: 0, max: 4, description: 'Ornithopter, P/T: 0/2' }], total_min: 2, total_max: 4 };
  const v = validateReply({ why: 'Trample.', choice: '{"amounts": [2]}' }, p);
  assert.equal(v.ok, true);
  assert.deepEqual(v.args, { amounts: '2' });
  assert.equal(validateReply({ why: 'x', choice: '{not json' }, p).ok, false, 'broken JSON is still judged as written');
});

test('"blockers": "no" with "choice": "no" is no blocks (2026-12-24_02-24-49 #109)', () => {
  const p = { action_type: 'GAME_SELECT', message: 'Select blockers', response_type: 'select', required: false,
    choices: [{ index: 0, id: 'p7', name: 'Anticausal Vestige', choice_type: 'blocker' }],
    incoming_attackers: [{ id: 'p40', name: 'Inkmoth Nexus' }] };
  const v = validateReply({ why: 'Let it through.', blockers: 'no', choice: 'no' }, p);
  assert.equal(v.ok, true);
  assert.equal(v.passed, true);
});
