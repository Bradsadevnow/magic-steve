// Harness feasibility scorecard, read-only over the game records. Usage (from the repo root):
//   node tools/scorecard.mjs data/magic/games [date-or-game-prefix ...] [--match]
// --match (Steve vs. Steven): also takes the other seat of each matched game, and reports the seats side by side.
// Groups games by model and environment. Layers (Brad, 2026-12-18): interface, executive, operational, domain; plus
// recovery, continuity, grounding (a proxy: cited ids that were not visible) and performance.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const byMatch = process.argv.includes('--match');
const prefixes = process.argv.slice(3).filter((a) => a !== '--match');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');

const groups = new Map();
for (const g of fs.readdirSync(dir)) {
  const meta = json(path.join(dir, g, 'meta.json'));
  if (!meta) continue;
  const picked = !prefixes.length || prefixes.some((p) => g.startsWith(p) || (byMatch && String(meta.match?.id ?? '').startsWith(p)));
  if (!picked) continue;
  const R = read(path.join(dir, g, 'decisions.jsonl'));
  if (!R.length) continue;
  const P = read(path.join(dir, g, 'plans.jsonl'));
  const result = json(path.join(dir, g, 'result.json'));
  const failed = json(path.join(dir, g, 'failed.json'));
  // Steve vs. Steven: each seat is its own group, so the two never pool.
  const seat = meta.match ? (meta.match.seat === 'steven' ? ' · Steven seat (vs Steve)' : ' · Steve seat (vs Steven)') : '';
  const floor = meta.max_tokens && meta.max_tokens !== 4096 && meta.workshop ? ` · token floor ${meta.max_tokens}` : '';
  const key = `${meta.model} (env ${meta.env_version}${floor})${seat}`;
  const a = groups.get(key) ?? groups.set(key, { games: 0, finished: 0, wins: 0, s: {} }).get(key);
  const s = a.s;
  const add = (k, n = 1) => { s[k] = (s[k] ?? 0) + n; };
  const push = (k, v) => { (s[k] ??= []).push(v); };
  a.games += 1;
  if (result?.winner) { a.finished += 1; if (/steve/iu.test(result.winner)) a.wins += 1; }
  // Failure attribution (Steve vs. Steven): whose failure ended an incomplete match, from this seat's side.
  const match = result?.match ?? failed?.match ?? null;
  if (match) { s.matches = (s.matches ?? 0) + 1; if (match.status === 'incomplete') { s.matches_incomplete = (s.matches_incomplete ?? 0) + 1; s[`fail_${match.attribution ?? 'unknown'}`] = (s[`fail_${match.attribution ?? 'unknown'}`] ?? 0) + 1; } }
  else if (result?.end_reason === 'bridge_errors') s.fail_bridge = (s.fail_bridge ?? 0) + 1;

  // Land drops (env 47 evidence; older games are read from their choices and moves, without the covering holds).
  const landTurns = new Map();
  for (const r of R) {
    const offered = r.land_drop?.offered ?? (r.choices ?? []).filter((c) => c.action === 'land').map((c) => String(c.id));
    if (!offered.length) continue;
    const t = landTurns.get(r.turn) ?? { played: false, held: false };
    const args = [...(r.attempts ?? [])].reverse().find((x) => x.move)?.move?.args;
    if (r.land_drop ? r.land_drop.played : offered.includes(String(args?.choice ?? ''))) t.played = true;
    if (r.land_drop?.held_by?.length) t.held = true;
    landTurns.set(r.turn, t);
  }
  for (const t of landTurns.values()) { add('land_turns'); if (!t.played) { add('land_unused'); if (t.held) add('land_unused_held'); } }

  // Started a spell, then passed a choice inside it so it was cancelled (env 48 records cancelled_cast on the next
  // priority row; older games are read from mid-cast rows he passed). A loop is the same card cancelled 3+ times a turn.
  const cancels = new Map();
  for (const r of R) {
    const c = r.casting && /passed/u.test(String(r.outcome ?? '')) && r.decided_by !== 'auto' ? r.casting : null;
    if (!c) continue;
    add('cast_cancelled');
    const k = `${r.turn}|${c.id ?? c.name}`;
    cancels.set(k, (cancels.get(k) ?? 0) + 1);
  }
  for (const n of cancels.values()) if (n >= 3) { add('cancel_loops'); s.cancel_loop_max = Math.max(s.cancel_loop_max ?? 0, n); }

  // Interface + recovery (decisions)
  for (const r of R) {
    if (r.decided_by !== 'steve' && r.decided_by !== 'brad' && !r.attempts?.length) continue;
    add('asked');
    if (r.decided_by === 'brad') add('brad_decided');
    if (r.first_attempt_valid) add('first_valid');
    const atts = r.attempts ?? [];
    if (atts.length > 1) add('retried');
    if (!atts.some((x) => x.result === 'ok')) add('no_valid');
    const errs = atts.filter((x) => x.result !== 'ok').map((x) => String(x.error ?? x.result).slice(0, 60));
    for (let i = 1; i < errs.length; i++) if (errs[i] === errs[i - 1]) add('repeat_invalid');
    if (errs.length) add('had_invalid');
    add('model_errors', atts.filter((x) => x.result === 'model_error').length);
    // Operational
    if (r.serves != null && String(r.serves) !== 'none') {
      add('serves_named'); if (r.serves_valid) add('serves_valid');
      else if (/^(goal|strategy|objective)\d+$/u.test(String(r.serves))) add('serves_wrong_level');
      else add('serves_unknown');
    } else if (r.decided_by === 'steve') add('serves_none');
    // Environment 46: alternative costs picked on XMage's question, their label and what XMage did.
    if (r.alt_cost) { add('alt_picked'); if (r.alt_cost.label === 'not_payable') add('alt_not_payable'); }
    if (r.alt_cost_result) { add(`alt_${r.alt_cost_result.outcome}`); if (r.alt_cost_result.discrepancy) add('alt_discrepancy'); }
    if (r.claim_mismatch) add('claim_mismatch');
    for (const e of r.policy_compliance?.entries ?? []) { add('policy_checks'); if (e.status && e.status !== 'compliant' && e.applicability === 'MATCH') add('policy_contradicted'); }
    if (r.execution?.diverged || r.execution?.credited === false) add('divergence');
    // Grounding (proxy): ids he cites in why / depends_on that are nowhere visible.
    const ok = atts.find((x) => x.result === 'ok')?.parsed;
    if (ok) {
      const vis = new Set();
      for (const pl of r.visible_state?.board ?? []) for (const z of ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone']) for (const c of pl[z] ?? []) vis.add(String(c.id));
      for (const c of r.choices ?? []) vis.add(String(c.id));
      for (const c of r.visible_state?.stack ?? []) if (c.id) vis.add(String(c.id));
      const cited = [...new Set([...(String(ok.why ?? '').match(/\bp\d+\b/gu) ?? []), ...(ok.depends_on ?? []).filter((x) => /^p\d+$/u.test(x))])];
      add('ids_cited', cited.length);
      add('ids_unseen', cited.filter((id) => !vis.has(id)).length);
    }
    // Performance
    for (const c of r.calls ?? []) { push('dec_ms', c.latency_ms); push('dec_prompt', c.prompt_tokens); add('dec_completion', c.completion_tokens ?? 0); }
  }

  // Interface + recovery + executive + continuity (planning)
  const establishedAt = new Map();
  let activeBefore = null;
  for (const p of P) {
    if (!p.attempts?.length && !p.calls?.length) continue;
    add('plan_calls');
    if (/^planned/u.test(p.outcome ?? '')) add('plan_ok'); else add('plan_failed');
    if (p.outcome === 'planned_after_retry') add('plan_retry');
    const rejByAttempt = (p.attempts ?? []).map((x) => (x.rejected ?? []).map((r) => String(r.error).slice(0, 70)));
    for (const list of rejByAttempt) add('ops_rejected', list.length);
    for (const x of p.attempts ?? []) if (x.result === 'model_error' || x.error?.startsWith?.('the model call failed')) add('model_errors');
    for (const x of p.attempts ?? []) { if (x.salvaged) add('replies_salvaged'); if (x.repeat) add('identical_resubmissions'); }
    for (const item of [...(p.applied ?? []), ...(p.rejected ?? [])]) if (item.normalization) add(`normalized_${item.normalization.outcome}`);
    if (p.duplicate_tasks?.length) add('calls_with_duplicate_tasks');
    for (let i = 1; i < rejByAttempt.length; i++) add('ops_rejected_again', rejByAttempt[i].filter((e) => rejByAttempt[i - 1].includes(e)).length);
    for (const list of rejByAttempt) for (const e of list) (s.reject_reasons ??= {})[e] = (s.reject_reasons[e] ?? 0) + 1;
    const applied = p.applied ?? [];
    add('ops_applied', applied.length);
    const kept = applied.filter((o) => o.op === 'keep').length;
    if (kept) add('calls_keeping');
    for (const o of applied) {
      if (o.op === 'establish') { add(`est_${o.type}`); establishedAt.set(o.id, p.turn); if (o.type === 'strategy' && !String(o.why ?? '').trim()) add('strategy_no_why'); }
      if ((o.op === 'abandon' || o.op === 'invalidate') && establishedAt.has(o.id)) { add(`closed_${o.op}`); if (p.turn - establishedAt.get(o.id) <= 1) add('closed_within_a_turn'); }
    }
    const strategies = applied.filter((o) => o.op === 'establish' && o.type === 'strategy').length;
    if (strategies) (s.strat_turns ??= {})[`${g}:${p.turn}`] = (s.strat_turns?.[`${g}:${p.turn}`] ?? 0) + strategies;
    const activeAfter = new Set((p.ledger_after?.entries ?? []).filter((e) => e.status === 'active' && (e.type === 'plan' || e.type === 'strategy')).map((e) => e.id));
    if (activeBefore) for (const id of activeBefore) { add('carried_in'); if (activeAfter.has(id)) add('carried_through'); }
    if (p.ledger_after) activeBefore = activeAfter;
    for (const c of p.calls ?? []) { push('plan_ms', c.latency_ms); push('plan_prompt', c.prompt_tokens); add('plan_completion', c.completion_tokens ?? 0); }
  }
  const t = result?.totals ?? {};
  add('ready_decisions', t.tasks?.ready_decisions ?? 0); add('took_ready', t.tasks?.took_ready ?? 0);
  add('deferred', t.tasks?.deferred ?? 0); add('deferred_with_reason', t.tasks?.deferred_with_reason ?? 0);
  add('tasks_created', t.tasks?.created ?? 0); add('tasks_verified', t.tasks?.completed_verified ?? 0);
  add('interventions', t.runtime_interventions?.length ?? t.runtime_interventions ?? 0);
  add('shock_unused_life', t.land_entries?.unused_life ?? 0);
  // Environment 46: zone_count criteria, from the final ledger. Verified means the engine closed the entry on evidence,
  // not a cascade from its parent.
  for (const e of result?.ledger?.entries ?? []) {
    const zone = (e.versions ?? []).some((v) => (v.criteria ?? []).some((c) => c.kind === 'zone_count'));
    if (zone) { add('zone_established'); if (e.status === 'completed' && e.ending?.by === 'engine' && e.ending?.evidence) add('zone_verified'); else add('zone_unverified'); }
    if ((e.versions ?? []).some((v) => v.advisories?.length)) add('criteria_advisories');
  }
}

for (const [key, a] of groups) {
  const s = a.s;
  const churnTurns = Object.values(s.strat_turns ?? {}).filter((n) => n > 1).length;
  const lines = [
    `### ${key}: ${a.games} games, ${a.finished} finished, ${a.wins} won`,
    `INTERFACE    first-try valid ${pct(s.first_valid ?? 0, s.asked)} of ${s.asked ?? 0} | retried ${s.retried ?? 0} | never valid ${s.no_valid ?? 0} | Brad decided ${s.brad_decided ?? 0} | interventions ${s.interventions ?? 0}`,
    `             planning ok ${pct(s.plan_ok ?? 0, s.plan_calls)} of ${s.plan_calls ?? 0} (after retry ${s.plan_retry ?? 0}, failed ${s.plan_failed ?? 0}) | ops applied ${s.ops_applied ?? 0}, rejected ${s.ops_rejected ?? 0}`,
    `RECOVERY     same decision error repeated ${s.repeat_invalid ?? 0} (of ${s.had_invalid ?? 0} decisions with an error) | same planner rejection resubmitted ${s.ops_rejected_again ?? 0} | broken replies salvaged ${s.replies_salvaged ?? 0} | identical resubmissions ${s.identical_resubmissions ?? 0} (env 38+) | aliases normalized: applied ${s.normalized_applied ?? 0}, still rejected ${s.normalized_rejected ?? 0} (env 39+)`,
    `EXECUTIVE    established: strategy ${s.est_strategy ?? 0}, objective ${s.est_objective ?? 0}, plan ${s.est_plan ?? 0}, task ${s.est_task ?? 0}, policy ${s.est_policy ?? 0} | strategies without why ${s.strategy_no_why ?? 0} | turns with >1 strategy ${churnTurns} | planning calls leaving duplicate tasks ${s.calls_with_duplicate_tasks ?? 0} (env 39+)`,
    `CONTINUITY   active plans/strategies surviving a planning call ${pct(s.carried_through ?? 0, s.carried_in)} of ${s.carried_in ?? 0} | closed: abandon ${s.closed_abandon ?? 0}, invalidate ${s.closed_invalidate ?? 0}; within a turn of creation ${s.closed_within_a_turn ?? 0}`,
    // Environment 46: serves says which kind of entry he named; it is a reference check, not a judgement of the move.
    `OPERATIONAL  serves named: plan/task ${s.serves_valid ?? 0}, goal/strategy/objective ${s.serves_wrong_level ?? 0}, unknown id ${s.serves_unknown ?? 0}, none ${s.serves_none ?? 0} | claim mismatch ${s.claim_mismatch ?? 0} | ready uptake ${pct(s.took_ready ?? 0, s.ready_decisions)} of ${s.ready_decisions ?? 0} | deferrals with reason ${s.deferred_with_reason ?? 0}/${s.deferred ?? 0} | policy contradicted ${s.policy_contradicted ?? 0}/${s.policy_checks ?? 0} | divergences ${s.divergence ?? 0} | tasks verified ${s.tasks_verified ?? 0}/${s.tasks_created ?? 0}`,
    `FAILURES     model call errors ${s.model_errors ?? 0} | matches ${s.matches ?? 0}, incomplete ${s.matches_incomplete ?? 0}: own bridge ${s.fail_bridge ?? 0}, own model ${s.fail_model ?? 0}, own harness ${s.fail_harness ?? 0}, stall ${s.fail_stall ?? 0}, from the opposing seat ${s.fail_opposing_seat ?? 0}, stopped ${s.fail_stopped ?? 0}`,
    `GROUNDING    (proxy) cited ids not visible ${s.ids_unseen ?? 0} of ${s.ids_cited ?? 0}`,
    `DOMAIN       won ${a.wins}/${a.finished} | shockland life unused ${s.shock_unused_life ?? 0} (env 36+ only) | alternative costs picked ${s.alt_picked ?? 0}, labelled not payable ${s.alt_not_payable ?? 0}, cancelled ${s.alt_cancelled ?? 0}, label vs outcome mismatches ${s.alt_discrepancy ?? 0} (env 46+) | land drop unused on ${s.land_unused ?? 0}/${s.land_turns ?? 0} turns it was offered, ${s.land_unused_held ?? 0} under his own hold (env 47+ knows the holds) | casts cancelled by passing inside them ${s.cast_cancelled ?? 0}, loops (same card 3+ times a turn) ${s.cancel_loops ?? 0}${s.cancel_loop_max ? `, longest ${s.cancel_loop_max}` : ''}`,
    `CRITERIA     zone_count established ${s.zone_established ?? 0}, verified ${s.zone_verified ?? 0}, unverified ${s.zone_unverified ?? 0} | criteria advisories ${s.criteria_advisories ?? 0} (env 46+)`,
    `PERFORMANCE  decision ms median ${median(s.dec_ms ?? [])}, prompt tokens median ${median(s.dec_prompt ?? [])} max ${Math.max(0, ...(s.dec_prompt ?? []).filter(Number.isFinite))} | planning ms median ${median(s.plan_ms ?? [])}, prompt median ${median(s.plan_prompt ?? [])} max ${Math.max(0, ...(s.plan_prompt ?? []).filter(Number.isFinite))} | completion tokens ${(s.dec_completion ?? 0) + (s.plan_completion ?? 0)}`,
  ];
  const top = Object.entries(s.reject_reasons ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 4);
  if (top.length) lines.push(`             top planner rejections: ${top.map(([e, n]) => `${n}× ${e}`).join(' | ')}`);
  console.log(lines.join('\n') + '\n');
}
