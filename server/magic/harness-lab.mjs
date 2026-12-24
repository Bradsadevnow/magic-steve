// The harness report in the Laboratory (2026-12-23, step C): which games a report covers, Brad's labels, and the
// report trimmed for the page. Labels are the only thing written: data/magic/harness-review.json, one entry per
// reviewed item. Game folders and imports are only read.
import fs from 'node:fs';
import path from 'node:path';
import { gamesDir } from './record.mjs';
import { buildReport, listGames } from './harness-report.mjs';
import { importedGames, importsDir } from './harness-intake.mjs';

export const VERDICTS = ['confirmed', 'strategic', 'not_a_failure'];
export const reviewFile = () => path.join(path.dirname(gamesDir()), 'harness-review.json');

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const metaOf = dir => readJson(path.join(dir, 'meta.json')) ?? {};

export function readReviews(file = reviewFile()) {
  const data = readJson(file);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

/**
 * Brad's label on one item: "<game id>#<n>:cast_main", ":land_drop" or ":incident:<rule>". verdict null clears it.
 * Written whole to a temp file and renamed, so a crash never leaves half a file.
 */
export function saveReview(key, verdict, { note = '', file = reviewFile() } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}_[\w.-]+#\d+:(?:cast_main|land_drop|incident:[\w.-]+)$/u.test(String(key ?? ''))) throw new Error('That is not a report item.');
  if (verdict != null && !VERDICTS.includes(verdict)) throw new Error(`A label is one of ${VERDICTS.join(', ')}.`);
  const reviews = readReviews(file);
  if (verdict == null) delete reviews[key];
  else reviews[key] = { verdict, ...(String(note ?? '').trim() && { note: String(note).trim().slice(0, 500) }), at: new Date().toISOString() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(reviews, null, 1)}\n`);
  fs.renameSync(tmp, file);
  return reviews[key] ?? null;
}

/**
 * Which games a report covers. args: games ("a,b"), since, run, env ("80,81"), local_only, imports_only.
 * Without env, the latest two environments among them.
 */
export function selectGames(args = {}, { local = gamesDir(), imports = importsDir() } = {}) {
  const ids = args.games ? String(args.games).split(',').map(s => s.trim()).filter(Boolean) : null;
  let entries = [
    ...(args.imports_only ? [] : listGames(local, { ids }).map(dir => ({ dir, source: 'local' }))),
    ...(args.local_only ? [] : importedGames({ into: imports, local }).filter(e => !ids || ids.includes(path.basename(e.dir)))),
  ];
  if (args.since) entries = entries.filter(e => path.basename(e.dir) >= args.since);
  if (args.run) entries = entries.filter(e => metaOf(e.dir).batch_id === args.run);
  // A game against Brad is read by name (--games), never pooled with the runs.
  if (!ids) entries = entries.filter(e => metaOf(e.dir).opponent !== 'brad');
  const envOf = e => Number(metaOf(e.dir).env_version ?? NaN);
  const all = [...new Set(entries.map(envOf).filter(Number.isFinite))].sort((a, b) => a - b);
  const envs = args.env ? String(args.env).split(',').map(Number).filter(Number.isFinite) : all.slice(-2);
  return { entries: args.games && !args.env ? entries : entries.filter(e => envs.includes(envOf(e))), envs, available: all };
}

const keyOf = item => (item.kind ? `${item.ref}:incident:${item.rule}` : `${item.ref}:${item.type}`);

/** The report for the page: everything buildReport gives, plus the review queue and the environments to choose from. */
export function labReport({ env = null, source = 'all' } = {}, { local = gamesDir(), imports = importsDir(), reviewsFile = reviewFile(), catalog } = {}) {
  const pick = selectGames({ env, local_only: source === 'local', imports_only: source === 'imports' }, { local, imports });
  const reviews = readReviews(reviewsFile);
  if (!pick.entries.length) return { empty: true, envs: pick.envs, available: pick.available, reviewed: Object.keys(reviews).length };
  const report = buildReport(pick.entries, { reviews, ...(catalog !== undefined && { catalog }) });
  const label = key => reviews[key] ?? null;
  // Everything a person could rule on: every chance not taken (suspected, strategic, unclassifiable), anything already
  // labelled, and every incident.
  const queue = [
    ...report.opportunities
      .map(o => ({ key: keyOf(o), kind: o.type, ref: o.ref, game: o.game, n: o.n, turn: o.turn, status: o.status, bucket: o.bucket ?? null,
        title: o.type === 'cast_main' ? `Didn't cast ${o.cards.slice(0, 3).join(', ')}${o.cards.length > 3 ? '…' : ''}` : `Skipped a land drop (${o.cards.slice(0, 2).join(', ')})`,
        said: o.symptom?.said ?? null, prompt_had_fact: o.prompt_had_fact ?? null, cause: o.causes?.[0]?.cause ?? null, state: o.state ?? null, excerpt: o.excerpt ?? [] })),
    ...report.incidents.filter(i => i.kind !== 'game')
      .map(i => ({ key: keyOf(i), kind: 'incident', ref: i.ref, game: i.game, n: i.n, turn: i.turn, status: i.status, bucket: i.bucket ?? null,
        title: `${i.kind}: ${i.rule}${i.card ? ` · ${i.card}` : ''}${i.occurrences > 1 ? ` ×${i.occurrences}` : ''}`,
        said: i.symptom?.steve || null, harness: i.symptom?.harness || null, cause: i.causes?.[0]?.cause ?? null, state: i.state ?? null, excerpt: i.excerpt ?? [] })),
  ].map(item => ({ ...item, review: label(item.key), source: report.games.find(g => g.id === item.game)?.source ?? 'local' }))
    .sort((a, b) => Number(Boolean(a.review)) - Number(Boolean(b.review)) || (a.status === 'confirmed') - (b.status === 'confirmed') || b.game.localeCompare(a.game) || a.n - b.n);
  const { incidents, opportunities, ...rest } = report;
  return { ...rest, envs: pick.envs, available: pick.available, source, queue: queue.slice(0, 400), queue_total: queue.length,
    reviewed: Object.keys(reviews).length };
}
