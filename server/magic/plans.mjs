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
export const STATUSES = ['active', 'achieved', 'abandoned', 'invalidated'];
const CLOSERS = { achieve: 'achieved', abandon: 'abandoned', invalidate: 'invalidated' };
const OPS = ['establish', 'keep', 'revise', ...Object.keys(CLOSERS)];
const ENTRY_ID = /^(goal|plan)[1-9][0-9]*$/u;
const CARD_ID = /^p[0-9]+$/u;

export function createLedger() {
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
  if (t.length > LIMITS.text) return `the ${what} text is ${t.length} characters; keep it under 120`;
  return null;
}

/**
 * Apply one planning answer's operations in order, to a copy. Returns the new ledger and what
 * was applied and refused; the caller decides whether to keep it. Each op stands alone: a
 * refused op doesn't stop the rest.
 */
export function applyOps(ledger, ops, { turn = null, board = null, planning = null } = {}) {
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
      if (entry.type === 'plan') {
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
      const same = version.text === before.text && JSON.stringify(version.cards ?? null) === JSON.stringify(before.cards ?? null) && version.kind === before.kind;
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

/** Raise a flag for each card of an active plan that has left his hand and battlefield. Mutates. */
export function raiseFlags(ledger, board, { turn = null, decision = null } = {}) {
  const { cards, me } = myCards(board);
  if (!me) return [];
  const raised = [];
  for (const plan of active(ledger, 'plan')) {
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
  const out = [`Round ${turn ?? '?'}: your turn is starting. Update your goals and plans.`, '', boardText || 'Board: unknown.'];
  if (recent?.trim()) out.push('', 'Since your last planning (each player\'s turn counts: round N is turns 2N-1 and 2N):', recent.trim());
  out.push('', renderLedger(ledger));
  const open = openFlags(ledger);
  if (open.length) out.push(`Answer each flagged plan with any op (keep, revise, achieve, abandon or invalidate).`);
  out.push('', `New ids, in order: goal${ledger.next.goal}, goal${ledger.next.goal + 1}...; plan${ledger.next.plan}, plan${ledger.next.plan + 1}...`);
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
  for (const plan of active(ledger, 'plan')) {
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
  const valid = Boolean(plan && plan.type === 'plan' && plan.status === 'active');
  // Claiming to serve a plan while going against one (that one or another) is a mismatch.
  const claim_mismatch = valid && verdicts.some((v) => v.verdict === 'contradicts');
  return { serves: claim, serves_valid: valid, claim_mismatch };
}

/** Estimated tokens, the same way the loop estimates them elsewhere. */
export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
