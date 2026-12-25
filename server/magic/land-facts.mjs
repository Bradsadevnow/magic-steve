// Environment 92 (2026-12-25): land facts from the six lost Dredge games of the environment-90 batch. He sacrificed 14
// Mountains to Lava Dart's flashback, 6 of them his only land, and fetched a basic Mountain 6 times with a dual on offer.
// Facts about his own lands, never advice and never a refusal. The callers pass in decide.mjs's land readers.
import { graveyardCast } from './action-kinds.mjs';

const LAND_WORDS = 'land|Plains|Island|Swamp|Mountain|Forest|Wastes';
const COUNT = { a: 1, an: 1, another: 1, one: 1, two: 2, three: 3, four: 4 };
const SACRIFICES_LAND = new RegExp(`\\bsacrifice (a|an|another|one|two|three|four|\\d+) (?:(?:basic|snow|untapped|tapped) )*(${LAND_WORDS})s?\\b`, 'iu');
const TYPE_COLOR = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

const mine = p => p?.board?.find(s => s.is_you) ?? null;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The lands a cost sacrifices: { count, kind }. "Sacrifice {this}" (a fetchland) is not one: the card replaces itself. */
export function sacrificesLand(cost) {
  const m = SACRIFICES_LAND.exec(String(cost ?? ''));
  return m ? { count: COUNT[m[1].toLowerCase()] ?? Number(m[1]), kind: m[2] } : null;
}

/** The part of an offered choice that he pays: a graveyard cast's cost, or an ability's text before its colon. */
function costsOf(c) {
  if (c?.action !== 'activate') return [];
  const cast = graveyardCast(c);
  if (cast) return [cast.cost];
  return (c.playable_abilities ?? []).map(a => String(a)).filter(a => a.includes(':')).map(a => a.slice(0, a.indexOf(':')));
}

function leaves(lands, count) {
  const left = lands - count;
  if (left <= 0) return lands === 1 ? 'That is your only land: you would have none, and nothing left to tap for mana.'
    : `Those are all your lands: you would have none.`;
  return `You have ${plural(lands, 'land')} on the battlefield; this leaves ${left}.`;
}

/** What each land-sacrificing choice does to his lands, said where he can still pick something else, and at the pick. */
export function landSacrificeLines(p, isLand) {
  const you = mine(p);
  if (!you) return [];
  const lands = (you.battlefield ?? []).filter(isLand).length;
  if (/^Select .*\(to sacrifice\)$/iu.test(String(p.message ?? ''))) {
    const field = new Map((you.battlefield ?? []).map(c => [String(c.id), c]));
    const offered = (p.choices ?? []).map(c => field.get(String(c.id)));
    if (!offered.length || !offered.every(c => c && isLand(c))) return [];
    return [`This sacrifices one of your lands for good. ${leaves(lands, 1)}`];
  }
  const out = [];
  for (const c of p.choices ?? []) {
    const costs = costsOf(c);
    const hit = costs.map(sacrificesLand).find(Boolean);
    if (!hit || lands < hit.count) continue;
    out.push(`${lands <= hit.count ? '⚠ ' : ''}${c.name} (${c.id ?? c.index}) sacrifices ${hit.count === 1 ? 'one of your lands' : `${hit.count} of your lands`} for good. ${leaves(lands, hit.count)}`);
  }
  return out;
}

/** The colors a land makes: its basic land types, or its own mana abilities. */
function colorsOf(card, { board, battlefield, landTypes, landMana, catalogCard }) {
  const typed = landTypes({ name: card.name }, board).map(t => TYPE_COLOR[t]);
  if (typed.length) return [...new Set(typed)];
  const rules = card.rules?.length ? card.rules : String(catalogCard(card.name)?.text ?? '').split('\n');
  return landMana({ ...card, is_land: true, tapped: false, rules }, battlefield)?.colors ?? [];
}

/**
 * On a land search: the colors each fetchable land makes, the colors his lands already make, and the colors his hand
 * asks for that they don't. Lands in his hand are not counted as made: they are not on the battlefield yet.
 */
export function fetchColorLines(p, fits, readers) {
  const you = mine(p);
  const { isLand, catalogCard } = readers;
  if (!you || !fits?.length || !fits.every(isLand)) return [];
  const ctx = { ...readers, board: p.board, battlefield: you.battlefield ?? [] };
  const seen = new Map();
  for (const c of fits) {
    const row = seen.get(c.name) ?? { ids: [], colors: colorsOf(c, ctx) };
    row.ids.push(c.id ?? c.index);
    seen.set(c.name, row);
  }
  const have = new Set((you.battlefield ?? []).filter(isLand).flatMap(c => colorsOf(c, ctx)));
  const needs = new Map();
  for (const c of you.hand ?? []) {
    if (isLand(c)) continue;
    const cost = String(c.mana_cost ?? catalogCard(c.name)?.cost ?? '').toUpperCase();
    for (const color of new Set([...cost.matchAll(/\{([WUBRG])\}/gu)].map(m => m[1]))) {
      if (!have.has(color)) needs.set(color, [...new Set([...(needs.get(color) ?? []), c.name])]);
    }
  }
  const lines = [`Colors: ${[...seen].map(([name, r]) => `${name} (${r.ids.join(', ')}) makes ${r.colors.join(' or ') || 'mana its text names'}`).join('; ')}.`,
    `Your lands on the battlefield make ${[...have].join(', ') || 'no colors yet'}.`];
  if (needs.size) {
    lines.push(`Colors your hand needs that they don't make: ${[...needs].map(([color, names]) => `${color} (${names.join(', ')})`).join('; ')}.`);
    const covers = [...seen].map(([name, r]) => [name, r.colors.filter(c => needs.has(c))]).filter(([, c]) => c.length);
    if (covers.length) lines.push(`Of those, ${covers.map(([name, c]) => `${name} adds ${c.join(' and ')}`).join('; ')}.`);
  }
  return lines;
}

const DIVIDE = /^Select targets \(selected (\d+)\) to (?:divide|distribute) (\d+) (damage|counters?)\b/iu;

/** "Select targets (selected 1) to divide 2 damage" as { selected, amount, unit, done }, or null. Each target takes at
 * least 1, so with as many targets as damage nothing is left to pick. */
export function dividedPick(p) {
  const m = p?.action_type === 'GAME_TARGET' ? DIVIDE.exec(String(p.message ?? '').trim()) : null;
  if (!m) return null;
  const selected = Number(m[1]);
  const amount = Number(m[2]);
  return { selected, amount, unit: m[3], done: selected >= amount && amount > 0 };
}

/** What finishing early does, while there is still something to divide. */
export function dividedLines(p) {
  const d = dividedPick(p);
  if (!d || d.done || !d.selected) return [];
  return [`${plural(d.selected, 'target')} chosen, ${d.amount} ${d.unit} to divide. Each target gets at least 1. Pick another to split it further, or answer "no" to stop picking and give all ${d.amount} to the ${d.selected === 1 ? 'one' : 'ones'} chosen.`];
}
