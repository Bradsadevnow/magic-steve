/**
 * Phase 4: Domain-aware structured recall pipeline.
 * Retrieves relevant domain knowledge nodes (with conditions, exceptions, and standing)
 * separately from episodic memories.
 */
import { listKnowledge, tensionOf } from './knowledge.mjs';
import { renderKnowledgeBlock, situationTags, strategyArchetype, textTags, topicFit } from './knowledge-context.mjs';

export { renderKnowledgeBlock };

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
  situated = null,
  weights = null,
} = {}, { db, library } = {}) {
  const query = { domain, buckets, topics, cards, situation };
  if (!domain) return { query, nodes: [], rendered: '' };

  const all = (library ?? listKnowledge({ domain }, db ? { db } : {})).filter((n) => n.domain === domain && n.standing !== 'gap');
  if (!all.length) return { query, nodes: [], rendered: '' };
  if (situated) return recallSituated({ all, query, situated, weights, limit });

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

/** Build a structured MTG knowledge query from the current board, stack, and decision. */
export function buildMtgKnowledgeQuery({ p, ledger } = {}) {
  const msg = String(p?.message || p?.action_type || '').toLowerCase();
  // The archetype comes from his active strategy (M-17); every game used to be searched as aggro.
  const buckets = new Set(['fundamentals']);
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
  const archetype = strategyArchetype(activeGoals.join(' '));
  if (archetype) buckets.add(archetype);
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

const STANDING_FACTOR = { supported: 1, hypothesis: 0.7, contested: 0.5 };
const GOAL_FILLER = new Set(['win', 'game', 'current', 'turn', 'then', 'them', 'their', 'steve', 'use', 'get', 'make', 'keep', 'build', 'through']);
const round = (v, d = 3) => Number(Number(v).toFixed(d));

/** The deck memories a principle was learned from (its supporting `memory:<id>` evidence): its examples. */
export function principleInstances(node) {
  const out = [];
  for (const r of node?.evidence_refs || []) {
    const ref = typeof r === 'string' ? r : r?.ref;
    const m = /^memory:(\d+)$/u.exec(String(ref || ''));
    if (m && r?.stance !== 'contradictory' && !out.some((x) => x.id === Number(m[1]))) out.push({ id: Number(m[1]), deck: r?.deck ?? null });
  }
  return out;
}

/** Which decks a principle's evidence came from: how far it has transferred. Evidence from before decks were stamped counts as one "unscoped" source. */
export function principleDecks(node) {
  const decks = new Set();
  for (const r of node?.evidence_refs || []) {
    if (r && typeof r === 'object' && r.deck) decks.add(r.deck);
  }
  return [...decks];
}

/** The situations a principle's cited decisions happened in, as tag counts and decision types. */
function learnedSituations(node) {
  const tags = new Map();
  const types = new Set();
  let n = 0;
  for (const r of node?.evidence_refs || []) {
    const sit = r && typeof r === 'object' ? r.situation : null;
    if (!sit) continue;
    n += 1;
    if (sit.decision_type) types.add(sit.decision_type);
    for (const t of sit.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
  }
  // A tag counts as part of the principle's situation when it held in at least a third of the decisions behind it.
  const common = [...tags].filter(([, c]) => c * 3 >= n).map(([t]) => t);
  return { count: n, tags: common, types: [...types] };
}

/**
 * Situated recall for knowledge (M-17): the same situated context memory recall gets, a decision-type gate, then
 * seven tunable factors. Every factor is 0..1 before its weight, so the breakdown reads like memory's.
 */
function recallSituated({ all, query, situated, weights, limit }) {
  const w = { semantic: 1, decision: 1, objective: 1, conditions: 1, archetype: 1, standing: 1, evidence: 1, ...(weights || {}) };
  const tagsNow = new Set(situated.tags || situationTags(situated.facts));
  const archetype = situated.archetype !== undefined ? situated.archetype : strategyArchetype(situated.activeStrategy);
  const queryTokens = tokenize([query.situation, ...(query.cards || [])].join(' '));
  // Words every ledger says ("Win the current game") would match any principle that mentions winning.
  const objTokens = tokenize([situated.activeStrategy, ...(situated.activeObjectives || [])].join(' ')).filter((t) => !GOAL_FILLER.has(t));
  const filtered = [];
  const scored = [];
  for (const node of all) {
    if (node.standing === 'superseded') continue;
    const gate = topicFit(node.topic, situated.decisionType);
    if (!gate.ok) { filtered.push({ id: node.id, title: node.title, reason: gate.reason }); continue; }
    const text = `${node.title} ${node.topic} ${node.principle} ${node.conditions}`.toLowerCase();
    const textToks = new Set(tokenize(text));
    const matchedTerms = queryTokens.filter((t) => textToks.has(t) || text.includes(t));
    const objectiveTerms = objTokens.filter((t) => textToks.has(t));
    const learned = learnedSituations(node);
    // Conditions: what the principle says it needs (its words, plus the situations it was learned in) vs today's tags.
    const wants = [...new Set([...textTags(`${node.conditions} ${node.principle}`), ...learned.tags])];
    const holds = wants.filter((t) => tagsNow.has(t));
    const exceptionHits = textTags((node.exceptions || []).join(' ')).filter((t) => tagsNow.has(t));
    let conditions = wants.length ? Math.max(0.1, holds.length / wants.length) : 0.5;
    if (exceptionHits.length) conditions *= 0.6;
    const decisionFit = learned.types.includes(situated.decisionType) ? Math.max(gate.fit, 0.9) : gate.fit;
    const buckets = (node.buckets || []).map((b) => String(b).toLowerCase());
    const archetypeFit = archetype
      ? (buckets.includes(archetype) ? 1 : buckets.includes('fundamentals') ? 0.8 : 0.35)
      : (buckets.includes('fundamentals') ? 0.8 : 0.5);
    const tension = node.tension ?? tensionOf(node.evidence_refs);
    const raw = {
      semantic: Math.min(1, matchedTerms.length / 5),
      decision: decisionFit,
      objective: objTokens.length ? Math.min(1, objectiveTerms.length / Math.min(4, objTokens.length)) : 0.25,
      conditions,
      archetype: archetypeFit,
      standing: STANDING_FACTOR[node.standing] ?? 0.6,
      evidence: (tension.supporting + 1) / (tension.supporting + tension.contradicting + 2),
    };
    // Something about this moment has to speak to it: shared words, a condition that holds, his objectives, or a
    // decision it was made for. Otherwise a small library would show every principle at every decision.
    const signal = matchedTerms.length > 0 || holds.length > 0 || objectiveTerms.length > 0 || decisionFit >= 0.8;
    if (!signal) { filtered.push({ id: node.id, title: node.title, reason: 'nothing_in_this_situation' }); continue; }
    const factors = {};
    let score = 0;
    for (const [k, v] of Object.entries(raw)) {
      const weight = Number.isFinite(Number(w[k])) ? Number(w[k]) : 1;
      factors[k] = { raw: round(v), weight, weighted: round(v * weight, 4) };
      score += v * weight;
    }
    scored.push({ node, score: round(score, 4), factors, matchedTerms, holds, wants, exceptionHits, learnedFrom: learned.count });
  }
  const picked = scored.sort((a, b) => b.score - a.score || b.node.revision - a.node.revision).slice(0, limit);
  const nodes = picked.map((s) => ({ ...s.node, instances: principleInstances(s.node), decks: principleDecks(s.node) }));
  return {
    query: { ...query, algorithm: 'situated', decision_type: situated.decisionType, archetype, tags: [...tagsNow], facts: situated.facts ?? null },
    algorithm: 'situated',
    nodes,
    candidates: all.length,
    matches: scored.length,
    filtered_out: filtered,
    details: picked.map((s, index) => ({
      id: s.node.id, rank: index + 1, score: s.score, factors: s.factors, matchedTerms: s.matchedTerms,
      conditions_hold: s.holds, conditions_want: s.wants, exception_hits: s.exceptionHits, learned_from: s.learnedFrom,
    })),
    rendered: renderKnowledgeBlock(nodes),
  };
}
