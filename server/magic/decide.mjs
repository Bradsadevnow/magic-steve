/**
 * Turning a pending XMage decision into a prompt, and Steve's reply back into a move.
 *
 * Pure functions, no I/O: the play loop (play.mjs) owns the model, the Warden
 * and the bridge. The decision primer (prompts/primer.md) is written for
 * Steve, with its structure informed by mage-bench's pilot prompt (MIT,
 * github.com/GregorStocks/mage-bench, puppeteer/prompts/default.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROMPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompts');

/** The table's environment version: bump it whenever the primer, the rendering, the legality
 * checks or the fallbacks change. Games are only ever compared within one version.
 *   1  2026-12-12: quoted-id choices, priority stops classified by action type, damage splits.
 *   2  2026-12-13: whose spell is on the stack ("yours" / the Mage's, and what it targets), the target question
 *      names his own spell, and yes/no questions say what each answer does. In version 1 he aimed his own burn at
 *      himself in 99 of 138 targets, reading "Stack: Shock" as a spell coming at him. Target order is XMage's.
 *      A permanent in a target list says whose it is ("your permanent" / "Mage's permanent").
 *      A spell's later steps (mode, targets, kicker) open with why he started casting it (play.mjs castingLine).
 *      Baseline is gone; Planning is the first rung. */
export const TABLE_ENV_VERSION = 2;

/** The ablation ladder. Each rung adds one capability over the one before. */
// Baseline (no ledger, each decision alone) was the first rung until 2026-12-13; Brad dropped it: a Steve who
// can't hold an intent from one decision to the next isn't worth measuring or coaching. Its games stay on disk.
export const MODES = ['planning', 'memory', 'affect', 'full'];
export const BUILT_MODES = new Set(['planning']);
/** Rungs that keep a goal and plan ledger: Planning and every rung above it. */
export const PLANNING_MODES = new Set(['planning', 'memory', 'affect', 'full']);

const readPrompt = (name) => fs.readFileSync(path.join(PROMPTS, name), 'utf8').trim();

/** The decision primer: the table primer plus the section on the ledger. */
export function primer() {
  return readPrompt('primer.md');
}

/** The decision system prompt for a rung. */
export function systemPrompt(mode) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode '${mode}' (one of ${MODES.join(', ')})`);
  if (!BUILT_MODES.has(mode)) throw new Error(`mode '${mode}' isn't built yet; only ${[...BUILT_MODES].join(', ')} so far`);
  return `${primer()}\n\n${readPrompt('planning.md')}`;
}

/** The system prompt for the planning call at the start of each of his turns. */
export function planningSystemPrompt() {
  return readPrompt('planning-call.md');
}

// ---- rendering ---------------------------------------------------------------

function cleanRules(rules) {
  return (rules || [])
    .map((r) => String(r).replace(/^ICON_\w+/, '').trim())
    .filter((r) => r && r !== ':');
}

function cardLine(c, { showRules = true } = {}) {
  const bits = [`${c.id} ${c.name}`];
  if (c.mana_cost) bits.push(c.mana_cost);
  if (c.power != null && c.toughness != null) bits.push(`${c.power}/${c.toughness}`);
  if (c.is_land) bits.push('land');
  const flags = [];
  if (c.tapped) flags.push('tapped');
  if (c.summoning_sick) flags.push('summoning sick');
  if (c.playable) flags.push('playable');
  if (c.counters && Object.keys(c.counters).length) flags.push(`counters ${JSON.stringify(c.counters)}`);
  if (flags.length) bits.push(`[${flags.join(', ')}]`);
  const rules = showRules ? cleanRules(c.rules) : [];
  return `  ${bits.join(' ')}${rules.length ? ` — ${rules.join(' / ')}` : ''}`;
}

function playerBlock(p) {
  const who = p.is_you ? `${p.name} (you)` : p.name;
  const lines = [`${who}: life ${p.life}, library ${p.library_size}, hand ${p.hand_size ?? (p.hand || []).length}${p.is_active ? ', active player' : ''}`];
  if (p.is_you && p.hand?.length) {
    lines.push(' Hand:');
    for (const c of p.hand) lines.push(cardLine(c));
  }
  if (p.battlefield?.length) {
    lines.push(' Battlefield:');
    for (const c of p.battlefield) lines.push(cardLine(c));
  }
  if (p.graveyard?.length) lines.push(` Graveyard: ${p.graveyard.map((c) => c.name).join(', ')}`);
  if (p.exile?.length) lines.push(` Exile: ${p.exile.map((c) => c.name).join(', ')}`);
  return lines.join('\n');
}

const ACTION_WORDS = { land: 'play land', cast: 'cast', activate: 'activate', attack: 'attack with', block: 'block with' };

/** One legal choice, with its answer set apart in quotes at the end. Game 2 showed that a
 * line starting "p13: land Mountain" gets copied whole; the quoted id is the thing to copy. */
function choiceLine(c, owners = new Map()) {
  const key = c.id ?? String(c.index);
  const what = c.description ?? c.name ?? key;
  const detail = [];
  if (c.action && !c.description) detail.push(ACTION_WORDS[c.action] || c.action);
  if (c.mana_cost) detail.push(c.mana_cost);
  if (c.power != null && c.toughness != null) detail.push(`${c.power}/${c.toughness}`);
  if (c.is_you) detail.push('you');
  // A permanent you might target says whose it is: he gave double strike to the Mage's creature in 28 of 47 tries.
  const owner = c.target_type === 'permanent' ? owners.get(String(c.id)) : null;
  if (owner) detail.push(`${owner} permanent`);
  else if (c.target_type && c.target_type !== 'card') detail.push(c.target_type);
  return `  ${what}${detail.length ? ` (${detail.join(', ')})` : ''} -> "${key}"`;
}

function yourName(board) {
  return board?.find((pl) => pl.is_you)?.name ?? null;
}

/** One stack item with whose it is and what it already targets: "Shock (yours)", "Lightning Bolt (Mage's) → Steve (you)". */
function stackLine(s, board) {
  const name = s.name || s.description || JSON.stringify(s);
  const me = yourName(board);
  const whose = s.owner ? (me && s.owner === me ? 'yours' : `${s.owner}'s`) : null;
  const aims = s.targets?.length ? ` → ${s.targets.map((t) => t.name || t.id).join(', ')}` : '';
  return `${name}${whose ? ` (${whose})` : ''}${aims}`;
}

/** Whose each permanent on the board is: "your" or "Mage's", by card id. */
function permanentOwners(board) {
  const owners = new Map();
  for (const pl of board || []) for (const c of pl.battlefield || []) if (c.id != null) owners.set(String(c.id), pl.is_you ? 'your' : `${pl.name}'s`);
  return owners;
}

/** His own spell or ability on the stack that has no targets yet: the one a target question is for. */
export function spellBeingTargeted(p) {
  if (!(p.choices || []).some((c) => c.target_type)) return null;
  const me = yourName(p.board);
  if (!me) return null;
  return (p.stack || []).find((s) => s.owner === me && !s.targets?.length) ?? null;
}

/** Steve picked himself as the target of his own spell or ability (for the review card's warning). */
export function targetsSelf(p, move) {
  if (!spellBeingTargeted(p)) return false;
  const key = move?.args?.choice == null ? null : String(move.args.choice);
  return (p.choices || []).some((c) => c.is_you && String(c.id ?? c.index) === key);
}

/** What "yes" and "no" do, for a plain yes/no question: "pay 2 life? (otherwise X becomes tapped)" reads
 * yes = pay 2 life, no = X becomes tapped. He answered "no" there while reasoning he'd pay. */
function yesNoMeaning(p) {
  if (p.response_type !== 'boolean' || isPriority(p)) return null;
  const q = String(p.message || '').trim();
  if (!q) return null;
  const m = q.match(/^(.*?)\s*\?\s*\(otherwise,?\s*(.*?)\)\s*$/i);
  if (m) return `"yes" = ${m[1]}. "no" = don't, and ${m[2]}.`;
  return `"yes" = ${q.replace(/\?\s*$/, '')}. "no" = don't.`;
}

/** The board on its own, as the decision shows it: for the planning call. */
export function renderBoard(board) {
  if (!board) return '';
  return ['Board:', ...board.map(playerBlock)].join('\n');
}

/** The user message for one decision: what's being asked, the board, the legal choices. */
export function renderDecision(p) {
  const out = [`Decision: ${p.message || p.action_type}`, `When: ${p.context || '?'}`];
  if (p.board) {
    out.push('', 'Board:');
    for (const player of p.board) out.push(playerBlock(player));
  }
  if (p.stack?.length) out.push('', `Stack: ${p.stack.map((s) => stackLine(s, p.board)).join(' | ')}`);
  const mine = spellBeingTargeted(p);
  if (mine) out.push(`You are choosing the target for your own ${mine.name || 'spell'}.`);
  if (p.combat?.length) out.push('', `Combat: ${JSON.stringify(p.combat)}`);
  if (p.incoming_attackers?.length) out.push('', `Attacking you: ${p.incoming_attackers.map((a) => `${a.id} ${a.name}${a.power != null ? ` ${a.power}/${a.toughness}` : ''}`).join(', ')}`);
  if (p.choices?.length) {
    out.push('', 'Legal choices (answer with the quoted id after the arrow):');
    const owners = permanentOwners(p.board);
    for (const c of p.choices) out.push(choiceLine(c, owners));
  } else {
    out.push('', 'Legal choices: none besides passing.');
  }
  if (p.min != null || p.max != null) out.push(`Limits: min ${p.min ?? '?'}, max ${p.max ?? '?'}`);
  if (p.response_type === 'multi_amount' && p.items?.length) {
    out.push('', `Split ${p.total_min === p.total_max ? `exactly ${p.total_max}` : `a total of ${p.total_min ?? '?'} to ${p.total_max ?? '?'}`} across these, in order:`);
    p.items.forEach((it, i) => out.push(`  ${i + 1}. ${it.description || `item ${i + 1}`} (${it.min ?? 0} to ${it.max ?? '?'})`));
    out.push(`Answer with "amounts": a list of ${p.items.length} numbers, like [${p.items.map((it) => it.default ?? it.min ?? 0).join(', ')}].`);
  }
  if (passIsLegal(p) && (isPriority(p) || p.response_type !== 'boolean')) out.push('You may pass with choice "no".');
  const meaning = yesNoMeaning(p);
  if (meaning) out.push(meaning);
  if (p.respond_with) out.push(`Answer format: ${p.respond_with}`);
  return out.join('\n');
}

// ---- reading the reply ---------------------------------------------------------

/** Find the first balanced JSON object in a reply, tolerating fences and chatter. */
export function parseReply(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) return { ok: false, error: 'no JSON object in the reply' };
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        const reply = JSON.parse(s.slice(start, i + 1));
        if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return { ok: false, error: 'the reply is not a JSON object' };
        return { ok: true, reply };
      } catch (e) {
        return { ok: false, error: `the JSON didn't parse: ${e.message}` };
      }
    }
  }
  return { ok: false, error: 'the JSON object never closed' };
}

// ---- legality -------------------------------------------------------------------

/** Passing is legal unless XMage says the decision is required and can't be cancelled. */
export function passIsLegal(p) {
  if (p.response_type === 'multi_amount') return false;   // the bridge only takes an amounts list here
  return p.required !== true || p.can_cancel === true;
}

/** A priority stop: "Play spells and abilities" / "Play instants...". The bridge sends these as
 * GAME_SELECT, as response_type "select" when something is playable and "boolean" when nothing is.
 * Answering "no" here is passing priority, not answering a yes/no question. */
export function isPriority(p) {
  return p.action_type === 'GAME_SELECT';
}

function choiceKeys(p) {
  const keys = new Set();
  for (const c of p.choices || []) {
    if (c.id != null) keys.add(String(c.id));
    if (c.index != null) keys.add(String(c.index));
  }
  return keys;
}

/** The keys to show Steve: ids where choices have them, indexes otherwise. */
function preferredKeys(p) {
  return (p.choices || []).map((c) => String(c.id ?? c.index));
}

const PASS_WORDS = new Set(['no', 'pass', 'none', 'skip']);

/**
 * Check a parsed reply against the pending decision. Returns
 *   { ok: true, verb, args, passed }   a move the Warden can be asked about
 *   { ok: false, error }               Steve's answer isn't legal here
 * `passed` marks a deliberate decline, as opposed to answering "no" to a yes/no question.
 */
export function validateReply(reply, p) {
  const why = typeof reply.why === 'string' ? reply.why : '';
  const choice = reply.choice == null ? null : String(reply.choice).trim();
  const lower = choice?.toLowerCase() ?? null;
  const keys = choiceKeys(p);

  if (p.response_type === 'boolean' && !isPriority(p)) {
    if (lower === 'yes' || lower === 'no') return { ok: true, verb: 'mtg_choose', args: { choice: lower }, passed: false, why };
    return { ok: false, error: `this is a yes/no question; answer "yes" or "no", not ${JSON.stringify(reply.choice ?? null)}` };
  }

  if (reply.attackers != null) {
    const list = String(reply.attackers).trim();
    if (list.toLowerCase() === 'all') return { ok: true, verb: 'mtg_choose', args: { attackers: 'all' }, passed: false, why };
    const ids = list.split(',').map((x) => x.trim()).filter(Boolean);
    const bad = ids.filter((id) => !keys.has(id));
    if (!ids.length || bad.length) return { ok: false, error: `attackers must be ids from the legal choices; ${bad.join(', ') || 'none given'} ${bad.length === 1 ? 'is' : 'are'} not` };
    return { ok: true, verb: 'mtg_choose', args: { attackers: ids.join(',') }, passed: false, why };
  }

  if (reply.blockers != null) {
    const pairs = String(reply.blockers).split(',').map((x) => x.trim()).filter(Boolean);
    const bad = pairs.filter((pair) => {
      const [blocker, attacker] = pair.split(':');
      return !blocker || !attacker || !keys.has(blocker);
    });
    if (!pairs.length || bad.length) return { ok: false, error: `blockers must be blocker:attacker pairs whose blocker is a legal choice; ${bad.join(', ') || 'none given'} ${bad.length === 1 ? 'is' : 'are'} not` };
    return { ok: true, verb: 'mtg_choose', args: { blockers: pairs.join(',') }, passed: false, why };
  }

  if (p.response_type === 'multi_amount') {
    const items = p.items || [];
    const list = Array.isArray(reply.amounts) ? reply.amounts.map(Number) : null;
    if (!list || list.length !== items.length || !list.every(Number.isInteger)) {
      return { ok: false, error: `this needs "amounts": a list of ${items.length} whole numbers, one per item` };
    }
    const bad = list.findIndex((n, i) => n < (items[i].min ?? 0) || (items[i].max != null && n > items[i].max));
    if (bad >= 0) return { ok: false, error: `amount ${list[bad]} for item ${bad + 1} is outside ${items[bad].min ?? 0}..${items[bad].max ?? '?'}` };
    const sum = list.reduce((a, b) => a + b, 0);
    if ((p.total_min != null && sum < p.total_min) || (p.total_max != null && sum > p.total_max)) {
      return { ok: false, error: `the amounts add up to ${sum}, but the total must be ${p.total_min ?? '?'}..${p.total_max ?? '?'}` };
    }
    return { ok: true, verb: 'mtg_choose', args: { amounts: list.join(',') }, passed: false, why };
  }

  if (p.response_type === 'amount' || reply.amount != null) {
    const n = Number(reply.amount);
    if (!Number.isInteger(n)) return { ok: false, error: 'this needs "amount" as a whole number' };
    if ((p.min != null && n < p.min) || (p.max != null && n > p.max)) return { ok: false, error: `amount ${n} is outside ${p.min ?? '?'}..${p.max ?? '?'}` };
    return { ok: true, verb: 'mtg_choose', args: { amount: n }, passed: false, why };
  }

  if (choice == null || choice === '') return { ok: false, error: 'the reply has no "choice"' };

  if (PASS_WORDS.has(lower)) {
    if (!passIsLegal(p)) return { ok: false, error: 'passing is not allowed at this decision; pick one of the legal choices' };
    return { ok: true, verb: 'mtg_pass', args: {}, passed: true, why };
  }

  if (!keys.has(choice)) {
    // A whole copied line ("p13: land Mountain") is still a miss, but say exactly why.
    const lead = /^[A-Za-z0-9_-]+/.exec(choice)?.[0];
    if (lead && keys.has(lead)) {
      return { ok: false, error: `"${choice}" is a whole line; the choice must be only the id, like "${lead}"` };
    }
    return { ok: false, error: `"${choice}" is not one of the legal choices (${preferredKeys(p).join(', ') || 'only passing'})` };
  }
  return { ok: true, verb: 'mtg_choose', args: { choice }, passed: false, why };
}

/**
 * What the runtime does after Steve fails twice. A pass where passing is legal
 * (label invalid_fallback); otherwise the first legal option (runtime_forced).
 */
export function fallbackMove(p) {
  if (p.response_type === 'boolean' && !isPriority(p)) {
    // "no" keeps a hand / declines an optional effect, the least committal answer.
    return { verb: 'mtg_choose', args: { choice: 'no' }, label: passIsLegal(p) ? 'invalid_fallback' : 'runtime_forced' };
  }
  if (p.response_type === 'multi_amount') return { verb: 'mtg_choose', args: { amounts: defaultSplit(p).join(',') }, label: 'runtime_forced' };
  if (passIsLegal(p)) return { verb: 'mtg_pass', args: {}, label: 'invalid_fallback' };
  if (p.response_type === 'amount') return { verb: 'mtg_choose', args: { amount: p.min ?? 0 }, label: 'runtime_forced' };
  const first = (p.choices || [])[0];
  const choice = first ? String(first.id ?? first.index) : '0';
  return { verb: 'mtg_choose', args: { choice }, label: 'runtime_forced' };
}

/** A legal split for the runtime: XMage's defaults when they fit, else each item's minimum
 * topped up in order until the total reaches its minimum. */
export function defaultSplit(p) {
  const items = p.items || [];
  const fits = (list) => {
    const sum = list.reduce((a, b) => a + b, 0);
    return list.every((n, i) => n >= (items[i].min ?? 0) && (items[i].max == null || n <= items[i].max))
      && (p.total_min == null || sum >= p.total_min) && (p.total_max == null || sum <= p.total_max);
  };
  const defaults = items.map((it) => Number(it.default ?? it.min ?? 0));
  if (fits(defaults)) return defaults;
  const split = items.map((it) => Number(it.min ?? 0));
  let need = (p.total_min ?? 0) - split.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length && need > 0; i++) {
    const room = (items[i].max ?? need) - split[i];
    const add = Math.min(room, need);
    split[i] += add;
    need -= add;
  }
  return split;
}

/** True when the only thing Steve could do is pass, so nobody needs to ask him. */
export function onlyPass(p) {
  return isPriority(p) && !(p.choices || []).length && passIsLegal(p);
}
