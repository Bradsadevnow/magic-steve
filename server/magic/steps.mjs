// Environment 93 (Brad, 2026-12-25): the steps of a sequence. A step is one thing Steve does (play, cast, activate,
// fetch, attack, block), the card, and its target when it has one. He never writes a completion check for a step: the
// engine derives it (sequences.mjs). This file reads what he wrote, names each step by what it does, and keeps the
// game's step failures, which no planning answer can change ("Replanning cannot erase failure history").
import { cardByName, loadCatalog } from './catalog.mjs';

export const STEP_VERBS = ['play', 'cast', 'activate', 'fetch', 'attack', 'block'];
export const STEP_WHEN = ['now', 'combat', 'after_combat', 'opponent_turn'];
export const MAX_STEPS = 8;
const VERBS = {
  play: 'play', play_land: 'play', land: 'play', cast: 'cast', flashback: 'cast', activate: 'activate', crack: 'activate', use: 'activate',
  equip: 'activate', cycle: 'activate', fetch: 'fetch', search: 'fetch', find: 'fetch', get: 'fetch', tutor: 'fetch', attack: 'attack', swing: 'attack', block: 'block',
};
const VERB_ABILITY = { equip: 'Equip', cycle: 'Cycling' };
const VERB_KEYS = ['do', 'action', 'verb', 'step'];
const STEP_ASIDES = new Set(['mana', 'mana_plan', 'mana_cost', 'cost', 'why', 'reason', 'note', 'text']);
const STEP_FIELDS = new Set([...VERB_KEYS, 'card', 'cards', 'name', 'id', 'target', 'ability', 'when']);

const squash = s => String(s ?? '').replace(/\s+/gu, ' ').trim();
const norm = s => squash(s).toLowerCase();
const faces = name => [norm(name), ...norm(name).split(' // ')];
/** One card, whichever face it is named by. */
export const sameCard = (a, b) => Boolean(norm(a)) && Boolean(norm(b)) && faces(a).some(x => faces(b).includes(x));
export const mySeat = board => (board ?? []).find(s => s?.is_you) ?? null;
const catalog = name => { try { return cardByName(loadCatalog(), squash(name)); } catch { return null; } };
export const isPermanentCard = name => { const t = catalog(name)?.type; return t ? !/\b(?:Instant|Sorcery)\b/u.test(t.split(' // ')[0]) : null; };
/** An adventure and the like: one face stays, the other is a spell that goes to exile. */
export const RULES_TEXT = name => { const c = catalog(name); return String(c?.text ?? c?.oracle_text ?? (Array.isArray(c?.rules) ? c.rules.join('\n') : c?.rules) ?? ''); };
export const hasSpellFace = name => /\b(?:Instant|Sorcery)\b/u.test(String(catalog(name)?.type ?? ''));
const isLandName = (name, card = null) => card?.is_land === true || /\bLand\b/u.test(String(catalog(name)?.type ?? '').split(' // ')[0]);
export const TYPE_LINE = name => String(catalog(name)?.type ?? '');
const searchesLibrary = name => /search your library/iu.test(String(catalog(name)?.text ?? ''));

export const ZONES = ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone'];
/** Where one of his cards is: { zone, card }, by its id. */
export function locate(board, id) {
  const you = mySeat(board);
  for (const zone of ZONES) {
    const card = (Array.isArray(you?.[zone]) ? you[zone] : []).find(c => String(c?.id) === String(id));
    if (card) return { zone, card };
  }
  return null;
}
const named = (board, name, zones) => zones.flatMap(zone => (Array.isArray(mySeat(board)?.[zone]) ? mySeat(board)[zone] : []).filter(c => sameCard(c.name, name)).map(card => ({ zone, card })));

/** "p15", "Scalding Tarn" or "Scalding Tarn (p15)" as { id, name }, using any card on the table he can see. */
function reference(value, board) {
  const text = squash(value);
  const id = /(?:^|[\s(])(p\d+)\b/iu.exec(text)?.[1]?.toLowerCase() ?? null;
  let name = squash(text.replace(/\(?\bp\d+\b\)?:?/iu, ''));
  if (id) {
    const seen = (board ?? []).flatMap(s => [s, ...ZONES.flatMap(z => (Array.isArray(s?.[z]) ? s[z] : []))]).find(c => String(c?.id) === id);
    if (seen?.name) name = seen.name;
  }
  return { id, name };
}

/** "Kappa Cannoneer, Tamiyo, Inquisitive Student" as two names: a comma or "and" inside a card's own name doesn't split it. */
function nameList(text, known) {
  const whole = [];
  let rest = String(text ?? '');
  for (const name of [...new Set(known)].filter(n => /,|&|\band\b/iu.test(n)).sort((a, b) => b.length - a.length)) {
    rest = rest.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu'), () => { whole.push(name); return `\u0001${whole.length - 1}\u0002`; });
  }
  return rest.split(/\s*(?:,|\band\b|&)\s*/iu).filter(Boolean).map(part => part.replace(/\u0001(\d+)\u0002/gu, (_, i) => whole[i]));
}

function parseText(text) {
  const m = /^(?:\d+[.)]\s*)?([a-z_]+)\s+(.+)$/iu.exec(squash(text));
  if (!m) return null;
  const t = /^(.+?)\s+(?:targeting|on|at|->)\s+(.+)$/iu.exec(m[2]);
  return { do: m[1], card: squash(t ? t[1] : m[2]).replace(/^(?:a|an|the)\s+/iu, '').replace(/[.;]$/u, ''), ...(t && { target: t[2].replace(/[.;]$/u, '') }) };
}

function targetOf(value, board) {
  if (value == null || value === '') return null;
  const raw = typeof value === 'object' ? value.id ?? value.name ?? '' : value;
  const text = squash(raw);
  if (!text) return null;
  const others = (board ?? []).filter(s => s && !s.is_you);
  if (/^(?:me|myself|self|you|steve)$/iu.test(text)) return { you: true, name: mySeat(board)?.name ?? 'you' };
  if (/^(?:the )?(?:opponent|opp|player|face|opponent's face)$/iu.test(text) && others.length === 1) return { player: true, name: others[0].name };
  const seat = (board ?? []).find(s => norm(s?.name) === norm(text));
  if (seat) return seat.is_you ? { you: true, name: seat.name } : { player: true, name: seat.name };
  const ref = reference(text, board);
  return { ...(ref.id && { id: ref.id }), name: ref.name || ref.id };
}

/** "cast Lightning Bolt → Mage", as the ledger, the prompt and the Planner page say it. */
export function describeStep(step) {
  const cards = step.cards?.length ? step.cards.map(c => c.name).join(' and ') : step.card;
  const verb = step.do === 'fetch' ? 'fetch' : step.do;
  return `${verb} ${cards}${step.ability ? ` (${step.ability})` : ''}${step.target ? ` → ${step.target.name}` : ''}${step.when && step.when !== 'now' ? ` [${step.when.replaceAll('_', ' ')}]` : ''}`;
}

/** What a step does, without its id, its sequence or its wording: the key its failures are kept under. */
export function stepKey(step) {
  const cards = step.cards?.length ? step.cards.map(c => norm(c.name)).sort().join('+') : norm(step.card);
  // Only an activation has abilities to tell apart: words added to a cast don't make it a new step.
  return [step.do, cards, step.do === 'activate' ? norm(step.ability).split(':')[0] : '', norm(step.target?.name)].join('|');
}

/**
 * Read his "steps" against the board. Returns { steps, notes } or { error }. What one step fixes is filled in: a land
 * he "casts" is played, "fetch" straight after playing a fetchland cracks it first, and "activate Scalding Tarn" with
 * a land as its target is the crack and the fetch. A card he can't use yet is refused by name.
 */
export function readSteps(raw, board, { failures = null, turn = null } = {}) {
  let list = raw;
  if (typeof list === 'string') list = list.split(/\s*(?:;|,?\s+then\s+|\n)\s*/iu).filter(Boolean);
  if (!Array.isArray(list) || !list.length) return { error: '"steps" is a list of what you will do, in order: [{"do": "play", "card": "<land>"}, {"do": "cast", "card": "<spell>", "target": "<target>"}].' };
  if (list.length > MAX_STEPS) return { error: `A sequence has at most ${MAX_STEPS} steps; you sent ${list.length}. Plan what you will do this turn.` };
  const steps = [];
  const notes = [];
  const you = mySeat(board);
  const gained = []; // cards earlier steps put somewhere: { name, zone }
  for (const [i, item] of list.entries()) {
    const at = `Step ${i + 1}`;
    let o = typeof item === 'string' ? parseText(item) : item && typeof item === 'object' && !Array.isArray(item) ? { ...item } : null;
    if (!o) return { error: `${at} is not readable. A step is {"do": "cast", "card": "<card name>", "target": "<optional>"}.` };
    let verbKey = VERB_KEYS.find(k => o[k] != null);
    if (!verbKey) {
      // {"cast": "Lightning Bolt", "target": "Mage"}
      const key = Object.keys(o).find(k => VERBS[k.toLowerCase()] && typeof o[k] === 'string');
      if (key) { const { [key]: card, ...rest } = o; o = { do: key, card, ...rest }; verbKey = 'do'; }
    }
    const word = norm(o[verbKey]).replace(/\s+/gu, '_');
    let verb = VERBS[word];
    if (!verb) return { error: `${at}: "do" is one of ${STEP_VERBS.join(', ')}${word ? ` ("${o[verbKey]}" isn't)` : ''}.` };
    // How he pays and why belong to the choice itself; written on a step they change nothing, so they don't refuse it.
    const aside = Object.keys(o).filter(k => STEP_ASIDES.has(k));
    if (aside.length) { notes.push(`${at}: ${aside.map(k => `"${k}"`).join(', ')} not used; that is decided when the step is played`); o = Object.fromEntries(Object.entries(o).filter(([k]) => !STEP_ASIDES.has(k))); }
    const extra = Object.keys(o).filter(k => !STEP_FIELDS.has(k) && o[k] != null && o[k] !== '');
    if (extra.length) return { error: `${at}: ${extra.map(k => `"${k}"`).join(', ')} is not read on a step. A step has "do", "card", and optionally "id", "target", "ability" and "when".` };
    const when = o.when == null || o.when === '' ? 'now' : norm(o.when).replace(/['’]s/gu, '').replace(/\s+/gu, '_');
    if (!STEP_WHEN.includes(when)) return { error: `${at}: "when" is one of ${STEP_WHEN.join(', ')}. Leave it out for your main phase.` };
    let ability = squash(o.ability ?? VERB_ABILITY[word] ?? '').slice(0, 80) || null;

    if (verb === 'attack' || verb === 'block') {
      const given = o.cards ?? o.card ?? o.name ?? o.id;
      const values = Array.isArray(given) ? given : nameList(given, [...(you?.battlefield ?? []), ...gained].map(c => String(c?.name ?? '')));
      if (!values.length) return { error: `${at}: name what ${verb}s in "card", or "all".` };
      const cards = [];
      for (const value of values) {
        if (/^(?:all|everything|everyone)$/iu.test(squash(value))) { cards.push({ name: 'all' }); continue; }
        const ref = reference(typeof value === 'object' ? value.id ?? value.name : value, board);
        const here = ref.id ? locate(board, ref.id) : named(board, ref.name, ['battlefield'])[0];
        const later = gained.some(g => sameCard(g.name, ref.name));
        if (here?.zone !== 'battlefield' && !later) return { error: `${at}: ${ref.name || ref.id} is not on your battlefield, so it can't ${verb}.` };
        cards.push({ ...(ref.id && { id: ref.id }), name: here?.card.name ?? ref.name });
      }
      const target = targetOf(o.target, board);
      steps.push({ do: verb, cards, card: cards.map(c => c.name).join(' and '), ...(target && { target }), ...(when !== 'now' && { when }) });
      continue;
    }

    const ref = reference(o.card ?? o.name ?? o.id ?? '', board);
    if (o.id != null) { const given = reference(o.id, board); if (given.id) { ref.id = given.id; if (!ref.name || locate(board, given.id)) ref.name = given.name || ref.name; } }
    if (!ref.name) return { error: `${at}: name the card in "card".` };
    const prev = steps.at(-1);

    if (verb === 'fetch') {
      const source = named(board, ref.name, ['hand', 'battlefield'])[0] ?? gained.find(g => sameCard(g.name, ref.name));
      if (source && searchesLibrary(ref.name) && isLandName(ref.name, source.card)) {
        // "fetch Scalding Tarn": the land named is the one that searches.
        verb = 'activate';
        notes.push(`${at}: "fetch ${ref.name}" read as activating it`);
      } else {
        if (prev?.do === 'play' && searchesLibrary(prev.card)) {
          steps.push({ do: 'activate', card: prev.card, ...(prev.id && { id: prev.id }) });
          notes.push(`${at}: activating ${prev.card} added before the fetch`);
        } else if (!prev || !['activate', 'cast'].includes(prev.do)) {
          return { error: `${at}: "fetch" finds a card for the step before it. Put the search first, like {"do": "activate", "card": "<your fetchland>"}.` };
        }
        steps.push({ do: 'fetch', card: ref.name });
        gained.push({ name: ref.name, zone: 'any' });
        continue;
      }
    }

    const zones = verb === 'play' ? ['hand'] : verb === 'cast' ? ['hand', 'graveyard', 'exile', 'command_zone'] : ['battlefield', 'hand', 'graveyard'];
    const pinned = ref.id ? locate(board, ref.id) : null;
    const here = pinned && zones.includes(pinned.zone) ? pinned : named(board, ref.name, zones)[0] ?? null;
    const later = gained.some(g => sameCard(g.name, ref.name));
    if (you && !here && !later) {
      const elsewhere = pinned ?? named(board, ref.name, ZONES)[0];
      const where = elsewhere ? `it is in your ${elsewhere.zone === 'battlefield' ? 'battlefield' : elsewhere.zone.replace('_', ' ')}` : 'you do not have it';
      return { error: `${at}: you can't ${verb} ${ref.name}: ${elsewhere?.zone === 'battlefield' ? 'it is already on your battlefield' : where}. Use cards you have now, or ones an earlier step finds.` };
    }
    const name = here?.card.name ?? ref.name;
    if (verb === 'play' && !isLandName(name, here?.card) && catalog(name) && !/\bLand\b/u.test(catalog(name).type)) { verb = 'cast'; notes.push(`${at}: ${name} isn't a land, so it is cast`); }
    else if (verb === 'cast' && isLandName(name, here?.card)) { verb = 'play'; notes.push(`${at}: ${name} is a land, so it is played`); }
    if (verb !== 'activate' && /^(?:cast|play)\b/iu.test(ability ?? '')) ability = null;
    let target = targetOf(o.target, board);
    const copies = named(board, name, zones).length;
    const step = { do: verb, card: name, ...((ref.id && here && (pinned === here)) || (here && copies === 1) ? { id: String(here.card.id) } : {}),
      ...(ability && { ability }), ...(when !== 'now' && { when }) };
    let fetched = null;
    if (verb === 'activate' && target?.name && !target.player && !target.you && searchesLibrary(name) && isLandName(name, here?.card)) {
      fetched = { do: 'fetch', card: target.name };
      target = null;
      notes.push(`${at}: the target of ${name} read as the land to fetch`);
    }
    if (target) step.target = target;
    steps.push(step);
    if (verb === 'play' || verb === 'cast') gained.push({ name, zone: 'battlefield' });
    if (fetched) { steps.push(fetched); gained.push({ name: fetched.card, zone: 'any' }); }
  }
  for (const [i, step] of steps.entries()) {
    const hit = failures && turn != null ? repeatedFailure(failures, step, turn) : null;
    if (hit) return { error: `Step ${i + 1} (${describeStep(step)}) has already failed ${hit.this_turn} times this turn for the same reason: ${hit.text} Leave it out this turn.`, code: 'failed_before' };
  }
  return { steps, notes };
}

// ---- failure history ---------------------------------------------------------------------------
// Kept on the ledger beside the entries, keyed by what the step does and why it failed. No op reads or writes it, and a
// new sequence with a new id finds the same record.

export function recordFailure(ledger, step, { reason, text, turn, n }) {
  ledger.step_failures ??= [];
  const key = stepKey(step);
  let row = ledger.step_failures.find(f => f.key === key && f.reason === reason);
  if (!row) { row = { key, reason, step: describeStep(step), count: 0, turn: null, this_turn: 0 }; ledger.step_failures.push(row); }
  row.count += 1;
  row.this_turn = row.turn === turn ? row.this_turn + 1 : 1;
  row.turn = turn;
  row.text = text;
  row.last_n = n;
  return row;
}

/** The same step has failed twice this turn for the same reason. */
export function repeatedFailure(failures, step, turn) {
  const key = stepKey(step);
  return (failures ?? []).find(f => f.key === key && f.turn === turn && f.this_turn >= 2) ?? null;
}

/** Twice in one turn, or three times in the game: trying it again is a loop. */
export const isLoop = row => row.this_turn >= 2 || row.count >= 3;
