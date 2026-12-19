// The card pool (2026-12-19, Brad: "the browser, Steve's research tools, Workshop editor, and deck validator should
// all consume the same service"). It answers four separate questions about a card, in this order:
//   catalog  — does the card exist (data/cards/catalog.json, Scryfall's Oracle cards)?
//   xmage    — does the engine implement it (the catalog's xmage flag, from XMage's card list)?
//   format   — does the deck's format permit it?
//   deck     — do this deck's construction rules allow it (color identity, copy limits, not the commander itself)?
// A card is eligible only when all four say yes. Unknown never counts as yes: a catalog built without XMage's card list
// has xmage null, and those cards are not eligible. Whether Steve can pilot a card well is a different question and is
// not a layer here; it must never shrink the pool.
import { cardByName, searchCards } from './catalog.mjs';

/** Deck formats the Workshop builds. Steve's general card search may name any catalog format. */
export const DECK_FORMATS = ['modern', 'commander'];
export const deckFormat = format => (format === 'modern' ? 'modern' : 'commander');
const FORMAT_NAMES = { modern: 'Modern', commander: 'Commander', standard: 'Standard', pioneer: 'Pioneer', legacy: 'Legacy',
  vintage: 'Vintage', pauper: 'Pauper', brawl: 'Brawl' };
export const formatName = format => FORMAT_NAMES[format] ?? format;

/** Which catalog build answered: its build time and the Scryfall data it was built from. */
export function catalogRevision(data) {
  if (!data?.built_at) return null;
  return data.scryfall_updated ? `${data.built_at} (Scryfall ${data.scryfall_updated})` : data.built_at;
}

const COPY_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
/** How many copies a deck may hold: basics and "any number" cards are unlimited (99), printed limits win, else 4 or 1. */
export function copyLimit(card, format = 'commander') {
  if (/^Basic\s/u.test(card.type) || /a deck can have any number of cards named/iu.test(card.text)) return 99;
  const word = /a deck can have up to (\w+) cards named/iu.exec(card.text)?.[1]?.toLowerCase();
  return COPY_WORDS[word] || Number(word) || (format === 'modern' ? 4 : 1);
}

const yes = { ok: true };
const no = reason => ({ ok: false, reason });

/**
 * The four layers for one card in one deck. `commander` is the deck's commander card (or null); `count` is how many
 * copies the deck would hold. A layer after a refusal is still answered when it can be, so the browser can show all.
 */
export function cardLayers(card, { format = 'commander', commander = null, count = 1, asCommander = false } = {}) {
  if (!card) return { catalog: no('it is not in the card catalog'), xmage: no('unknown card'), format: no('unknown card'), deck: no('unknown card') };
  const xmage = card.xmage === true ? yes : card.xmage === false ? no('XMage does not implement it')
    : no('XMage support is unknown (the catalog was built without XMage\'s card list)');
  const legal = card.legal?.includes(format) ? yes : no(`it is not legal in ${formatName(format)}`);
  let deck = yes;
  if (asCommander) {
    if (!card.commander) deck = no('it cannot be a commander');
  } else if (format === 'commander' && commander) {
    if (card.name === commander.name) deck = no('it is already the commander');
    else if ([...card.identity].some(color => !commander.identity.includes(color))) deck = no(`it is outside ${commander.name}'s color identity`);
  }
  if (deck.ok && !asCommander && count > copyLimit(card, format)) deck = no(`${count} copies is over its copy limit of ${copyLimit(card, format)}`);
  return { catalog: yes, xmage, format: legal, deck };
}

/** One card's standing in a deck's pool: every layer, whether it is eligible, and the first layer that refused it. */
export function poolStatus(data, name, { format = 'commander', commander = null, count = 1, asCommander = false } = {}) {
  const card = cardByName(data, name);
  const leader = typeof commander === 'string' ? cardByName(data, commander) : commander;
  const layers = cardLayers(card, { format, commander: leader, count, asCommander });
  const refusedBy = ['catalog', 'xmage', 'format', 'deck'].find(layer => !layers[layer].ok) ?? null;
  return { name: card?.name ?? String(name ?? ''), card, eligible: !refusedBy, layers, refusedBy,
    reason: refusedBy ? layers[refusedBy].reason : null, catalog_revision: catalogRevision(data) };
}

/**
 * Search the pool a deck can draw from: cards XMage implements, legal in the format, and (for a Commander deck with a
 * commander) inside its color identity, the commander itself left out. `colors` narrows further and never widens.
 * Looking for a commander (canCommand) skips the identity, since that is a search for a new leader.
 */
export function poolSearch(data, { format = null, commander = null, query = '', colors = null, type = null, maxMv = null, canCommand = false, limit = 12,
  offset = 0, rarity = null, mvMin = null, mvMax = null, pick = null, multi = false } = {}) {
  const leader = typeof commander === 'string' ? cardByName(data, commander) : commander;
  const identity = format === 'commander' && leader && !canCommand ? (leader.identity || 'C') : null;
  const asked = colors ? String(colors).toUpperCase() : null;
  const narrowed = identity && asked ? ([...asked].filter(color => identity.includes(color)).join('') || 'C') : (asked ?? identity);
  const found = searchCards(data, { query, colors: narrowed, type, format, maxMv, commander: canCommand ? true : null, xmageOnly: true, limit, offset,
    rarity, mvMin, mvMax, pick, multi, exclude: canCommand ? null : leader?.name ?? null });
  return { cards: found.cards, total: found.total, pool: { format, commander: leader?.name ?? null, identity, catalog_revision: catalogRevision(data) } };
}

/**
 * One card as the pool browser shows it for this draft: its face, copies in each zone, its copy limit, and one state.
 * Eligibility (can this deck hold it?) is kept apart from availability (is there room for another copy?):
 *   addable — eligible, under its copy limit
 *   full — eligible, at its copy limit: still shown, so a copy can be removed or moved
 *   ineligible — the pool refuses it for this deck, with the reason
 *   commander — it is this deck's commander
 */
export function poolCard(data, draft, card, { asCommander = false } = {}) {
  const format = deckFormat(draft?.format);
  const leader = format === 'commander' && draft?.commander ? cardByName(data, draft.commander) : null;
  const count = entries => (entries ?? []).filter(entry => cardByName(data, entry.name) === card || entry.name === card.name).reduce((n, entry) => n + entry.count, 0);
  const main = count(draft?.cards), side = count(draft?.sideboard);
  const limit = copyLimit(card, format);
  const status = poolStatus(data, card.name, { format, commander: asCommander ? null : leader, count: 1, asCommander });
  const state = leader === card && !asCommander ? 'commander' : !status.eligible ? 'ineligible' : main + side >= limit ? 'full' : 'addable';
  return { name: card.name, oracle_id: card.oracle_id ?? null, cost: card.cost ?? '', mv: card.mv ?? null, type: card.type ?? '', text: card.text ?? '',
    pt: card.pt ?? null, rarity: card.rarity ?? null, identity: card.identity ?? '', art: card.art ?? null, canCommand: Boolean(card.commander),
    main, side, limit, state, ...(state === 'ineligible' && { reason: status.reason, refusedBy: status.refusedBy }) };
}
