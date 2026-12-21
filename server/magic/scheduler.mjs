// The task scheduler, shadow mode (Brad, 2026-12-15). At each decision it reads Steve's active tasks against what
// XMage offers right now and sorts them: ready (a legal choice advances it, named by id), blocked (with a plain
// reason), pursuing (an outcome the board hasn't reached, with nothing to do toward it this instant). It establishes
// feasibility only: it never forbids a pass and never says what he should do. "The scheduler establishes feasibility.
// Steve exercises judgment." In shadow mode the result is recorded on the decision row and shown in Mind & Scoring;
// nothing reaches his prompt. Readiness comes from XMage's own legal list, so it can't call legal a move XMage refused.

import { cardByName, loadCatalog } from './catalog.mjs';
import { isLandCard } from './decide.mjs';
import { castChoice, checkPayment, hasPayment, planFromSources } from './mana-payment.mjs';
import { evaluateMechanicalConstraint, countersMet, permanentCounters, zoneCount, zoneMet } from './plans.mjs';
import { aetherVialStatus, cardManaValue, isCreatureCard } from './static-facts.mjs';

export const SCHEDULER_MODES = ['off', 'shadow'];
export const POLICY_MODES = ['shadow', 'filtered']; // 'enforced' reserved for Warden integration
export const KNOWLEDGE_ROUTING_MODES = ['both', 'planner_only'];
export const WIRESTEVE_VERSION = 'wiresteve-v1';

const norm = s => String(s ?? '').trim().toLowerCase();

/** Mana value of a cost like {2}{G}{G}; X counts as 0. */
export function manaValue(cost) {
  let total = 0;
  for (const [, sym] of String(cost ?? '').matchAll(/\{([^}]+)\}/gu)) {
    if (/^\d+$/u.test(sym)) total += Number(sym);
    else if (!/^[XYZ]$/iu.test(sym)) total += 1;
  }
  return total;
}

/** The legal choices that cast this card: a cast, or the command-zone "Cast X" ability XMage offers commanders as. */
function castChoices(choices, name) {
  const want = norm(name);
  return choices.filter(c => (c.action === 'cast' && norm(c.name) === want) ||
    (c.playable_abilities ?? []).some(a => norm(a) === `cast ${want}`)).map(c => c.id);
}

/**
 * Does an offered ability (XMage's playable_abilities text, sometimes cut with "...") start with the task's ability?
 * "-1" must not match "-10:", so the prefix has to end at a non-alphanumeric character (environment 34).
 */
export function abilityMatches(offered, wanted) {
  const a = norm(offered).replace(/\.\.\.$/u, '');
  const w = norm(wanted);
  if (!a || !w) return false;
  if (a.startsWith(w)) return !/[a-z0-9]/u.test(a.charAt(w.length));
  return String(offered).trim().endsWith('...') && w.startsWith(a);
}

/**
 * Readiness of a task that uses an ability (environment 34): ready only when that exact ability, on that exact
 * permanent, is among the options now. Reasons say only what the record shows.
 */
function usesStatus(uses, choices, battlefield, usedAt, { controllerSeat = null, criteria = [] } = {}) {
  const name = norm(uses.card);
  const copies = battlefield.filter(c => norm(c.name) === name && (!uses.id || String(c.id) === String(uses.id)));
  const offered = choices.filter(c => c.action === 'activate' && norm(c.name) === name && (!uses.id || String(c.id) === String(uses.id)));
  const matching = offered.filter(c => (c.playable_abilities ?? []).some(a => abilityMatches(a, uses.ability)));
  const label = `${uses.card}${uses.id ? ` (${uses.id})` : ''}`;
  if (matching.length) {
    // Aether Vial feasibility check (structured references only; never parses task text or blocks legal XMage actions).
    const vialCard = copies.length === 1 ? copies[0] : copies.find(c => matching.some(m => String(m.id) === String(c.id)));
    const vial = vialCard ? aetherVialStatus(vialCard, controllerSeat) : null;
    if (vial && vial.known) {
      const refs = (Array.isArray(criteria) ? criteria : []).filter(r => r?.kind === 'control' && r.player !== 'opponent' && r.name && !r.max);
      const hand = Array.isArray(controllerSeat?.hand) ? controllerSeat.hand : [];
      for (const ref of refs) {
        if (!isCreatureCard(ref)) continue;
        const found = hand.filter(c => (ref.instance ? String(c.id) === String(ref.instance) : norm(c.name) === norm(ref.name)));
        if (!found.length) {
          return {
            status: 'blocked',
            reason: `${label} has ${vial.charge} charge counter${vial.charge === 1 ? '' : 's'}, and ${ref.name}${ref.instance ? ` (${ref.instance})` : ''} is not in your hand`,
          };
        }
        const mvs = found.map(cardManaValue).filter(v => v !== null);
        if (mvs.length && mvs.every(mv => mv !== vial.charge)) {
          return {
            status: 'blocked',
            reason: `${label} has ${vial.charge} charge counter${vial.charge === 1 ? '' : 's'}, so it can't put ${ref.name} (MV ${mvs[0]}) into play`,
          };
        }
      }
      if (!refs.length && vial.matches !== null && vial.matches.length === 0 && !vial.unknownMv) {
        return {
          status: 'blocked',
          reason: `${label} has ${vial.charge} charge counter${vial.charge === 1 ? '' : 's'}, and you have no MV ${vial.charge} creature in hand`,
        };
      }
    }
    return { status: 'ready', choices: matching.map(c => String(c.id)), ...(matching.length > 1 && !uses.id && { unbound: true }) };
  }
  if (!copies.length) return { status: 'blocked', reason: uses.id ? `${label} is not on your battlefield now` : `${uses.card} isn't on your battlefield` };
  if (offered.length && offered.every(c => !(c.playable_abilities ?? []).length)) {
    return { status: 'blocked', reason: `${label} is offered, but XMage didn't say which abilities, so ${uses.ability} can't be confirmed` };
  }
  const used = usedAt?.(uses);
  return { status: 'blocked', reason: `${label}'s ${uses.ability} isn't offered now${used != null ? ` (you used it at #${used} this turn)` : ''}` };
}

function controlMet(rule, battlefield, board = []) {
  const cards = rule.player === 'opponent' ? board.filter(seat => seat && !seat.is_you).flatMap(seat => seat.battlefield ?? []) : battlefield;
  const count = cards.filter(card => {
    if (rule.exclude && norm(card.name) === norm(rule.exclude)) return false;
    if (rule.untapped && card.tapped !== false) return false;
    if (rule.name) return norm(card.name) === norm(rule.name);
    const type = norm(rule.type ?? rule.subtype);
    if (!card.type_line) return type === 'creature' ? card.power != null : type === 'land' ? isLandCard(card) : false;
    return norm(card.type_line).split(/[\s—–-]+/u).includes(type);
  }).length;
  return rule.max != null ? count <= rule.max : count >= rule.count;
}

/** Why a cast isn't offered now, from what he can see. */
function castBlocker(name, me, untapped) {
  const want = norm(name);
  const inHand = (me?.hand ?? []).find(c => norm(c.name) === want);
  const inCommand = (me?.commanders ?? []).some(c => norm(typeof c === 'string' ? c : c?.name) === want);
  if (!inHand && !inCommand) {
    if ((me?.battlefield ?? []).some(c => norm(c.name) === want)) return 'already on the battlefield';
    return 'not in hand';
  }
  const cost = inHand?.mana_cost ? manaValue(inHand.mana_cost) : null;
  if (cost != null && cost > untapped) return `needs ${cost} mana, ${untapped} untapped land${untapped === 1 ? '' : 's'}`;
  return 'not castable at this moment (timing, stack or colors)';
}

/**
 * Determine whether a task's temporal window has closed given the current decision `context` string.
 * Returns { closed: boolean, phase: string }.
 */
export function windowStatus(window, context = '') {
  if (!window) return { closed: false, phase: '' };
  const ctx = String(context || '').toLowerCase();
  if (!ctx) return { closed: false, phase: '' };
  const afterPrecombat = /\b(?:begin combat|declare attackers|declare blockers|combat damage|end combat|postcombat|end step|cleanup)\b/u.test(ctx);
  const afterBlockers = /\b(?:declare blockers|combat damage|end combat|postcombat|end step|cleanup)\b/u.test(ctx);
  const afterCombat = /\b(?:postcombat|end step|cleanup)\b/u.test(ctx);
  const afterPostcombat = /\b(?:end step|cleanup)\b/u.test(ctx);
  const phase = String(context || '').replace(/^T\d+\s+/u, '').replace(/\s*\([^)]*\).*$/u, '').trim();
  const closed = (window === 'precombat' && afterPrecombat)
    || (window === 'before_blockers' && afterBlockers)
    || (window === 'combat' && afterCombat)
    || (window === 'postcombat' && afterPostcombat);
  return { closed, phase };
}

/**
 * Sort the active tasks at one decision. `p` is XMage's pending decision (choices, board). Returns null when there is
 * no Commander ledger or nothing is on offer to act with (a pass-only stop).
 */
export function scheduleTasks(ledger, p, { inProgress = null, usedAt = null } = {}) {
  if (!ledger?.commander) return null;
  const tasks = ledger.entries.filter(e => e.type === 'task' && e.status === 'active');
  if (!tasks.length) return { tasks: [], ready: 0, blocked: 0, pursuing: 0 };
  const choices = (p?.choices ?? []).filter(c => c?.id);
  const me = (p?.board ?? []).find(s => s.is_you) ?? null;
  const battlefield = me?.battlefield ?? [];
  // XMage leaves is_land and tapped:false off battlefield lands, so this counts them the way MANA AVAILABLE does.
  const untapped = battlefield.filter(c => isLandCard(c) && !c.tapped).length;
  const byId = new Map((ledger.entries ?? []).map(e => [e.id, e]));
  const out = tasks.map(task => {
    const v = task.versions.at(-1);
    const base = { id: task.id, text: v.text, plan: task.parent };
    const win = windowStatus(v.window, p?.context);
    if (win.closed) {
      return { ...base, status: 'missed_window', window: v.window, reason: `window "${v.window}" closed${win.phase ? ` (${win.phase})` : ''}` };
    }
    const unmet = (v.after ?? []).filter(id => byId.get(id)?.status !== 'completed');
    if (unmet.length) {
      // What casting it now would be: a move the plan put after another task (a dependency violation, environment 33).
      const early = [...new Set((v.criteria ?? []).filter(r => r.kind === 'cast' || (r.kind === 'control' && r.name && r.player !== 'opponent' && r.max == null))
        .flatMap(r => castChoices(choices, r.name)))];
      const reasons = unmet.map(id => {
        const dep = byId.get(id);
        return dep?.status === 'active' ? `waiting on ${id}` : `prerequisite ${id} did not complete (${dep?.status ?? 'missing'})`;
      });
      return { ...base, status: 'blocked', reason: reasons.join('; '), after: unmet, ...(early.length && { early }) };
    }
    // An open execution attempt (environment 34): the task is in progress until the attempt has a result.
    const open = inProgress?.get(task.id);
    if (open) return { ...base, status: 'in_progress', attempt: open.id, reason: open.phase };
    if (v.uses) return { ...base, uses: v.uses, ...usesStatus(v.uses, choices, battlefield, usedAt, { controllerSeat: me, criteria: v.criteria }) };
    const ids = new Set();
    const reasons = [];
    let pursuing = false;
    for (const rule of v.criteria ?? []) {
      if (rule.kind === 'cast') {
        if (task.observed && Object.keys(task.observed).some(k => k.startsWith(`${v.v}:`))) continue;
        const legal = castChoices(choices, rule.name);
        if (legal.length) legal.forEach(id => ids.add(id));
        else reasons.push(`${rule.name}: ${castBlocker(rule.name, me, untapped)}`);
        continue;
      }
      if (rule.kind === 'life') {
        // A life total is an outcome he works toward (environment 38); no single choice is "the" task action.
        const seat = rule.player === 'opponent' ? (p?.board ?? []).find(s => !s.is_you) : me;
        const life = Number(seat?.life);
        if (!(Number.isFinite(life) && (rule.max != null ? life <= rule.max : life >= rule.min))) pursuing = true;
        continue;
      }
      if (rule.kind === 'zone_count') {
        // A zone count is an outcome too (environment 46): no single choice is the task action.
        const seen = zoneCount(rule, p?.board ?? []);
        if (!seen || !zoneMet(rule, seen.count)) pursuing = true;
        continue;
      }
      if (rule.kind === 'counters') {
        const seen = permanentCounters(rule, p?.board ?? []);
        if (!seen || !countersMet(rule, seen.count)) pursuing = true;
        continue;
      }
      if (controlMet(rule, battlefield, p?.board ?? [])) continue;
      // "Control Huntmaster": casting Huntmaster advances it. A type or count is an outcome he works toward, and so is
      // "the opponent controls at most 0 of them" (removal, which no cast of that name serves).
      const legal = rule.name && rule.player !== 'opponent' && rule.max == null ? castChoices(choices, rule.name) : [];
      if (legal.length) legal.forEach(id => ids.add(id));
      else pursuing = true;
    }
    if (ids.size) return { ...base, status: 'ready', choices: [...ids] };
    if (reasons.length) return { ...base, status: 'blocked', reason: reasons.join('; ') };
    return { ...base, status: 'pursuing', reason: pursuing ? 'the board has not reached it yet' : 'criteria look met; awaiting the engine' };
  });
  const count = s => out.filter(t => t.status === s).length;
  return { tasks: out, ready: count('ready'), blocked: count('blocked'), pursuing: count('pursuing'), in_progress: count('in_progress') };
}

export const DEFER_REASONS = ['threat', 'better', 'save', 'changed', 'survival'];

/** His optional "defer" field, normalized: one of DEFER_REASONS, or null. */
export function deferReason(value) {
  const v = norm(value);
  return DEFER_REASONS.includes(v) ? v : null;
}

/**
 * What his move did with the schedule: took a ready task, deferred them (his call, not a fault), or neither. A deferral
 * carries his optional reason (environment 33). Taking a task that waits on another is a dependency violation.
 */
export function scheduleOutcome(schedule, move, serves = null, defer = null) {
  if (!schedule?.tasks?.length) return null;
  const ready = schedule.tasks.filter(t => t.status === 'ready');
  const choice = move?.verb === 'mtg_pass' ? null : move?.args?.choice != null ? String(move.args.choice) : null;
  const early = choice ? schedule.tasks.find(t => t.status === 'blocked' && t.early?.includes(choice)) ?? null : null;
  const violation = early ? { dependency_violation: early.id } : {};
  const took = choice ? ready.find(t => t.choices.includes(choice)) ?? null : null;
  if (took) return { kind: 'took_ready', task: took.id, deferred: ready.filter(t => t !== took).map(t => t.id), ...violation };
  if (!ready.length) return { kind: 'none_ready', task: null, deferred: [], ...violation };
  const reason = deferReason(defer);
  return { kind: move?.verb === 'mtg_choose' ? 'other_move' : 'passed', task: null, deferred: ready.map(t => t.id),
    ...(reason && { defer: reason }), ...(defer != null && !reason && { defer_raw: String(defer).slice(0, 60) }), ...(serves && { serves }), ...violation };
}

const DEFER_WORDS = { threat: 'an immediate threat', better: 'a better opportunity', save: 'preserving resources', changed: 'circumstances changed', survival: 'it would weaken your defence while you are in danger' };

/**
 * The TASK TRACKER block (environment 33): where each of his tasks stands at this decision, from the scheduler that ran
 * in shadow since 2026-12-15 without him seeing it. Every ready task is listed in plan order, which is not a priority.
 * A ready task whose card a matching policy covers says so: readiness never overrides a policy or the Warden. Done
 * tasks are the ones the game's own evidence completed, never the ones he chose an action for.
 */
export function trackerLines(schedule, ledger, policyTrace = null, attemptNotes = []) {
  if (!schedule?.tasks) return [];
  const byId = new Map((ledger?.entries ?? []).map(e => [e.id, e]));
  const policies = (policyTrace?.entries ?? []).filter(e => e.outcome === 'MATCH');
  const lines = [];
  const ready = schedule.tasks.filter(t => t.status === 'ready');
  for (const t of ready) {
    const deps = (byId.get(t.id)?.versions?.at(-1)?.after ?? []);
    const depText = deps.map(d => `${d} ${byId.get(d)?.status === 'completed' ? '✓' : `(${byId.get(d)?.status ?? 'closed'})`}`);
    const how = t.uses ? ` [${t.uses.card}${t.uses.id ? ` ${t.uses.id}` : ''}: ${t.uses.ability}]` : '';
    lines.push(`▶ ready: ${t.id} ${t.text}${how} → ${t.choices.map(id => `"${id}"`).join(' or ')}${t.unbound ? ' (no ID given, so either copy)' : ''}${deps.length ? ` (after ${depText.join(', ')})` : ''}`);
    for (const pol of policies) {
      const ids = new Set([...(pol.cards ?? []).map(c => String(c.id)), ...(pol.scope?.cards ?? []).map(String)]);
      if (!t.choices.some(id => ids.has(String(id)))) continue;
      lines.push(`   ⚠ ${pol.id} (${pol.strength ?? pol.authority} ${pol.kind}) covers this card: "${pol.text}". The policy still governs; a ready task doesn't override it.`);
    }
  }
  for (const t of schedule.tasks.filter(t => t.status === 'in_progress')) lines.push(`⏳ in progress: ${t.id} ${t.text} — ${t.reason}`);
  lines.push(...attemptNotes);
  for (const t of schedule.tasks.filter(t => t.status === 'missed_window')) lines.push(`⏰ missed window: ${t.id} ${t.text} — ${t.reason}`);
  for (const t of schedule.tasks.filter(t => t.status === 'blocked')) lines.push(`⏸ blocked: ${t.id} ${t.text} — ${t.reason}`);
  for (const t of schedule.tasks.filter(t => t.status === 'pursuing')) lines.push(`… pursuing: ${t.id} ${t.text} — ${t.reason}`);
  const done = (ledger?.entries ?? []).filter(e => e.type === 'task' && e.status === 'completed' && e.ending?.verification === 'confirmed').slice(-3);
  for (const e of done) {
    const proof = e.ending.evidence?.[0]?.line;
    lines.push(`✓ done: ${e.id} ${e.versions.at(-1).text}${proof ? ` (the game shows: ${proof})` : ''}`);
  }
  if (!lines.length) return [];
  lines.push(ready.length > 1 ? `${ready.length} tasks are ready; they are listed in plan order, not by priority. Pick by the board.`
    : ready.length ? 'A ready task is an option, not an order: answer the board first.' : 'No task can be acted on right now.');
  if (ready.length) lines.push(`If you choose something else while a task is ready, you may add "defer": "threat", "better", "save" or "changed" (${Object.values(DEFER_WORDS).join(', ')}).`);
  return lines;
}

/**
 * The game's task numbers (environment 33). Uptake is not a score to push to 100%: a justified deferral is good play.
 * `rows` are the decision rows; `ledger` is the final ledger.
 */
export function taskMetrics(rows = [], ledger = null) {
  const scheduled = rows.filter(r => r.schedule?.outcome);
  const withReady = scheduled.filter(r => r.schedule.outcome.kind !== 'none_ready');
  const deferrals = withReady.filter(r => r.schedule.outcome.kind !== 'took_ready');
  const reasons = {};
  for (const r of deferrals) if (r.schedule.outcome.defer) reasons[r.schedule.outcome.defer] = (reasons[r.schedule.outcome.defer] ?? 0) + 1;
  const tasks = (ledger?.entries ?? []).filter(e => e.type === 'task');
  const count = f => tasks.filter(f).length;
  const asked = rows.filter(r => r.decided_by === 'steve' && r.schedule);
  const servesTask = asked.filter(r => /^task\d+$/u.test(String(r.serves ?? r.attempts?.at(-1)?.parsed?.serves ?? ''))).length;
  return {
    ready_decisions: withReady.length,
    took_ready: withReady.length - deferrals.length,
    deferred: deferrals.length,
    deferred_with_reason: deferrals.filter(r => r.schedule.outcome.defer).length,
    defer_reasons: reasons,
    dependency_violations: scheduled.filter(r => r.schedule.outcome.dependency_violation).length,
    created: tasks.length,
    completed_verified: count(e => e.status === 'completed' && e.ending?.verification === 'confirmed'),
    completed_with_plan: count(e => e.status === 'completed' && e.ending?.verification !== 'confirmed'),
    abandoned_by_steve: count(e => ['abandoned', 'invalidated'].includes(e.status) && e.ending?.by === 'steve'),
    closed_otherwise: count(e => ['abandoned', 'invalidated'].includes(e.status) && e.ending?.by !== 'steve'),
    still_active: count(e => e.status === 'active'),
    decisions_with_tasks: asked.length,
    serves_a_task: servesTask,
  };
}

// ---- WireSteve: tri-state policy resolution & independent exception verification ----

const numOrNull = v => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Authoritatively infer decision type(s) from XMage's decision payload.
 * Returns null (UNKNOWN) if the payload lacks action_type, response_type, choices, and message.
 */
export function observeDecisionTypes(p) {
  if (!p || typeof p !== 'object') return null;
  const at = norm(p.action_type);
  const rt = norm(p.response_type);
  const msg = norm(p.message);
  const choices = Array.isArray(p.choices) ? p.choices : null;
  if (!at && !rt && !msg && (!choices || !choices.length)) return null;

  const matched = new Set();
  if (at === 'game_mulligan' || msg.includes('mulligan')) matched.add('mulligan');
  if (at === 'game_declare_attackers' || msg.includes('select attackers') || choices?.some(c => c?.choice_type === 'attacker')) {
    matched.add('declare_attackers');
    matched.add('combat');
  }
  if (at === 'game_declare_blockers' || msg.includes('select blockers') || choices?.some(c => c?.choice_type === 'blocker')) {
    matched.add('declare_blockers');
    matched.add('combat');
  }
  if (at.includes('combat')) matched.add('combat');
  const isDiscard = msg.includes('select a card to discard') || msg.includes('choose a card to discard') || msg.includes('discard down to');
  const isStartingPlayer = msg.includes('select a starting player');
  if (isDiscard) {
    matched.add('discard');
    matched.add('choice');
  } else if (isStartingPlayer) {
    matched.add('choice');
  } else if (at === 'game_target' || at === 'game_choose_target' || msg.includes('target')) {
    matched.add('target');
    matched.add('choice');
  }
  if (at.includes('mana') || msg.includes('pay mana') || msg.includes('choose mana') || msg.includes('add mana')) {
    matched.add('mana');
  }
  if (rt === 'boolean' || at === 'game_ask') {
    matched.add('boolean');
    matched.add('choice');
  }
  if (rt === 'multi_amount' || at.includes('amount') || at.includes('x_value')) {
    matched.add('multi_amount');
    matched.add('choice');
  }
  if (at === 'game_choose_choice' || rt === 'choice') matched.add('choice');
  if (!matched.size) {
    if (at === 'game_select' || rt === 'select' || msg.includes('play spells') || choices?.some(c => ['cast', 'land', 'activate'].includes(c?.action))) {
      matched.add('priority');
    } else if (at || rt || msg) {
      matched.add('choice');
    } else {
      return null;
    }
  }
  return [...matched];
}

/**
 * Authoritatively infer phase/step tokens from snapshot/decision fields.
 * Returns null (UNKNOWN) when neither phase, step, nor context carries phase information.
 */
export function observePhases(p, situationCurrent = null) {
  const rawParts = [
    p?.phase, p?.step, situationCurrent?.phase, situationCurrent?.step,
  ].filter(v => typeof v === 'string' && v.trim());
  const ctx = typeof p?.context === 'string' ? p.context : '';
  const ctxMatch = /^T\d+\s+([^()]+?)(?:\s*\(|$)/u.exec(ctx.trim());
  if (ctxMatch?.[1]?.trim()) rawParts.push(ctxMatch[1].trim());
  if (!rawParts.length) return null;

  const joined = rawParts.join(' / ').toLowerCase();
  const tokens = new Set();
  if (joined.includes('upkeep')) { tokens.add('upkeep'); tokens.add('beginning'); }
  if (joined.includes('draw')) { tokens.add('draw'); tokens.add('beginning'); }
  if (joined.includes('beginning')) tokens.add('beginning');
  if (joined.includes('precombat') && joined.includes('main')) tokens.add('precombat_main');
  if (joined.includes('postcombat') && joined.includes('main')) tokens.add('postcombat_main');
  if (joined.includes('declare attackers') || joined.includes('declare_attackers')) { tokens.add('declare_attackers'); tokens.add('combat'); }
  if (joined.includes('declare blockers') || joined.includes('declare_blockers')) { tokens.add('declare_blockers'); tokens.add('combat'); }
  if (joined.includes('combat damage') || joined.includes('combat_damage') || joined.includes('first strike')) { tokens.add('combat_damage'); tokens.add('combat'); }
  if (joined.includes('combat') && !joined.includes('precombat') && !joined.includes('postcombat')) tokens.add('combat');
  if (joined.includes('end') || joined.includes('cleanup')) tokens.add('end');
  return tokens.size ? [...tokens] : null;
}

function observeTurn(p, situationCurrent = null) {
  if (Number.isInteger(p?.turn)) return p.turn;
  if (Number.isInteger(situationCurrent?.turn)) return situationCurrent.turn;
  const m = /^T(\d+)/u.exec(String(p?.context ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * Tri-state evaluation ('true' | 'false' | 'unknown') of a single situationTag from authoritative visible state.
 * Unknown is NEVER collapsed to false.
 */
/** Environment 66: why a hold's release holds now, or null. {"mana": N} counts his untapped lands; {"tags": [...]}
 * is released while any tag holds. */
export function releaseState(release, p, situationCurrent = null) {
  if (!release) return null;
  const board = Array.isArray(p?.board) ? p.board : (Array.isArray(situationCurrent?.board) ? situationCurrent.board : null);
  const me = board?.find(s => s?.is_you);
  if (release.mana != null && Array.isArray(me?.battlefield)) {
    const untapped = me.battlefield.filter(c => isLandCard(c) && !c.tapped).length;
    if (untapped >= release.mana) return `${untapped} lands untapped (release at ${release.mana})`;
  }
  for (const tag of release.tags ?? []) {
    if (evaluateConditionTag(tag, p, situationCurrent) === 'true') return `"${tag}" holds`;
  }
  return null;
}

export function evaluateConditionTag(tag, p, situationCurrent = null) {
  const board = Array.isArray(p?.board) ? p.board : (Array.isArray(situationCurrent?.board) ? situationCurrent.board : null);
  const me = board?.find(s => s?.is_you) ?? null;
  const them = board ? board.filter(s => s && !s.is_you) : null;
  const turn = observeTurn(p, situationCurrent);

  if (tag === 'early_game') return turn == null ? 'unknown' : (turn <= 3 ? 'true' : 'false');
  if (tag === 'mid_game') return turn == null ? 'unknown' : (turn > 3 && turn < 8 ? 'true' : 'false');
  if (tag === 'late_game') return turn == null ? 'unknown' : (turn >= 8 ? 'true' : 'false');

  if (tag === 'low_life') {
    const life = numOrNull(me?.life);
    return life == null ? 'unknown' : (life <= 12 ? 'true' : 'false');
  }
  if (tag === 'opponent_low_life') {
    if (!them?.length) return 'unknown';
    const lives = them.map(s => numOrNull(s.life));
    if (lives.some(l => l == null)) return lives.some(l => l != null && l <= 12) ? 'true' : 'unknown';
    return Math.min(...lives) <= 12 ? 'true' : 'false';
  }
  if (tag === 'empty_hand' || tag === 'full_hand') {
    const handCount = Array.isArray(me?.hand) ? me.hand.length : numOrNull(me?.hand_size);
    if (handCount == null) return 'unknown';
    return (tag === 'empty_hand' ? handCount <= 1 : handCount >= 6) ? 'true' : 'false';
  }

  const myBf = Array.isArray(me?.battlefield) ? me.battlefield : null;
  const oppBfKnown = Boolean(them?.length && them.every(s => Array.isArray(s.battlefield)));
  const myCreatures = myBf ? myBf.filter(c => c && !isLandCard(c) && c.power != null && c.power !== '') : null;
  const oppCreatures = oppBfKnown ? them.flatMap(s => s.battlefield.filter(c => c && !isLandCard(c) && c.power != null && c.power !== '')) : null;

  if (tag === 'wide_board') return !myCreatures ? 'unknown' : (myCreatures.length >= 5 ? 'true' : 'false');
  if (tag === 'opponent_wide') return !oppCreatures ? 'unknown' : (oppCreatures.length >= 5 ? 'true' : 'false');
  if (tag === 'opponent_open') return !oppCreatures ? 'unknown' : (oppCreatures.length === 0 ? 'true' : 'false');
  if (tag === 'opponent_raw_lethal_pressure') {
    const myLife = numOrNull(me?.life);
    if (myLife == null || !oppCreatures) return 'unknown';
    const oppPower = oppCreatures.reduce((s, c) => s + (numOrNull(c.power) ?? 0), 0);
    return (myLife > 0 && oppPower >= myLife) ? 'true' : 'false';
  }
  if (tag === 'ahead_on_board' || tag === 'behind_on_board') {
    if (!myCreatures || !oppCreatures) return 'unknown';
    const myPower = myCreatures.reduce((s, c) => s + (numOrNull(c.power) ?? 0), 0);
    const oppPower = oppCreatures.reduce((s, c) => s + (numOrNull(c.power) ?? 0), 0);
    const powerGap = myPower - oppPower;
    const bodyGap = myCreatures.length - oppCreatures.length;
    if (tag === 'ahead_on_board') return (powerGap >= 4 || bodyGap >= 3) ? 'true' : 'false';
    return (powerGap <= -4 || bodyGap <= -3) ? 'true' : 'false';
  }
  if (tag === 'mana_rich') {
    if (!myBf) return 'unknown';
    const lands = myBf.filter(isLandCard).length;
    return lands >= 7 ? 'true' : 'false';
  }
  if (tag === 'mana_short') {
    if (turn == null || !myBf) return 'unknown';
    if (turn < 3) return 'false';
    const lands = myBf.filter(isLandCard).length;
    return lands < Math.min(turn, 6) - 1 ? 'true' : 'false';
  }
  if (tag === 'facing_attack') {
    if (Array.isArray(p?.incoming_attackers)) return p.incoming_attackers.length > 0 ? 'true' : 'false';
    const dTypes = observeDecisionTypes(p);
    if (dTypes?.includes('declare_blockers')) return 'true';
    const combat = Array.isArray(p?.combat) ? p.combat : (Array.isArray(situationCurrent?.combat) ? situationCurrent.combat : null);
    if (combat) {
      if (!combat.length) return 'false';
      if (!me?.name) return 'unknown';
      return combat.some(g => !g?.defender || norm(g.defender) === norm(me.name)) ? 'true' : 'false';
    }
    const phases = observePhases(p, situationCurrent);
    if (!phases) return 'unknown';
    return phases.includes('combat') ? 'unknown' : 'false';
  }
  if (tag === 'stack_active') {
    const stack = Array.isArray(p?.stack) ? p.stack : (Array.isArray(situationCurrent?.stack) ? situationCurrent.stack : null);
    if (!stack) return 'unknown';
    return stack.length > 0 ? 'true' : 'false';
  }
  return 'unknown';
}

function checkPlayerScope(players, p, situationCurrent = null) {
  if (!players?.length) return null;
  const board = Array.isArray(p?.board) ? p.board : (Array.isArray(situationCurrent?.board) ? situationCurrent.board : null);
  if (!board?.length) return { dimension: 'players', outcome: 'UNKNOWN', reason: 'board seats unavailable' };
  const wanted = new Set(players.map(norm));
  const opponents = board.filter(s => s && !s.is_you && (numOrNull(s.life) == null || numOrNull(s.life) > 0));
  const present = opponents.filter(s => wanted.has(norm(s.name)));
  if (!present.length) return { dimension: 'players', outcome: 'SKIP', reason: `player [${players.join(', ')}] not among active opponents` };
  if (opponents.length === 1) {
    return { dimension: 'players', outcome: 'MATCH', reason: `sole opponent ${present[0].name} matched` };
  }
  // Multiplayer: inspect active player, stack controllers, combat attackers/defenders, or targeted permanents.
  const activePlayer = p?.active_player ?? situationCurrent?.active_player ?? board.find(s => s?.is_active)?.name ?? null;
  const stack = Array.isArray(p?.stack) ? p.stack : (situationCurrent?.stack ?? []);
  const stackOwners = stack.map(item => item?.controller || item?.owner).filter(Boolean);
  const choiceIds = new Set((p?.choices ?? []).map(c => String(c?.id ?? '')).filter(Boolean));
  const targetedOpponents = opponents.filter(opp => (opp.battlefield ?? []).some(c => choiceIds.has(String(c?.id ?? ''))));
  const focusNames = [...new Set([
    ...(activePlayer && !board.find(s => s?.is_you && norm(s.name) === norm(activePlayer)) ? [activePlayer] : []),
    ...stackOwners,
    ...targetedOpponents.map(o => o.name),
  ])].filter(n => opponents.some(o => norm(o.name) === norm(n)));

  if (!focusNames.length) {
    return { dimension: 'players', outcome: 'UNKNOWN', reason: `multiplayer focus not bound to a specific opponent yet` };
  }
  if (focusNames.some(n => wanted.has(norm(n)))) {
    return { dimension: 'players', outcome: 'MATCH', reason: `opponent focus [${focusNames.join(', ')}] matched` };
  }
  return { dimension: 'players', outcome: 'SKIP', reason: `opponent focus [${focusNames.join(', ')}] outside [${players.join(', ')}]` };
}

function checkConstraintZone(kind, cards, p, situationCurrent) {
  const zone = kind === 'protect' || kind === 'defend' ? 'battlefield' : kind === 'hold' ? 'hand' : null;
  if (!zone || !cards?.length) return null;
  const board = p?.board ?? situationCurrent?.board;
  const seat = board?.find(player => player.is_you);
  const known = seat?.[zone];
  const inZone = Array.isArray(known) && cards.some(ref => known.some(card => card.id === ref.id));
  const elsewhere = zone === 'hand' ? seat?.battlefield : seat?.hand;
  const allElsewhere = Array.isArray(elsewhere) && cards.every(ref => elsewhere.some(card => card.id === ref.id));
  const outcome = inZone ? 'MATCH' : Array.isArray(known) || allElsewhere ? 'SKIP' : 'UNKNOWN';
  return { dimension: 'constraint_zone', outcome, reason: outcome === 'MATCH' ? 'Bound card is in your ' + zone
    : outcome === 'SKIP' ? 'Bound cards are absent from your ' + zone : 'Your ' + zone + ' was not reported' };
}

function checkCardScope(scopeCards, p, situationCurrent = null) {
  if (!scopeCards?.length) return null;
  const board = Array.isArray(p?.board) ? p.board : (Array.isArray(situationCurrent?.board) ? situationCurrent.board : null);
  if (!board?.length) return { dimension: 'cards', outcome: 'UNKNOWN', reason: 'board unavailable to verify card scope' };
  const me = board.find(s => s?.is_you) ?? null;
  const handKnown = Array.isArray(me?.hand);
  const bfKnown = Array.isArray(me?.battlefield);
  const visibleMap = new Map();
  const deadMap = new Map();
  for (const seat of board) {
    for (const zone of ['battlefield', 'hand', 'command_zone']) {
      for (const c of Array.isArray(seat?.[zone]) ? seat[zone] : []) {
        if (c?.id) visibleMap.set(norm(c.id), `${c.id} ${c.name ?? ''} (${seat.name} ${zone})`.trim());
        if (c?.name) visibleMap.set(norm(c.name), `${c.name} (${seat.name} ${zone})`);
      }
    }
    for (const zone of ['graveyard', 'exile']) {
      for (const c of Array.isArray(seat?.[zone]) ? seat[zone] : []) {
        if (c?.id) deadMap.set(norm(c.id), `${c.id} ${c.name ?? ''} (${zone})`.trim());
        if (c?.name) deadMap.set(norm(c.name), `${c.name} (${zone})`);
      }
    }
  }
  for (const c of Array.isArray(p?.choices) ? p.choices : []) {
    if (c?.id) visibleMap.set(norm(c.id), `${c.id} ${c.name ?? ''} (choice)`.trim());
    if (c?.name) visibleMap.set(norm(c.name), `${c.name} (choice)`);
  }
  const hits = scopeCards.filter(ref => visibleMap.has(norm(ref)));
  if (hits.length) {
    return { dimension: 'cards', outcome: 'MATCH', reason: `card scope visible: ${hits.map(r => visibleMap.get(norm(r))).join(', ')}` };
  }
  if (!handKnown || !bfKnown) {
    return { dimension: 'cards', outcome: 'UNKNOWN', reason: `card [${scopeCards.join(', ')}] not visible and own zones incomplete` };
  }
  const allIdRefs = scopeCards.every(ref => /^p\d+$/iu.test(ref) || deadMap.has(norm(ref)));
  if (allIdRefs) {
    return { dimension: 'cards', outcome: 'SKIP', reason: `card [${scopeCards.join(', ')}] not in hand, battlefield, or legal choices` };
  }
  return { dimension: 'cards', outcome: 'UNKNOWN', reason: `named card [${scopeCards.join(', ')}] may reside in hidden zone` };
}

/**
 * WireSteve policy resolver: evaluates every active policy in the Commander ledger against the current
 * decision and visible state, returning MATCH, SKIP, or UNKNOWN with per-dimension explanations and pinned versions.
 */
export function resolvePolicies(ledger, p, {
  situationCurrent = null,
  stateRevision = null,
  observation = null,
  snapshotId = null,
  gameSeq = null,
  policyMode = 'shadow',
  knowledgeRouting = 'both',
  deckMemoryRevision = null,
  knowledgeRevisions = null,
} = {}) {
  if (!ledger?.commander) return null;
  const policies = ledger.entries.filter(e => e.type === 'policy' && e.status === 'active');
  const dTypes = observeDecisionTypes(p);
  const phases = observePhases(p, situationCurrent);

  const entries = policies.map(pol => {
    const v = pol.versions.at(-1);
    const scope = v.scope ?? { decisions: [], phases: [], players: [], cards: (v.cards ?? []).map(c => c.id) };
    const when = v.condition?.when ?? [];
    const checks = [];

    if (scope.decisions?.length) {
      if (!dTypes) {
        checks.push({ dimension: 'decisions', outcome: 'UNKNOWN', reason: `decision type could not be established for [${scope.decisions.join(', ')}]` });
      } else if (scope.decisions.some(d => dTypes.includes(d))) {
        checks.push({ dimension: 'decisions', outcome: 'MATCH', reason: `decision [${dTypes.join('/')}] matched [${scope.decisions.join(', ')}]` });
      } else {
        checks.push({ dimension: 'decisions', outcome: 'SKIP', reason: `decision [${dTypes.join('/')}] outside [${scope.decisions.join(', ')}]` });
      }
    }

    if (scope.phases?.length) {
      if (!phases) {
        checks.push({ dimension: 'phases', outcome: 'UNKNOWN', reason: `phase not reported for [${scope.phases.join(', ')}]` });
      } else if (scope.phases.some(ph => phases.includes(ph))) {
        checks.push({ dimension: 'phases', outcome: 'MATCH', reason: `phase [${phases.join('/')}] matched [${scope.phases.join(', ')}]` });
      } else {
        checks.push({ dimension: 'phases', outcome: 'SKIP', reason: `phase [${phases.join('/')}] outside [${scope.phases.join(', ')}]` });
      }
    }

    const playerCheck = checkPlayerScope(scope.players, p, situationCurrent);
    if (playerCheck) checks.push(playerCheck);

    const cardCheck = checkCardScope(scope.cards, p, situationCurrent);
    if (cardCheck) checks.push(cardCheck);
    const constraintZone = checkConstraintZone(v.constraint?.kind ?? v.kind, v.constraint?.cards ?? v.cards, p, situationCurrent);
    if (constraintZone) checks.push(constraintZone);

    for (const tag of when) {
      const state = evaluateConditionTag(tag, p, situationCurrent);
      if (state === 'true') checks.push({ dimension: `condition:${tag}`, outcome: 'MATCH', reason: `condition "${tag}" holds` });
      else if (state === 'false') checks.push({ dimension: `condition:${tag}`, outcome: 'SKIP', reason: `condition "${tag}" false` });
      else checks.push({ dimension: `condition:${tag}`, outcome: 'UNKNOWN', reason: `condition "${tag}" unverified (missing state)` });
    }

    // Environment 66: a hold's release. Once it holds, the hold no longer binds this decision.
    const released = releaseState(v.release, p, situationCurrent);
    if (released) checks.push({ dimension: 'release', outcome: 'SKIP', reason: `released: ${released}` });

    let outcome = 'MATCH';
    if (checks.some(c => c.outcome === 'SKIP')) outcome = 'SKIP';
    else if (checks.some(c => c.outcome === 'UNKNOWN')) outcome = 'UNKNOWN';
    if (!checks.length) checks.push({ dimension: 'global', outcome: 'MATCH', reason: 'unscoped game policy' });

    const authority = pol.authority ?? v.authority ?? ((v.strength ?? 'prefer') === 'prefer' ? 'preference' : 'planner');
    const authority_tier = pol.authority_tier ?? v.authority_tier ?? (authority === 'operator' ? 1 : authority === 'planner' ? 2 : 3);
    const priority = v.priority ?? 3;
    const strength = v.constraint?.strength ?? v.strength ?? 'prefer';
    const kind = v.constraint?.kind ?? v.kind ?? 'open';
    const overridable = v.exception?.overridable ?? (authority !== 'operator');

    return {
      id: pol.id,
      policy_version: v.v,
      ref: `${pol.id}@v${v.v}`,
      text: v.text,
      authority,
      authority_tier,
      priority,
      strength,
      kind,
      cards: v.constraint?.cards ?? v.cards ?? [],
      scope: {
        decisions: scope.decisions ?? [],
        phases: scope.phases ?? [],
        players: scope.players ?? [],
        cards: scope.cards ?? [],
      },
      when,
      overridable,
      unless_tags: v.exception?.unless_tags ?? [],
      unless_text: v.exception?.unless_text ?? null,
      bind: v.lifetime?.bind ?? 'game',
      sources: v.provenance?.sources ?? [],
      outcome,
      checks,
      summary: checks.find(c => c.outcome === outcome)?.reason ?? checks[0]?.reason ?? outcome,
    };
  }).sort((a, b) => (a.authority_tier - b.authority_tier) || (a.priority - b.priority) || a.id.localeCompare(b.id));

  const count = s => entries.filter(e => e.outcome === s).length;
  return {
    resolver_version: WIRESTEVE_VERSION,
    policy_mode: policyMode,
    knowledge_routing: knowledgeRouting,
    observed: {
      decisions: dTypes ?? [],
      phases: phases ?? [],
    },
    versions: {
      state_revision: stateRevision ?? situationCurrent?.revision ?? null,
      observation: observation ?? situationCurrent?.observation ?? null,
      snapshot_id: snapshotId ?? situationCurrent?.snapshot_id ?? null,
      game_seq: gameSeq ?? situationCurrent?.game_seq ?? null,
      ledger_revision: ledger.revision ?? 1,
      deck_memory_revision: deckMemoryRevision,
      knowledge_revisions: knowledgeRevisions,
    },
    observed: {
      decision_types: dTypes,
      phases,
      turn: observeTurn(p, situationCurrent),
    },
    counts: {
      match: count('MATCH'),
      skip: count('SKIP'),
      unknown: count('UNKNOWN'),
      total: entries.length,
    },
    entries,
    exception_audit: null,
    compliance: null,
  };
}

function hasManaAbility(card) {
  return !isLandCard(card) && Array.isArray(card?.rules) && card.rules.some(r => /\bAdd\b|\bmana\b/iu.test(String(r)));
}

/**
 * Pre-execution compliance audit separating policy applicability from policy enforceability.
 * Evaluates a proposed move + payment against MATCHed (and mandatory UNKNOWN) policies and records
 * whether an enforcement gate would ALLOW, HOLD, or treat as ADVISORY — without silently promoting
 * preferences into hard blocks or enforcing when policy_mode is shadow/filtered.
 */
export function auditPolicyCompliance({ ledger, policyTrace, p, reply = {}, move = null, exceptionAudit = null } = {}) {
  if (!ledger?.commander || !policyTrace?.entries) return null;
  const board = Array.isArray(p?.board) ? p.board : [];
  const you = board.find(s => s?.is_you) ?? null;
  const bf = Array.isArray(you?.battlefield) ? you.battlefield : [];
  const manaPoolNonEmpty = Object.values(you?.mana_pool ?? {}).some(v => Number(v) > 0);
  const cast = reply?.choice != null ? castChoice(p, reply.choice) : null;

  const candidateEntries = policyTrace.entries.filter(e =>
    e.outcome === 'MATCH' || (e.outcome === 'UNKNOWN' && (e.authority_tier ?? 2) <= 2));

  const audits = [];
  for (const tr of candidateEntries) {
    const ledgerEntry = ledger.entries.find(e => e.id === tr.id && e.status === 'active');
    if (!ledgerEntry) continue;
    const v = ledgerEntry.versions.at(-1);
    const mandatory = (tr.authority_tier ?? 2) <= 2 && (tr.strength === 'forbid' || tr.strength === 'require');
    const verifiedExc = exceptionAudit?.target_policy === tr.id && exceptionAudit.status === 'verified';

    // 1. Cast-payment preservation check for protected untapped mana permanents. Environment 47: a hold scoped to
    // spend_mana is the same check.
    const holdsMana = tr.kind === 'hold' && (v.constraint?.actions ?? []).includes('spend_mana');
    if ((tr.kind === 'protect' || holdsMana) && cast) {
      const protectedMana = (tr.cards || [])
        .map(ref => bf.find(c => c.id === ref.id))
        .filter(c => c && c.tapped !== true && hasManaAbility(c));
      if (protectedMana.length) {
        const names = protectedMana.map(c => `${c.id} ${c.name}`).join(', ');
        // Environment 49: an explicit plan may name any mana source, so it complies only when it leaves the protected ones out.
        const explicit = hasPayment(reply) ? checkPayment(reply, p) : null;
        const namesProtected = explicit?.ok ? protectedMana.filter(c => explicit.entries.some(e => e.split(':')[0] === c.id)) : [];
        if (explicit?.ok && !namesProtected.length) {
          audits.push({
            policy: tr.id, ref: tr.ref, category: 'cast_payment_preservation', mandatory,
            applicability: tr.outcome, status: 'compliant', disposition: 'ALLOW',
            protected_cards: protectedMana.map(c => c.id),
            reason: `Explicit mana_plan (${reply.mana_plan}) excludes protected mana permanent ${names}.`,
          });
          continue;
        }
        if (verifiedExc) {
          audits.push({
            policy: tr.id, ref: tr.ref, category: 'cast_payment_preservation', mandatory,
            applicability: tr.outcome, status: 'compliant_via_exception', disposition: 'ALLOW',
            protected_cards: protectedMana.map(c => c.id),
            reason: `Verified exception (${exceptionAudit.citing_policy || 'unless'}) authorizes overriding ${tr.id}.`,
          });
          continue;
        }
        const found = !manaPoolNonEmpty ? planFromSources(cast.mana_cost, p.board, { exclude: protectedMana.map(c => c.id) }) : null;
        const basicCover = found?.plan ?? null;
        if (namesProtected.length) {
          audits.push({
            policy: tr.id, ref: tr.ref, category: 'cast_payment_preservation', mandatory,
            applicability: tr.outcome, status: 'noncompliant',
            disposition: mandatory ? 'HOLD' : 'ADVISORY',
            protected_cards: protectedMana.map(c => c.id),
            ...(basicCover && { preservable_mana_plan: basicCover.join(',') }),
            reason: `Explicit mana_plan (${reply.mana_plan}) taps protected mana permanent ${namesProtected.map(c => `${c.id} ${c.name}`).join(', ')}${basicCover ? `; ${basicCover.join(',')} would pay ${cast.name} ${cast.mana_cost} without it` : ''}.`,
          });
        } else if (basicCover) {
          audits.push({
            policy: tr.id, ref: tr.ref, category: 'cast_payment_preservation', mandatory,
            applicability: tr.outcome, status: 'noncompliant',
            disposition: mandatory ? 'HOLD' : 'ADVISORY',
            protected_cards: protectedMana.map(c => c.id),
            preservable_mana_plan: basicCover.join(','),
            reason: `Auto-tap payment threatens protected mana permanent ${names} while other untapped sources (${basicCover.join(',')}) cover ${cast.name} ${cast.mana_cost}.`,
          });
        } else {
          audits.push({
            policy: tr.id, ref: tr.ref, category: 'cast_payment_preservation', mandatory,
            applicability: tr.outcome, status: 'unknown',
            disposition: mandatory ? 'HOLD' : 'ADVISORY',
            protected_cards: protectedMana.map(c => c.id),
            reason: `Auto-tap payment impact on protected mana permanent ${names} cannot be ruled out: no strict plan pays ${cast.name} ${cast.mana_cost} without it.`,
          });
        }
        continue;
      }
    }

    // 2. Direct mechanical constraint check (hold, use, combat protect, defend).
    const mech = move ? evaluateMechanicalConstraint(v, p, move) : { verdict: 'unrelated', cards: [] };
    if (mech.verdict === 'consistent') {
      audits.push({
        policy: tr.id, ref: tr.ref, category: 'mechanical_constraint', mandatory,
        applicability: tr.outcome, status: 'compliant', disposition: 'ALLOW',
        cards: mech.cards, reason: `Move satisfies ${tr.kind} constraint on ${tr.id}.`,
      });
    } else if (mech.verdict === 'contradicts') {
      if (verifiedExc) {
        audits.push({
          policy: tr.id, ref: tr.ref, category: 'mechanical_constraint', mandatory,
          applicability: tr.outcome, status: 'compliant_via_exception', disposition: 'ALLOW',
          cards: mech.cards, reason: `Verified exception authorizes deviation from ${tr.id}.`,
        });
      } else if (tr.outcome === 'UNKNOWN') {
        audits.push({
          policy: tr.id, ref: tr.ref, category: 'mechanical_constraint', mandatory,
          applicability: 'UNKNOWN', status: 'unknown',
          disposition: mandatory ? 'HOLD' : 'ADVISORY',
          cards: mech.cards, reason: `Move conflicts with ${tr.id} whose applicability is UNKNOWN.`,
        });
      } else {
        audits.push({
          policy: tr.id, ref: tr.ref, category: 'mechanical_constraint', mandatory,
          applicability: 'MATCH', status: 'noncompliant',
          disposition: mandatory ? 'HOLD' : 'ADVISORY',
          cards: mech.cards, reason: `Move violates ${tr.kind} constraint on ${tr.id}.`,
        });
      }
    }
  }

  let overall = 'ALLOW';
  if (audits.some(a => a.disposition === 'HOLD')) overall = 'HOLD';
  else if (audits.some(a => a.disposition === 'ADVISORY')) overall = 'ADVISORY';

  return {
    policy_mode: policyTrace.policy_mode || 'shadow',
    enforced: false,
    overall_disposition: overall,
    entries: audits,
  };
}

/**
 * Independently verify an executor exception_request against the resolved WireSteve trace, authority tiers,
 * priority precedence, observable exception conditions, and action satisfaction.
 * An exception request is NEVER self-authorizing.
 */
export function verifyExceptionRequest(rawRequest, { ledger, policyTrace, p, move, situationCurrent = null } = {}) {
  if (!rawRequest || typeof rawRequest !== 'object') return null;
  const targetId = String(rawRequest.policy ?? '').trim();
  const citingId = rawRequest.by != null ? String(rawRequest.by).trim() : null;
  const why = String(rawRequest.why ?? '').trim();
  if (!targetId) return null;

  const checks = [];
  const entries = policyTrace?.entries ?? [];
  const targetTrace = entries.find(e => e.id === targetId) ?? null;
  const targetEntry = ledger?.entries?.find(e => e.id === targetId && e.status === 'active') ?? null;

  if (!targetTrace || !targetEntry) {
    checks.push({ check: 'target_exists', ok: false, detail: `${targetId} is not an active policy` });
    return { target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks, reason: `${targetId} is not an active policy.` };
  }
  checks.push({ check: 'target_exists', ok: true, detail: `${targetTrace.ref} active (${targetTrace.outcome})` });

  if (targetTrace.outcome === 'SKIP') {
    checks.push({ check: 'target_applicable', ok: false, detail: `${targetId} was SKIPped (${targetTrace.summary})` });
    return { target_policy: targetId, citing_policy: citingId, why, status: 'unnecessary', checks, reason: `${targetId} did not apply to this decision.` };
  }
  checks.push({ check: 'target_applicable', ok: true, detail: `${targetId} outcome is ${targetTrace.outcome}` });

  if (!targetTrace.overridable || targetTrace.authority_tier === 0) {
    checks.push({ check: 'target_overridable', ok: false, detail: `${targetId} (${targetTrace.authority}) is non-overridable` });
    return { target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks, reason: `${targetId} (${targetTrace.authority}) does not permit exceptions.` };
  }
  checks.push({ check: 'target_overridable', ok: true, detail: `${targetId} permits verified exceptions` });

  // Path A: Citing a higher-precedence policy.
  if (citingId && citingId.toLowerCase() !== 'unless' && citingId.toLowerCase() !== 'none') {
    const citingTrace = entries.find(e => e.id === citingId) ?? null;
    const citingEntry = ledger?.entries?.find(e => e.id === citingId && e.status === 'active') ?? null;
    if (!citingTrace || !citingEntry) {
      checks.push({ check: 'citing_exists', ok: false, detail: `${citingId} is not an active policy` });
      return { target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks, reason: `Citing policy ${citingId} is not active.` };
    }
    if (citingTrace.outcome !== 'MATCH') {
      checks.push({ check: 'citing_applicable', ok: false, detail: `${citingId} outcome is ${citingTrace.outcome}, must be MATCH` });
      return { target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks, reason: `Citing policy ${citingId} is ${citingTrace.outcome} (must be MATCH to authorize an exception).` };
    }
    checks.push({ check: 'citing_applicable', ok: true, detail: `${citingTrace.ref} MATCH` });

    const outranks = (citingTrace.authority_tier < targetTrace.authority_tier) ||
      (citingTrace.authority_tier === targetTrace.authority_tier && citingTrace.priority < targetTrace.priority);
    if (!outranks) {
      checks.push({
        check: 'precedence', ok: false,
        detail: `${citingId} (T${citingTrace.authority_tier} P${citingTrace.priority}) does not outrank ${targetId} (T${targetTrace.authority_tier} P${targetTrace.priority})`,
      });
      return {
        target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks,
        reason: `${citingId} (T${citingTrace.authority_tier} P${citingTrace.priority}) does not outrank ${targetId} (T${targetTrace.authority_tier} P${targetTrace.priority}).`,
      };
    }
    checks.push({
      check: 'precedence', ok: true,
      detail: `${citingId} (T${citingTrace.authority_tier} P${citingTrace.priority}) outranks ${targetId} (T${targetTrace.authority_tier} P${targetTrace.priority})`,
    });

    const citingVersion = citingEntry.versions.at(-1);
    const satisfaction = evaluateMechanicalConstraint(citingVersion, p, move);
    if (satisfaction.verdict === 'consistent') {
      checks.push({ check: 'action_satisfies_citing', ok: true, detail: `move mechanically satisfies ${citingId} (${satisfaction.cards.join(', ')})` });
      return {
        target_policy: targetId, citing_policy: citingId, why, status: 'verified', checks,
        reason: `Verified: ${citingId} outranks ${targetId} and move mechanically satisfies ${citingId}.`,
      };
    }
    if (satisfaction.verdict === 'contradicts' || satisfaction.verdict === 'unrelated') {
      checks.push({ check: 'action_satisfies_citing', ok: false, detail: `move is ${satisfaction.verdict} to mechanical policy ${citingId}` });
      return {
        target_policy: targetId, citing_policy: citingId, why, status: 'denied', checks,
        reason: `Denied: proposed move does not satisfy ${citingId} (${satisfaction.verdict}).`,
      };
    }

    // Citing policy is heuristic (open): check whether observable unless_tags on target also prove the exception.
    if (targetTrace.unless_tags?.length) {
      const tagResults = targetTrace.unless_tags.map(t => [t, evaluateConditionTag(t, p, situationCurrent)]);
      const provenTag = tagResults.find(([, res]) => res === 'true');
      if (provenTag) {
        checks.push({ check: 'observable_unless_tag', ok: true, detail: `unless_tag "${provenTag[0]}" verified true on board` });
        return {
          target_policy: targetId, citing_policy: citingId, why, status: 'verified', checks,
          reason: `Verified: ${citingId} outranks ${targetId} and observable condition "${provenTag[0]}" holds.`,
        };
      }
    }
    checks.push({ check: 'action_satisfies_citing', ok: null, detail: `${citingId} is heuristic (open); satisfaction not mechanically provable` });
    return {
      target_policy: targetId, citing_policy: citingId, why, status: 'unverified', checks,
      reason: `Precedence valid (${citingId} > ${targetId}), but heuristic satisfaction cannot be mechanically verified.`,
    };
  }

  // Path B: Direct declared exception condition on target policy (unless_tags / unless_text).
  if (targetTrace.unless_tags?.length) {
    const tagResults = targetTrace.unless_tags.map(t => [t, evaluateConditionTag(t, p, situationCurrent)]);
    const provenTag = tagResults.find(([, res]) => res === 'true');
    if (provenTag) {
      checks.push({ check: 'observable_unless_tag', ok: true, detail: `declared unless_tag "${provenTag[0]}" holds` });
      return {
        target_policy: targetId, citing_policy: null, why, status: 'verified', checks,
        reason: `Verified: declared exception condition "${provenTag[0]}" holds on current board.`,
      };
    }
    const anyUnknown = tagResults.some(([, res]) => res === 'unknown');
    if (!anyUnknown && !targetTrace.unless_text) {
      checks.push({ check: 'observable_unless_tag', ok: false, detail: `declared unless_tags [${targetTrace.unless_tags.join(', ')}] all false` });
      return {
        target_policy: targetId, citing_policy: null, why, status: 'denied', checks,
        reason: `Denied: declared exception conditions [${targetTrace.unless_tags.join(', ')}] do not hold.`,
      };
    }
    checks.push({ check: 'observable_unless_tag', ok: null, detail: 'declared exception condition could not be mechanically verified' });
    return {
      target_policy: targetId, citing_policy: null, why, status: 'unverified', checks,
      reason: 'Declared exception condition could not be mechanically verified from snapshot.',
    };
  }

  if (targetTrace.unless_text) {
    checks.push({ check: 'prose_unless', ok: null, detail: `prose exception "${targetTrace.unless_text}" requires non-mechanical judgment` });
    return {
      target_policy: targetId, citing_policy: null, why, status: 'unverified', checks,
      reason: `Unverified: prose exception "${targetTrace.unless_text}" cannot be mechanically proven.`,
    };
  }

  checks.push({ check: 'exception_clause', ok: false, detail: `${targetId} declares no unless condition and no higher-precedence policy was cited` });
  return {
    target_policy: targetId, citing_policy: null, why, status: 'denied', checks,
    reason: `Denied: ${targetId} has no declared exception condition and no higher-precedence policy was cited.`,
  };
}

// ---- reactive opportunity detection -----------------------------------------

function lookupCatalog(name) {
  try { return cardByName(loadCatalog(), name); } catch { return null; }
}

/**
 * Determine whether a held spell/ability is target-compatible with a stack object.
 * Distinguishes 'compatible', 'incompatible', and 'unknown' (never guesses compatible).
 */
export function stackTargetCompatibility(choiceCard, stackItem) {
  const cardInfo = lookupCatalog(choiceCard?.name);
  const stackInfo = lookupCatalog(stackItem?.name);
  const rulesText = String(cardInfo?.text || '').split(' // ')[0];
  if (!rulesText) return { status: 'unknown', reason: 'no catalog rules text for held card' };
  const stackType = String(stackInfo?.type || stackItem?.type_line || '').split(' // ')[0];
  const stackMv = cardManaValue({ name: stackItem?.name, mana_cost: stackItem?.mana_cost });

  // Noncreature spell counters (Spell Pierce, Negate, Force of Negation, Dovin's Veto, etc.)
  if (/(?:counter|exile) target noncreature spell\b/iu.test(rulesText)) {
    if (!stackType) return { status: 'unknown', reason: 'stack spell type unavailable' };
    return /\bCreature\b/iu.test(stackType)
      ? { status: 'incompatible', reason: `${stackItem.name} is a creature spell` }
      : { status: 'compatible', reason: `${stackItem.name} is a noncreature spell` };
  }
  // Mana-value-capped spell answers (e.g. Spell Queller: "exile target spell with mana value 4 or less")
  const mvCap = /(?:counter|exile) target spell with mana value (\d+) or less\b/iu.exec(rulesText);
  if (mvCap) {
    const cap = Number(mvCap[1]);
    if (stackMv === null) return { status: 'unknown', reason: 'stack spell mana value unavailable' };
    return stackMv <= cap
      ? { status: 'compatible', reason: `${stackItem.name} has MV ${stackMv} (<= ${cap})` }
      : { status: 'incompatible', reason: `${stackItem.name} has MV ${stackMv} (> ${cap})` };
  }
  // Unconditional spell counters (Archmage's Charm, Counterspell, etc.)
  if (/(?:counter|exile) target spell\b/iu.test(rulesText)) {
    return { status: 'compatible', reason: `${stackItem.name} is a spell on the stack` };
  }
  return { status: 'unknown', reason: 'target pattern not mechanically verified' };
}

/**
 * Reactive opportunity detection: connects persistent hold policies to live response windows
 * (e.g. an opponent-controlled spell on the stack while a held card is offered). Informational only:
 * never overrides a hold, never forces a cast, and records compatibility explicitly.
 */
export function detectReactiveOpportunities({ ledger, p, choices = [] } = {}) {
  const stack = Array.isArray(p?.stack) ? p.stack : [];
  if (!ledger?.entries?.length || !stack.length || !Array.isArray(choices) || !choices.length) return [];
  const me = (p?.board ?? []).find(s => s?.is_you);
  const myName = norm(me?.name);
  const oppSpells = stack.filter(s => s && !s.ability_text && s.owner && norm(s.owner) !== myName && norm(s.owner) !== 'you');
  if (!oppSpells.length) return [];

  const holds = ledger.entries.filter(e => e.type === 'policy' && e.status === 'active')
    .filter(e => (e.versions?.at(-1)?.kind ?? e.versions?.at(-1)?.constraint?.kind) === 'hold');
  if (!holds.length) return [];

  const out = [];
  for (const policy of holds) {
    const v = policy.versions.at(-1);
    const heldCards = v.cards ?? v.constraint?.cards ?? [];
    for (const hc of heldCards) {
      const offered = choices.find(c => (c.action === 'cast' || c.action === 'activate')
        && ((hc.id != null && c.id != null && String(c.id) === String(hc.id)) || (hc.name && norm(c.name) === norm(hc.name))));
      if (!offered) continue;
      for (const s of oppSpells) {
        const compat = stackTargetCompatibility(offered, s);
        if (compat.status === 'incompatible') continue;
        const sInfo = lookupCatalog(s.name);
        out.push({
          policy_id: policy.id,
          policy_text: v.text || '',
          stack_object: {
            name: s.name,
            owner: s.owner,
            type: sInfo?.type ? String(sInfo.type).split(' // ')[0] : null,
            mv: cardManaValue({ name: s.name, mana_cost: s.mana_cost }),
            is_ability: false,
          },
          card: { id: String(offered.id ?? offered.index ?? ''), name: offered.name },
          offered_action: offered.action,
          compatibility: compat.status,
          compatibility_reason: compat.reason,
          status: 'opportunity_detected',
          authority: 'informational_only',
          executor_response: null,
        });
      }
    }
  }
  return out;
}

/** Factual, non-directive lines shown to the executor when reactive opportunities are live. */
export function reactiveOpportunityLines(opportunities = []) {
  if (!Array.isArray(opportunities) || !opportunities.length) return [];
  const lines = [];
  for (const o of opportunities) {
    const meta = [o.stack_object.type, o.stack_object.mv != null ? `MV ${o.stack_object.mv}` : null].filter(Boolean).join(', ');
    const compatNote = o.compatibility === 'compatible'
      ? `target compatibility: verified (${o.compatibility_reason})`
      : `target compatibility: unknown (${o.compatibility_reason})`;
    lines.push(
      `Opponent spell on the stack: ${o.stack_object.name}${meta ? ` (${meta})` : ''}. `
      + `Active hold ${o.policy_id} ("${o.policy_text}") names ${o.card.id} ${o.card.name} (${o.offered_action} offered; ${compatNote}). `
      + `This does not override your hold; evaluate whether to ${o.offered_action} or pass.`,
    );
  }
  return lines;
}

/** Record the executor's response against detected reactive opportunities for WireSteve observability. */
export function recordReactiveResponse(opportunities = [], move = null) {
  if (!Array.isArray(opportunities) || !opportunities.length || !move) return opportunities;
  for (const o of opportunities) {
    if (move.verb === 'mtg_pass') o.executor_response = 'passed';
    else if (move.verb === 'mtg_choose' && String(move.args?.choice ?? '') === o.card.id) o.executor_response = o.offered_action;
    else o.executor_response = 'other';
  }
  return opportunities;
}

// ---- plan health & persistent deduplicated viability review -----------------

const ALT_CAST_GRAVEYARD_RE = /\b(flashback|escape|jump-start|retrace|harmonize|disturb|unearth)\b/iu;

/**
 * Inspect whether a card named by a `cast` task has a verified execution path right now.
 * Checks offered choices, hand, command zone, graveyard (alt-cast mechanics), and exile (playable),
 * never assuming zone absence from hand alone means permanent infeasibility.
 */
function castResourcePath(rule, me, choices) {
  const wantName = norm(rule.name);
  const wantSpell = rule.spell ? norm(rule.spell) : null;
  const matchesCard = c => (rule.instance ? String(c?.id) === String(rule.instance) : (norm(c?.name) === wantName || (wantSpell && norm(c?.name) === wantSpell)));
  const offered = choices.filter(c => (c.action === 'cast' || c.action === 'activate') && matchesCard(c));
  if (offered.length) return { path: 'offered_choice', available: true, usable: true };
  if (!me || !Array.isArray(me.hand)) return { path: null, available: null, usable: null, reason: 'hand not visible' };
  if (me.hand.some(matchesCard)) return { path: 'hand', available: true, usable: false, reason: 'in hand, not castable right now' };
  const commanders = Array.isArray(me.commanders) ? me.commanders.map(c => (typeof c === 'string' ? { name: c } : c)) : [];
  if (commanders.some(matchesCard)) return { path: 'command_zone', available: true, usable: false, reason: 'in command zone, not castable right now' };
  const gyHit = (Array.isArray(me.graveyard) ? me.graveyard : []).find(matchesCard);
  if (gyHit) {
    const text = String(lookupCatalog(gyHit.name)?.text || (Array.isArray(gyHit.rules) ? gyHit.rules.join(' ') : '') || '');
    if (ALT_CAST_GRAVEYARD_RE.test(text)) {
      return { path: 'graveyard_alt_cast', available: true, usable: false, reason: `${gyHit.name} is in graveyard with an alternative cast path` };
    }
  }
  const exHit = (Array.isArray(me.exile) ? me.exile : []).find(matchesCard);
  if (exHit && exHit.playable) {
    return { path: 'exile_playable', available: true, usable: false, reason: `${exHit.name} is playable from exile` };
  }
  // Demonstrably unavailable only when no execution path exists anywhere AND we see the card elsewhere
  // (e.g. already on the battlefield / in graveyard without alt-cast) or hand is empty with no backup copy.
  const bfHit = (Array.isArray(me.battlefield) ? me.battlefield : []).find(matchesCard);
  if (bfHit) {
    return {
      path: null, available: false, usable: false,
      reasonKey: `on_battlefield:${rule.instance ?? wantName}`,
      reason: `${rule.name}${rule.instance ? ` (${rule.instance})` : ''} is already on the battlefield with no remaining cast path`,
    };
  }
  if (gyHit) {
    return {
      path: null, available: false, usable: false,
      reasonKey: `in_graveyard_no_cast:${rule.instance ?? wantName}`,
      reason: `${rule.name}${rule.instance ? ` (${rule.instance})` : ''} is in the graveyard with no alternative cast path`,
    };
  }
  if (me.hand.length === 0 && !exHit) {
    return {
      path: null, available: false, usable: false,
      reasonKey: `hand_empty_no_path:${rule.instance ?? wantName}`,
      reason: `${rule.name}${rule.instance ? ` (${rule.instance})` : ''} has no available execution path (hand empty)`,
    };
  }
  return { path: null, available: null, usable: null, reason: `${rule.name} not found in visible zones` };
}

/**
 * Evaluate contemporary health of every active plan in the ledger:
 * 'viable' | 'blocked' | 'unverified' | 'invalidated' | 'achieved'.
 * Distinct from historical task completion and objective satisfaction.
 */
export function evaluatePlanHealth(ledger, p, { schedule = null } = {}) {
  if (!ledger?.entries?.length) return [];
  const me = (p?.board ?? []).find(s => s?.is_you) ?? null;
  const choices = Array.isArray(p?.choices) ? p.choices : [];
  const schedById = new Map((schedule?.tasks ?? []).map(t => [t.id, t]));
  const plans = ledger.entries.filter(e => e.type === 'plan' && e.status === 'active');

  return plans.map(plan => {
    const v = plan.versions?.at(-1) ?? {};
    const children = ledger.entries.filter(e => e.type === 'task' && e.parent === plan.id);
    const activeTasks = children.filter(t => t.status === 'active');
    const completedTasks = children.filter(t => t.status === 'completed');

    if (children.length > 0 && activeTasks.length === 0 && completedTasks.length === children.length) {
      return { plan_id: plan.id, health: 'achieved', reason_key: 'all_tasks_completed', reason: 'All tasks for this plan are completed.', evidence: completedTasks.map(t => t.id) };
    }

    // Check active tasks' execution paths.
    let sawViable = false;
    let sawBlocked = false;
    let sawUnverified = false;
    const issues = [];
    const paths = [];
    for (const task of activeTasks) {
      const tv = task.versions?.at(-1) ?? {};
      const st = schedById.get(task.id);
      if (st?.status === 'ready') { sawViable = true; paths.push(`${task.id}:ready`); continue; }
      const castRules = (tv.criteria ?? []).filter(r => r.kind === 'cast');
      if (castRules.length) {
        for (const r of castRules) {
          const res = castResourcePath(r, me, choices);
          if (res.available === true) {
            if (res.usable) { sawViable = true; paths.push(`${task.id}:${res.path}`); }
            else { sawBlocked = true; issues.push(res.reason || `${task.id} temporarily unusable`); }
          } else if (res.available === false) {
            return {
              plan_id: plan.id,
              health: 'invalidated',
              reason_key: res.reasonKey || `no_path:${task.id}`,
              reason: res.reason,
              evidence: [{ task: task.id, criterion: r }],
            };
          } else {
            sawUnverified = true;
            if (res.reason) issues.push(res.reason);
          }
        }
      } else if (st?.status === 'blocked') {
        sawBlocked = true;
        issues.push(st.reason || `${task.id} blocked`);
      } else if (st?.status === 'in_progress') {
        sawViable = true;
        paths.push(`${task.id}:in_progress`);
      } else {
        sawUnverified = true;
      }
    }

    const health = sawViable ? 'viable' : sawBlocked ? 'blocked' : sawUnverified ? 'unverified' : (activeTasks.length ? 'unverified' : 'viable');
    return {
      plan_id: plan.id,
      health,
      reason_key: health,
      reason: paths.length ? `Execution path available (${paths.join(', ')}).` : (issues.join('; ') || 'No active task path issues detected.'),
      evidence: paths.length ? paths : issues,
    };
  });
}

/**
 * Persistent, deduplicated viability review latch:
 * - Latches when a plan transitions to 'invalidated'
 * - Preserves through stack activity and planning deferrals
 * - Deduplicates repeated observations of the same (plan_id, reason_key)
 * - Clears when the review is processed
 * - Allows genuinely new invalidations to latch a fresh review
 */
export function createViabilityLatch() {
  return {
    lastByPlan: new Map(),
    latchedKeys: new Set(),
    pending: null,
  };
}

export function updatePlanHealth(latch, evaluations, { decision = null } = {}) {
  const transitions = [];
  for (const ev of evaluations) {
    const prev = latch.lastByPlan.get(ev.plan_id) ?? null;
    if (prev !== ev.health) {
      transitions.push({
        plan_id: ev.plan_id,
        from: prev,
        to: ev.health,
        reason_key: ev.reason_key,
        reason: ev.reason,
        evidence: ev.evidence,
        decision,
      });
    }
    latch.lastByPlan.set(ev.plan_id, ev.health);
    if (ev.health === 'invalidated') {
      const dedupeKey = `${ev.plan_id}:${ev.reason_key}`;
      if (!latch.latchedKeys.has(dedupeKey)) {
        latch.latchedKeys.add(dedupeKey);
        if (!latch.pending) {
          latch.pending = {
            key: dedupeKey,
            plan_id: ev.plan_id,
            reason_key: ev.reason_key,
            reason: ev.reason,
            evidence: ev.evidence,
            latched_at_decision: decision,
          };
        }
      }
    }
  }
  return { evaluations, transitions, pending_review: latch.pending };
}

export function clearViabilityReview(latch) {
  if (!latch) return;
  latch.pending = null;
}
