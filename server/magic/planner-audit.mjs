import { taskMetrics } from './scheduler.mjs';
import { tableReadModel } from './table-read.mjs';

/** One decision as the Table read's checks see it: its own options, what he chose, and any defer. */
function tableDecision(row) {
  const ok = [...(row.attempts ?? [])].reverse().find(a => ['ok', 'reconsider', 'overridden'].includes(a.result));
  return { message: row.message, choices: row.choices ?? [], defer: ok?.parsed?.defer ?? row.defer ?? null,
    chosen: ok?.move?.args?.choice ?? ok?.parsed?.choice ?? null };
}
export function tableReadAt(row) {
  return row?.table_read ? tableReadModel(row.table_read, tableDecision(row)) : null;
}
import { describeMove } from './file-game.mjs';
import { reviewTactics } from './tactical-review.mjs';

const ATTENTION = /reject|failed|fallback|forced|held|stopped|superseded|retry|override/iu;
const conflict = row => row.policy_trace?.compliance?.overall_disposition === 'HOLD' ||
  row.policy_compliance?.overall_disposition === 'HOLD' ||
  row.plan_check?.some(check => check.verdict === 'contradicts');

function promptLedger(prompt) {
  return typeof prompt === 'string' ? /^=== GOALS & PLANS ===\r?\n([\s\S]*?)(?=^=== |$(?![\s\S]))/mu.exec(prompt)?.[1]?.trim() ?? null : null;
}

function execution(row) {
  const recorded = row.audit?.execution;
  if (Array.isArray(recorded)) return recorded;
  // Older records kept Warden's decision beside the validated move, but no receipt link or bridge reply.
  return [...(row.attempts ?? []).map(attempt => ({ ...attempt, actor: 'steve', attempt: attempt.n })),
    ...(row.brad_move ? [{ ...row.brad_move, actor: 'brad', move: row.brad_move }] : []),
    ...(row.runtime_move ? [{ ...row.runtime_move, actor: 'runtime', move: row.runtime_move }] : [])]
    .filter(attempt => attempt.warden)
    .map(attempt => ({
      actor: attempt.actor, attempt: attempt.attempt ?? null, warden: attempt.warden, receipt: null,
      authorized: attempt.warden === 'ACCEPT' ? attempt.move ?? null : null,
      bridge: attempt.result === 'ok' ? { status: 'accepted' }
        : attempt.result === 'bridge_rejected' || attempt.bridge_error || (attempt.warden === 'ACCEPT' && attempt.error)
          ? { status: 'rejected', error: attempt.error || attempt.bridge_error } : null,
    }));
}

export function plannerAudit(history, selectedN = null, { tactical = null } = {}) {
  const decisions = history.decisions ?? [];
  const plans = history.plans ?? [];
  const lastPlan = plans.findLast(plan => Array.isArray(plan.ledger_after?.entries));
  const lastDecision = decisions.findLast(row => Array.isArray(row.audit?.before?.ledger?.entries));
  const overview = Array.isArray(history.finalLedger?.entries) ? { source: 'final', ledger: history.finalLedger }
    : lastDecision && lastDecision.n >= (lastPlan?.at_decision ?? 0)
      ? { source: 'decision', at: lastDecision.n, ledger: lastDecision.audit.before.ledger }
      : lastPlan ? { source: 'planning', at: lastPlan.n, ledger: lastPlan.ledger_after } : null;
  // The Table read (Brad, 2026-12-21): the latest frozen snapshot, and every read he wrote, from the newest ledger.
  if (overview) {
    const latest = decisions.findLast(row => row.table_read);
    if (latest) overview.table_read = { at: latest.n, ...tableReadModel(latest.table_read) };
    const table = overview.ledger?.table ?? plans.findLast(plan => plan.ledger_after?.table)?.ledger_after?.table ?? null;
    if (table) overview.table_history = Object.entries(table).flatMap(([player, r]) => (r.history ?? []).map(h => ({ player, ...h })));
  }
  const plansAt = new Map();
  for (const plan of plans) {
    if (!Number.isSafeInteger(plan.at_decision)) continue;
    if (!plansAt.has(plan.at_decision)) plansAt.set(plan.at_decision, []);
    plansAt.get(plan.at_decision).push(plan);
  }
  // Environment 35: strategy changes per turn, an observation only (Brad: two changes in a turn can be right).
  const strategyByTurn = new Map();
  for (const plan of plans) {
    const n = (plan.applied ?? []).filter(c => c.type === 'strategy' && c.op === 'establish').length;
    if (n) strategyByTurn.set(plan.turn, (strategyByTurn.get(plan.turn) ?? 0) + n);
  }
  const timeline = decisions.map(row => {
    const planning = plansAt.get(row.n) ?? [];
    const flags = [];
    // Environment 68: a targeted repair is named as one, with how much of the first reply it kept.
    const repaired = planning.find(plan => plan.repair && !plan.repair.escalated)?.repair;
    if (repaired) flags.push(`Repaired: kept ${repaired.first_pass.valid} of ${repaired.first_pass.ops}, replaced ${repaired.replaced}`);
    if ((row.attempts?.length ?? 0) > 1 || planning.some(plan => (plan.attempts?.length ?? 0) > 1 && !(plan.repair && !plan.repair.escalated))) flags.push(planning.some(plan => plan.repair?.escalated) ? 'Repair escalated to retry' : 'Retry');
    if (ATTENTION.test(row.outcome ?? '') || row.attempts?.some(attempt => attempt.error) || row.brad_move?.error) flags.push('Execution issue');
    if (conflict(row) || row.claim_mismatch) flags.push('Plan or policy conflict');
    if (row.premise_contradictions?.length || planning.some(plan =>
      plan.rejected?.some(r => r.admission === 'contradicted') ||
      plan.attempts?.some(attempt => attempt.rejected?.some(r => r.admission === 'contradicted')))) {
      flags.push('Premise contradiction');
    }
    if (row.outcome_assessments?.length) flags.push('Outcome mismatch');
    if (row.schedule?.tasks?.some(t => t.status === 'missed_window') ||
      row.audit?.before?.ledger?.flags?.some(f => !f.resolved_at && f.kind === 'missed_window')) {
      flags.push('Missed window');
    }
    if (row.schedule?.outcome?.dependency_violation) flags.push('Ahead of plan');
    if (row.execution?.divergence && row.execution.divergence.at === row.n) flags.push('Task divergence');
    if (planning.some(plan => plan.rejected?.length || plan.outcome === 'plan_failed' ||
      plan.attempts?.some(attempt => attempt.error || attempt.rejected?.length))) flags.push('Planner rejection');
    if (planning.some(plan => plan.applied?.some(change => change.type === 'strategy' && ['establish', 'revise', 'abandon'].includes(change.op))) ||
      row.planning_evidence?.some(change => change.type === 'strategy')) flags.push('Strategy change');
    const turnChanges = planning.some(plan => plan.applied?.some(c => c.type === 'strategy' && c.op === 'establish')) ? strategyByTurn.get(planning[0].turn) ?? 0 : 0;
    if (turnChanges > 1) flags.push(`Strategy churn (${turnChanges} this turn)`);
    return {
      n: row.n, turn: row.turn, message: row.message, move: describeMove(row), flags,
      table_checks: (tableReadAt(row)?.checks ?? []).map(({ kind, label, tone }) => ({ kind, label, tone })),
      task: row.schedule?.outcome && row.schedule.outcome.kind !== 'none_ready'
        ? { kind: row.schedule.outcome.kind, task: row.schedule.outcome.task ?? null, defer: row.schedule.outcome.defer ?? null } : null,
      // Environment 34: which execution attempt this decision belongs to, and attempts that closed here.
      execution: row.execution ? { id: row.execution.id, task: row.execution.task, step: row.execution.step, credited: row.execution.credited } : null,
      closed: (row.execution_closed ?? []).map(a => ({ id: a.id, task: a.task, result: a.result })),
      routine: !flags.length && ['auto_passed', 'passed'].includes(row.outcome),
    };
  });
  const row = selectedN == null ? decisions.at(-1) : decisions.find(item => item.n === selectedN);
  // Environment 33: the game's task numbers, from the same function that files totals.tasks.
  const tasks = decisions.some(r => r.schedule?.outcome) ? taskMetrics(decisions, overview?.ledger ?? null) : null;
  if (!row) return { overview, timeline, frame: null, tasks };
  const auditBefore = row.audit?.before;
  const revision = auditBefore?.revision ?? row.prompt_revision ?? row.state_revision ?? null;
  const observationId = auditBefore?.observation ?? (revision === row.state_revision ? row.observation : null);
  const observation = revision != null ? (history.observations ?? []).find(item =>
    item.revision === revision && (!observationId || item.observation === observationId)) : null;
  const visible = revision === (row.state_revision ?? null) ? row.visible_state : null;
  const version = row.policy_trace?.versions?.ledger_revision;
  // Never carry a plan forward on proximity alone. Engine closures can occur between planning calls.
  const matchedLedger = version == null ? null : plans.findLast(plan =>
    Number.isSafeInteger(plan.at_decision) && plan.at_decision <= row.n && plan.ledger_after?.revision === version)?.ledger_after;
  const lastPrompt = row.attempts?.findLast(attempt => attempt.reconsider_prompt)?.reconsider_prompt ?? row.prompt;
  const matchingRecall = (history.recalls ?? []).findLast(item => item.kind === 'decision' && item.n === row.n &&
    (item.state_revision ?? null) === revision);
  const following = decisions[decisions.indexOf(row) + 1];
  const eventsAt = n => (history.events ?? []).filter(event => event.at_decision === n && (event.event_count > 0 ||
    (event.event_count == null && event.history && !/^No game events recorded yet\.?$/iu.test(event.history.trim()))));
  const okAttempt = [...(row.attempts ?? [])].reverse().find(a => ['ok', 'reconsider', 'overridden'].includes(a.result));
  const lastAttempt = row.attempts?.at(-1) ?? null;
  const originPlan = plans.findLast(plan => Number.isSafeInteger(plan.at_decision) && plan.at_decision <= row.n) ?? null;
  const plannerOps = (originPlan?.applied ?? originPlan?.attempts?.at(-1)?.applied ?? [])
    .filter(a => a && (a.why || a.text || a.premise_assessment))
    .map(({ op, id, type, text, why, premise_assessment }) => ({ op, id, type, text: text ?? null, why: why ?? null, premise_assessment: premise_assessment ?? null }));
  const plannerRejected = (originPlan?.rejected ?? originPlan?.attempts?.at(-1)?.rejected ?? [])
    .map(({ op, error, admission, premise_assessment }) => ({ op, error, admission: admission ?? null, premise_assessment: premise_assessment ?? null }));
  const frame = {
    n: row.n, turn: row.turn, message: row.message, move: describeMove(row), outcome: row.outcome, actor: row.decided_by, table: history.table ?? null,
    choices: (row.choices ?? []).map(ch => ({
      id: ch?.id ?? ch?.index ?? null,
      name: ch?.name || ch?.description || String(ch),
      action: ch?.action || ch?.choice_type || null,
      ...(ch?.target_type && { target_type: ch.target_type }),
    })),
    reasoning: {
      is_automatic: ['auto', 'runtime'].includes(row.decided_by),
      rationale: okAttempt?.parsed?.why ?? lastAttempt?.parsed?.why ?? null,
      serves: okAttempt?.parsed?.serves ?? row.serves ?? null,
      defer: okAttempt?.parsed?.defer ?? null,
      depends_on: okAttempt?.parsed?.depends_on ?? null,
      lessons_cited: row.lessons_cited ?? okAttempt?.parsed?.lessons ?? [],
    },
    planner_provenance: originPlan ? {
      n: originPlan.n,
      at_decision: originPlan.at_decision,
      turn: originPlan.turn ?? null,
      ran_here: originPlan.at_decision === row.n,
      ledger_revision: originPlan.ledger_after?.revision ?? version ?? null,
      trigger: originPlan.trigger?.reason ?? null,
      ops: plannerOps,
      rejected: plannerRejected,
      rolled_back: Boolean(originPlan.rolled_back || originPlan.attempts?.at(-1)?.rolled_back),
    } : null,
    premise_contradictions: row.premise_contradictions ?? [],
    outcome_assessments: row.outcome_assessments ?? [],
    context: auditBefore?.context ?? row.context,
    before: { revision, observation: observationId ?? observation?.observation ?? null,
      turn: auditBefore?.turn ?? observation?.turn ?? row.turn ?? null,
      active_player: auditBefore?.active_player ?? observation?.active_player ?? null,
      priority_player: auditBefore?.priority_player ?? observation?.priority_player ?? null,
      phase: auditBefore?.phase ?? observation?.phase ?? null,
      step: auditBefore?.step ?? observation?.step ?? null,
      board: auditBefore?.board ?? visible?.board ?? observation?.board ?? null,
      stack: auditBefore?.stack ?? visible?.stack ?? observation?.stack ?? null,
      combat: auditBefore?.combat ?? visible?.combat ?? observation?.combat ?? null,
      changes: observation?.changed_facts ?? null, changedCards: observation?.changed_cards ?? null, gap: observation?.gap ?? null },
    ledger: auditBefore?.ledger ?? matchedLedger ?? null,
    ledgerText: promptLedger(lastPrompt),
    trace: row.policy_trace ?? null,
    schedule: row.schedule ?? null, planCheck: row.plan_check ?? null,
    // Frozen before this decision: what he knew, believed and intended then. Never rebuilt from later evidence.
    tableRead: tableReadAt(row), defer: okAttempt?.parsed?.defer ?? row.defer ?? null,
    // Environment 33: the exact TASK TRACKER lines in his prompt; null before it existed, [] when there was nothing to show.
    tracker: Array.isArray(row.schedule?.tracker) ? row.schedule.tracker : null,
    attempt: row.execution ?? null, attemptsClosed: row.execution_closed ?? [],
    recall: row.recall?.state_revision != null && row.recall.state_revision !== revision
      ? matchingRecall ?? null : row.recall ?? matchingRecall ?? null,
    knowledge: row.knowledge_recall ?? null,
    planning: (plansAt.get(row.n) ?? []).map(({ n, outcome, applied, rejected, attempts, knowledge_recall, recall, repair }) =>
      ({ n, outcome, applied, rejected, repair: repair ?? null, attempts: attempts?.map(({ result, error, rejected, kind }) => ({ result, error, rejected, ...(kind && { kind }) })),
        knowledge: knowledge_recall ?? null, recall: recall ?? null })),
    changes: row.planning_evidence ?? [],
    attempts: (row.attempts ?? []).map(({ n, parsed, raw, move, error, result, observation, state_revision }) =>
      ({ n, request: parsed ?? raw ?? null, validated: move ?? null, error, result, observation, revision: state_revision })),
    coaching: row.coaching ?? [],
    ...(row.tactical || row.sequence_update || row.sequence_transition ? { tactical: row.tactical ?? null,
      sequence_update: row.sequence_update ?? null, sequence_transition: row.sequence_transition ?? null } : {}),
    execution: execution(row), payments: row.delegated_payments ?? [], activations: row.activation_transactions ?? [],
    events: eventsAt(row.n),
    following: following ? { n: following.n, events: eventsAt(following.n) } : null,
  };
  if (tactical) {
    frame.tactical_preview = reviewTactics({ ...row, ...frame.before,
      incoming_attackers: visible?.incoming_attackers ?? row.incoming_attackers ?? [] }, tactical);
  }
  return { overview, timeline, frame, tasks };
}
