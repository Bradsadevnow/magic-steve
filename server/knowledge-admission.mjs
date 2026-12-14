/**
 * Phase 3: Evidence admission and coaching extraction into Domain Knowledge.
 * Domain-agnostic: takes a domain tree, existing active nodes, and raw evidence
 * (coaching transcripts, human 0-4 scores, game decisions) and validates/applies
 * strictly evidenced knowledge operations.
 */
import { applyKnowledgeOp, getDomainTree, listKnowledge } from './knowledge.mjs';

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

/**
 * Ask the model to propose domain knowledge operations from concrete evidence,
 * then validate every op (must cite at least one provided evidence_ref) and apply atomically.
 */
export async function admitKnowledgeFromEvidence({
  domain,
  evidence = [],
  summaryText = '',
  source = 'coaching',
  callModel,
  db,
} = {}) {
  const tree = getDomainTree(domain, db ? { db } : {});
  if (!tree) throw new Error(`Unknown domain: ${domain}`);
  if (!evidence.length) throw new Error('Knowledge admission requires at least one evidence item.');

  const existing = listKnowledge({ domain }, db ? { db } : {});
  const bucketList = tree.buckets.map((b) => `${b.id} (${b.label}): ${(b.topics || []).map((t) => t.id).join(', ')}`).join('\n');
  const existingList = existing.length
    ? existing.map((n) => `- ${n.id} [${n.standing} r${n.revision}] (${n.buckets.join(', ')} / ${n.topic}): ${n.title} — ${n.principle}${n.exceptions.length ? ` | Exceptions: ${n.exceptions.join('; ')}` : ''}`).join('\n')
    : '(none yet — library is empty)';
  const evList = evidence.map((e, i) => {
    const auth = e.authority || 'steve_interpretation';
    return `${i + 1}. ref="${e.ref}" authority=${auth}${e.stance ? ` [${e.stance}]` : ''}: ${e.summary}`;
  }).join('\n');

  const system = [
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
    '- Preserve disagreements rather than silently overwriting: if new evidence contradicts an existing principle, use "contest" or "add_exception".',
    '- Never invent or mutate personal preferences/identity here; focus strictly on domain knowledge.',
    'Available buckets and topics:',
    bucketList,
    '',
    'Existing active knowledge nodes:',
    existingList,
    '',
    'Allowed operations:',
    '- establish: {"op":"establish","buckets":["aggro"],"topic":"threat_preservation","title":"...","principle":"...","reasoning":"...","conditions":"...","exceptions":["..."],"standing":"hypothesis"|"supported","reason":"...","evidence_refs":["..."]}',
    '- reinforce: {"op":"reinforce","node_id":"k_...","reason":"...","evidence_refs":["..."]}',
    '- refine: {"op":"refine","node_id":"k_...","principle":"...","reasoning":"...","conditions":"...","standing":"hypothesis"|"supported","reason":"...","evidence_refs":["..."]}',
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
  const rawOps = Array.isArray(parsed?.ops) ? parsed.ops.slice(0, 4) : [];
  const allowedRefs = new Map(evidence.map((e) => [String(e.ref), e]));
  const applied = [];
  const rejected = [];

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
        return { ref: ev.ref, summary: ev.summary, authority: ev.authority || 'steve_interpretation', ...(ev.stance ? { stance: ev.stance } : {}) };
      });
    if (!refs.length) {
      rejected.push({ op, reason: 'No valid evidence_refs citing the provided evidence.' });
      continue;
    }
    try {
      const node = applyKnowledgeOp({ ...op, domain, source, evidence_refs: refs }, db ? { db } : {});
      applied.push({ op: op.op, node });
    } catch (err) {
      rejected.push({ op, reason: err.message });
    }
  }

  return { applied, rejected, rawOutput };
}
