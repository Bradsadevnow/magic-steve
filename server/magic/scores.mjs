/**
 * Human decision scoring for Magic Steve (append-only, modeled on shitpost-malone's Judgment Ledger).
 * Canonical game decisions in decisions.jsonl are never edited; owner scores are appended to
 * data/magic/scores.jsonl and linked by (game, n).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gamesDir } from './record.mjs';

export const scoresFile = (games = gamesDir()) => path.join(path.dirname(games), 'scores.jsonl');

export const SCORE_LABELS = {
  0: 'Blunder',
  1: 'Weak',
  2: 'Fine',
  3: 'Good',
  4: 'Sharp',
};

export const SCORE_TAGS = [
  'wrong_target',
  'missed_line',
  'bad_block',
  'bad_attack',
  'good_restraint',
  'good_read',
  'plan_mismatch',
];

export function readScores(file = scoresFile()) {
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

export function appendScore(input, file = scoresFile()) {
  const game = String(input?.game || '').trim();
  const n = Number(input?.n);
  const score = Number(input?.score);
  if (!game) throw new Error('Score needs a game id.');
  if (!Number.isInteger(n) || n < 1) throw new Error('Score needs a valid decision number.');
  if (!Number.isInteger(score) || score < 0 || score > 4) throw new Error('Score must be 0 to 4.');

  const tags = Array.isArray(input?.tags)
    ? [...new Set(input.tags.map((t) => String(t || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 6)
    : [];
  const note = String(input?.note || '').trim().slice(0, 500);
  const better_play = String(input?.better_play || '').trim().slice(0, 200);

  const row = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    game,
    n,
    score,
    label: SCORE_LABELS[score],
    tags,
    ...(note ? { note } : {}),
    ...(better_play ? { better_play } : {}),
    ...(input?.decided_by ? { decided_by: String(input.decided_by).slice(0, 32) } : {}),
    ...(input?.move ? { move: String(input.move).slice(0, 160) } : {}),
  };

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  return row;
}

/** Latest human score per decision n in a given game (derived view; scores.jsonl stays append-only). */
export function latestScoresForGame(rows, gameId) {
  const byN = {};
  for (const r of rows) {
    if (r.game !== gameId) continue;
    byN[r.n] = r;
  }
  return byN;
}

/** Recomputable summary across scored decisions (latest score per (game, n)). */
export function summarizeScores(rows) {
  const latest = new Map();
  for (const r of rows) {
    latest.set(`${r.game}:${r.n}`, r);
  }
  const entries = [...latest.values()];
  const dist = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
  const tagCounts = {};
  let sum = 0;
  for (const r of entries) {
    if (dist[r.score] !== undefined) dist[r.score] += 1;
    sum += r.score;
    for (const t of r.tags || []) tagCounts[t] = (tagCounts[t] || 0) + 1;
  }
  return {
    total: entries.length,
    average: entries.length ? Number((sum / entries.length).toFixed(2)) : null,
    distribution: dist,
    tags: tagCounts,
  };
}
