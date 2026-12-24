import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { labReport, readReviews, saveReview } from '../server/magic/harness-lab.mjs';

// Step C of the harness report (2026-12-23): Brad's labels and the report the Laboratory shows. Temporary folders only.
function game(root, id, env, rows) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, env_version: env, model: 'test-gemma', batch_id: 'run-a' }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ winner: 'steve', end_reason: 'game_over' }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}
const main = (n, turn, extra) => ({ n, turn, context: `T${turn} Precombat Main/Precombat Main (Steve) YOUR_MAIN`, action_type: 'GAME_SELECT', decided_by: 'steve', ...extra });
const bears = { id: 'p1', name: 'Grizzly Bears', action: 'cast', mana_cost: '{1}{G}' };
const catalog = { byName: new Map([['grizzly bears', { name: 'Grizzly Bears', type: 'Creature — Bear', cost: '{1}{G}', text: '', keywords: [] }]]) };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-lab-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const local = path.join(root, 'games');
  game(local, '2026-12-23_10-00-00_knowledge', 81, [
    main(1, 1, { choices: [bears], outcome: 'passed', attempts: [{ n: 1, result: 'ok', parsed: { why: 'I have no mana.', choice: 'pass' } }] }),
    main(2, 2, { choices: [bears], outcome: 'passed', attempts: [{ n: 1, result: 'ok', parsed: { why: 'Holding it for their turn.', choice: 'pass' } }] }),
    main(3, 3, { choices: [bears], outcome: 'passed_after_retry', attempts: [
      { n: 1, result: 'illegal', error: '"task3" is not one of the legal choices (p1)', parsed: { why: 'Do task3.', choice: 'task3' } },
      { n: 2, result: 'ok', parsed: { why: 'Pass.', choice: 'pass' } }] }),
  ]);
  return { root, local, imports: path.join(root, 'imports'), reviewsFile: path.join(root, 'harness-review.json') };
}

test('a label is saved whole, can be cleared, and refuses anything that is not a report item', t => {
  const { reviewsFile } = setup(t);
  const key = '2026-12-23_10-00-00_knowledge#1:cast_main';
  assert.equal(saveReview(key, 'confirmed', { note: ' really had mana ', file: reviewsFile }).verdict, 'confirmed');
  assert.equal(readReviews(reviewsFile)[key].note, 'really had mana');
  assert.equal(saveReview('2026-12-23_10-00-00_knowledge#3:incident:plan-id-as-choice', 'not_a_failure', { file: reviewsFile }).verdict, 'not_a_failure');
  assert.equal(saveReview(key, null, { file: reviewsFile }), null);
  assert.deepEqual(Object.keys(readReviews(reviewsFile)), ['2026-12-23_10-00-00_knowledge#3:incident:plan-id-as-choice']);
  assert.throws(() => saveReview('../../etc#1:cast_main', 'confirmed', { file: reviewsFile }), /not a report item/u);
  assert.throws(() => saveReview(key, 'maybe', { file: reviewsFile }), /A label is one of/u);
  assert.deepEqual(fs.readdirSync(path.dirname(reviewsFile)).filter(f => f.endsWith('.tmp')), []);
});

test('the Laboratory report carries a review queue whose labels move the counts', t => {
  const paths = setup(t);
  const before = labReport({}, { ...paths, catalog });
  assert.deepEqual(before.envs, [81]);
  assert.equal(before.ledger.cast_main.suspected, 1);
  assert.equal(before.ledger.cast_main.strategic, 1);
  const keys = before.queue.map(i => i.key);
  assert.ok(keys.includes('2026-12-23_10-00-00_knowledge#1:cast_main'));
  assert.ok(keys.includes('2026-12-23_10-00-00_knowledge#2:cast_main'), 'strategic chances can be reviewed too');
  assert.ok(keys.includes('2026-12-23_10-00-00_knowledge#3:incident:plan-id-as-choice'));
  assert.equal(before.incidents, undefined, 'the raw lists stay on the server');

  saveReview('2026-12-23_10-00-00_knowledge#1:cast_main', 'not_a_failure', { file: paths.reviewsFile });
  saveReview('2026-12-23_10-00-00_knowledge#2:cast_main', 'confirmed', { file: paths.reviewsFile });
  const after = labReport({}, { ...paths, catalog });
  assert.equal(after.ledger.cast_main.suspected, 0);
  assert.equal(after.ledger.cast_main.confirmed, 1);
  assert.equal(after.reviewed, 2);
  const overturned = after.queue.find(i => i.key === '2026-12-23_10-00-00_knowledge#1:cast_main');
  assert.equal(overturned.review.verdict, 'not_a_failure', 'a label stays in the queue so it can be undone');
  assert.equal(after.queue.at(-1).review != null, true, 'labelled items sort after open ones');
  assert.equal(labReport({ source: 'imports' }, { ...paths, catalog }).empty, true);
});
