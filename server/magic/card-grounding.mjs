// Card grounding for Brew (Workshop 9, 2026-12-20). Three layers, each with its own authority:
//   deck sheet     — which cards are in the deck, their costs and types       (catalog data)
//   verified cards — what a card does: its exact Oracle text                  (catalog Oracle text)
//   Brew discussion — synergies, roles, improvements                          (Steve's hypotheses)
// Gemma knows Magic cards from its weights and believes it: in the Eldrazi Unbound interview it called Darksteel
// Monolith (an 8-mana artifact that makes no mana) a mana engine. An instruction to look cards up didn't help, because
// he only looks up what he knows he doesn't know. So reading a card is a prerequisite the app enforces: a card named in
// Brad's message is read before Steve answers, and a reply that names a deck card he hasn't read goes back to him with
// that card's text once, to check what he said against it.
import { cardByName } from './catalog.mjs';

const BASICS = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);
const isBasic = name => BASICS.has(String(name).toLowerCase().replace(/^snow-covered\s+/u, ''));

/** Most exact card texts one deck lookup returns. */
export const DECK_LOOKUP_NAMES = 10;
/** Most verified cards carried into one Brew prompt (the most recently read first). */
export const VERIFIED_IN_PROMPT = 40;

/** The deck sheet: one line per distinct card (name, count, cost, type), basics folded into one line. No rules text. */
export function deckSheet(draft = {}, catalog) {
  const lines = [];
  const basics = [];
  const zones = [['', draft.cards ?? []], ['sideboard: ', draft.sideboard ?? []]];
  for (const [zone, cards] of zones) {
    for (const card of cards) {
      if (!zone && isBasic(card.name)) { basics.push(`${card.name} ×${card.count ?? 1}`); continue; }
      const known = catalog ? cardByName(catalog, card.name) : null;
      lines.push(zone + [`${known?.name ?? card.name}${(card.count ?? 1) > 1 ? ` ×${card.count}` : ''}`, known?.cost || (known ? 'no cost' : null),
        known?.type ?? 'not in the catalog', known?.pt || null].filter(Boolean).join(' · '));
    }
  }
  if (basics.length) lines.push('basic lands: ' + basics.join(', '));
  return lines;
}

/** One card's verified entry: exact catalog fields, never paraphrased. */
export function verifiedEntry(card, { inDeck, catalogRevision = null, at = null, turn = null } = {}) {
  return { name: card.name, cost: card.cost || '', type: card.type || '', text: card.text || '', ...(card.pt && { pt: card.pt }),
    inDeck: Boolean(inDeck), catalog_revision: catalogRevision, at, ...(turn && { turn }) };
}

export const deckCardNames = draft => deckNames(draft);

const deckNames = draft => [draft.commander, ...(draft.cards ?? []).map(c => c.name), ...(draft.sideboard ?? []).map(c => c.name)]
  .filter(Boolean).filter(name => !isBasic(name));

/** Prompt line for a verified card. */
export const verifiedLine = card => `${card.name} · ${card.cost || 'no cost'} · ${card.type}${card.pt ? ` · ${card.pt}` : ''} :: ${card.text.replace(/\n/gu, ' / ')}`;

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * Deck cards a text names: the full name, or the part before a comma when it is distinctive (5+ letters), so "Zhulodok"
 * is Zhulodok, Void Gorger. Card names inside other card names don't count twice ("Ugin" in "Ugin's Mastery").
 */
export function namedDeckCards(text, draft = {}) {
  const source = String(text || '');
  if (!source) return [];
  const found = new Map();
  const names = [...new Set(deckNames(draft))].sort((a, b) => b.length - a.length);
  let rest = source;
  for (const name of names) {
    const forms = [name, ...(name.includes(',') && name.split(',')[0].trim().length >= 5 ? [name.split(',')[0].trim()] : [])];
    for (const form of forms) {
      const pattern = new RegExp(`(?<![\\p{L}'’])${escape(form)}(?![\\p{L}])`, 'iu');
      if (pattern.test(rest)) {
        found.set(name.toLowerCase(), name);
        // A full name is taken out so a shorter name inside it isn't read as a second card.
        if (form === name) rest = rest.replace(new RegExp(escape(form), 'giu'), ' ');
        break;
      }
    }
  }
  return [...found.values()];
}

/**
 * Read cards into the deck's verified cache (deck.verified, keyed by lowercase name). A cached entry from the current
 * catalog revision is reused; anything older is read again. Returns what was read, what was already there, and what
 * the catalog doesn't have.
 */
export function readCards(deck, names, { catalog, draft = deck.draft, catalogRevision = null, at = null, turn = null } = {}) {
  deck.verified ??= {};
  const inDeck = new Set(deckNames(draft).map(name => name.toLowerCase()));
  const read = [];
  const cached = [];
  const missing = [];
  for (const raw of [...new Set((names ?? []).map(name => String(name || '').trim()).filter(Boolean))]) {
    const card = catalog ? cardByName(catalog, raw) : null;
    if (!card) { missing.push(raw); continue; }
    const key = card.name.toLowerCase();
    const held = deck.verified[key];
    if (held && held.catalog_revision === catalogRevision) {
      held.inDeck = inDeck.has(key);
      cached.push(held);
      continue;
    }
    deck.verified[key] = verifiedEntry(card, { inDeck: inDeck.has(key), catalogRevision, at, turn });
    read.push(deck.verified[key]);
  }
  return { read, cached, missing };
}

/** Verified cards for the prompt: cards in the current deck, most recently read first, plus any named this turn. */
export function verifiedForPrompt(deck, draft, { also = [], limit = VERIFIED_IN_PROMPT } = {}) {
  const inDeck = new Set(deckNames(draft).map(name => name.toLowerCase()));
  const wanted = new Set(also.map(name => String(name).toLowerCase()));
  return Object.values(deck.verified ?? {})
    .filter(card => inDeck.has(card.name.toLowerCase()) || wanted.has(card.name.toLowerCase()))
    .sort((a, b) => Number(wanted.has(b.name.toLowerCase())) - Number(wanted.has(a.name.toLowerCase())) || String(b.at ?? '').localeCompare(String(a.at ?? '')))
    .slice(0, limit);
}

/** The result of a deck lookup, as Steve reads it. */
export function deckLookupText({ read, cached, missing }) {
  const lines = [];
  if (read.length) lines.push('Exact Oracle text:', ...read.map(verifiedLine));
  if (cached.length) lines.push('Already verified (unchanged):', ...cached.map(verifiedLine));
  if (missing.length) lines.push('Not in the catalog: ' + missing.join(', ') + '. Check the spelling against the deck sheet.');
  return lines.join('\n') || 'No card names given.';
}

/** The note that sends a reply back to be checked against cards it named without reading. */
export function groundingCheckNote(cards) {
  return [
    'The Workshop checked your reply. It names these cards, and you had not read their text this conversation:',
    ...cards.map(verifiedLine),
    'Check every claim your reply makes about what these cards do (mana, cost, timing, what they affect) against this text and correct what is wrong. Keep your strategic judgments: whether a card is good, slow or worth its slot is yours to say. Brad has not seen your first draft, so write the reply as your answer to him, without apologizing for or mentioning this check. Return the full corrected answer as one JSON object in the same shape, with the same swaps and cards unless the text changes your mind.',
  ].join('\n');
}
