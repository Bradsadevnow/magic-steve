/**
 * Generic Domain Knowledge (semantic memory) engine.
 * Separate from episodic memory (ltm_facts) and personal identity/preferences.
 * Zero domain-specific hardcoding: domains register their own buckets and topics.
 * All node mutations and revision ledger appends execute atomically in one SQLite transaction.
 */
import crypto from 'node:crypto';
import { getDb } from './memory.mjs';
import { normalizeScope } from './knowledge-scope.mjs';

export const KNOWLEDGE_OPS = [
  'establish',
  'reinforce',
  'refine',
  'add_exception',
  'contest',
  'merge',
  'supersede',
  'identify_gap',
  'revert',
  // Evidence admission without a belief change (2026-12-22, Brad): attach adds a supporting or contradictory evidence
  // ref and changes nothing else. promote moves a hypothesis to supported, and only a reviewed proposal applies it.
  'attach',
  'promote',
];

export const STANDINGS = ['hypothesis', 'supported', 'contested', 'gap', 'superseded'];

const parseJson = (text, fallback) => {
  try { return JSON.parse(text); } catch { return fallback; }
};

/**
 * Runs fn in one transaction. Inside a caller's transaction it becomes a savepoint, so a caller can apply several
 * operations and mark their evidence as one unit (2026-12-14, Brad: evidence is consumed only when the update commits).
 */
export function runInTx(db, fn) {
  if (db.isTransaction) {
    const name = `k_${Math.random().toString(36).slice(2, 10)}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch { /* the outer transaction decides */ }
      throw err;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

/**
 * Both sides of a principle (2026-12-14, Brad: keep the tension rather than replacing understanding with the latest
 * game). Evidence tagged contradictory counts against it; everything else counts for it.
 */
export function tensionOf(refs = []) {
  const against = refs.filter((r) => r && typeof r === 'object' && r.stance === 'contradictory').length;
  return { supporting: refs.length - against, contradicting: against };
}

function hydrateNode(row) {
  if (!row) return null;
  return {
    id: row.id,
    domain: row.domain,
    buckets: parseJson(row.buckets_json, []),
    scope: normalizeScope(parseJson(row.scope_json ?? '{}', {})),
    topic: row.topic,
    title: row.title,
    principle: row.principle,
    reasoning: row.reasoning,
    conditions: row.conditions,
    exceptions: parseJson(row.exceptions_json, []),
    standing: row.standing,
    superseded_by: row.superseded_by ?? null,
    merged_into: row.merged_into ?? null,
    evidence_refs: parseJson(row.evidence_refs_json, []),
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// One piece of evidence counts once per stance, however its fields were ordered or summarized (2026-12-22).
const refKey = (r) => (r && typeof r === 'object' ? `${r.ref}\u0000${r.stance ?? ''}` : String(r));

function mergeRefs(existing, incoming) {
  const seen = new Set(existing.map(refKey));
  const out = [...existing];
  for (const r of incoming) {
    const key = refKey(r);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function mergeExceptions(existing, incoming) {
  const seen = new Set(existing.map((e) => String(e).trim().toLowerCase()));
  const out = [...existing];
  for (const e of incoming) {
    const clean = String(e || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/** Register (or update the structure of) a knowledge domain without touching any existing knowledge nodes. */
export function registerDomain(domain, { db = getDb() } = {}) {
  const id = String(domain?.id || '').trim();
  const label = String(domain?.label || '').trim();
  const buckets = Array.isArray(domain?.buckets) ? domain.buckets : [];
  if (!id || !label) throw new Error('Domain needs id and label.');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO knowledge_domains (id, label, buckets_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET label = excluded.label, buckets_json = excluded.buckets_json, updated_at = excluded.updated_at
  `).run(id, label, JSON.stringify(buckets), now, now);
  return { id, label, buckets };
}

export function listDomains({ db = getDb() } = {}) {
  return db.prepare('SELECT id, label, buckets_json, created_at, updated_at FROM knowledge_domains ORDER BY created_at, id')
    .all()
    .map((r) => ({ id: r.id, label: r.label, buckets: parseJson(r.buckets_json, []), created_at: r.created_at, updated_at: r.updated_at }));
}

function appStatsFor(db, nodeId) {
  const rows = db.prepare('SELECT revision, retrieved, applied, adhered, outcome FROM knowledge_applications WHERE node_id = ?').all(nodeId);
  const retrieved = rows.filter((r) => r.retrieved).length;
  const applied = rows.filter((r) => r.applied === 1).length;
  const adheredRows = rows.filter((r) => r.adhered !== null);
  const adhered = adheredRows.filter((r) => r.adhered === 1).length;
  const adherence_pct = adheredRows.length ? Math.round((adhered / adheredRows.length) * 100) : null;
  const outcomes = {};
  for (const r of rows) {
    if (r.outcome) outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1;
  }
  return { retrieved, applied, adhered, adherence_judged: adheredRows.length, adherence_pct, outcomes };
}

export function listKnowledge({ domain, bucket, topic, standing, includeSuperseded = false } = {}, { db = getDb() } = {}) {
  const clauses = [];
  const params = [];
  if (domain) { clauses.push('domain = ?'); params.push(domain); }
  if (topic) { clauses.push('LOWER(topic) = LOWER(?)'); params.push(topic); }
  if (standing) { clauses.push('standing = ?'); params.push(standing); }
  else if (!includeSuperseded) { clauses.push("standing <> 'superseded'"); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM knowledge_nodes ${where} ORDER BY updated_at DESC, id`).all(...params).map(hydrateNode);
  const filtered = bucket
    ? rows.filter((n) => n.buckets.some((b) => String(b).toLowerCase() === String(bucket).toLowerCase()))
    : rows;
  const lastContest = db.prepare("SELECT reason FROM knowledge_revisions WHERE node_id = ? AND op = 'contest' ORDER BY revision DESC, id DESC LIMIT 1");
  return filtered.map((n) => ({ ...n, track_record: appStatsFor(db, n.id), tension: {
    ...tensionOf(n.evidence_refs), ...(n.standing === 'contested' && { reason: lastContest.get(n.id)?.reason ?? '' }) } }));
}

export function getKnowledgeNode(id, { db = getDb() } = {}) {
  const row = db.prepare('SELECT * FROM knowledge_nodes WHERE id = ?').get(id);
  if (!row) return null;
  const node = hydrateNode(row);
  const revisions = db.prepare('SELECT * FROM knowledge_revisions WHERE node_id = ? ORDER BY revision ASC, id ASC')
    .all(id)
    .map((r) => ({
      id: r.id,
      node_id: r.node_id,
      revision: r.revision,
      op: r.op,
      reason: r.reason,
      evidence_refs: parseJson(r.evidence_refs_json, []),
      before: r.before_json ? parseJson(r.before_json, null) : null,
      after: parseJson(r.after_json, null),
      source: r.source,
      created_at: r.created_at,
    }));
  const applications = db.prepare('SELECT * FROM knowledge_applications WHERE node_id = ? ORDER BY id DESC LIMIT 100').all(id);
  return {
    ...node,
    track_record: appStatsFor(db, id),
    revisions,
    applications,
  };
}

/** Return a domain's bucket/topic tree populated with any matching knowledge nodes (empty slots stay unpopulated). */
export function getDomainTree(domainId, { db = getDb() } = {}) {
  const row = db.prepare('SELECT * FROM knowledge_domains WHERE id = ?').get(domainId);
  if (!row) return null;
  const buckets = parseJson(row.buckets_json, []);
  const nodes = listKnowledge({ domain: domainId }, { db });
  const populatedBuckets = buckets.map((b) => {
    const bMatch = (n) => n.buckets.some((nb) => String(nb).toLowerCase() === String(b.id).toLowerCase() || String(nb).toLowerCase() === String(b.label).toLowerCase());
    const topics = (b.topics || []).map((t) => {
      const matching = nodes.filter((n) => bMatch(n) && (n.topic.toLowerCase() === String(t.id).toLowerCase() || n.topic.toLowerCase() === String(t.label).toLowerCase()));
      return { ...t, nodes: matching, count: matching.length, unpopulated: matching.length === 0 };
    });
    const bucketNodes = nodes.filter(bMatch);
    return { ...b, topics, count: bucketNodes.length };
  });
  return { id: row.id, label: row.label, total_nodes: nodes.length, buckets: populatedBuckets, nodes };
}

/**
 * Atomically apply one knowledge operation and append its revision receipt in the same SQLite transaction.
 * Every operation requires `reason` and (except `revert`) non-empty `evidence_refs`.
 */
export function applyKnowledgeOp(input, { db = getDb() } = {}) {
  const op = String(input?.op || '').trim();
  const reason = String(input?.reason || '').trim();
  const source = String(input?.source || 'system').trim();
  const evidenceRefs = Array.isArray(input?.evidence_refs) ? input.evidence_refs.filter(Boolean) : [];

  if (!KNOWLEDGE_OPS.includes(op)) throw new Error(`Unknown knowledge operation: ${op}`);
  if (!reason) throw new Error(`Knowledge operation "${op}" requires a reason.`);
  if (op !== 'revert' && !evidenceRefs.length) throw new Error(`Knowledge operation "${op}" requires evidence_refs.`);

  const now = new Date().toISOString();

  return runInTx(db, () => {
    const insertRev = db.prepare(`
      INSERT INTO knowledge_revisions (node_id, revision, op, reason, evidence_refs_json, before_json, after_json, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    if (op === 'establish' || op === 'identify_gap') {
      const domain = String(input?.domain || '').trim();
      const topic = String(input?.topic || '').trim();
      const title = String(input?.title || topic || '').trim();
      const principle = String(input?.principle || '').trim();
      if (!domain) throw new Error(`${op} requires a domain.`);
      if (!topic) throw new Error(`${op} requires a topic.`);
      if (!principle) throw new Error(`${op} requires a principle (or gap description).`);
      const domExists = db.prepare('SELECT id FROM knowledge_domains WHERE id = ?').get(domain);
      if (!domExists) throw new Error(`Unknown domain: ${domain}`);

      const id = String(input?.id || `k_${crypto.randomUUID().slice(0, 12)}`);
      const buckets = Array.isArray(input?.buckets) ? input.buckets.map((b) => String(b).trim()).filter(Boolean) : [];
      const exceptions = Array.isArray(input?.exceptions) ? mergeExceptions([], input.exceptions) : [];
      const standing = op === 'identify_gap' ? 'gap' : (STANDINGS.includes(input?.standing) ? input.standing : 'hypothesis');
      const node = {
        id, domain, buckets, scope: normalizeScope(input?.scope), topic, title, principle,
        reasoning: String(input?.reasoning || '').trim(),
        conditions: String(input?.conditions || '').trim(),
        exceptions, standing, superseded_by: null, merged_into: null,
        evidence_refs: evidenceRefs, revision: 1, created_at: now, updated_at: now,
      };
      db.prepare(`
        INSERT INTO knowledge_nodes (id, domain, buckets_json, scope_json, topic, title, principle, reasoning, conditions, exceptions_json, standing, superseded_by, merged_into, evidence_refs_json, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?)
      `).run(
        node.id, node.domain, JSON.stringify(node.buckets), JSON.stringify(node.scope), node.topic, node.title, node.principle,
        node.reasoning, node.conditions, JSON.stringify(node.exceptions), node.standing,
        JSON.stringify(node.evidence_refs), node.created_at, node.updated_at,
      );
      insertRev.run(node.id, 1, op, reason, JSON.stringify(evidenceRefs), null, JSON.stringify(node), source, now);
      return node;
    }

    const nodeId = String(input?.node_id || input?.id || '').trim();
    if (!nodeId) throw new Error(`${op} requires node_id.`);
    const existingRow = db.prepare('SELECT * FROM knowledge_nodes WHERE id = ?').get(nodeId);
    if (!existingRow) throw new Error(`Knowledge node not found: ${nodeId}`);
    const before = hydrateNode(existingRow);

    if (op === 'revert') {
      const targetRev = Number(input?.target_revision);
      if (!Number.isInteger(targetRev) || targetRev < 1) throw new Error('revert requires a valid target_revision.');
      const revRow = db.prepare('SELECT after_json FROM knowledge_revisions WHERE node_id = ? AND revision = ?').get(nodeId, targetRev);
      if (!revRow) throw new Error(`Revision ${targetRev} not found for ${nodeId}.`);
      const snap = parseJson(revRow.after_json, null);
      if (!snap) throw new Error('Corrupt revision snapshot.');
      const nextRev = before.revision + 1;
      const after = {
        ...before,
        buckets: snap.buckets, scope: normalizeScope(snap.scope), topic: snap.topic, title: snap.title, principle: snap.principle,
        reasoning: snap.reasoning, conditions: snap.conditions, exceptions: snap.exceptions,
        standing: snap.standing, superseded_by: snap.superseded_by ?? null, merged_into: snap.merged_into ?? null,
        evidence_refs: snap.evidence_refs, revision: nextRev, updated_at: now,
      };
      db.prepare(`
        UPDATE knowledge_nodes SET buckets_json = ?, scope_json = ?, topic = ?, title = ?, principle = ?, reasoning = ?, conditions = ?,
          exceptions_json = ?, standing = ?, superseded_by = ?, merged_into = ?, evidence_refs_json = ?, revision = ?, updated_at = ?
        WHERE id = ?
      `).run(
        JSON.stringify(after.buckets), JSON.stringify(normalizeScope(after.scope)), after.topic, after.title, after.principle, after.reasoning, after.conditions,
        JSON.stringify(after.exceptions), after.standing, after.superseded_by, after.merged_into,
        JSON.stringify(after.evidence_refs), nextRev, now, nodeId,
      );
      insertRev.run(nodeId, nextRev, 'revert', reason, JSON.stringify(evidenceRefs), JSON.stringify(before), JSON.stringify(after), source, now);
      return after;
    }

    if (op === 'merge') {
      const targetId = String(input?.target_id || '').trim();
      if (!targetId || targetId === nodeId) throw new Error('merge requires a distinct target_id.');
      const targetRow = db.prepare('SELECT * FROM knowledge_nodes WHERE id = ?').get(targetId);
      if (!targetRow) throw new Error(`Target node not found: ${targetId}`);
      const targetBefore = hydrateNode(targetRow);
      const srcNextRev = before.revision + 1;
      const tgtNextRev = targetBefore.revision + 1;
      const srcAfter = { ...before, standing: 'superseded', merged_into: targetId, revision: srcNextRev, updated_at: now };
      const tgtAfter = {
        ...targetBefore,
        exceptions: mergeExceptions(targetBefore.exceptions, before.exceptions),
        evidence_refs: mergeRefs(targetBefore.evidence_refs, [...before.evidence_refs, ...evidenceRefs]),
        ...(input?.principle ? { principle: String(input.principle).trim() } : {}),
        revision: tgtNextRev,
        updated_at: now,
      };
      db.prepare('UPDATE knowledge_nodes SET standing = ?, merged_into = ?, revision = ?, updated_at = ? WHERE id = ?')
        .run('superseded', targetId, srcNextRev, now, nodeId);
      insertRev.run(nodeId, srcNextRev, 'merge', reason, JSON.stringify(evidenceRefs), JSON.stringify(before), JSON.stringify(srcAfter), source, now);

      db.prepare('UPDATE knowledge_nodes SET principle = ?, exceptions_json = ?, evidence_refs_json = ?, revision = ?, updated_at = ? WHERE id = ?')
        .run(tgtAfter.principle, JSON.stringify(tgtAfter.exceptions), JSON.stringify(tgtAfter.evidence_refs), tgtNextRev, now, targetId);
      insertRev.run(targetId, tgtNextRev, 'merge', `Merged ${nodeId}: ${reason}`, JSON.stringify(evidenceRefs), JSON.stringify(targetBefore), JSON.stringify(tgtAfter), source, now);
      return { source: srcAfter, target: tgtAfter };
    }

    const nextRev = before.revision + 1;
    let after = { ...before, revision: nextRev, updated_at: now };

    if (op === 'attach') {
      const stance = input?.stance === 'contradictory' ? 'contradictory' : 'supporting';
      const tagged = evidenceRefs.map((r) => (typeof r === 'object' ? { ...r, stance } : { ref: r, stance }));
      after.evidence_refs = mergeRefs(before.evidence_refs, tagged);
    } else if (op === 'promote') {
      if (before.standing !== 'hypothesis') throw new Error(`Only a hypothesis can be promoted; this one is ${before.standing}.`);
      after.standing = 'supported';
      const tagged = evidenceRefs.map((r) => (typeof r === 'object' ? { stance: 'supporting', ...r } : { ref: r, stance: 'supporting' }));
      after.evidence_refs = mergeRefs(before.evidence_refs, tagged);
    } else if (op === 'reinforce') {
      // Reinforcing evidence is marked supporting, so a contested principle keeps both sides on record.
      const tagged = evidenceRefs.map((r) => (typeof r === 'object' ? { stance: 'supporting', ...r } : { ref: r, stance: 'supporting' }));
      after.evidence_refs = mergeRefs(before.evidence_refs, tagged);
      if (before.standing === 'hypothesis' && input?.promote !== false) after.standing = 'supported';
    } else if (op === 'refine') {
      if (input?.title) after.title = String(input.title).trim();
      if (input?.topic) after.topic = String(input.topic).trim();
      if (Array.isArray(input?.buckets)) after.buckets = input.buckets.map((b) => String(b).trim()).filter(Boolean);
      if (input?.scope && typeof input.scope === 'object') after.scope = normalizeScope(input.scope);
      if (input?.principle) after.principle = String(input.principle).trim();
      if (input?.reasoning !== undefined) after.reasoning = String(input.reasoning).trim();
      if (input?.conditions !== undefined) after.conditions = String(input.conditions).trim();
      if (STANDINGS.includes(input?.standing)) after.standing = input.standing;
      else if (before.standing === 'gap') after.standing = 'hypothesis';
      after.evidence_refs = mergeRefs(before.evidence_refs, evidenceRefs);
    } else if (op === 'add_exception') {
      const added = Array.isArray(input?.exceptions) ? input.exceptions : [input?.exception];
      const nextExceptions = mergeExceptions(before.exceptions, added);
      if (nextExceptions.length === before.exceptions.length) throw new Error('add_exception requires at least one new exception.');
      after.exceptions = nextExceptions;
      after.evidence_refs = mergeRefs(before.evidence_refs, evidenceRefs);
    } else if (op === 'contest') {
      after.standing = 'contested';
      const tagged = evidenceRefs.map((r) => (typeof r === 'object' ? { stance: 'contradictory', ...r } : { ref: r, stance: 'contradictory' }));
      after.evidence_refs = mergeRefs(before.evidence_refs, tagged);
    } else if (op === 'supersede') {
      after.standing = 'superseded';
      after.superseded_by = input?.superseded_by ? String(input.superseded_by).trim() : null;
      after.evidence_refs = mergeRefs(before.evidence_refs, evidenceRefs);
    }

    db.prepare(`
      UPDATE knowledge_nodes SET buckets_json = ?, scope_json = ?, topic = ?, title = ?, principle = ?, reasoning = ?, conditions = ?,
        exceptions_json = ?, standing = ?, superseded_by = ?, merged_into = ?, evidence_refs_json = ?, revision = ?, updated_at = ?
      WHERE id = ?
    `).run(
      JSON.stringify(after.buckets), JSON.stringify(normalizeScope(after.scope)), after.topic, after.title, after.principle, after.reasoning, after.conditions,
      JSON.stringify(after.exceptions), after.standing, after.superseded_by, after.merged_into,
      JSON.stringify(after.evidence_refs), nextRev, now, nodeId,
    );
    insertRev.run(nodeId, nextRev, op, reason, JSON.stringify(evidenceRefs), JSON.stringify(before), JSON.stringify(after), source, now);
    return after;
  });
}

/** The fingerprint of a domain's library as a plan reads it: every node's id and revision (commit-gate.mjs). */
export function knowledgeRevisions(domain, { db = getDb() } = {}) {
  return db.prepare('SELECT id, revision FROM knowledge_nodes WHERE domain = ? ORDER BY id').all(domain)
    .map((row) => [row.id, row.revision]);
}

/** Record revision-specific retrieval, application, adherence, and observed outcome. */
export function recordApplication({
  node_id, revision, domain, ref_id = '', retrieved = 1, applied = null, adhered = null, outcome = null, note = '',
}, { db = getDb() } = {}) {
  const node = db.prepare('SELECT id, domain, revision FROM knowledge_nodes WHERE id = ?').get(node_id);
  if (!node) throw new Error(`Knowledge node not found: ${node_id}`);
  const rev = Number.isInteger(revision) ? revision : node.revision;
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO knowledge_applications (node_id, revision, domain, ref_id, retrieved, applied, adhered, outcome, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    node.id, rev, domain || node.domain, String(ref_id || ''),
    retrieved ? 1 : 0,
    applied == null ? null : (applied ? 1 : 0),
    adhered == null ? null : (adhered ? 1 : 0),
    outcome ? String(outcome) : null,
    String(note || '').slice(0, 400),
    now,
  );
  return { id: Number(info.lastInsertRowid), node_id: node.id, revision: rev, domain: domain || node.domain, ref_id, created_at: now };
}
