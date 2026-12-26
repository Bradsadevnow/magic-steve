/**
 * Per-condition rates across recorded games, so each rung of the ladder can be
 * compared with the one below it.
 *
 *   node server/magic/summarize.mjs            (all games under data/magic/games)
 *   node server/magic/summarize.mjs --json
 *
 * A condition is environment version + mode + run mode (benchmark is left unwritten) + temperature + opponent + model:
 * games are only ever pooled with games run the same way.
 *
 * Accuracy is reported three ways, out of the decisions Steve was asked:
 *   first_try   his first answer was legal and went through
 *   recovered   his first answer failed and his retry worked (the failure still counts against first_try)
 *   failed      both answers failed and the runtime stepped in
 *
 * Planning rungs add a `planning` block (planStats): planning-call accuracy and cost, what
 * happened to his goals and plans, adherence (the runtime's verdicts on his moves, apart from
 * his own "serves" claims), flags answered, drift, and whether the ledger in the prompt grew.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { playedByBrad, readGameStats } from './record.mjs';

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
  // Games before run modes existed were all unassisted batch games: benchmark. Coached and autonomous games pool apart.
  const run = meta.run_mode && meta.run_mode !== 'benchmark' ? [meta.run_mode] : [];
  // The RULES block (D-023) changes what he reads, so those games pool apart.
  const rules = meta.rules?.on ? ['rules'] : [];
  const tactical = meta.tactical_review && meta.tactical_review !== 'off' ? [`tactical ${meta.tactical_review}`] : [];
  const workshop = meta.workshop ? ['Workshop ' + meta.workshop.id + ' v' + meta.workshop.version] : [];
  return [`env ${meta.env_version ?? '?'}`, meta.mode, ...run, ...rules, ...tactical, ...workshop, `t=${meta.temperature}`, `vs ${meta.opponent}`, meta.model].join(' | ');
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
      ...(gs.some((g) => g.result.totals?.planning) ? { planning: planStats(gs) } : {}),
    });
  }
  return rows.sort((a, b) => a.condition.localeCompare(b.condition));
}

const per = (n, games) => Math.round((n / games) * 10) / 10;

/** Plans that lived through two or more of his planning calls and never once showed in his play:
 * no consistent verdict and no "serves" claim. Kept on paper, not at the table. */
function driftPlans(g) {
  const ledger = g.result.ledger;
  if (!ledger) return 0;
  const shown = new Set();
  const tasks = new Map(ledger.entries.filter(entry => entry.type === 'task').map(entry => [entry.id, entry.parent]));
  for (const d of g.decisions) {
    for (const v of d.plan_check || []) if (v.verdict === 'consistent') shown.add(v.plan);
    if (d.serves_valid && d.serves !== 'none') shown.add(tasks.get(d.serves) ?? d.serves);
  }
  const calls = (id) => new Set(g.plans.filter((row) => row.ledger_after?.entries?.some((e) => e.id === id && (e.status === 'active' || e.closed_turn === row.turn))).map((row) => row.n)).size;
  return ledger.entries.filter((e) => e.type === 'plan' && calls(e.id) >= 2 && !shown.has(e.id)).length;
}

export function planStats(gs) {
  const games = gs.length;
  const rows = gs.flatMap((g) => g.plans || []);
  const outcomes = {};
  for (const r of rows) outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1;
  const entries = gs.flatMap((g) => g.result.ledger?.entries || []);
  const goals = entries.filter((e) => e.type === 'goal');
  const plans = entries.filter((e) => e.type === 'plan');
  const commander = gs.some(g => g.result.ledger?.commander);
  const states = commander ? ['active', 'completed', 'failed', 'abandoned', 'invalidated'] : ['active', 'achieved', 'abandoned', 'invalidated'];
  const status = (list) => Object.fromEntries(states.map((st) => [st, list.filter((e) => e.status === st).length]));
  const lastTurn = (g) => g.result.totals?.turns ?? null;
  const lives = gs.flatMap((g) => (g.result.ledger?.entries || []).filter((e) => e.type === 'plan' && e.established_turn != null)
    .map((e) => (e.closed_turn ?? lastTurn(g) ?? e.established_turn) - e.established_turn));
  const ops = entries.flatMap((e) => e.history || []);
  const ds = gs.flatMap((g) => g.decisions.filter((d) => d.decided_by === 'steve'));
  const verdicts = ds.flatMap((d) => d.plan_check || []);
  const count = (v) => verdicts.filter((x) => x.verdict === v).length;
  const consistent = count('consistent');
  const contradicts = count('contradicts');
  const flags = gs.flatMap((g) => g.result.ledger?.flags || []);
  const answeredNext = flags.filter((f) => f.resolved_at != null).length;
  const ledgerTokens = gs.flatMap((g) => {
    const asked = g.decisions.filter((d) => d.ledger_tokens != null);
    const half = Math.floor(asked.length / 2);
    return [{ first: asked.slice(0, half).map((d) => d.ledger_tokens), second: asked.slice(half).map((d) => d.ledger_tokens) }];
  });
  // Who closed a plan: Steve on his own, Steve answering a flag (its card had left play, so the game changed it),
  // or the cascade from its goal. A flag is answered by the planning call that resolved it.
  const closures = { self: {}, after_flag: {}, cascade: 0 };
  for (const g of gs) {
    const gFlags = g.result.ledger?.flags || [];
    for (const e of (g.result.ledger?.entries || []).filter((x) => x.type === 'plan')) {
      for (const o of (e.history || []).filter((h) => ['achieve', 'abandon', 'invalidate', 'completed', 'failed', 'abandoned', 'invalidated'].includes(h.op))) {
        if (o.by === 'cascade') { closures.cascade += 1; continue; }
        const side = gFlags.some((f) => f.plan === e.id && f.resolved_at != null && f.resolved_at === o.planning) ? 'after_flag' : 'self';
        closures[side][o.op] = (closures[side][o.op] || 0) + 1;
      }
    }
  }
  const thinkMs = rows.map((r) => r.think_ms).filter(Number.isFinite).sort((a, b) => a - b);
  const planCalls = gs.reduce((sum, g) => sum + (g.result.totals?.planning?.model_calls || 0), 0);
  const planTokens = gs.reduce((sum, g) => sum + (g.result.totals?.planning?.prompt_tokens || 0) + (g.result.totals?.planning?.completion_tokens || 0), 0);
  return {
    calls_per_game: per(rows.length, games),
    first_try_pct: rate(outcomes.planned || 0, rows.length),
    failed_pct: rate(outcomes.plan_failed || 0, rows.length),
    outcomes,
    model_calls_per_game: per(planCalls, games),
    tokens_per_game: Math.round(planTokens / games),
    goals_per_game: per(goals.length, games),
    plans_per_game: per(plans.length, games),
    goal_status: status(goals),
    plan_status: status(plans),
    plan_life_turns_median: median(lives),
    revisions_per_plan: plans.length ? Math.round((ops.filter((o) => o.op === 'revise' && plans.some((pl) => pl.history.includes(o))).length / plans.length) * 100) / 100 : null,
    keeps_per_game: per(ops.filter((o) => o.op === 'keep').length, games),
    unchanged_revises_per_game: per(ops.filter((o) => o.as === 'unchanged_revise').length, games),
    adherence: {
      consistent, contradicts, unrelated: count('unrelated'),
      adherence_pct: rate(consistent, consistent + contradicts),
      contradictions_per_game: per(contradicts, games),
      // A cast-and-cancel loop can repeat one contradiction dozens of times; this counts each plan once per game turn.
      contradicted_plan_turns_per_game: per(new Set(gs.flatMap((g) => g.decisions.filter((d) => d.decided_by === 'steve')
        .flatMap((d) => (d.plan_check || []).filter((v) => v.verdict === 'contradicts').map((v) => `${g.id}|${d.turn}|${v.plan}`)))).size, games),
    },
    claims: {
      serves_plan_pct: rate(ds.filter((d) => d.serves_valid && d.serves !== 'none').length, ds.length),
      serves_none_pct: rate(ds.filter((d) => d.serves === 'none').length, ds.length),
      serves_invalid_pct: rate(ds.filter((d) => d.serves_valid === false).length, ds.length),
      serves_missing_pct: rate(ds.filter((d) => d.serves == null).length, ds.length),
      claim_mismatches: ds.filter((d) => d.claim_mismatch).length,
    },
    flags: { raised_per_game: per(flags.length, games), answered_pct: rate(answeredNext, flags.length) },
    closures,
    latency_ms: { median: median(thinkMs), p90: thinkMs.length ? thinkMs[Math.min(thinkMs.length - 1, Math.floor(thinkMs.length * 0.9))] : null },
    drift_plans_per_game: per(gs.reduce((sum, g) => sum + driftPlans(g), 0), games),
    ledger_tokens: {
      median: median(ledgerTokens.flatMap((x) => [...x.first, ...x.second])),
      first_half_median: median(ledgerTokens.flatMap((x) => x.first)),
      second_half_median: median(ledgerTokens.flatMap((x) => x.second)),
      max: Math.max(0, ...ledgerTokens.flatMap((x) => [...x.first, ...x.second])),
    },
  };
}

function printPlanning(pl) {
  console.log(`  planning: ${pl.calls_per_game} calls a game, first try ${pl.first_try_pct ?? '-'}%, failed ${pl.failed_pct ?? '-'}%; ${pl.tokens_per_game} extra tokens a game`);
  console.log(`  ledger: ${pl.goals_per_game} goals and ${pl.plans_per_game} plans a game; plans ${JSON.stringify(pl.plan_status)}; median life ${pl.plan_life_turns_median ?? '-'} turns, ${pl.revisions_per_plan ?? '-'} revisions a plan`);
  console.log(`  adherence (runtime): ${pl.adherence.adherence_pct ?? '-'}% consistent of judged moves, ${pl.adherence.contradictions_per_game} contradictions a game (${pl.adherence.contradicted_plan_turns_per_game} plan-turns); drift ${pl.drift_plans_per_game} plans a game`);
  console.log(`  claims (his): serves a plan ${pl.claims.serves_plan_pct ?? '-'}%, none ${pl.claims.serves_none_pct ?? '-'}%, bad id ${pl.claims.serves_invalid_pct ?? '-'}%, missing ${pl.claims.serves_missing_pct ?? '-'}%; ${pl.claims.claim_mismatches} claim mismatches`);
  const sides = (o) => Object.entries(o).map(([k, v]) => `${v} ${k}`).join(', ') || 'none';
  console.log(`  closed plans: on his own ${sides(pl.closures.self)}; after a flag ${sides(pl.closures.after_flag)}; with their goal ${pl.closures.cascade}`);
  console.log(`  planning latency: median ${pl.latency_ms.median ?? '-'} ms, p90 ${pl.latency_ms.p90 ?? '-'} ms a planning call`);
  console.log(`  flags: ${pl.flags.raised_per_game} a game, ${pl.flags.answered_pct ?? '-'}% answered; ledger in prompt: median ${pl.ledger_tokens.median ?? '-'} tokens (first half ${pl.ledger_tokens.first_half_median ?? '-'}, second half ${pl.ledger_tokens.second_half_median ?? '-'}, max ${pl.ledger_tokens.max})`);
}

function printTable(rows) {
  if (!rows.length) { console.log('No finished games yet.'); return; }
  for (const r of rows) {
    console.log(`\n${r.condition}`);
    console.log(`  games ${r.games}: ${r.wins}W ${r.losses}L ${r.unknown}? (win rate ${r.win_rate ?? '-'}%)`);
    console.log(`  per game: ${r.decisions_per_game} decisions, ${r.asked_per_game} asked, ${r.auto_passes_per_game} auto-passed, ${r.deliberate_passes_per_game} deliberate passes, ${r.runtime_interventions_per_game} runtime interventions`);
    console.log(`  accuracy of asked decisions: first try ${r.first_try_pct ?? '-'}%, recovered ${r.recovered_pct ?? '-'}%, failed ${r.failed_pct ?? '-'}% (retries that repeated the first answer: ${r.retry_repeated_first_pct ?? '-'}%)`);
    console.log(`  cost per game: ${r.model_calls_per_game} model calls, ${r.tokens_per_game} tokens${r.tokens_estimated ? ' (some estimated)' : ''}; median think ${r.think_ms_median ?? '-'} ms per decision`);
    if (r.planning) printPlanning(r.planning);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rows = summarize((await readGameStats()).filter(g => !playedByBrad(g.meta)));
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else printTable(rows);
}
