// Execution attempts (environment 34, 2026-12-18). When Steve takes a ready task, the action he starts gets an attempt:
// its own id, the task, the permanent and ability it intends, the follow-up decisions that build it, and what the game
// then showed. Brad's acceptance criteria:
// - A retry is a new attempt. Several attempts can be open at once; a newer one never overwrites an older one.
// - Results are resolved / countered / canceled / failed / unknown, plus activated and effect_observed, and never
//   inferred from the stack emptying. XMage's stack entries carry only owner and name, and its log says "Steve activated
//   Grist, the Hunger Tide's ability" and "A spell was countered" without saying which, so most results are unknown
//   until the bridge reports more. "resolved" and "countered" are reserved for evidence that names this object.
// - A follow-up that picks a different ability (or permanent) is a divergence: recorded, flagged, and not credited.
// - Attempts live apart from the ledger, so abandoning a task or strategy never erases one.
// - Attempts are bookkeeping. Nothing here is consulted for permission: every move still goes through validation,
//   policies and the Warden.
import { abilityMatches } from './scheduler.mjs';

const norm = s => String(s ?? '').trim().toLowerCase();
export const ATTEMPT_RESULTS = ['canceled', 'activated', 'effect_observed', 'resolved', 'countered', 'failed', 'unknown'];

export function createAttempts() {
  return { list: [], seq: 0, building: null };
}

const stackCount = (p, name) => (Array.isArray(p?.stack) ? p.stack : [])
  .filter(e => norm(e?.name) === norm(name) && (!e?.owner || norm(e.owner) === 'steve' || e.is_you)).length;

/** A snapshot small enough to put on a decision row. */
export function attemptBrief(a) {
  if (!a) return null;
  return { id: a.id, task: a.task, intended: a.intended, phase: a.phase, result: a.result, credited: a.credited,
    ...(a.divergence && { divergence: a.divergence }), ...(a.ambiguous && { ambiguous: true }), ...(a.parent_closed && { parent_closed: a.parent_closed }) };
}

/**
 * His move at a priority stop picked a task's option (or named a "uses" task in serves and picked a different
 * permanent's ability). Starts a new attempt; it is "building" until the next priority stop.
 */
export function startAttempt(state, { task, choice, p, n, turn, by, logOffset, serves = null }) {
  const v = task.versions.at(-1);
  const picked = (p.choices ?? []).find(c => String(c.id) === String(choice)) ?? null;
  const uses = v.uses ?? null;
  const card = uses?.card ?? picked?.name ?? null;
  const intended = uses ? { card: uses.card, ...(uses.id && { id: uses.id }), ability: uses.ability }
    : { card, action: picked?.action === 'activate' ? 'activate' : 'cast' };
  let divergence = null;
  if (uses && picked && (norm(picked.name) !== norm(uses.card) || (uses.id && String(picked.id) !== String(uses.id)))) {
    divergence = { at: n, kind: 'permanent', intended: `${uses.card}${uses.id ? ` (${uses.id})` : ''}`, chose: `${picked.name} (${picked.id})` };
  }
  const a = {
    id: `x${++state.seq}`, task: task.id, task_text: v.text, intended, permanent: picked?.id != null ? String(picked.id) : null,
    action: picked?.action ?? null, started_at: n, turn, by, serves, phase: 'building', result: null, closed_at: null,
    credited: !divergence, divergence, steps: [{ n, kind: 'start', choice: String(choice) }], notes: [],
    log_offset: logOffset, stack_name: picked?.name ?? card, stack_before: stackCount(p, picked?.name ?? card),
    ambiguous: false, parent_closed: null,
  };
  state.list.push(a);
  state.building = a.id;
  return a;
}

/** A follow-up decision while an attempt is being built: which ability, which target, how to pay, or a cancel. */
export function followUp(state, { n, p, choice, outcome }) {
  const a = state.list.find(x => x.id === state.building);
  if (!a) return null;
  const picked = (p.choices ?? []).find(c => String(c.id ?? c.index) === String(choice)) ?? null;
  const said = picked?.description ?? picked?.name ?? (choice != null ? String(choice) : null);
  const isAbility = p.action_type === 'GAME_CHOOSE_ABILITY' || /^choose spell or ability to play/iu.test(p.message ?? '');
  let kind = isAbility ? 'ability' : /target|select (a|an|up to)/iu.test(p.message ?? '') ? 'target' : /pay|mana/iu.test(p.message ?? '') ? 'payment' : 'choice';
  if (norm(said) === 'cancel') kind = 'cancel';
  a.steps.push({ n, kind, message: String(p.message ?? '').slice(0, 120), chose: said == null ? null : String(said).slice(0, 160), ...(outcome && { outcome }) });
  if (kind === 'ability' && a.intended.ability && said && !abilityMatches(said, a.intended.ability) && !a.divergence) {
    a.divergence = { at: n, kind: 'ability', intended: a.intended.ability, chose: String(said).slice(0, 80) };
    a.credited = false;
  }
  return a;
}

function close(a, result, n, note) {
  a.result = result;
  a.phase = 'closed';
  a.closed_at = n;
  if (note) a.notes.push(note);
}

/**
 * Before each decision: look at what the game shows now and move each open attempt along. Returns the attempts that
 * closed at this decision. `logText` is the whole log so far; `ledger` is read for task completion and closure.
 */
export function observeAttempts(state, { p, logText = '', ledger = null, n, priority = false }) {
  const closed = [];
  const byId = new Map((ledger?.entries ?? []).map(e => [e.id, e]));
  const taskDone = a => {
    const t = byId.get(a.task);
    return t?.status === 'completed' && t.ending?.verification === 'confirmed' && (t.ending.decision ?? Infinity) >= a.started_at;
  };
  for (const a of state.list) {
    const t = byId.get(a.task);
    if (a.phase !== 'closed' && t && t.status !== 'active' && t.status !== 'completed' && !a.parent_closed) a.parent_closed = { status: t.status, at: n };
  }
  const building = state.list.find(x => x.id === state.building);
  if (building && priority) {
    state.building = null;
    const since = logText.slice(building.log_offset);
    const verb = building.action === 'cast' || building.intended.action === 'cast' ? `steve cast ${norm(building.stack_name)}`
      : `steve activated ${norm(building.stack_name)}'s ability`;
    const logged = norm(since).includes(verb);
    const onStack = stackCount(p, building.stack_name) > building.stack_before;
    if (onStack) {
      building.phase = 'on_stack';
      if (logged) building.steps.push({ n, kind: 'activated' });
    } else if (logged) {
      building.steps.push({ n, kind: 'activated' });
      if (taskDone(building)) close(building, 'effect_observed', n, 'its task\'s criteria were met');
      else close(building, 'activated', n, 'logged, never seen on the stack (a mana ability, or no stack)');
      closed.push(building);
    } else {
      close(building, 'canceled', n, 'no activation was logged and it is not on the stack');
      closed.push(building);
    }
  }
  const stacked = state.list.filter(x => x.phase === 'on_stack');
  const groups = new Map();
  for (const a of stacked) groups.set(norm(a.stack_name), [...(groups.get(norm(a.stack_name)) ?? []), a]);
  for (const [, group] of groups) {
    if (group.length > 1) group.forEach(a => { a.ambiguous = true; });
    const count = stackCount(p, group[0].stack_name);
    // With identical stack entries, no one attempt is known to have left until all of them have.
    const floor = Math.min(...group.map(a => a.stack_before));
    for (const a of group) {
      const gone = group.length > 1 ? count <= floor : count <= a.stack_before;
      if (!gone) continue;
      const since = logText.slice(a.log_offset);
      if (taskDone(a)) close(a, 'effect_observed', n, 'its task\'s criteria were met after it left the stack');
      else close(a, 'unknown', n, /a spell was countered/iu.test(since)
        ? 'left the stack; "A spell was countered" was logged meanwhile, but the log does not say which'
        : 'left the stack; nothing recorded says whether it resolved');
      closed.push(a);
    }
  }
  return closed;
}

/** Open attempts by task, for the scheduler's in-progress status. */
export function inProgress(state) {
  const map = new Map();
  for (const a of state.list) {
    if (a.phase === 'closed' || !a.credited) continue;
    map.set(a.task, { id: a.id, phase: a.phase === 'building' ? `attempt ${a.id} started at #${a.started_at}: finish its choices`
      : `attempt ${a.id} is on the stack${a.ambiguous ? ' (with another like it, so which is which is not known)' : ''}` });
  }
  return map;
}

/** When the record shows he already used this exact ability this turn: the decision number, else null. */
export function usedThisTurn(state, turn) {
  return uses => {
    const hit = state.list.findLast(a => a.turn === turn && a.steps.some(s => s.kind === 'activated') &&
      norm(a.intended.card) === norm(uses.card) && (!uses.id || a.permanent === String(uses.id)) &&
      (a.divergence?.kind === 'ability' ? abilityMatches(a.divergence.chose, uses.ability) : a.intended.ability && abilityMatches(a.intended.ability, uses.ability)));
    return hit ? hit.started_at : null;
  };
}

/** Tracker lines about attempts: divergences still open, and attempts that closed since the last decision. */
export function attemptLines(state, closedNow = []) {
  const lines = [];
  for (const a of state.list.filter(x => x.divergence && x.phase !== 'closed')) {
    lines.push(`⚠ attempt ${a.id} diverged at #${a.divergence.at}: ${a.task} intended ${a.divergence.intended}, you chose ${a.divergence.chose}; it is not credited to ${a.task}.`);
  }
  for (const a of closedNow) lines.push(`· attempt ${a.id} (${a.task}): ${a.result.replace('_', ' ')}${a.notes.at(-1) ? ` — ${a.notes.at(-1)}` : ''}`);
  return lines;
}

/** The game's attempt numbers, for totals.tasks. */
export function attemptMetrics(state) {
  const results = {};
  for (const a of state.list) results[a.result ?? 'open'] = (results[a.result ?? 'open'] ?? 0) + 1;
  return {
    attempts: state.list.length, attempt_results: results,
    divergences: state.list.filter(a => a.divergence).length,
    ambiguous: state.list.filter(a => a.ambiguous).length,
    parent_closed_while_open: state.list.filter(a => a.parent_closed).length,
  };
}
