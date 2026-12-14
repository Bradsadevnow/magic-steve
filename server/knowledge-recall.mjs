/**
 * Phase 4: Domain-aware structured recall pipeline.
 * Retrieves relevant domain knowledge nodes (with conditions, exceptions, and standing)
 * separately from episodic memories.
 */
import { listKnowledge } from './knowledge.mjs';

const STANDING_WEIGHT = {
  supported: 1.25,
  hypothesis: 1.0,
  contested: 0.85,
};

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'your', 'you', 'are', 'from', 'into', 'when', 'not', 'can', 'has', 'have']);

function tokenize(text) {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/gu, ' ')
      .split(/\s+/u)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  )];
}

/**
 * Retrieve and rank active semantic knowledge nodes for a structured domain query.
 * Excludes `gap` and `superseded` nodes.
 */
export function recallKnowledge({
  domain,
  buckets = [],
  topics = [],
  cards = [],
  situation = '',
  limit = 4,
} = {}, { db, library } = {}) {
  const query = { domain, buckets, topics, cards, situation };
  if (!domain) return { query, nodes: [], rendered: '' };

  const all = (library ?? listKnowledge({ domain }, db ? { db } : {})).filter((n) => n.domain === domain && n.standing !== 'gap');
  if (!all.length) return { query, nodes: [], rendered: '' };

  const wantedBuckets = new Set(buckets.map((b) => String(b).toLowerCase()));
  const wantedTopics = topics.map((t) => String(t).toLowerCase());
  const queryTokens = tokenize([...topics, ...cards, situation].join(' '));

  const scored = all.map((node) => {
    let score = 0;
    const nodeBuckets = node.buckets.map((b) => String(b).toLowerCase());
    const matchedBuckets = [];
    const matchedTopics = [];
    const matchedTerms = [];
    for (const b of nodeBuckets) {
      if (wantedBuckets.has(b)) { score += 3; matchedBuckets.push(b); }
    }
    const nodeTopic = String(node.topic || '').toLowerCase();
    for (const t of wantedTopics) {
      if (nodeTopic === t || nodeTopic.includes(t) || t.includes(nodeTopic)) { score += 4; matchedTopics.push(t); }
    }
    const haystack = `${node.title} ${node.topic} ${node.principle} ${node.conditions} ${node.exceptions.join(' ')}`.toLowerCase();
    for (const tok of queryTokens) {
      if (haystack.includes(tok)) { score += 1.5; matchedTerms.push(tok); }
    }
    // Slight baseline so even broad principles can surface when a small library is growing.
    const fallback = score === 0 && nodeBuckets.includes('fundamentals');
    if (fallback) score = 0.5;
    const weight = STANDING_WEIGHT[node.standing] ?? 1.0;
    return { node, score: score * weight, matchedBuckets, matchedTopics, matchedTerms, weight, fallback };
  });

  const picked = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.node.revision - a.node.revision)
    .slice(0, limit);
  const nodes = picked.map(item => item.node);

  return {
    query,
    nodes,
    candidates: all.length,
    matches: scored.filter(s => s.score > 0).length,
    details: picked.map(({ node, ...detail }, index) => ({ id: node.id, rank: index + 1, ...detail })),
    rendered: renderKnowledgeBlock(nodes),
  };
}

export function renderKnowledgeBlock(nodes = []) {
  if (!nodes.length) return '';
  const lines = ['Domain knowledge you have learned:'];
  for (const n of nodes) {
    const tag = `${n.standing.toUpperCase()} · r${n.revision}`;
    lines.push(`- [${tag}] ${n.title}: ${n.principle}`);
    if (n.conditions) lines.push(`  Applies when: ${n.conditions}`);
    if (n.exceptions?.length) lines.push(`  Exceptions: ${n.exceptions.join('; ')}`);
    // Both sides stay in view (2026-12-14): a contested principle says what backs it and what went against it.
    const t = n.tension;
    if (t?.contradicting) {
      lines.push(`  Evidence: ${t.supporting} for, ${t.contradicting} against${t.reason ? `. Against: ${t.reason}` : ''}. Weigh both; neither side is settled.`);
    }
  }
  return lines.join('\n');
}

/** Build a structured MTG knowledge query from the current board, stack, and decision. */
export function buildMtgKnowledgeQuery({ p, ledger } = {}) {
  const msg = String(p?.message || p?.action_type || '').toLowerCase();
  const buckets = new Set(['fundamentals', 'aggro']);
  const topics = new Set();
  const cards = [];

  if (msg.includes('mulligan')) topics.add('opening_hand');
  if (msg.includes('attack')) {
    topics.add('threat_preservation');
    topics.add('racing');
    topics.add('damage_efficiency');
  }
  if (msg.includes('block')) {
    topics.add('threat_preservation');
    topics.add('racing');
  }
  if (msg.includes('target') || msg.includes('damage')) {
    topics.add('reach');
    topics.add('damage_efficiency');
    topics.add('win_conditions');
  }
  if (msg.includes('play spells') || msg.includes('abilities')) {
    topics.add('tempo');
    topics.add('sequencing');
    topics.add('mana_curve');
    topics.add('resource_commitment');
  }

  for (const ch of p?.choices || []) {
    if (ch.name) cards.push(ch.name);
  }
  for (const s of p?.stack || []) {
    if (s.name) cards.push(s.name);
  }
  const you = (p?.board || []).find((pl) => pl.is_you);
  const opp = (p?.board || []).find((pl) => !pl.is_you);
  if (opp && Number(opp.life) <= 6) {
    topics.add('reach');
    topics.add('win_conditions');
  }
  for (const c of you?.hand || []) {
    if (c.name && !cards.includes(c.name)) cards.push(c.name);
  }
  const activeGoals = (ledger?.entries || []).filter((e) => e.status === 'active').map((e) => e.versions?.at(-1)?.text).filter(Boolean);
  if (activeGoals.some(goal => /\b(combo|infinite|loop)\b/iu.test(goal))) {
    buckets.add('combo');
    topics.add('combo_requirements');
  }
  const situation = [p?.message || p?.action_type || '', opp ? `opponent at ${opp.life} life` : '', ...activeGoals].filter(Boolean).join('; ');

  return {
    domain: 'mtg',
    buckets: [...buckets],
    topics: [...topics],
    cards: cards.slice(0, 10),
    situation: situation.slice(0, 300),
  };
}
