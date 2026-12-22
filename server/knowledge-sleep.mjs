/**
 * Phase 5: Unified Sleep consolidation for Domain Knowledge.
 * - Domain-independent: resolves the active domain from runtime configuration or registered domains.
 * - Incremental: skips evidence already recorded in knowledge_processed_evidence.
 * - Failure-isolated: only marks evidence processed after consolidation completes without throwing.
 */
import { proposeKnowledgeOps } from './knowledge-admission.mjs';
import { knowledgeRevisions, listDomains, listKnowledge } from './knowledge.mjs';
import { fingerprint, planAndCommit } from './commit-gate.mjs';
import { splitKnowledgeOps, stageKnowledgeChanges } from './knowledge-proposals.mjs';
import { getDb } from './memory.mjs';

export function resolveActiveDomain({ domain, db = getDb() } = {}) {
  const configured = String(domain || process.env.STEVE_KNOWLEDGE_DOMAIN || '').trim();
  const registered = listDomains({ db });
  if (configured) {
    if (!registered.some((d) => d.id === configured)) throw new Error(`Configured knowledge domain "${configured}" is not registered.`);
    return configured;
  }
  return registered[0]?.id || null;
}

export function filterUnprocessedEvidence(domain, evidence = [], { db = getDb() } = {}) {
  const seen = new Set(
    db.prepare('SELECT ref FROM knowledge_processed_evidence WHERE domain = ?').all(domain).map((r) => r.ref),
  );
  return evidence.filter((e) => e?.ref && !seen.has(String(e.ref)));
}

export function markEvidenceProcessed(domain, evidence = [], { runId = null, db = getDb() } = {}) {
  if (!evidence.length) return;
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO knowledge_processed_evidence (domain, ref, run_id, processed_at)
    VALUES (?, ?, ?, ?)
  `);
  for (const e of evidence) {
    if (e?.ref) stmt.run(domain, String(e.ref), runId, now);
  }
}

/**
 * Learn from evidence not yet learned from (2026-12-22, Brad: inference runs concurrently, commits are serialized).
 * One model call plans the changes outside any transaction. The commit then runs in one transaction (commit-gate.mjs):
 * it checks that no principle changed since the plan read the library (otherwise it plans again), attaches the
 * evidence that only adds support or contradiction, stages every belief change as a proposal for Brad
 * (knowledge-proposals.mjs), marks the evidence processed, and records the job, so a retried job commits once.
 * A failed call or an unreadable reply leaves the evidence unconsumed. A clean "nothing to learn" consumes it.
 */
export async function consolidateDomainKnowledge({
  domain,
  evidence = [],
  summaryText = '',
  runId = null,
  callModel,
  maxEvidence = Infinity,
  jobKey = null,
  game = null,
  exchangeId = null,
  db = getDb(),
} = {}) {
  const activeDomain = resolveActiveDomain({ domain, db });
  if (!activeDomain) return { domain: null, attached: [], proposed: [], rejected: [], processedCount: 0, remaining: 0, rawOutput: '', summary: 'No knowledge domain registered.' };
  let remaining = 0;
  let processedCount = 0;
  let rawOutput = '';
  let held = [];
  const outcome = await planAndCommit(db, {
    jobKey: jobKey ?? `knowledge:${activeDomain}:${fingerprint(filterUnprocessedEvidence(activeDomain, evidence, { db }).slice(0, maxEvidence).map((e) => e.ref))}`,
    kind: 'knowledge',
    plan: async () => {
      const unprocessed = filterUnprocessedEvidence(activeDomain, evidence, { db });
      const fresh = unprocessed.slice(0, maxEvidence);
      remaining = unprocessed.length - fresh.length;
      processedCount = fresh.length;
      if (!fresh.length) return { skip: { attached: [], proposed: [], rejected: [] } };
      const read = fingerprint(knowledgeRevisions(activeDomain, { db }));
      const byId = new Map(listKnowledge({ domain: activeDomain }, { db }).map((n) => [n.id, n]));
      const proposal = await proposeKnowledgeOps({
        domain: activeDomain,
        evidence: fresh,
        summaryText: summaryText || `Sleep consolidation for domain "${activeDomain}". Review new evidence against existing principles using the evidence hierarchy.`,
        callModel,
        db,
      });
      rawOutput = proposal.rawOutput;
      held = proposal.held ?? [];
      const split = splitKnowledgeOps(proposal.ops, byId);
      return {
        check: (d) => (fingerprint(knowledgeRevisions(activeDomain, { db: d })) === read ? null : 'a principle changed while this pass was planned'),
        apply: (d) => {
          const staged = stageKnowledgeChanges(d, { domain: activeDomain, ...split, byId, game, exchangeId });
          const rejected = [...proposal.rejected, ...staged.rejected];
          if (proposal.proposed && !staged.attached.length && !staged.proposed.length) {
            throw new Error(`None of the model’s ${proposal.proposed} knowledge change(s) could be used (${rejected.map((r) => r.reason).join(' ')}), so no evidence was used.`);
          }
          markEvidenceProcessed(activeDomain, fresh, { runId, db: d });
          return { attached: staged.attached, proposed: staged.proposed, rejected };
        },
      };
    },
  });
  const out = outcome.result ?? { attached: [], proposed: [], rejected: [] };
  if (outcome.skipped) processedCount = 0;
  const parts = [out.attached.length && `${out.attached.length} principle${out.attached.length === 1 ? '' : 's'} got new evidence`,
    out.proposed.length && `${out.proposed.length} change${out.proposed.length === 1 ? '' : 's'} proposed for review`].filter(Boolean);
  return {
    domain: activeDomain,
    processedCount,
    remaining,
    replayed: Boolean(outcome.replayed),
    attached: out.attached,
    proposed: out.proposed,
    rejected: out.rejected,
    held,
    rawOutput,
    summary: outcome.skipped ? 'No new evidence to consolidate.' : parts.length ? `${parts.join('; ')}.` : 'No knowledge changes.',
  };
}
