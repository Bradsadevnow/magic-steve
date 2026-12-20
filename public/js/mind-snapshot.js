// What Steve knew at one decision (Brad, 2026-12-15): Mind & Scoring rewinds to decision N and every panel must show
// N's world, not today's ledger or memory revision. Everything here comes from N's own records: the prompt he was
// shown (its GOALS & PLANS block is the ledger he saw), N's recall row, N's schedule, and the planning call that ran
// right before N, if one did. Pure, so the cockpit and the tests read the same thing.

const TYPE = id => String(id).replace(/\d+$/u, '');

/** A prompt's named block, like GOALS & PLANS, without its header. */
export function promptSection(prompt, name) {
  const text = String(prompt ?? '');
  const start = text.indexOf(`=== ${name} ===\n`);
  if (start < 0) return null;
  const body = text.slice(start + name.length + 9);
  const end = body.search(/\n\n=== [A-Z &]+ ===\n/u);
  return (end < 0 ? body : body.slice(0, end)).trimEnd();
}

/** The ledger exactly as his prompt showed it, read back into entries. Lines it doesn't recognize are kept as notes. */
export function parseLedgerText(text) {
  const entries = [];
  const flags = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/^ {2}/u, '');
    if (!raw.startsWith('  ')) continue;
    if (line.startsWith('Flag ')) { flags.push(line.slice(5)); continue; }
    const m = line.match(/^([a-z]+\d+)(?: for ([a-z]+\d+))?(?: \[([^\]]*)\])?: (.*)$/u);
    if (!m) continue;
    let rest = m[4];
    let after = [];
    let criteria = [];
    let status = 'active';
    const afterM = rest.match(/ \| after ([a-z0-9, ]+)$/u);
    if (afterM) { after = afterM[1].split(/,\s*/u); rest = rest.slice(0, afterM.index); }
    const confirmM = rest.match(/ \| confirm (\[.*\])$/u);
    if (confirmM) { try { criteria = JSON.parse(confirmM[1]); } catch { criteria = []; } rest = rest.slice(0, confirmM.index); }
    const statusM = rest.match(/ \[(completed|failed|invalidated|abandoned)\]$/u);
    if (statusM) { status = statusM[1]; rest = rest.slice(0, statusM.index); }
    entries.push({ id: m[1], type: TYPE(m[1]), parent: m[2] ?? null, cards: m[3] ?? null, text: rest, status, criteria, after });
  }
  return { entries, flags };
}

/** Entries as a tree: each with its children, roots first (goal, then unparented policies). */
export function ledgerTree(entries) {
  const byParent = new Map();
  for (const e of entries) byParent.set(e.parent, [...(byParent.get(e.parent) ?? []), e]);
  const walk = (e, depth) => [{ ...e, depth }, ...(byParent.get(e.id) ?? []).flatMap(c => walk(c, depth + 1))];
  const ids = new Set(entries.map(e => e.id));
  return entries.filter(e => !e.parent || !ids.has(e.parent)).flatMap(e => walk(e, 0));
}

/** The decisions that reached Steve (an auto-pass had no prompt and nothing to inspect). */
export const inspectable = decisions => decisions.filter(d => d.decided_by !== 'auto' || d.planning_evidence?.length);

/**
 * Decision N's world, stage by stage in the order the runtime ran them. `history` is the game's records
 * ({ decisions, plans, recalls }). Returns null when N isn't recorded.
 */
export function decisionSnapshot(history, n) {
  const decisions = history?.decisions ?? [];
  const row = decisions.find(d => d.n === n);
  if (!row) return null;
  const planning = (history.plans ?? []).find(p => p.at_decision === n) ?? null;
  const lastPlanning = [...(history.plans ?? [])].reverse().find(p => (p.at_decision ?? 0) <= n) ?? null;
  // The ledger he saw: this prompt's block, or for an auto-pass the last prompt before it (marked as carried).
  const seenIn = row.prompt ? row : [...decisions].reverse().find(d => d.n < n && d.prompt) ?? null;
  const ledgerText = seenIn ? promptSection(seenIn.prompt, 'GOALS & PLANS') : null;
  const ledger = parseLedgerText(ledgerText);
  const recall = (history.recalls ?? []).findLast(r => r.kind !== 'planning' && r.n === n) ?? null;
  const planningRecall = planning ? (history.recalls ?? []).find(r => r.kind === 'planning' && r.n === planning.n) ?? null : null;
  const ok = row.attempts?.find(a => a.result === 'ok' || (row.provisional && a.result === 'proposed')) ?? null;
  // Knowledge recall lives on the decision row itself, so a replay shows the principles he saw then (M-17).
  const knowledge = row.knowledge_recall && !row.knowledge_recall.error ? row.knowledge_recall : null;
  const schedule = row.schedule ?? null;
  const policyTrace = row.delegated_payments?.length || row.activation_transactions?.length
    ? { ...row.policy_trace, delegated_payments: row.delegated_payments, activation_transactions: row.activation_transactions } : row.policy_trace ?? null;
  const statusOf = new Map((schedule?.tasks ?? []).map(t => [t.id, t]));
  const policyStatusOf = new Map((policyTrace?.entries ?? []).map(p => [p.id, p]));
  const tree = ledgerTree(ledger.entries).map(e => ({
    ...e,
    schedule: statusOf.get(e.id) ?? null,
    wiresteve: policyStatusOf.get(e.id) ?? null,
  }));
  const after = row.planning_evidence ?? [];
  const scheduleSummary = [
    policyTrace?.counts?.total
      ? `${policyTrace.counts.match} MATCH · ${policyTrace.counts.skip} SKIP${policyTrace.counts.unknown ? ` · ${policyTrace.counts.unknown} UNK` : ''}`
      : null,
    schedule ? `${schedule.ready} ready · ${schedule.blocked} blocked` : null,
  ].filter(Boolean).join(' · ') || (policyTrace ? '0 policies' : 'not recorded');
  const scheduleShadow = !policyTrace || policyTrace.policy_mode !== 'filtered';
  const stages = [
    { key: 'observe', label: 'Observe', ran: true, summary: row.message || row.action_type || '' },
    { key: 'plan', label: 'Plan', ran: Boolean(planning), feeds: 'prompt',
      summary: planning ? `planned (${planning.applied?.length ?? 0} changes)` : lastPlanning ? `carried from planning ${lastPlanning.n}` : 'no ledger' },
    { key: 'schedule', label: policyTrace ? 'WireSteve' : 'Scheduler', ran: Boolean(schedule || policyTrace), shadow: scheduleShadow,
      feeds: scheduleShadow ? 'record only' : 'filters prompt',
      summary: scheduleSummary },
    { key: 'recall', label: 'Recall', ran: Boolean(recall || knowledge), feeds: 'prompt',
      summary: [recall ? `${recall.shown?.length ?? 0} injected of ${recall.selected?.length ?? 0} ranked` : null,
        knowledge?.nodes ? `${knowledge.nodes.length} principle${knowledge.nodes.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ') || 'no recall' },
    { key: 'decide', label: 'Decide', ran: Boolean(row.prompt), feeds: 'move',
      summary: row.decided_by === 'auto' ? 'auto-passed' : `${row.attempts?.length ?? 0} attempt${row.attempts?.length === 1 ? '' : 's'}${row.think_ms ? ` · ${(row.think_ms / 1000).toFixed(1)}s` : ''}` },
    { key: 'checks', label: 'Checks', ran: Boolean(row.plan_check || schedule?.outcome || after.length || row.lessons_cited),
      summary: [row.serves && row.serves !== 'none' ? `serves ${row.serves}` : null, schedule?.outcome?.kind?.replace('_', ' '),
        after.length ? `${after.length} ledger change${after.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ') || '—' },
  ];
  return {
    n, turn: row.turn ?? null, context: row.context ?? null, message: row.message ?? '', decided_by: row.decided_by ?? null,
    outcome: row.outcome ?? null, move: ok?.move ?? null, why: ok?.parsed?.why ?? null, prompt: row.prompt ?? null,
    choices: row.choices ?? [], mana: row.prompt ? promptSection(row.prompt, 'OPENING HAND MANA') || promptSection(row.prompt, 'MANA AVAILABLE') : null,
    planningTrigger: row.planning_trigger ?? null,
    state_revision: row.state_revision ?? null, observation: row.observation ?? null,
    ledger: { text: ledgerText, seen_at: seenIn?.n ?? null, carried: seenIn ? seenIn.n !== n : false, tree, flags: ledger.flags },
    planning: planning && { n: planning.n, applied: planning.applied ?? [], rejected: planning.rejected ?? [], cited: planning.lessons_cited ?? [],
      recall: planningRecall, knowledge_recall: planning.knowledge_recall ?? null },
    lastPlanning: lastPlanning ? { n: lastPlanning.n, at: lastPlanning.at_decision } : null,
    // Environment 51: what XMage's bridge answered for him since his last prompt (actor bridge, never his choice).
    bridgeActed: row.bridge_acted ?? [],
    schedule, policyTrace, recall, knowledge, cited: row.lessons_cited ?? [], citedUnknown: row.lessons_cited_unknown ?? [],
    checks: { plan_check: row.plan_check ?? [], serves: row.serves ?? null, serves_valid: row.serves_valid ?? null, ledger_changes: after },
    attempts: (row.attempts ?? []).map(a => ({ result: a.result, error: a.error ?? null })), think_ms: row.think_ms ?? null,
    stages,
  };
}

/** Live follows the newest decision; replay holds N and counts the decisions that arrived since it was pinned. */
export function followState({ mode, selected, list, pinnedAt }) {
  const latest = list.at(-1) ?? null;
  if (mode !== 'replay' || selected == null) return { mode: 'live', selected: latest, waiting: 0 };
  return { mode: 'replay', selected, waiting: list.filter(n => n > (pinnedAt ?? latest)).length };
}
