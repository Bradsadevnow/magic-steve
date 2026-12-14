import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { appendScore, latestScoresForGame, readScores, summarizeScores } from '../server/magic/scores.mjs';

test('scores are append-only, keep latest per decision, and compute summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-scores-'));
  const file = path.join(dir, 'scores.jsonl');
  try {
    const r1 = appendScore({ game: 'g1', n: 3, score: 1, tags: ['wrong_target', 'wrong_target'], note: 'Aimed face' }, file);
    assert.equal(r1.label, 'Weak');
    assert.deepEqual(r1.tags, ['wrong_target']);

    // Re-scoring decision 3 appends a new row without overwriting the first.
    appendScore({ game: 'g1', n: 3, score: 0, tags: ['wrong_target'], better_play: 'Target flier' }, file);
    appendScore({ game: 'g1', n: 5, score: 4, tags: ['good_restraint'] }, file);
    appendScore({ game: 'g2', n: 1, score: 3 }, file);

    const all = readScores(file);
    assert.equal(all.length, 4);

    const g1 = latestScoresForGame(all, 'g1');
    assert.equal(g1[3].score, 0);
    assert.equal(g1[3].better_play, 'Target flier');
    assert.equal(g1[5].score, 4);

    const summary = summarizeScores(all);
    assert.equal(summary.total, 3);
    assert.equal(summary.average, 2.33);
    assert.deepEqual(summary.distribution, { 0: 1, 1: 0, 2: 0, 3: 1, 4: 1 });
    assert.equal(summary.tags.wrong_target, 1);
    assert.equal(summary.tags.good_restraint, 1);

    assert.throws(() => appendScore({ game: 'g1', n: 1, score: 5 }, file), /0 to 4/);
    assert.throws(() => appendScore({ game: '', n: 1, score: 2 }, file), /game id/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
