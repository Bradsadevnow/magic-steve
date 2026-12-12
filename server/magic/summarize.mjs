/**
 * Per-condition rates across recorded games, so each rung of the ladder can be
 * compared with the one below it.
 *
 *   node server/magic/summarize.mjs            (all games under data/magic/games)
 *   node server/magic/summarize.mjs --json
 *
 * A condition is environment version + mode + temperature + opponent + model:
 * games are only ever pooled with games run the same way.
 *
 * Accuracy is reported three ways, out of the decisions Steve was asked:
 *   first_try   his first answer was legal and went through
 *   recovered   his first answer failed and his retry worked (the failure still counts against first_try)
 *   failed      both answers failed and the runtime stepped in
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readGames } from './record.mjs';

const RECOVERED = new Set(['chose_after_retry', 'passed_after_retry']);
const FAILED = new Set(['invalid_fallback', 'runtime_forced']);

function rate(n, d) {
  return d ? Math.round((n / d) * 1000) / 10 : null;
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function conditionKey(meta) {
  return [`env ${meta.env_version ?? '?'}`, meta.mode, `t=${meta.temperature}`, `vs ${meta.opponent}`, meta.model].join(' | ');
}

export function summarize(games) {
  const groups = new Map();
  for (const g of games) {
    if (!g.result) continue;                       // unfinished games don't count
    const key = conditionKey(g.meta);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(g);
  }
  const rows = [];
  for (const [condition, gs] of groups) {
    const ds = gs.flatMap((g) => g.decisions);
    const asked = ds.filter((d) => d.decided_by !== 'auto');
    const outcomes = {};
    for (const d of ds) outcomes[d.outcome] = (outcomes[d.outcome] || 0) + 1;
    const calls = ds.flatMap((d) => d.calls || []);
    const tokens = calls.reduce((s, c) => s + (c.prompt_tokens || 0) + (c.completion_tokens || 0), 0);
    const wins = gs.filter((g) => g.result.winner === 'steve').length;
    const losses = gs.filter((g) => g.result.winner === 'opponent').length;
    const repeated = ds.filter((d) => d.attempts?.[1]?.repeated_first).length;
    const retried = ds.filter((d) => (d.attempts || []).length > 1).length;
    rows.push({
      condition,
      games: gs.length,
      wins,
      losses,
      unknown: gs.length - wins - losses,
      win_rate: rate(wins, wins + losses),
      decisions_per_game: Math.round(ds.length / gs.length),
      asked_per_game: Math.round(asked.length / gs.length),
      first_try_pct: rate(asked.filter((d) => d.first_attempt_valid).length, asked.length),
      recovered_pct: rate(asked.filter((d) => RECOVERED.has(d.outcome)).length, asked.length),
      failed_pct: rate(asked.filter((d) => FAILED.has(d.outcome)).length, asked.length),
      retry_repeated_first_pct: rate(repeated, retried),
      deliberate_passes_per_game: Math.round(((outcomes.passed || 0) + (outcomes.passed_after_retry || 0)) / gs.length),
      auto_passes_per_game: Math.round((outcomes.auto_passed || 0) / gs.length),
      runtime_interventions_per_game: Math.round(((outcomes.invalid_fallback || 0) + (outcomes.runtime_forced || 0)) / gs.length * 10) / 10,
      model_calls_per_game: Math.round(calls.length / gs.length),
      tokens_per_game: Math.round(tokens / gs.length),
      tokens_estimated: calls.some((c) => c.estimated),
      think_ms_median: median(asked.map((d) => d.think_ms).filter((x) => x != null)),
      outcomes,
    });
  }
  return rows.sort((a, b) => a.condition.localeCompare(b.condition));
}

function printTable(rows) {
  if (!rows.length) { console.log('No finished games yet.'); return; }
  for (const r of rows) {
    console.log(`\n${r.condition}`);
    console.log(`  games ${r.games}: ${r.wins}W ${r.losses}L ${r.unknown}? (win rate ${r.win_rate ?? '-'}%)`);
    console.log(`  per game: ${r.decisions_per_game} decisions, ${r.asked_per_game} asked, ${r.auto_passes_per_game} auto-passed, ${r.deliberate_passes_per_game} deliberate passes, ${r.runtime_interventions_per_game} runtime interventions`);
    console.log(`  accuracy of asked decisions: first try ${r.first_try_pct ?? '-'}%, recovered ${r.recovered_pct ?? '-'}%, failed ${r.failed_pct ?? '-'}% (retries that repeated the first answer: ${r.retry_repeated_first_pct ?? '-'}%)`);
    console.log(`  cost per game: ${r.model_calls_per_game} model calls, ${r.tokens_per_game} tokens${r.tokens_estimated ? ' (some estimated)' : ''}; median think ${r.think_ms_median ?? '-'} ms per decision`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rows = summarize(readGames());
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else printTable(rows);
}
