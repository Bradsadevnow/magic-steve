/**
 * Phase 5: Unified Sleep consolidation for Domain Knowledge.
 * - Domain-independent: resolves the active domain from runtime configuration or registered domains.
 * - Incremental: skips evidence already recorded in knowledge_processed_evidence.
 * - Failure-isolated: only marks evidence processed after consolidation completes without throwing.
 */
import { admitKnowledgeFromEvidence } from './knowledge-admission.mjs';
import { listDomains, listKnowledge } from './knowledge.mjs';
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

export async function consolidateDomainKnowledge({
  domain,
  evidence = [],
  summaryText = '',
  runId = null,
  callModel,
  db = getDb(),
} = {}) {
  const activeDomain = resolveActiveDomain({ domain, db });
  if (!activeDomain) return { domain: null, applied: [], rejected: [], processedCount: 0, rawOutput: '', summary: 'No knowledge domain registered.' };

  const fresh = filterUnprocessedEvidence(activeDomain, evidence, { db });
  if (!fresh.length) {
    return { domain: activeDomain, applied: [], rejected: [], processedCount: 0, rawOutput: '', summary: 'No new evidence to consolidate.' };
  }

  const beforeCount = listKnowledge({ domain: activeDomain }, { db }).length;
  const out = await admitKnowledgeFromEvidence({
    domain: activeDomain,
    evidence: fresh,
    summaryText: summaryText || `Sleep consolidation for domain "${activeDomain}". Review new evidence against existing principles using the evidence hierarchy.`,
    source: 'sleep',
    callModel,
    db,
  });
  markEvidenceProcessed(activeDomain, fresh, { runId, db });
  const afterCount = listKnowledge({ domain: activeDomain }, { db }).length;
  return {
    domain: activeDomain,
    processedCount: fresh.length,
    ...out,
    summary: out.applied.length
      ? `${out.applied.length} knowledge update${out.applied.length === 1 ? '' : 's'} (${afterCount - beforeCount >= 0 ? `+${afterCount - beforeCount}` : afterCount - beforeCount} active nodes).`
      : 'No knowledge changes.',
  };
}
