// The commit gate every library job goes through (2026-12-22), and sleep's rule for reviewed lessons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { commitOnce, planAndCommit } from '../server/commit-gate.mjs';
import { checkSleepPlan } from '../server/memory-sleep.mjs';

test('a commit applies once per job key, and a stale plan rolls back and is planned again', async () => {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)');
  const add = text => tx => Number(tx.prepare('INSERT INTO notes (text) VALUES (?)').run(text).lastInsertRowid);
  assert.deepEqual(commitOnce(d, { jobKey: 'j1', kind: 't', apply: add('a') }), { replayed: false, result: 1 });
  assert.deepEqual(commitOnce(d, { jobKey: 'j1', kind: 't', apply: add('a') }), { replayed: true, result: 1 }, 'a retried job commits once');
  assert.throws(() => commitOnce(d, { jobKey: 'j2', kind: 't', apply: tx => { add('b')(tx); throw new Error('crash mid-apply'); } }), /crash/u);
  assert.equal(d.prepare('SELECT count(*) AS n FROM notes').get().n, 1, 'a crash leaves neither the write nor the job record');
  assert.equal(d.prepare("SELECT count(*) AS n FROM committed_jobs WHERE job_key = 'j2'").get().n, 0);
  let plans = 0;
  const out = await planAndCommit(d, { jobKey: 'j3', kind: 't', plan: async () => {
    plans += 1;
    const seen = d.prepare('SELECT count(*) AS n FROM notes').get().n;
    if (plans === 1) d.prepare("INSERT INTO notes (text) VALUES ('someone else')").run();
    return { check: tx => (tx.prepare('SELECT count(*) AS n FROM notes').get().n === seen ? null : 'notes changed'), apply: add('c') };
  } });
  assert.equal(plans, 2, 'the first plan went stale and was made again');
  assert.equal(out.replayed, false);
  assert.deepEqual(d.prepare('SELECT text FROM notes ORDER BY id').all().map(r => r.text), ['a', 'someone else', 'c']);
});

test('sleep never rewords, corrects or rests a reviewed lesson, and merges lessons only within one evidence status', () => {
  const lesson = (id, extra = {}) => ({ id, about: 'steve', fact: `lesson ${id}`, quotes: [], links: 0, mood: null, lesson: true, status: 'untested_hypothesis', ...extra });
  const library = { memories: [lesson(1), lesson(2), lesson(3), lesson(4, { status: 'supported_by_play' }), lesson(5),
    { id: 6, about: 'steve', fact: 'a chat memory', quotes: [], links: 0, mood: null, lesson: false }], links: [], turns: [], recentIds: new Set(), originalIds: new Map(),
  dismissedPairs: new Set(), pendingPairs: new Map() };
  const { accepted, refused } = checkSleepPlan({
    merges: [{ ids: [1, 2], fact: 'one lesson', reason: 'same' }, { ids: [5, 4], fact: 'x', reason: 'r' }, { ids: [5, 6], fact: 'x', reason: 'r' }],
    rewords: [{ id: 5, fact: 'short', reason: 'r' }], retires: [{ id: 5, reason: 'r' }], corrections: [{ id: 5, fact: 'other', reason: 'r', turnId: 1, quote: 'q' }],
    links: [{ from: 4, to: 5, relation: 'contradicts', reason: 'they disagree' }],
  }, library);
  const why = refused.map(r => r.why).join('\n');
  assert.match(why, /different evidence status stay apart/u);
  assert.match(why, /merges only with other lessons/u);
  assert.equal((why.match(/changes only through review/gu) ?? []).length, 3);
  assert.deepEqual(accepted.links.map(l => l.relation), ['contradicts']);
});
