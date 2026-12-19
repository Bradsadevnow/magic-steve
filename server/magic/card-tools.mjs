// Steve's card and rules tools for the chat (2026-12-13, D-023): look up a rule, a keyword or a glossary term, and search
// the card catalog. Both read local files built by scripts/build-rules.mjs and scripts/build-catalog.mjs; nothing is
// fetched at chat time and nothing is written.
import { FORMATS, loadCatalog } from './catalog.mjs';
import { formatName, poolSearch } from './card-pool.mjs';
import { loadRules, lookupRule } from './rules.mjs';

const SHOWN = 8;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A card as the chat card draws it and Steve reads it. */
const brief = c => ({
  name: c.name, oracle_id: c.oracle_id ?? null, cost: c.cost, mv: c.mv, identity: c.identity, type: c.type, text: c.text, ...(c.pt ? { pt: c.pt } : {}),
  ...(c.loyalty ? { loyalty: c.loyalty } : {}), legal: c.legal, commander: c.commander, xmage: c.xmage, art: c.art ?? null,
  ...(c.edhrec_rank ? { edhrec_rank: c.edhrec_rank } : {}),
});

export function rulesLookup({ query } = {}, { load = loadRules } = {}) {
  const data = load();
  if (!data) return { source: 'rules', query, missing: true };
  const found = lookupRule(data, query, { limit: 8 });
  return { source: 'rules', query, effective: data.effective, found };
}

/**
 * Search the card pool (card-pool.mjs): cards XMage implements, in a format when one is named. With `deck` (the
 * Workshop's open deck: { format, commander }) the deck's format wins and a commander's identity bounds the colors.
 */
export function cardSearch({ query = '', colors = null, type = null, format = null, mv = null, commander = null } = {}, { load = loadCatalog, deck = null } = {}) {
  const data = load();
  if (!data) return { source: 'cards', missing: true, query };
  const asked = String(format || '').toLowerCase();
  const fmt = deck?.format ?? (FORMATS.includes(asked) ? asked : null);
  const maxMv = mv != null && mv !== '' && Number.isFinite(Number(mv)) ? Number(mv) : null;
  const wantsCommander = commander === true || commander === 'yes';
  const found = poolSearch(data, { query, colors, type, format: fmt, maxMv, canCommand: wantsCommander,
    commander: deck?.commander ?? null, limit: SHOWN });
  return { source: 'cards', query: query || null, colors: colors || null, type: type || null, format: fmt, mv: maxMv, commander: wantsCommander,
    pool: found.pool, total: found.total, cards: found.cards.map(brief) };
}

/** The result as Steve reads it. */
export function cardResultText(fetched) {
  if (fetched.source === 'rules') {
    if (fetched.missing) return 'TOOL RESULT (rules_lookup): the rules aren\'t built on this machine yet (node scripts/build-rules.mjs). Answer from what you know, and say you couldn\'t check.';
    if (!fetched.found) return `TOOL RESULT (rules_lookup): nothing in the Comprehensive Rules matches "${fetched.query}". Try a keyword (e.g. ward), a term (e.g. any target) or a rule number (e.g. 702.6).`;
    return `TOOL RESULT (rules_lookup) — the Comprehensive Rules (effective ${fetched.effective}), ${fetched.found.title}:\n${fetched.found.lines.map(l => clip(l, 600)).join('\n')}`;
  }
  if (fetched.source === 'cards') {
    if (fetched.missing) return 'TOOL RESULT (search_cards): the card catalog isn\'t built on this machine yet (node scripts/build-catalog.mjs). Say so.';
    const asked = [fetched.query && `"${fetched.query}"`, fetched.colors && `colors ${fetched.colors}`, fetched.type, fetched.format && formatName(fetched.format), fetched.mv != null && `mana value ≤ ${fetched.mv}`, fetched.commander && 'can be a commander'].filter(Boolean).join(', ') || 'anything';
    const pool = fetched.pool?.identity ? ` (inside ${fetched.pool.commander}'s color identity ${fetched.pool.identity})` : '';
    if (!fetched.cards.length) return `TOOL RESULT (search_cards): no card XMage can play matches ${asked}${pool}. Try fewer or different words.`;
    const lines = fetched.cards.map(c => `- ${c.name} ${c.cost || ''} · ${c.type}${c.pt ? ` ${c.pt}` : ''} · ${clip(c.text.replace(/\n/gu, ' / '), 220)}`);
    return `TOOL RESULT (search_cards) for ${asked}${pool} — ${fetched.total} cards XMage can play match; the top ${fetched.cards.length} (most-played first), shown to the user as cards:\n${lines.join('\n')}`;
  }
  return '';
}
