// The card catalog (2026-12-13): every Magic card once, from Scryfall's Oracle Cards file, slimmed to what deck work
// needs, with three things added: whether XMage can play it, whether it can be a commander, and Scryfall Tagger's
// function tags (each with its parent tags, so "removal" finds spot removal and sweepers). Built by
// scripts/build-catalog.mjs into data/cards/catalog.json (kept out of Git), loaded once, searched in memory.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const catalogFile = () => process.env.STEVE_CATALOG_FILE?.trim() || path.join(ROOT, 'data', 'cards', 'catalog.json');

export const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'commander', 'brawl'];
const NOT_CARDS = new Set(['token', 'double_faced_token', 'emblem', 'art_series', 'planar', 'scheme', 'vanguard', 'reversible_card']);
// Tagger tags about a card's name or printing, not what it does.
const TRIVIA = /^(cycle-|alliteration$|punny name$|single english word name$|namesake|unique type line$|potentially black border$|type errata$|type addition |group slug$|title contains|card names$|art-|flavor)/u;
const COLOR_ORDER = 'WUBRG';

const faceText = (raw, key) => raw[key] ?? (raw.card_faces || []).map(f => f[key]).filter(Boolean).join(' // ');
const sortColors = cs => [...new Set(cs || [])].sort((a, b) => COLOR_ORDER.indexOf(a) - COLOR_ORDER.indexOf(b)).join('');

/** Can it lead a Commander deck? Legendary creatures, and cards that say so themselves. */
function canCommand(raw, typeLine, text) {
  if (raw.legalities?.commander === 'banned' && !/can be your commander/iu.test(text)) return false;
  const front = (typeLine.split(' // ')[0] || '');
  return (/\bLegendary\b/u.test(front) && /\bCreature\b/u.test(front)) || /can be your commander/iu.test(text);
}

/** A name as XMage writes it: no accents, so Scryfall's Séance Board is its Seance Board. */
export const plainName = name => String(name ?? '').normalize('NFD').replace(/\p{M}/gu, '');
/** Whether XMage's own card names include this one. */
export const playable = (names, name) => [name, name.split(' // ')[0]].some(n => names.has(n) || names.has(plainName(n)));

/** One Scryfall card → one catalog entry, or null for tokens, emblems and the like. */
export function slimCard(raw, { xmage = null, tags = null } = {}) {
  if (!raw || NOT_CARDS.has(raw.layout) || raw.set_type === 'token' || raw.set_type === 'memorabilia') return null;
  const typeLine = faceText(raw, 'type_line') || '';
  const text = faceText(raw, 'oracle_text') || '';
  const front = raw.name.split(' // ')[0];
  const art = raw.image_uris?.art_crop ?? raw.card_faces?.[0]?.image_uris?.art_crop ?? null;
  const legal = FORMATS.filter(f => raw.legalities?.[f] === 'legal' || raw.legalities?.[f] === 'restricted');
  return {
    name: raw.name,
    ...(front !== raw.name ? { front } : {}),
    oracle_id: raw.oracle_id,
    cost: faceText(raw, 'mana_cost') || '',
    mv: raw.cmc ?? 0,
    colors: sortColors(raw.colors ?? (raw.card_faces || []).flatMap(f => f.colors || [])),
    identity: sortColors(raw.color_identity),
    type: typeLine,
    text,
    keywords: raw.keywords || [],
    ...(raw.power != null || raw.card_faces?.[0]?.power != null ? { pt: `${raw.power ?? raw.card_faces[0].power}/${raw.toughness ?? raw.card_faces[0].toughness}` } : {}),
    ...(raw.loyalty ?? raw.card_faces?.[0]?.loyalty ? { loyalty: raw.loyalty ?? raw.card_faces[0].loyalty } : {}),
    rarity: raw.rarity,
    legal,
    ...(raw.edhrec_rank ? { edhrec_rank: raw.edhrec_rank } : {}),
    ...(art ? { art } : {}),
    xmage: xmage ? playable(xmage, raw.name) : null,
    commander: canCommand(raw, typeLine, text),
    tags: tags?.get(raw.oracle_id) ?? [],
  };
}

/** Tagger's tag file → Map(oracle_id → [tag labels, parents included]), trivia left out. */
export function tagIndex(tagRows) {
  const byId = new Map(tagRows.map(t => [t.id, t]));
  const ancestors = new Map();
  const up = (t, seen = new Set()) => {
    if (ancestors.has(t.id)) return ancestors.get(t.id);
    const out = [];
    for (const p of t.parent_ids || []) {
      const parent = byId.get(p);
      if (!parent || seen.has(p)) continue;
      seen.add(p);
      out.push(parent.label, ...up(parent, seen));
    }
    ancestors.set(t.id, out);
    return out;
  };
  const index = new Map();
  for (const t of tagRows) {
    if (t.type && t.type !== 'oracle') continue;
    if (TRIVIA.test(t.label)) continue;
    const labels = [t.label, ...up(t)].filter(l => !TRIVIA.test(l));
    for (const { oracle_id } of t.taggings || []) {
      if (!index.has(oracle_id)) index.set(oracle_id, new Set());
      for (const l of labels) index.get(oracle_id).add(l);
    }
  }
  return new Map([...index].map(([k, v]) => [k, [...v].sort()]));
}

let cache = null;
/** The built catalog, or null when scripts/build-catalog.mjs hasn't been run. */
export function loadCatalog(file = catalogFile()) {
  if (cache?.file === file) return cache.data;
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.byName = new Map();
  for (const c of data.cards) {
    data.byName.set(c.name.toLowerCase(), c);
    if (c.front && !data.byName.has(c.front.toLowerCase())) data.byName.set(c.front.toLowerCase(), c);
  }
  // The table says Seance Board, and people type it that way.
  for (const c of data.cards) { const plain = plainName(c.name).toLowerCase(); if (!data.byName.has(plain)) data.byName.set(plain, c); }
  cache = { file, data };
  return data;
}
export function clearCatalogCache() { cache = null; }

export function cardByName(data, name) {
  return data?.byName?.get(String(name || '').trim().toLowerCase()) ?? null;
}

const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9+/]+/gu, ' ').trim().split(' ').filter(Boolean);
const colorSet = s => [...new Set(String(s || '').toUpperCase().replace(/[^WUBRGC]/gu, ''))];
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// What a card does, by Scryfall Tagger's function tags (2026-12-19, Brad: "research cards by what they accomplish, not
// merely what they're called"). Each phrase is taken out of the query whole, so "board wipe" is one concept, and it
// matches a card carrying any of its tags. Longer phrases come first ("spot removal" before "removal"). A query that is
// itself a tag ("removal-artifact") works too. Text is only a fallback when no tag fits.
export const FUNCTION_TAGS = [
  // "Sac fodder" is a creature worth sacrificing: one that leaves value when it dies or comes back (Gemma searched
  // "sac_fodder" on 2026-12-19 and found only Catapult Fodder, by its name).
  [/\bsac(?:rifice)?[\s_-]*fodder\b|\bfodder\b/u, ['death trigger-self', 'leaves body behind', 'recursion-self', 'multiple bodies']],
  [/\bburn\b|\bdirect damage\b/u, ['burn']],
  [/\bmana acceleration\b|\bmana ramp\b|\bramp\b/u, ['ramp', 'mana dork', 'mana rock', 'land ramp']],
  [/\bmana dorks?\b/u, ['mana dork']],
  [/\bmana rocks?\b/u, ['mana rock']],
  [/\bboard ?wipes?\b|\bwraths?\b|\bsweepers?\b|\bmass removal\b/u, ['sweeper']],
  [/\bgraveyard hate\b|\bgraveyard removal\b|\bgy hate\b/u, ['hate-graveyard']],
  [/\bprotection\b/u, ['protection', 'protects-self', 'protects-creature', 'protects-all', 'gives hexproof', 'gives indestructible', 'counterspell']],
  [/\bspot removal\b/u, ['spot removal']],
  [/\bcreature removal\b/u, ['removal-creature']],
  [/\bartifact removal\b/u, ['removal-artifact']],
  [/\benchantment removal\b/u, ['removal-enchantment']],
  [/\bremoval\b/u, ['removal']],
  [/\bcard draw\b|\bcard advantage\b|\bdraw\b/u, ['draw', 'card advantage']],
  [/\bcounterspells?\b/u, ['counterspell']],
  [/\btutors?\b/u, ['tutor']],
  [/\breanimat(?:e|ion|or)\b/u, ['reanimate']],
  [/\bblink\b|\bflicker\b/u, ['flicker']],
  [/\bself[- ]mill\b/u, ['mill-self']],
  [/\blife ?gain\b/u, ['lifegain']],
  [/\bsacrifice outlets?\b|\bsac outlets?\b/u, ['sacrifice outlet']],
  [/\bcantrips?\b/u, ['cantrip']],
  [/\brecursion\b/u, ['recursion']],
];

// Words that say how Steve feels about a card, not what it is. "cheap" belongs in mv, not the text.
const FILLER = new Set(['a', 'an', 'the', 'some', 'any', 'for', 'with', 'that', 'cheap', 'good', 'great', 'best', 'efficient', 'card', 'cards', 'spell', 'spells']);

/** A query split into function concepts (matched by tags) and the words left over. */
export function readQuery(data, query) {
  let rest = String(query || '').toLowerCase().trim();
  const concepts = [];
  data.tagSet ??= new Set((data.cards ?? []).flatMap(c => c.tags ?? []));
  if (rest && data.tagSet.has(rest)) return { concepts: [{ phrase: rest, tags: [rest] }], terms: [] };
  // "1-drop", "2 drops": players mean mana value, not cards named Dead Drop (Gemma searched "1-drop creature", 2026-12-19).
  let mv = null;
  const drop = /\b(\d{1,2})[- ]?drops?\b/u.exec(rest);
  if (drop) { mv = Number(drop[1]); rest = `${rest.slice(0, drop.index)} ${rest.slice(drop.index + drop[0].length)}`; }
  for (const [pattern, tags] of FUNCTION_TAGS) {
    const hit = pattern.exec(rest);
    if (!hit) continue;
    concepts.push({ phrase: hit[0], tags });
    rest = `${rest.slice(0, hit.index)} ${rest.slice(hit.index + hit[0].length)}`;
  }
  return { concepts, terms: words(rest).filter(word => !FILLER.has(word)), mv };
}

// Scores, highest first: the exact card name, a function tag, a whole word of the name, the type line, part of a tag,
// part of a name ("burn" inside "Burnished"), rules text.
const SCORE = { exact: 1000, tag: 6, nameWord: 5, type: 3, tagPart: 2, namePart: 1.5, text: 1 };

/**
 * Search the catalog. Every concept and query word must hit the card somewhere (see SCORE for how much each place
 * counts). colors: the deck's colours. A card fits when its colour identity is inside them (colourless always fits),
 * the way a Commander deck's colours work; it reads right for 60-card decks too.
 * Sorted by match, then Commander popularity (EDHREC rank), then name.
 */
// The pool browser (Workshop version 5) adds paging and filters. `pick` is the browser's color chips: a card shows when
// its color identity has any picked color, or it is colorless and C is picked; `multi` keeps cards of two or more colors. Ties break by rank, then name, then
// oracle id, so pages never repeat or skip a card.
export function searchCards(data, { query = '', colors = null, type = null, format = null, maxMv = null, commander = null, xmageOnly = true, limit = 12,
  offset = 0, rarity = null, mvMin = null, mvMax = null, pick = null, multi = false, exclude = null } = {}) {
  if (!data) return { cards: [], total: 0 };
  // An exact name ranks that card first but never hides the rest: "sacrifice" names a card called Sacrifice, and on
  // 2026-12-19 a Golgari creature search for it came back empty because only that card was kept.
  const exact = query ? cardByName(data, query) : null;
  const { concepts, terms, mv: dropMv } = readQuery(data, query);
  const typeTerms = words(type);
  const deck = colorSet(colors).filter(c => c !== 'C');
  const rarities = rarity?.length ? new Set([rarity].flat().map(r => String(r).toLowerCase())) : null;
  const picked = pick ? new Set(String(pick).toUpperCase()) : null;
  const out = [];
  for (const c of data.cards) {
    // Unknown support (a catalog built without XMage's list) is not support (2026-12-19, card-pool.mjs).
    if (xmageOnly && c.xmage !== true) continue;
    if (format && !c.legal.includes(format)) continue;
    if (commander === true && !c.commander) continue;
    if (maxMv != null && c.mv > maxMv) continue;
    if (dropMv != null && c !== exact && c.mv !== dropMv) continue;
    if (mvMin != null && !(c.mv >= mvMin)) continue;
    if (mvMax != null && !(c.mv <= mvMax)) continue;
    if (rarities && !rarities.has(c.rarity)) continue;
    if (picked && !([...c.identity].some(x => picked.has(x)) || (!c.identity && picked.has('C')))) continue;
    if (multi && c.identity.length < 2) continue;
    if (exclude && c.name === exclude) continue;
    if (colors && ![...c.identity].every(x => deck.includes(x))) continue;
    const typeLine = c.type.toLowerCase();
    if (typeTerms.length && !typeTerms.every(t => typeLine.includes(t))) continue;
    if (c === exact) { out.push({ c, score: SCORE.exact }); continue; }
    let score = 0;
    let ok = true;
    const name = c.name.toLowerCase();
    const text = `${c.text} ${c.keywords.join(' ')}`.toLowerCase();
    const cardTags = c.tags ?? [];
    for (const concept of concepts) {
      if (concept.tags.some(tag => cardTags.includes(tag))) score += SCORE.tag;
      else if (text.includes(concept.phrase)) score += SCORE.text;
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (terms.length) {
      const tags = cardTags.join(' | ').toLowerCase().replaceAll('-', ' ');
      for (const t of terms) {
        if (new RegExp(`\\b${escape(t)}\\b`, 'u').test(name)) score += SCORE.nameWord;
        else if (typeLine.includes(t)) score += SCORE.type;
        else if (tags.includes(t)) score += SCORE.tagPart;
        else if (name.includes(t)) score += SCORE.namePart;
        else if (text.includes(t)) score += SCORE.text;
        else { ok = false; break; }
      }
      if (!ok) continue;
    }
    out.push({ c, score });
  }
  out.sort((a, b) => b.score - a.score || (a.c.edhrec_rank ?? 1e9) - (b.c.edhrec_rank ?? 1e9) || a.c.name.localeCompare(b.c.name)
    || String(a.c.oracle_id ?? '').localeCompare(String(b.c.oracle_id ?? '')));
  const start = Math.max(0, Math.floor(offset) || 0);
  return { cards: out.slice(start, start + limit).map(x => x.c), total: out.length };
}
