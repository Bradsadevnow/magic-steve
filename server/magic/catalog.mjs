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
    xmage: xmage ? (xmage.has(raw.name) || xmage.has(front)) : null,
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
  cache = { file, data };
  return data;
}
export function clearCatalogCache() { cache = null; }

export function cardByName(data, name) {
  return data?.byName?.get(String(name || '').trim().toLowerCase()) ?? null;
}

const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9+/]+/gu, ' ').trim().split(' ').filter(Boolean);
const colorSet = s => [...new Set(String(s || '').toUpperCase().replace(/[^WUBRGC]/gu, ''))];

/**
 * Search the catalog. Every query word must hit the card's name, type, text, keywords or tags (the name counts most).
 * colors: the deck's colours. A card fits when its colour identity is inside them (colourless always fits), the way a
 * Commander deck's colours work; it reads right for 60-card decks too.
 * Sorted by match, then Commander popularity (EDHREC rank), then name.
 */
export function searchCards(data, { query = '', colors = null, type = null, format = null, maxMv = null, commander = null, xmageOnly = true, limit = 12 } = {}) {
  if (!data) return { cards: [], total: 0 };
  const terms = words(query);
  const typeTerms = words(type);
  const deck = colorSet(colors).filter(c => c !== 'C');
  const out = [];
  for (const c of data.cards) {
    // Unknown support (a catalog built without XMage's list) is not support (2026-12-19, card-pool.mjs).
    if (xmageOnly && c.xmage !== true) continue;
    if (format && !c.legal.includes(format)) continue;
    if (commander === true && !c.commander) continue;
    if (maxMv != null && c.mv > maxMv) continue;
    if (colors && ![...c.identity].every(x => deck.includes(x))) continue;
    const typeLine = c.type.toLowerCase();
    if (typeTerms.length && !typeTerms.every(t => typeLine.includes(t))) continue;
    let score = 0;
    if (terms.length) {
      const name = c.name.toLowerCase();
      const text = `${c.text} ${c.keywords.join(' ')}`.toLowerCase();
      const tags = c.tags.join(' | ').toLowerCase().replaceAll('-', ' ');
      let ok = true;
      for (const t of terms) {
        if (name.includes(t)) score += 4;
        else if (typeLine.includes(t)) score += 3;
        else if (tags.includes(t)) score += 2;
        else if (text.includes(t)) score += 1;
        else { ok = false; break; }
      }
      if (!ok) continue;
    }
    out.push({ c, score });
  }
  out.sort((a, b) => b.score - a.score || (a.c.edhrec_rank ?? 1e9) - (b.c.edhrec_rank ?? 1e9) || a.c.name.localeCompare(b.c.name));
  return { cards: out.slice(0, limit).map(x => x.c), total: out.length };
}
