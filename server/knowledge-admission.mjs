/**
 * Phase 3: Evidence admission and coaching extraction into Domain Knowledge.
 * Domain-agnostic: takes a domain tree, existing active nodes, and raw evidence
 * (coaching transcripts, human 0-4 scores, game decisions) and validates/applies
 * strictly evidenced knowledge operations.
 */
import { applyKnowledgeOp, getDomainTree, listKnowledge, runInTx, tensionOf } from './knowledge.mjs';
import { getDb } from './memory.mjs';
import { magicIdentity } from './magic/identity.mjs';
import { DECISION_TYPES, PHASES, REACHES, describeScope, scopeFromEvidence, widerThanEvidence } from './knowledge-scope.mjs';
import { ARCHETYPE_LABELS, THEMES } from './magic/archetypes.mjs';

const VALID_ADMISSION_OPS = new Set([
  'establish',
  'reinforce',
  'refine',
  'add_exception',
  'contest',
  'identify_gap',
]);

function firstJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

// A principle that is already supported or contested changes its wording only on Brad's coaching (2026-12-14):
// a single game that disagrees contests it or adds an exception, so both sides stay on record.
const SETTLED = new Set(['supported', 'contested']);
const HUMAN = new Set(['human_coaching', 'human_rating']);

const shortDeck = (deck) => String(deck).replace(/^(workshop:[0-9a-f]{8})[0-9a-f-]*$/u, '$1');
const cap = (a) => ARCHETYPE_LABELS[a] ?? 'unlabelled';
const matchupNote = (m) => (m ? ` [${m.format ? `${m.format}, ` : ''}${cap(m.as)} vs ${cap(m.against)}${m.as_themes?.length ? `; his themes: ${m.as_themes.join(', ')}` : ''}${m.against_themes?.length ? `; theirs: ${m.against_themes.join(', ')}` : ''}]` : '');
const situationNote = (sit) => (sit ? ` [at ${sit.decision_type}${sit.turn != null ? `, turn ${sit.turn}` : ''}${sit.tags?.length ? `: ${sit.tags.join(', ')}` : ''}]` : '');

/**
 * One deck's lesson is a hypothesis (M-17, Brad 2026-12-15: "A lesson learned from one deck can become a general
 * hypothesis, but it shouldn't automatically become supported knowledge"). A principle whose deck-stamped evidence,
 * old and new, comes from a single deck, with no coaching or rating from Brad, stays a hypothesis. Returns the op as it
 * may be applied and, when it was held back, why.
 */
export function holdOneDeckLessons(op, refs, target = null) {
  const all = [...(target?.evidence_refs || []), ...refs].filter((r) => r && typeof r === 'object');
  if (!all.some((r) => r.deck) || all.some((r) => HUMAN.has(r.authority))) return { op };
  const decks = new Set(all.filter((r) => r.deck && r.stance !== 'contradictory').map((r) => r.deck));
  if (decks.size >= 2) return { op };
  const why = `held as a hypothesis: its evidence comes from one deck (${shortDeck([...decks][0] ?? 'unknown')}) with no coaching or rating from Brad`;
  if ((op.op === 'establish' || op.op === 'refine') && op.standing === 'supported') {
    return { op: { ...op, standing: target?.standing === 'supported' ? 'supported' : 'hypothesis', reason: `${op.reason || ''} (${why})`.trim() }, held: why };
  }
  if (op.op === 'reinforce' && target?.standing === 'hypothesis') {
    return { op: { ...op, promote: false, reason: `${op.reason || ''} (${why})`.trim() }, held: why };
  }
  return { op };
}

const SCOPE_FIELDS = ['reach', 'themes', 'phases', 'decision_types', 'deck_only'];

/**
 * The scope the runtime writes (environment 24): computed from the cited evidence's matchups and Steve's reach, themes,
 * phases and decision types. A new lesson always gets one; a refinement only when it names a scope field. The model's
 * own words for those fields never reach the store directly.
 */
export function withScope(op, refs, target = null) {
  const clean = { ...op };
  for (const k of SCOPE_FIELDS) delete clean[k];
  const wants = SCOPE_FIELDS.some((k) => op[k] !== undefined);
  if (op.op === 'establish' || op.op === 'identify_gap' || (op.op === 'refine' && wants)) {
    const all = op.op === 'refine' ? [...(target?.evidence_refs || []), ...refs] : refs;
    clean.scope = scopeFromEvidence(all.filter((r) => r && typeof r === 'object'), {
      reach: REACHES.includes(op.reach) ? op.reach : 'matchup', themes: op.themes, phases: op.phases, decision_types: op.decision_types, deck_only: op.deck_only === true,
    });
  }
  return clean;
}

/**
 * A lesson wider than its evidence is a hypothesis (environment 24): "everyone" needs games across at least two of his
 * archetypes and two opponent archetypes; "mine" two opponents; "theirs" two of his. Brad's coaching or ratings lift it.
 */
export function holdWideLessons(op, refs, target = null) {
  const all = [...(target?.evidence_refs || []), ...refs].filter((r) => r && typeof r === 'object');
  if (all.some((r) => HUMAN.has(r.authority))) return { op };
  const scope = op.scope ?? target?.scope;
  if (!scope) return { op };
  const why = widerThanEvidence(scope, all);
  if (!why) return { op };
  const note = `held as a hypothesis: it ${why}`;
  if ((op.op === 'establish' || op.op === 'refine') && op.standing === 'supported') {
    return { op: { ...op, standing: target?.standing === 'supported' ? 'supported' : 'hypothesis', reason: `${op.reason || ''} (${note})`.trim() }, held: note };
  }
  if (op.op === 'reinforce' && target?.standing === 'hypothesis') return { op: { ...op, promote: false, reason: `${op.reason || ''} (${note})`.trim() }, held: note };
  return { op };
}

/**
 * Ask the model to propose domain knowledge operations from concrete evidence, and check each one against the
 * evidence and the library. Nothing is written. Throws when the reply can't be read, so no evidence is consumed.
 */
export async function proposeKnowledgeOps({
  domain,
  evidence = [],
  summaryText = '',
  callModel,
  db,
} = {}) {
  const tree = getDomainTree(domain, db ? { db } : {});
  if (!tree) throw new Error(`Unknown domain: ${domain}`);
  if (!evidence.length) throw new Error('Knowledge admission requires at least one evidence item.');

  const existing = listKnowledge({ domain }, db ? { db } : {});
  const bucketList = tree.buckets.map((b) => `${b.id} (${b.label}): ${(b.topics || []).map((t) => t.id).join(', ')}`).join('\n');
  const existingList = existing.length
    ? existing.map((n) => {
      const { supporting, contradicting } = tensionOf(n.evidence_refs);
      return `- ${n.id} [${n.standing} r${n.revision}; ${supporting} for, ${contradicting} against] (${describeScope(n.scope)} / ${n.topic}): ${n.title} — ${n.principle}${n.exceptions.length ? ` | Exceptions: ${n.exceptions.join('; ')}` : ''}`;
    }).join('\n')
    : '(none yet — library is empty)';
  const evList = evidence.map((e, i) => {
    const auth = e.authority || 'steve_interpretation';
    return `${i + 1}. ref="${e.ref}" authority=${auth}${e.stance ? ` [${e.stance}]` : ''}${e.deck ? ` deck=${shortDeck(e.deck)}` : ''}${matchupNote(e.matchup)}${situationNote(e.situation)}: ${e.summary}`;
  }).join('\n');

  const system = [
    ...(tree.id === 'mtg' ? [magicIdentity('learning')] : []),
    `You maintain Steve's domain knowledge library for "${tree.label}" (${tree.id}).`,
    'Separate enduring domain principles from one-off anecdotes. Only propose operations directly supported by the provided evidence.',
    'Evidence hierarchy (highest to lowest):',
    '  1. authoritative_record (what the game/engine actually recorded)',
    '  2. human_coaching (explicit instruction from the owner/coach)',
    '  3. human_rating (owner 0-4 decision score, tags, or better_play)',
    '  4. steve_interpretation (Steve\'s own postgame read or in-game reasoning)',
    'Rules:',
    '- If evidence comes only from unscored games / steve_interpretation / authoritative_record, establish new principles as standing="hypothesis".',
    '- Use standing="supported" only when backed by human_coaching, human_rating, or multiple consistent authoritative_record observations.',
    '- Preserve disagreements rather than silently overwriting: if new evidence contradicts an existing principle, use "contest" or "add_exception". Never use the latest game to replace what earlier evidence supported.',
    '- "refine" may change a supported or contested principle only when it cites human_coaching; otherwise it is refused.',
    '- Never invent or mutate personal preferences/identity here; focus strictly on domain knowledge.',
    'Three layers stay separate. Deck memory holds how one deck applies a lesson, with its cards. Domain knowledge (this library) holds the general principle that would hold for other decks. The rules hold what a card or the game permits. Write only the general principle: no card names in the title or principle, and never restate rules text as knowledge.',
    '  Example: deck memory "When casting Casualties of War, evaluate every available removal mode" -> principle "Evaluate the marginal cost and benefit of each additional spell mode independently". "Casualties of War lets each mode be chosen once" is a rule, not knowledge.',
    '- Evidence may name its deck and the situation it happened in [at decision type, turn: board tags]. Write "conditions" in plain words from those situations (for example "when you are ahead on board and the opponent has few blockers"), not from one game\'s cards.',
    '- A principle drawn from one deck\'s games is a hypothesis. It becomes supported only through Brad\'s coaching or ratings, or consistent evidence from at least two decks; the runtime holds anything else as a hypothesis. Reinforcing a principle with evidence from a different deck is how it shows it transfers.',
    '- When a principle generalizes a deck memory (a ref starting "memory:"), cite that memory: it becomes the principle\'s example for that deck, so the two are never given to Steve as separate advice.',
    'Where a lesson applies (environment 24). The runtime fills in the format and both archetypes from the games the lesson cites; you say:',
    `  - "reach": how far it holds. "matchup" = this archetype against this opponent archetype (the default); "mine" = this archetype against any opponent; "theirs" = any archetype against this opponent archetype; "everyone" = a fundamental. A wider reach than the evidence covers stays a hypothesis until games across several archetypes back it.`,
    `  - "themes": {"as":[...],"against":[...]} only when the lesson is about a theme of his deck or the opponent's, from: ${THEMES.join(', ')}. Only themes the cited games' decks had are kept.`,
    `  - "phases": when it applies, from ${PHASES.join(', ')} (omit for any phase). "decision_types": from ${DECISION_TYPES.join(', ')} (omit for any).`,
    '  - "deck_only": true when it only holds for the deck it was learned with.',
    'Available buckets and topics:',
    bucketList,
    '',
    'Existing active knowledge nodes:',
    existingList,
    '',
    'Allowed operations:',
    '- establish: {"op":"establish","buckets":["aggro"],"topic":"threat_preservation","title":"...","principle":"...","reasoning":"...","conditions":"...","exceptions":["..."],"reach":"matchup","themes":{"as":[],"against":[]},"phases":["combat"],"decision_types":["declare_blockers"],"deck_only":false,"standing":"hypothesis"|"supported","reason":"...","evidence_refs":["..."]}',
    '- reinforce: {"op":"reinforce","node_id":"k_...","reason":"...","evidence_refs":["..."]}',
    '- refine: {"op":"refine","node_id":"k_...","principle":"...","reasoning":"...","conditions":"...","reach":"mine","standing":"hypothesis"|"supported","reason":"...","evidence_refs":["..."]} (give reach, themes, phases, decision_types or deck_only only to change where it applies)',
    '- add_exception: {"op":"add_exception","node_id":"k_...","exception":"...","reason":"...","evidence_refs":["..."]}',
    '- contest: {"op":"contest","node_id":"k_...","reason":"...","evidence_refs":["..."]}',
    '- identify_gap: {"op":"identify_gap","buckets":["..."],"topic":"...","title":"...","principle":"What Steve still needs to learn","reason":"...","evidence_refs":["..."]}',
    '',
    'Reply with ONE JSON object: {"ops": [...]}. At most 4 ops. Every op MUST cite exact ref strings from the Evidence list in evidence_refs.',
  ].join('\n');

  const user = `${summaryText ? `${summaryText}\n\n` : ''}Evidence:\n${evList}`;
  const res = await callModel({
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.1,
    maxTokens: 1600,
  });

  const rawOutput = res?.content ?? '';
  const parsed = firstJson(rawOutput);
  if (res?.finishReason === 'length' || !Array.isArray(parsed?.ops)) {
    throw new Error('The model’s knowledge update could not be read, so no evidence was used. It will be tried again.');
  }
  const rawOps = parsed.ops.slice(0, 4);
  const allowedRefs = new Map(evidence.map((e) => [String(e.ref), e]));
  const byId = new Map(existing.map((n) => [n.id, n]));
  const ops = [];
  const rejected = [];
  const held = [];

  for (const op of rawOps) {
    if (!op || !VALID_ADMISSION_OPS.has(op.op)) {
      rejected.push({ op, reason: 'Unsupported or unknown operation.' });
      continue;
    }
    const refs = (Array.isArray(op.evidence_refs) ? op.evidence_refs : [])
      .map((r) => (typeof r === 'string' ? r : r?.ref))
      .filter((r) => allowedRefs.has(String(r)))
      .map((r) => {
        const ev = allowedRefs.get(String(r));
        return { ref: ev.ref, summary: ev.summary, authority: ev.authority || 'steve_interpretation', ...(ev.stance ? { stance: ev.stance } : {}),
          ...(ev.deck ? { deck: ev.deck } : {}), ...(ev.situation ? { situation: ev.situation } : {}), ...(ev.matchup ? { matchup: ev.matchup } : {}) };
      });
    if (!refs.length) {
      rejected.push({ op, reason: 'No valid evidence_refs citing the provided evidence.' });
      continue;
    }
    const target = byId.get(String(op.node_id || ''));
    if (op.op === 'refine' && SETTLED.has(target?.standing) && !refs.some((r) => r.authority === 'human_coaching')) {
      rejected.push({ op, reason: `“${target.title}” is ${target.standing}: without Brad’s coaching, a disagreement contests it or adds an exception instead of rewriting it.` });
      continue;
    }
    const scoped = withScope({ ...op, evidence_refs: refs }, refs, target);
    const checked = holdOneDeckLessons(scoped, refs, target);
    if (checked.held) held.push({ op: op.op, node_id: op.node_id ?? null, title: op.title ?? target?.title ?? null, reason: checked.held });
    const wide = holdWideLessons(checked.op, refs, target);
    if (wide.held) held.push({ op: op.op, node_id: op.node_id ?? null, title: op.title ?? target?.title ?? null, reason: wide.held });
    ops.push(wide.op);
  }
  return { ops, rejected, held, rawOutput, proposed: rawOps.length };
}

/**
 * Apply checked operations. Call inside a transaction (see consolidateDomainKnowledge): when the model proposed
 * changes and none could be applied, it throws, so the caller rolls back and the evidence stays unconsumed.
 */
export function applyKnowledgeOps({ domain, proposal, source = 'coaching', db } = {}) {
  const applied = [];
  const rejected = [...proposal.rejected];
  for (const op of proposal.ops) {
    try {
      const node = applyKnowledgeOp({ ...op, domain, source }, db ? { db } : {});
      applied.push({ op: op.op, node });
    } catch (err) {
      rejected.push({ op, reason: err.message });
    }
  }
  if (proposal.proposed && !applied.length) {
    throw new Error(`None of the model’s ${proposal.proposed} knowledge change(s) could be applied (${rejected.map((r) => r.reason).join(' ')}), so no evidence was used.`);
  }
  return { applied, rejected, held: proposal.held ?? [], rawOutput: proposal.rawOutput };
}

/** Propose, then apply every change in one transaction. */
export async function admitKnowledgeFromEvidence({ domain, evidence = [], summaryText = '', source = 'coaching', callModel, db } = {}) {
  const proposal = await proposeKnowledgeOps({ domain, evidence, summaryText, callModel, db });
  return runInTx(db ?? getDb(), () => applyKnowledgeOps({ domain, proposal, source, db }));
}
