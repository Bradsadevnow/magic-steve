import { performance } from 'node:perf_hooks';
import { cardByName, loadCatalog, searchCards } from './catalog.mjs';
import { loadRules, lookupRule } from './rules.mjs';

export const INVESTIGATION_SOURCES = Object.freeze(['oracle', 'rules', 'deck_memory', 'knowledge', 'history', 'deck']);
export const MAX_INVESTIGATION_HOPS = 2;
export const MAX_QUERIES_PER_HOP = 4;

/** Parse an investigation response `{ queries: [{ source, query }] }` if present and valid. */
export function parseInvestigationRequest(content) {
  const raw = String(content || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || !Array.isArray(parsed.queries) || !parsed.queries.length) return null;
  // Never treat a reply that also picked an action as an investigation request.
  if (parsed.choice != null || parsed.attackers != null || parsed.blockers != null || parsed.amount != null || parsed.amounts != null || Array.isArray(parsed.ops)) {
    return null;
  }
  return parsed.queries
    .slice(0, MAX_QUERIES_PER_HOP)
    .map((q) => ({
      source: String(q?.source || '').trim().toLowerCase(),
      query: String(q?.query || '').trim().slice(0, 200),
    }))
    .filter((q) => q.source && q.query);
}

/** Default local Oracle lookup (authoritative card catalog). */
export function defaultOracleLookup(query, { catalog = null } = {}) {
  const data = catalog ?? loadCatalog();
  if (!data) return { ok: false, error: 'Card catalog is not built.', results: [], source_ids: [], rankings: [] };
  const exact = cardByName(data, query);
  const hits = exact ? [exact] : searchCards(data, { query, limit: 4 }).cards || [];
  const results = hits.slice(0, 4).map((c) => ({
    name: c.name,
    mana_cost: c.cost || c.mana_cost || '',
    type: c.type || '',
    text: c.text || '',
  }));
  return {
    ok: true,
    results,
    source_ids: results.map((r) => `oracle:${r.name}`),
    rankings: results.map((r, idx) => ({ id: r.name, rank: idx + 1 })),
    injected_text: results.length
      ? results.map((r) => `${r.name}${r.mana_cost ? ` ${r.mana_cost}` : ''} (${r.type}): ${r.text || 'no rules text'}`).join('\n')
      : `No catalog entry found for "${query}".`,
  };
}

/** Default Comprehensive Rules lookup. */
export function defaultRulesLookup(query, { rulesData = null } = {}) {
  const data = rulesData ?? loadRules();
  if (!data) return { ok: false, error: 'Rules index is not built.', results: [], source_ids: [], rankings: [] };
  const found = lookupRule(data, query, { limit: 5 });
  const sections = found?.sections || [];
  return {
    ok: true,
    results: sections,
    source_ids: sections.map((s) => `rule:${s.id || s.title}`),
    rankings: sections.map((s, idx) => ({ id: s.id || s.title, rank: idx + 1, score: s.score ?? null })),
    injected_text: found?.lines?.length
      ? found.lines.slice(0, 12).join('\n')
      : `No rules section matched "${query}".`,
  };
}

/** Search only Steve-visible game history lines (never opponent hidden hands or private library). */
export function searchVisibleHistory(historyText, query) {
  const lines = String(historyText || '')
    .split(/\r?\n/u)
    .map((l) => l.trimEnd())
    .filter((l) => l && !/\bprivate\b/iu.test(l));
  const terms = String(query || '').toLowerCase().split(/\s+/u).filter((t) => t.length >= 3);
  if (!terms.length || !lines.length) {
    return {
      ok: true,
      results: [],
      source_ids: [],
      rankings: [],
      injected_text: lines.length ? lines.slice(-10).join('\n') : 'No visible game history recorded yet.',
    };
  }
  const scored = lines
    .map((line, index) => {
      const lower = line.toLowerCase();
      const hits = terms.filter((t) => lower.includes(t)).length;
      return { line, index, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.index - a.index)
    .slice(0, 8);
  return {
    ok: true,
    results: scored.map((s) => s.line),
    source_ids: scored.map((s) => `history:L${s.index + 1}`),
    rankings: scored.map((s, idx) => ({ id: `L${s.index + 1}`, rank: idx + 1, score: s.hits })),
    injected_text: scored.length ? scored.map((s) => s.line).join('\n') : `No visible history lines matched "${query}".`,
  };
}

/**
 * Shared game-scoped investigation service with a cross-stage evidence cache
 * (shared between Planner and Executor) and full per-query instrumentation.
 */
export function createInvestigationService({
  searchOracle = defaultOracleLookup,
  searchRules = defaultRulesLookup,
  searchDeckMemory = null,
  searchKnowledge = null,
  searchDeck = null,
  getHistoryText = () => '',
  clock = () => performance.now(),
} = {}) {
  const cache = new Map();

  async function runQuery({ source, query, stage, stateRevision = null, situated = null, planningCall = null }) {
    const t0 = clock();
    const cleanSource = String(source || '').trim().toLowerCase();
    const cleanQuery = String(query || '').trim();
    if (!INVESTIGATION_SOURCES.includes(cleanSource)) {
      return {
        source: cleanSource,
        query: cleanQuery,
        stage,
        state_revision: stateRevision,
        ok: false,
        error: `Unsupported investigation source "${cleanSource}". Use one of: ${INVESTIGATION_SOURCES.join(', ')}.`,
        cache_hit: false,
        ms: Math.round(clock() - t0),
        results: [],
        rankings: [],
        source_ids: [],
        injected_text: '',
      };
    }

    // History and deck zone accounting change during the game, so never serve stale entries from cache.
    const cacheable = cleanSource !== 'history' && cleanSource !== 'deck';
    const cacheKey = `${cleanSource}:${cleanQuery.toLowerCase()}`;
    if (cacheable && cache.has(cacheKey)) {
      const cached = cache.get(cacheKey);
      return {
        ...cached,
        stage,
        state_revision: stateRevision,
        cache_hit: true,
        ms: 0,
      };
    }

    try {
      let out;
      if (cleanSource === 'oracle') out = await searchOracle(cleanQuery);
      else if (cleanSource === 'rules') out = await searchRules(cleanQuery);
      else if (cleanSource === 'history') out = searchVisibleHistory(getHistoryText(), cleanQuery);
      else if (cleanSource === 'deck_memory') {
        if (!searchDeckMemory) {
          out = { ok: false, error: 'Deck memory search is unavailable in this mode.', results: [], rankings: [], source_ids: [], injected_text: '' };
        } else {
          out = await searchDeckMemory(cleanQuery, { situated });
        }
      } else if (cleanSource === 'knowledge') {
        if (!searchKnowledge) {
          out = { ok: false, error: 'Domain knowledge search is unavailable in this mode.', results: [], rankings: [], source_ids: [], injected_text: '' };
        } else {
          out = await searchKnowledge(cleanQuery);
        }
      } else if (cleanSource === 'deck') {
        if (!searchDeck) {
          out = { ok: false, error: 'Deck intelligence is disabled in this run.', results: [], rankings: [], source_ids: [], injected_text: '' };
        } else {
          out = await searchDeck(cleanQuery, { stage, stateRevision, planningCall });
        }
      }

      const record = {
        source: cleanSource,
        query: cleanQuery,
        stage,
        state_revision: stateRevision,
        ...(out?.result_id && { result_id: out.result_id }),
        ...(out?.deck_id != null && { deck_id: out.deck_id }),
        ...(out?.deck_revision != null && { deck_revision: out.deck_revision }),
        ...(out?.planning_call != null && { planning_call: out.planning_call }),
        ...(out?.query_normalization && { query_normalization: out.query_normalization }),
        ok: out?.ok !== false,
        error: out?.error || null,
        cache_hit: false,
        ms: Math.round(clock() - t0),
        results: out?.results || [],
        rankings: out?.rankings || [],
        source_ids: out?.source_ids || [],
        injected_text: String(out?.injected_text || '').slice(0, 1600),
      };
      if (cacheable && record.ok) cache.set(cacheKey, record);
      return record;
    } catch (err) {
      return {
        source: cleanSource,
        query: cleanQuery,
        stage,
        state_revision: stateRevision,
        ok: false,
        error: err.message,
        cache_hit: false,
        ms: Math.round(clock() - t0),
        results: [],
        rankings: [],
        source_ids: [],
        injected_text: '',
      };
    }
  }

  async function investigate(queries, { stage, stateRevision = null, situated = null, planningCall = null } = {}) {
    const records = [];
    for (const q of queries.slice(0, MAX_QUERIES_PER_HOP)) {
      records.push(await runQuery({ ...q, stage, stateRevision, situated, planningCall }));
    }
    const text = records
      .map((r) => `[${r.source} | "${r.query}"${r.cache_hit ? ' (cached)' : ''}]\n${r.ok ? (r.injected_text || '(no results)') : `Error: ${r.error}`}`)
      .join('\n\n');
    return { records, text };
  }

  return { investigate, cache };
}
