/**
 * How a model used the loop, planner and executor kept apart (Brad, 2026-12-26). A thinking budget that helps planning
 * may do nothing for a routine land drop, so there is no combined line anywhere in this report. Thinking is what the
 * calls really spent; the configured limit is printed beside it, never in its place.
 */
import { attributeFailure, observedFailure } from './model-evidence.mjs';

const at = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);
const spread = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { n: sorted.length, median: at(sorted, 0.5), p90: at(sorted, 0.9), max: sorted.at(-1) ?? null, total: sorted.reduce((a, b) => a + b, 0) };
};
const bump = (map, key, n = 1) => { map[key] = (map[key] ?? 0) + n; };

/** What kind of executor decision this was: a land drop and a block aren't the same job. */
export function decisionKind(row) {
  const message = String(row.message ?? '');
  if (/mulligan/iu.test(message)) return 'mulligan';
  if ((row.choices ?? []).some(c => c.choice_type === 'attacker')) return 'attack';
  if ((row.choices ?? []).some(c => c.choice_type === 'blocker')) return 'block';
  if (row.action_type === 'GAME_TARGET') return 'target';
  if (row.action_type === 'GAME_SELECT') {
    const real = (row.choices ?? []).filter(c => c.action);
    return real.length && real.every(c => c.action === 'land') ? 'land only' : 'play or pass';
  }
  return 'answer a question';
}

const GOOD = new Set(['ok', 'reconsider', 'overridden', 'situation_reconsider', 'situation_superseded', 'stale_state']);

function emptyPhase() {
  return { asked: 0, first_try: 0, never: 0, calls: 0, seconds: [], thinking: [], answer: [], sources: {}, limits: {}, observed: {}, attributed: {}, repaired: 0, plans_set_aside: 0, examples: [] };
}

function addRow(phase, row, game, settled) {
  const attempts = (row.attempts ?? []).filter(a => a.result);
  if (!attempts.length && !(row.calls ?? []).length) return;
  phase.asked += 1;
  if (attempts[0] && GOOD.has(attempts[0].result) && !attempts[0].repaired) phase.first_try += 1;
  if (!settled) phase.never += 1;
  for (const call of row.calls ?? []) {
    phase.calls += 1;
    phase.seconds.push(call.latency_ms / 1000);
    const o = call.observed;
    if (!o) { bump(phase.sources, 'not recorded'); continue; }
    phase.thinking.push(o.thinking_tokens);
    phase.answer.push(o.answer_tokens);
    bump(phase.sources, o.thinking_source);
    if (o.limits) bump(phase.limits, `${o.limits.level}, ${o.limits.max_tokens} tokens in all`);
  }
  for (const attempt of attempts) {
    // Readable only after our repair: a format slip by the model, counted apart from a clean answer.
    if (attempt.repaired) phase.repaired += 1;
    // Environment 104: a legal cast whose mana plan our strict payment couldn't carry. The harness's limit, not a slip.
    if (attempt.plan_set_aside) phase.plans_set_aside += 1;
    const call = attempt.call != null ? row.calls?.[attempt.call] : null;
    const failure = observedFailure(attempt, call);
    if (!failure) continue;
    const cause = attributeFailure(failure, attempt, call);
    bump(phase.observed, failure);
    bump(phase.attributed, `${cause.owner}: ${cause.cause}`);
    phase.examples.push({ game, n: row.n, attempt: attempt.n, failure, ...cause });
  }
}

/** games: [{ id, meta, result, plans, decisions }] of one arm. */
export function benchArm(games) {
  const planner = emptyPhase();
  const executor = emptyPhase();
  const kinds = {};
  for (const game of games) {
    for (const row of game.plans ?? []) addRow(planner, row, game.id, row.outcome !== 'plan_failed');
    for (const row of game.decisions ?? []) {
      const settled = !['invalid_fallback', 'runtime_forced'].includes(row.outcome);
      addRow(executor, row, game.id, settled);
      if ((row.calls ?? []).length) addRow(kinds[decisionKind(row)] ??= emptyPhase(), row, game.id, settled);
    }
  }
  const finish = p => ({ ...p, seconds: spread(p.seconds), thinking: spread(p.thinking), answer: spread(p.answer) });
  return { games: games.length, wins: games.filter(g => g.result?.winner === 'steve').length,
    planner: finish(planner), executor: finish(executor), kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, finish(v)])) };
}

const pct = (n, of) => (of ? `${Math.round(100 * n / of)}%` : '-');
const num = n => (n == null ? '-' : n >= 100 ? Math.round(n).toLocaleString('en-US') : String(Math.round(n * 10) / 10));
const counts = map => Object.entries(map).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';

/** arms: [{ name, bench }] as Markdown: one table for the planner, one for the executor, one for executor kinds. */
export function benchMarkdown(arms) {
  const out = ['# Model bench', '', ...arms.map(a => `- **${a.name}**: ${a.bench.wins} of ${a.bench.games} games won`)];
  for (const phase of ['planner', 'executor']) {
    out.push('', `## ${phase === 'planner' ? 'Planner' : 'Executor'}`, '',
      '| Arm | Asked | Clean first try | Never usable | Repaired by us | Seconds a call (median / p90) | Thinking tokens spent (median / p90 / max) | Answer tokens (median) |', '|---|---:|---:|---:|---:|---:|---:|---:|');
    for (const { name, bench } of arms) {
      const p = bench[phase];
      out.push(`| ${name} | ${p.asked} | ${pct(p.first_try, p.asked)} | ${p.never} | ${p.repaired} | ${num(p.seconds.median)} / ${num(p.seconds.p90)} | ${num(p.thinking.median)} / ${num(p.thinking.p90)} / ${num(p.thinking.max)} | ${num(p.answer.median)} |`);
    }
    for (const { name, bench } of arms) {
      const p = bench[phase];
      out.push('', `**${name}**`, `- Configured: ${counts(p.limits)}`, `- Thinking counted by: ${counts(p.sources)}`, `- Observed failures: ${counts(p.observed)}`, `- Probable causes: ${counts(p.attributed)}`);
      if (p.plans_set_aside) out.push(`- Mana plans we couldn't use, so the game picked the lands: ${p.plans_set_aside}`);
    }
  }
  out.push('', '## Executor by kind of decision', '', '| Arm | Kind | Asked | Clean first try | Never usable | Median seconds | Median thinking tokens |', '|---|---|---:|---:|---:|---:|---:|');
  for (const { name, bench } of arms) {
    for (const [kind, p] of Object.entries(bench.kinds).sort((a, b) => b[1].asked - a[1].asked)) {
      out.push(`| ${name} | ${kind} | ${p.asked} | ${pct(p.first_try, p.asked)} | ${p.never} | ${num(p.seconds.median)} | ${num(p.thinking.median)} |`);
    }
  }
  out.push('', 'A first try is clean when the reply read without repair and was accepted. Probable causes are worked out from what was observed and can be wrong; each one\'s basis is in the JSON.');
  return out.join('\n') + '\n';
}
