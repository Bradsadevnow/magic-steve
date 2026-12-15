// The Planner pop-out's model (Brad, 2026-12-15): his ledger as a live window. Pure, so the window and the tests read
// the same thing. `ledger` is the runtime's ledger ({ entries }), each entry with its versions, history and ending.

const CLOSED = { completed: 'done', abandoned: 'dropped', invalidated: 'dropped', failed: 'dropped' };
const ORDER = ['goal', 'strategy', 'objective', 'plan', 'task', 'policy'];
const OP_VERB = { establish: 'established', revise: 'revised', keep: 'kept', completed: 'completed', complete: 'completed',
  abandoned: 'abandoned', abandon: 'abandoned', invalidated: 'invalidated', invalidate: 'invalidated', failed: 'failed', fail: 'failed' };

const text = e => e.versions?.at(-1)?.text ?? '';

/** Active entries as a tree (a closed parent still shows when an active child hangs off it), plus done and dropped shelves. */
export function plannerModel(ledger, decisions = []) {
  const entries = ledger?.entries ?? [];
  const byId = new Map(entries.map(e => [e.id, e]));
  const active = entries.filter(e => e.status === 'active');
  const keep = new Set(active.map(e => e.id));
  for (const e of active) for (let p = byId.get(e.parent); p; p = byId.get(p.parent)) keep.add(p.id);
  const children = new Map();
  for (const e of entries.filter(x => keep.has(x.id))) children.set(e.parent ?? null, [...(children.get(e.parent ?? null) ?? []), e]);
  const sortKids = list => [...list].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
  const schedule = new Map(([...decisions].reverse().find(d => d.schedule?.tasks)?.schedule.tasks ?? []).map(t => [t.id, t]));
  const node = (e, depth) => ({
    id: e.id, type: e.type, depth, text: text(e), status: e.status, after: e.versions?.at(-1)?.after ?? [],
    since: e.established_turn ?? null, revisions: (e.versions?.length ?? 1) - 1, previous: e.versions?.length > 1 ? e.versions.at(-2).text : null,
    criteria: e.versions?.at(-1)?.criteria ?? [], kind: e.versions?.at(-1)?.kind ?? null, schedule: schedule.get(e.id) ?? null,
    done_under: entries.filter(x => x.status === 'completed' && descends(x, e.id, byId)).length,
  });
  const walk = (e, depth) => [node(e, depth), ...sortKids(children.get(e.id) ?? []).flatMap(c => walk(c, depth + 1))];
  const roots = sortKids(entries.filter(e => keep.has(e.id) && (!e.parent || !keep.has(e.parent))));
  const shelf = kind => entries.filter(e => CLOSED[e.status] === kind)
    .map(e => ({ id: e.id, type: e.type, text: text(e), status: e.status, turn: e.closed_turn ?? null, why: e.ending?.why ?? '',
      by: e.ending?.by ?? null, verification: e.ending?.verification ?? null }))
    .sort((a, b) => (b.turn ?? 0) - (a.turn ?? 0));
  return { tree: roots.flatMap(e => walk(e, 0)), done: shelf('done'), dropped: shelf('dropped'), feed: ledgerFeed(ledger) };
}

function descends(entry, ancestorId, byId) {
  for (let p = byId.get(entry.parent); p; p = byId.get(p.parent)) if (p.id === ancestorId) return true;
  return false;
}

/** Within a turn: his planning call first (closes, the cascade they cause, revisions, then new entries, as he writes
 * them), then the engine's checks at later decisions. Op order across entries isn't recorded, so this follows how a
 * planning call reads. */
const RANK = { completed: 0, abandoned: 0, invalidated: 0, failed: 0, kept: 2, revised: 2, established: 3 };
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
    if (old.status === 'active' && e.status === 'completed') out.completed.push(e.id);
    else if (old.status === 'active' && CLOSED[e.status] === 'dropped') out.dropped.push(e.id);
    else if ((e.versions?.length ?? 0) > (old.versions?.length ?? 0)) out.revised.push(e.id);
  }
  return out;
}
