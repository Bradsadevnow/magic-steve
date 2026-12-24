// The payment context (environment 83, 2026-12-23). Brad: "make this a general payment-context fix, not a kicker-specific
// patch ... At every payment-related decision, Steve should know: what he's attempting to cast, the accumulated cost,
// including previous choices, whether that cost is payable, which mana sources can legally contribute, and which
// choices preserve a viable payment path."
//
// Game 2026-12-24_01-09-18 (Eldrazi Aggro): Wastescape Battlemage ({1}{C}, kicker {G} and/or {1}{U}) was cancelled four
// times in two turns. "Pay Kicker {G} ?" said nothing about cost; after "yes" the payment steps still said the spell
// cost {1}{C}; and every mana mode read "Payment is unverified" because Eldrazi Temple's {C}{C} and Secluded
// Courtyard's any-color mana carry spend restrictions nothing modeled. Courtyard's chosen type was Drone, so its colored
// mana could never pay for an Eldrazi Wizard: the kicked spell was unpayable until he played a Forest.
//
// One context, read by every payment decision:
//   spell      what is being cast: name, type line, colorless or its colors (the catalog fills what XMage leaves out)
//   parts      the cost so far: the printed (or alternative) cost and each additional cost he agreed to, in order
//   total      their sum, when every part is fixed mana
//   mana       his live mana with spend restrictions judged against this spell (usable, refused, or unknown)
//   verdict    payable / short / unknown for the total, with what is missing and an example payment
import { cardByName, loadCatalog } from './catalog.mjs';

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };

/** What a spell is, for spend restrictions: "Creature — Eldrazi Wizard", colorless. Null fields are unknown. */
export function spellFacts(name, card = null) {
  const known = catalogCard(name);
  const typeLine = String(known?.type ?? '').split(' // ')[0] || null;
  const [types, subtypes] = typeLine ? typeLine.split(/\s+—\s+/u) : [null, null];
  const colors = known ? String(known.colors ?? '').toUpperCase().replace(/[^WUBRG]/gu, '') : null;
  return {
    name: known?.name ?? name ?? null,
    type_line: typeLine,
    types: types ? types.split(/\s+/u) : [],
    subtypes: subtypes ? subtypes.split(/\s+/u) : [],
    colors,
    colorless: colors == null ? null : colors === '',
    ...(card?.id != null && { id: String(card.id) }),
  };
}

export function describeSpell(spell) {
  if (!spell?.type_line) return spell?.name ?? 'the spell';
  const color = spell.colorless ? 'colorless' : spell.colors ? spell.colors.split('').map(c => `{${c}}`).join('') : '';
  return `${spell.name} (${[color, spell.type_line].filter(Boolean).join(' ')})`;
}

const chosenType = source => (source?.rules ?? []).map(rule => /^Chosen type:\s*(.+?)\.?$/iu.exec(String(rule))?.[1]).find(Boolean) ?? null;
const hasType = (spell, type) => spell.types.some(t => t.toLowerCase() === type) || spell.subtypes.some(t => t.toLowerCase() === type);

/**
 * Whether mana with this spend restriction can pay for this spell: true, false, or null when the restriction (or the
 * spell) isn't known well enough to say. `text` is what follows "Spend this mana only".
 */
export function restrictionAllows(text, spell, source = null) {
  if (!spell?.type_line) return null;
  const t = String(text ?? '').toLowerCase().replace(/\.$/u, '');
  // "to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi" (Eldrazi Temple)
  let m = /^to cast colorless (\w+) spells\b/u.exec(t);
  if (m) return Boolean(spell.colorless) && hasType(spell, m[1]);
  // "to cast colorless spells" / "to cast colorless spells or activate abilities of colorless permanents"
  if (/^to cast colorless spells\b/u.test(t)) return spell.colorless;
  // "to cast a creature spell of the chosen type" (Cavern of Souls, Secluded Courtyard, Unclaimed Territory)
  if (/^to cast a creature spell of the chosen type\b/u.test(t)) {
    const chosen = chosenType(source);
    if (!chosen) return null;
    return hasType(spell, 'creature') && spell.subtypes.some(sub => sub.toLowerCase() === chosen.toLowerCase());
  }
  // "to cast creature spells", "to cast artifact spells", "to cast instant and sorcery spells", "to cast Dragon spells"
  m = /^to cast (\w+)(?: (?:and|or) (\w+))? spells?\b/u.exec(t);
  if (m) {
    const kinds = [m[1], m[2]].filter(Boolean).map(k => k.replace(/s$/u, ''));
    if (kinds.every(k => /^[a-z]+$/u.test(k))) return kinds.some(k => hasType(spell, k));
  }
  m = /^to cast (?:a |an )?(\w+) spell\b/u.exec(t);
  if (m) return hasType(spell, m[1]);
  return null;
}

/** "{1}{C}" + "{G}" → "{1}{C}{G}"; null when either part isn't fixed mana (X, hybrid, Phyrexian). */
export function addCosts(...costs) {
  let generic = 0;
  const pips = [];
  for (const cost of costs) {
    for (const raw of String(cost ?? '').toUpperCase().match(/\{([^}]+)\}/gu) ?? []) {
      const pip = raw.slice(1, -1);
      if (/^\d+$/u.test(pip)) generic += Number(pip);
      else if (/^[WUBRGC]$/u.test(pip)) pips.push(pip);
      else return null;
    }
  }
  const order = 'CWUBRG';
  pips.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `${generic ? `{${generic}}` : ''}${pips.map(p => `{${p}}`).join('')}` || '{0}';
}

/** The cost so far, as parts: printed (or the alternative cost chosen instead) and each additional cost agreed to. */
export function costParts(casting) {
  if (!casting) return [];
  const base = casting.alt ? { label: casting.alt.label, cost: casting.alt.cost } : casting.printed ?? casting.cost
    ? { label: casting.zone === 'command_zone' ? 'mana cost with commander tax' : 'printed', cost: casting.printed ?? casting.cost } : null;
  return [...(base ? [base] : []), ...(casting.additions ?? [])];
}

export function totalCost(casting, extra = []) {
  const parts = [...costParts(casting), ...extra];
  return parts.length ? addCosts(...parts.map(part => part.cost)) : null;
}

export function partsText(parts) {
  if (!parts.length) return '';
  if (parts.length === 1) return `${parts[0].cost} ${parts[0].label}`;
  const counted = [];
  for (const part of parts) {
    const same = counted.find(c => c.label === part.label && c.cost === part.cost);
    if (same) same.times += 1; else counted.push({ ...part, times: 1 });
  }
  return counted.map(p => `${p.cost}${p.times > 1 ? ` ×${p.times}` : ''} ${p.label}`).join(' + ');
}

/**
 * An additional or optional cost XMage asks about while a spell is being put together: "Pay Kicker {G} ?",
 * "Pay Multikicker {1}{G} ?" (asked again after each yes), "Pay Buyback {3} ?", "Pay Entwine {2} ?". A plain
 * "Pay {B} and draw a card?" is a payment for an effect, not part of the spell's cost, and is left to optionalPayment.
 */
export function additionalCostAsk(p, casting) {
  if (!casting || p?.response_type !== 'boolean') return null;
  const m = /^Pay ([A-Z][A-Za-z' -]*?) ((?:\{[^}]+\})+)\s*\?\s*$/u.exec(String(p.message ?? '').trim());
  if (!m) return null;
  return { label: m[1].trim().toLowerCase(), cost: m[2] };
}

/**
 * "Choose a creature type" (environment 83). Game 2026-12-24_01-09-18: Secluded Courtyard asked, the bridge offered
 * Elemental and Drone (its deck filter dropped the types XMage labels "(me)", fixed on the bridge the same day), and
 * Steve picked Drone because "a Drone provides a body". Naming a type makes no creature; it decides what the source's
 * restricted mana (or other chosen-type text) applies to. The lines say what the source does with the type and count
 * the creature types in his deck, so he can name the one most of his creature spells share.
 */
export function creatureTypeLines(p, deckList = null) {
  if (!/^Choose a creature type\b/iu.test(String(p?.message ?? ''))) return null;
  const me = (p.board ?? []).find(pl => pl.is_you);
  const pending = [...(me?.battlefield ?? []), ...(p.stack ?? [])].find(card =>
    (card.rules ?? []).some(rule => /choose a creature type/iu.test(rule)) && !(card.rules ?? []).some(rule => /^Chosen type:/iu.test(rule)));
  const source = pending ?? null;
  const lines = [];
  const uses = (source?.rules ?? catalogCard(source?.name)?.text?.split('\n') ?? [])
    .filter(rule => /chosen type/iu.test(rule) && !/^Chosen type:/iu.test(rule));
  if (source) lines.push(`This names the chosen type for ${source.id ?? ''} ${source.name}`.replace(/\s+/gu, ' ').trim() + '.');
  for (const rule of uses) lines.push(`  ${String(rule).replaceAll('{this}', source?.name ?? 'it')}`);
  lines.push('Naming a type creates no creature. It only decides which creature spells that text applies to.');
  const counts = new Map();
  for (const entry of deckList?.cards ?? []) {
    const card = catalogCard(entry.name);
    const line = String(card?.type ?? '').split(' // ')[0];
    if (!/\bCreature\b/u.test(line)) continue;
    for (const sub of (line.split(/\s+—\s+/u)[1] ?? '').split(/\s+/u).filter(Boolean)) {
      const row = counts.get(sub) ?? { copies: 0, names: [] };
      row.copies += Number(entry.count) || 1;
      row.names.push(card.name);
      counts.set(sub, row);
    }
  }
  const ranked = [...counts].sort((a, b) => b[1].copies - a[1].copies).slice(0, 6);
  if (ranked.length) {
    lines.push(`Creature types in your deck, by creature cards: ${ranked.map(([type, row]) =>
      `${type} ${row.copies} (${row.names.slice(0, 3).join(', ')}${row.names.length > 3 ? ', …' : ''})`).join('; ')}.`);
  }
  const offered = (p.choices ?? []).map(c => String(c.description ?? '').replace(/\s*\(.*\)$/u, ''));
  const missing = ranked.map(([type]) => type).filter(type => !offered.includes(type));
  if (missing.length) lines.push(`Not in the list but yours to name: ${missing.join(', ')}. Answer with {"text": "${missing[0]}"} (any creature type works).`);
  return lines;
}
