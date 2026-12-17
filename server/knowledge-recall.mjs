/**
 * Phase 4: Domain-aware structured recall pipeline.
 * Retrieves relevant domain knowledge nodes (with conditions, exceptions, and standing)
 * separately from episodic memories.
 */
import { listKnowledge, tensionOf } from './knowledge.mjs';
import { renderKnowledgeBlock, situationTags, strategyArchetype, textTags, topicFit } from './knowledge-context.mjs';
import { isUnscoped, scopeGate, scopeSpecificity } from './knowledge-scope.mjs';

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
  // Situated recall runs even on an empty library, so each decision still records the situation it was checked
  // against (decision type, scope, score floor) for auditing.
  if (situated) return recallSituated({ all, query, situated, weights, limit });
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

  // Seats are not cards: "Select a starting player" and target-player prompts list "Steve" and "Mage" as choices, and
  // they went into the search as card names (game 2026-12-17_15-26-42, every target-player decision).
  const seats = new Set((p?.board || []).map((pl) => String(pl?.name || '').toLowerCase()).filter(Boolean));
  for (const ch of p?.choices || []) {
    if (ch.name && !seats.has(String(ch.name).toLowerCase()) && ch.choice_type !== 'player') cards.push(ch.name);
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
 * The least a gated lesson must score, as a share of the most it could (environment 24): with every weight at 1 that is
 * 3 of 7. Before, the best four always filled the slots, so an off-topic lesson came in whenever few were on topic.
 * Override with the knowledge weights' `min_share`.
 */
export const DEFAULT_KNOWLEDGE_MIN_SHARE = 0.43;

const REVISION_TRIGGERS = new Set(['material_state_change', 'policy_or_plan_review', 'objective_changed']);
const SCOPE_TOPICS = {
  strategy: new Set(['racing', 'tempo', 'archetype', 'win_condition', 'resource_conservation']),
  objective: new Set(['tempo', 'mana_curve', 'board_development', 'racing']),
  plan: new Set(['mana_curve', 'sequencing', 'resource_conservation', 'opening_hand']),
  task: new Set(['combat', 'blocking', 'targeting', 'racing', 'timing']),
  policy: new Set(['resource_conservation', 'removal', 'interaction', 'combat', 'blocking']),
};
const REVISION_RE = /\b(?:threat|stabiliz|defen|block|counter|removal|wipe|survive|lethal|pivot|alternative)\b/iu;
const COMMANDER_ONLY_RE = /\b(?:commander tax|command zone|commander damage|color identity)\b/iu;

function scopeMatchForNode(node, textToks, plannerScopes, decisionType) {
  if (!plannerScopes) return { matchedScope: null, contribution: 0 };
  const nodeTopic = String(node.topic || '').toLowerCase();
  let bestScope = null;
  let bestScore = 0;
  for (const [scope, entries] of Object.entries(plannerScopes)) {
    if (!Array.isArray(entries) || !entries.length) continue;
    const scopeText = entries.map((e) => (typeof e === 'string' ? e : e.text)).filter(Boolean).join(' ');
    const toks = tokenize(scopeText).filter((t) => !GOAL_FILLER.has(t));
    const overlap = toks.filter((t) => textToks.has(t)).length;
    const topicBoost = SCOPE_TOPICS[scope]?.has(nodeTopic) ? 0.35 : 0;
    const policyDecisionMatch = scope === 'policy' && entries.some((e) => Array.isArray(e.decisions) && e.decisions.includes(decisionType)) ? 0.25 : 0;
    const tokRatio = toks.length ? Math.min(1, overlap / Math.min(3, toks.length)) * 0.65 : 0;
    const total = Math.min(1, tokRatio + (overlap > 0 || policyDecisionMatch > 0 ? topicBoost : 0) + policyDecisionMatch);
    if (total > bestScore) {
      bestScore = total;
      bestScope = scope;
    }
  }
  return { matchedScope: bestScore > 0 ? bestScope : null, contribution: round(bestScore, 4) };
}

/**
 * Situated recall for knowledge (M-17): the same situated context memory recall gets, a decision-type gate, then
 * seven tunable factors, plus three independent retrieval lanes (board, intent, revision) when plannerScopes are present.
 */
function recallSituated({ all, query, situated, weights, limit }) {
  const { min_share: minShareRaw, ...factorWeights } = weights || {};
  const w = { semantic: 1, decision: 1, objective: 1, conditions: 1, archetype: 1, standing: 1, evidence: 1, ...factorWeights };
  const minShare = Number.isFinite(Number(minShareRaw)) ? Number(minShareRaw) : DEFAULT_KNOWLEDGE_MIN_SHARE;
  const maxScore = Object.values(w).reduce((sum, v) => sum + (Number.isFinite(Number(v)) ? Number(v) : 1), 0);
  const minScore = round(minShare * maxScore, 4);
  const scopeSit = situated.scope ?? {};
  const tagsNow = new Set(situated.tags || situationTags(situated.facts));
  const archetype = situated.archetype !== undefined ? situated.archetype : strategyArchetype(situated.activeStrategy);
  const queryTokens = tokenize([query.situation, ...(query.cards || [])].join(' '));
  const plannerScopes = situated.plannerScopes ?? null;
  const isRevision = REVISION_TRIGGERS.has(situated.triggerReason) ||
    (archetype === 'aggro' && (tagsNow.has('behind_on_board') || tagsNow.has('opponent_raw_lethal_pressure')));
  // Words every ledger says ("Win the current game") would match any principle that mentions winning.
  const scopeStrings = plannerScopes
    ? Object.values(plannerScopes).flat().map((e) => (typeof e === 'string' ? e : e.text)).filter(Boolean)
    : [];
  const objTokens = tokenize([situated.activeStrategy, ...(situated.activeObjectives || []), ...scopeStrings].join(' ')).filter((t) => !GOAL_FILLER.has(t));
  const filtered = [];
  const scored = [];
  for (const node of all) {
    if (node.standing === 'superseded') continue;
    const text = `${node.title} ${node.topic} ${node.principle} ${node.conditions}`.toLowerCase();
    if (situated.format === 'modern' && COMMANDER_ONLY_RE.test(text)) {
      filtered.push({ id: node.id, title: node.title, reason: 'commander_only_principle' });
      continue;
    }
    // Environment 24: where the lesson applies (format, archetypes, themes, deck, phase, decision type) is checked
    // first, one dimension at a time. A lesson from before scopes existed has none, so only the topic gate checks it.
    const scoped = !isUnscoped(node.scope);
    const scopeCheck = scopeGate(node.scope ?? {}, scopeSit);
    if (!scopeCheck.ok) { filtered.push({ id: node.id, title: node.title, reason: scopeCheck.reason }); continue; }
    const placed = scoped && (node.scope.phases?.length || node.scope.decision_types?.length);
    const gate = placed
      ? { ok: true, fit: node.scope.decision_types?.includes(situated.decisionType) ? 1 : 0.8 }
      : topicFit(node.topic, situated.decisionType);
    if (!gate.ok) { filtered.push({ id: node.id, title: node.title, reason: gate.reason }); continue; }
    const textToks = new Set(tokenize(text));
    const matchedTerms = queryTokens.filter((t) => textToks.has(t) || text.includes(t));
    const objectiveTerms = objTokens.filter((t) => textToks.has(t));
    const { matchedScope, contribution: scopeContribution } = scopeMatchForNode(node, textToks, plannerScopes, situated.decisionType);
    const learned = learnedSituations(node);
    // Conditions: what the principle says it needs (its words, plus the situations it was learned in) vs today's tags.
    const wants = [...new Set([...textTags(`${node.conditions} ${node.principle}`), ...learned.tags])];
    const holds = wants.filter((t) => tagsNow.has(t));
    const exceptionHits = textTags((node.exceptions || []).join(' ')).filter((t) => tagsNow.has(t));
    let conditions = wants.length ? Math.max(0.1, holds.length / wants.length) : 0.5;
    if (exceptionHits.length) conditions *= 0.6;
    const decisionFit = learned.types.includes(situated.decisionType) ? Math.max(gate.fit, 0.9) : gate.fit;
    const buckets = (node.buckets || []).map((b) => String(b).toLowerCase());
    // A scoped lesson already passed the matchup gate: the factor is how closely it is aimed (this matchup over a
    // fundamental). An unscoped one keeps the bucket guess.
    const archetypeFit = scoped
      ? scopeSpecificity(node.scope)
      : archetype
        ? (buckets.includes(archetype) ? 1 : buckets.includes('fundamentals') ? 0.8 : 0.35)
        : (buckets.includes('fundamentals') ? 0.8 : 0.5);
    const tension = node.tension ?? tensionOf(node.evidence_refs);
    const objectiveRaw = objTokens.length
      ? Math.min(1, Math.max(objectiveTerms.length / Math.min(4, objTokens.length), scopeContribution))
      : 0.25;
    const raw = {
      semantic: Math.min(1, matchedTerms.length / 5),
      decision: decisionFit,
      objective: objectiveRaw,
      conditions,
      archetype: archetypeFit,
      standing: STANDING_FACTOR[node.standing] ?? 0.6,
      evidence: (tension.supporting + 1) / (tension.supporting + tension.contradicting + 2),
    };
    const boardSignal = matchedTerms.length > 0 || holds.length > 0 || decisionFit >= 0.8;
    const revisionMatch = isRevision && (
      node.standing === 'contested' ||
      REVISION_RE.test(text) ||
      (archetype && !buckets.includes(archetype) && !buckets.includes('fundamentals'))
    );
    // A lesson aimed at this matchup (an archetype or theme on either side) is on topic by construction.
    const aimed = scoped && (node.scope.as?.length || node.scope.against?.length || node.scope.as_themes?.length || node.scope.against_themes?.length);
    const signal = boardSignal || objectiveTerms.length > 0 || scopeContribution > 0 || revisionMatch || Boolean(aimed);
    if (!signal) { filtered.push({ id: node.id, title: node.title, reason: 'nothing_in_this_situation' }); continue; }
    const factors = {};
    let score = 0;
    let boardScore = 0;
    for (const [k, v] of Object.entries(raw)) {
      const weight = Number.isFinite(Number(w[k])) ? Number(w[k]) : 1;
      factors[k] = { raw: round(v), weight, weighted: round(v * weight, 4) };
      score += v * weight;
      if (k !== 'objective' && k !== 'archetype') boardScore += v * weight;
    }
    if (score < minScore) {
      filtered.push({ id: node.id, title: node.title, reason: 'below_min_score', score: round(score, 4), min_score: minScore });
      continue;
    }
    const revisionScore = revisionMatch ? round(boardScore + (node.standing === 'contested' ? 0.5 : 0.35), 4) : 0;
    scored.push({
      node, score: round(score, 4), boardScore: round(boardScore, 4), revisionScore,
      boardSignal, revisionMatch, matchedScope, scopeContribution,
      factors, matchedTerms, holds, wants, exceptionHits, learnedFrom: learned.count,
    });
  }

  // Three-lane selection within existing limit: reserve board-driven and revision capacity when applicable.
  const picked = [];
  const pickedIds = new Set();
  const take = (item, lane) => {
    picked.push({ ...item, lane });
    pickedIds.add(item.node.id);
  };
  const byTotal = [...scored].sort((a, b) => b.score - a.score || b.node.revision - a.node.revision);
  const byBoard = scored.filter((s) => s.boardSignal).sort((a, b) => b.boardScore - a.boardScore || b.node.revision - a.node.revision);
  const byRevision = scored.filter((s) => s.revisionMatch).sort((a, b) => b.revisionScore - a.revisionScore || b.node.revision - a.node.revision);

  const hasPlannerScopes = Boolean(plannerScopes && Object.values(plannerScopes).some((arr) => arr?.length));
  const boardQuota = hasPlannerScopes && byBoard.length && limit >= 2 ? Math.max(1, Math.floor(limit * 0.35)) : 0;
  const revisionQuota = isRevision && byRevision.length && limit >= 2 ? Math.max(1, Math.floor(limit * 0.25)) : 0;

  for (const item of byBoard) {
    if (picked.length >= boardQuota) break;
    take(item, 'board');
  }
  let revTaken = 0;
  for (const item of byRevision) {
    if (picked.length >= limit || revTaken >= revisionQuota) break;
    if (pickedIds.has(item.node.id)) continue;
    take(item, 'revision');
    revTaken++;
  }
  for (const item of byTotal) {
    if (picked.length >= limit) break;
    if (pickedIds.has(item.node.id)) continue;
    const lane = item.matchedScope || item.scopeContribution > 0 ? 'intent' : (item.revisionMatch ? 'revision' : 'board');
    take(item, lane);
  }

  const nodes = picked.map((s) => ({ ...s.node, instances: principleInstances(s.node), decks: principleDecks(s.node) }));
  return {
    query: { ...query, algorithm: 'situated', decision_type: situated.decisionType, archetype, tags: [...tagsNow], facts: situated.facts ?? null,
      ...(situated.scope && { scope: situated.scope }), min_score: minScore,
      ...(situated.triggerReason && { trigger_reason: situated.triggerReason }) },
    algorithm: 'situated',
    lanes: {
      board: picked.filter((p) => p.lane === 'board').map((p) => p.node.id),
      intent: picked.filter((p) => p.lane === 'intent').map((p) => p.node.id),
      revision: picked.filter((p) => p.lane === 'revision').map((p) => p.node.id),
    },
    nodes,
    candidates: all.length,
    matches: scored.length,
    filtered_out: filtered,
    details: picked.map((s, index) => ({
      id: s.node.id, revision: s.node.revision, rank: index + 1, score: s.score,
      ...(!isUnscoped(s.node.scope) && { scope: s.node.scope }),
      lane: s.lane,
      matched_scope: s.lane === 'revision' ? (s.matchedScope ?? 'revision') : s.matchedScope,
      scope_contribution: s.scopeContribution,
      factors: s.factors, matchedTerms: s.matchedTerms,
      conditions_hold: s.holds, conditions_want: s.wants, exception_hits: s.exceptionHits, learned_from: s.learnedFrom,
    })),
    rendered: renderKnowledgeBlock(nodes),
  };
}
