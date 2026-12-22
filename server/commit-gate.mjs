// Commits to shared knowledge (Brad, 2026-12-22). Inference runs concurrently: any number of games can be reflected
// on, extracted, or have knowledge changes proposed at once. Only the commit is serialized, by SQLite's write lock
// (BEGIN IMMEDIATE), which holds across processes too. Inside one transaction a commit:
//
// 1. replays, if its job key already committed (so a retried job is effectively once, even after a crash between the
//    write and the caller's bookkeeping);
// 2. checks that what it planned from has not changed (a fingerprint of the rows it read), and if it has, rolls back
//    and asks the caller to plan again;
// 3. applies its changes and their receipts;
// 4. records the job key with its result.
//
// Nothing waits on a person here: a change that needs Brad's approval is committed as a proposal, and the job is done.
import { createHash } from 'node:crypto';

export class StaleRead extends Error {
  constructor(what) {
    super(`What this change was planned from has changed (${what}).`);
    this.stale = true;
  }
}

export function ensureCommitTables(d) {
  d.exec(`CREATE TABLE IF NOT EXISTS committed_jobs (
    job_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    result_json TEXT,
    committed_at TEXT NOT NULL
  )`);
}

/** A short, stable fingerprint of rows read for a plan. Order doesn't matter. */
export function fingerprint(rows) {
  const lines = rows.map(row => JSON.stringify(row)).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 24);
}

export function committedJob(d, jobKey) {
  ensureCommitTables(d);
  const row = d.prepare('SELECT kind, result_json, committed_at FROM committed_jobs WHERE job_key = ?').get(jobKey);
  if (!row) return null;
  let result = null;
  try { result = JSON.parse(row.result_json ?? 'null'); } catch { result = null; }
  return { kind: row.kind, result, committedAt: row.committed_at };
}

/**
 * One commit, effectively once. `check(d)` returns a string naming what changed when the plan is stale, or nothing.
 * `apply(d)` writes and returns a JSON-safe result. Both run inside the transaction.
 */
export function commitOnce(d, { jobKey, kind, check = null, apply }) {
  if (!jobKey) throw new Error('A shared commit needs a job key.');
  ensureCommitTables(d);
  d.exec('BEGIN IMMEDIATE');
  try {
    const done = d.prepare('SELECT result_json FROM committed_jobs WHERE job_key = ?').get(jobKey);
    if (done) {
      d.exec('COMMIT');
      let result = null;
      try { result = JSON.parse(done.result_json ?? 'null'); } catch { result = null; }
      return { replayed: true, result };
    }
    const stale = check ? check(d) : null;
    if (stale) throw new StaleRead(stale);
    const result = apply(d);
    d.prepare('INSERT INTO committed_jobs (job_key, kind, result_json, committed_at) VALUES (?, ?, ?, ?)')
      .run(jobKey, kind, JSON.stringify(result ?? null), new Date().toISOString());
    d.exec('COMMIT');
    return { replayed: false, result };
  } catch (error) {
    try { d.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

/**
 * Plan (concurrently, outside any transaction), then commit; plan again when the commit finds the plan stale.
 * `plan()` returns { check, apply } or { skip: result } when there is nothing to commit.
 */
export async function planAndCommit(d, { jobKey, kind, plan, attempts = 3 }) {
  const done = committedJob(d, jobKey);
  if (done) return { replayed: true, result: done.result };
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const planned = await plan({ attempt });
    if (planned?.skip !== undefined) return { replayed: false, skipped: true, result: planned.skip };
    try {
      return { ...commitOnce(d, { jobKey, kind, check: planned.check, apply: planned.apply }), attempts: attempt };
    } catch (error) {
      if (!error.stale) throw error;
      last = error;
    }
  }
  throw new Error(`${last?.message ?? 'The plan went stale.'} Planned ${attempts} times; try again.`);
}

/** Runs fn inside the caller's transaction as a savepoint, or in its own transaction. */
export function inTransaction(d, fn) {
  if (d.isTransaction) {
    const name = `t_${Math.random().toString(36).slice(2, 10)}`;
    d.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn();
      d.exec(`RELEASE ${name}`);
      return out;
    } catch (error) {
      try { d.exec(`ROLLBACK TO ${name}`); d.exec(`RELEASE ${name}`); } catch { /* the outer transaction decides */ }
      throw error;
    }
  }
  d.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    d.exec('COMMIT');
    return out;
  } catch (error) {
    try { d.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}
