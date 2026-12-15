/**
 * The Planning rung's ledger: Steve's goals and plans for one game, and the checks that measure
 * whether he acts on them (ROADMAP M-07, Brad 2026-12-13).
 *
 * Pure functions, no I/O: the play loop (play.mjs) owns the model and the records.
 *
 *   goal   what he's going for ("race them before their landfall gets going")
 *   plan   a concrete way to get there, tied to one goal ("hold Burst Lightning for their flier")
 *
 * Every goal and plan keeps its id for the whole game (goal1, plan1...; never reused, and never
 * p-numbers, which are XMage's card ids). A revision adds a version under the same id; nothing is
 * overwritten. Statuses: active, achieved, abandoned (he chose to drop it), invalidated (the game
 * made it impossible).
 *
 * Three kinds of plan name his own cards, so the runtime can check his moves against them:
 *   hold     keep these cards in hand for now: casting one goes against the plan
 *   use      play or attack with these when he can: passing them up goes against it
 *   protect  keep these creatures out of combat: attacking or blocking with them goes against it
 *   open     anything else: no cards checked, only his own "serves" claims
 *
 * The runtime never edits his ledger. It raises a flag when a plan's card has left his hand and
 * battlefield; the flag stays until he answers that plan with any operation.
 */

export const LIMITS = { goals: 3, plans: 4, text: 140, cards: 3 };
export const PLAN_KINDS = ['hold', 'use', 'protect', 'open'];
export const STATUSES = ['active', 'achieved', 'completed', 'failed', 'abandoned', 'invalidated'];
const CLOSERS = { achieve: 'achieved', complete: 'completed', fail: 'failed', abandon: 'abandoned', invalidate: 'invalidated' };
const OPS = ['establish', 'keep', 'revise', ...Object.keys(CLOSERS)];
const ENTRY_ID = /^(goal|strategy|objective|plan|task|policy)[1-9][0-9]*$/u;
const CARD_ID = /^p[0-9]+$/u;
const COMMANDER_PARENTS = { strategy: 'goal', objective: 'strategy', plan: 'objective', task: 'plan', policy: null };
const COMMANDER_LIMITS = { strategy: 1, objective: 3, plan: 4, task: 5, policy: 3 };

export function createLedger({ commander = false } = {}) {
  if (commander) return {
    commander: true,
    entries: [{ id: 'goal1', type: 'goal', status: 'active', established_turn: null, closed_turn: null,
      versions: [{ v: 1, text: 'Win the current game' }], history: [] }],
    next: { strategy: 1, objective: 1, plan: 1, task: 1, policy: 1 }, flags: [], nextFlag: 1,
  };
  return { entries: [], next: { goal: 1, plan: 1 }, flags: [], nextFlag: 1 };
}

const clone = (ledger) => structuredClone(ledger);
const find = (ledger, id) => ledger.entries.find((e) => e.id === id);
const active = (ledger, type) => ledger.entries.filter((e) => e.status === 'active' && (!type || e.type === type));
const current = (entry) => entry.versions.at(-1);
const words = (s) => (typeof s === 'string' ? s.trim() : '');

/** His own cards on the board, by id: { p13: { name, zone: 'hand' | 'battlefield', creature } }. */
export function myCards(board) {
  const me = (board || []).find((pl) => pl.is_you);
  const cards = {};
  if (!me) return { cards, me: null };
  for (const c of me.hand || []) cards[c.id] = { name: c.name, zone: 'hand' };
  for (const c of me.battlefield || []) cards[c.id] = { name: c.name, zone: 'battlefield', creature: c.power != null };
  return { cards, me };
}

function checkCards(op, kind, board) {
  const list = op.cards == null ? [] : Array.isArray(op.cards) ? op.cards.map((c) => String(c).trim()) : String(op.cards).split(',').map((c) => c.trim()).filter(Boolean);
  if (kind === 'open') {
    if (list.length) return { error: 'an open plan names no cards; give it kind hold, use or protect to tie it to cards' };
    return { cards: [] };
  }
  if (!list.length || list.length > LIMITS.cards) return { error: `a ${kind} plan names 1 to ${LIMITS.cards} of your card ids in "cards"` };
  const { cards } = myCards(board);
  const out = [];
  for (const id of list) {
    if (!CARD_ID.test(id)) return { error: `"${id}" is not a card id (they look like p13)` };
    const card = cards[id];
    if (!card) return { error: `${id} is not in your hand or on your battlefield` };
    if (kind === 'hold' && card.zone !== 'hand') return { error: `a hold plan keeps cards in hand; ${id} ${card.name} is on the battlefield` };
    if (kind === 'protect' && !(card.zone === 'battlefield' && card.creature)) return { error: `a protect plan keeps creatures out of combat; ${id} ${card.name} is not a creature you control` };
    out.push({ id, name: card.name });
  }
  return { cards: out };
}

function checkText(text, what) {
  const t = words(text);
  if (!t) return `the ${what} needs its text`;
  if (t.length > LIMITS.text) return `the ${what} text is ${t.length} characters; use at most ${LIMITS.text}`;
  return null;
}

function criteriaFor(type, criteria) {
  if (!['objective', 'task'].includes(type)) return { criteria: [] };
  if (!Array.isArray(criteria) || !criteria.length || criteria.length > 3) return { error: 'Supply one to three observable criteria.' };
  const clean = [];
  for (const rule of criteria) {
    if (rule?.kind === 'cast' && type === 'task' && words(rule.name).length && words(rule.name).length <= LIMITS.text) {
      clean.push({ kind: 'cast', name: words(rule.name) });
      continue;
    }
    const selectors = ['name', 'type', 'subtype'].filter(key => words(rule?.[key]));
    if (rule?.kind !== 'control' || selectors.length !== 1 || !Number.isInteger(rule.count) || rule.count < 1 || rule.count > 100) {
      return { error: 'Use control with one name, type or subtype and a count from 1 to 100, or cast with a card name for a task.' };
    }
    const field = selectors[0];
    if (rule[field].trim().length > LIMITS.text || words(rule.exclude).length > LIMITS.text) return { error: 'Use a short card name or type.' };
    clean.push({ kind: 'control', [field]: words(rule[field]), count: rule.count, untapped: rule.untapped === true, exclude: words(rule.exclude) });
  }
  return { criteria: clean };
}

function commanderEntry(ledger, op, { turn, board, planning }) {
  const type = op.type;
  if (!Object.hasOwn(COMMANDER_PARENTS, type)) return { error: 'Establish a strategy, objective, plan, task, or policy.' };
  const error = checkText(op.text, type);
  if (error) return { error };
  const parentType = COMMANDER_PARENTS[type];
  const parent = parentType ? find(ledger, op.for) : null;
  if (parentType && (parent?.type !== parentType || parent.status !== 'active')) return { error: `A ${type} needs "for": an active ${parentType} id.` };
  if (active(ledger, type).length >= COMMANDER_LIMITS[type]) return { error: `Close an active ${type} first.` };
  const criteria = criteriaFor(type, op.criteria);
  if (criteria.error) return criteria;
  const kind = op.kind ?? 'open';
  if (type === 'policy' && !PLAN_KINDS.includes(kind)) return { error: 'Policy kind must be hold, use, protect, or open.' };
  const cards = type === 'policy' ? checkCards(op, kind, board) : { cards: [] };
  if (cards.error) return cards;
  const requirements = battlefieldRequirements(type, op.requires, board);
  if (requirements.error) return { error: requirements.error };
  const order = taskOrder(ledger, type, op.after);
  if (order.error) return order;
  const id = `${type}${ledger.next[type]++}`;
  const why = words(op.why);
  const version = { v: 1, text: words(op.text), why, turn, criteria: criteria.criteria,
    ...(requirements.cards.length && { requires: requirements.cards }),
    ...(order.after.length && { after: order.after }),
    ...(type === 'policy' && { kind, cards: cards.cards }) };
  const entry = { id, type, parent: parent?.id ?? null, status: 'active', established_turn: turn, closed_turn: null,
    versions: [version], history: [{ op: 'establish', turn, why, by: 'steve', planning }] };
  return { entry, change: { op: 'establish', id, type, text: version.text, why } };
}

/** A task's "after": the active tasks it waits on (shadow scheduler, 2026-12-15). Only tasks take it. */
function taskOrder(ledger, type, after, self = null) {
  if (after == null) return { after: [] };
  const list = Array.isArray(after) ? after.map(id => String(id).trim()) : [String(after).trim()];
  if (type !== 'task' || list.length > 3 || list.some(id => id === self || find(ledger, id)?.type !== 'task' || find(ledger, id)?.status !== 'active')) {
    return { error: 'Task "after" lists up to three other active task IDs it must wait for.' };
  }
  return { after: [...new Set(list)] };
}

function battlefieldRequirements(type, required, board) {
  if (required == null) return { cards: [] };
  const own = myCards(board).cards;
  if (type !== 'plan' || !Array.isArray(required) || required.length > LIMITS.cards ||
      required.some(id => typeof id !== 'string' || !CARD_ID.test(id) || own[id]?.zone !== 'battlefield')) {
    return { error: 'Plan requires must list up to three IDs of permanents you currently control.' };
  }
  return { cards: [...new Set(required)].map(id => ({ id, name: own[id].name })) };
}

function closeCommander(entry, status, { turn, why, by, planning = null, decision = null, evidence = null }) {
  entry.status = status;
  entry.closed_turn = turn;
  entry.ending = { status, why, by, planning, decision, evidence, verification: evidence ? 'confirmed' : 'unverified' };
  entry.history.push({ op: status, turn, ...entry.ending });
}

/**
 * Apply one planning answer's operations in order, to a copy. Returns the new ledger and what
 * was applied and refused; the caller decides whether to keep it. Each op stands alone: a
 * refused op doesn't stop the rest.
 */
export function applyOps(ledger, ops, { turn = null, board = null, planning = null, decision = null } = {}) {
  const next = clone(ledger);
  const applied = [];
  const rejected = [];
  const touched = new Set();
  if (!Array.isArray(ops)) return { ledger: next, applied, rejected: [{ op: ops, error: '"ops" must be a list' }] };

  const refuse = (op, error) => rejected.push({ op, error });
  for (const op of ops) {
    if (!op || typeof op !== 'object') { refuse(op, 'each op is an object like {"op": "keep", "id": "plan1", "why": "..."}'); continue; }
    const kind = String(op.op || '').trim().toLowerCase();
    const why = words(op.why);
    if (!OPS.includes(kind)) { refuse(op, `"${op.op}" is not an op (one of ${OPS.join(', ')})`); continue; }

    if (kind === 'establish') {
      if (next.commander) {
        const result = commanderEntry(next, op, { turn, board, planning });
        if (result.error) { refuse(op, result.error); continue; }
        next.entries.push(result.entry);
        touched.add(result.entry.id);
        applied.push(result.change);
        continue;
      }
      const isGoal = op.goal != null && op.plan == null;
      const isPlan = op.plan != null && op.goal == null;
      if (!isGoal && !isPlan) { refuse(op, 'establish takes either "goal" or "plan" text, not both'); continue; }
      if (isGoal) {
        const err = checkText(op.goal, 'goal');
        if (err) { refuse(op, err); continue; }
        if (active(next, 'goal').length >= LIMITS.goals) { refuse(op, `you already have ${LIMITS.goals} active goals; close one first`); continue; }
        const id = `goal${next.next.goal++}`;
        next.entries.push({ id, type: 'goal', status: 'active', established_turn: turn, closed_turn: null,
          versions: [{ v: 1, text: words(op.goal), turn, why }], history: [{ op: 'establish', turn, why, by: 'steve', planning }] });
        touched.add(id);
        applied.push({ op: 'establish', id, text: words(op.goal), why });
        continue;
      }
      const err = checkText(op.plan, 'plan');
      if (err) { refuse(op, err); continue; }
      const goal = find(next, String(op.for || '').trim());
      if (!goal || goal.type !== 'goal' || goal.status !== 'active') { refuse(op, `a plan needs "for": the id of one of your active goals${op.for ? `; ${op.for} isn't one` : ''}`); continue; }
      if (active(next, 'plan').length >= LIMITS.plans) { refuse(op, `you already have ${LIMITS.plans} active plans; close one first`); continue; }
      const planKind = String(op.kind || 'open').trim().toLowerCase();
      if (!PLAN_KINDS.includes(planKind)) { refuse(op, `kind must be one of ${PLAN_KINDS.join(', ')}`); continue; }
      const cards = checkCards(op, planKind, board);
      if (cards.error) { refuse(op, cards.error); continue; }
      const id = `plan${next.next.plan++}`;
      next.entries.push({ id, type: 'plan', goal: goal.id, status: 'active', established_turn: turn, closed_turn: null,
        versions: [{ v: 1, text: words(op.plan), kind: planKind, cards: cards.cards, turn, why }],
        history: [{ op: 'establish', turn, why, by: 'steve', planning }] });
      touched.add(id);
      applied.push({ op: 'establish', id, text: words(op.plan), goal: goal.id, kind: planKind, cards: cards.cards, why });
      continue;
    }

    const id = String(op.id || '').trim();
    const entry = ENTRY_ID.test(id) ? find(next, id) : null;
    if (!entry) { refuse(op, `"${op.id ?? ''}" is not one of your goals or plans`); continue; }
    if (next.commander && entry.type === 'goal') { refuse(op, 'XMage determines the result of the fixed game goal. Update its strategy instead.'); continue; }
    if (entry.status !== 'active') { refuse(op, `${id} is already ${entry.status}`); continue; }
    if (touched.has(id)) { refuse(op, `${id} already has an op in this answer`); continue; }

    if (kind === 'keep') {
      entry.history.push({ op: 'keep', turn, why, by: 'steve', planning });
      touched.add(id);
      applied.push({ op: 'keep', id, why });
      continue;
    }

    if (kind === 'revise') {
      const before = current(entry);
      const text = op.text != null ? words(op.text) : before.text;
      const err = checkText(text, entry.type);
      if (err) { refuse(op, err); continue; }
      let version = { v: before.v + 1, text, turn, why };
      if (next.commander) {
        const criteria = criteriaFor(entry.type, op.criteria ?? before.criteria);
        if (criteria.error) { refuse(op, criteria.error); continue; }
        version.criteria = criteria.criteria;
        if (op.requires === undefined && before.requires) version.requires = before.requires;
        if (op.requires !== undefined) {
          const requirements = battlefieldRequirements(entry.type, op.requires, board);
          if (requirements.error) { refuse(op, requirements.error); continue; }
          if (requirements.cards.length) version.requires = requirements.cards;
        }
        if (op.after === undefined && before.after) version.after = before.after;
        if (op.after !== undefined) {
          const order = taskOrder(next, entry.type, op.after, entry.id);
          if (order.error) { refuse(op, order.error); continue; }
          if (order.after.length) version.after = order.after;
        }
      }
      if ((!next.commander && entry.type === 'plan') || entry.type === 'policy') {
        const planKind = op.kind != null ? String(op.kind).trim().toLowerCase() : before.kind;
        if (!PLAN_KINDS.includes(planKind)) { refuse(op, `kind must be one of ${PLAN_KINDS.join(', ')}`); continue; }
        let cards = before.cards;
        if (op.cards != null || planKind !== before.kind) {
          const checked = checkCards(op.cards != null ? op : { cards: before.cards.map((c) => c.id) }, planKind, board);
          if (checked.error) { refuse(op, checked.error); continue; }
          cards = checked.cards;
        }
        version = { ...version, kind: planKind, cards };
      }
      const same = version.text === before.text && JSON.stringify(version.cards ?? null) === JSON.stringify(before.cards ?? null) &&
        JSON.stringify(version.requires ?? null) === JSON.stringify(before.requires ?? null) &&
        JSON.stringify(version.after ?? null) === JSON.stringify(before.after ?? null) &&
        JSON.stringify(version.criteria ?? null) === JSON.stringify(before.criteria ?? null) && version.kind === before.kind;
      if (same) {
        // The shakedown (2026-12-13): Gemma often "revises" to the same words when he means keep. Count it as a keep,
        // marked, rather than spending a retry on it.
        entry.history.push({ op: 'keep', turn, why, by: 'steve', planning, as: 'unchanged_revise' });
        touched.add(id);
        applied.push({ op: 'keep', id, why, as: 'unchanged_revise' });
        continue;
      }
      entry.versions.push(version);
      entry.history.push({ op: 'revise', turn, why, by: 'steve', planning, v: version.v });
      touched.add(id);
      applied.push({ op: 'revise', id, v: version.v, text: version.text, ...(entry.type === 'plan' ? { kind: version.kind, cards: version.cards } : {}), why });
      continue;
    }

    const status = CLOSERS[kind];
    if (next.commander) {
      const outcome = kind === 'achieve' ? 'completed' : status;
      if (!why) { refuse(op, 'Explain why this entry ended.'); continue; }
      const objective = entry.type === 'plan' ? find(next, entry.parent) : null;
      const context = { turn, why, by: 'steve', planning, decision,
        evidence: outcome === 'completed' ? objective?.ending?.evidence ?? null : null };
      closeCommander(entry, outcome, context);
      touched.add(id);
      applied.push({ op: kind, id, why, ending: entry.ending });
      // Entries are created after their parents, so one pass closes descendants in order.
      const closed = new Set([id]);
      for (const child of active(next).filter(item => item.parent)) {
        if (!closed.has(child.parent)) continue;
        const reason = `Parent ${child.parent} ended.`;
        closeCommander(child, outcome === 'invalidated' ? 'invalidated' : 'abandoned',
          { turn, why: reason, by: 'cascade', planning, decision });
        closed.add(child.id);
        touched.add(child.id);
        applied.push({ op: child.status, id: child.id, why: reason, cascade: true, ending: child.ending });
      }
      continue;
    }
    entry.status = status;
    entry.closed_turn = turn;
    entry.history.push({ op: kind, turn, why, by: 'steve', planning });
    touched.add(id);
    applied.push({ op: kind, id, why });
    if (entry.type === 'goal') {
      // A closed goal takes its active plans with it. That's his op's consequence, recorded as such.
      for (const plan of active(next, 'plan').filter((p) => p.goal === entry.id)) {
        plan.status = status;
        plan.closed_turn = turn;
        plan.history.push({ op: kind, turn, why: `its goal ${entry.id} was ${status}`, by: 'cascade', planning });
        touched.add(plan.id);
        applied.push({ op: kind, id: plan.id, why: `its goal ${entry.id} was ${status}`, cascade: true });
      }
    }
  }

  // Any op on a plan answers its open flags.
  for (const flag of next.flags) {
    if (!flag.resolved_at && touched.has(flag.plan)) {
      flag.resolved_at = planning;
      flag.resolved_turn = turn;
      flag.resolved_by = applied.find((a) => a.id === flag.plan)?.op ?? null;
    }
  }
  return { ledger: next, applied, rejected };
}

/** Close a line when an observed permanent it explicitly requires leaves your battlefield. */
export function reconcileCommander(ledger, observation) {
  if (!ledger?.commander || !observation.left_battlefield.length) return [];
  const invalidated = [];
  for (const plan of active(ledger, 'plan')) {
    const lost = current(plan).requires?.filter(card => observation.left_battlefield.includes(card.id)) ?? [];
    if (!lost.length) continue;
    const evidence = [{
      source: 'snapshot_difference', observation: observation.observation, revision: observation.revision,
      before: observation.previous_snapshot_id, after: observation.snapshot_id, causality: observation.causality, cards: lost,
    }];
    const why = `Required permanent no longer under your control on the battlefield: ${lost.map(card => card.name).join(', ')}.`;
    for (const entry of [plan, ...active(ledger, 'task').filter(task => task.parent === plan.id)]) {
      closeCommander(entry, 'invalidated', { turn: observation.turn, by: 'engine', why, evidence });
      invalidated.push({ id: entry.id, type: entry.type, text: current(entry).text, ...entry.ending });
    }
  }
  return invalidated;
}

/** Record only facts visible in the supplied snapshot or new XMage history. */
export function observeCommander(ledger, { board, history = '', turn, decision, observation, revision }) {
  if (!ledger?.commander) return [];
  const player = board?.find(seat => seat.is_you);
  if (!player) return [];
  const found = [];
  for (const entry of active(ledger).filter(item => ['objective', 'task'].includes(item.type))) {
    const version = current(entry);
    const evidence = version.criteria.map(rule => {
      if (rule.kind === 'cast') {
        const expected = `${player.name} cast ${rule.name}`;
        const line = history.split('\n').map(text => text.trim().replace(/^-\s*/u, ''))
          .find(text => text === expected);
        return line ? { source: 'engine_history', decision, line } : null;
      }
      const matching = (player.battlefield ?? []).filter(card => {
        if (rule.exclude && words(card.name).toLowerCase() === rule.exclude.toLowerCase()) return false;
        if (rule.untapped && card.tapped !== false) return false;
        if (rule.name) return words(card.name).toLowerCase() === rule.name.toLowerCase();
        // A printed type is insufficient to verify what the object is on the battlefield.
        const typeLine = words(card.type_line);
        if (!typeLine && rule.type?.toLowerCase() === 'creature') return card.power != null && card.toughness != null;
        if (!typeLine && rule.type?.toLowerCase() === 'land') return card.is_land === true;
        const part = typeLine.split(/\s+[—–-]\s+/u)[rule.subtype ? 1 : 0];
        return Boolean(part?.toLowerCase().split(/\s+/u).includes((rule.type ?? rule.subtype).toLowerCase()));
      });
      if (matching.length < rule.count) return null;
      return { source: 'visible_board', decision, ...(observation && { observation, revision }),
        criterion: rule, cards: matching.map(card => ({ id: card.id, name: card.name })) };
    });
    // Preserve a cast across later snapshots, while control conditions must hold in the same snapshot.
    entry.observed ??= {};
    evidence.forEach((item, i) => {
      if (version.criteria[i].kind === 'cast' && item) entry.observed[`${version.v}:${i}`] = item;
      if (version.criteria[i].kind === 'cast' && !item) evidence[i] = entry.observed[`${version.v}:${i}`] ?? null;
    });
    if (!evidence.every(Boolean)) continue;
    closeCommander(entry, 'completed', { turn, decision, by: 'engine', why: 'The recorded evidence meets the criteria.', evidence });
    found.push({ id: entry.id, type: entry.type, text: version.text, ...entry.ending });
  }
  return found;
}

export function finishCommanderGoal(ledger, { winner, turn, decision, endReason }) {
  if (!ledger?.commander || !['steve', 'opponent', 'draw'].includes(winner)) return;
  closeCommander(find(ledger, 'goal1'), winner === 'steve' ? 'completed' : 'failed',
    { turn, decision, by: 'engine', why: 'The recorded match ended.', evidence: [{ source: 'game_result', winner, end_reason: endReason }] });
}

/** Raise a flag for each tracked card that has left his hand and battlefield. Mutates. */
export function raiseFlags(ledger, board, { turn = null, decision = null } = {}) {
  const { cards, me } = myCards(board);
  if (!me) return [];
  const raised = [];
  for (const plan of active(ledger, ledger.commander ? 'policy' : 'plan')) {
    for (const card of current(plan).cards || []) {
      if (cards[card.id]) continue;
      if (ledger.flags.some((f) => f.plan === plan.id && f.card === card.id && !f.resolved_at)) continue;
      if (ledger.flags.some((f) => f.plan === plan.id && f.card === card.id && f.version === current(plan).v)) continue;
      const where = (me.graveyard || []).some((c) => c.name === card.name) ? 'is in your graveyard'
        : (me.exile || []).some((c) => c.name === card.name) ? 'is in exile' : 'has left your hand and battlefield';
      const flag = { id: `flag${ledger.nextFlag++}`, plan: plan.id, version: current(plan).v, card: card.id, name: card.name, where,
        raised_turn: turn, raised_at_decision: decision, resolved_at: null };
      ledger.flags.push(flag);
      raised.push(flag);
    }
  }
  return raised;
}

const cardList = (cards) => (cards || []).map((c) => `${c.id} ${c.name}`).join(', ');

/** The active ledger only: latest version of each active goal and plan, and unanswered flags.
 * The full history stays in plans.jsonl, so the prompt stays the same size all game. */
export function renderLedger(ledger) {
  if (ledger.commander) {
    const lines = ['Goal, strategy, objectives, plans, tasks and policies:'];
    const open = active(ledger);
    const parents = new Set(open.map(entry => entry.parent));
    for (const entry of ledger.entries.filter(item => item.status === 'active' || parents.has(item.id))) {
      const v = current(entry);
      const scope = entry.parent ? ` for ${entry.parent}` : '';
      const cards = v.cards?.length ? ` [${v.kind}: ${cardList(v.cards)}]` : '';
      const criteria = v.criteria?.length ? ` | confirm ${JSON.stringify(v.criteria)}` : '';
      const after = v.after?.length && entry.status === 'active' ? ` | after ${v.after.join(', ')}` : '';
      lines.push(`  ${entry.id}${scope}${cards}: ${v.text}${entry.status === 'active' ? criteria : ` [${entry.status}]`}${after}`);
    }
    for (const f of openFlags(ledger)) lines.push(`  Flag ${f.plan}: ${f.card} ${f.name} ${f.where}.`);
    return lines.join('\n');
  }
  const goals = active(ledger, 'goal');
  if (!goals.length) return 'Your goals and plans: none yet.';
  const lines = ['Your goals and plans:'];
  for (const goal of goals) {
    lines.push(`  ${goal.id}: ${current(goal).text}`);
    for (const plan of active(ledger, 'plan').filter((p) => p.goal === goal.id)) {
      const v = current(plan);
      lines.push(`    ${plan.id} [${v.kind}${v.cards.length ? ` ${cardList(v.cards)}` : ''}]: ${v.text}`);
    }
  }
  const open = openFlags(ledger);
  if (open.length) {
    lines.push('Flags:');
    for (const f of open) lines.push(`  ${f.plan}: ${f.card} ${f.name} ${f.where}.`);
  }
  return lines.join('\n');
}

export function openFlags(ledger) {
  return ledger.flags.filter((f) => !f.resolved_at && find(ledger, f.plan)?.status === 'active');
}

/** The user message for a planning call. */
export function renderPlanning({ ledger, boardText, recent, turn }) {
  // turn is XMage's round; its history counts each player's turn (see whenLine in decide.mjs).
  const out = [ledger.commander ? `Round ${turn ?? '?'}: update your approach for the current board.`
    : `Round ${turn ?? '?'}: your turn is starting. Update your goals and plans.`, '', boardText || 'Board: unknown.'];
  if (recent?.trim()) out.push('', 'Since your last planning (each player\'s turn counts: round N is turns 2N-1 and 2N):', recent.trim());
  out.push('', renderLedger(ledger));
  const open = openFlags(ledger);
  if (open.length) out.push(ledger.commander ? 'Answer each flagged entry with an operation.'
    : 'Answer each flagged plan with any op (keep, revise, achieve, abandon or invalidate).');
  out.push('', ledger.commander ? `Next free ids: ${Object.entries(ledger.next).map(([type, n]) => type + n).join(', ')}.`
    : `New ids, in order: goal${ledger.next.goal}, goal${ledger.next.goal + 1}...; plan${ledger.next.plan}, plan${ledger.next.plan + 1}...`);
  out.push('Reply with one JSON object: {"ops": [...]}. An empty list keeps everything as it is.');
  return out.join('\n');
}

// ---- adherence -------------------------------------------------------------------------------

const PLAY = new Set(['cast', 'land', 'activate']);

function moveUses(p, move) {
  const args = move?.args || {};
  const choices = p.choices || [];
  const used = new Set();
  const attackers = choices.filter((c) => c.choice_type === 'attacker').map((c) => String(c.id));
  if (args.attackers === 'all' || args.choice === 'all') attackers.forEach((id) => used.add(id));
  else if (args.attackers) String(args.attackers).split(',').forEach((id) => used.add(id.trim()));
  if (args.blockers) String(args.blockers).split(',').forEach((pair) => used.add(pair.split(':')[0].trim()));
  if (args.choice && choices.some((c) => String(c.id) === String(args.choice) && PLAY.has(c.action))) used.add(String(args.choice));
  return used;
}

/**
 * How one of Steve's moves sits with each active plan that names cards:
 *   consistent   the move carries the plan out (or, for hold and protect, keeps to it when it could have broken it)
 *   contradicts  the move goes against a plan he hasn't revised or dropped
 *   unrelated    the plan's cards weren't in play at this decision
 * Open plans are never judged here; only his "serves" claims speak for them.
 */
export function checkAdherence(ledger, p, move) {
  const choices = p.choices || [];
  const used = moveUses(p, move);
  const passed = move?.verb === 'mtg_pass' || (!used.size && String(move?.args?.choice ?? '').toLowerCase() === 'no');
  const attackDecision = choices.some((c) => c.choice_type === 'attacker');
  const blockDecision = choices.some((c) => c.choice_type === 'blocker');
  const verdicts = [];
  for (const plan of active(ledger, ledger.commander ? 'policy' : 'plan')) {
    const v = current(plan);
    if (v.kind === 'open' || !v.cards?.length) continue;
    const ids = v.cards.map((c) => c.id);
    const hit = ids.filter((id) => used.has(id));
    let offered;
    if (v.kind === 'protect') offered = ids.filter((id) => choices.some((c) => String(c.id) === id && (c.choice_type === 'attacker' || c.choice_type === 'blocker')));
    else if (v.kind === 'hold') offered = ids.filter((id) => choices.some((c) => String(c.id) === id && PLAY.has(c.action)));
    else offered = ids.filter((id) => choices.some((c) => String(c.id) === id && (PLAY.has(c.action) || c.choice_type === 'attacker')));
    let verdict = 'unrelated';
    if (v.kind === 'hold') verdict = hit.length ? 'contradicts' : offered.length ? 'consistent' : 'unrelated';
    else if (v.kind === 'protect') verdict = hit.length ? 'contradicts' : offered.length && (attackDecision || blockDecision) ? 'consistent' : 'unrelated';
    else if (hit.length) verdict = 'consistent';
    else if (offered.length && (passed || attackDecision)) verdict = 'contradicts';
    verdicts.push({ plan: plan.id, v: v.v, kind: v.kind, verdict, cards: hit.length ? hit : offered });
  }
  return verdicts;
}

/** His claim about which plan a move serves, checked against the ledger and the verdicts. */
export function checkServes(ledger, serves, verdicts) {
  if (serves == null || String(serves).trim() === '') return { serves: null, serves_valid: null, claim_mismatch: false };
  const claim = String(serves).trim();
  if (claim.toLowerCase() === 'none') return { serves: 'none', serves_valid: true, claim_mismatch: false };
  const plan = find(ledger, claim);
  const valid = Boolean(plan && (plan.type === 'plan' || (ledger.commander && plan.type === 'task')) && plan.status === 'active');
  // Claiming to serve a plan while going against one (that one or another) is a mismatch.
  const claim_mismatch = valid && verdicts.some((v) => v.verdict === 'contradicts');
  return { serves: claim, serves_valid: valid, claim_mismatch };
}

/** Estimated tokens, the same way the loop estimates them elsewhere. */
export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
