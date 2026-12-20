/**
 * Deck intelligence layer (v1): authoritative, query-on-demand access to the piloted decklist with
 * observability-safe zone accounting and strict separation of authoritative facts vs. derived tags.
 *
 * Kept strictly separate from persistent deck memory:
 *   - Authoritative:    card identity, deck membership count, Oracle rules text
 *   - Runtime-grounded: visible zone accounting, remaining_in_library (or 'unknown' + grounded bounds)
 *   - Derived:          function tags (never strategic relevance; the planner judges usefulness)
 */

import { cardByName, loadCatalog } from './catalog.mjs';

const norm = (s) => String(s ?? '').trim().toLowerCase();
const plain = (s) => String(s ?? '').replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim();
const isTokenOrCopy = (c) => Boolean(c?.is_token || c?.is_copy || /\btoken\b/iu.test(String(c?.name ?? '')));
const isFaceDown = (c) => {
  if (!c || typeof c !== 'object') return false;
  if (c.face_down === true || c.faceDown === true || c.hidden === true) return true;
  const n = norm(c.name);
  return !n || n === 'face-down' || n === 'face down' || n === 'unknown card' || n === 'hidden';
};

// Lightweight derived function tags from authoritative Oracle text.
const FUNCTION_PATTERNS = [
  ['land_recursion', /play lands? from your graveyard|return (?:target |a |up to \w+ )?land cards? from your graveyard|land cards? from (?:a|your) graveyard onto the battlefield/iu],
  ['sacrifice_outlet', /sacrifice (?:a|an|another|one or more) (?:land|creature|artifact|permanent)/iu],
  ['land_payoff', /\blandfall\b|whenever (?:a land you control enters|you sacrifice a land)/iu],
  ['tutor', /search your library for (?:a|an|up to)/iu],
  ['ramp', /search your library for .*land|play an additional land|add \{/iu],
  ['card_draw', /\bdraw (?:a|two|three|four|\d+|x) cards?/iu],
  ['removal', /\b(?:destroy|exile) target (?:creature|nonland|artifact|enchantment|permanent|planeswalker)/iu],
  ['board_wipe', /\bdestroy all\b|\bexile all\b/iu],
  ['recursion', /from your graveyard to (?:your hand|the battlefield)/iu],
  ['protection', /\bhexproof\b|\bindestructible\b|\bward\b|\bshroud\b/iu],
];

export function deriveFunctionTags(oracleText = '') {
  const text = plain(oracleText);
  if (!text) return [];
  const tags = [];
  for (const [tag, re] of FUNCTION_PATTERNS) {
    if (re.test(text)) tags.push(tag);
  }
  return tags;
}

/**
 * Normalize a Workshop draft / card list into an authoritative map of starting-deck entries.
 * Supports `{ commander, mainboard/cards/main }` or an array of `{ name, count }`.
 */
export function buildDeckEntries(deck, catalog = null) {
  const data = catalog ?? loadCatalog();
  const counts = new Map();
  const add = (name, count = 1, isCommander = false) => {
    const clean = String(name ?? '').trim();
    if (!clean) return;
    const key = norm(clean);
    const prev = counts.get(key) ?? { name: clean, count: 0, commander: false };
    prev.count += Math.max(0, Number(count) || 0);
    if (isCommander) prev.commander = true;
    counts.set(key, prev);
  };

  if (Array.isArray(deck)) {
    for (const item of deck) add(item?.name ?? item, item?.count ?? item?.qty ?? 1, Boolean(item?.commander));
  } else if (deck && typeof deck === 'object') {
    const cmdr = deck.commander ?? deck.commanders;
    if (typeof cmdr === 'string') add(cmdr, 1, true);
    else if (Array.isArray(cmdr)) for (const c of cmdr) add(typeof c === 'string' ? c : c?.name, 1, true);
    const list = deck.mainboard ?? deck.cards ?? deck.main ?? [];
    for (const item of list) {
      if (typeof item === 'string') add(item, 1);
      else add(item?.name, item?.count ?? item?.qty ?? 1, Boolean(item?.commander));
    }
  }

  return [...counts.values()].map((entry) => {
    const card = data ? cardByName(data, entry.name) : null;
    const oracleText = plain(card?.text ?? '');
    return {
      authoritative: {
        name: card?.name ?? entry.name,
        mana_cost: card?.cost ?? card?.mana_cost ?? '',
        type_line: card?.type ?? '',
        oracle_text: oracleText,
        in_deck: entry.count,
        ...(entry.commander && { is_commander: true }),
      },
      derived: {
        function_tags: deriveFunctionTags(oracleText),
      },
    };
  });
}

/**
 * Observability-safe zone accounting for a single starting-deck card against the visible board.
 * Never leaks hidden library order or face-down card identities.
 */
export function accountCardZones(cardName, inDeck, board = [], { hand = [], stack = [] } = {}) {
  const target = norm(cardName);
  const notes = [];
  const visibleZones = {};
  let confirmed = 0;
  let ambiguousOwner = 0;
  let unobservableExile = 0;

  const bump = (zone) => {
    visibleZones[zone] = (visibleZones[zone] ?? 0) + 1;
  };

  const you = Array.isArray(board) ? board.find((s) => s?.is_you) : null;
  const yourName = norm(you?.name ?? '');

  const checkCard = (c, zoneLabel, { assumeYours = false } = {}) => {
    if (!c || typeof c !== 'object') {
      if (typeof c === 'string' && norm(c) === target && assumeYours) {
        bump(zoneLabel);
        confirmed += 1;
      }
      return;
    }
    if (isTokenOrCopy(c)) return;
    if (zoneLabel.includes('exile') && isFaceDown(c)) {
      unobservableExile += 1;
      return;
    }
    if (norm(c.name) !== target) return;

    const hasOwner = c.owner != null && String(c.owner).trim() !== '';
    const ownedByYou = hasOwner ? norm(c.owner) === yourName : null;

    if (ownedByYou === false) return; // Clearly belongs to an opponent.
    if (ownedByYou === true || assumeYours) {
      bump(zoneLabel);
      confirmed += 1;
    } else {
      // Opponent-side visible card with same name and missing owner field: cannot prove ownership.
      ambiguousOwner += 1;
    }
  };

  if (you) {
    for (const c of you.battlefield ?? []) checkCard(c, 'your_battlefield', { assumeYours: true });
    for (const c of you.graveyard ?? []) checkCard(c, 'your_graveyard', { assumeYours: true });
    for (const c of you.exile ?? []) checkCard(c, 'your_exile', { assumeYours: true });
    for (const c of you.command_zone ?? you.commandZone ?? []) checkCard(c, 'command_zone', { assumeYours: true });
    const yourHand = Array.isArray(you.hand_cards) ? you.hand_cards : (Array.isArray(you.hand) ? you.hand : hand);
    for (const c of yourHand ?? []) checkCard(c, 'your_hand', { assumeYours: true });
  } else {
    for (const c of hand ?? []) checkCard(c, 'your_hand', { assumeYours: true });
  }

  for (const seat of Array.isArray(board) ? board : []) {
    if (!seat || seat.is_you) continue;
    for (const c of seat.battlefield ?? []) checkCard(c, 'opponent_battlefield', { assumeYours: false });
    for (const c of seat.graveyard ?? []) checkCard(c, 'opponent_graveyard', { assumeYours: false });
    for (const c of seat.exile ?? []) checkCard(c, 'opponent_exile', { assumeYours: false });
  }

  for (const s of stack ?? []) {
    if (!s || typeof s !== 'object') continue;
    const assumeYours = s.controller ? norm(s.controller) === yourName : Boolean(s.is_yours);
    checkCard(s, 'stack', { assumeYours });
  }

  if (ambiguousOwner > 0) notes.push(`${ambiguousOwner} matching copy on opponent side without owner metadata`);
  if (unobservableExile > 0) notes.push(`${unobservableExile} face-down/unobservable exiled card(s) could include this card`);

  const outsideDeck = confirmed > inDeck;
  if (outsideDeck) notes.push(`observed ${confirmed} copies > ${inDeck} in starting deck (possible outside-deck copy)`);

  const complete = Boolean(you) && ambiguousOwner === 0 && unobservableExile === 0 && !outsideDeck;
  const maxRemaining = Math.max(0, inDeck - confirmed);
  const minRemaining = Math.max(0, inDeck - confirmed - unobservableExile - ambiguousOwner);

  return {
    visible_zones: visibleZones,
    confirmed_visible: confirmed,
    remaining_in_library: complete ? maxRemaining : 'unknown',
    bounds: outsideDeck ? { min: 0, max: 0 } : { min: minRemaining, max: maxRemaining },
    observability: complete ? 'complete' : 'partial',
    ...(notes.length && { accounting_notes: notes }),
  };
}

// Conversational filler stripped from natural-language deck queries while preserving Magic terms and numbers.
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'at', 'by', 'from', 'into', 'about',
  'is', 'are', 'be', 'my', 'our', 'your', 'this', 'that', 'these', 'those', 'me', 'us', 'it', 'its',
  'find', 'best', 'good', 'great', 'possible', 'available', 'potential', 'show', 'list', 'give', 'look', 'up',
  'what', 'which', 'who', 'where', 'should', 'can', 'could', 'would', 'will', 'do', 'does', 'need', 'want',
  'targets', 'target', 'cards', 'card', 'pieces', 'piece', 'options', 'option', 'plan', 'plans', 'strategy',
  'overall', 'current', 'deck', 'library', 'help', 'advance', 'advances', 'support', 'supports', 'work', 'works',
]);

// Concept aliases expand broad natural-language terms into derived function tags and Oracle terms.
const CONCEPT_HINTS = [
  { re: /\baccelerat(?:e|ion|ing)?\b|\bramp\b/iu, tags: ['ramp'], terms: ['land', 'mana', 'search'] },
  { re: /\brecurs(?:e|ion|ive)\b/iu, tags: ['land_recursion', 'recursion'], terms: ['graveyard', 'return'] },
  { re: /\bsacrifice\b|\bsac\b/iu, tags: ['sacrifice_outlet', 'land_payoff'], terms: ['sacrifice'] },
  { re: /\btutor\b|\bsearch\b|\bfetch\b|\bretrieve\b/iu, tags: ['tutor'], terms: ['search'] },
  { re: /\bremoval\b|\banswer\b|\bdestroy\b|\bexile\b/iu, tags: ['removal', 'board_wipe'], terms: ['destroy', 'exile'] },
  { re: /\bdraw\b|\bcard advantage\b/iu, tags: ['card_draw'], terms: ['draw'] },
  { re: /\bstation\b|\bcharge\b|\bcreature\b/iu, tags: [], terms: ['creature', 'station', 'power', 'tap'] },
];

export function classifyQueryIntent(query, exactMatch = false) {
  if (exactMatch) return 'exact_card';
  const q = String(query ?? '');
  if (/\b(?:tutor|search|fetch|retrieve)\b|\bfind\b.*\btargets?\b/iu.test(q)) return 'tutor_target';
  if (/\b(?:synerg(?:y|ize|ies)|interact(?:s|ion)?|combo|pair(?:s|ing)?|enable(?:s|r)?|fuel|with)\b/iu.test(q)) return 'synergy';
  return 'general';
}

export function normalizeDeckQuery(query, entries = [], exactMatch = false) {
  const original = String(query ?? '').trim();
  const qLower = norm(original);
  const intent = classifyQueryIntent(original, exactMatch);

  // Detect starting-deck card names mentioned as framing context inside a natural-language query.
  const contextEntities = [];
  let residual = qLower;
  if (!exactMatch) {
    const sorted = [...entries].sort((a, b) => b.authoritative.name.length - a.authoritative.name.length);
    for (const entry of sorted) {
      const nameLower = norm(entry.authoritative.name);
      if (nameLower.length >= 4 && residual.includes(nameLower)) {
        contextEntities.push(entry.authoritative.name);
        residual = residual.replaceAll(nameLower, ' ');
      }
    }
  }

  const rawTokens = residual.split(/[^\p{L}\p{N}+/-]+/u).map((t) => t.trim()).filter(Boolean);
  const terms = [];
  const seen = new Set();
  for (const t of rawTokens) {
    const keep = /\d/u.test(t) || (t.length >= 2 && !STOP_WORDS.has(t));
    if (keep && !seen.has(t)) {
      seen.add(t);
      terms.push(t);
    }
  }

  const hintTags = new Set();
  const hintTerms = new Set();
  for (const h of CONCEPT_HINTS) {
    if (h.re.test(residual)) {
      for (const tag of h.tags) hintTags.add(tag);
      for (const term of h.terms) hintTerms.add(term);
    }
  }

  return {
    original,
    intent,
    normalized_terms: terms,
    hint_tags: [...hintTags],
    hint_terms: [...hintTerms],
    context_entities: contextEntities,
  };
}

function scoreEntry(entry, info, zoneInfo) {
  const name = norm(entry.authoritative.name);
  const type = norm(entry.authoritative.type_line);
  const oracle = norm(entry.authoritative.oracle_text);
  const tags = entry.derived.function_tags.map(norm);
  const isContextEntity = info.context_entities.some((n) => norm(n) === name);

  let score = 0;
  const matchedTerms = [];
  const matchedTags = [];

  for (const tag of info.hint_tags) {
    if (tags.includes(tag)) {
      score += 10;
      matchedTags.push(tag);
    }
  }

  for (const t of info.normalized_terms) {
    let hit = false;
    if (name.includes(t) && !isContextEntity) { score += 7; hit = true; }
    if (tags.some((tag) => tag.includes(t))) {
      score += 6;
      hit = true;
      for (const tag of tags) if (tag.includes(t) && !matchedTags.includes(tag)) matchedTags.push(tag);
    }
    if (type.includes(t)) { score += 5; hit = true; }
    if (oracle.includes(t)) { score += 4; hit = true; }
    if (hit) matchedTerms.push(t);
  }

  for (const t of info.hint_terms) {
    if (info.normalized_terms.includes(t)) continue;
    if (type.includes(t)) { score += 2; matchedTerms.push(`hint:${t}`); }
    else if (oracle.includes(t)) { score += 1; matchedTerms.push(`hint:${t}`); }
  }

  let libraryAdjustment = 0;
  if (info.intent === 'tutor_target' && score > 0) {
    if (zoneInfo.remaining_in_library === 'unknown') {
      libraryAdjustment = zoneInfo.bounds.max > 0 ? 3 : -8;
    } else if (zoneInfo.remaining_in_library > 0) {
      libraryAdjustment = 5;
    } else {
      libraryAdjustment = -10;
    }
    score += libraryAdjustment;
  }

  return {
    score,
    provenance: {
      intent: info.intent,
      matched_terms: matchedTerms,
      matched_tags: matchedTags,
      context_entity: isContextEntity,
      library_adjustment: libraryAdjustment,
      score,
    },
  };
}

/** Format a compact, classification-explicit line for the planning prompt. */
export function formatDeckHit(hit, { fullOracle = false } = {}) {
  const a = hit.authoritative;
  const r = hit.runtime_grounded;
  const zones = Object.entries(r.visible_zones).map(([z, n]) => `${n} ${z.replaceAll('_', ' ')}`).join(', ');
  const remText = r.remaining_in_library === 'unknown'
    ? `unknown remaining in library (bounds ${r.bounds.min}-${r.bounds.max}; ${r.accounting_notes?.join('; ') ?? 'partial observability'})`
    : `${r.remaining_in_library}/${a.in_deck} remaining in library`;
  const tagText = hit.derived.function_tags.length ? ` [derived tags: ${hit.derived.function_tags.join(', ')}]` : '';
  const text = fullOracle ? a.oracle_text : a.oracle_text.slice(0, 180) + (a.oracle_text.length > 180 ? '…' : '');
  return `- ${a.name}${a.mana_cost ? ` ${a.mana_cost}` : ''} (${a.type_line || 'unknown type'}) — ${remText}${zones ? ` [${zones}]` : ''}${tagText}\n  Oracle (authoritative): ${text || 'no rules text'}`;
}

/**
 * Create a deck intelligence query handler with provenance tracking.
 * Intended for `createInvestigationService({ searchDeck })`.
 */
export function createDeckIntel({
  deck = null,
  deckId = null,
  deckRevision = null,
  catalog = null,
  getState = () => ({ board: [], hand: [], stack: [] }),
  limit = 6,
} = {}) {
  const entries = buildDeckEntries(deck, catalog);
  let seq = 0;

  return function searchDeck(query, meta = {}) {
    const cleanQuery = String(query ?? '').trim();
    const resultId = `deck-q${++seq}`;
    const state = getState() ?? {};
    const exact = entries.find((e) => norm(e.authoritative.name) === norm(cleanQuery));
    const queryInfo = normalizeDeckQuery(cleanQuery, entries, Boolean(exact));
    const scored = exact
      ? [{
        entry: exact,
        zoneInfo: accountCardZones(exact.authoritative.name, exact.authoritative.in_deck, state.board, { hand: state.hand, stack: state.stack }),
        score: 100,
        provenance: { intent: 'exact_card', matched_terms: [norm(exact.authoritative.name)], matched_tags: [], context_entity: false, library_adjustment: 0, score: 100 },
      }]
      : entries
        .map((entry) => {
          const zoneInfo = accountCardZones(entry.authoritative.name, entry.authoritative.in_deck, state.board, { hand: state.hand, stack: state.stack });
          const { score, provenance } = scoreEntry(entry, queryInfo, zoneInfo);
          return { entry, zoneInfo, score, provenance };
        })
        .filter((x) => x.score > 0 && !x.provenance.context_entity)
        .sort((a, b) => b.score - a.score || a.entry.authoritative.name.localeCompare(b.entry.authoritative.name))
        .slice(0, limit);

    // Preserve visibility: if a tutor/synergy query matched only context entities, fall back to including them clearly tagged.
    const finalScored = scored.length || exact
      ? scored
      : entries
        .filter((e) => queryInfo.context_entities.some((n) => norm(n) === norm(e.authoritative.name)))
        .slice(0, limit)
        .map((entry) => ({
          entry,
          zoneInfo: accountCardZones(entry.authoritative.name, entry.authoritative.in_deck, state.board, { hand: state.hand, stack: state.stack }),
          score: 1,
          provenance: { intent: queryInfo.intent, matched_terms: [], matched_tags: [], context_entity: true, library_adjustment: 0, score: 1 },
        }));

    const results = finalScored.map(({ entry, zoneInfo, score, provenance }) => ({
      authoritative: entry.authoritative,
      runtime_grounded: zoneInfo,
      derived: entry.derived,
      match_score: score,
      ranking_provenance: provenance,
    }));

    const fullOracle = Boolean(exact);
    const header = results.length
      ? `Deck lookup ${resultId} [intent: ${queryInfo.intent}${queryInfo.context_entities.length ? `; context: ${queryInfo.context_entities.join(', ')}` : ''}] (authoritative decklist; derived tags are classifications only, not strategic relevance):`
      : `Deck lookup ${resultId} [intent: ${queryInfo.intent}]: no cards in your starting deck matched "${cleanQuery}".`;

    return {
      ok: true,
      result_id: resultId,
      deck_id: deckId,
      deck_revision: deckRevision,
      planning_call: meta.planningCall ?? null,
      query_normalization: queryInfo,
      results,
      rankings: results.map((r, idx) => ({ id: r.authoritative.name, rank: idx + 1, score: r.match_score, provenance: r.ranking_provenance })),
      source_ids: results.map((r) => `deck:${r.authoritative.name}`),
      injected_text: [header, ...results.map((r) => formatDeckHit(r, { fullOracle }))].join('\n'),
    };
  };
}
