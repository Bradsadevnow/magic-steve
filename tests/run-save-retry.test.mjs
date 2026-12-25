import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCommanderRuns } from '../server/magic/commander-runs.mjs';

const blocked = code => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

/** A batch of quick games whose save can be made to fail: `refuse(n)` gives the error for the nth rename, or nothing. */
async function batch(t, count, refuse) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-run-save-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  let game, launches = 0, renames = 0;
  const deck = { id: 'elf', deckId: 'workshop:elf', name: 'Elves', version: 1, draft: { commander: 'Lathril' } };
  const deps = {
    directory: () => root, pause: async () => {}, saveRetryMs: 5,
    rename: (from, to) => { const err = refuse(++renames); if (err) throw err; fs.renameSync(from, to); },
    workshop: { commanderChoices: () => [], resolveCommander: () => deck },
    pinPilot: async provider => ({ provider, model: 'Test', thinking: true, maxTokens: 4096 }),
    snapshotKnowledge: () => [], readDeckMemory: () => ({ revision: 0 }),
    prepare: () => { const file = path.join(root, 'elf.dck'); fs.writeFileSync(file, 'deck'); return file; },
    magic: { current: () => game, async start() {
      game = { id: 'game-' + ++launches, busy: false, status: 'finished', done: Promise.resolve(),
        result: { end_reason: 'player_dead', winner: 'steve', events: 1 }, totals: { decisions: 1 } };
    } },
  };
  const runs = createCommanderRuns(deps);
  const begin = () => runs.start({ steve: 'elf', opponent: 'mirror', count, provider: 'local', temperature: 0.2, run: 'benchmark', memory: 'empty' });
  const settled = async () => { for (let i = 0; i < 200 && runs.busy(); i++) await delay(5); };
  const stored = () => createCommanderRuns(deps).list()[0];
  return { runs, begin, settled, stored, launches: () => launches };
}

test('a blocked save does not stop the batch, and the file catches up', async t => {
  const b = await batch(t, 3, n => (n >= 3 && n <= 5 ? blocked('EPERM') : null));
  await b.begin();
  await b.settled();
  assert.equal(b.launches(), 3);
  await delay(60);
  assert.equal(b.stored().status, 'finished');
  assert.equal(b.stored().games.length, 3);
  assert.equal(b.stored().error ?? null, null);
});

test('a run whose last save is blocked shows its real state, then saves itself', async t => {
  let locked = false;
  const b = await batch(t, 2, () => (locked ? blocked('EBUSY') : null));
  await b.begin();
  locked = true;
  await b.settled();
  assert.equal(b.runs.list()[0].status, 'finished', 'the page reads the state in memory');
  assert.notEqual(b.stored().status, 'finished', 'the disk is still behind');
  locked = false;
  await delay(60);
  assert.equal(b.stored().status, 'finished');
  assert.equal(b.stored().games.length, 2);
});

test('a full disk still stops the batch, and a run that was never saved still refuses to start', async t => {
  const full = await batch(t, 3, n => (n === 3 ? blocked('ENOSPC') : null));
  await full.begin();
  await full.settled();
  assert.equal(full.stored().status, 'interrupted');
  assert.match(full.stored().error, /ENOSPC/);
  const never = await batch(t, 1, () => blocked('EPERM'));
  await assert.rejects(never.begin(), /EPERM/);
  assert.equal(never.launches(), 0);
  assert.equal(never.runs.busy(), false, 'the table is free to try again');
});
