// The Planner pop-out's model (Brad, 2026-12-15): his ledger as a live window. Pure, so the window and the tests read
// the same thing. `ledger` is the runtime's ledger ({ entries }), each entry with its versions, history and ending.

const CLOSED = { completed: 'done', abandoned: 'dropped', invalidated: 'dropped', failed: 'dropped' };
const ORDER = ['goal', 'strategy', 'objective', 'plan', 'task', 'sequence', 'policy'];
const OP_VERB = { establish: 'established', revise: 'revised', keep: 'kept', promote: 'promoted', demote: 'demoted',
  completed: 'completed', complete: 'completed', abandoned: 'abandoned', abandon: 'abandoned',
  invalidated: 'invalidated', invalidate: 'invalidated', failed: 'failed', fail: 'failed' };

/** One sequence step in words, as the server's describeStep writes it. */
export function stepText(s) {
  const target = s.target?.you ? 'you' : s.target?.name;
  const cards = (s.cards ?? []).map(c => c.name).join(', ');
  return `${s.do} ${cards || s.card || ''}${s.ability ? ` (${String(s.ability).slice(0, 40)})` : ''}${target ? ` → ${target}` : ''}`.trim();
}
const NEXT = { running: 'running', waiting: 'next' };
/** A sequence's steps with how each went: done, next, running, failed, unclear, changed or waiting. */
export function sequenceSteps(e) {
  const steps = e.versions?.at(-1)?.steps ?? [];
  const cursor = e.progress?.cursor ?? 0;
  return steps.map((s, i) => {
    const at = e.progress?.steps?.[i] ?? {};
    const status = at.status ?? 'waiting';
    return { n: i + 1, text: stepText(s), verb: s.do, when: s.when && s.when !== 'now' ? s.when.replace(/_/gu, ' ') : null,
      status: i === cursor && e.status === 'active' ? NEXT[status] ?? status : status, receipt: at.text ?? null };
  });
}

const text = e => e.versions?.at(-1)?.text ?? '';

/** Active and proposed entries as a tree (a closed parent still shows when a working child hangs off it), plus done and dropped shelves. */
export function plannerModel(ledger, decisions = [], selectedDecisionN = null) {
  const entries = ledger?.entries ?? [];
  const byId = new Map(entries.map(e => [e.id, e]));
  const working = entries.filter(e => e.status === 'active' || e.status === 'proposed');
  const keep = new Set(working.map(e => e.id));
  for (const e of working) for (let p = byId.get(e.parent); p; p = byId.get(p.parent)) keep.add(p.id);
  const children = new Map();
  for (const e of entries.filter(x => keep.has(x.id))) children.set(e.parent ?? null, [...(children.get(e.parent ?? null) ?? []), e]);
  const sortKids = list => [...list].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
  const tracedDecisions = decisions.filter(d => d.policy_trace || d.schedule?.tasks);
  const targetDecision = (selectedDecisionN != null ? tracedDecisions.find(d => d.n === selectedDecisionN) : null)
    ?? [...decisions].reverse().find(d => d.policy_trace)
    ?? [...decisions].reverse().find(d => d.schedule?.tasks)
    ?? null;
  const schedule = new Map((targetDecision?.schedule?.tasks ?? [...decisions].reverse().find(d => d.schedule?.tasks)?.schedule.tasks ?? []).map(t => [t.id, t]));
  const wiresteveMap = new Map((targetDecision?.policy_trace?.entries ?? []).map(p => [p.id, p]));
  const verdictMap = new Map((targetDecision?.plan_check ?? []).map(v => [v.plan, v]));
  const node = (e, depth) => {
    const v = e.versions?.at(-1);
    return {
      id: e.id, type: e.type, depth, text: text(e), status: e.status, after: v?.after ?? [],
      since: e.established_turn ?? null, revisions: (e.versions?.length ?? 1) - 1, previous: e.versions?.length > 1 ? e.versions.at(-2).text : null,
      criteria: v?.criteria ?? [], kind: v?.kind ?? null, schedule: schedule.get(e.id) ?? null,
      ...(e.type === 'policy' && {
        version: v?.v ?? 1,
        cards: v?.constraint?.cards ?? v?.cards ?? [],
        scope: v?.scope ?? null,
        when: v?.condition?.when ?? [],
        unless_tags: v?.exception?.unless_tags ?? [],
        unless_text: v?.exception?.unless_text ?? null,
        authority: e.authority ?? v?.authority ?? null,
        authority_tier: e.authority_tier ?? v?.authority_tier ?? null,
        priority: v?.priority ?? null,
        strength: v?.strength ?? null,
        overridable: v?.exception?.overridable ?? (e.authority !== 'operator'),
        bind: v?.lifetime?.bind ?? null,
        sources: v?.provenance?.sources ?? [],
        wiresteve: wiresteveMap.get(e.id) ?? null,
        verdict: verdictMap.get(e.id) ?? null,
      }),
      ...(e.type === 'sequence' && { steps: sequenceSteps(e) }),
      done_under: entries.filter(x => x.status === 'completed' && descends(x, e.id, byId)).length,
    };
  };
  const walk = (e, depth) => [node(e, depth), ...sortKids(children.get(e.id) ?? []).flatMap(c => walk(c, depth + 1))];
  const roots = sortKids(entries.filter(e => keep.has(e.id) && (!e.parent || !keep.has(e.parent))));
  const shelf = kind => entries.filter(e => CLOSED[e.status] === kind)
    .map(e => ({ id: e.id, type: e.type, text: text(e), status: e.status, ...(e.type === 'sequence' && { steps: sequenceSteps(e) }), turn: e.closed_turn ?? null, why: e.ending?.why ?? '',
      by: e.ending?.by ?? null, verification: e.ending?.verification ?? null }))
    .sort((a, b) => (b.turn ?? 0) - (a.turn ?? 0));
  return {
    tree: roots.flatMap(e => walk(e, 0)),
    done: shelf('done'),
    dropped: shelf('dropped'),
    feed: ledgerFeed(ledger),
    tracedDecisions: tracedDecisions.map(d => ({ n: d.n, turn: d.turn ?? null, message: d.message ?? '', move: d.move ?? '' })),
    activeTrace: targetDecision ? {
      n: targetDecision.n,
      turn: targetDecision.turn ?? null,
      message: targetDecision.message ?? '',
      move: targetDecision.move ?? '',
      trace: targetDecision.policy_trace ?? null,
      planCheck: targetDecision.plan_check ?? [],
    } : null,
  };
}

function descends(entry, ancestorId, byId) {
  for (let p = byId.get(entry.parent); p; p = byId.get(p.parent)) if (p.id === ancestorId) return true;
  return false;
}

/** Within a turn: his planning call first (closes, the cascade they cause, revisions, then new entries, as he writes
 * them), then the engine's checks at later decisions. Op order across entries isn't recorded, so this follows how a
 * planning call reads. */
const RANK = { completed: 0, abandoned: 0, invalidated: 0, failed: 0, demoted: 1, kept: 2, revised: 2, promoted: 3, established: 3 };
function orderKey(h, op) {
  if (h.by === 'engine') return 10000 + (h.decision ?? 0);
  return (RANK[op] ?? 1) + (h.by === 'cascade' ? 0.5 : 0);
}

/** Every change to the ledger, newest first: what, when, who, and why. */
export function ledgerFeed(ledger) {
  const rows = [];
  for (const e of ledger?.entries ?? []) {
    let version = 0;
    (e.history ?? []).forEach((h, i) => {
      if (h.op === 'revise') version += 1;
      if (h.op === 'keep' && !h.why) return;
      const v = e.versions?.[Math.min(version, (e.versions?.length ?? 1) - 1)];
      rows.push({ id: e.id, type: e.type, op: OP_VERB[h.op] ?? h.op, turn: h.turn ?? null, by: h.by ?? 'steve', why: h.why ?? '',
        verification: h.verification ?? null, text: v?.text ?? text(e), order: orderKey(h, OP_VERB[h.op] ?? h.op), planning: h.planning ?? null });
    });
  }
  return rows.sort((a, b) => (b.turn ?? 0) - (a.turn ?? 0) || b.order - a.order);
}

/** What changed between two ledgers, for the animations: new, completed, dropped and revised entry ids. */
export function ledgerDiff(before, after) {
  const prev = new Map((before?.entries ?? []).map(e => [e.id, e]));
  const out = { added: [], completed: [], dropped: [], revised: [] };
  if (!before) return out;
  for (const e of after?.entries ?? []) {
    const old = prev.get(e.id);
    if (!old) { out.added.push(e.id); continue; }
    if ((old.status === 'active' || old.status === 'proposed') && e.status === 'completed') out.completed.push(e.id);
    else if ((old.status === 'active' || old.status === 'proposed') && CLOSED[e.status] === 'dropped') out.dropped.push(e.id);
    else if ((old.status !== e.status && (e.status === 'active' || e.status === 'proposed')) || (e.versions?.length ?? 0) > (old.versions?.length ?? 0)) out.revised.push(e.id);
  }
  return out;
}
