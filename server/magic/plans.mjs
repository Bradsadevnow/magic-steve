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

import { readQuestions, readShift } from './table-read.mjs';
import { assessPremise } from './premise.mjs';
import { recentNote, pressureLines } from './table-view.mjs';
import { combatRestriction } from './static-facts.mjs';
import { cardByName, loadCatalog } from './catalog.mjs';
import { HOLD_ACTIONS, choiceActionKind } from './action-kinds.mjs';
import { describeStep, readSteps, stepKey } from './steps.mjs';

export const LIMITS = { goals: 3, plans: 4, text: 140, cards: 3 };
// defend (environment 29): keep creatures home to block. Steve reached for "Keep Ragavan untapped to block Constructs"
// nine times in four games (2026-12-17) and was refused as hold (a hand card) and protect (which also forbids blocking).
export const PLAN_KINDS = ['hold', 'use', 'protect', 'defend', 'open'];
export const POLICY_STRENGTHS = ['forbid', 'require', 'prefer'];
export const AUTHORITY_TIERS = { runtime: 0, operator: 1, planner: 2, preference: 3 };
export const POLICY_DECISIONS = ['priority', 'declare_attackers', 'declare_blockers', 'target', 'discard', 'mana', 'mulligan', 'choice', 'boolean', 'multi_amount', 'combat'];
export const POLICY_PHASES = ['beginning', 'upkeep', 'draw', 'precombat_main', 'combat', 'declare_attackers', 'declare_blockers', 'combat_damage', 'postcombat_main', 'end'];
export const POLICY_TAGS = [
  'early_game', 'mid_game', 'late_game', 'opponent_low_life', 'low_life', 'opponent_raw_lethal_pressure',
  'ahead_on_board', 'behind_on_board', 'wide_board', 'opponent_wide', 'opponent_open',
  'empty_hand', 'full_hand', 'mana_short', 'mana_rich', 'facing_attack', 'stack_active',
];
export const POLICY_TRIGGERS = ['card_left', 'low_life', 'opponent_raw_lethal_pressure', 'behind_on_board', 'opponent_low_life', 'facing_attack'];
export const STATUSES = ['active', 'proposed', 'achieved', 'completed', 'failed', 'abandoned', 'invalidated'];
const CLOSERS = { achieve: 'achieved', complete: 'completed', fail: 'failed', abandon: 'abandoned', invalidate: 'invalidated' };
const OPS = ['establish', 'keep', 'revise', ...Object.keys(CLOSERS), 'assess', 'intend'];
// Environment 66 (Brad, 2026-12-21): the table read. Facts come from the game (TABLE AT A GLANCE); an assessment is
// his belief about how dangerous one opponent is; an intent is what he means to do about them. Threat and target are
// separate: the biggest threat need not be the best attack.
export const THREAT_LEVELS = ['high', 'medium', 'low'];
export const INTENTS = ['attack', 'disrupt', 'avoid', 'ignore'];
const INTENT_WORDS = { attack: 'send attacks at them', disrupt: 'answer their board with removal or blockers', avoid: "don't provoke them", ignore: 'no special treatment' };
const ENTRY_ID = /^(goal|strategy|objective|plan|task|sequence|policy)[1-9][0-9]*$/u;
const ENTRY_TYPES = ['strategy', 'objective', 'plan', 'task', 'sequence', 'policy'];
const OP_ALIASES = { update: 'revise', remove: 'abandon' };

/**
 * Deterministic alias normalization (environment 39, 2026-12-18), before any validation. Gemma 12B's game
 * 2026-12-18_16-59-14 lost 12 ops to "reason" for "why" ("Explain why this entry ended", repeated across three
 * planning calls) and more to op names it invented: "update", "remove", "task". Only structurally unambiguous aliases
 * are read; each reading is recorded, and the result goes through every existing check.
 * Returns { op, transforms } or { error, fields } for a conflict or an ambiguous alias.
 */
/**
 * Resolve this reply's references (environment 40): labels in "for", "id", "after" and "bind", then card ids in
 * "after". Returns { op } with references rewritten, or { error, fields }. Every resolution is pushed to resolutions as
 * { field, original, resolved, outcome }.
 */
function resolveReplyRefs(ledger, op, { labels, labelCount, isEstablish, resolutions, before, refusedTypes = new Set(), replyTypes = new Set() }) {
  const out = { ...op };
  // Environment 93: what he will do this turn doesn't depend on which entry it is filed under. Replayed on Gemma, 3 of 13
  // good sequences were lost because the objective in the same reply was refused. It goes under the strategy instead.
  if (ledger.sequences && isEstablish && op.type === 'sequence' && op.for != null) {
    const known = labels.get(String(op.for));
    const id = known?.status === 'created' ? known.assigned : String(op.for);
    const entry = find(ledger, id);
    const usable = entry?.status === 'active' && ['strategy', 'objective'].includes(entry.type);
    resolutions.push({ field: 'for', original: String(op.for), resolved: usable ? id : null, outcome: usable ? 'label_resolved' : 'filed_under_strategy' });
    if (usable) out.for = id; else delete out.for;
    return { op: out };
  }
  const one = (field, value) => {
    const v = String(value);
    const known = labels.get(v);
    if (known?.status === 'created') {
      resolutions.push({ field, original: v, resolved: known.assigned, outcome: known.reused ? 'label_resolved_to_existing' : 'label_resolved' });
      return { value: known.assigned };
    }
    if (known?.status === 'failed') {
      resolutions.push({ field, original: v, resolved: null, outcome: 'label_failed' });
      return { error: `"${field}": "${v}" names the entry this reply tried to establish as ${v}, which was refused. It does not mean ${v} from earlier in the game: fix that op first.`, fields: [field] };
    }
    if (labelCount.has(v)) {
      resolutions.push({ field, original: v, resolved: null, outcome: 'label_later' });
      return { error: `"${field}": "${v}" is established later in this reply. List an entry before the ops that point to it.`, fields: [field] };
    }
    // Environment 41: an id that wasn't in the ledger and isn't a label is a guess at how the ledger numbers a new
    // entry. The numbering only holds while every establish of that type in this reply was admitted: after a refusal
    // it shifts, and the guess would bind to the wrong entry. Then it is refused, never guessed. Otherwise the match is
    // recorded as an unlabelled reference.
    // With no establish of that type in the reply it's just a wrong id, and the usual check names the open entries.
    if (before && ENTRY_ID.test(v) && !before.has(v) && replyTypes.has(/^[a-z]+/u.exec(v)[0])) {
      const type = /^[a-z]+/u.exec(v)[0];
      if (find(ledger, v) && !refusedTypes.has(type)) {
        resolutions.push({ field, original: v, resolved: v, outcome: 'unlabelled_new_entry' });
        return { value };
      }
      resolutions.push({ field, original: v, resolved: null, outcome: 'speculative_id' });
      return { error: `"${field}": "${v}" isn't in your ledger${refusedTypes.has(type) ? ` (${/^[aeiou]/u.test(type) ? 'an' : 'a'} ${type} establish earlier in this reply was refused, so new ${type} numbers can't be predicted)` : ''}. To point at an entry you add in this reply, give that establish a label, like "id": "new_${type}", and use the label here.`, fields: [field] };
    }
    return { value };
  };
  for (const field of ['for', 'bind']) {
    if (out[field] == null) continue;
    const r = one(field, out[field]);
    if (r.error) return r;
    out[field] = r.value;
  }
  if (out.lifetime && typeof out.lifetime === 'object' && out.lifetime.bind != null) {
    const r = one('lifetime.bind', out.lifetime.bind);
    if (r.error) return r;
    out.lifetime = { ...out.lifetime, bind: r.value };
  }
  if (!isEstablish && out.id != null) {
    const r = one('id', out.id);
    if (r.error) return r;
    out.id = r.value;
  }
  if (Array.isArray(out.after)) {
    const after = [];
    for (const item of out.after) {
      const r = one('after', item);
      if (r.error) return r;
      let value = String(r.value);
      // "after": ["p45"] names the task that casts card p45: in the same plan, and only if exactly one does.
      if (/^p\d+$/u.test(value)) {
        const plan = out.for != null ? String(out.for) : null;
        const candidates = (ledger.entries ?? []).filter(e => e.type === 'task' && ['active', 'proposed'].includes(e.status)
          && e.parent === plan && (current(e).criteria ?? []).some(c => c.instance === value));
        if (candidates.length !== 1) {
          resolutions.push({ field: 'after', original: value, resolved: null, outcome: candidates.length ? 'card_ambiguous' : 'card_unmatched' });
          return { error: candidates.length
            ? `"after": "${value}" matches ${candidates.map(c => c.id).join(' and ')} in ${plan}. Name the task id.`
            : `"after": "${value}" is a card, and no task in ${plan ?? 'this plan'} names that card. "after" lists task ids, like "task2".`, fields: ['after'] };
        }
        resolutions.push({ field: 'after', original: value, resolved: candidates[0].id, outcome: 'card_resolved' });
        value = candidates[0].id;
      }
      after.push(value);
    }
    out.after = after;
  }
  return { op: out };
}

/**
 * Read tracking (environment 41). Game 2026-12-18_17-47-36 sent "requirements" 7 times; nothing read it, the ops were
 * accepted, and the constraint was lost without a trace. Every field of an op is now tracked as it is read; nested
 * objects (scope, lifetime, condition, exception, provenance, constraint, uses) by path. Arrays are read whole, and
 * criteria are checked against their own schema in criteriaFor.
 */
function trackReads(target, reads, prefix = '') {
  return new Proxy(target, {
    get(t, key, receiver) {
      if (typeof key !== 'string') return Reflect.get(t, key, receiver);
      reads.add(prefix + key);
      const value = Reflect.get(t, key, receiver);
      return value && typeof value === 'object' && !Array.isArray(value) ? trackReads(value, reads, `${prefix}${key}.`) : value;
    },
    has(t, key) { if (typeof key === 'string') reads.add(prefix + key); return Reflect.has(t, key); },
    getOwnPropertyDescriptor(t, key) { if (typeof key === 'string') reads.add(prefix + key); return Reflect.getOwnPropertyDescriptor(t, key); },
  });
}

const meaningful = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)
  && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

function unreadFields(op, reads, prefix = '') {
  const out = [];
  for (const [key, value] of Object.entries(op ?? {})) {
    if (!meaningful(value)) continue;
    const path = prefix + key;
    if (!reads.has(path)) { out.push(path); continue; }
    if (value && typeof value === 'object' && !Array.isArray(value)) out.push(...unreadFields(value, reads, `${path}.`));
  }
  return out;
}

const FIELD_HINTS = {
  source: '"sources" takes rule ids (rule:702.1); put your reasoning in "why"',
  reason: 'use "why"',
  note: 'use "why"',
  requirement: 'use "requires"',
  parent: 'use "for"',
  card: 'use "cards"',
  priority: 'only policies take "priority"',
  steps: 'a plan is one line of "text"; give each step its own task (with "after" for the order)',
  tasks: 'establish each task as its own op',
  authority: 'authority is stamped by the runtime from who issued the op and its strength; it can\'t be claimed',
};

function unreadText(op, unread, reads) {
  const what = `${op.op ?? 'op'}${op.type ? ` ${op.type}` : ''}${op.id ? ` ${op.id}` : ''}`;
  const hints = unread.map(f => FIELD_HINTS[f] ? ` ${f}: ${FIELD_HINTS[f]}.` : '').join('');
  const used = [...reads].filter(r => !r.includes('.') && op[r] !== undefined && !unread.includes(r));
  return `${unread.map(f => `"${f}"`).join(', ')} ${unread.length > 1 ? 'were' : 'was'} not read on this ${what}, so ${unread.length > 1 ? 'they' : 'it'} would be lost and the op is refused.${hints} Fields read here: ${used.map(f => `"${f}"`).join(', ') || 'none'}.`;
}

function slotCopied(value, path = '') {
  if (typeof value === 'string') return /^<[^<>]+>$/u.test(value.trim()) ? { path: path || 'a field', value: value.trim() } : null;
  if (Array.isArray(value)) { for (const [i, v] of value.entries()) { const hit = slotCopied(v, `${path}[${i}]`); if (hit) return hit; } return null; }
  if (value && typeof value === 'object') { for (const [k, v] of Object.entries(value)) { const hit = slotCopied(v, path ? `${path}.${k}` : `"${k}"`); if (hit) return hit; } }
  return null;
}

/** "report" and other invented ops: name the op he used and the one that does what he meant. */
function unknownOpText(op) {
  const name = String(op.op ?? '');
  const id = op.id ?? op.report ?? null;
  const hint = op.report != null || /^(report|done|finish|success)$/iu.test(name)
    ? ` To record that ${id ?? 'an entry'} is done, use {"op": "complete", "id": "${id ?? 'task1'}", "why": "..."}; the game's evidence confirms it.`
    : /^(?:close|end|finish_plan|drop)$/iu.test(name)
      ? ` Say how ${id ?? 'it'} ends: "complete" (it is done), "abandon" (no longer worth doing) or "fail" (it can't happen any more).` : '';
  return `${name ? `"${name}"` : 'A missing "op"'} is not an op (one of ${OPS.join(', ')}).${hint}`;
}

export function normalizeOp(raw, ledger = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { op: raw, transforms: [] };
  let op = { ...raw };
  const transforms = [];
  // Environment 64: Gemma 12B wrote the op as a key in a four-player game (2026-12-21_21-42-38, 79 ops refused):
  // {"keep": {"id": "task1", ...}} and {"keep": "strategy1", "reason": ...}. With no "op" and exactly one key that
  // names an op, holding an object or an id, that key is the op.
  if (op.op == null) {
    const named = Object.keys(op).filter(key => OPS.includes(key.trim().toLowerCase()) || OP_ALIASES[key.trim().toLowerCase()]);
    const value = named.length === 1 ? op[named[0]] : undefined;
    if (value && typeof value === 'object' && !Array.isArray(value) && value.op == null && Object.keys(op).length === 1) {
      transforms.push(`{"${named[0]}": {...}} read as "op": "${named[0]}"`);
      op = { op: named[0], ...value };
    } else if (typeof value === 'string' && value.trim() && op.id == null) {
      transforms.push(`"${named[0]}": "${value}" read as "op": "${named[0]}", "id": "${value}"`);
      const { [named[0]]: _, ...rest } = op;
      op = { op: named[0], id: value.trim(), ...rest };
    }
  }
  const name = String(op.op ?? '').trim().toLowerCase();
  // Op names.
  if (OP_ALIASES[name]) {
    transforms.push(`op "${op.op}" read as "${OP_ALIASES[name]}"`);
    op.op = OP_ALIASES[name];
  } else if (ENTRY_TYPES.includes(name)) {
    // {"op": "task", ...} means establishing a task only when nothing points elsewhere: no other type, no existing id.
    if (op.type != null && String(op.type).toLowerCase() !== name) {
      return { error: `"op": "${op.op}" with "type": "${op.type}" is ambiguous. To add a ${name}, use {"op": "establish", "type": "${name}", ...}${op.type === 'cast' ? '; "cast" belongs in "criteria": [{"kind": "cast", "name": ...}]' : ''}.`, fields: ['op', 'type'] };
    }
    const named = op.id != null && ledger ? find(ledger, String(op.id)) : null;
    if (named && ['active', 'proposed'].includes(named.status)) {
      return { error: `"op": "${op.op}" names ${op.id}, which already exists. To change it use {"op": "revise", "id": "${op.id}", ...}; to add a new ${name}, use {"op": "establish", "type": "${name}"} with no "id".`, fields: ['op', 'id'] };
    }
    transforms.push(`op "${op.op}" read as establish type ${name}`);
    op.op = 'establish';
    op.type = name;
  }
  // Environment 41: an establish with no "type" whose id names one ("id": "objective5") is that type.
  if (String(op.op ?? '').trim().toLowerCase() === 'establish' && op.type == null && op.id != null) {
    const prefix = /^(strategy|objective|plan|task|sequence|policy)[1-9][0-9]*$/u.exec(String(op.id))?.[1];
    if (prefix) { op.type = prefix; transforms.push(`"type" read as "${prefix}" from "id": "${op.id}"`); }
  }
  // Environment 41: Gemma wrote its labels as "plan_id": "plan2" on a plan establish (6 times across its games), and
  // repeated the parent as "objective_id" beside "for". Read only where the meaning is fixed by the op's own type.
  if (String(op.op ?? '').trim().toLowerCase() === 'establish' && op.type) {
    const own = `${String(op.type).toLowerCase()}_id`;
    if (op[own] != null) {
      if (op.id != null && String(op.id) !== String(op[own])) {
        return { error: `"id": "${op.id}" and "${own}": "${op[own]}" differ. Send one "id" as this entry's label.`, fields: ['id', own] };
      }
      transforms.push(`"${own}" read as "id" (a label for this reply)`);
      op.id = op[own];
      delete op[own];
    }
    const parentKey = COMMANDER_PARENTS[String(op.type).toLowerCase()] ? `${COMMANDER_PARENTS[String(op.type).toLowerCase()]}_id` : null;
    if (parentKey && op[parentKey] != null) {
      if (op.for != null && String(op.for) !== String(op[parentKey])) {
        return { error: `"for": "${op.for}" and "${parentKey}": "${op[parentKey]}" differ. Send one "for".`, fields: ['for', parentKey] };
      }
      transforms.push(`"${parentKey}" read as "for"`);
      op.for = op[parentKey];
      delete op[parentKey];
    }
  }
  // Environment 41: "requirements" was dropped unread 7 times in game 2026-12-18_17-47-36; it means "requires".
  if (op.requirements !== undefined) {
    if (op.requires !== undefined && JSON.stringify(op.requires) !== JSON.stringify(op.requirements)) {
      return { error: `Both "requires" and "requirements" are given with different values on ${op.id ?? 'this op'}. Send one "requires".`, fields: ['requires', 'requirements'] };
    }
    transforms.push('"requirements" read as "requires"');
    op.requires = op.requirements;
    delete op.requirements;
  }
  // Environment 42: "source": ["m98"] (game 2026-12-18_18-51-27) is "sources" when every item is a source id; free
  // text ("standard_burn_play", "knowledge") stays unread and is refused.
  if (op.source !== undefined) {
    const list = Array.isArray(op.source) ? op.source.map(String) : [String(op.source)];
    if (list.length && list.every(s => SOURCE_ID.test(s.trim()))) {
      if (op.sources !== undefined && JSON.stringify(op.sources) !== JSON.stringify(op.source)) {
        return { error: `Both "sources" and "source" are given with different values on ${op.id ?? 'this op'}. Send one "sources".`, fields: ['sources', 'source'] };
      }
      transforms.push('"source" read as "sources" (every item is a source id)');
      op.sources = list.map(s => s.trim());
      delete op.source;
    }
  }
  // Environment 44: criteria sent keyed by kind (game 2026-12-18_19-09-02, after the examples were cut):
  // {"life": {"player": "opponent", "max": 4}} or {"cast": "p14"}. Read only when the shape fixes the meaning; every
  // field still goes through the criterion schema.
  if (op.criteria !== undefined) {
    const read = readCriteriaShape(op.criteria);
    if (read.transforms.length) { op.criteria = read.criteria; transforms.push(...read.transforms); }
  }
  // "why" aliases.
  const why = op.why != null ? words(String(op.why)) : '';
  const reason = op.reason != null ? words(String(op.reason)) : '';
  if (reason) {
    if (why && why !== reason) {
      return { error: `Both "why" and "reason" are given with different text on ${op.id ?? 'this op'}. Send one "why".`, fields: ['why', 'reason'] };
    }
    transforms.push('"reason" read as "why"');
    op.why = reason;
    delete op.reason;
  }
  const kind = String(op.op ?? '').trim().toLowerCase();
  const note = op.note != null ? words(String(op.note)) : '';
  // "note" only where "why" is the op's sole text: closing an entry, with no "why" or "reason" given.
  if (note && !op.why && Object.hasOwn(CLOSERS, kind)) {
    transforms.push('"note" read as "why" (the only text on a closing op)');
    op.why = note;
    delete op.note;
  }
  // Environment 91: a "note" beside a "why" is more of the reason.
  if (note && op.why && ['revise', 'assess', 'keep'].includes(kind)) {
    transforms.push('"note" added to "why"');
    op.why = `${words(String(op.why))} ${note}`.slice(0, 400);
    delete op.note;
  }
  return { op, transforms };
}
const BIND_ID = /^(?:game|turn|(?:strategy|objective|plan)[1-9][0-9]*)$/u;
// Environment 42: a knowledge id starts k<digit> or k_ (k3@r1, k_7ab7f9f0-818@r5); "knowledge" alone is not a citation.
const SOURCE_ID = /^(?:k[0-9_][a-z0-9_-]*(?:@r\d+)?|knowledge:[a-z0-9_-]+(?:@r\d+)?|m\d+(?:@r\d+)?|rule:[0-9.a-z]+)$/iu;
const CARD_ID = /^p[0-9]+$/u;
const COMMANDER_PARENTS = { strategy: 'goal', objective: 'strategy', plan: 'objective', task: 'plan', sequence: null, policy: null };
const COMMANDER_LIMITS = { strategy: 1, objective: 3, plan: 4, task: 5, sequence: 1, policy: 5 };
/** Environment 93: a hold lasts this many rounds unless he renews it (29 accepted holds in the environment-90 batch: 11
 * lasted five turns or more, 8 were still on at the end). */
export const HOLD_ROUNDS = 3;
/** "when" tags that stop being true as the game goes on, so a hold under only these already says when it ends. */
const SELF_ENDING_TAGS = new Set(['early_game', 'mid_game', 'mana_short']);
const COMMANDER_PROPOSED_LIMITS = { objective: 3 };
const NON_PRIORITY_OPEN_DECISIONS = new Set([
  'declare_attackers', 'declare_blockers', 'mulligan', 'target', 'discard', 'mana', 'combat', 'choice', 'boolean', 'multi_amount',
]);
const VACUOUS_POLICY_TEXT = /^(?:no policy|none|n\/a|na|nothing|null|empty|default|no policies|-)$/iu;
const GAIN_CONTROL_INTENT = /\b(?:steal|gain control|take control|control magic|commandeer|act of treason|claim)\b/iu;

export function createLedger({ commander = false, sequences = false } = {}) {
  if (commander) return {
    commander: true,
    // Environment 93: strategy, objective, sequence and policy. Ledgers without it are the plan-and-task ones before it.
    ...(sequences && { sequences: true, step_failures: [], sequence_state: { locked_turn: null, returns: { turn: null, count: 0 }, waiting: null } }),
    revision: 1,
    entries: [{ id: 'goal1', type: 'goal', status: 'active', established_turn: null, closed_turn: null,
      versions: [{ v: 1, text: 'Win the current game' }], history: [] }],
    next: { strategy: 1, objective: 1, plan: 1, task: 1, ...(sequences && { sequence: 1 }), policy: 1 }, flags: [], nextFlag: 1,
    table: {},
  };
  return { revision: 1, entries: [], next: { goal: 1, plan: 1 }, flags: [], nextFlag: 1 };
}

const clone = (ledger) => structuredClone(ledger);
const find = (ledger, id) => ledger.entries.find((e) => e.id === id);
const active = (ledger, type) => ledger.entries.filter((e) => e.status === 'active' && (!type || e.type === type));
const proposed = (ledger, type) => ledger.entries.filter((e) => e.status === 'proposed' && (!type || e.type === type));
const working = (ledger, type) => ledger.entries.filter((e) => (e.status === 'active' || e.status === 'proposed') && (!type || e.type === type));
const current = (entry) => entry.versions.at(-1);
function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const was = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = was;
    }
  }
  return row[b.length];
}
/** Two texts that say the same thing: the same words, ignoring order, case, punctuation and filler (environment 82). */
const FILLER = new Set(['a', 'an', 'the', 'to', 'of', 'or', 'and', 'my', 'it', 'with', 'for', 'on', 'one']);
export function sameIntent(a, b) {
  const bag = t => new Set(String(t ?? '').toLowerCase().replace(/[^a-z0-9\s]/gu, ' ').split(/\s+/u).filter(w => w && !FILLER.has(w)));
  const x = bag(a); const y = bag(b);
  if (!x.size || !y.size) return false;
  const shared = [...x].filter(w => y.has(w)).length;
  return shared / Math.max(x.size, y.size) >= 0.85;
}
const words = (s) => (typeof s === 'string' ? s.trim() : '');
const normText = (s) => words(s).toLowerCase().replace(/\s+/gu, ' ');

/** His own cards on the board, by id: { p13: { name, zone: 'hand' | 'battlefield', creature } }. */
export function myCards(board) {
  const me = (board || []).find((pl) => pl.is_you);
  const cards = {};
  if (!me) return { cards, me: null };
  for (const c of me.hand || []) cards[c.id] = { name: c.name, zone: 'hand',
    ...(c.is_land ? { land: true } : c.mana_cost ? { spell: true } : {}) };
  for (const c of me.battlefield || []) cards[c.id] = { name: c.name, zone: 'battlefield', creature: c.power != null };
  return { cards, me };
}

// Environment 47 (Brad): a hold policy says which actions it holds. play_land and cast keep a card in hand (activate
// there is channel or cycling); activate and spend_mana keep a permanent's ability or mana. A hold without "actions"
// keeps its old meaning: a card in hand, not played, cast or activated.
const HAND_ACTIONS = new Set(['play_land', 'cast', 'activate']);
const FIELD_ACTIONS = new Set(['activate', 'spend_mana']);
export const DEFAULT_HOLD_ACTIONS = ['play_land', 'cast', 'activate'];

/**
 * Environment 48: the default follows the held cards' type. A hold on Fatal Push read "hold play_land/cast/activate
 * (default)" (2026-12-18_21-12-41): play_land on a spell is noise that can make a land look held. Lands default to
 * play_land, spells to cast/activate (activate covers channel and cycling), a mix of both to all three; still marked
 * "defaulted". A card is a land when the bridge says is_land and a spell when it has a mana cost; a card with
 * neither is unknown, and any unknown card keeps all three, so a land is never left unheld by a guess.
 */
export function defaultHoldActions(cards, board) {
  const known = myCards(board).cards;
  const types = cards.map(c => known[c.id]);
  if (!types.length || types.some(t => !t || (!t.land && !t.spell))) return [...DEFAULT_HOLD_ACTIONS];
  if (types.every(t => t.land)) return ['play_land'];
  if (types.every(t => t.spell)) return ['cast', 'activate'];
  return [...DEFAULT_HOLD_ACTIONS];
}

function checkCards(op, kind, board, { actions = null } = {}) {
  const list = op.cards == null ? [] : Array.isArray(op.cards) ? op.cards.map((c) => String(c).trim()) : String(op.cards).split(',').map((c) => c.trim()).filter(Boolean);
  if (kind === 'open') {
    if (list.length) return { error: 'an open plan names no cards; give it kind hold, use, protect or defend to tie it to cards' };
    return { cards: [] };
  }
  if (!list.length || list.length > LIMITS.cards) return { error: `a ${kind} plan names 1 to ${LIMITS.cards} of your card ids in "cards"` };
  const { cards } = myCards(board);
  const out = [];
  for (const id of list) {
    if (!CARD_ID.test(id)) return { error: `"${id}" is not a card id (they look like p13)` };
    const card = cards[id];
    if (!card) return { error: `${id} is not in your hand or on your battlefield${list.length > 1 ? `; leave it out of "cards"` : ''}` };
    if (kind === 'hold' && !actions && card.zone !== 'hand') return { error: `a hold plan keeps cards in hand; ${id} ${card.name} is on the battlefield (protect keeps a creature out of combat; defend keeps it home to block)` };
    if (kind === 'hold' && actions) {
      const fits = card.zone === 'hand' ? actions.some(a => HAND_ACTIONS.has(a)) : actions.some(a => FIELD_ACTIONS.has(a));
      if (!fits) return { error: card.zone === 'hand'
        ? `${id} ${card.name} is in your hand; a hold on it takes "actions" "play_land", "cast" or "activate" (spend_mana is for permanents you control)`
        : `${id} ${card.name} is on the battlefield; a hold on it takes "actions" "activate" or "spend_mana" (play_land and cast are for cards in hand; protect keeps a creature out of combat, defend keeps it home to block)` };
    }
    if (kind === 'protect' && !(card.zone === 'battlefield' && card.creature)) return { error: `a protect plan keeps creatures out of combat; ${id} ${card.name} is not a creature you control` };
    if (kind === 'defend' && !(card.zone === 'battlefield' && card.creature)) return { error: `a defend plan keeps creatures home to block; ${id} ${card.name} is not a creature you control` };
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

/**
 * A card reference in a criterion (environment 37, 2026-12-18). Gemma 12B wrote {"name": "p10 Arid Mesa"}: no card has
 * that name, so the task never completed and the task waiting on it stayed blocked all game (2026-12-18_16-30-00).
 * - "p10 Arid Mesa" (or "Arid Mesa (p10)") where p10 is a visible Arid Mesa: the instance, {name, instance, ref_from}.
 * - an id that is not visible, or names another card: refused (ambiguous), with what p10 is.
 * - a bare name: kept when a visible card or the catalog knows it; refused when neither does (tokens are exempt).
 */
export function cardReference(raw, board) {
  const text = words(raw);
  // A bare id ("p53") names the visible card it is (environment 39).
  if (/^p\d+$/u.test(text)) {
    const card = (board ?? []).flatMap(seat => ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone']
      .flatMap(zone => (Array.isArray(seat?.[zone]) ? seat[zone] : []))).find(c => String(c.id) === text);
    return card ? { name: words(card.name), instance: text, ref_from: text } : { error: `"${text}" is an id that isn't visible now. Use the card's name.` };
  }
  const lead = /^(p\d+)\s*[:\-–]?\s+(.+)$/u.exec(text);
  const trail = /^(.+?)\s*\((p\d+)\)$/u.exec(text);
  const m = lead ? [null, lead[1], lead[2]] : trail ? [null, trail[2], trail[1]] : null;
  const visible = (board ?? []).flatMap(seat => ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone']
    .flatMap(zone => (Array.isArray(seat?.[zone]) ? seat[zone] : [])));
  if (m) {
    const [, id, name] = m;
    const card = visible.find(c => String(c.id) === id);
    if (card && words(card.name).toLowerCase() === words(name).toLowerCase()) return { name: words(card.name), instance: id, ref_from: text };
    // Environment 82 (harness report): "p56 Underground Mortary" for p56 Underground Mortuary is a typo, not another
    // card: within two letters of the id's own name, the id wins (2026-12-23_22-39-11 plan #15).
    if (card && name.length >= 6 && editDistance(words(card.name).toLowerCase(), words(name).toLowerCase()) <= 2) {
      return { name: words(card.name), instance: id, ref_from: text };
    }
    return { error: card
      ? `"${text}": ${id} is ${card.name}, not ${name}. Give the card name alone ("${words(name)}") for any copy, or its own id.`
      : `"${text}": ${id} isn't visible now. Give the card name alone ("${words(name)}") for any copy.` };
  }
  if (!text || visible.some(c => words(c.name).toLowerCase() === text.toLowerCase()) || /\btoken\b/iu.test(text)) return { name: text };
  let catalog = null;
  try { catalog = loadCatalog(); } catch { return { name: text }; }
  if (cardByName(catalog, text)) return { name: text };
  // Environment 89: "Urborg, Tomb of Yawmoth" is the Urborg he can see: within two letters of exactly one visible name.
  const near = text.length >= 6 ? [...new Set(visible.map(c => words(c.name)))].filter(name => editDistance(name.toLowerCase(), text.toLowerCase()) <= 2) : [];
  if (near.length === 1) return { name: near[0] };
  return { error: `No card is named "${text}". Use a card's exact name, without its id.` };
}

const CRITERION_KINDS = ['control', 'life', 'cast', 'zone_count', 'counters'];
/** Zones whose cards XMage shows for both seats (environment 46). Hands and libraries are hidden or counted only. */
export const VISIBLE_ZONES = ['graveyard', 'exile'];
/** Environment 89: a hand's size is public (every seat shows hand_size); its cards are not, so it takes no "name". */
const COUNTED_ZONES = [...VISIBLE_ZONES, 'hand'];

function readCardCounters(card, counterName = '') {
  const raw = card?.counters;
  if (!raw) return 0;
  const want = words(counterName).toLowerCase();
  if (Array.isArray(raw)) {
    if (!want) return raw.reduce((sum, x) => sum + (Number(x?.count) || 0), 0);
    return raw.reduce((sum, x) => sum + (words(x?.name).toLowerCase() === want ? (Number(x?.count) || 0) : 0), 0);
  }
  if (typeof raw === 'object') {
    if (!want) return Object.values(raw).reduce((sum, v) => sum + (Number(v) || 0), 0);
    for (const [k, v] of Object.entries(raw)) {
      if (words(k).toLowerCase() === want) return Number(v) || 0;
    }
  }
  return 0;
}

/**
 * A counters criterion against the visible board: { count, cards } or null when the seat/battlefield isn't present.
 * Returns the highest counter total among matching permanents (0 when none are on the battlefield).
 */
export function permanentCounters(rule, board) {
  const seats = criterionSeats(rule, board);
  if (!seats.length || !seats.some(s => Array.isArray(s.battlefield))) return null;
  const rows = seats.map(seat => {
    const counts = (seat.battlefield ?? []).filter(card => {
      if (rule.instance && String(card.id) !== rule.instance) return false;
      return !rule.name || words(card?.name).toLowerCase() === rule.name.toLowerCase();
    }).map(card => ({ id: card.id ?? null, name: card.name, count: readCardCounters(card, rule.counter) }));
    return { seat, counts, value: counts.length ? Math.max(...counts.map(c => c.count)) : 0 };
  });
  // At a pod, a seat without the card says nothing about it. Codex's Saheeli had seven loyalty and read as 0, because "at most
  // three" took the lowest of three opponents and two of them had no Saheeli (environment 125).
  const holders = rule.name || rule.instance ? rows.filter(row => row.counts.length) : [];
  const best = bestSeat(rule, holders.length ? holders : rows);
  return { count: best.value, cards: best.counts, ...(rows.length > 1 && { seat: best.seat.name }) };
}
export const countersMet = (rule, n) => (rule.max != null ? n <= rule.max : n >= rule.min);

function controlMatchesOnBoard(rule, board) {
  const seats = criterionSeats(rule, board);
  if (!seats.length || !seats.some(s => Array.isArray(s.battlefield))) return null;
  const rows = seats.map(seat => {
    const value = controlMatchesOnSeat(rule, seat);
    return { seat, matching: value, value: value.length };
  });
  // A "count" needs that many on one opponent's battlefield, a "max" holds when one opponent has at most that many.
  const best = bestSeat(rule.count != null ? { min: rule.count } : rule, rows);
  return Object.assign(best.matching, rows.length > 1 ? { seat: best.seat.name } : {});
}

function controlMatchesOnSeat(rule, seat) {
  const matching = (seat.battlefield ?? []).filter(card => {
    if (rule.exclude && words(card.name).toLowerCase() === rule.exclude.toLowerCase()) return false;
    if (rule.untapped && card.tapped !== false) return false;
    if (rule.instance && String(card.id) !== rule.instance) return false;
    if (rule.name) return words(card.name).toLowerCase() === rule.name.toLowerCase();
    if (rule.type && Array.isArray(card.card_types)) return card.card_types.some(type => type.toLowerCase() === rule.type.toLowerCase());
    const typeLine = words(card.type_line);
    if (!typeLine && rule.type?.toLowerCase() === 'creature') return card.power != null && card.toughness != null;
    if (!typeLine && rule.type?.toLowerCase() === 'land') return card.is_land === true;
    const part = typeLine.split(/\s+[—–-]\s+/u)[rule.subtype ? 1 : 0];
    return Boolean(part?.toLowerCase().split(/\s+/u).includes((rule.type ?? rule.subtype).toLowerCase()));
  });
  return matching;
}

/**
 * Returns a short description when every criterion in an established objective/task is already satisfied on the
 * visible board (so the entry would auto-close on the very next observation). Returns null if any criterion is
 * unmet, unverifiable, or event-based ("cast").
 */
/**
 * Temporal modes for an objective (environment 57, Brad 2026-12-20: "A currently satisfied condition is not
 * necessarily a completed objective"). Achieve, maintain, preserve until a future event, verify after it:
 *   achieve   the default and the old meaning: completes when the criteria first hold; refused if they hold already.
 *   maintain  keeps something already true: fails the first time a criterion is read as not holding; never
 *             completes on its own (its parent's ending closes it).
 *   until     maintain until "until" happens, then completes if it held the whole time.
 *   verify    checked once when "until" happens, whatever happens before; it may be false now.
 * A criterion that can't be read (a life total missing from the observation) is never a violation.
 * Ten "already met" refusals in the recorded games were goals like "Keep our life above zero through Mage's next
 * combat" (2026-12-20_17-21-56 plans #24, #31, #32).
 */
export const TEMPORAL_MODES = ['achieve', 'maintain', 'until', 'verify'];
export const TEMPORAL_EVENTS = ['end_of_combat', 'end_of_opponent_combat', 'end_of_turn', 'my_next_turn', 'opponent_next_turn'];

export function temporalSpec(type, op, criteria, board, { previous = null } = {}) {
  const rawMode = op.mode ?? previous?.mode ?? 'achieve';
  let mode = String(rawMode).trim().toLowerCase();
  if (!TEMPORAL_MODES.includes(mode)) return { error: `"mode" is one of ${TEMPORAL_MODES.join(', ')} ("${rawMode}" isn't).` };
  const rawUntil = op.until ?? (op.mode == null ? previous?.until : undefined);
  let until = rawUntil == null || rawUntil === '' ? null : String(rawUntil).trim().toLowerCase();
  // Environment 91: against one opponent, their turn ends when his begins (refused 27 times in 82 games).
  if (/^end_of_(?:the_)?opponents?_(?:next_)?turn$/u.test(until ?? '') && (board ?? []).filter(seat => seat && !seat.is_you).length <= 1) until = 'my_next_turn';
  if (mode === 'achieve' && op.until == null) return { mode, until: null };
  if (type !== 'objective') return { error: `"mode" and "until" belong to objectives; a ${type} is one thing that happens, so it always means achieve.` };
  // Environment 89: "maintain" with an end event is what "until" means.
  if (op.mode != null && mode === 'maintain' && TEMPORAL_EVENTS.includes(until)) mode = 'until';
  if (mode === 'achieve' || mode === 'maintain') {
    if (until) return { error: `"until" goes with mode "until" or "verify"; ${mode} has no end event. For a condition that must hold up to an event, use "mode": "until".` };
  } else if (!TEMPORAL_EVENTS.includes(until ?? '')) {
    return { error: `mode "${mode}" needs "until": one of ${TEMPORAL_EVENTS.join(', ')}${until ? ` ("${until}" isn't)` : ''}.` };
  }
  if (mode !== 'achieve' && criteria.some(c => c.kind === 'cast')) return { error: `A cast happens once, so it can only be achieved; mode "${mode}" needs criteria about the board (life, control, zone_count, counters).` };
  if ((mode === 'maintain' || mode === 'until') && Array.isArray(board) && criteria.length && !describeCriteriaAlreadyMet(criteria, board)) {
    return { error: `mode "${mode}" keeps something that is already true, and these criteria don't hold on the board now. To make them true, leave "mode" out (achieve); to check them at an event, use "mode": "verify".` };
  }
  return { mode, until };
}

/**
 * Whether an objective's "until" event has happened, read from the observation stream's turn structure. The first
 * observation after the objective is active anchors it; events are judged against that anchor. Mutates
 * entry.temporal. Returns the event's evidence, or null.
 */
export function temporalEvent(entry, until, clock, board) {
  if (!clock || clock.turn == null || !clock.active) return null;
  const me = (board ?? []).find(s => s?.is_you)?.name ?? null;
  const key = c => `${c.turn}:${c.active}`;
  const inCombat = clock.phase === 'Combat' && clock.step !== 'End Combat';
  const combatOver = clock.step === 'End Combat' || ['Postcombat Main', 'End'].includes(clock.phase);
  const t = entry.temporal ??= { anchor: { turn: clock.turn, active: clock.active, phase: clock.phase ?? null, step: clock.step ?? null } };
  const turnChanged = key(clock) !== key(t.anchor);
  const opponentsTurn = me != null && clock.active !== me;
  if (inCombat || (clock.phase === 'Combat' && !t.combat)) {
    t.combat ??= key(clock);
    if (opponentsTurn) t.opponent_combat ??= key(clock);
  }
  const ended = (seen) => seen && (key(clock) !== seen || combatOver);
  let happened = false;
  if (until === 'end_of_turn') happened = turnChanged;
  else if (until === 'my_next_turn') happened = turnChanged && me != null && clock.active === me;
  else if (until === 'opponent_next_turn') happened = turnChanged && opponentsTurn;
  else if (until === 'end_of_combat') happened = Boolean(ended(t.combat));
  else if (until === 'end_of_opponent_combat') happened = Boolean(ended(t.opponent_combat));
  return happened ? { source: 'turn_structure', event: until, turn: clock.turn, active: clock.active, phase: clock.phase ?? null, step: clock.step ?? null } : null;
}

export function describeCriteriaAlreadyMet(criteria, board) {
  if (!Array.isArray(criteria) || !criteria.length || !Array.isArray(board)) return null;
  const player = board.find(s => s?.is_you);
  if (!player) return null;
  const parts = [];
  for (const rule of criteria) {
    if (rule.kind === 'cast') return null;
    if (rule.kind === 'life') {
      const seat = rule.player === 'opponent' ? lifeSeat(rule, board) : player;
      const life = Number(seat?.life);
      if (!Number.isFinite(life)) return null;
      const met = rule.max != null ? life <= rule.max : life >= rule.min;
      if (!met) return null;
      parts.push(`${rule.player === 'opponent' ? "the opponent's" : 'your'} life is already ${life}`);
      continue;
    }
    if (rule.kind === 'zone_count') {
      const seen = zoneCount(rule, board);
      if (!seen || !zoneMet(rule, seen.count)) return null;
      parts.push(`${rule.player === 'opponent' ? "the opponent's" : 'your'} ${rule.zone}${rule.name ? ` "${rule.name}"` : ''} count is already ${seen.count}`);
      continue;
    }
    if (rule.kind === 'counters') {
      const seen = permanentCounters(rule, board);
      if (!seen || !countersMet(rule, seen.count)) return null;
      parts.push(`${rule.name}${rule.counter ? ` ${rule.counter}` : ''} counters are already ${seen.count}`);
      continue;
    }
    if (rule.kind === 'control') {
      const matching = controlMatchesOnBoard(rule, board);
      if (!matching) return null;
      const notMet = rule.max != null ? matching.length > rule.max : matching.length < rule.count;
      if (notMet) return null;
      // A card name stays as written; a type or subtype reads as a plural unless there is exactly one.
      const what = rule.name ?? `${rule.subtype ?? rule.type ?? 'permanent'}${matching.length === 1 ? '' : 's'}`;
      parts.push(`${rule.player === 'opponent' ? 'the opponent already controls' : 'you already control'} ${matching.length} ${what}`);
      continue;
    }
    return null;
  }
  return parts.length ? parts.join('; ') : null;
}

/**
 * A zone_count criterion against the visible board (environment 46): { count, cards } or null when the seat or the
 * zone isn't in the observation. Missing is never read as zero.
 */
export function zoneCount(rule, board) {
  if (rule.zone === 'hand') {
    const hands = criterionSeats(rule, board).map(seat => ({ seat, value: Number.isInteger(seat?.hand_size) ? seat.hand_size : Array.isArray(seat?.hand) ? seat.hand.length : null }))
      .filter(row => row.value != null);
    const best = bestSeat(rule, hands);
    return best ? { count: best.value, cards: [], ...(hands.length > 1 && { seat: best.seat.name }) } : null;
  }
  const rows = criterionSeats(rule, board).filter(seat => Array.isArray(seat?.[rule.zone])).map(seat => {
    const cards = seat[rule.zone].filter(c => !rule.name || words(c?.name).toLowerCase() === rule.name.toLowerCase());
    return { seat, cards, value: cards.length };
  });
  const best = bestSeat(rule, rows);
  if (!best) return null;
  return { count: best.value, cards: best.cards.map(c => ({ id: c.id ?? null, name: c.name })), ...(rows.length > 1 && { seat: best.seat.name }) };
}
export const zoneMet = (rule, n) => (rule.max != null ? n <= rule.max : n >= rule.min);

/**
 * Advisory only (environment 46): an objective or task whose text names a graveyard or exile while none of its criteria
 * counts a zone. "Limit opponent's graveyard access" closed in 2026-12-18_19-40-40 on "control Nethergoyf". This never
 * changes verification or refuses anything; it is shown in the planner and counted in the scorecard.
 */
export function criteriaAdvisories(type, text, criteria = []) {
  if (!['objective', 'task'].includes(type) || !criteria.length) return [];
  const zone = /\b(graveyards?|yards?|exile[ds]?)\b/iu.exec(String(text ?? ''))?.[1];
  if (!zone || criteria.some(c => c.kind === 'zone_count')) return [];
  return [`the text names a ${/exile/iu.test(zone) ? 'exile' : 'graveyard'}, but no criterion counts a zone: completion will be judged on ${[...new Set(criteria.map(c => c.kind))].join(' and ')} only`];
}
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** One criterion keyed by its kind, read as {"kind": ...}; null when the shape doesn't fix the meaning. */
function keyedCriterion(c) {
  if (!isPlainObject(c) || c.kind !== undefined) return null;
  const keys = Object.keys(c);
  if (keys.length !== 1 || !CRITERION_KINDS.includes(keys[0])) return null;
  const kind = keys[0];
  const value = c[kind];
  if (kind === 'cast' && typeof value === 'string' && value.trim()) return { kind, name: value.trim() };
  if (kind === 'cast' && isPlainObject(value) && Object.keys(value).length === 1 && typeof (value.name ?? value.card) === 'string') {
    return { kind, name: String(value.name ?? value.card).trim() };
  }
  if (isPlainObject(value) && value.kind === undefined) return { kind, ...value };
  return null;
}

/** Environment 44: a single criterion object, or criteria keyed by kind, as the list the contract takes. */
function readCriteriaShape(criteria) {
  const transforms = [];
  let list = criteria;
  if (isPlainObject(criteria)) {
    if (criteria.kind !== undefined) { list = [criteria]; transforms.push('a single criterion object read as a list of one'); }
    else {
      const one = keyedCriterion(criteria);
      if (one) { list = [one]; transforms.push(`criteria keyed by "${one.kind}" read as [{"kind": "${one.kind}", ...}]`); }
      return { criteria: one ? list : criteria, transforms };
    }
  }
  if (Array.isArray(list)) {
    list = list.map(c => {
      const one = keyedCriterion(c);
      if (one) transforms.push(`criterion keyed by "${one.kind}" read as {"kind": "${one.kind}", ...}`);
      return one ?? c;
    });
  }
  return { criteria: list, transforms };
}

const CRITERION_FIELDS = {
  life: ['kind', 'player', 'opponent', 'max', 'min'],
  cast: ['kind', 'name', 'spell', 'instance', 'target', 'ref_from'],
  control: ['kind', 'player', 'opponent', 'name', 'subtype', 'type', 'count', 'max', 'untapped', 'exclude', 'instance', 'ref_from', 'normalized'],
  zone_count: ['kind', 'player', 'opponent', 'zone', 'name', 'max', 'min', 'normalized'],
  counters: ['kind', 'player', 'opponent', 'name', 'counter', 'min', 'max', 'instance', 'ref_from', 'normalized'],
};

/**
 * The opponent a criterion names, if any: "opponent": "<name>", or a player's name given as "player". Checked against
 * the opponents on the board when there is one; without a board the name is kept as written.
 */
function namedOpponent(rule, board) {
  if (!isPlainObject(rule)) return {};
  const raw = words(String(rule.opponent ?? ''));
  const asPlayer = words(String(rule.player ?? ''));
  const wanted = raw || (asPlayer && !['you', 'opponent'].includes(asPlayer.toLowerCase()) ? asPlayer : '');
  if (!wanted) return {};
  const seats = (board ?? []).filter(seat => seat && !seat.is_you);
  if (!seats.length) return { name: wanted };
  const hit = seats.find(seat => String(seat.name).toLowerCase() === wanted.toLowerCase());
  if (hit) return { name: hit.name };
  if ((board ?? []).find(seat => seat?.is_you && String(seat.name).toLowerCase() === wanted.toLowerCase())) return {};
  return { error: `"${wanted}" is not an opponent at this table. Name one of ${seats.map(seat => `"${seat.name}"`).join(', ')}, or leave "opponent" out to mean any opponent.` };
}

/**
 * The seats a criterion reads: yours, the named opponent's, or every opponent still in the game. With several,
 * "opponent" means any one of them: the seat whose value best meets the threshold is the one judged (the highest for
 * "min"/"count", the lowest for "max"), so a criterion holds when some single opponent satisfies it on their own.
 */
export function criterionSeats(rule, board) {
  const all = board ?? [];
  if (rule.player !== 'opponent') return all.filter(seat => seat?.is_you);
  const opponents = all.filter(seat => seat && !seat.is_you);
  if (rule.opponent) return opponents.filter(seat => String(seat.name).toLowerCase() === String(rule.opponent).toLowerCase());
  const live = opponents.filter(seat => !seat.has_left && !(Number(seat.life) <= 0));
  return live.length ? live : opponents;
}

function bestSeat(rule, rows) {
  if (!rows.length) return null;
  const wantsLow = rule.max != null;
  return rows.reduce((best, row) => (wantsLow ? row.value < best.value : row.value > best.value) ? row : best);
}

/** The seat whose life a life criterion reads (see criterionSeats). */
export function lifeSeat(rule, board) {
  const rows = criterionSeats(rule, board).map(seat => ({ seat, value: Number(seat.life) })).filter(row => Number.isFinite(row.value));
  return bestSeat(rule, rows)?.seat ?? null;
}

function cardTypeLine(name) {
  try { return cardByName(loadCatalog(), words(name))?.type ?? ''; } catch { return ''; }
}
const castsPermanent = name => { const type = cardTypeLine(name); return Boolean(type) && !/\b(?:Instant|Sorcery|Land)\b/u.test(type); };
const controlledNow = (name, board) => (board?.find?.(seat => seat?.is_you)?.battlefield ?? [])
  .filter(card => words(card.name).toLowerCase() === words(name).toLowerCase()).length;

function criteriaFor(type, criteria, board = null, text = '') {
  if (!['objective', 'task'].includes(type)) return { criteria: [] };
  // Environment 44: say what came in and what the contract takes (the bare "Supply one to three observable criteria"
  // was refused 8 times in game 2026-12-18_19-09-02 without telling him the shape).
  const list = 'a list of 1 to 3 objects, each with "kind" ("control", "life", "cast", "zone_count" or "counters") and that kind\'s fields';
  const shape = `"criteria" must be ${list}`;
  // Environment 91: a task that says "Cast Hypnotic Specter using p12" with the card in his hand has said its criterion.
  if (criteria == null && type === 'task') {
    const said = /^\s*cast\s+(?:p\d+\s+)?(.+)$/iu.exec(text)?.[1]?.toLowerCase();
    const hand = (board ?? []).find(seat => seat?.is_you)?.hand;
    const named = said && Array.isArray(hand) ? hand.filter(c => c?.name && !/\bLand\b/u.test(String(c.card_types ?? ''))
      && said.startsWith(c.name.toLowerCase()) && !/^[\p{L}\d]/u.test(said.slice(c.name.length))).map(c => c.name) : [];
    if (new Set(named).size === 1) criteria = [{ kind: 'cast', name: named[0] }];
  }
  if (criteria == null) return { error: `${type === 'objective' ? 'An objective' : 'A task'} needs "criteria": ${list}.` };
  if (!Array.isArray(criteria)) {
    return { error: `${shape}. You sent ${isPlainObject(criteria) ? `an object with ${Object.keys(criteria).map(k => `"${k}"`).join(', ') || 'no fields'}` : `a ${typeof criteria}`}.` };
  }
  if (!criteria.length || criteria.length > 3) return { error: `${shape}. You sent ${criteria.length}.` };
  // Environment 90: three spellings with one meaning. {"cast1": "Ohran Viper"} and {"1": "cast", "name": …} are a cast
  // criterion; "name": "land" on a control criterion is the card type.
  criteria = criteria.map(c => {
    if (!isPlainObject(c)) return c;
    // Environment 93: {"kind": "control", "card": "Doran"} borrows the word a sequence step uses for its card.
    if (['control', 'cast', 'counters'].includes(c.kind) && typeof c.card === 'string' && c.name === undefined) {
      const { card, ...rest } = c;
      c = { ...rest, name: card };
    }
    // Environment 91: {"kind": "count", "type": "creature", "min": 3} counts permanents, and "min" there is "count".
    const permanents = /^(?:land|creature|artifact|enchantment|planeswalker)s?$/iu;
    if (c.kind === 'count' && c.zone === undefined && permanents.test(String(c.type ?? ''))) c = { ...c, kind: 'control' };
    if (c.kind === 'control' && c.min !== undefined && c.count === undefined && c.max === undefined) {
      const { min, ...rest } = c;
      c = { ...rest, count: min };
    }
    if (c.kind === undefined) {
      const [key, value] = Object.entries(c).find(([k, v]) => (/^cast\d*$/u.test(k) && typeof v === 'string') || (/^\d+$/u.test(k) && CRITERION_KINDS.includes(v))) ?? [];
      if (!key) return c;
      const { [key]: _, ...rest } = c;
      if (!/^\d+$/u.test(key) && rest.name != null) return c;
      return /^\d+$/u.test(key) ? { kind: value, ...rest } : { kind: 'cast', name: value, ...rest };
    }
    if (c.kind === 'control' && c.type == null && c.subtype == null && /^(?:land|creature|artifact|enchantment|planeswalker)s?$/iu.test(String(c.name ?? '').trim())) {
      const { name, ...rest } = c;
      return { ...rest, type: String(name).trim().toLowerCase().replace(/s$/u, '') };
    }
    return c;
  });
  const badKind = criteria.findIndex(c => !isPlainObject(c) || !CRITERION_KINDS.includes(c.kind));
  if (badKind >= 0) {
    const c = criteria[badKind];
    return { error: `Criterion ${badKind + 1} ${isPlainObject(c) ? (c.kind === undefined ? `has no "kind" (it has ${Object.keys(c).map(k => `"${k}"`).join(', ')})` : `has "kind": "${c.kind}"`) : 'is not an object'}. ${shape}.` };
  }
  // Environment 89: an objective to "cast" a permanent means having it on the battlefield, which the board shows. An
  // instant or sorcery leaves nothing to check, so it is still refused.
  if (type === 'objective') {
    criteria = criteria.map(c => c.kind === 'cast' && c.target == null && castsPermanent(c.name)
      ? { kind: 'control', name: c.name, count: controlledNow(c.name, board) + 1, normalized: 'cast read as control: it is a permanent' } : c);
  }
  // A land is played, never cast, so "Play Caves of Koilos" with a cast criterion could never complete.
  if (type === 'task' && /^\s*play\b/iu.test(text)) {
    criteria = criteria.map(c => {
      if (c.kind !== 'cast' || c.target != null || !words(c.name)) return c;
      const ref = cardReference(c.name, board);
      return !ref.error && /\bLand\b/u.test(cardTypeLine(ref.name))
        ? { kind: 'control', name: ref.name, count: controlledNow(ref.name, board) + 1, normalized: 'cast read as control: a land is played, not cast' } : c;
    });
  }
  if (type === 'objective' && criteria.some(c => c.kind === 'cast')) {
    return { error: `"cast" criteria are not for objectives: a cast is a play (a step or a task), and an objective is checked on the board with "control", "life", "zone_count" or "counters". ${shape}.` };
  }
  const clean = [];
  for (const raw of criteria) {
    // Environment 41: a criterion field nothing reads is refused, never dropped (silently dropping one could change
    // what counts as done).
    const allowed = CRITERION_FIELDS[raw?.kind];
    if (raw && typeof raw === 'object' && allowed) {
      const extra = Object.keys(raw).filter(k => !allowed.includes(k) && raw[k] !== undefined && raw[k] !== null && raw[k] !== '');
      if (extra.length) {
        return { error: `${extra.map(k => `"${k}"`).join(', ')} ${extra.length > 1 ? 'are' : 'is'} not read on a ${raw.kind} criterion, so it would be lost. A ${raw.kind} criterion reads ${allowed.filter(k => !['kind', 'ref_from', 'normalized'].includes(k)).map(k => `"${k}"`).join(', ')}.${raw.kind === 'cast' && extra.includes('player') ? ' cast counts your own casts; for the opponent\'s board use control with "player": "opponent".' : ''}`, fields: extra.map(k => `criteria.${k}`) };
      }
    }
    let rule = raw;
    // Four-player Commander (2026-12-21): "player": "opponent" alone is met when any opponent meets it; one opponent is
    // named with "opponent": "<player>" (or "player": "<player>"), checked against the seats at the table.
    const named = namedOpponent(rule, board);
    if (named.error) return { error: named.error, fields: ['criteria.opponent'] };
    if (named.name) {
      const { opponent: _o, ...rest } = rule;
      rule = { ...rest, player: 'opponent' };
    }
    const pushRule = item => clean.push(named.name && item.player === 'opponent' ? { ...item, opponent: named.name } : item);
    // Environment 46: how many cards a player has in a visible zone. "player" is required: a removal objective without
    // it read as his own board in 2026-12-18_19-40-40, and a graveyard count without it would do the same.
    if (rule?.kind === 'zone_count') {
      const player = rule.player == null ? null : words(String(rule.player)).toLowerCase();
      const zone = words(String(rule.zone ?? '')).toLowerCase();
      const hasMax = rule.max !== undefined && rule.max !== null;
      const hasMin = rule.min !== undefined && rule.min !== null;
      const shapeText = 'A zone_count criterion is {"kind": "zone_count", "player": "opponent" or "you", "zone": "graveyard", "exile" or "hand", and "max" (at most, 0 to 100) or "min" (at least, 1 to 100)}, with an optional "name" to count one card in a graveyard or exile';
      if (!['you', 'opponent'].includes(player)) return { error: `${shapeText}. "player" is required.`, fields: ['criteria.player'] };
      if (zone === 'hand' && words(rule.name)) return { error: `${shapeText}. A hand is counted by size only: its cards are hidden, so leave "name" out.`, fields: ['criteria.name'] };
      if (!COUNTED_ZONES.includes(zone)) {
        return { error: `${shapeText}. ${zone ? `"${zone}" can't be counted: ${/library/u.test(zone) ? 'its cards are hidden' : 'it is not a zone the board shows'}.` : '"zone" is required.'}`, fields: ['criteria.zone'] };
      }
      if (hasMax && hasMin) return { error: `${shapeText}. Give "max" or "min", not both.`, fields: ['criteria.max', 'criteria.min'] };
      const maxOk = hasMax && Number.isInteger(rule.max) && rule.max >= 0 && rule.max <= 100;
      const minOk = hasMin && Number.isInteger(rule.min) && rule.min >= 1 && rule.min <= 100;
      if (!maxOk && !minOk) return { error: `${shapeText}. ${hasMax || hasMin ? 'That threshold is out of range.' : 'It needs "max" or "min".'}`, fields: ['criteria'] };
      let name = '';
      let normalized = rule.normalized;
      if (words(rule.name)) {
        if (words(rule.name).length > LIMITS.text) return { error: 'Use a short card name.' };
        const ref = cardReference(rule.name, board);
        if (ref.error) return { error: ref.error };
        name = ref.name;
        // A card id is read as its name: a zone count counts by name (the instance is not kept).
        if (ref.instance) normalized = [normalized, `${ref.ref_from ?? rule.name} counted by name "${ref.name}"`].filter(Boolean).join('; ');
      }
      pushRule({ kind: 'zone_count', player, zone, ...(name && { name }), ...(maxOk ? { max: rule.max } : { min: rule.min }), ...(normalized && { normalized }) });
      continue;
    }
    if (rule?.kind === 'counters') {
      const player = rule.player == null ? 'you' : words(String(rule.player)).toLowerCase();
      const shapeText = 'A counters criterion is {"kind": "counters", "name": "<card name>", "counter": "<type, e.g. charge>", "min": N} (or "max": N)';
      if (!['you', 'opponent'].includes(player)) return { error: `${shapeText}. "player" must be "you" or "opponent".`, fields: ['criteria.player'] };
      const hasMax = rule.max !== undefined && rule.max !== null;
      const hasMin = rule.min !== undefined && rule.min !== null;
      if (hasMax && hasMin) return { error: `${shapeText}. Give "max" or "min", not both.`, fields: ['criteria.max', 'criteria.min'] };
      const maxOk = hasMax && Number.isInteger(rule.max) && rule.max >= 0 && rule.max <= 100;
      const minOk = hasMin && Number.isInteger(rule.min) && rule.min >= 1 && rule.min <= 100;
      if (!maxOk && !minOk) return { error: `${shapeText}. ${hasMax || hasMin ? 'That threshold is out of range.' : 'It needs "min" (1 to 100) or "max" (0 to 100).'}`, fields: ['criteria'] };
      if (!words(rule.name)) return { error: `${shapeText}. "name" is required.`, fields: ['criteria.name'] };
      if (words(rule.name).length > LIMITS.text) return { error: 'Use a short card name.' };
      const ref = rule.instance ? { name: words(rule.name), instance: String(rule.instance), ref_from: rule.ref_from } : cardReference(rule.name, board);
      if (ref.error) return { error: ref.error };
      const counter = words(rule.counter).toLowerCase();
      const idFields = ref.instance ? { instance: ref.instance, ...(ref.ref_from && { ref_from: ref.ref_from }) } : {};
      pushRule({ kind: 'counters', player, name: ref.name, ...(counter && { counter }), ...(maxOk ? { max: rule.max } : { min: rule.min }), ...idFields });
      continue;
    }
    // Environment 37: card references are normalized with their identity kept (cardReference).
    if (words(rule?.name) && !rule.instance) {
      const ref = cardReference(rule.name, board);
      if (ref.error) return { error: ref.error };
      rule = { ...rule, name: ref.name, ...(ref.instance && { instance: ref.instance, ref_from: ref.ref_from }) };
    }
    const identity = rule?.instance ? { instance: rule.instance, ...(rule.ref_from && { ref_from: rule.ref_from }) } : {};
    // Environment 38: a life total. Gemma 12B's Burn objective was "Reduce Mage's life to 0" in every planning call of
    // two games (2026-12-18_16-46-03, 16-52-40) and nothing could express it, so the planner never got past turn 1.
    if (rule?.kind === 'life') {
      const player = rule.player == null ? 'you' : words(String(rule.player)).toLowerCase();
      const hasMax = Number.isInteger(rule.max) && rule.max >= 0 && rule.max <= 100;
      const hasMin = Number.isInteger(rule.min) && rule.min >= 1 && rule.min <= 100;
      if (!['you', 'opponent'].includes(player) || hasMax === hasMin) {
        return { error: 'A life criterion is {"kind": "life", "player": "opponent" or "you", and "max" (at most, 0 to 100) or "min" (at least, 1 to 100)}, e.g. {"kind": "life", "player": "opponent", "max": 0}.' };
      }
      pushRule({ kind: 'life', player, ...(hasMax ? { max: rule.max } : { min: rule.min }) });
      continue;
    }
    // "count": 0 (or "0") means none, which is "max": 0 (environment 38: refused before, and Gemma meant exactly that).
    const countIsZero = rule?.count === 0 || (typeof rule?.count === 'string' && rule.count.trim() === '0');
    if (rule?.kind === 'control' && countIsZero && (rule.max === undefined || rule.max === null)) {
      const { count, ...rest } = rule;
      rule = { ...rest, max: 0, normalized: 'count 0 read as max 0' };
    }
    if (rule?.kind === 'cast' && type === 'task' && words(rule.name).length && words(rule.name).length <= LIMITS.text) {
      const spell = rule.spell != null && words(rule.spell).length ? words(rule.spell) : undefined;
      let target;
      if (typeof rule.target === 'string' && words(rule.target).length) {
        const rawT = words(rule.target);
        target = /^p\d+$/iu.test(rawT) ? { id: rawT } : { name: rawT };
      } else if (isPlainObject(rule.target)) {
        const tid = rule.target.id != null && words(String(rule.target.id)).length ? words(String(rule.target.id)) : undefined;
        const tname = rule.target.name != null && words(String(rule.target.name)).length ? words(String(rule.target.name)) : undefined;
        if (!tid && !tname) return { error: 'A cast criterion "target" needs "id" and/or "name".', fields: ['criteria.target'] };
        target = { ...(tid && { id: tid }), ...(tname && { name: tname }) };
      } else if (rule.target !== undefined && rule.target !== null && rule.target !== '') {
        return { error: 'A cast criterion "target" must be a card/player id, name, or {"id", "name"} object.', fields: ['criteria.target'] };
      }
      pushRule({ kind: 'cast', name: words(rule.name), ...(spell && { spell }), ...(target && { target }), ...identity });
      continue;
    }
    // The narrowest selector counts (environment 29): a name with a type (Tarmogoyf, creature) counts by the name, and a
    // type with a subtype (creature, Insect) by the subtype. Steve wrote both in 9 of 13 refused criteria (2026-12-17).
    // Environment 82 (harness report): {"kind":"control","count":3} for "a board presence of 3+ creatures" was refused
    // whole. With no name, type or subtype, the one card type the entry's text names is the type.
    if (rule?.kind === 'control' && !['name', 'subtype', 'type'].some(key => words(rule?.[key])) && text) {
      const named = [...new Set([...String(text).toLowerCase().matchAll(/\b(creature|land|artifact|enchantment|planeswalker)s?\b/gu)].map(m => m[1]))];
      if (named.length === 1) rule = { ...rule, type: named[0], normalized: [rule.normalized, `type "${named[0]}" taken from the text`].filter(Boolean).join('; ') };
    }
    // Environment 89: control of a named card with no "count" means having one, unless the text offers alternatives
    // ("Play A or B"), where one of each would be a different task.
    if (rule?.kind === 'control' && ['name', 'subtype', 'type'].some(key => words(rule[key])) && ['count', 'max'].every(key => rule[key] === undefined || rule[key] === null)
      && (criteria.length === 1 || !/\bor\b/iu.test(text))) {
      rule = { ...rule, count: 1, normalized: [rule.normalized, 'no count read as at least 1'].filter(Boolean).join('; ') };
    }
    const narrowest = ['name', 'subtype', 'type'].find(key => words(rule?.[key]));
    const selectors = narrowest ? [narrowest] : [];
    // Environment 41: the selectors not counted are recorded, not dropped silently.
    const uncounted = ['name', 'subtype', 'type'].filter(key => key !== narrowest && words(rule?.[key]));
    if (uncounted.length) rule = { ...rule, normalized: [rule.normalized, `${uncounted.map(k => `${k} "${words(rule[k])}"`).join(', ')} not counted: ${narrowest} is narrower`].filter(Boolean).join('; ') };
    const hasCount = rule?.count !== undefined && rule?.count !== null;
    const hasMax = rule?.max !== undefined && rule?.max !== null;
    const player = rule?.player == null ? 'you' : words(String(rule.player)).toLowerCase();
    const countOk = hasCount && !hasMax && Number.isInteger(rule.count) && rule.count >= 1 && rule.count <= 100;
    const maxOk = hasMax && !hasCount && Number.isInteger(rule.max) && rule.max >= 0 && rule.max <= 100;
    if (rule?.kind !== 'control' || selectors.length !== 1 || !(countOk || maxOk) || !['you', 'opponent'].includes(player)) {
      return { error: rule?.kind === 'control' && rule.count === 0
        ? 'A control count is at least 1; for "none", use "max": 0 (and "player": "opponent" for their permanents).'
        : 'Use control with one name, type or subtype and "count" (at least, 1 to 100) or "max" (at most, 0 to 100), optional "player": "opponent"; life with "player" and "max" or "min"; zone_count with "player", "zone" and "max" or "min"; or cast with a card name for a task.' };
    }
    const field = selectors[0];
    if (rule[field].trim().length > LIMITS.text || words(rule.exclude).length > LIMITS.text) return { error: 'Use a short card name or type.' };
    pushRule({ kind: 'control', ...(player === 'opponent' && { player }), [field]: words(rule[field]),
      ...(countOk ? { count: rule.count } : { max: rule.max }), untapped: rule.untapped === true, exclude: words(rule.exclude),
      ...(field === 'name' ? identity : {}), ...(rule.normalized && { normalized: rule.normalized }) });
  }
  return { criteria: clean };
}

function defaultStrengthForKind(kind) {
  if (kind === 'hold' || kind === 'protect' || kind === 'defend') return 'forbid';
  if (kind === 'use') return 'require';
  return 'prefer';
}

function asStringList(raw) {
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw.map(x => words(String(x ?? ''))).filter(Boolean);
  return String(raw).split(',').map(x => words(x)).filter(Boolean);
}

/** Inspect own vs opposing card names and permanent IDs from the visible board. */
function boardOwnership(board) {
  const me = (board || []).find((pl) => pl.is_you);
  const myNames = new Set();
  const oppNames = new Set();
  const oppIds = new Set();
  const addName = (set, item) => {
    const n = typeof item === 'string' ? item : item?.name;
    if (words(n)) set.add(words(n).toLowerCase());
  };
  if (me) {
    for (const zone of ['hand', 'battlefield', 'commanders', 'command_zone', 'graveyard', 'exile']) {
      for (const c of me[zone] || []) addName(myNames, c);
    }
  }
  for (const pl of board || []) {
    if (pl.is_you) continue;
    for (const zone of ['battlefield', 'commanders', 'command_zone']) {
      for (const c of pl[zone] || []) {
        addName(oppNames, c);
        if (c?.id) oppIds.add(c.id);
      }
    }
  }
  const oppOnlyNames = new Set([...oppNames].filter((n) => !myNames.has(n)));
  return { myNames, oppOnlyNames, oppIds };
}

function groundCommanderCriteria(type, criteria, op, board) {
  if (!board || !criteria?.length) return null;
  const { oppOnlyNames } = boardOwnership(board);
  if (!oppOnlyNames.size) return null;
  const intent = `${words(op.text)} ${words(op.why)}`;
  for (const rule of criteria) {
    if (!rule.name) continue;
    const target = rule.name.toLowerCase();
    if (!oppOnlyNames.has(target)) continue;
    if (rule.kind === 'control' && rule.player !== 'opponent' && !GAIN_CONTROL_INTENT.test(intent)) {
      // Environment 46: "max": 0 on a card only the opponent has is removal missing "player". In 2026-12-18_19-40-40
      // "Remove opponent's early threats" with {"name": "Exhibition Tidecaller", "max": 0} was told it lacked a
      // gain-control intent, and everything labelled under it fell with it.
      // Environment 89: it can only mean that, so it is read that way and recorded. The refusal took the objective's
      // plan and tasks with it 3 times in 11 games.
      if (rule.max === 0) {
        rule.player = 'opponent';
        rule.normalized = [rule.normalized, 'player read as opponent: only they have it'].filter(Boolean).join('; ');
        continue;
      }
      return {
        error: `Cannot establish a ${type} to control opposing card "${rule.name}" without an explicit gain-control intent. To count the opponent's, add "player": "opponent".`,
        fields: ['criteria'],
      };
    }
    if (rule.kind === 'cast') {
      return {
        error: `Cannot establish a cast task for opposing card "${rule.name}" that is not in your hand or command zone.`,
        fields: ['criteria'],
      };
    }
  }
  return null;
}

function textGroundingWarnings(text, board, structuredNames = []) {
  if (!board || !words(text)) return [];
  const { oppOnlyNames } = boardOwnership(board);
  if (!oppOnlyNames.size) return [];
  const lower = words(text).toLowerCase();
  const known = new Set(structuredNames.map((n) => words(n).toLowerCase()));
  const warnings = [];
  for (const name of oppOnlyNames) {
    if (known.has(name)) continue;
    if (lower.includes(name) && !GAIN_CONTROL_INTENT.test(text)) {
      warnings.push(`Text mentions opposing card "${name}" without a structured reference.`);
    }
  }
  return warnings;
}

function canonicalCriteria(criteria) {
  return JSON.stringify((criteria ?? []).map((r) => (
    r.kind === 'life' ? { kind: 'life', player: r.player, max: r.max, min: r.min }
    : r.kind === 'zone_count' ? { kind: 'zone_count', player: r.player, zone: r.zone, name: r.name ? normText(r.name) : undefined, max: r.max, min: r.min }
    : r.kind === 'counters' ? { kind: 'counters', player: r.player ?? 'you', name: normText(r.name), counter: r.counter ? normText(r.counter) : undefined, max: r.max, min: r.min, instance: r.instance }
    : r.kind === 'cast'
      ? { kind: 'cast', name: normText(r.name), spell: r.spell ? normText(r.spell) : undefined, instance: r.instance, target: r.target ? { id: r.target.id, name: r.target.name ? normText(r.target.name) : undefined } : undefined }
      : { kind: 'control', player: r.player ?? 'you', name: r.name ? normText(r.name) : undefined, type: r.type ? normText(r.type) : undefined,
        subtype: r.subtype ? normText(r.subtype) : undefined, count: r.count, max: r.max, untapped: Boolean(r.untapped), exclude: r.exclude ? normText(r.exclude) : '', instance: r.instance }
  )));
}

function policyEquivalenceKey(parentId, spec) {
  return JSON.stringify({
    parent: parentId ?? null,
    kind: spec.kind,
    strength: spec.strength,
    cards: (spec.cards ?? []).map((c) => c.id).sort(),
    scope: {
      decisions: [...(spec.scope?.decisions ?? [])].sort(),
      phases: [...(spec.scope?.phases ?? [])].sort(),
      players: [...(spec.scope?.players ?? [])].sort(),
      cards: [...(spec.scope?.cards ?? [])].sort(),
    },
    when: [...(spec.condition?.when ?? [])].sort(),
    exception: {
      overridable: Boolean(spec.exception?.overridable),
      unless_tags: [...(spec.exception?.unless_tags ?? [])].sort(),
      unless_text: normText(spec.exception?.unless_text ?? ''),
    },
    lifetime: {
      bind: spec.lifetime?.bind ?? 'game',
      review_on: [...(spec.lifetime?.review_on ?? [])].sort(),
    },
  });
}

function findPolicyConflict(ledger, spec, parentId = null) {
  const sDecisions = spec.scope?.decisions ?? [];
  const sWhen = spec.condition?.when ?? [];
  const sCards = new Set((spec.cards ?? []).map((c) => c.id));
  const sBind = spec.lifetime?.bind ?? 'game';
  for (const other of active(ledger, 'policy')) {
    const v = current(other);
    if ((other.parent ?? null) !== (parentId ?? null)) continue;
    const oDecisions = v.scope?.decisions ?? [];
    const overlapDecisions = sDecisions.filter((d) => oDecisions.includes(d));
    if (!overlapDecisions.length) continue;
    const oWhen = v.condition?.when ?? [];
    const overlapWhen = sWhen.filter((w) => oWhen.includes(w));
    if (!overlapWhen.length) continue;
    const oBind = v.lifetime?.bind ?? 'game';
    if (sBind !== oBind && sBind !== 'game' && oBind !== 'game') continue;

    const oCards = new Set((v.cards ?? []).map((c) => c.id));
    const sharedCards = [...sCards].filter((id) => oCards.has(id));
    const bothSubjectless = sCards.size === 0 && oCards.size === 0 &&
      JSON.stringify([...(spec.scope?.cards ?? [])].sort()) === JSON.stringify([...(v.scope?.cards ?? [])].sort());
    if (!sharedCards.length && !bothSubjectless) continue;

    const incompatibleStrength = (spec.strength === 'forbid' && v.strength === 'require') ||
      (spec.strength === 'require' && v.strength === 'forbid');
    const incompatibleKind = (spec.kind === 'hold' && v.kind === 'use') ||
      (spec.kind === 'use' && v.kind === 'hold') ||
      (spec.kind === 'protect' && v.kind === 'use') ||
      (spec.kind === 'use' && v.kind === 'protect') ||
      (spec.kind === 'defend' && v.kind === 'use') ||
      (spec.kind === 'use' && v.kind === 'defend');
    if (incompatibleStrength || incompatibleKind) {
      return { other, overlapDecisions };
    }
  }
  return null;
}

/**
 * Normalize and validate separated policy attributes:
 *   scope (where), condition (when), constraint (what), authority (stamped by runtime),
 *   priority (within tier), exception, lifetime, and provenance.
 */
export function normalizePolicySpec(ledger, op, board, { issuer = 'steve', previous = null, selfId = null } = {}) {
  const policyText = words(op.text ?? previous?.text ?? '');
  if (ledger?.commander && VACUOUS_POLICY_TEXT.test(policyText)) {
    return {
      error: 'Policy text cannot be empty or a placeholder ("No policy" / "None"); omit policies instead.',
      fields: ['text'],
    };
  }
  const prevConstraint = previous?.constraint ?? (previous ? {
    strength: previous.strength ?? defaultStrengthForKind(previous.kind ?? 'open'),
    kind: previous.kind ?? 'open',
    cards: previous.cards ?? [],
  } : null);

  const rawConstraint = op.constraint && typeof op.constraint === 'object' ? op.constraint : {};
  const kindInput = rawConstraint.kind ?? op.kind ?? prevConstraint?.kind ?? 'open';
  const kind = words(String(kindInput)).toLowerCase();
  if (!PLAN_KINDS.includes(kind)) return { error: 'Policy kind must be hold, use, protect, defend, or open.' };

  const strengthInput = rawConstraint.strength ?? op.strength ?? (rawConstraint.kind || op.kind ? defaultStrengthForKind(kind) : prevConstraint?.strength) ?? defaultStrengthForKind(kind);
  const strength = words(String(strengthInput)).toLowerCase();
  if (!POLICY_STRENGTHS.includes(strength)) {
    // Steve copied the kind into strength 20 times in four games (2026-12-17): "strength":"protect","kind":"protect".
    return { error: PLAN_KINDS.includes(strength)
      ? `"strength" is how firmly the policy binds: forbid, require, or prefer. "${strength}" is a kind; it belongs in "kind".`
      : 'Policy strength must be forbid, require, or prefer.' };
  }

  // A revise that leaves "cards" out keeps the policy's cards that are still his. Cards that left (a sacrificed token)
  // are dropped and recorded, instead of refusing every revise for a card he can no longer name (2026-12-20_17-45-09
  // plans #28 and #29: policy4 still named the sacrificed Insect Token p145, so no revise could repair it).
  let droppedCards = [];
  let inherited = prevConstraint?.cards?.length && kind !== 'open' ? prevConstraint.cards : null;
  if (inherited && rawConstraint.cards === undefined && op.cards === undefined && board) {
    const { cards: mine } = myCards(board);
    droppedCards = inherited.filter(c => !mine[c.id]);
    if (droppedCards.length) {
      inherited = inherited.filter(c => mine[c.id]);
      if (!inherited.length) {
        return { error: `None of this policy's cards is still yours (${droppedCards.map(c => `${c.id} ${c.name}`).join(', ')} left). Give "cards" with the ids it covers now, or abandon it.`, fields: ['cards'] };
      }
    }
  }
  const cardsSource = rawConstraint.cards !== undefined ? { cards: rawConstraint.cards }
    : op.cards !== undefined ? op
      : inherited ? { cards: inherited.map(c => c.id) } : { cards: [] };
  // Environment 47: which actions a hold policy holds (HOLD_ACTIONS). Left out, the card's zone decides it, as before,
  // and the ledger marks it "defaulted" so we can see how often he doesn't say.
  const actionsInput = rawConstraint.actions !== undefined ? rawConstraint.actions : op.actions !== undefined ? op.actions : undefined;
  let actions = null;
  let actionsSource = null;
  if (actionsInput !== undefined && actionsInput !== null && !(Array.isArray(actionsInput) && !actionsInput.length)) {
    if (kind !== 'hold') return { error: `"actions" belongs to a hold policy (which actions it holds); a ${kind} policy doesn't take it.`, fields: ['actions'] };
    actions = [...new Set(asStringList(actionsInput).map(a => a.toLowerCase().replace(/[\s-]+/gu, '_')))];
    const bad = actions.filter(a => !HOLD_ACTIONS.includes(a));
    if (bad.length || !actions.length) return { error: `"actions" lists what the hold holds, from: ${HOLD_ACTIONS.join(', ')}${bad.length ? ` ("${bad.join('", "')}" isn't one)` : ''}.`, fields: ['actions'] };
    actionsSource = 'stated';
  } else if (kind === 'hold' && prevConstraint?.kind === 'hold' && prevConstraint?.actions?.length && prevConstraint.actions_source === 'stated') {
    actions = [...prevConstraint.actions];
    actionsSource = 'stated';
  }
  const checkedCards = checkCards(cardsSource, kind, board, { actions });
  if (checkedCards.error) return checkedCards;
  if (kind === 'hold' && !actions) {
    actions = defaultHoldActions(checkedCards.cards, board);
    actionsSource = 'defaulted';
  }
  // Environment 35: a defend commitment on a creature that can't block now (Ketramose at 6 of 7 cards in exile, game
  // 2026-12-18_03-47 policy11: "Keep Ketramose home; it cannot block yet"). Brad's three cases:
  // - immediate (bound to this turn): refused, unless "prerequisite" says how the missing condition will be met;
  // - conditional (with a prerequisite): kept, and the prerequisite is recorded;
  // - future (a longer bind): kept, and rechecked when a combat window arrives (defendRecheck in static-facts.mjs).
  let defendCondition = previous?.defend_condition ?? null;
  if (kind === 'defend' && checkedCards.cards.length) {
    const me = (board || []).find(pl => pl.is_you);
    const peekBind = words(String((op.lifetime && typeof op.lifetime === 'object' ? op.lifetime.bind : null) ?? op.bind ?? previous?.lifetime?.bind ?? 'game'));
    const prerequisite = words(String(op.prerequisite ?? rawConstraint.prerequisite ?? previous?.defend_condition?.prerequisite ?? '')).slice(0, LIMITS.text);
    const restricted = checkedCards.cards.map(c => {
      const card = (me?.battlefield ?? []).find(x => String(x.id) === String(c.id));
      const r = card ? combatRestriction(card, board) : null;
      return r && !r.canBlock ? { id: c.id, name: c.name, status: r.text } : null;
    }).filter(Boolean);
    if (restricted.length && peekBind === 'turn' && !prerequisite) {
      const r = restricted[0];
      return { error: `${r.id} ${r.name} ${r.status}, so it can't be kept home to block this turn. If this turn's plan sets up what it needs first, say how in "prerequisite"; otherwise defend with a creature that can block now.`, fields: ['cards', 'prerequisite'] };
    }
    defendCondition = restricted.length ? { cards: restricted, ...(prerequisite && { prerequisite }), recheck: 'at each combat window' } : null;
  }

  // Authority is stamped exclusively by runtime issuer + constraint strength, never self-assigned by the model.
  const by = issuer === 'operator' ? 'operator' : 'steve';
  const authority = by === 'operator' ? 'operator' : (strength === 'prefer' ? 'preference' : 'planner');
  const authority_tier = AUTHORITY_TIERS[authority];

  const priorityRaw = op.priority ?? previous?.priority ?? 3;
  const priority = Number(priorityRaw);
  if (!Number.isInteger(priority) || priority < 1 || priority > 5) {
    return { error: 'Policy priority must be an integer from 1 (highest) to 5 (lowest).' };
  }

  // Scope: decisions, phases, players, cards (where the policy applies).
  const rawScope = op.scope && typeof op.scope === 'object' ? op.scope : null;
  const prevScope = previous?.scope ?? { decisions: [], phases: [], players: [], cards: [] };
  const decisions = rawScope?.decisions !== undefined || op.decisions !== undefined
    ? [...new Set(asStringList(rawScope?.decisions ?? op.decisions).map(s => s.toLowerCase()))]
    : [...(prevScope.decisions ?? [])];
  if (decisions.some(d => !POLICY_DECISIONS.includes(d))) {
    return { error: `Policy scope decisions must be drawn from: ${POLICY_DECISIONS.join(', ')}.` };
  }
  const phases = rawScope?.phases !== undefined || op.phases !== undefined
    ? [...new Set(asStringList(rawScope?.phases ?? op.phases).map(s => s.toLowerCase().replace(/[\s/]+/gu, '_')))]
    : [...(prevScope.phases ?? [])];
  if (phases.some(ph => !POLICY_PHASES.includes(ph))) {
    return { error: `Policy scope phases must be drawn from: ${POLICY_PHASES.join(', ')}.` };
  }
  const players = rawScope?.players !== undefined || op.players !== undefined
    ? [...new Set(asStringList(rawScope?.players ?? op.players))].slice(0, 3)
    : [...(prevScope.players ?? [])];
  if (players.some(pl => pl.length > 60)) return { error: 'Policy scope player name is too long.' };
  const scopeCards = rawScope?.cards !== undefined
    ? [...new Set(asStringList(rawScope.cards))].slice(0, LIMITS.cards)
    : (previous && rawScope === null && checkedCards.cards.length === 0 ? [...(prevScope.cards ?? [])] : checkedCards.cards.map(c => c.id));
  if (scopeCards.some(c => c.length > LIMITS.text)) return { error: 'Policy scope card identifier is too long.' };

  // Condition: when tags (observable board states under which the policy becomes active).
  const rawCond = op.condition && typeof op.condition === 'object' ? op.condition : null;
  const when = rawCond?.when !== undefined || op.when !== undefined
    ? [...new Set(asStringList(rawCond?.when ?? op.when).map(s => s.toLowerCase()))]
    : [...(previous?.condition?.when ?? [])];
  if (when.length > 5 || when.some(tag => !POLICY_TAGS.includes(tag))) {
    return { error: `Policy condition "when" accepts up to 5 tags from: ${POLICY_TAGS.join(', ')}.` };
  }

  // Exception: overridable flag, observable unless_tags, optional prose unless_text.
  const rawExc = op.exception && typeof op.exception === 'object' ? op.exception : null;
  const prevExc = previous?.exception ?? null;
  const overridable = by === 'operator'
    ? Boolean((rawExc?.overridable ?? op.overridable ?? prevExc?.overridable) === true)
    : Boolean((rawExc?.overridable ?? op.overridable ?? prevExc?.overridable ?? true) !== false);
  const unless_tags = rawExc?.unless_tags !== undefined || op.unless_tags !== undefined
    ? [...new Set(asStringList(rawExc?.unless_tags ?? op.unless_tags).map(s => s.toLowerCase()))]
    : [...(prevExc?.unless_tags ?? [])];
  if (unless_tags.length > 4 || unless_tags.some(tag => !POLICY_TAGS.includes(tag))) {
    return { error: `Policy exception "unless_tags" accepts up to 4 tags from: ${POLICY_TAGS.join(', ')}.` };
  }
  const unless_text = rawExc?.unless_text !== undefined || op.unless !== undefined
    ? words(String(rawExc?.unless_text ?? op.unless ?? ''))
    : (prevExc?.unless_text ?? '');
  if (unless_text.length > LIMITS.text) return { error: `Policy exception text must be at most ${LIMITS.text} characters.` };

  // Lifetime: bind ('game' | 'turn' | active strategy/objective/plan ID) & review_on triggers.
  const rawLife = op.lifetime && typeof op.lifetime === 'object' ? op.lifetime : null;
  const prevLife = previous?.lifetime ?? { bind: 'game', review_on: [] };
  // Environment 82 (harness report): "bind": {"turn": "turn", "priority": 1} was refused whole. An object whose keys or
  // values name exactly one lifetime is that lifetime (2026-12-23_22-39-11 plan #30).
  let bindRaw = rawLife?.bind ?? op.bind ?? prevLife.bind ?? 'game';
  if (bindRaw && typeof bindRaw === 'object' && !Array.isArray(bindRaw)) {
    const named = [...new Set([...Object.keys(bindRaw), ...Object.values(bindRaw)].map(v => String(v).trim().toLowerCase()).filter(v => v === 'game' || v === 'turn'))];
    if (named.length === 1) bindRaw = named[0];
  }
  const bind = words(String(bindRaw));
  if (!BIND_ID.test(bind)) return { error: 'Policy lifetime "bind" must be "game", "turn", or the id of an active entry such as your strategy or an objective.' };
  if (bind !== 'game' && bind !== 'turn') {
    const target = find(ledger, bind);
    const targetOk = target && ['strategy', 'objective', 'plan'].includes(target.type) &&
      (target.status === 'active' || (target.type === 'objective' && target.status === 'proposed'));
    if (!targetOk) {
      return { error: `Policy lifetime "bind" target "${bind}" is not an active strategy or objective (or plan).` };
    }
  }
  const review_on = rawLife?.review_on !== undefined || op.review_on !== undefined
    ? [...new Set(asStringList(rawLife?.review_on ?? op.review_on).map(s => s.toLowerCase()))]
    : [...(prevLife.review_on ?? [])];
  if (review_on.length > 4 || review_on.some(tr => !POLICY_TRIGGERS.includes(tr))) {
    return { error: `Policy review_on accepts up to 4 triggers from: ${POLICY_TRIGGERS.join(', ')}.` };
  }

  // Provenance: runtime issuer + cited knowledge/memory/rule sources.
  const rawProv = op.provenance && typeof op.provenance === 'object' ? op.provenance : null;
  const sources = rawProv?.sources !== undefined || op.sources !== undefined
    ? [...new Set(asStringList(rawProv?.sources ?? op.sources))].slice(0, 4)
    : [...(previous?.provenance?.sources ?? [])];
  if (sources.some(src => !SOURCE_ID.test(src))) {
    return { error: 'Policy sources must reference knowledge/memory/rule IDs like "k3@r1", "m98", or "rule:702.1".', fields: ['provenance.sources'] };
  }

  if (ledger?.commander) {
    if (!decisions.length) {
      return { error: 'Commander policies require at least one recognized scope.decisions entry.', fields: ['scope.decisions'] };
    }
    if (!when.length) {
      return { error: 'Commander policies require explicit condition.when applicability tags (binding a card alone does not establish when a policy applies).', fields: ['condition.when'] };
    }
    if (board) {
      const { oppIds } = boardOwnership(board);
      const badScopeCard = scopeCards.find((id) => CARD_ID.test(id) && oppIds.has(id));
      if (badScopeCard) {
        return { error: `Policy scope.cards (${badScopeCard}) cannot reference an opposing permanent as your own.`, fields: ['scope.cards'] };
      }
    }
    if (kind === 'open') {
      const hasCardSubject = scopeCards.length > 0;
      const hasOperationalDecision = decisions.some((d) => NON_PRIORITY_OPEN_DECISIONS.has(d));
      if (!hasCardSubject && !hasOperationalDecision) {
        return {
          error: 'Unrestricted open policies without a resolvable subject or operational decision scope are not allowed; use hold/use/protect with cards or specify scope.cards / a combat, mulligan, target, discard, or mana decision.',
          fields: ['kind', 'scope.cards', 'scope.decisions'],
        };
      }
    }
  }

  // Environment 66 (Brad): a hold says when it lets go, or it becomes a permanent excuse for inaction. "release" is
  // {"mana": N} (released once N lands are untapped) and/or {"tags": [...]} (released while any tag holds). A card
  // already held by another active hold is refused: revise that hold instead (10 holds in 2026-12-21_22-03-20, three
  // of them on Sylvan Messenger).
  let release = previous?.release ?? null;
  if (op.release !== undefined) {
    const raw = op.release && typeof op.release === 'object' ? op.release : null;
    const mana = raw?.mana != null ? Number(raw.mana) : null;
    const tags = raw?.tags != null ? [...new Set(asStringList(raw.tags).map(t => t.toLowerCase()))] : [];
    if (!raw || (mana == null && !tags.length)) return { error: '"release" is {"mana": <lands untapped>} and/or {"tags": [<tags>]}: when the hold stops binding.', fields: ['release'] };
    if (mana != null && (!Number.isInteger(mana) || mana < 1 || mana > 20)) return { error: '"release.mana" is a whole number of untapped lands, 1 to 20.', fields: ['release.mana'] };
    if (tags.length > 3 || tags.some(t => !POLICY_TAGS.includes(t))) return { error: `"release.tags" takes up to 3 tags from: ${POLICY_TAGS.join(', ')}.`, fields: ['release.tags'] };
    release = { ...(mana != null && { mana }), ...(tags.length && { tags }) };
  }
  // A release tag that is also a "when" tag cancels the hold the moment it applies: policy4 in 2026-12-21_23-34-54
  // held Binding the Old Gods "when opponent_raw_lethal_pressure", released by the same tag, so it never bound.
  const selfCancel = (release?.tags ?? []).filter(t => when.includes(t));
  if (selfCancel.length) return { error: `"release" and "when" both name ${selfCancel.join(', ')}: the hold would let go the moment it applies, so it would never bind. Release it on a different condition.`, fields: ['release.tags'] };
  // Where the held cards are now: a hold on cards in hand is done once they leave it (closed by the engine).
  const handIds = new Set(((board ?? []).find(s => s?.is_you)?.hand ?? []).map(c => String(c.id)));
  const heldFrom = kind === 'hold' && checkedCards.cards.length && checkedCards.cards.every(c => handIds.has(String(c.id))) ? 'hand' : null;
  if (ledger?.commander && kind === 'hold') {
    // Environment 93: under tags that end by themselves the hold already says when it stops.
    if (!release && !(ledger.sequences && when.every(t => SELF_ENDING_TAGS.has(t)))) return { error: 'A hold needs "release": when it stops binding, like {"mana": 4} for "until four lands are untapped" or {"tags": ["facing_attack", "low_life"]} for "until it is needed to survive". A hold with no release is an excuse never to play the card.', fields: ['release'] };
    const held = new Set(checkedCards.cards.map(c => String(c.id)));
    // An exact repeat of an existing hold falls through to deduplication, which reuses it.
    const other = (ledger.entries ?? []).find(e => e.type === 'policy' && e.status === 'active' && e.id !== selfId
      && normText(current(e).text) !== normText(policyText)
      && (current(e).constraint?.kind ?? current(e).kind) === 'hold'
      && (current(e).constraint?.cards ?? current(e).cards ?? []).some(c => held.has(String(c.id))));
    if (other) {
      const card = (current(other).constraint?.cards ?? current(other).cards).find(c => held.has(String(c.id)));
      return { error: `${card.id} ${card.name} is already held by ${other.id} ("${current(other).text}"). Revise ${other.id} instead of adding another hold.`, fields: ['cards'] };
    }
  }

  const grounding = {
    subject: checkedCards.cards.length ? checkedCards.cards.map((c) => c.id) : (scopeCards.length ? scopeCards : decisions),
    scope: decisions,
    condition: when,
    lifetime: bind,
  };

  return {
    spec: {
      kind,
      cards: checkedCards.cards,
      ...(droppedCards.length && { dropped_cards: droppedCards.map(c => ({ id: c.id, name: c.name })) }),
      strength,
      authority,
      authority_tier,
      priority,
      scope: { decisions, phases, players, cards: scopeCards },
      condition: { when },
      constraint: { strength, kind, cards: checkedCards.cards, ...(actions && { actions, actions_source: actionsSource }) },
      exception: { overridable, unless_tags, ...(unless_text && { unless_text }) },
      lifetime: { bind, review_on },
      ...(release && { release }),
      ...(heldFrom && { held_from: heldFrom }),
      ...(defendCondition && { defend_condition: defendCondition }),
      provenance: { by, sources },
    },
    grounding,
  };
}

function findDuplicateCommanderEntry(ledger, { type, parentId, op, criteria, requirements, order, policySpec }) {
  for (const existing of working(ledger, type)) {
    if ((existing.parent ?? null) !== (parentId ?? null)) continue;
    const v = current(existing);
    if (type === 'strategy' && normText(v.text) === normText(op.text)) return existing;
    if (type === 'objective') {
      if (criteria.length && canonicalCriteria(v.criteria) === canonicalCriteria(criteria)) return existing;
      if (!criteria.length && normText(v.text) === normText(op.text)) return existing;
    }
    if (type === 'plan') {
      const reqA = (v.requires ?? []).map((c) => c.id).sort().join(',');
      const reqB = (requirements ?? []).map((c) => c.id).sort().join(',');
      if (normText(v.text) === normText(op.text) && reqA === reqB) return existing;
    }
    if (type === 'task') {
      const afterA = [...(v.after ?? [])].sort().join(',');
      const afterB = [...(order ?? [])].sort().join(',');
      const sameCriteria = criteria.length && canonicalCriteria(v.criteria) === canonicalCriteria(criteria);
      // Two abilities of one permanent toward one outcome ("Grist +1", "Grist -2") are different tasks (environment 34).
      const usesA = v.uses ? `${normText(v.uses.card)}|${v.uses.id ?? ''}|${normText(v.uses.ability)}` : '';
      const usesB = op.uses?.ability ? `${normText(op.uses.card ?? v.uses?.card ?? '')}|${op.uses.id ?? ''}|${normText(op.uses.ability)}` : '';
      if ((sameCriteria || normText(v.text) === normText(op.text)) && afterA === afterB && usesA === usesB) return existing;
    }
    if (type === 'policy' && policyEquivalenceKey(existing.parent ?? null, v) === policyEquivalenceKey(parentId ?? null, policySpec)) {
      return existing;
    }
  }
  return null;
}

/**
 * Environment 93: an objective about staying alive or keeping something, whose condition already holds, means "keep it
 * true". 98 objectives and tasks were refused as "already met" in the environment-90 batch: "Stall until I can cast a
 * finisher" and "Survive the next two rounds of combat" over a life floor he was above. Text that names one opponent turn
 * or combat ends there; anything longer or open is kept until the strategy ends. A "Survive" floor he is already under
 * ("at least 10" at 8 life) is read as staying alive.
 */
function keepTrueReading(op, criteria, board) {
  if (!Array.isArray(board) || !criteria.length) return;
  const text = String(op.text ?? '');
  const keeping = /\b(?:surviv\w*|stall\w*|stay(?:ing)? alive|hold out|maintain|keep|preserve|protect|prevent)\b/iu.test(text);
  const floors = criteria.every(c => c.kind === 'life' && c.player === 'you' && c.min != null);
  const life = Number(board.find(s => s?.is_you)?.life);
  const surviving = /^\s*surviv/iu.test(text);
  if (surviving && floors && ['until', 'maintain', undefined, null].includes(op.mode) && life > 0) {
    for (const c of criteria) if (c.min > life) { c.normalized = `a floor of ${c.min} is above your life (${life}); read as staying alive`; c.min = 1; }
  }
  if (op.mode != null || op.until != null || !(keeping || floors) || !describeCriteriaAlreadyMet(criteria, board)) return;
  const duel = board.filter(s => s && !s.is_you).length === 1;
  const several = /\b(?:two|three|four|five|several|\d+)\s+(?:more\s+)?(?:rounds?|turns?|combats?|attacks?)\b/iu.test(text);
  if (!several && duel && /\b(?:opponent|mage)(?:['’]s)? (?:next )?turn\b/iu.test(text) && !/combat|attack/iu.test(text)) { op.mode = 'until'; op.until = 'my_next_turn'; }
  else if (!several && !/\buntil i\b/iu.test(text) && /\bnext\b.*\b(?:combat|attack)\b/iu.test(text)) { op.mode = 'until'; op.until = 'end_of_opponent_combat'; }
  else op.mode = 'maintain';
}

/** A sequence (environment 93): ordered steps, one at a time. A new one replaces the open one, whose record stays. */
function sequenceEntry(ledger, op, { turn, board, planning, issuer, stepCheck = null }) {
  if (turn != null && ledger.sequence_state?.locked_turn === turn) return { error: 'No new sequence this turn: the same step kept failing. The rest of this turn is played one choice at a time.', fields: ['type'], admission: 'locked' };
  const err = checkText(op.text ?? 'This turn', 'sequence');
  if (err) return { error: err, fields: ['text'] };
  const read = readSteps(op.steps, board, { failures: ledger.step_failures, turn });
  if (read.error) return { error: read.error, fields: ['steps'], ...(read.code && { admission: read.code }) };
  // The first step has to be possible where he is planning; later ones are checked when their turn comes.
  const blocked = stepCheck?.(read.steps[0]) ?? null;
  if (blocked) return { error: `Step 1 (${describeStep(read.steps[0])}) can't start now: ${blocked}`, fields: ['steps'] };
  const strategy = active(ledger, 'strategy')[0] ?? null;
  let parent = op.for != null ? find(ledger, String(op.for)) : null;
  if (op.for != null && (!parent || !['strategy', 'objective'].includes(parent.type) || parent.status !== 'active')) {
    const open = [...active(ledger, 'objective'), ...active(ledger, 'strategy')];
    return { error: `A sequence's "for" is an open objective or your strategy${open.length ? `: ${open.map(e => `${e.id} "${current(e).text}"`).join('; ')}` : ''}. "${op.for}" isn't one; you may leave "for" out.`, fields: ['for'] };
  }
  parent ??= strategy ?? find(ledger, 'goal1');
  const old = active(ledger, 'sequence')[0] ?? null;
  const same = old && !(old.progress?.cursor > 0) && current(old).steps.map(stepKey).join('>') === read.steps.map(stepKey).join('>');
  if (same) return { reused: old, change: { op: 'keep', id: old.id, type: 'sequence', admission: 'deduplicated', reused: true, why: words(op.why) } };
  const id = `sequence${ledger.next.sequence++}`;
  const why = words(op.why);
  const text = words(op.text ?? '') || read.steps.map(describeStep).join(', ').slice(0, LIMITS.text);
  const entry = { id, type: 'sequence', parent: parent.id, status: 'active', established_turn: turn, closed_turn: null,
    versions: [{ v: 1, text, why, turn, criteria: [], steps: read.steps }],
    progress: { cursor: 0, steps: read.steps.map(() => ({ status: 'waiting' })) },
    history: [{ op: 'establish', turn, why, by: issuer === 'operator' ? 'operator' : 'steve', planning }] };
  return { entry, replaces: old, change: { op: 'establish', id, type: 'sequence', text, why, status: 'active', admission: 'accepted', steps: read.steps.map(describeStep), ...(read.notes.length && { step_notes: read.notes }), grounding: { parent: parent.id } } };
}

/** The runner closes a sequence: finished, stopped by a failure, or out of date. Its objective is not touched. */
export function closeSequence(ledger, id, status, why, { turn = null, decision = null } = {}) {
  const entry = find(ledger, id);
  if (!entry || entry.status !== 'active') return [];
  closeCommander(entry, status, { turn, decision, by: 'engine', why, evidence: (entry.progress?.steps ?? []).filter(s => s.status === 'done').map(s => ({ source: 'step_receipt', text: s.text, decision: s.n })) });
  const bound = cascadeBoundPolicies(ledger, new Set([id]), status, { turn, decision });
  ledger.revision = (ledger.revision ?? 1) + 1;
  return bound;
}

function commanderEntry(ledger, op, { turn, board, planning, issuer = 'steve', rulesData = null, refusedTypes = new Set(), stepCheck = null }) {
  const type = op.type;
  if (ledger.sequences) {
    if (type === 'sequence') return sequenceEntry(ledger, op, { turn, board, planning, issuer, stepCheck });
    if (type === 'plan' || type === 'task') return { error: `There are no ${type}s any more. What you will do, in order, is one "sequence" with "steps": {"op": "establish", "type": "sequence", "text": "...", "steps": [{"do": "play", "card": "..."}, {"do": "cast", "card": "...", "target": "..."}]}. What the board should look like is an objective.`, fields: ['type'] };
  }
  if (!Object.hasOwn(COMMANDER_PARENTS, type) || type === 'sequence') return { error: `Establish a strategy, objective, ${ledger.sequences ? 'sequence' : 'plan, task,'} or policy.`, fields: ['type'] };
  const error = checkText(op.text, type);
  if (error) return { error, fields: ['text'] };
  const atomicErr = checkAtomicTaskText(type, op.text);
  if (atomicErr) return { error: atomicErr, fields: ['text'] };
  const parentType = COMMANDER_PARENTS[type];
  // Environment 82 (harness report): the first planning call of both environment-80 games gave "for": "strategy" with
  // one strategy open, and paid a repair call for it. The type word with exactly one open parent of that type is that
  // parent.
  const openParents = parentType ? (ledger.entries ?? []).filter(e => e.type === parentType && (e.status === 'active' || (type === 'plan' && e.status === 'proposed'))) : [];
  if (parentType && typeof op.for === 'string' && [parentType, parentType === 'strategy' ? 'strategies' : `${parentType}s`].includes(op.for.trim().toLowerCase()) && openParents.length === 1) {
    op = { ...op, for: openParents[0].id };
  }
  // Environment 89: a label he made up ("strat_mid") with one open parent is that parent, unless this reply tried to add
  // one of that type and it was refused: then the label may mean the refused one. A ledger-shaped id stays refused.
  if (parentType && typeof op.for === 'string' && openParents.length === 1 && !refusedTypes.has(parentType)
    && !ENTRY_ID.test(op.for.trim()) && !/^p\d+$/u.test(op.for.trim()) && !find(ledger, op.for)) {
    op.for = openParents[0].id; // assigned, not spread: spreading the read tracker marks every field as read
  }
  const parent = parentType ? find(ledger, op.for) : null;
  const parentOk = !parentType || (parent?.type === parentType && (parent.status === 'active' || (type === 'plan' && parent.status === 'proposed')));
  if (!parentOk) {
    // Environment 41: say what the named parent is and what he can point at instead (game 2026-12-18_17-47-36
    // pointed at objective1, completed and so no longer shown, three times).
    const open = (ledger.entries ?? []).filter(e => e.type === parentType && (e.status === 'active' || (type === 'plan' && e.status === 'proposed')));
    const named = op.for == null ? 'No "for" was given.'
      : parent ? `${parent.id} is ${parent.type === parentType ? parent.status : `a ${parent.type}`}${parent.closed_turn ? ` (T${parent.closed_turn})` : ''}.`
        : `"${op.for}" is not an entry.`;
    const plural = parentType === 'strategy' ? 'strategies' : `${parentType}s`;
    const options = open.length ? `Open ${plural}: ${open.map(e => `${e.id} "${current(e).text}"`).join('; ')}.` : `There is no open ${parentType}; establish one first.`;
    return {
      error: `${type === 'plan' ? 'A plan needs "for": an active or proposed objective id.' : `A ${type} needs "for": an active ${parentType} id.`} ${named} ${options}`,
      fields: ['for'],
    };
  }
  const criteria = criteriaFor(type, op.criteria, board, op.text);
  if (criteria.error) return { error: criteria.error, fields: ['criteria'] };
  const criteriaGrounding = groundCommanderCriteria(type, criteria.criteria, op, board);
  if (criteriaGrounding) return criteriaGrounding;

  // Environment 89: his life already above the floor he set, or an objective whose text says to keep something that
  // already holds, is "maintain". Refusing it cost him the objective and everything under it. Text that names an end
  // ("through Mage's next combat") is still refused toward "until": maintain would never complete.
  if (type === 'objective' && op.mode == null && !/\b(?:through|until|next|this turn|combat)\b/iu.test(op.text) && op.until == null && Array.isArray(board) && describeCriteriaAlreadyMet(criteria.criteria, board)
    && (criteria.criteria.every(c => c.kind === 'life' && c.player === 'you' && c.min != null) || /^\s*(?:maintain|keep|preserve|protect)\b/iu.test(op.text))) {
    op.mode = 'maintain';
  }
  // Environment 91: "Survive the opponent's next turn" with a life floor he is above names its own end.
  if (type === 'objective' && op.mode == null && op.until == null && /\b(?:opponent|mage)(?:'s|’s)? next turn\b/iu.test(op.text) && Array.isArray(board)
    && board.filter(seat => seat && !seat.is_you).length === 1 && criteria.criteria.length
    && criteria.criteria.every(c => c.kind === 'life' && c.player === 'you' && c.min != null) && describeCriteriaAlreadyMet(criteria.criteria, board)) {
    op.mode = 'until';
    op.until = 'my_next_turn';
  }
  if (type === 'objective' && ledger.sequences) keepTrueReading(op, criteria.criteria, board);
  const temporal = ['objective', 'task'].includes(type) ? temporalSpec(type, op, criteria.criteria, board) : { mode: 'achieve', until: null };
  if (temporal.error) return { error: temporal.error, fields: ['mode', 'until'] };
  const assumed = assumptionsSpec(type, op.assumptions, board);
  if (assumed.error) return { error: assumed.error, fields: ['assumptions'] };
  if (temporal.mode === 'achieve' && ['objective', 'task'].includes(type) && criteria.criteria.length && Array.isArray(board)) {
    const already = describeCriteriaAlreadyMet(criteria.criteria, board);
    if (already) {
      const keep = type === 'objective' ? ' If it should stay true, say so: "mode": "maintain", or "mode": "until" with "until": "end_of_opponent_combat" (or end_of_combat, end_of_turn, my_next_turn, opponent_next_turn).' : '';
      return {
        error: `Those criteria are already met right now (${already}), so this ${type} would close immediately. Pick a future milestone not yet true on the board (for counters/Station use {"kind":"counters","name":"...","counter":"charge","min":N}), or skip establishing it if it is already done.${keep}`,
        fields: ['criteria'],
      };
    }
  }

  let policySpec = null;
  let policyGrounding = null;
  if (type === 'policy') {
    const normalized = normalizePolicySpec(ledger, op, board, { issuer });
    if (normalized.error) return { error: normalized.error, fields: normalized.fields ?? ['policy'] };
    policySpec = normalized.spec;
    policyGrounding = normalized.grounding;
  }
  const requirements = battlefieldRequirements(type, op.requires, board);
  if (requirements.error) return { error: requirements.error, fields: ['requires'] };
  const order = taskOrder(ledger, type, op.after);
  if (order.error) return { error: order.error, fields: ['after'] };
  const usesSpec = taskUses(type, op.uses, board);
  if (usesSpec.error) return { error: usesSpec.error, fields: ['uses'] };
  const winSpec = taskWindow(type, op.window);
  if (winSpec.error) return { error: winSpec.error, fields: ['window'] };

  // Environment 35: every new strategy after the first says what changed. Game 2026-12-18_03-09 set eight strategies,
  // four on consecutive planning calls, each with an empty "why"; only what it closed had reasons.
  if (type === 'strategy' && (ledger.next?.strategy ?? 1) > 1 && !words(op.why)) {
    return { error: 'A new strategy replaces your earlier one: give "why" saying what changed on the board (a new threat, a card lost, a life total) that the old strategy cannot handle.', fields: ['why'] };
  }

  // Deduplicate before capacity checks.
  const duplicate = findDuplicateCommanderEntry(ledger, {
    type, parentId: parent?.id ?? null, op, criteria: criteria.criteria,
    requirements: requirements.cards, order: order.after, policySpec,
  });
  if (duplicate) {
    return {
      reused: duplicate,
      change: {
        op: 'keep', id: duplicate.id, type,
        admission: 'deduplicated', reused: true, why: words(op.why),
      },
    };
  }

  // Detect conflicting active policies separately from duplicates.
  if (type === 'policy') {
    const conflict = findPolicyConflict(ledger, policySpec, parent?.id ?? null);
    if (conflict) {
      return {
        error: `Policy conflicts with active ${conflict.other.id} on ${conflict.overlapDecisions.join(', ')}. Revise or close ${conflict.other.id} first.`,
        admission: 'conflicted',
        conflicts_with: [conflict.other.id],
        conflicting_scopes: conflict.overlapDecisions,
        fields: ['constraint', 'scope'],
      };
    }
  }

  let premiseAssessment = null;
  if (['objective', 'plan', 'task'].includes(type) && board) {
    const parentCriteria = parent?.versions?.at(-1)?.criteria || (parent?.parent ? find(ledger, parent.parent)?.versions?.at(-1)?.criteria : null) || [];
    premiseAssessment = assessPremise({
      text: words(op.text), why: words(op.why), criteria: criteria.criteria, parentCriteria,
      after: order.after, uses: usesSpec.uses, cards: op.cards, board, ledger, rulesData,
    });
    if (premiseAssessment.status === 'contradicted') {
      return {
        error: premiseAssessment.reason,
        admission: 'contradicted',
        premise_assessment: premiseAssessment,
        fields: ['text', 'uses', 'criteria'],
      };
    }
  }

  if (type === 'objective' && !ledger.sequences) {
    if (proposed(ledger, 'objective').length >= COMMANDER_PROPOSED_LIMITS.objective) {
      return { error: `Too many proposed objectives (${COMMANDER_PROPOSED_LIMITS.objective}); attach a plan or abandon one first.`, fields: ['type'] };
    }
  } else {
    // Environment 82 (harness report): game 2026-12-23_22-39-11 filled all four plan slots with three ways to "destroy a
    // Blood Moon", then lost three planning calls to "Close an active plan first." (one new plan repeated plan7 word for
    // word). A plan or task that repeats an open sibling is refused by naming it, and the limit says what is open.
    const siblings = active(ledger, type).filter(e => (e.parent ?? null) === (parent?.id ?? null));
    const same = siblings.find(e => sameIntent(current(e).text, op.text));
    if (same && ['plan', 'task'].includes(type)) {
      return { error: `${same.id} already says "${current(same).text}". Keep or revise ${same.id} instead of establishing it again.`, fields: ['text'] };
    }
    if (active(ledger, type).length >= COMMANDER_LIMITS[type]) {
      const open = active(ledger, type);
      return { error: `Close an active ${type} first: all ${COMMANDER_LIMITS[type]} are open (${open.map(e => `${e.id} "${current(e).text}"`).join('; ')}). Abandon the one you no longer need with {"op": "abandon", "id": "${open[0].id}", "why": "..."} in this same reply, before this op.`, fields: ['type'] };
    }
  }

  const id = `${type}${ledger.next[type]++}`;
  const why = words(op.why);
  const by = issuer === 'operator' ? 'operator' : 'steve';
  const initialStatus = type === 'objective' && !ledger.sequences ? 'proposed' : 'active';
  const version = { v: 1, text: words(op.text), why, turn, criteria: criteria.criteria,
    ...(temporal.mode !== 'achieve' && { mode: temporal.mode, ...(temporal.until && { until: temporal.until }) }),
    ...(assumed.assumptions && { assumptions: assumed.assumptions }),
    ...(requirements.cards.length && { requires: requirements.cards }),
    ...(order.after.length && { after: order.after }),
    ...(usesSpec.uses && { uses: usesSpec.uses }),
    ...(winSpec.window && { window: winSpec.window }),
    ...(policySpec && policySpec) };
  const advisories = criteriaAdvisories(type, version.text, version.criteria);
  if (advisories.length) version.advisories = advisories;
  const entry = { id, type, parent: parent?.id ?? null, status: initialStatus, established_turn: turn, closed_turn: null,
    ...(policySpec && { authority: policySpec.authority, authority_tier: policySpec.authority_tier }),
    versions: [version], history: [{ op: 'establish', turn, why, by, planning }] };
  const structuredNames = [
    ...criteria.criteria.map((c) => c.name).filter(Boolean),
    ...requirements.cards.map((c) => c.name),
    ...(policySpec?.cards ?? []).map((c) => c.name),
  ];
  const warnings = textGroundingWarnings(version.text, board, structuredNames);
  const grounding = policyGrounding ?? {
    parent: parent?.id ?? null,
    ...(criteria.criteria.length && { criteria: criteria.criteria }),
    ...(requirements.cards.length && { requires: requirements.cards.map((c) => c.id) }),
    ...(order.after.length && { after: order.after }),
  };
  return {
    entry,
    change: {
      op: 'establish', id, type, text: version.text, why,
      status: initialStatus,
      admission: initialStatus === 'proposed' ? 'proposed' : 'accepted',
      ...(initialStatus === 'proposed' && { missing_requirements: ['active_plan'] }),
      grounding,
      ...(premiseAssessment && { premise_assessment: { status: premiseAssessment.status, premise: premiseAssessment.premise, ...(premiseAssessment.reason && { reason: premiseAssessment.reason }) } }),
      ...(warnings.length && { grounding_warnings: warnings }),
      ...(policySpec && { authority: policySpec.authority, priority: policySpec.priority, sources: policySpec.provenance.sources }),
    },
  };
}

const TASK_WINDOWS = ['precombat', 'before_blockers', 'combat', 'postcombat', 'end_step', 'same_turn'];
const ATOMIC_VERBS = /\b(?:cast|play|activate|crack|sacrifice|sac|attack|swing|block|equip|fetch|tap|untap|discard|exile|destroy|counter|draw|tutor)\b/iu;

/**
 * The text a task commands, without the parts that are its consequence, payment or timing. A task is one action
 * Steve takes, but its text may name what the action is for ("Cast Thoughtseize to see their hand"), the mana that
 * pays for it ("Tap eight lands and cast Darksteel Monolith"), what its trigger does ("Attack with Bane; exile
 * Lathril if able") or when it can happen ("Wait to untap six mana, then cast Zhulodok"). Six of the ten recorded
 * refusals through 2026-12-20 were these; two actions that are each a decision ("Play a land and cast Nihil
 * Spellbomb", "Cast and sacrifice Mishra's Bauble") are still refused.
 */
function commandedText(text) {
  return String(text || '')
    // "to <verb> ..." after the action is its purpose; "to" before a zone, player or target is not (live game
    // 2026-12-20_19-38-07 plan #19: "Cast Korvold ... to establish a second threat and draw cards" was refused).
    .replace(/\bto (?!(?:target|the|a|an|your|their|its|his|her|my|hand|play|battlefield|graveyard|exile|library|it|them|each|any|all|one|two|three|\d+)\b)[a-z]+\b[^,;.]*/giu, ' ')
    .replace(/[^,;.]*\b(?:if able|if possible|if it can|with (?:its|the) trigger|when it (?:enters|attacks|resolves))\b[^,;.]*/giu, ' ')
    .replace(/\bwait (?:to|until|for)\b[^,;.]*/giu, ' ');
}

const PAYMENT_TAP = /^\s*tap\b[^,;]*$/iu;
const CAST_LIKE = /\b(?:cast|activate|play|equip)\b/iu;

export function checkAtomicTaskText(type, text) {
  if (type !== 'task') return null;
  const s = commandedText(text).trim();
  const actions = parts => {
    const acting = parts.filter(p => ATOMIC_VERBS.test(p));
    // Tapping mana sources for a cast in the same task is that cast's payment, not a second action.
    return acting.some(p => CAST_LIKE.test(p)) ? acting.filter(p => !PAYMENT_TAP.test(p) || CAST_LIKE.test(p)) : acting;
  };
  const parts = s.split(/(?:,\s*then\b|\band then\b|;\s*then\b|;\s*)/iu).map(x => x.trim()).filter(Boolean);
  if (parts.length >= 2 && actions(parts).length >= 2) {
    return 'Each task must be one atomic action. Split sequenced steps into separate tasks linked with "after".';
  }
  const andSplit = s.split(/\s+and\s+/iu).map(x => x.trim()).filter(Boolean);
  if (andSplit.length >= 2 && andSplit.every(p => ATOMIC_VERBS.test(p)) && actions(andSplit).length >= 2) {
    return 'Each task must be one atomic action. Split sequenced steps into separate tasks linked with "after".';
  }
  return null;
}

function taskWindow(type, window) {
  if (window == null || window === '') return { window: null };
  if (type !== 'task') return { error: type === 'objective' ? 'An objective has no "window": when to do something belongs to the play itself, not to the state you want.' : 'Only tasks can specify an execution "window".' };
  const w = String(window).trim().toLowerCase();
  if (!TASK_WINDOWS.includes(w)) {
    return { error: `Task "window" must be one of ${TASK_WINDOWS.join(', ')}.` };
  }
  return { window: w };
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

/**
 * A task's "uses" (environment 34): the exact ability it means to activate, kept apart from its completion criteria.
 * {card, id?, ability}: "ability" is how the ability starts ("-2", "+1", "Equip", "{1}:"). An id pins one copy, and it
 * must be a permanent he controls with that name. Without an id, two copies offering the ability are shown as unbound.
 */
export function taskUses(type, uses, board) {
  if (uses == null) return { uses: null };
  const fail = { error: 'Task "uses" is {"card": "<permanent name>", "id": "<its ID, optional>", "ability": "how the ability starts, like -2, +1 or Equip"}.' };
  if (type !== 'task' || typeof uses !== 'object' || Array.isArray(uses)) return fail;
  const ability = typeof uses.ability === 'string' ? uses.ability.trim().slice(0, 60) : '';
  if (!ability) return fail;
  const own = myCards(board).cards;
  let card = typeof uses.card === 'string' ? uses.card.trim() : '';
  let id = uses.id == null || uses.id === '' ? null : String(uses.id).trim();
  if (id) {
    const held = own[id];
    if (!held || held.zone !== 'battlefield') return { error: `Task "uses" id ${id} is not a permanent you control.` };
    if (card && card.toLowerCase() !== String(held.name).toLowerCase()) return { error: `Task "uses" id ${id} is ${held.name}, not ${card}.` };
    card = held.name;
  }
  if (!card) return fail;
  return { uses: { card, ...(id && { id }), ability } };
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

const usesText = (v, entry) => (v.uses && entry.status === 'active'
  ? ` | uses ${v.uses.card}${v.uses.id ? ` (${v.uses.id})` : ''}: ${v.uses.ability}` : '');

function closeCommander(entry, status, { turn, why, by, planning = null, decision = null, evidence = null }) {
  entry.status = status;
  entry.closed_turn = turn;
  entry.ending = { status, why, by, planning, decision, evidence, verification: evidence ? 'confirmed' : 'unverified' };
  entry.history.push({ op: status, turn, ...entry.ending });
}

function reconcileObjectives(ledger, { turn = null, planning = null, decision = null } = {}) {
  const changes = [];
  if (ledger.sequences) return changes; // an objective stands on its own; no plan holds it up (environment 93)
  const activePlansByObjective = new Set(active(ledger, 'plan').map((p) => p.parent).filter(Boolean));
  for (const obj of proposed(ledger, 'objective')) {
    if (!activePlansByObjective.has(obj.id)) continue;
    if (active(ledger, 'objective').length >= COMMANDER_LIMITS.objective) continue;
    obj.status = 'active';
    obj.history.push({ op: 'promote', turn, by: 'engine', why: 'Grounded plan attached.', planning, decision });
    changes.push({
      op: 'promote', id: obj.id, type: 'objective',
      admission: 'promoted', status: 'active',
      satisfied_requirements: ['active_plan'],
    });
  }
  for (const obj of active(ledger, 'objective')) {
    if (activePlansByObjective.has(obj.id)) continue;
    obj.status = 'proposed';
    obj.history.push({ op: 'demote', turn, by: 'engine', why: 'No active supporting plan.', planning, decision });
    changes.push({
      op: 'demote', id: obj.id, type: 'objective',
      admission: 'demoted', status: 'proposed',
      lost_requirements: ['active_plan'],
    });
  }
  return changes;
}

function validateCommanderHierarchy(ledger) {
  for (const entry of working(ledger)) {
    const parentType = entry.type === 'sequence' ? find(ledger, entry.parent)?.type : COMMANDER_PARENTS[entry.type];
    if (!parentType) continue;
    const parent = find(ledger, entry.parent);
    const parentValid = parent && parent.type === parentType &&
      (parent.status === 'active' || (entry.type === 'plan' && parent.status === 'proposed'));
    if (!parentValid) {
      return `${entry.id} (${entry.type}) has invalid or closed parent ${entry.parent ?? 'none'}.`;
    }
  }
  for (const [type, limit] of Object.entries(COMMANDER_LIMITS)) {
    if (active(ledger, type).length > limit) {
      return `Active ${type} count exceeds limit of ${limit}.`;
    }
  }
  if (proposed(ledger, 'objective').length > COMMANDER_PROPOSED_LIMITS.objective) {
    return `Proposed objective count exceeds limit of ${COMMANDER_PROPOSED_LIMITS.objective}.`;
  }
  return null;
}

/**
 * Apply one planning answer's operations in order, to a copy. Returns the new ledger and what
 * was applied and refused; the caller decides whether to keep it. Each op stands alone: a
 * refused op doesn't stop the rest.
 */
/** One assess or intend op on ledger.table (mutates ledger). The player must be an opponent still in the game. */
function tableRead(ledger, kind, op, { board, turn, planning, why }) {
  const name = words(String(op.player ?? ''));
  const opponents = (board ?? []).filter(s => !s.is_you);
  const seat = opponents.find(s => s.name === name) ?? opponents.find(s => s.name.toLowerCase() === name.toLowerCase());
  if (!seat) return { error: `"player": "${name}" is not an opponent at this table${opponents.length ? `. Name one of ${opponents.map(s => `"${s.name}"`).join(', ')}` : ''}.`, fields: ['player'] };
  if (Number(seat.life) <= 0 || seat.has_left) return { error: `${seat.name} is out of the game; there is nothing to read.`, fields: ['player'] };
  if (!why) return { error: `"${kind}" needs "why": for assess, the facts it rests on; for intend, what it should achieve.`, fields: ['why'] };
  const row = ((ledger.table ??= {})[seat.name] ??= { history: [] });
  // What the board showed when he wrote it, so the Planner can tell a stale read from a current one.
  const creatures = (seat.battlefield ?? []).filter(c => c?.power != null && c?.toughness != null && !c?.is_land);
  const seen = { life: Number(seat.life), power: creatures.reduce((t, c) => t + (Number(c.power) || 0), 0),
    out: opponents.filter(s => Number(s.life) <= 0 || s.has_left).length };
  if (kind === 'assess') {
    const threat = words(String(op.threat ?? '')).toLowerCase();
    if (!THREAT_LEVELS.includes(threat)) return { error: `"threat" is one of ${THREAT_LEVELS.join(', ')}: how dangerous ${seat.name} is to you.`, fields: ['threat'] };
    row.assessment = { threat, why, turn, planning, seen };
    row.history.push({ op: 'assess', threat, why, turn, planning, seen });
    return { change: { op: 'assess', player: seat.name, threat, why } };
  }
  const intent = words(String(op.intent ?? '')).toLowerCase();
  if (!INTENTS.includes(intent)) return { error: `"intent" is one of ${INTENTS.map(i => `${i} (${INTENT_WORDS[i]})`).join(', ')}.`, fields: ['intent'] };
  row.intent = { intent, why, turn, planning, seen };
  row.history.push({ op: 'intend', intent, why, turn, planning, seen });
  return { change: { op: 'intend', player: seat.name, intent, why } };
}

/** Active tasks whose text or "uses" names one of his untapped creatures with a tap, crew, station or sacrifice. */
export function blockerSpendingWork(ledger, pressure) {
  const ids = new Set((pressure?.blockers ?? []).map(b => String(b.id)));
  if (!ids.size) return [];
  const out = [];
  for (const e of ledger?.entries ?? []) {
    if (!['task', 'sequence'].includes(e.type) || e.status !== 'active') continue;
    const v = current(e);
    const text = `${v.text ?? ''} ${JSON.stringify(v.uses ?? '')}${(v.steps ?? []).map(s => ` ${describeStep(s)} ${s.id ?? ''}`).join(';')}`;
    if (!/\b(tap|crew|station|sacrific)/iu.test(text)) continue;
    const hit = [...ids].find(id => new RegExp(`\\b${id}\\b`, 'u').test(text))
      ?? (pressure.blockers.find(b => text.includes(b.name))?.id);
    if (hit) out.push(`${e.id} "${v.text}" spends ${hit} ${pressure.blockers.find(b => String(b.id) === String(hit))?.name ?? ''}`.trim());
  }
  return out;
}

/** Marks a player who left as out in the table read; their read stays in the record. */
export function tableReadOut(ledger, player) {
  if (ledger?.table?.[player]) ledger.table[player].out = true;
}

/** The table read for a prompt: his beliefs and intents per opponent, kept apart from the game's facts. */
export function tableReadText(ledger, board = null) {
  if (!ledger?.commander) return '';
  const opponents = (board ?? []).filter(s => !s.is_you && !(Number(s.life) <= 0 || s.has_left)).map(s => s.name);
  const names = [...new Set([...opponents, ...Object.keys(ledger.table ?? {})])];
  if (!names.length) return '';
  const lines = ['Your table read (your beliefs and intentions; the facts are in TABLE AT A GLANCE):'];
  for (const name of names) {
    const row = ledger.table?.[name] ?? {};
    if (row.out || (board && !opponents.includes(name))) continue;
    const a = row.assessment ? `threat ${row.assessment.threat} (round ${row.assessment.turn ?? '?'}: ${row.assessment.why})` : 'threat not assessed yet';
    const i = row.intent ? `intent ${row.intent.intent} (round ${row.intent.turn ?? '?'}: ${row.intent.why})` : 'no intent yet';
    // Environment 78: what moved since the read was written, beside it, so a stale belief reads as one.
    const moved = board ? readShift(board, { [name]: row })[0] : null;
    lines.push(`  ${name}: ${a}; ${i}${moved ? ` · since this read: ${moved.why.join('; ')}` : ''}`);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

export function applyOps(ledger, ops, { turn = null, board = null, planning = null, decision = null, issuer = 'steve', rulesData = null, priorLabels = null, stepCheck = null } = {}) {
  const next = clone(ledger);
  const by = issuer === 'operator' ? 'operator' : 'steve';
  const applied = [];
  const rejected = [];
  const touched = new Set();
  if (!Array.isArray(ops)) return { ledger: next, applied, rejected: [{ op: ops, error: '"ops" must be a list', fields: ['ops'] }] };
  // An entry left open under a closed parent must not veto an answer that never touched it (game
  // 2026-12-17_15-26-42 lost 51 planning calls that way). Close it with its parent's ending first, as the
  // engine's own act, recorded with the answer.
  if (next.commander) {
    for (const entry of working(next)) {
      const parent = entry.parent ? find(next, entry.parent) : null;
      if (!parent || ['active', 'proposed'].includes(parent.status)) continue;
      const ended = cascadeChildren(next, new Set([parent.id]), parent.status, { turn, planning, decision });
      for (const child of ended) {
        touched.add(child.id);
        applied.push({ op: child.status, id: child.id, why: child.why, cascade: true, repair: true,
          ending: find(next, child.id).ending });
      }
    }
  }

  const refuse = (op, error, extra = null) => rejected.push({
    op,
    error,
    ...(extra?.fields && { fields: extra.fields }),
    ...(extra?.admission && { admission: extra.admission }),
    ...(extra?.premise_assessment && { premise_assessment: extra.premise_assessment }),
    ...(extra?.conflicts_with && { conflicts_with: extra.conflicts_with }),
    ...(extra?.conflicting_scopes && { conflicting_scopes: extra.conflicting_scopes }),
  });
  // Reply-local labels (environment 40, 2026-12-18). Gemma 12B numbered its own new entries: {"type": "objective",
  // "id": "objective3"} then {"type": "plan", "for": "objective3"}. The ledger made it objective5, and "objective3" was
  // an old closed entry, so the plan and its tasks were refused (game 2026-12-18_17-15-35, planning 6 and 8, both
  // attempts). An "id" on an establish is a label for this reply only; later references in the reply resolve to what
  // that op created. A label whose establish failed never falls through to an older entry with the same id.
  const normalizedOps = ops.map(o => normalizeOp(o, next));
  const labelCount = new Map();
  for (const n of normalizedOps) {
    const o = n.op;
    if (!n.error && o && typeof o === 'object' && String(o.op ?? '').toLowerCase() === 'establish' && o.id != null) {
      labelCount.set(String(o.id), (labelCount.get(String(o.id)) ?? 0) + 1);
    }
  }
  const labels = new Map(); // label -> { status: 'created' | 'failed', assigned }
  // Environment 68: a targeted repair continues the first reply, so the labels its accepted ops created still resolve
  // to the same entries. Only created labels carry over: a refused one is free to be established again.
  for (const [label, known] of priorLabels ?? []) if (known?.status === 'created') labels.set(label, known);
  // Labels shadow only entries that existed before this reply: he can't know what the ledger numbered his new ones.
  const before = new Set((next.entries ?? []).map(e => e.id));
  const refusedTypes = new Set(); // environment 41: establish types refused in this reply
  const replyTypes = new Set(normalizedOps.filter(n => !n.error && String(n.op?.op ?? '').toLowerCase() === 'establish' && n.op?.type).map(n => String(n.op.type).toLowerCase()));

  for (const [index, original] of ops.entries()) {
    const a0 = applied.length;
    const r0 = rejected.length;
    const norm = normalizedOps[index];
    let op = norm.op;
    const resolutions = [];
    let label = null;
    let plain = null;
    let tracked = null;
    let reads = null;
    let snapshot = null;
    let lessonsCited = null;
    try {
    if (norm.error) { refuse(original, norm.error, { fields: norm.fields }); continue; }
    if (!op || typeof op !== 'object') { refuse(op, 'each op is an object like {"op": "keep", "id": "plan1", "why": "..."}'); continue; }
    if (next.commander) {
      // Environment 44: the prompt's operation shapes are slots in <angle brackets>; one copied as written is refused.
      const slot = slotCopied(op);
      if (slot) { refuse(op, `${slot.path} is "${slot.value}", a slot from the operation shapes copied as written. Fill it from the game.`, { fields: [slot.path] }); continue; }
      const isEstablish = String(op.op ?? '').toLowerCase() === 'establish';
      label = isEstablish && op.id != null ? String(op.id) : null;
      if (label && labelCount.get(label) > 1) {
        refuse(op, `"id": "${label}" labels ${labelCount.get(label)} new entries in this reply. Give each new entry its own label, or none.`, { fields: ['id'] });
        continue;
      }
      if (label) {
        const existing = before.has(label) ? find(next, label) : null;
        if (existing && ['active', 'proposed'].includes(existing.status)) {
          refuse(op, `"id": "${label}" is already your ${existing.type} "${current(existing).text}". Leave "id" out to add a new ${op.type ?? 'entry'}, or revise ${label}.`, { fields: ['id'] });
          continue;
        }
      }
      const resolved = resolveReplyRefs(next, op, { labels, labelCount, isEstablish, resolutions, before, refusedTypes, replyTypes });
      if (resolved.error) { refuse(op, resolved.error, { fields: resolved.fields }); continue; }
      op = resolved.op;
      // Environment 41: every field he sent must be read. Track reads, and roll the op back if one was not.
      plain = op;
      reads = new Set(['op', ...(label ? ['id'] : [])]);
      snapshot = { ledger: clone(next), touched: new Set(touched) };
      op = trackReads(op, reads);
      tracked = op;
    }
    const kind = String(op.op || '').trim().toLowerCase();
    const why = words(op.why);
    // Environment 41: a lessons citation on an op is the reply's citation (play.mjs citedLessons); kept, not dropped.
    if (Array.isArray(op.lessons) && op.lessons.length) lessonsCited = op.lessons.map(String);
    if (!OPS.includes(kind)) { refuse(op, unknownOpText(op), { fields: ['op'] }); continue; }

    if (kind === 'establish') {
      if (next.commander) {
        const result = commanderEntry(next, op, { turn, board, planning, issuer, rulesData, refusedTypes, stepCheck });
        if (result.error) { refuse(op, result.error, result); continue; }
        if (result.reused) {
          touched.add(result.reused.id);
          applied.push(result.change);
          continue;
        }
        if (result.replaces) {
          closeCommander(result.replaces, 'abandoned', { turn, why: `Replaced by ${result.entry.id}.`, by, planning, decision });
          applied.push({ op: 'abandoned', id: result.replaces.id, why: `Replaced by ${result.entry.id}.`, cascade: true, ending: result.replaces.ending });
        }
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

    if (kind === 'assess' || kind === 'intend') {
      if (!next.commander) { refuse(op, `"${kind}" belongs to Commander planning.`, { fields: ['op'] }); continue; }
      const result = tableRead(next, kind, op, { board, turn, planning, why });
      if (result.error) { refuse(op, result.error, { fields: result.fields }); continue; }
      applied.push(result.change);
      continue;
    }

    const id = String(op.id || '').trim();
    const entry = ENTRY_ID.test(id) ? find(next, id) : null;
    if (!entry) { refuse(op, `"${op.id ?? ''}" is not one of your goals or plans`, { fields: ['id'] }); continue; }
    if (next.commander && entry.type === 'goal') { refuse(op, 'XMage determines the result of the fixed game goal. Update its strategy instead.', { fields: ['id'] }); continue; }
    const isWorking = entry.status === 'active' || (next.commander && entry.status === 'proposed');
    // Environment 39: closing what this same answer already closed by cascade (abandon plan1, then abandon its task4)
    // is redundant, not wrong. Game 2026-12-18_16-59-14 lost three planning calls to "task4 is already abandoned".
    if (!isWorking && touched.has(id) && CLOSERS[kind] === entry.status) {
      applied.push({ op: kind, id, why, noop: `already ${entry.status} by an earlier op in this answer` });
      continue;
    }
    if (!isWorking) { refuse(op, `${id} is already ${entry.status}`, { fields: ['id'] }); continue; }
    // Environment 82 (harness report): "keep" after a revise in the same reply changes nothing, so it is a no-op, not
    // a refusal (2026-12-23_22-39-11 plan #16, which also cost the reply its JSON on the retry).
    if (touched.has(id) && kind === 'keep') { applied.push({ op: kind, id, why, noop: 'already changed by an earlier op in this answer' }); continue; }
    if (touched.has(id)) { refuse(op, `${id} already has an op in this answer`, { fields: ['id'] }); continue; }
    const entryAuthority = entry.authority ?? current(entry)?.authority ?? null;
    if (entryAuthority === 'operator' && by !== 'operator' && kind !== 'keep') {
      refuse(op, `${id} is a Tier-1 operator policy and cannot be modified or closed by the planner.`, { fields: ['id'] });
      continue;
    }

    if (kind === 'keep') {
      // Environment 66: entries he doesn't mention stay as they are, so a keep only answers a flag. Any other keep
      // is accepted and recorded as a no-op, not refused: a refusal would cost a retry for nothing.
      if (next.commander && !openFlags(next).some(f => f.plan === id) && !(next.sequences && turn != null && holdRoundsLeft(entry, turn) != null)) {
        touched.add(id);
        applied.push({ op: 'keep', id, why, noop: 'not flagged: entries you leave out stay as they are' });
        continue;
      }
      entry.history.push({ op: 'keep', turn, why, by, planning });
      touched.add(id);
      applied.push({ op: 'keep', id, why });
      continue;
    }

    // Environment 93: a revise with new steps is a new sequence in its place; the old one's record stays as it was.
    if (kind === 'revise' && entry.type === 'sequence') {
      if (op.steps == null) { refuse(op, `Revising ${id} means giving its new "steps". Leave it out to keep it as it is.`, { fields: ['steps'] }); continue; }
      const made = sequenceEntry(next, { text: op.text ?? current(entry).text, steps: op.steps, why, for: op.for ?? entry.parent }, { turn, board, planning, issuer, stepCheck });
      if (made.error) { refuse(op, made.error, made); continue; }
      touched.add(id);
      if (made.reused) { applied.push(made.change); continue; }
      closeCommander(entry, 'abandoned', { turn, why: `Replaced by ${made.entry.id}.`, by, planning, decision });
      applied.push({ op: 'abandoned', id, why: `Replaced by ${made.entry.id}.`, cascade: true, ending: entry.ending });
      next.entries.push(made.entry);
      touched.add(made.entry.id);
      applied.push(made.change);
      continue;
    }

    if (kind === 'revise') {
      const before = current(entry);
      const text = op.text != null ? words(op.text) : before.text;
      const err = checkText(text, entry.type);
      if (err) { refuse(op, err); continue; }
      let version = { v: before.v + 1, text, turn, why };
      if (next.commander) {
        const criteria = criteriaFor(entry.type, op.criteria ?? before.criteria, board);
        if (criteria.error) { refuse(op, criteria.error, { fields: ['criteria'] }); continue; }
        const criteriaGrounding = groundCommanderCriteria(entry.type, criteria.criteria, { text, why }, board);
        if (criteriaGrounding) { refuse(op, criteriaGrounding.error, criteriaGrounding); continue; }
        version.criteria = criteria.criteria;
        if (['objective', 'task'].includes(entry.type)) {
          const temporal = temporalSpec(entry.type, op, criteria.criteria, (op.mode != null || op.criteria != null) ? board : null, { previous: before });
          if (temporal.error) { refuse(op, temporal.error, { fields: ['mode', 'until'] }); continue; }
          if (temporal.mode !== 'achieve') { version.mode = temporal.mode; if (temporal.until) version.until = temporal.until; }
          if (temporal.mode !== (before.mode ?? 'achieve') || temporal.until !== (before.until ?? null)) delete entry.temporal;
        }
        if (op.assumptions !== undefined || before.assumptions) {
          const assumed = assumptionsSpec(entry.type, op.assumptions, board, { previous: before });
          if (assumed.error) { refuse(op, assumed.error, { fields: ['assumptions'] }); continue; }
          if (assumed.assumptions) version.assumptions = assumed.assumptions;
          if (op.assumptions !== undefined) delete entry.assumption_checks;
        }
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
        if (op.uses === undefined && before.uses) version.uses = before.uses;
        if (op.uses !== undefined) {
          const usesSpec = taskUses(entry.type, op.uses, board);
          if (usesSpec.error) { refuse(op, usesSpec.error, { fields: ['uses'] }); continue; }
          if (usesSpec.uses) version.uses = usesSpec.uses;
        }
        if (op.window === undefined && before.window) version.window = before.window;
        if (op.window !== undefined) {
          const winSpec = taskWindow(entry.type, op.window);
          if (winSpec.error) { refuse(op, winSpec.error, { fields: ['window'] }); continue; }
          if (winSpec.window) version.window = winSpec.window;
        }
        const atomicErr = checkAtomicTaskText(entry.type, text);
        if (atomicErr) { refuse(op, atomicErr, { fields: ['text'] }); continue; }
        if (['objective', 'plan', 'task'].includes(entry.type) && board) {
          const parent = entry.parent ? find(next, entry.parent) : null;
          const grandParent = parent?.parent ? find(next, parent.parent) : null;
          const parentCriteria = parent?.versions?.at(-1)?.criteria || grandParent?.versions?.at(-1)?.criteria || [];
          const premiseCheck = assessPremise({
            text, why, criteria: version.criteria, parentCriteria,
            after: version.after, uses: version.uses, cards: op.cards ?? before.cards, board, ledger: next, rulesData,
          });
          if (premiseCheck.status === 'contradicted') {
            refuse(op, premiseCheck.reason, { admission: 'contradicted', premise_assessment: premiseCheck, fields: ['text', 'uses', 'criteria'] });
            continue;
          }
        }
      }
      if (!next.commander && entry.type === 'plan') {
        const planKind = op.kind != null ? String(op.kind).trim().toLowerCase() : before.kind;
        if (!PLAN_KINDS.includes(planKind)) { refuse(op, `kind must be one of ${PLAN_KINDS.join(', ')}`); continue; }
        let cards = before.cards;
        if (op.cards != null || planKind !== before.kind) {
          const checked = checkCards(op.cards != null ? op : { cards: before.cards.map((c) => c.id) }, planKind, board);
          if (checked.error) { refuse(op, checked.error); continue; }
          cards = checked.cards;
        }
        version = { ...version, kind: planKind, cards };
      } else if (entry.type === 'policy') {
        const normalized = normalizePolicySpec(next, op, board, { issuer, previous: before, selfId: id });
        if (normalized.error) { refuse(op, normalized.error, normalized); continue; }
        const conflict = findPolicyConflict({ ...next, entries: next.entries.filter((e) => e.id !== id) }, normalized.spec, entry.parent ?? null);
        if (conflict) {
          refuse(op, `Policy conflicts with active ${conflict.other.id} on ${conflict.overlapDecisions.join(', ')}. Revise or close ${conflict.other.id} first.`, {
            admission: 'conflicted', conflicts_with: [conflict.other.id], conflicting_scopes: conflict.overlapDecisions, fields: ['constraint', 'scope'],
          });
          continue;
        }
        version = { ...version, ...normalized.spec };
        entry.authority = normalized.spec.authority;
        entry.authority_tier = normalized.spec.authority_tier;
      }
      const same = version.text === before.text && JSON.stringify(version.cards ?? null) === JSON.stringify(before.cards ?? null) &&
        JSON.stringify(version.requires ?? null) === JSON.stringify(before.requires ?? null) &&
        JSON.stringify(version.after ?? null) === JSON.stringify(before.after ?? null) &&
        JSON.stringify(version.uses ?? null) === JSON.stringify(before.uses ?? null) &&
        JSON.stringify(version.criteria ?? null) === JSON.stringify(before.criteria ?? null) &&
        // Environments 57 and 58: a revise that only changes the mode, its event or the assumptions is a change.
        (version.mode ?? 'achieve') === (before.mode ?? 'achieve') && (version.until ?? null) === (before.until ?? null) &&
        JSON.stringify(version.assumptions ?? null) === JSON.stringify(before.assumptions ?? null) &&
        version.kind === before.kind &&
        JSON.stringify(version.scope ?? null) === JSON.stringify(before.scope ?? null) &&
        JSON.stringify(version.condition ?? null) === JSON.stringify(before.condition ?? null) &&
        JSON.stringify(version.constraint ?? null) === JSON.stringify(before.constraint ?? null) &&
        JSON.stringify(version.exception ?? null) === JSON.stringify(before.exception ?? null) &&
        JSON.stringify(version.lifetime ?? null) === JSON.stringify(before.lifetime ?? null) &&
        JSON.stringify(version.provenance ?? null) === JSON.stringify(before.provenance ?? null) &&
        version.priority === before.priority;
      if (same) {
        // The shakedown (2026-12-13): Gemma often "revises" to the same words when he means keep. Count it as a keep,
        // marked, rather than spending a retry on it.
        entry.history.push({ op: 'keep', turn, why, by, planning, as: 'unchanged_revise' });
        touched.add(id);
        applied.push({ op: 'keep', id, why, as: 'unchanged_revise' });
        continue;
      }
      const advisories = criteriaAdvisories(entry.type, version.text, version.criteria);
      if (advisories.length) version = { ...version, advisories };
      entry.versions.push(version);
      entry.history.push({ op: 'revise', turn, why, by, planning, v: version.v });
      touched.add(id);
      applied.push({ op: 'revise', id, v: version.v, text: version.text, ...(entry.type === 'plan' ? { kind: version.kind, cards: version.cards } : {}), why });
      continue;
    }

    const status = CLOSERS[kind];
    if (next.commander) {
      const outcome = kind === 'achieve' ? 'completed' : status;
      if (!why) { refuse(op, `Explain why ${op.id ?? 'this entry'} ended: add "why" to the ${kind} op${op.note ? ' ("note" is read as "why" only when it is the op\'s only text)' : ''}.`, { fields: ['why'] }); continue; }
      if (outcome === 'completed' && entry.type === 'sequence') {
        refuse(op, `${id} completes when the game shows its last step done. To drop what is left of it, use {"op": "abandon", "id": "${id}", "why": "..."}.`);
        continue;
      }
      if (outcome === 'completed' && ['objective', 'task'].includes(entry.type)) {
        refuse(op, 'An objective or task completes when XMage evidence meets its criteria.');
        continue;
      }
      const objective = entry.type === 'plan' ? find(next, entry.parent) : null;
      const context = { turn, why, by, planning, decision,
        evidence: outcome === 'completed' ? objective?.ending?.evidence ?? null : null };
      closeCommander(entry, outcome, context);
      touched.add(id);
      applied.push({ op: kind, id, why, ending: entry.ending });
      const closed = new Set([id]);
      for (const child of [...cascadeChildren(next, closed, outcome, { turn, planning, decision }),
        ...cascadeBoundPolicies(next, closed, outcome, { turn, planning, decision })]) {
        touched.add(child.id);
        applied.push({ op: child.status, id: child.id, why: child.why, cascade: true, ending: find(next, child.id).ending });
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
    } finally {
      if (tracked) {
        for (const item of rejected.slice(r0)) if (item.op === tracked) item.op = plain;
        // A field that only repeats what the target entry already says (abandon task7 with its own "text") is an echo:
        // nothing is lost.
        const target = String(plain.op ?? '').toLowerCase() !== 'establish' && plain.id != null ? find(snapshot.ledger, String(plain.id)) : null;
        const echo = (f) => target && ((f === 'text' && words(plain.text) === current(target).text) || (f === 'type' && String(plain.type) === target.type) || (f === 'for' && String(plain.for) === target.parent));
        // Environment 82: an "id" on an assess or intend op names nothing anyone can point at later, so dropping it loses
        // nothing (2026-12-23_22-39-11 plan #12 was refused for "id": "assessment_mage_low").
        const harmless = (f) => f === 'id' && ['assess', 'intend'].includes(String(plain.op ?? '').toLowerCase());
        const unread = unreadFields(plain, reads).filter(f => !echo(f) && !harmless(f));
        if (unread.length) {
          if (rejected.length === r0) {
            // It applied, but would have lost what those fields said: undo it and refuse it, naming them.
            for (const key of Object.keys(next)) delete next[key];
            Object.assign(next, snapshot.ledger);
            touched.clear();
            for (const id of snapshot.touched) touched.add(id);
            applied.length = a0;
            refuse(plain, unreadText(plain, unread, reads), { fields: unread });
            rejected.at(-1).unread_fields = unread;
          }
        }
      }
      if (rejected.length > r0 && String(op?.op ?? '').toLowerCase() === 'establish' && op?.type) refusedTypes.add(String(op.type));
      if (lessonsCited) for (const item of applied.slice(a0)) if (!item.cascade) item.lessons = lessonsCited;
      // Environment 40: what a label became, so later ops in this reply resolve to it (or refuse when it failed).
      if (label && !labels.has(label)) {
        const made = applied.slice(a0).find(x => !x.cascade && (x.op === 'establish' || x.reused));
        labels.set(label, made ? { status: 'created', assigned: made.id, reused: Boolean(made.reused) } : { status: 'failed' });
        if (made) made.label = { label, assigned: made.id, ...(made.reused && { reused: true }) };
      }
      if (resolutions.length) {
        const outcome = rejected.length > r0 ? 'rejected' : 'applied';
        for (const item of [...applied.slice(a0), ...rejected.slice(r0)]) if (!item.cascade) item.resolution = resolutions.map(r => ({ ...r, op_outcome: outcome }));
      }
      // Provenance (environment 39): what he sent, what was read, and how it came out.
      if (norm.transforms?.length || norm.error) {
        const normalization = { original, normalized: norm.error ? null : op, transforms: norm.transforms ?? [], outcome: rejected.length > r0 ? 'rejected' : 'applied' };
        for (const item of applied.slice(a0)) if (!item.cascade) item.normalization = normalization;
        for (const item of rejected.slice(r0)) item.normalization = normalization;
      }
      // Environment 68: which op of the reply each outcome came from, for targeted repair.
      for (const item of applied.slice(a0)) if (!item.cascade && item.at == null) item.at = index;
      for (const item of rejected.slice(r0)) if (item.at == null) item.at = index;
    }
  }

  // Any op on a plan answers its open flags.
  let flagResolved = false;
  for (const flag of next.flags) {
    if (!flag.resolved_at && touched.has(flag.plan)) {
      flag.resolved_at = planning;
      flag.resolved_turn = turn;
      flag.resolved_by = applied.find((a) => a.id === flag.plan)?.op ?? null;
      flagResolved = true;
    }
  }
  if (next.commander) {
    if (rejected.some((r) => r.admission === 'contradicted')) {
      return {
        ledger: clone(ledger),
        applied: [],
        rejected,
        rolled_back: true,
      };
    }
    const lifecycleChanges = reconcileObjectives(next, { turn, planning, decision });
    applied.push(...lifecycleChanges);
    const hierarchyError = validateCommanderHierarchy(next);
    if (hierarchyError) {
      return {
        ledger: clone(ledger),
        applied: [],
        rejected: [...rejected, { op: null, error: hierarchyError, fields: ['hierarchy'] }],
        rolled_back: true,
      };
    }
  }
  if (applied.length || flagResolved) next.revision = (next.revision ?? 1) + 1;
  return { ledger: next, applied, rejected, labels };
}

/**
 * Close the open descendants of closed entries with the same outcome as their parent: a plan under a completed
 * objective completed with it, one under an abandoned objective was abandoned. Completed and abandoned are different
 * endings (Brad, 2026-12-17); until then Steve's own completions abandoned the children, and the engine's left them
 * open, which jammed every later planning answer in game 2026-12-17_15-26-42 (51 calls). The child has no evidence of
 * its own, so its ending is unverified and says it came from the parent. Adds the closed ids to closedIds.
 */
function cascadeChildren(ledger, closedIds, status, context) {
  const closed = [];
  // Entries are created after their parents, so one pass closes descendants in order.
  for (const child of working(ledger)) {
    if (!child.parent || !closedIds.has(child.parent)) continue;
    const parent = find(ledger, child.parent);
    // Environment 93: the board meeting an objective part-way through a sequence doesn't end the sequence. It goes on
    // under the strategy; only the strategy's own ending takes it along.
    if (child.type === 'sequence' && parent?.type === 'objective') {
      const strategy = active(ledger, 'strategy').find(s => s.id === parent.parent && !closedIds.has(s.id));
      if (strategy) { child.parent = strategy.id; continue; }
    }
    const why = `Parent ${child.parent} ${parent?.status ?? status}.`;
    closeCommander(child, status, { ...context, by: 'cascade', why });
    closedIds.add(child.id);
    closed.push({ id: child.id, type: child.type, text: current(child).text, ...child.ending });
  }
  return closed;
}

function cascadeBoundPolicies(ledger, closedIds, status, context) {
  const closed = [];
  for (const pol of active(ledger, 'policy')) {
    const bind = current(pol)?.lifetime?.bind;
    if (!bind || !closedIds.has(bind)) continue;
    const why = `Bound ${bind} ${status}.`;
    closeCommander(pol, status, { ...context, by: 'cascade', why });
    closed.push({ id: pol.id, type: pol.type, text: current(pol).text, ...pol.ending });
  }
  return closed;
}

/** Expire active policies bound to a previous turn. Mutates ledger and increments revision on change. */
export function expireTurnPolicies(ledger, turn, { ownTurn = true } = {}) {
  if (!ledger?.commander || !Number.isInteger(turn)) return [];
  const expired = [];
  for (const pol of active(ledger, 'policy')) {
    const v = current(pol);
    if (v?.lifetime?.bind !== 'turn') continue;
    // Environment 93: planned in his own turn, "turn" must still cover the opponent's next one, which belongs to the next
    // round when the opponent goes first. It ends when his own turn comes round again.
    if (ledger.sequences && !ownTurn && pol.established_turn >= turn - 1) continue;
    if (pol.established_turn != null && pol.established_turn < turn) {
      closeCommander(pol, 'completed', { turn, by: 'engine', why: `Turn ${pol.established_turn} ended.` });
      expired.push({ id: pol.id, type: pol.type, text: v.text, ...pol.ending });
    }
  }
  if (expired.length) ledger.revision = (ledger.revision ?? 1) + 1;
  return expired;
}

/**
 * Environment 93: a hold ends after HOLD_ROUNDS rounds unless he keeps it, so none lasts by being forgotten. Checked on
 * his own turn. Operator holds and holds bound to a turn keep their own endings.
 */
export function expireHolds(ledger, turn, { decision = null } = {}) {
  if (!ledger?.sequences || !Number.isInteger(turn)) return [];
  const expired = [];
  for (const pol of active(ledger, 'policy')) {
    if (holdRoundsLeft(pol, turn) == null || holdRoundsLeft(pol, turn) > 0) continue;
    closeCommander(pol, 'completed', { turn, decision, by: 'engine', why: `Held for ${HOLD_ROUNDS} rounds without being renewed.` });
    expired.push({ id: pol.id, type: pol.type, text: current(pol).text, ...pol.ending });
  }
  if (expired.length) ledger.revision = (ledger.revision ?? 1) + 1;
  return expired;
}

/** Rounds until a hold expires, or null for a policy that doesn't. A keep or a revise renews it. */
export function holdRoundsLeft(pol, turn) {
  const v = current(pol);
  if (pol.type !== 'policy' || (v.constraint?.kind ?? v.kind) !== 'hold' || (pol.authority ?? v.authority) === 'operator' || v.lifetime?.bind === 'turn') return null;
  const renewed = Math.max(pol.established_turn ?? turn, ...(pol.history ?? []).filter(h => ['keep', 'revise', 'establish'].includes(h.op)).map(h => h.turn ?? 0));
  return renewed + HOLD_ROUNDS - turn;
}

/** Raise review flags for active policies whose review_on trigger tags are observed. Mutates ledger. */
export function raisePolicyReviewFlags(ledger, { tags = [], turn = null, decision = null } = {}) {
  if (!ledger?.commander || !Array.isArray(tags) || !tags.length) return [];
  const tagSet = new Set(tags);
  const raised = [];
  for (const pol of active(ledger, 'policy')) {
    const v = current(pol);
    const triggers = (v?.lifetime?.review_on ?? []).filter(tr => tr !== 'card_left' && tagSet.has(tr));
    for (const trigger of triggers) {
      const marker = `trigger:${trigger}`;
      if (ledger.flags.some(f => f.plan === pol.id && f.card === marker && !f.resolved_at)) continue;
      if (ledger.flags.some(f => f.plan === pol.id && f.card === marker && f.version === v.v)) continue;
      const flag = {
        id: `flag${ledger.nextFlag++}`, plan: pol.id, version: v.v,
        card: marker, name: trigger.replace(/_/gu, ' '), where: 'triggered policy review',
        raised_turn: turn, raised_at_decision: decision, resolved_at: null,
      };
      ledger.flags.push(flag);
      raised.push(flag);
    }
  }
  if (raised.length) ledger.revision = (ledger.revision ?? 1) + 1;
  return raised;
}

/**
 * Raise a deduplicated contradiction flag on an active/proposed entry when live board or
 * outcome evidence contradicts its premise. Deduplicated by (plan, premise, evidence_key, version)
 * so an unchanged contradiction never causes a replanning storm. Mutates.
 */
export function raiseContradictionFlag(ledger, { planId, entryId = null, premise, reason, evidenceKey = null, ruleRef = null, turn = null, decision = null, scope = null, evidence = null } = {}) {
  if (!ledger || !planId || !reason) return null;
  const target = find(ledger, planId);
  if (!target) return null;
  const version = current(target)?.v ?? 1;
  const dup = ledger.flags.some((f) => f.kind === 'premise_contradiction' && f.plan === planId &&
    f.premise === premise && f.evidence_key === evidenceKey && f.version === version);
  if (dup) return null;
  const flag = {
    id: `flag${ledger.nextFlag++}`,
    kind: 'premise_contradiction',
    plan: planId,
    ...(entryId && { entry: entryId }),
    version,
    premise,
    reason,
    ...(evidenceKey && { evidence_key: evidenceKey }),
    ...(ruleRef && { rule_ref: ruleRef }),
    ...(scope && { scope }),
    ...(evidence && { evidence }),
    raised_turn: turn,
    raised_at_decision: decision,
    resolved_at: null,
  };
  ledger.flags.push(flag);
  ledger.revision = (ledger.revision ?? 1) + 1;
  return flag;
}

/** Raise a deduplicated missed-window flag when a task's execution window has closed. Mutates. */
export function raiseMissedWindowFlag(ledger, { planId, entryId, window, phaseLabel = '', turn = null, decision = null } = {}) {
  if (!ledger || !planId || !entryId || !window) return null;
  const target = find(ledger, entryId);
  if (!target) return null;
  const version = current(target)?.v ?? 1;
  const dup = ledger.flags.some((f) => f.kind === 'missed_window' && f.plan === planId &&
    f.entry === entryId && f.window === window && f.version === version && f.raised_turn === turn);
  if (dup) return null;
  const flag = {
    id: `flag${ledger.nextFlag++}`,
    kind: 'missed_window',
    plan: planId,
    entry: entryId,
    window,
    phase_label: phaseLabel,
    version,
    raised_turn: turn,
    raised_at_decision: decision,
    resolved_at: null,
  };
  ledger.flags.push(flag);
  ledger.revision = (ledger.revision ?? 1) + 1;
  return flag;
}

/** Close a line when an observed permanent it explicitly requires leaves your battlefield. */
export function reconcileCommander(ledger, observation) {
  if (!ledger?.commander || !observation.left_battlefield.length) return [];
  const invalidated = [];
  const closedIds = new Set();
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
      closedIds.add(entry.id);
      invalidated.push({ id: entry.id, type: entry.type, text: current(entry).text, ...entry.ending });
    }
  }
  if (closedIds.size) {
    invalidated.push(...cascadeBoundPolicies(ledger, closedIds, 'invalidated', { turn: observation.turn }));
    invalidated.push(...reconcileObjectives(ledger, { turn: observation.turn }));
    ledger.revision = (ledger.revision ?? 1) + 1;
  }
  return invalidated;
}

/** Match one correlated cast event against a cast criterion (all required fields must hold on the same event). */
function castEventMatches(event, rule) {
  if (!event) return false;
  // Instance identity: must match the exact card id if required (never guessed).
  if (rule.instance) {
    if (event.card_id == null || String(event.card_id) !== String(rule.instance)) return false;
  }
  // Card identity (when spell isn't the sole identifier, card_name or spell_name must match).
  const wantSpell = rule.spell ? words(rule.spell).toLowerCase() : null;
  const wantCard = rule.name ? words(rule.name).toLowerCase() : null;
  const evSpell = event.spell_name ? words(event.spell_name).toLowerCase() : null;
  const evCard = event.card_name ? words(event.card_name).toLowerCase() : null;
  if (wantSpell) {
    if (!evSpell || evSpell !== wantSpell) return false;
  } else if (wantCard) {
    if (evCard !== wantCard && evSpell !== wantCard) return false;
  }
  // Target identity: all specified target fields must match at least one target of THIS same cast event.
  if (rule.target) {
    const targets = Array.isArray(event.targets) ? event.targets : [];
    if (!targets.length) return false;
    const matchedTarget = targets.some(t => {
      if (rule.target.id && String(t?.id ?? '') !== String(rule.target.id)) return false;
      if (rule.target.name && words(t?.name ?? '').toLowerCase() !== words(rule.target.name).toLowerCase()) return false;
      return true;
    });
    if (!matchedTarget) return false;
  }
  return true;
}

/** Record only facts visible in the supplied snapshot, new XMage history, or correlated castEvents. */
const UNREAD = Symbol('unread');

/**
 * One criterion against the board: its evidence when it holds, null when it doesn't, UNREAD when the board can't show
 * it. Shared by objectives and tasks (observeCommander) and strategy assumptions (assessStrategyAssumptions).
 */
function judgeCriterion(rule, { board, player, history = '', decision, observation, revision, castEvents = [] }) {
  if (rule.kind === 'life') {
    const seat = rule.player === 'opponent' ? lifeSeat(rule, board) : player;
    const life = Number(seat?.life);
    if (!Number.isFinite(life)) return UNREAD;
    const met = rule.max != null ? life <= rule.max : life >= rule.min;
    return met ? { source: 'visible_board', decision, ...(observation && { observation, revision }), criterion: rule, life } : null;
  }
  if (rule.kind === 'zone_count') {
    const seen = zoneCount(rule, board);
    if (!seen) return UNREAD;
    if (!zoneMet(rule, seen.count)) return null;
    return { source: 'visible_board', decision, ...(observation && { observation, revision }), criterion: rule,
      player: rule.player, zone: rule.zone, ...(rule.name && { name: rule.name }), count: seen.count, cards: seen.cards };
  }
  if (rule.kind === 'counters') {
    const seen = permanentCounters(rule, board);
    if (!seen) return UNREAD;
    if (!countersMet(rule, seen.count)) return null;
    return { source: 'visible_board', decision, ...(observation && { observation, revision }), criterion: rule,
      player: rule.player, name: rule.name, ...(rule.counter && { counter: rule.counter }), count: seen.count, cards: seen.cards };
  }
  if (rule.kind === 'cast') {
    // Prefer correlated cast events so spell identity, instance identity and target all bind to the same action.
    const events = Array.isArray(castEvents) ? castEvents : [];
    const matched = events.find(ev => castEventMatches(ev, rule));
    if (matched) {
      return {
        source: 'correlated_cast',
        decision: matched.decision ?? decision,
        ...(matched.action_id && { action_id: matched.action_id }),
        card_name: matched.card_name ?? null,
        ...(matched.card_id != null && { card_id: String(matched.card_id) }),
        spell_name: matched.spell_name ?? null,
        ...(matched.targets?.length && { targets: matched.targets }),
        ...(matched.line && { line: matched.line }),
      };
    }
    // Fallback to engine_history ONLY when no target or instance correlation is required.
    // If `spell` is specified, match the exact spell face logged by XMage (so Brazen Borrower != Petty Theft).
    if (rule.target || rule.instance) return null;
    const expected = `${player.name} cast ${rule.spell ?? rule.name}`;
    const line = history.split('\n').map(text => text.trim().replace(/^-\s*/u, ''))
      .find(text => text === expected);
    return line ? { source: 'engine_history', decision, line, spell_name: rule.spell ?? rule.name } : null;
  }
  // One opponent's battlefield at a time (four-player Commander, 2026-12-21; see criterionSeats).
  const matching = controlMatchesOnBoard(rule, board) ?? [];
  if (rule.max != null ? matching.length > rule.max : matching.length < rule.count) return null;
  return { source: 'visible_board', decision, ...(observation && { observation, revision }),
    criterion: rule, cards: matching.map(card => ({ id: card.id, name: card.name })) };
}

/**
 * Strategy assumptions (environment 58, Brad 2026-12-20): what a strategy relies on, as up to three
 * {"text", "criteria"?} items. Criteria use the objective kinds and are watched on every observation:
 *   holds so far    every criterion read as holding (never "true": not seeing flyers doesn't mean there are none)
 *   contradicted    one read as not holding; raises a strategy-scope flag that calls a reconsideration
 *   unverified      no criteria, or the board can't show them
 * A broken assumption calls for reconsideration and never closes the strategy: keep, revise or replace is his call.
 * A plan losing a mana source is tactical and stays with plans and tasks (requires, premise checks).
 */
export function assumptionsSpec(type, raw, board, { previous = null } = {}) {
  if (raw === undefined) return { assumptions: previous?.assumptions ?? null };
  if (type !== 'strategy') return { error: `"assumptions" belong to a strategy (what the whole approach relies on); a ${type} has "requires" for the permanents it can't lose.` };
  if (raw === null || (Array.isArray(raw) && !raw.length)) return { assumptions: null };
  const shape = '"assumptions" is a list of 1 to 3 objects, each with "text" (what the strategy relies on) and optional "criteria" (the board check that would show it no longer holds, as objective criteria)';
  if (!Array.isArray(raw) || raw.length > 3) return { error: `${shape}.` };
  const out = [];
  for (const [i, item0] of raw.entries()) {
    const item = typeof item0 === 'string' ? { text: item0 } : item0;
    if (!isPlainObject(item) || !words(item.text)) return { error: `Assumption ${i + 1} needs "text". ${shape}.` };
    const extra = Object.keys(item).filter(k => !['text', 'criteria'].includes(k) && meaningful(item[k]));
    if (extra.length) return { error: `${extra.map(k => `"${k}"`).join(', ')} is not read on an assumption. ${shape}.` };
    if (words(item.text).length > 140) return { error: `Assumption ${i + 1} is over 140 characters.` };
    let criteria = null;
    if (item.criteria != null) {
      // Environment 89: a check is optional, so one that is empty or can't be read leaves the assumption unverified,
      // and so does one the board only hasn't shown yet ("opponent is playing artifacts" on turn 1). In 11 games such
      // checks cost 8 strategies, and each took its objective, plan and tasks with it. A limit the board already
      // exceeds is evidence against the assumption, and so is a named permanent missing from his own side, which he
      // sees whole; both are still refused.
      const empty = Array.isArray(item.criteria) && !item.criteria.length;
      const c = empty ? { criteria: null } : criteriaFor('objective', item.criteria, board);
      const note = empty ? 'its check was empty' : c.error ? `its check couldn't be read: ${c.error}` : null;
      criteria = c.criteria ?? null;
      const player = board?.find?.(seat => seat?.is_you);
      const broken = player && criteria ? criteria.filter(rule => judgeCriterion(rule, { board, player }) === null) : [];
      if (note || (broken.length && broken.every(rule => rule.max == null && !(rule.kind === 'control' && rule.name && rule.player !== 'opponent')))) {
        out.push({ text: words(item.text), check_left_out: note ?? 'the board doesn\'t show it yet' });
        continue;
      }
      if (broken.length) {
        return { error: `Assumption ${i + 1} ("${words(item.text)}") is already contradicted by the board, so the strategy would start broken. Leave it out or choose a strategy that doesn't rely on it.` };
      }
    }
    out.push({ text: words(item.text), ...(criteria && { criteria }) });
  }
  return { assumptions: out };
}

/** Check every active strategy's assumptions against the board; raise a flag for each newly contradicted one. */
export function assessStrategyAssumptions(ledger, { board, turn = null, decision = null, observation = null, revision = null } = {}) {
  const player = board?.find?.(seat => seat?.is_you);
  if (!ledger?.commander || !player) return [];
  const raised = [];
  for (const strategy of active(ledger, 'strategy')) {
    const v = current(strategy);
    if (!v.assumptions?.length) continue;
    // Environment 94: a revise keeps the assumptions and makes a new version, so a flag per version told him the same
    // broken assumption at every decision (13 plans in a row, 2026-12-25_18-49-23). Once told, it is raised again only
    // after the board has shown it holding.
    const told = new Set(strategy.broken_told ?? []);
    const keyOf = a => JSON.stringify([a.text, a.criteria]);
    strategy.assumption_checks = v.assumptions.map((a, i) => {
      if (!a.criteria?.length) return { status: 'unverified' };
      const results = a.criteria.map(rule => judgeCriterion(rule, { board, player, decision, observation, revision }));
      const broken = results.flatMap((r, k) => r === null ? [{ criterion: a.criteria[k], observed: observedValue(a.criteria[k], board) }] : []);
      if (broken.length && told.has(keyOf(a))) return { status: 'contradicted', turn };
      if (broken.length) {
        told.add(keyOf(a));
        const shown = broken.map(b => Object.entries(b.observed ?? {}).map(([key, value]) => `${key} ${value}`).join(', ')).filter(Boolean).join('; ');
        const flag = raiseContradictionFlag(ledger, { planId: strategy.id, entryId: strategy.id, premise: a.text,
          reason: `the board no longer shows it${shown ? ` (${shown})` : ''}`, evidenceKey: `assumption${i + 1}`,
          turn, decision, scope: 'strategy', evidence: broken });
        if (flag) raised.push(flag);
        return { status: 'contradicted', turn };
      }
      const holds = results.every(r => r && r !== UNREAD);
      if (holds) told.delete(keyOf(a));
      return { status: holds ? 'holds' : 'unverified' };
    });
    if (told.size || strategy.broken_told) strategy.broken_told = [...told];
  }
  return raised;
}


export function observeCommander(ledger, { board, history = '', turn, decision, observation, revision, castEvents = [], clock = null }) {
  if (!ledger?.commander) return [];
  const player = board?.find(seat => seat.is_you);
  if (!player) return [];
  const found = [];
  const closedIds = new Set();
  const failedIds = new Set();
  for (const entry of active(ledger).filter(item => ['objective', 'task'].includes(item.type))) {
    const version = current(entry);
    const criteria = version.criteria ?? [];
    if (!criteria.length) continue;
    const evidence = criteria.map(rule => judgeCriterion(rule, { board, player, history, decision, observation, revision, castEvents }));
    // Preserve a cast across later snapshots, while control conditions must hold in the same snapshot.
    entry.observed ??= {};
    evidence.forEach((item, i) => {
      if (criteria[i].kind === 'cast' && item) entry.observed[`${version.v}:${i}`] = item;
      if (criteria[i].kind === 'cast' && !item) evidence[i] = entry.observed[`${version.v}:${i}`] ?? null;
    });
    const mode = version.mode ?? 'achieve';
    const met = evidence.every(item => item && item !== UNREAD);
    const close = (status, why, proof, ids) => {
      closeCommander(entry, status, { turn, decision, by: 'engine', why, evidence: proof });
      ids.add(entry.id);
      found.push({ id: entry.id, type: entry.type, text: version.text, ...entry.ending });
    };
    if (mode === 'achieve') {
      if (met) close('completed', 'The recorded evidence meets the criteria.', evidence, closedIds);
      continue;
    }
    const where = { source: 'visible_board', decision, ...(observation && { observation, revision }) };
    const broken = evidence.flatMap((item, i) => item === null ? [{ ...where, criterion: criteria[i], holds: false, observed: observedValue(criteria[i], board) }] : []);
    const held = evidence.filter(item => item && item !== UNREAD);
    const event = (mode === 'until' || mode === 'verify') ? temporalEvent(entry, version.until, clock, board) : null;
    if ((mode === 'maintain' || mode === 'until') && broken.length) {
      close('failed', `It stopped holding${mode === 'until' ? ` before ${version.until.replaceAll('_', ' ')}` : ''}.`, broken, failedIds);
    } else if (event && mode === 'until') {
      if (met) close('completed', `It held until ${version.until.replaceAll('_', ' ')}.`, [...held, event], closedIds);
      else close('invalidated', `${version.until.replaceAll('_', ' ')} came, but the board didn't show whether it still held.`, [event], failedIds);
    } else if (event && mode === 'verify') {
      if (broken.length) close('failed', `It didn't hold at ${version.until.replaceAll('_', ' ')}.`, [...broken, event], failedIds);
      else if (met) close('completed', `It held at ${version.until.replaceAll('_', ' ')}.`, [...held, event], closedIds);
      else close('invalidated', `${version.until.replaceAll('_', ' ')} came, but the board didn't show whether it held.`, [event], failedIds);
    }
  }
  if (closedIds.size) {
    found.push(...cascadeChildren(ledger, closedIds, 'completed', { turn, decision }));
    found.push(...cascadeBoundPolicies(ledger, closedIds, 'completed', { turn, decision }));
  }
  for (const status of ['failed', 'invalidated']) {
    const ids = new Set([...failedIds].filter(id => find(ledger, id)?.status === status));
    if (!ids.size) continue;
    found.push(...cascadeChildren(ledger, ids, status, { turn, decision }));
    found.push(...cascadeBoundPolicies(ledger, ids, status, { turn, decision }));
  }
  if (closedIds.size || failedIds.size) ledger.revision = (ledger.revision ?? 1) + 1;
  return found;
}

/** What the board showed for a criterion that didn't hold: the life total, the count. */
function observedValue(rule, board) {
  const you = board.find(s => s?.is_you);
  if (rule.kind === 'life') return { life: Number((rule.player === 'opponent' ? lifeSeat(rule, board) : you)?.life) };
  if (rule.kind === 'zone_count') return { count: zoneCount(rule, board)?.count ?? null };
  if (rule.kind === 'counters') return { count: permanentCounters(rule, board)?.count ?? null };
  if (rule.kind === 'control') return { count: controlMatchesOnBoard(rule, board)?.length ?? null };
  return null;
}

export function finishCommanderGoal(ledger, { winner, turn, decision, endReason }) {
  if (!ledger?.commander || !['steve', 'opponent', 'draw'].includes(winner)) return;
  closeCommander(find(ledger, 'goal1'), winner === 'steve' ? 'completed' : 'failed',
    { turn, decision, by: 'engine', why: 'The recorded match ended.', evidence: [{ source: 'game_result', winner, end_reason: endReason }] });
  ledger.revision = (ledger.revision ?? 1) + 1;
}

/**
 * A hold made on cards in his hand has nothing left to hold once none is in hand (cast, played, discarded). The engine
 * closes it with what the board shows, rather than flag it: in 2026-12-21_23-34-54 the planner answered the flag on a
 * cast Binding the Old Gods with keep, and the hold stayed active on a saga on the battlefield. Mutates; returns the
 * closures, shaped like expireTurnPolicies'.
 */
export function closeSpentHolds(ledger, board, { turn = null, decision = null } = {}) {
  if (!ledger?.commander) return [];
  const { cards, me } = myCards(board);
  if (!me) return [];
  const closed = [];
  const hand = new Set((me.hand ?? []).map(c => String(c.id)));
  for (const plan of active(ledger, 'policy')) {
    const v = current(plan);
    if (v.held_from !== 'hand' || !(v.cards ?? []).length || v.cards.some(c => hand.has(String(c.id)))) continue;
    const now = v.cards.map(c => `${c.id} ${c.name} ${cards[c.id] ? 'is on the battlefield' : (me.graveyard || []).some(g => g.name === c.name) ? 'is in your graveyard' : (me.exile || []).some(g => g.name === c.name) ? 'is in exile' : 'has left your hand'}`).join('; ');
    closeCommander(plan, 'completed', { turn, decision, by: 'engine', why: `Nothing left to hold: ${now}.`,
      evidence: [{ source: 'board', held_from: 'hand', cards: v.cards.map(c => c.id) }] });
    for (const f of ledger.flags.filter(x => x.plan === plan.id && !x.resolved_at)) Object.assign(f, { resolved_at: decision, resolved_turn: turn, resolved_by: 'engine' });
    closed.push({ id: plan.id, type: plan.type, text: v.text, ...plan.ending });
  }
  if (closed.length) ledger.revision = (ledger.revision ?? 1) + 1;
  return closed;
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
  if (raised.length) ledger.revision = (ledger.revision ?? 1) + 1;
  return raised;
}

const cardList = (cards) => (cards || []).map((c) => `${c.id} ${c.name}`).join(', ');

function policyBracket(v, traceOutcome = null) {
  const parts = [];
  const hasEnriched = v.authority === 'operator' || (v.priority != null && v.priority !== 3) ||
    v.scope?.decisions?.length || v.scope?.phases?.length || v.scope?.players?.length ||
    v.condition?.when?.length || v.exception?.unless_tags?.length || v.exception?.unless_text ||
    (v.lifetime?.bind && v.lifetime.bind !== 'game') || v.provenance?.sources?.length || traceOutcome === 'UNKNOWN';
  if (hasEnriched) {
    const tierTag = v.authority === 'operator' ? 'T1-OP' : (v.authority_tier === 2 ? 'T2' : 'T3');
    parts.push(`${tierTag} P${v.priority ?? 3} ${v.strength ?? defaultStrengthForKind(v.kind ?? 'open')}`);
  }
  // Environment 47: a hold says which actions it holds; "(default)" when he didn't say.
  const held = v.kind === 'hold' && v.constraint?.actions?.length
    ? ` ${v.constraint.actions.join('/')}${v.constraint.actions_source === 'defaulted' ? ' (default)' : ''}` : '';
  if (v.cards?.length) parts.push(`${v.kind}${held}: ${cardList(v.cards)}`);
  else if (hasEnriched && v.kind && v.kind !== 'open') parts.push(v.kind);
  if (v.scope?.decisions?.length) parts.push(`on ${v.scope.decisions.join('/')}`);
  if (v.scope?.phases?.length) parts.push(`in ${v.scope.phases.join('/')}`);
  if (v.scope?.players?.length) parts.push(`vs ${v.scope.players.join('/')}`);
  if (v.condition?.when?.length) parts.push(`when ${v.condition.when.join('&')}`);
  const unlessList = [...(v.exception?.unless_tags ?? []), ...(v.exception?.unless_text ? [v.exception.unless_text] : [])];
  if (unlessList.length) parts.push(`unless ${unlessList.join('; ')}`);
  if (v.exception?.overridable === false) parts.push('locked');
  if (v.lifetime?.bind && v.lifetime.bind !== 'game') parts.push(`bind ${v.lifetime.bind}`);
  if (v.release) parts.push(`released when ${[v.release.mana != null && `${v.release.mana}+ lands untapped`, v.release.tags?.length && v.release.tags.join(' or ')].filter(Boolean).join(' or ')}`);
  if (v.provenance?.sources?.length) parts.push(`src ${v.provenance.sources.join(',')}`);
  if (traceOutcome === 'UNKNOWN') parts.push('applicability unverified');
  return parts.length ? ` [${parts.join(' · ').replace(/[\[\]]/gu, '')}]` : '';
}

/** The active ledger only: latest version of each active goal and plan, and unanswered flags.
 * The full history stays in plans.jsonl, so the prompt stays the same size all game. */
/**
 * Active tasks under one parent that would be confirmed by the same evidence (environment 39): the same criteria,
 * card instance included, and the same "uses". Game 2026-12-18_16-59-14 carried task2, task3 and task4, all "Cast
 * Mishra's Bauble", because each close of the old one was refused. Flagged, never merged. Returns [[ids], ...].
 */
export function duplicateTasks(ledger) {
  const groups = new Map();
  for (const t of (ledger?.entries ?? []).filter(e => e.type === 'task' && (e.status === 'active' || e.status === 'proposed'))) {
    const v = current(t);
    if (!v.criteria?.length && !v.uses) continue;
    const key = JSON.stringify([t.parent ?? null, canonicalCriteria(v.criteria), v.uses ? [normText(v.uses.card), v.uses.id ?? null, normText(v.uses.ability)] : null]);
    groups.set(key, [...(groups.get(key) ?? []), t.id]);
  }
  return [...groups.values()].filter(ids => ids.length > 1);
}

/** A strategy's assumptions as the planner reads them, each with what the board shows so far. */
function assumptionsText(v, entry) {
  if (!v.assumptions?.length || entry.status !== 'active') return '';
  const label = { holds: 'holds so far', contradicted: 'contradicted', unverified: 'unverified' };
  return ` | assumes ${v.assumptions.map((a, i) => `"${a.text}" (${label[entry.assumption_checks?.[i]?.status] ?? (a.criteria ? 'not checked yet' : 'unverified')})`).join('; ')}`;
}

/** How an objective's criteria are judged, in the ledger Steve reads: "confirm", or its temporal mode. */
function temporalLabel(v) {
  if (v.mode === 'maintain') return 'keep true';
  if (v.mode === 'until') return `keep true until ${v.until}`;
  if (v.mode === 'verify') return `check at ${v.until}`;
  return 'confirm';
}

const ledgerHeading = ledger => (ledger.sequences ? 'Goal, strategy, objectives, sequence and policies:' : 'Goal, strategy, objectives, plans, tasks and policies:');
/** " [2 of 4 steps done; next: cast Tarmogoyf]" on a sequence's ledger line, "" elsewhere. */
function stepsText(entry) {
  const steps = current(entry)?.steps;
  if (entry.type !== 'sequence' || !steps || entry.status !== 'active') return '';
  const at = entry.progress?.cursor ?? 0;
  return ` [${at} of ${steps.length} steps done${steps[at] ? `; next: ${steps.slice(at).map(describeStep).join(', then ')}` : ''}]`;
}

export function renderLedger(ledger, { turn = null } = {}) {
  if (ledger.commander) {
    const twins = new Map(duplicateTasks(ledger).flatMap(ids => ids.map(id => [id, ids.filter(x => x !== id)])));
    const lines = [ledgerHeading(ledger)];
    const open = working(ledger);
    const parents = new Set(open.map(entry => entry.parent));
    for (const entry of ledger.entries.filter(item => item.status === 'active' || item.status === 'proposed' || parents.has(item.id))) {
      const v = current(entry);
      const scope = entry.parent ? ` for ${entry.parent}` : '';
      const bracket = entry.type === 'policy'
        ? policyBracket(v)
        : (v.cards?.length ? ` [${v.kind}: ${cardList(v.cards)}]` : '');
      const criteria = v.criteria?.length ? ` | ${temporalLabel(v)} ${JSON.stringify(v.criteria)}` : '';
      const after = (v.after?.length && entry.status === 'active' ? ` | after ${v.after.join(', ')}` : '') + usesText(v, entry);
      const statusSuffix = entry.status === 'active' ? criteria : (entry.status === 'proposed' ? `${criteria} [proposed · needs plan]` : ` [${entry.status}]`);
      const twin = twins.has(entry.id) ? ` [duplicate of ${twins.get(entry.id).join(', ')}: same criteria; keep one, abandon the rest]` : '';
      const left = ledger.sequences && turn != null && entry.status === 'active' ? holdRoundsLeft(entry, turn) : null;
      const ends = left != null ? ` [ends ${left <= 1 ? 'next round' : `in ${left} rounds`} unless you keep it]` : '';
      lines.push(`  ${entry.id}${scope}${bracket}: ${v.text}${statusSuffix}${after}${stepsText(entry)}${ends}${twin}${assumptionsText(v, entry)}`);
    }
    for (const f of openFlags(ledger)) {
      if (f.kind === 'premise_contradiction' && f.scope === 'strategy') {
        lines.push(`  Flag ${f.plan}: Strategy assumption "${f.premise}" no longer holds: ${f.reason}. Reconsider: keep the strategy with a reason, revise it, or replace it. It stays active until you decide.`);
      } else if (f.kind === 'premise_contradiction') {
        lines.push(`  Flag ${f.plan}: Premise contradicted — ${f.reason}${f.rule_ref ? ` (${f.rule_ref})` : ''}`);
      } else if (f.kind === 'missed_window') {
        lines.push(`  Flag ${f.plan}: Missed window (${f.window}) for ${f.entry}${f.phase_label ? ` at ${f.phase_label}` : ''} — reconsider or revise.`);
      } else {
        lines.push(`  Flag ${f.plan}: ${f.card} ${f.name} ${f.where}.`);
      }
    }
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

/**
 * Filtered execution-plane ledger (policy_mode === 'filtered'):
 * keeps active goals, strategy, objectives, plans, and tasks, while filtering policies to those
 * whose WireSteve outcome is MATCH or (UNKNOWN on Tier 1/2 mandatory constraints), sorted by authority_tier then priority.
 */
export function renderFilteredLedger(ledger, policyTrace = null) {
  if (!ledger?.commander || !policyTrace?.entries) return renderLedger(ledger);
  const lines = [ledgerHeading(ledger)];
  const open = active(ledger);
  const parents = new Set(open.map(entry => entry.parent));
  const traceById = new Map(policyTrace.entries.map(e => [e.id, e]));
  const nonPolicies = ledger.entries.filter(item => item.type !== 'policy' && (item.status === 'active' || parents.has(item.id)));
  for (const entry of nonPolicies) {
    const v = current(entry);
    const scope = entry.parent ? ` for ${entry.parent}` : '';
    const cards = v.cards?.length ? ` [${v.kind}: ${cardList(v.cards)}]` : '';
    const criteria = v.criteria?.length ? ` | ${temporalLabel(v)} ${JSON.stringify(v.criteria)}` : '';
    const after = (v.after?.length && entry.status === 'active' ? ` | after ${v.after.join(', ')}` : '') + usesText(v, entry);
    lines.push(`  ${entry.id}${scope}${cards}: ${v.text}${entry.status === 'active' ? criteria : ` [${entry.status}]`}${after}${stepsText(entry)}${assumptionsText(v, entry)}`);
  }
  const shownPolicies = active(ledger, 'policy')
    .filter(pol => {
      const tr = traceById.get(pol.id);
      if (!tr) return true;
      if (tr.outcome === 'MATCH') return true;
      // Epistemic fail-safe: UNKNOWN on mandatory constraints (Tier 1 operator / Tier 2 planner) is never silently dropped.
      if (tr.outcome === 'UNKNOWN' && (tr.authority_tier ?? 2) <= 2) return true;
      return false;
    })
    .sort((a, b) => {
      const va = current(a);
      const vb = current(b);
      return ((va.authority_tier ?? 2) - (vb.authority_tier ?? 2)) || ((va.priority ?? 3) - (vb.priority ?? 3));
    });
  for (const pol of shownPolicies) {
    const v = current(pol);
    const tr = traceById.get(pol.id);
    lines.push(`  ${pol.id}${policyBracket(v, tr?.outcome ?? null)}: ${v.text}`);
  }
  for (const f of openFlags(ledger)) {
    const owner = find(ledger, f.plan);
    if (owner?.type !== 'policy' || shownPolicies.some(p => p.id === owner.id)) {
      lines.push(`  Flag ${f.plan}: ${f.card} ${f.name} ${f.where}.`);
    }
  }
  return lines.join('\n');
}

/**
 * Active holds (policies and hold plans) that hold playing a land, and the land cards they name (environment 47).
 * For the land-drop line and the land_drop evidence: a fact about his own ledger, never advice.
 */
export function landDropHolds(ledger, landIds = []) {
  const ids = new Set(landIds.map(String));
  const out = [];
  for (const e of ledger?.entries ?? []) {
    if (e.status !== 'active') continue;
    const v = e.versions?.at(-1) ?? e;
    if ((v.constraint?.kind ?? v.kind) !== 'hold') continue;
    if (!(v.constraint?.actions ?? DEFAULT_HOLD_ACTIONS).includes('play_land')) continue;
    const cards = (v.constraint?.cards ?? v.cards ?? []).filter(c => ids.has(String(c.id)));
    if (cards.length) out.push({ id: e.id, cards, actions_source: v.constraint?.actions_source ?? 'defaulted' });
  }
  return out;
}

export function openFlags(ledger) {
  return ledger.flags.filter((f) => !f.resolved_at && find(ledger, f.plan)?.status === 'active');
}

/** The user message for a planning call. */
/** Live parent IDs keep a small model from inventing ledger references. */
export function planningContract(ledger) {
  if (!ledger?.commander) return [];
  const ids = type => working(ledger, type).map(e => e.id).join(', ') || 'none';
  if (ledger.sequences) return [
    '=== LEDGER CONTRACT ===',
    'Parents: strategy -> goal1; objective -> the open strategy; a sequence -> an open objective or the strategy (leave "for" out for the strategy).',
    'Open now: strategies [' + ids('strategy') + ']; objectives [' + ids('objective') + ']; sequence [' + ids('sequence') + ']; policies [' + ids('policy') + '].',
    'To point at an entry you add in this reply, give it your own id label first. Never use "none", an opponent name or a policy as a parent.',
    'An objective is a state of the board, never a play: one still false now, or, with "mode": "maintain" or "until", one true now that must stay true.',
    'A sequence is your whole turn, not its first play: a land and every spell it pays for go in one list, then the attack. A spell marked "payable from lands after playing" a land goes right after that land. What "think" says you will play counts only as a step.',
    'One sequence is open at a time. A new one replaces it. Steps are what you will really do this turn with the cards and mana you have.',
    'revise/close operations need an existing ledger ID. Leave unchanged entries out. Return an empty ops list when no ledger change is needed.',
  ];
  return [
    '=== LEDGER CONTRACT ===',
    'Parents: strategy -> goal1; objective -> active strategy; plan -> active/proposed objective; task -> active plan.',
    'Available parents: strategies [' + ids('strategy') + ']; objectives [' + ids('objective') + ']; plans [' + ids('plan') + '].',
    'If a parent is absent, establish it first with your own id label, then reference that label later in this reply. Never use "none", an opponent name or a policy as a parent.',
    'Objective/task criteria are completion tests: choose a condition still false now. Staying alive at your current life total is already true. Keep survival as the strategy/plan, or choose a new observable defensive milestone.',
    'Assumptions must hold now. A card you intend to cast or lands you intend to acquire belong in future work, not assumptions.',
    'Use cast criteria only on tasks. Use control with a name, type or subtype for permanents. Scapeshift is a spell, so casting it does not establish control of a Scapeshift permanent.',
    'keep/revise/close operations need an existing ledger ID. Leave unchanged entries out. Return an empty ops list when no ledger change is needed.'
  ];
}

/** Holds the engine let run out since the round before. */
function recentlyExpiredHolds(ledger, turn) {
  return ledger.entries.filter(e => e.type === 'policy' && e.status === 'completed' && e.closed_turn != null && turn - e.closed_turn <= 1 && /without being renewed/u.test(e.ending?.why ?? ''))
    .map(e => `${e.id} "${current(e).text}"`);
}

export function renderPlanning({ ledger, boardText, feasibilityText = '', recent, turn, digest = '', review = '', players = 2, glance = '', pressure = null, board = null, seats = null, sequence = [], sequencePoint = null }) {
  // turn is XMage's round; its history counts each player's turn (see whenLine in decide.mjs).
  const out = [ledger.commander ? `Round ${turn ?? '?'}: update your approach for the current board.`
    : `Round ${turn ?? '?'}: your turn is starting. Update your goals and plans.`];
  // Environment 65: who is where at a glance, and whose attacks hit whom, before the full board.
  if (glance?.trim()) out.push('', glance.trim());
  // Environment 66: pressure on him, and the work that would spend his blockers while he is in danger.
  if (pressure) {
    out.push('', ...pressureLines(pressure));
    const spending = pressure.danger ? blockerSpendingWork(ledger, pressure) : [];
    if (spending.length) out.push(`Active work that spends the creatures you need to block: ${spending.join('; ')}. Revise, defer or abandon it unless it saves you this round.`);
  }
  // Environment 80 (Brad, 2026-12-23): every part of the planning prompt under the same "=== NAME ===" header as the
  // decision prompt's; the board, the recent turns, the ledger and the reply were bare labels ("Board:", "Recent turns").
  out.push('', '=== BOARD ===', String(boardText || 'unknown.').replace(/^Board:\n/u, ''));
  if (feasibilityText?.trim()) out.push('', '=== TURN FEASIBILITY ===', feasibilityText.trim());
  if (recent?.trim()) out.push('', '=== RECENT TURNS ===', recentNote(players), recent.trim());
  if (review?.trim()) out.push('', '=== WHY THIS REVIEW ===', review.trim());
  // Environment 52 (planner-digest.mjs): his own moves, his reasoning kept apart from what was observed.
  if (digest?.trim()) out.push('', '=== WHAT YOUR MOVES DID ===',
    'Your own moves since your last planning. "Your reasoning" is what you believed when you chose; "Observed outcome" is what the game showed afterwards. Use them to judge what this deck can do; the reasoning may be wrong.',
    digest.trim());
  if (sequence.length) out.push('', '=== YOUR LAST SEQUENCE ===', ...sequence);
  out.push('', `=== ${ledger.sequences ? 'GOALS & SEQUENCE' : 'GOALS & PLANS'} ===`, renderLedger(ledger, { turn }));
  const ended = ledger.sequences ? recentlyExpiredHolds(ledger, turn) : [];
  if (ended.length) out.push(`Holds that ran out (${HOLD_ROUNDS} rounds without being renewed): ${ended.join('; ')}. Establish one again only if you still mean it.`);
  if (ledger.commander) out.push('', ...planningContract(ledger));
  // Environment 66: his table read, and the opponents he has not read yet.
  if (ledger.commander && board) {
    const read = tableReadText(ledger, board);
    if (read) out.push(read);
    const missing = board.filter(s => !s.is_you && !(Number(s.life) <= 0 || s.has_left)).map(s => s.name)
      .filter(name => !ledger.table?.[name]?.assessment || !ledger.table?.[name]?.intent);
    if (missing.length) out.push(`No full read yet for: ${missing.join(', ')}. Give each an "assess" and an "intend" op.`);
    // Environment 71: the pop-out's belief checks, asked of him while he plans.
    const questions = seats ? readQuestions({ turn, seats, read: Object.fromEntries(Object.entries(ledger.table ?? {}).map(([name, r]) => [name, r])) }) : [];
    if (questions.length) out.push('Check your read against the facts:', ...questions.map(q => `  ${q}`),
      'Answer each with a fresh "assess" for that opponent (keeping the same rating is fine when the facts support it; say why).');
  }
  const open = openFlags(ledger);
  if (open.length) out.push(ledger.commander ? 'Answer each flagged entry with an operation.'
    : 'Answer each flagged plan with any op (keep, revise, achieve, abandon or invalidate).');
  // Environment 41: no "Next free ids". New entries are numbered by the ledger; within a reply he points at them by label.
  out.push('', '=== YOUR REPLY ===', ledger.commander ? 'To point at an entry you add in this reply, give it a label of your own in "id" and use that label; the ledger numbers it.'
    : `New ids, in order: goal${ledger.next.goal}, goal${ledger.next.goal + 1}...; plan${ledger.next.plan}, plan${ledger.next.plan + 1}...`);
  // Environment 80: room to think before the ops. In the gauntlet every reply went straight into ops; all 56 of his
  // policies were holds, several of them for spells TURN FEASIBILITY had called unpayable before his land drop.
  // Environment 93: the ask for a sequence sits here, last. In two live test games, with it only in the instructions, he
  // wrote "I can play a land and potentially cast a creature" in "think" and sent no sequence on 4 of the first 7 turns.
  if (sequencePoint?.playable?.length) {
    out.push(`Playable this turn: ${sequencePoint.playable.join(', ')}${sequencePoint.land ? '; a land first may pay for more (see TURN FEASIBILITY)' : ''}.`,
      ...(sequencePoint.fetches ?? []).slice(0, 4).map(f => `${f.name} makes no mana itself. It finds ${f.finds.length ? `one of: ${f.finds.slice(0, 8).join(', ')}` : `a ${f.kind} card`}. Plan the fetch too: {"do":"${f.down ? 'activate' : 'play'}","card":"${f.name}"},{"do":"fetch","card":"<${f.finds.length ? 'one of those' : 'the land'}>"}.`),
      'Reply with one JSON object: {"think": "<1-3 sentences: every play you want this turn, in order, and what your lands pay for after the land drop>", "ops": [...]}. Write "think" first.',
      `Put those plays in one op, first in "ops": {"op":"establish","type":"sequence","text":"<what this turn does>","steps":[${sequencePoint.land ? '{"do":"play","card":"<land>"},' : ''}{"do":"cast","card":"<spell it pays for>"}]}. A step takes "do", "card", "target" and "ability" only: mana is chosen when you play it. Only plays you listed as steps are planned. Leave the sequence out only when you want to make no play this turn, and say why in "think".`);
    return out.join('\n');
  }
  out.push(ledger.commander
    ? 'Reply with one JSON object: {"think": "<1-3 sentences: what this round needs, and what you can pay for after your land drop>", "ops": [...]}. Write "think" first. An empty ops list keeps everything as it is.'
    : 'Reply with one JSON object: {"ops": [...]}. An empty list keeps everything as it is.');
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
 * Mechanical check for a single policy/plan version against a move.
 * Returns { verdict: 'consistent' | 'contradicts' | 'unrelated' | 'heuristic', cards }.
 */
export function evaluateMechanicalConstraint(v, p, move) {
  const choices = p?.choices || [];
  const used = moveUses(p || {}, move);
  const passed = move?.verb === 'mtg_pass' || (!used.size && String(move?.args?.choice ?? '').toLowerCase() === 'no');
  const attackDecision = choices.some((c) => c.choice_type === 'attacker');
  const blockDecision = choices.some((c) => c.choice_type === 'blocker');
  const kind = v?.constraint?.kind ?? v?.kind ?? 'open';
  const cards = v?.constraint?.cards ?? v?.cards ?? [];
  if (kind === 'open' || !cards.length) return { verdict: 'heuristic', cards: [] };
  const ids = cards.map((c) => c.id);
  const hit = ids.filter((id) => used.has(id));
  let offered;
  if (kind === 'protect') offered = ids.filter((id) => choices.some((c) => String(c.id) === id && (c.choice_type === 'attacker' || c.choice_type === 'blocker')));
  else if (kind === 'defend') offered = ids.filter((id) => choices.some((c) => String(c.id) === id && (c.choice_type === 'attacker' || c.choice_type === 'blocker')));
  else if (kind === 'hold') {
    // Environment 47: only the actions the hold names (a flashback cast counts as cast). Older holds held all three.
    const held = new Set(v?.constraint?.actions ?? v?.actions ?? DEFAULT_HOLD_ACTIONS);
    const heldChoice = (id) => choices.some((c) => String(c.id) === id && held.has(choiceActionKind(c)));
    offered = ids.filter(heldChoice);
    hit.splice(0, hit.length, ...hit.filter(heldChoice));
  }
  else offered = ids.filter((id) => choices.some((c) => String(c.id) === id && (PLAY.has(c.action) || c.choice_type === 'attacker')));
  let verdict = 'unrelated';
  if (kind === 'hold') verdict = hit.length ? 'contradicts' : offered.length ? 'consistent' : 'unrelated';
  else if (kind === 'protect') verdict = hit.length ? 'contradicts' : offered.length && (attackDecision || blockDecision) ? 'consistent' : 'unrelated';
  // defend: home to block. Attacking with it breaks it; blocking with it, or leaving it back, carries it out.
  else if (kind === 'defend') verdict = !offered.length ? 'unrelated' : attackDecision ? (hit.length ? 'contradicts' : 'consistent') : blockDecision ? 'consistent' : 'unrelated';
  else if (hit.length) verdict = 'consistent';
  else if (offered.length && (passed || attackDecision)) verdict = 'contradicts';
  return { verdict, cards: hit.length ? hit : offered };
}

/**
 * How one of Steve's moves sits with each active plan/policy that names cards:
 *   consistent           the move carries the plan out (or keeps to hold/protect when offered)
 *   exception_verified   runtime verified an explicit exception_request against precedence + observable state
 *   exception_unverified valid precedence on exception_request, but condition/satisfaction is heuristic (not mechanically proven)
 *   exception_denied     exception_request failed authority/priority/applicability/condition verification
 *   contradicts          the move goes against an applicable policy without a valid exception
 *   unrelated            the plan's cards weren't in play (or policy was SKIPped by WireSteve scope/condition)
 * Open plans are never judged mechanically here; only his "serves" claims and WireSteve trace speak for them.
 */
export function checkAdherence(ledger, p, move, { policyTrace = null, exceptionAudit = null } = {}) {
  const traceMap = policyTrace?.entries ? new Map(policyTrace.entries.map(e => [e.id, e])) : null;
  const verdicts = [];
  for (const plan of active(ledger, ledger.commander ? 'policy' : 'plan')) {
    const v = current(plan);
    const kind = v.constraint?.kind ?? v.kind ?? 'open';
    const cards = v.constraint?.cards ?? v.cards ?? [];
    if (kind === 'open' || !cards.length) continue;
    const tr = traceMap?.get(plan.id) ?? null;
    if (tr && tr.outcome === 'SKIP') {
      verdicts.push({
        plan: plan.id, v: v.v, kind, verdict: 'unrelated',
        cards: [], skipped_by_scope: true,
        ...(v.provenance?.sources?.length && { sources: v.provenance.sources }),
      });
      continue;
    }
    const mech = evaluateMechanicalConstraint(v, p, move);
    let verdict = mech.verdict;
    let exceptionStatus = null;
    if (verdict === 'contradicts' && exceptionAudit && exceptionAudit.target_policy === plan.id) {
      if (exceptionAudit.status === 'verified') {
        verdict = 'exception_verified';
        exceptionStatus = 'verified';
      } else if (exceptionAudit.status === 'unverified') {
        verdict = 'exception_unverified';
        exceptionStatus = 'unverified';
      } else if (exceptionAudit.status === 'denied') {
        verdict = 'exception_denied';
        exceptionStatus = 'denied';
      }
    }
    verdicts.push({
      plan: plan.id, v: v.v, kind, verdict, cards: mech.cards,
      ...(tr && { applicability: tr.outcome, authority: tr.authority, priority: tr.priority }),
      ...(exceptionStatus && { exception_status: exceptionStatus, justified_by: exceptionAudit.citing_policy ?? null }),
      ...(v.provenance?.sources?.length && { sources: v.provenance.sources }),
    });
  }
  return verdicts;
}

/** His claim about which plan a move serves, checked against the ledger and the verdicts. */
export function checkServes(ledger, serves, verdicts, move = null) {
  if (serves == null || String(serves).trim() === '') return { serves: null, serves_valid: null, claim_mismatch: false };
  const claim = String(serves).trim();
  if (claim.toLowerCase() === 'none') return { serves: 'none', serves_valid: true, claim_mismatch: false };
  const plan = find(ledger, claim);
  const valid = Boolean(plan && (plan.type === 'plan' || (ledger.commander && plan.type === 'task') || (ledger.sequences && ['sequence', 'objective', 'strategy'].includes(plan.type))) && plan.status === 'active');
  // Claiming to serve a plan while going against an applicable policy without a verified exception is a mismatch.
  const criteria = valid && plan.type === 'task' ? current(plan).criteria ?? [] : [];
  const blockClaimedAsCast = Boolean(move?.args?.blockers) && criteria.length > 0 && criteria.every(rule => rule.kind === 'cast');
  const claim_mismatch = valid && (blockClaimedAsCast || verdicts.some(v => v.verdict === 'contradicts' || v.verdict === 'exception_denied'));
  return { serves: claim, serves_valid: valid, claim_mismatch };
}

/** Estimated tokens, the same way the loop estimates them elsewhere. */
export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
