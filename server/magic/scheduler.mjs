// The task scheduler, shadow mode (Brad, 2026-12-15). At each decision it reads Steve's active tasks against what
// XMage offers right now and sorts them: ready (a legal choice advances it, named by id), blocked (with a plain
// reason), pursuing (an outcome the board hasn't reached, with nothing to do toward it this instant). It establishes
// feasibility only: it never forbids a pass and never says what he should do. "The scheduler establishes feasibility.
// Steve exercises judgment." In shadow mode the result is recorded on the decision row and shown in Mind & Scoring;
// nothing reaches his prompt. Readiness comes from XMage's own legal list, so it can't call legal a move XMage refused.

import { isLandCard } from './decide.mjs';

export const SCHEDULER_MODES = ['off', 'shadow'];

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

function controlMet(rule, battlefield) {
  const count = battlefield.filter(card => {
    if (rule.exclude && norm(card.name) === norm(rule.exclude)) return false;
    if (rule.untapped && card.tapped !== false) return false;
    if (rule.name) return norm(card.name) === norm(rule.name);
    const type = norm(rule.type ?? rule.subtype);
    if (!card.type_line) return type === 'creature' ? card.power != null : type === 'land' ? isLandCard(card) : false;
    return norm(card.type_line).split(/[\s—–-]+/u).includes(type);
  }).length;
  return count >= rule.count;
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
 * Sort the active tasks at one decision. `p` is XMage's pending decision (choices, board). Returns null when there is
 * no Commander ledger or nothing is on offer to act with (a pass-only stop).
 */
export function scheduleTasks(ledger, p) {
  if (!ledger?.commander) return null;
  const tasks = ledger.entries.filter(e => e.type === 'task' && e.status === 'active');
  if (!tasks.length) return { tasks: [], ready: 0, blocked: 0, pursuing: 0 };
  const choices = (p?.choices ?? []).filter(c => c?.id);
  const me = (p?.board ?? []).find(s => s.is_you) ?? null;
  const battlefield = me?.battlefield ?? [];
  // XMage leaves is_land and tapped:false off battlefield lands, so this counts them the way MANA AVAILABLE does.
  const untapped = battlefield.filter(c => isLandCard(c) && !c.tapped).length;
  const activeIds = new Set(tasks.map(t => t.id));
  const out = tasks.map(task => {
    const v = task.versions.at(-1);
    const base = { id: task.id, text: v.text, plan: task.parent };
    const waiting = (v.after ?? []).filter(id => activeIds.has(id));
    if (waiting.length) return { ...base, status: 'blocked', reason: `waiting on ${waiting.join(', ')}` };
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
      if (controlMet(rule, battlefield)) continue;
      // "Control Huntmaster": casting Huntmaster advances it. A type or count is an outcome he works toward.
      const legal = rule.name ? castChoices(choices, rule.name) : [];
      if (legal.length) legal.forEach(id => ids.add(id));
      else pursuing = true;
    }
    if (ids.size) return { ...base, status: 'ready', choices: [...ids] };
    if (reasons.length) return { ...base, status: 'blocked', reason: reasons.join('; ') };
    return { ...base, status: 'pursuing', reason: pursuing ? 'the board has not reached it yet' : 'criteria look met; awaiting the engine' };
  });
  const count = s => out.filter(t => t.status === s).length;
  return { tasks: out, ready: count('ready'), blocked: count('blocked'), pursuing: count('pursuing') };
}

/** What his move did with the schedule: took a ready task, deferred them (his call, not a fault), or neither. */
export function scheduleOutcome(schedule, move, serves = null) {
  if (!schedule?.tasks?.length) return null;
  const ready = schedule.tasks.filter(t => t.status === 'ready');
  const choice = move?.verb === 'mtg_pass' ? null : move?.args?.choice != null ? String(move.args.choice) : null;
  const took = choice ? ready.find(t => t.choices.includes(choice)) ?? null : null;
  if (took) return { kind: 'took_ready', task: took.id, deferred: ready.filter(t => t !== took).map(t => t.id) };
  if (!ready.length) return { kind: 'none_ready', task: null, deferred: [] };
  return { kind: choice ? 'other_move' : 'passed', task: null, deferred: ready.map(t => t.id),
    ...(serves && { serves }) };
}
