// The postgame, moment by moment (Brad, 2026-12-22). Step 2 of the postgame redesign: moments.mjs finds the evidence,
// and this module walks Steve through it.
//
// Three layers, kept apart:
//   moments.json       evidence: facts from the decision records, computed by code (moments.mjs)
//   reflections.json   interpretation: Steve's own words on each episode or moment, pointing at moment ids
//   lessons            extraction's proposals, each citing a moment and his reflection on it (memory-extraction.mjs)
//
// Steve reflects on unmarked moments only. A moment marked by a harness gap or a failed game stays in moments.json for
// Brad to read, and is left out of reflection and extraction until he clears it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MOMENTS_VERSION, gameMoments } from './moments.mjs';

// How Steve is asked to reflect. Bump it when REFLECTION_SYSTEM or the unit text changes.
export const REFLECTION_VERSION = 1;

/**
 * The most units one game's postgame reflects on (2026-12-22, Brad: "Let the number of meaningful episodes determine the
 * workload, within a configurable budget"). Every usable episode and moment is a unit; the budget only stops a runaway
 * game, and units past it are listed as over budget. Set it with reflectionBudget in data/llm_config.json.
 */
export const REFLECTION_LIMIT = 12;

// What comes first when a game has more units than the budget: openings, what he planned, the board turning against
// him, then the rest.
const PRIORITY = ['offensive_window', 'plan_outcome', 'board_gap', 'under_attack', 'exposure', 'damage_taken', 'attack_lock', 'quiet_turn', 'spell_effect', 'repeated_use', 'held_back', 'life_trend', 'life_swing'];
const rank = m => { const i = PRIORITY.indexOf(m.kind); return i === -1 ? PRIORITY.length : i; };
const LABEL = {
  offensive_window: 'Offensive window', exposure: 'Exposure after attacking', quiet_turn: 'Main phase passed', spell_effect: 'After your spell',
  repeated_use: 'Repeated use', held_back: 'Held back, then blocked', life_trend: 'Life across your turns', plan_outcome: 'A plan that closed',
  life_swing: 'Life swing', attack_lock: 'A card that stops attacks',
};

/**
 * What Steve reflects on: episodes first (their unmarked moments, in order), then unmarked moments outside any episode,
 * by priority, up to the limit. Each unit has an id (e1, m12), its moments, and the decisions they cite.
 */
export function pickForReflection({ moments = [], episodes = [] } = {}, limit = REFLECTION_LIMIT) {
  const byId = new Map(moments.map(m => [m.id, m]));
  const usable = m => m && !m.needs_review;
  const units = [];
  const covered = new Set();
  for (const e of episodes) {
    const list = e.moments.map(id => byId.get(id)).filter(usable);
    if (list.length < 2) continue;
    list.forEach(m => covered.add(m.id));
    units.push({ id: e.id, name: e.name, moments: list });
  }
  const single = moments.filter(m => usable(m) && !covered.has(m.id)).sort((a, b) => rank(a) - rank(b) || (a.turn ?? 0) - (b.turn ?? 0));
  for (const m of single) units.push({ id: m.id, name: null, moments: [m] });
  return units.slice(0, limit).map(u => ({ ...u, decisions: [...new Set(u.moments.flatMap(m => m.decisions))].sort((a, b) => a - b) }));
}

/** The units past the budget, by id and name, so a skipped part of the game is visible rather than silently dropped. */
export function overBudget(found, limit = REFLECTION_LIMIT) {
  return pickForReflection(found, Infinity).slice(limit).map(u => ({ unit: u.id, name: u.name ?? u.moments[0]?.kind ?? null, moments: u.moments.map(m => m.id) }));
}

const list = items => (items?.length ? items.join(', ') : 'none');
const handLine = y => `hand ${list(y.hand)}${y.castable?.length ? ` (castable: ${y.castable.join(', ')})` : ''}; ${y.untapped_lands ?? 0} of ${y.lands ?? 0} lands untapped`;
const turnLine = t => [t.hand && handLine(t), `offered ${list(t.offered)}`, `you ${list(t.did)}`,
  t.cancelled?.length && `the bridge cancelled ${t.cancelled.join(', ')} (no mana source)`, t.plans?.length && `your plans: ${t.plans.map(line => line.replace(/[.\s]+$/u, '')).join('; ')}`]
  .filter(Boolean).join('. ') + '.';

/** One moment as the record states it, for Steve and for the filed game. No verdicts: the summary, grade and unknowns. */
export function momentText(m) {
  const lines = [`[${m.id}] Turn ${m.turn ?? '?'}${m.n ? `, decision #${m.n}` : ''}. ${LABEL[m.kind] ?? m.kind}${m.grade ? ` (${m.grade})` : ''}.`, m.summary];
  if (m.facts?.unknowns?.length) lines.push(`What the board couldn't show: ${m.facts.unknowns.join('; ')}.`);
  // What he had and did each turn (moments v3): so a reflection can weigh what was possible, not guess.
  for (const row of m.facts?.turns ?? []) if (row.your_turn) lines.push(`Your turn ${row.turn}${row.table ? ` (${row.table})` : ''}: ${turnLine(row.your_turn)}`);
  if (m.facts?.yours) lines.push(`You had: ${handLine(m.facts.yours)}.`);
  if (m.flags?.some(f => f.gap === 'payment_failed_this_turn')) lines.push('Harness note: the bridge cancelled at least one of your casts this round because no mana source could pay. That was not your choice; judge what you chose.');
  if (m.choice) lines.push(`You chose: ${m.choice}.${m.reason ? ` Your reason then: "${m.reason}"` : ''}`);
  else if (m.reason) lines.push(`Your reason then: "${m.reason}"`);
  if (m.aftermath?.life_change) {
    const change = Object.entries(m.aftermath.life_change).map(([seat, d]) => `${seat} ${d > 0 ? '+' : ''}${d}`).join(', ');
    lines.push(m.aftermath.ended ? `By the end of the game: ${change}.` : `Life change up to your next turn: ${change}.`);
  }
  return lines.join('\n');
}

/** A unit (an episode or one moment) as the Table shows it. */
export function unitText(unit) {
  const head = unit.name ? `Episode ${unit.id}: ${unit.name}, turns ${[...new Set(unit.moments.map(m => m.turn))].join(', ')}.` : '';
  return [head, ...unit.moments.map(momentText)].filter(Boolean).join('\n\n');
}

export const REFLECTION_SYSTEM = [
  'This is a moment from a Magic game you just played, taken from the game record. If it is an episode, it is several related moments in order.',
  'The facts are the record\'s. A grade says how sure the record is: confirmed (the record shows it), apparent (the visible board adds up), investigate (worth a look, not settled). "What the board couldn\'t show" lists what you could not see.',
  'Reflect in your own words: what you make of it, whether you would do it again or differently, and when that applies. Your reason at the time is yours to agree or disagree with. Do not add facts the record doesn\'t show, and say so when you are unsure.',
  'Reply with one JSON object: {"reflection": "a few sentences", "stance": "repeat|change|unsure", "applies_when": "the situations where this matters"}.',
].join('\n');

const parseReflection = text => {
  const raw = String(text ?? '').replace(/^```(?:json)?\s*|\s*```$/gu, '').trim();
  try {
    const obj = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    const reflection = String(obj.reflection ?? '').trim();
    if (!reflection) return null;
    return { reflection: reflection.slice(0, 1600), stance: ['repeat', 'change', 'unsure'].includes(obj.stance) ? obj.stance : 'unsure',
      applies_when: String(obj.applies_when ?? '').trim().slice(0, 400) };
  } catch { return null; }
};

/**
 * Steve's reflection on each unit, one model call each (Gemma reads one moment well; a whole game at once, poorly).
 * `identity` is his review identity; `callModel({ messages })` returns { content, model }. A unit whose reply doesn't
 * parse is recorded as skipped, never guessed.
 */
export async function reflectOnUnits(units, { callModel, identity = '' }) {
  const out = [];
  for (const unit of units) {
    let reply = null; let model = null; let error = null;
    try {
      const res = await callModel({ messages: [
        { role: 'system', content: [identity, REFLECTION_SYSTEM].filter(Boolean).join('\n\n') },
        { role: 'user', content: unitText(unit) },
      ] });
      model = res?.model ?? null;
      reply = parseReflection(res?.content);
      if (!reply) error = 'reply did not parse';
    } catch (e) { error = e.message; }
    out.push({ unit: unit.id, moments: unit.moments.map(m => m.id), decisions: unit.decisions, ...(reply ?? { skipped: error }), model,
      written_at: new Date().toISOString() });
  }
  return out;
}

/**
 * Turns for the filed game. Each unit is a Table turn holding its evidence, followed by Steve's turn holding his
 * reflection. Both carry the unit's moment ids and decisions, so a lesson can cite one and quote the other.
 */
export function reflectionTurns(units, reflections) {
  const byUnit = new Map(reflections.map(r => [r.unit, r]));
  return units.flatMap(unit => {
    const r = byUnit.get(unit.id);
    const evidence = { role: 'user', kind: 'moment', moments: unit.moments.map(m => m.id), decisions: unit.decisions, content: `Key moment from the record.\n\n${unitText(unit)}` };
    if (!r?.reflection) return [evidence];
    return [evidence, { role: 'assistant', kind: 'reflection', moments: unit.moments.map(m => m.id), decisions: unit.decisions,
      content: `(${unit.id}) ${r.reflection}${r.applies_when ? `\nApplies when: ${r.applies_when}` : ''}` }];
  });
}

/** The fingerprint of what one unit shows Steve. A reflection is reused only for the very same evidence. */
export const unitPrint = unit => createHash('sha256').update(`${REFLECTION_VERSION}\n${unitText(unit)}`).digest('hex').slice(0, 16);

const readJsonFile = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const writeJsonFile = (file, value) => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
};

/**
 * The game's key moments at the current detector version. A moments.json written at this version is reused; one
 * from an older version is replaced only when `refresh` is set (a deliberate reprocess). Writes only the game folder.
 */
export function writeMoments(dir, { refresh = false } = {}) {
  const file = path.join(dir, 'moments.json');
  const saved = readJsonFile(file);
  if (saved && (!refresh || (saved.version ?? 0) === MOMENTS_VERSION)) return saved;
  const found = { kind: 'evidence', written_at: new Date().toISOString(), ...gameMoments(dir) };
  writeJsonFile(file, found);
  return found;
}

/**
 * Steve's reflections for a game's moments, resumable (2026-12-22): a unit he already reflected on, on the very same
 * evidence, keeps its reflection; a unit that failed or changed is asked again; nothing else is. reflections.json is
 * written after every unit, so a crash loses at most one answer. Returns the units, the reflections and the turns to file.
 */
export async function reflectOnMoments(dir, { callModel, identity = '', limit = REFLECTION_LIMIT } = {}) {
  const found = writeMoments(dir);
  const units = pickForReflection(found, limit);
  const skipped = overBudget(found, limit);
  const file = path.join(dir, 'reflections.json');
  const saved = readJsonFile(file)?.reflections ?? [];
  const reuse = new Map(saved.filter(r => r.reflection && r.print).map(r => [r.print, r]));
  const reflections = [];
  const save = () => writeJsonFile(file, { kind: 'interpretation', game: path.basename(dir), version: REFLECTION_VERSION,
    moments_version: found.version ?? null, budget: limit, over_budget: skipped, reflections: [...reflections] });
  for (const unit of units) {
    const print = unitPrint(unit);
    const kept = reuse.get(print);
    if (kept) { reflections.push({ ...kept, unit: unit.id, moments: unit.moments.map(m => m.id) }); continue; }
    const [fresh] = await reflectOnUnits([unit], { callModel, identity });
    reflections.push({ ...fresh, print });
    save();
  }
  save();
  return { moments: found, units, reflections, overBudget: skipped, turns: reflectionTurns(units, reflections) };
}

/** The postgame as saved in a game folder (key moments and his reflections), to read. Asks nothing, writes nothing. */
export function readReflectionTurns(dir) {
  const found = readJsonFile(path.join(dir, 'moments.json'));
  const reflections = readJsonFile(path.join(dir, 'reflections.json'))?.reflections ?? [];
  if (!found || !reflections.length) return [];
  const units = pickForReflection(found, Infinity).filter(unit => reflections.some(r => r.unit === unit.id));
  return reflectionTurns(units, reflections);
}
