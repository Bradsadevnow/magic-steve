// Grounded Brew suggestions (Workshop Stage 2, 2026-12-19, Brad: "His memory can nominate a candidate. The pool
// establishes whether it is eligible."). Steve's card searches in Brew are kept as a research log that outlives the
// conversation (Clear Brew wipes turns, not research), each entry with an id like r12. A card Steve adds through Brew
// must say where he found it ("from": a research id whose results listed it, or a memory id shown to him that names
// it, or "deck" for a card already in the draft), must be one catalog card, and must pass every pool layer against the
// deck as it would be after the edit. Grounding says which card he means; only the pool says whether it may go in.
// Brad's own edits need none of this.
import { cardByName } from './catalog.mjs';
import { poolStatus } from './card-pool.mjs';

export const RESEARCH_KEPT = 500;
const SHOWN_RESEARCH = 10;

/** File one Brew card search in the deck's research log and return its entry. Mutates `deck`. */
export function recordResearch(deck, lookup, { turn, at, catalog_revision, workshop }) {
  deck.research ??= [];
  deck.researchNext = (deck.researchNext ?? deck.research.length) + 1;
  const entry = {
    id: `r${deck.researchNext}`, turn, at, workshop, catalog_revision,
    query: { query: lookup.query, colors: lookup.colors, type: lookup.type, mv: lookup.mv, commander: lookup.commander },
    pool: lookup.pool ?? null, total: lookup.total ?? 0,
    cards: (lookup.cards ?? []).map(card => ({ name: card.name, oracle_id: card.oracle_id ?? null })),
  };
  deck.research.push(entry);
  if (deck.research.length > RESEARCH_KEPT) deck.research.splice(0, deck.research.length - RESEARCH_KEPT);
  return entry;
}

/** His latest research, one line each, for the Brew prompt. */
export function researchLines(research = [], shown = SHOWN_RESEARCH) {
  return research.slice(-shown).map(entry => {
    const asked = [entry.query?.query && `"${entry.query.query}"`, entry.query?.colors && `colors ${entry.query.colors}`, entry.query?.type,
      entry.query?.mv != null && `mv ≤ ${entry.query.mv}`, entry.query?.commander && 'commanders'].filter(Boolean).join(', ') || 'anything';
    return `${entry.id} (${String(entry.at ?? '').slice(0, 10)}, ${asked}): ${entry.cards.map(card => card.name).join(', ') || 'nothing'}`;
  });
}

const sameCard = (a, b) => (a.oracle_id && b.oracle_id ? a.oracle_id === b.oracle_id : a.name.toLowerCase() === b.name.toLowerCase());
const namesCard = (text, card) => {
  const lower = String(text ?? '').toLowerCase();
  return [card.name, card.front].filter(Boolean).some(name => lower.includes(name.toLowerCase()));
};

/**
 * Check where each added card came from. Returns { ok, refusals, admitted }: `admitted` is one record per add or
 * commander edit (name, oracle_id, from), refusals say what to fix. Removes need nothing.
 */
export function checkProvenance(edits, { catalog, research = [], memories = [], draft = null, swaps = [] }) {
  const inDraft = card => [draft?.commander, ...(draft?.cards ?? []).map(entry => entry.name), ...(draft?.sideboard ?? []).map(entry => entry.name)]
    .some(name => name && cardByName(catalog, name) === card);
  const refusals = [];
  const admitted = [];
  for (const edit of edits ?? []) {
    if (!['add', 'commander'].includes(edit?.action)) continue;
    const name = String(edit.name ?? '').trim();
    const card = cardByName(catalog, name);
    if (!card) { refusals.push(`${name || 'An add'} is not one catalog card; use its exact name from your research.`); continue; }
    const listing = research.filter(entry => entry.cards.some(found => sameCard(found, card))).map(entry => entry.id);
    const hint = inDraft(card) ? ' It is already in the deck: use "from": "deck".'
      : listing.length ? ` Research that listed it: ${listing.slice(-3).join(', ')}.` : ' None of your research listed it; search for it first.';
    const from = String(edit.from ?? '').trim();
    if (!from) { refusals.push(`${card.name} needs "from": the research or memory id where you found it.${hint}`); continue; }
    if (from === 'deck') {
      if (inDraft(card)) admitted.push({ action: edit.action, name: card.name, oracle_id: card.oracle_id ?? null, from });
      else refusals.push(`${card.name} is not in the deck yet, so "from": "deck" doesn't fit.${hint}`);
    } else if (/^r\d+$/u.test(from)) {
      const entry = research.find(item => item.id === from);
      if (!entry) refusals.push(`${from} is not in this deck's research.${hint}`);
      else if (!entry.cards.some(found => sameCard(found, card))) refusals.push(`${from} didn't list ${card.name}.${hint}`);
      else admitted.push({ action: edit.action, name: card.name, oracle_id: card.oracle_id ?? null, from, research_catalog_revision: entry.catalog_revision ?? null });
    } else if (/^m\d+$/u.test(from)) {
      const memory = memories.find(item => item.id === from);
      if (!memory) refusals.push(`${from} isn't one of the memories shown to you here.${hint}`);
      else if (!namesCard(memory.fact, card)) refusals.push(`${from} doesn't name ${card.name}.${hint}`);
      else admitted.push({ action: edit.action, name: card.name, oracle_id: card.oracle_id ?? null, from });
    } else if (/^c\d+$/u.test(from)) {
      // Stage 6: a revision brings back what an earlier swap took out, citing that swap.
      const swap = swaps.find(item => item.id === from);
      if (!swap) refusals.push(`${from} is not on this deck's Considering board.${hint}`);
      else if (swap.status !== 'accepted') refusals.push(`${from} was never accepted, so it took nothing out.${hint}`);
      else if (!(swap.out ?? []).some(item => cardByName(catalog, item.name) === card)) refusals.push(`${from} didn't take ${card.name} out.${hint}`);
      else admitted.push({ action: edit.action, name: card.name, oracle_id: card.oracle_id ?? null, from });
    } else {
      refusals.push(`${card.name}'s "from" must be a research id like r12, a memory id like m96, a swap id like c3 (to bring back what it took out), or "deck".${hint}`);
    }
  }
  return { ok: !refusals.length, refusals, admitted };
}

/** After the edit: every card Steve brought in must pass all four pool layers in the deck as it now stands. */
export function checkAdmittedInPool(next, admitted, catalog) {
  const format = next.format === 'modern' ? 'modern' : 'commander';
  const refusals = [];
  for (const item of admitted) {
    const status = item.action === 'commander'
      ? poolStatus(catalog, item.name, { format, asCommander: true })
      : poolStatus(catalog, item.name, { format, commander: format === 'commander' ? next.commander || null : null,
        count: Math.max(1, [...next.cards, ...(next.sideboard ?? [])].filter(entry => entry.name === item.name).reduce((n, entry) => n + entry.count, 0)) });
    if (!status.eligible) refusals.push(`${status.name}: ${status.reason}.`);
    else item.catalog_revision = status.catalog_revision;
  }
  return refusals;
}

// Recommendations (Workshop version 4, 2026-12-19, Brad: "require sources and cite the card in the database"). A card
// Steve puts forward in Brew without editing the deck still has to be one catalog card with a source, and the Workshop
// says whether this deck could hold it. Nothing is refused (it is advice, not an edit); each card gets a verdict:
//   grounded   — its source names it and the deck's pool allows it
//   unverified — no source, or one that doesn't name it
//   ineligible — the pool refuses it for this deck (the pool's reason wins over the source's)
const BOLD = /\*\*([^*\n]{2,80})\*\*/gu;
const MAX_RECOMMENDED = 12;

/** Where a card came from, as an error string or null when the source holds. */
function sourceProblem(card, from, { research, memories, inDraft }) {
  if (!from) return 'no source given; search for it first';
  if (from === 'deck') return inDraft(card) ? null : 'it is not in the deck';
  if (/^r\d+$/u.test(from)) {
    const entry = research.find(item => item.id === from);
    if (!entry) return `${from} is not in this deck's research`;
    return entry.cards.some(found => sameCard(found, card)) ? null : `${from} didn't list it`;
  }
  if (/^m\d+$/u.test(from)) {
    const memory = memories.find(item => item.id === from);
    if (!memory) return `${from} isn't one of the memories shown to you`;
    return namesCard(memory.fact, card) ? null : `${from} doesn't name it`;
  }
  return `"${from}" is not a research id, memory id or "deck"`;
}

const cardFace = card => ({ oracle_id: card.oracle_id ?? null, cost: card.cost ?? '', type: card.type ?? '', text: card.text ?? '', art: card.art ?? null });

/**
 * Check the cards he recommended (his "cards" list), plus any card he bolded in the reply without listing. Cards
 * already in the deck that he only mentions are left alone. Returns the verdicts in his order, bolded extras last.
 */
export function checkRecommendations(listed, reply, { catalog, research = [], memories = [], draft = null }) {
  const format = draft?.format === 'modern' ? 'modern' : 'commander';
  const inDraftNames = [draft?.commander, ...(draft?.cards ?? []).map(e => e.name), ...(draft?.sideboard ?? []).map(e => e.name)].filter(Boolean);
  const inDraft = card => inDraftNames.some(name => cardByName(catalog, name) === card);
  const verdicts = [];
  const seen = new Set();
  const judge = (card, from, why, named) => {
    const pool = poolStatus(catalog, card.name, { format, commander: format === 'commander' ? draft?.commander || null : null,
      count: Math.max(1, draft?.cards?.find(e => e.name === card.name)?.count ?? 1) });
    const problem = sourceProblem(card, from, { research, memories, inDraft });
    const verdict = !pool.eligible ? 'ineligible' : problem ? 'unverified' : 'grounded';
    verdicts.push({ name: card.name, ...(from && { from }), ...(why && { why }), verdict,
      ...(verdict === 'ineligible' && { reason: pool.reason }), ...(verdict === 'unverified' && { reason: named ? 'named in your reply without a source' : problem }),
      ...cardFace(card) });
    seen.add(card.name);
  };
  for (const item of (Array.isArray(listed) ? listed : []).slice(0, MAX_RECOMMENDED)) {
    const name = String(item?.name ?? '').trim();
    const card = cardByName(catalog, name);
    if (!card) {
      if (name) verdicts.push({ name, verdict: 'unverified', reason: 'not one catalog card; use its exact name' });
      continue;
    }
    if (seen.has(card.name)) continue;
    judge(card, String(item.from ?? '').trim(), String(item.why ?? '').trim().slice(0, 240), false);
  }
  for (const [, bolded] of String(reply ?? '').matchAll(BOLD)) {
    const card = cardByName(catalog, bolded.trim());
    if (!card || seen.has(card.name) || inDraft(card) || verdicts.length >= MAX_RECOMMENDED * 2) continue;
    judge(card, '', '', true);
  }
  return verdicts;
}

/** The Workshop's note on his recommendations, for the start of his next message. */
export function recommendationNote(verdicts = []) {
  if (!verdicts.length) return '';
  const mark = v => v.verdict === 'grounded' ? `${v.name} ✓ ${v.from}`
    : v.verdict === 'ineligible' ? `${v.name} ✗ ${v.reason}` : `${v.name} ⚠ unverified (${v.reason})`;
  return `(Workshop checked the cards you recommended: ${verdicts.map(mark).join(' · ')}.)`;
}
