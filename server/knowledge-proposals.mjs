// The admission boundary for domain knowledge (Brad, 2026-12-22): "Evidence can accumulate autonomously. Changes to
// what the system believes should cross the admission boundary."
//
// A knowledge pass splits what the model proposed in two:
// - evidence admission, applied in the pass: a cited, checked evidence ref attaches to an existing principle as
//   supporting or contradictory (op attach). The principle's wording, conditions, exceptions and standing stay as they are.
// - belief changes, staged for Brad: a new principle or gap, a refinement, an exception, a contest of its standing, and
//   promotion of a hypothesis to supported. Each waits in the Library until he approves or rejects it.
//
// A new principle is always born a hypothesis, whatever standing the model named. Approval checks that the principle
// still reads the way it did when the change was proposed; if it doesn't, the proposal is marked stale, not applied.
import { applyKnowledgeOp, getKnowledgeNode } from './knowledge.mjs';
import { getDb } from './memory.mjs';
import { commitOnce } from './commit-gate.mjs';

export function ensureKnowledgeProposals(d = getDb()) {
  d.exec(`CREATE TABLE IF NOT EXISTS knowledge_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain TEXT NOT NULL,
    op TEXT NOT NULL,
    node_id TEXT,
    op_json TEXT NOT NULL,
    based_on_json TEXT,
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'learning',
    game TEXT,
    exchange_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    why TEXT,
    created_at TEXT NOT NULL,
    reviewed_at TEXT
  )`);
}

/** What a principle says, as far as belief goes. A change in any of these makes a proposal about it stale. */
const beliefOf = (node) => (node ? {
  standing: node.standing, principle: node.principle, conditions: node.conditions ?? '', exceptions: node.exceptions ?? [],
  title: node.title, revision: node.revision,
} : null);
const sameBelief = (a, b) => a && b && a.standing === b.standing && a.principle === b.principle
  && a.conditions === b.conditions && JSON.stringify(a.exceptions) === JSON.stringify(b.exceptions);

/**
 * Splits checked ops (proposeKnowledgeOps) into evidence to attach now and belief changes to propose. `byId` maps node
 * ids to the nodes as the plan read them.
 */
export function splitKnowledgeOps(ops, byId) {
  const attach = [];
  const propose = [];
  for (const op of ops) {
    const target = op.node_id ? byId.get(String(op.node_id)) : null;
    const refs = op.evidence_refs ?? [];
    if (op.op === 'reinforce') {
      if (target) attach.push({ op: 'attach', node_id: target.id, stance: 'supporting', reason: op.reason, evidence_refs: refs });
      if (target?.standing === 'hypothesis' && op.promote !== false) propose.push({ ...op, op: 'promote' });
    } else if (op.op === 'contest') {
      if (target) attach.push({ op: 'attach', node_id: target.id, stance: 'contradictory', reason: op.reason, evidence_refs: refs });
      propose.push(op);
    } else if (op.op === 'add_exception') {
      if (target) attach.push({ op: 'attach', node_id: target.id, stance: 'contradictory', reason: op.reason, evidence_refs: refs });
      propose.push(op);
    } else if (op.op === 'establish') {
      propose.push({ ...op, standing: 'hypothesis' });
    } else {
      propose.push(op);
    }
  }
  return { attach, propose };
}

/** Applies the attachments and stages the proposals. Call inside the commit's transaction. */
export function stageKnowledgeChanges(d, { domain, attach = [], propose = [], byId, game = null, exchangeId = null, source = 'learning' }) {
  ensureKnowledgeProposals(d);
  const attached = [];
  const rejected = [];
  for (const op of attach) {
    try {
      attached.push(applyKnowledgeOp({ ...op, domain, source }, { db: d }).id);
    } catch (error) {
      rejected.push({ op, reason: error.message });
    }
  }
  const now = new Date().toISOString();
  const insert = d.prepare(`INSERT INTO knowledge_proposals (domain, op, node_id, op_json, based_on_json, reason, source, game, exchange_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`);
  const proposed = [];
  for (const op of propose) {
    const target = op.node_id ? byId.get(String(op.node_id)) : null;
    if (op.node_id && !target) { rejected.push({ op, reason: `Knowledge node not found: ${op.node_id}` }); continue; }
    const id = Number(insert.run(domain, op.op, target?.id ?? null, JSON.stringify(op), target ? JSON.stringify(beliefOf(target)) : null,
      String(op.reason || '').slice(0, 1000), source, game, exchangeId, now).lastInsertRowid);
    proposed.push(id);
  }
  return { attached, proposed, rejected };
}

export function listKnowledgeProposals({ domain = null, status = 'pending' } = {}, { db = getDb() } = {}) {
  ensureKnowledgeProposals(db);
  const rows = db.prepare(`SELECT * FROM knowledge_proposals WHERE (? IS NULL OR domain = ?) AND (? IS NULL OR status = ?) ORDER BY id DESC`)
    .all(domain, domain, status, status);
  return rows.map((row) => {
    let op = {};
    try { op = JSON.parse(row.op_json); } catch { op = {}; }
    const node = row.node_id ? getKnowledgeNode(row.node_id, { db }) : null;
    return {
      id: row.id, domain: row.domain, op: row.op, node_id: row.node_id, status: row.status, why: row.why, reason: row.reason,
      game: row.game, exchange_id: row.exchange_id, created_at: row.created_at, reviewed_at: row.reviewed_at,
      change: {
        title: op.title ?? node?.title ?? null, principle: op.principle ?? null, conditions: op.conditions ?? null,
        exception: op.exception ?? (Array.isArray(op.exceptions) ? op.exceptions.join('; ') : null), topic: op.topic ?? null,
        evidence: (op.evidence_refs ?? []).map((r) => ({ ref: r.ref ?? r, summary: r.summary ?? '', authority: r.authority ?? null })),
      },
      node: node ? { id: node.id, title: node.title, principle: node.principle, standing: node.standing, revision: node.revision } : null,
    };
  });
}

/**
 * Brad's decision on one proposed belief change. Approval applies it in the same transaction as the status change and
 * the job record, so a retried approval applies once. A principle that changed since the proposal makes it stale.
 */
export function reviewKnowledgeProposal(id, decision, { db = getDb() } = {}) {
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Choose approved or rejected.');
  ensureKnowledgeProposals(db);
  const { result } = commitOnce(db, {
    jobKey: `knowledge_proposal:${Number(id)}:${decision}`,
    kind: 'knowledge_review',
    apply: (d) => {
      const row = d.prepare('SELECT * FROM knowledge_proposals WHERE id = ?').get(Number(id));
      if (!row) throw Object.assign(new Error('That proposal was not found.'), { status: 404 });
      if (row.status !== 'pending') throw Object.assign(new Error(`That proposal is already ${row.status}.`), { status: 409 });
      const now = new Date().toISOString();
      if (decision === 'rejected') {
        d.prepare("UPDATE knowledge_proposals SET status = 'rejected', reviewed_at = ? WHERE id = ?").run(now, row.id);
        return { id: row.id, status: 'rejected' };
      }
      const op = JSON.parse(row.op_json);
      if (row.node_id) {
        const node = getKnowledgeNode(row.node_id, { db: d });
        const was = JSON.parse(row.based_on_json || 'null');
        if (!node || node.standing === 'superseded' || !sameBelief(beliefOf(node), was)) {
          const why = !node ? 'The principle no longer exists.' : node.standing === 'superseded' ? 'The principle was superseded.'
            : 'The principle changed after this was proposed.';
          d.prepare("UPDATE knowledge_proposals SET status = 'stale', why = ?, reviewed_at = ? WHERE id = ?").run(why, now, row.id);
          return { id: row.id, status: 'stale', why };
        }
      }
      const applied = applyKnowledgeOp({ ...op, ...(op.op === 'establish' && { standing: 'hypothesis' }), domain: row.domain, source: 'review' }, { db: d });
      d.prepare("UPDATE knowledge_proposals SET status = 'approved', reviewed_at = ? WHERE id = ?").run(now, row.id);
      return { id: row.id, status: 'approved', node_id: applied?.id ?? row.node_id };
    },
  });
  return result;
}
