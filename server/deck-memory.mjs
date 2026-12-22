/**
 * Deck-scoped memory revisions and branches.
 * Ensures deck composition versions and memory revisions stay independent,
 * pinned revisions resolve to immutable historical snapshots, and branches
 * have explicit ancestry and full isolation from subsequent parent mutations.
 */
import crypto from 'node:crypto';
import { getDb } from './memory.mjs';

export function ensureDeckBranch(d, deckId, branch = 'main', { parentBranch = null, parentRevision = null } = {}) {
  if (!deckId) return null;
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const existing = d.prepare('SELECT * FROM deck_memory_branches WHERE deck_id = ? AND branch = ?').get(cleanDeck, cleanBranch);
  if (existing) return existing;
  const now = new Date().toISOString();
  d.prepare(`INSERT INTO deck_memory_branches (deck_id, branch, parent_branch, parent_revision, current_revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)`).run(cleanDeck, cleanBranch, parentBranch, parentRevision, now, now);
  return d.prepare('SELECT * FROM deck_memory_branches WHERE deck_id = ? AND branch = ?').get(cleanDeck, cleanBranch);
}

/**
 * Atomically advances (deck_id, branch) revision and snapshots active ltm_facts
 * into immutable deck_memory_revision_items. Must be called inside a transaction.
 */
export function commitDeckMemoryRevision(d, deckId, branch = 'main', reason = 'memory_update') {
  if (!deckId) return null;
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const row = ensureDeckBranch(d, cleanDeck, cleanBranch);
  const nextRev = Number(row.current_revision || 0) + 1;
  const now = new Date().toISOString();

  d.prepare('UPDATE deck_memory_branches SET current_revision = ?, updated_at = ? WHERE deck_id = ? AND branch = ?')
    .run(nextRev, now, cleanDeck, cleanBranch);
  d.prepare(`INSERT INTO deck_memory_revisions (deck_id, branch, revision, parent_branch, parent_revision, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(cleanDeck, cleanBranch, nextRev, row.parent_branch ?? null, row.parent_revision ?? null, String(reason || 'memory_update'), now);

  const activeFacts = d.prepare(`SELECT * FROM ltm_facts
    WHERE generation = 2 AND status = 'active' AND deck_id = ? AND memory_branch = ?
    ORDER BY id`).all(cleanDeck, cleanBranch);

  const insertItem = d.prepare(`INSERT INTO deck_memory_revision_items
    (deck_id, branch, revision, fact_id, key, fact, category, provenance, confidence, source_turn_ids, activity_refs_json, source_scope, kind, affect_json, moods_json, deck_version, card_names_json, evidence_status, catalog_check_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  for (const f of activeFacts) {
    insertItem.run(
      cleanDeck,
      cleanBranch,
      nextRev,
      f.id,
      f.key,
      f.fact,
      f.category,
      f.provenance,
      f.confidence,
      f.source_turn_ids || '[]',
      f.activity_refs_json || '[]',
      f.source_scope || 'operator',
      f.kind || 'fact',
      f.affect_json ?? null,
      f.moods_json ?? null,
      f.deck_version ?? null,
      f.card_names_json || '[]',
      f.evidence_status || 'untested_hypothesis',
      f.catalog_check_json ?? null,
      f.created_at || now,
    );
  }
  // Each memory's conditions travel with the snapshot a game pins (2026-12-22).
  d.prepare(`UPDATE deck_memory_revision_items SET applicability_json = (SELECT f.applicability_json FROM ltm_facts f WHERE f.id = fact_id)
    WHERE deck_id = ? AND branch = ? AND revision = ?`).run(cleanDeck, cleanBranch, nextRev);
  return nextRev;
}

/**
 * Reads an immutable historical revision snapshot (membership + exact fact content).
 */
export function getDeckMemoryRevision({ deckId, branch = 'main', revision = null, db = getDb() } = {}) {
  if (!deckId) return null;
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const branchRow = db.prepare('SELECT * FROM deck_memory_branches WHERE deck_id = ? AND branch = ?').get(cleanDeck, cleanBranch);
  if (!branchRow) return { deckId: cleanDeck, branch: cleanBranch, revision: 0, parentBranch: null, parentRevision: null, items: [] };
  const targetRev = revision == null ? Number(branchRow.current_revision || 0) : Number(revision);
  if (!Number.isInteger(targetRev) || targetRev < 0) throw new Error(`Invalid memory revision: ${revision}`);
  if (targetRev === 0) {
    return {
      deckId: cleanDeck,
      branch: cleanBranch,
      revision: 0,
      parentBranch: branchRow.parent_branch ?? null,
      parentRevision: branchRow.parent_revision ?? null,
      items: [],
    };
  }
  const revRow = db.prepare('SELECT * FROM deck_memory_revisions WHERE deck_id = ? AND branch = ? AND revision = ?')
    .get(cleanDeck, cleanBranch, targetRev);
  if (!revRow) throw new Error(`Memory revision ${cleanDeck}@${cleanBranch}#${targetRev} not found.`);
  const items = db.prepare(`SELECT * FROM deck_memory_revision_items
    WHERE deck_id = ? AND branch = ? AND revision = ?
    ORDER BY fact_id`).all(cleanDeck, cleanBranch, targetRev);
  return {
    deckId: cleanDeck,
    branch: cleanBranch,
    revision: targetRev,
    parentBranch: revRow.parent_branch ?? null,
    parentRevision: revRow.parent_revision ?? null,
    reason: revRow.reason,
    createdAt: revRow.created_at,
    items,
  };
}

/**
 * Creates an isolated memory branch from a historical revision of a parent branch.
 * Subsequent changes to the parent branch never affect this branch.
 */
export function createDeckMemoryBranch({ deckId, newBranch, fromBranch = 'main', fromRevision = null, db = getDb() } = {}) {
  if (!deckId) throw new Error('deckId is required to create a memory branch.');
  const cleanDeck = String(deckId);
  const cleanNew = String(newBranch || '').trim();
  if (!cleanNew || !/^[a-zA-Z0-9_.-]{1,64}$/u.test(cleanNew)) throw new Error('Invalid branch name.');
  const cleanParent = String(fromBranch || 'main');

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT 1 FROM deck_memory_branches WHERE deck_id = ? AND branch = ?').get(cleanDeck, cleanNew);
    if (existing) throw new Error(`Branch "${cleanNew}" already exists for ${cleanDeck}.`);
    const snapshot = getDeckMemoryRevision({ deckId: cleanDeck, branch: cleanParent, revision: fromRevision, db });
    const parentRev = snapshot.revision;
    const now = new Date().toISOString();

    ensureDeckBranch(db, cleanDeck, cleanNew, { parentBranch: cleanParent, parentRevision: parentRev });

    const insertFact = db.prepare(`INSERT INTO ltm_facts
      (key, fact, category, provenance, confidence, status, proposal_id, digest, created_at, source_turn_ids, activity_refs_json, source_scope, kind, affect_json, moods_json, generation, deck_id, memory_branch, deck_version, card_names_json, evidence_status, catalog_check_json)
      VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?)`);

    for (const item of snapshot.items) {
      const copied = insertFact.run(
        item.key,
        item.fact,
        item.category,
        item.provenance,
        item.confidence,
        `branch:${cleanNew}:${item.fact_id}:${parentRev}`,
        item.created_at || now,
        item.source_turn_ids || '[]',
        item.activity_refs_json || '[]',
        item.source_scope || 'operator',
        item.kind || 'fact',
        item.affect_json ?? null,
        item.moods_json ?? null,
        cleanDeck,
        cleanNew,
        item.deck_version ?? null,
        item.card_names_json || '[]',
        item.evidence_status || 'untested_hypothesis',
        item.catalog_check_json ?? null,
      );
      if (item.applicability_json) db.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(item.applicability_json, Number(copied.lastInsertRowid));
    }

    const rev = commitDeckMemoryRevision(db, cleanDeck, cleanNew, `branch_from:${cleanParent}@${parentRev}`);
    db.exec('COMMIT');
    return { deckId: cleanDeck, branch: cleanNew, parentBranch: cleanParent, parentRevision: parentRev, revision: rev, itemCount: snapshot.items.length };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listDeckBranches(deckId, { db = getDb() } = {}) {
  if (!deckId) return [];
  return db.prepare('SELECT * FROM deck_memory_branches WHERE deck_id = ? ORDER BY created_at, branch').all(String(deckId));
}

export function listDeckMemoryRevisions({ deckId, branch = 'main', db = getDb() } = {}) {
  if (!deckId) return [];
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  return db.prepare(`SELECT r.revision, r.reason, r.created_at AS createdAt, r.parent_branch AS parentBranch, r.parent_revision AS parentRevision,
      (SELECT COUNT(*) FROM deck_memory_revision_items i WHERE i.deck_id = r.deck_id AND i.branch = r.branch AND i.revision = r.revision) AS memories
    FROM deck_memory_revisions r
    WHERE r.deck_id = ? AND r.branch = ?
    ORDER BY r.revision DESC`).all(cleanDeck, cleanBranch);
}

export function snapshotDeckMemory({ deckId, branch = 'main', label = '', db = getDb() } = {}) {
  if (!deckId) throw new Error('deckId is required to save a deck snapshot.');
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const cleanLabel = String(label || '').trim().slice(0, 48);
  const reason = cleanLabel ? `snapshot:${cleanLabel}` : 'manual_snapshot';
  db.exec('BEGIN IMMEDIATE');
  try {
    const rev = commitDeckMemoryRevision(db, cleanDeck, cleanBranch, reason);
    db.exec('COMMIT');
    return rev;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function clearDeckMemory({ deckId, branch = 'main', db = getDb() } = {}) {
  if (!deckId) throw new Error('deckId is required to clear deck memory.');
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare(`UPDATE ltm_facts SET status = 'retired' WHERE generation = 2 AND status = 'active' AND deck_id = ? AND memory_branch = ?`)
      .run(cleanDeck, cleanBranch);
    const rev = commitDeckMemoryRevision(db, cleanDeck, cleanBranch, 'clear');
    db.exec('COMMIT');
    return { cleared: Number(res.changes || 0), revision: rev };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function restoreDeckMemoryRevision({ deckId, branch = 'main', revision, db = getDb() } = {}) {
  if (!deckId) throw new Error('deckId is required to restore a deck snapshot.');
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const targetRev = Number(revision);
  if (!Number.isInteger(targetRev) || targetRev < 0) throw new Error('Choose a valid deck snapshot revision.');

  db.exec('BEGIN IMMEDIATE');
  try {
    const snapshot = getDeckMemoryRevision({ deckId: cleanDeck, branch: cleanBranch, revision: targetRev, db });
    const now = new Date().toISOString();
    db.prepare(`UPDATE ltm_facts SET status = 'retired' WHERE generation = 2 AND status = 'active' AND deck_id = ? AND memory_branch = ?`)
      .run(cleanDeck, cleanBranch);
    const insertFact = db.prepare(`INSERT INTO ltm_facts
      (key, fact, category, provenance, confidence, status, proposal_id, digest, created_at, source_turn_ids, activity_refs_json, source_scope, kind, affect_json, moods_json, generation, deck_id, memory_branch, deck_version, card_names_json, evidence_status, catalog_check_json)
      VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?)`);
    for (const item of snapshot.items) {
      const copied = insertFact.run(
        item.key,
        item.fact,
        item.category,
        item.provenance,
        item.confidence,
        `restore:${cleanDeck}:${cleanBranch}:r${targetRev}:${item.fact_id}:${now}`,
        item.created_at || now,
        item.source_turn_ids || '[]',
        item.activity_refs_json || '[]',
        item.source_scope || 'operator',
        item.kind || 'fact',
        item.affect_json ?? null,
        item.moods_json ?? null,
        cleanDeck,
        cleanBranch,
        item.deck_version ?? null,
        item.card_names_json || '[]',
        item.evidence_status || 'untested_hypothesis',
        item.catalog_check_json ?? null,
      );
      if (item.applicability_json) db.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(item.applicability_json, Number(copied.lastInsertRowid));
    }
    const rev = commitDeckMemoryRevision(db, cleanDeck, cleanBranch, `restore:r${targetRev}`);
    db.exec('COMMIT');
    return { restoredFrom: targetRev, revision: rev };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function insertScopedExchange({
  db,
  sessionId,
  activityId,
  activityRunId,
  activityContextId,
  title,
  deckId,
  branch,
  deckVersion,
  sourceKey,
  normalizedTurns,
}) {
  const existing = db.prepare('SELECT id FROM training_exchanges WHERE source_key = ?').get(sourceKey);
  if (existing) return { exchangeId: existing.id, replayed: true, sourceKey };

  db.exec('BEGIN IMMEDIATE');
  try {
    const again = db.prepare('SELECT id FROM training_exchanges WHERE source_key = ?').get(sourceKey);
    if (again) {
      db.exec('COMMIT');
      return { exchangeId: again.id, replayed: true, sourceKey };
    }
    const insertStm = db.prepare(`INSERT INTO stm_turns
      (session_id, role, content, created_at, consolidated, clear_disposition, activity_id, activity_run_id, activity_context_id, mode, conversation_title)
      VALUES (?, ?, ?, ?, 1, 'saved_for_training', ?, ?, ?, 'text', ?)`);
    const archiveTurns = [];
    const sourceTurnIds = [];
    for (const item of normalizedTurns) {
      const info = insertStm.run(
        sessionId,
        item.role,
        item.content,
        item.timestamp,
        activityId,
        activityRunId,
        activityContextId,
        title,
      );
      const turnId = Number(info.lastInsertRowid);
      sourceTurnIds.push(turnId);
      archiveTurns.push({
        id: turnId,
        role: item.role,
        content: item.content,
        created_at: item.timestamp,
        activity_id: activityId,
        activity_run_id: activityRunId,
        activity_context_id: activityContextId,
        generation: 2,
        ...(item.kind && { kind: item.kind }),
        ...(item.gameTurn != null && { game_turn: item.gameTurn }),
        ...(Array.isArray(item.decisions) && { decisions: item.decisions }),
        ...(Array.isArray(item.moments) && { moments: item.moments }),
      });
    }
    const activityRefs = [{
      activity_id: activityId,
      activity_run_id: activityRunId,
      activity_context_id: activityContextId,
    }];
    const saved = db.prepare(`INSERT INTO training_exchanges
      (session_id, source_turn_ids, activity_refs_json, turns_json, created_at, deck_id, memory_branch, deck_version, source_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        sessionId,
        JSON.stringify(sourceTurnIds),
        JSON.stringify(activityRefs),
        JSON.stringify(archiveTurns),
        new Date().toISOString(),
        deckId,
        branch,
        deckVersion ?? null,
        sourceKey,
      );
    db.exec('COMMIT');
    return { exchangeId: Number(saved.lastInsertRowid), replayed: false, sourceKey };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Idempotently archives a Workshop Brew conversation into training_exchanges
 * with full deck/branch/version provenance so existing extraction & admission can process it.
 */
export function fileWorkshopBrewExchange({
  deckId,
  deckName = 'Commander Deck',
  branch = 'main',
  deckVersion = null,
  turns = [],
  db = getDb(),
} = {}) {
  if (!deckId) throw new Error('deckId is required to file a Brew conversation.');
  if (!Array.isArray(turns) || !turns.length) throw new Error('No Brew conversation turns to extract.');
  const cleanDeck = String(deckId);
  const cleanBranch = String(branch || 'main');
  const now = new Date().toISOString();
  const normalizedTurns = [];
  for (const t of turns) {
    if (t.message) normalizedTurns.push({ role: 'user', content: String(t.message), timestamp: t.at || now });
    if (t.reply) normalizedTurns.push({ role: 'assistant', content: String(t.reply), timestamp: t.at || now });
  }
  if (!normalizedTurns.length) throw new Error('No Brew conversation text to extract.');

  const turnsHash = crypto.createHash('sha256')
    .update(JSON.stringify(normalizedTurns.map(({ role, content }) => ({ role, content }))))
    .digest('hex').slice(0, 20);
  const cleanVersion = Number.isInteger(deckVersion) ? deckVersion : null;
  return insertScopedExchange({
    db,
    sessionId: `workshop:${cleanDeck}:${cleanBranch}`,
    activityId: 'workshop_brew',
    activityRunId: cleanDeck,
    activityContextId: cleanVersion != null ? `v${cleanVersion}` : null,
    title: `Brew · ${deckName}`,
    deckId: cleanDeck,
    branch: cleanBranch,
    deckVersion: cleanVersion,
    sourceKey: `workshop_brew:${cleanDeck}:${cleanBranch}:${turnsHash}`,
    normalizedTurns,
  });
}

/**
 * Idempotently archives a completed Workshop/Commander game into training_exchanges
 * scoped to the game's deckId and memory branch so Deck Memory can extract from it.
 */
/**
 * Files a finished game for review (the lifecycle's filed stage, game-learning.mjs). A Workshop game is scoped to its
 * deck's memory; any other game is filed unscoped, into Steve's general memory. Filing the same game and revision twice
 * returns the first. A reprocess that changes the filed turns files a new revision, so the turns approved lessons point
 * at never change.
 */
export function fileGameExchange({
  gameId,
  deckId = null,
  deckName = 'Commander Deck',
  branch = 'main',
  deckVersion = null,
  turns = [],
  title = null,
  revision = 1,
  db = getDb(),
} = {}) {
  if (!gameId) return null;
  const cleanDeck = deckId ? String(deckId) : null;
  const cleanBranch = cleanDeck ? String(branch || 'main') : null;
  const now = new Date().toISOString();
  const normalizedTurns = (Array.isArray(turns) ? turns : [])
    .filter(t => t?.content)
    .map(t => ({
      role: t.role === 'user' || t.role === 'assistant' ? t.role : 'user',
      content: String(t.content),
      timestamp: t.timestamp || now,
      kind: t.kind,
      gameTurn: t.game_turn,
      decisions: t.decisions,
      moments: t.moments,
    }));
  if (!normalizedTurns.length) return null;
  const cleanVersion = Number.isInteger(deckVersion) ? deckVersion : null;
  const rev = Number.isInteger(revision) && revision > 1 ? `:r${revision}` : '';
  return insertScopedExchange({
    db,
    sessionId: `workshop_game:${gameId}`,
    activityId: 'magic_play',
    activityRunId: String(gameId),
    activityContextId: cleanVersion != null ? `v${cleanVersion}` : null,
    title: title || `Match · ${deckName}`,
    deckId: cleanDeck,
    branch: cleanBranch,
    deckVersion: cleanVersion,
    sourceKey: `workshop_game:${gameId}:${cleanDeck ?? 'general'}:${cleanBranch ?? 'main'}${rev}`,
    normalizedTurns,
  });
}

/**
 * Adds turns to a filed game that hasn't been extracted yet (its key moments and Steve's reflections). Turns already
 * there with the same kind and content are skipped, so running it twice adds nothing. Refuses once extraction has
 * started: proposals point at turn ids, and the record they cite must not change under them.
 */
export function appendGameTurns({ exchangeId, turns = [], db = getDb() } = {}) {
  const row = db.prepare('SELECT id, session_id, turns_json, source_turn_ids, activity_refs_json FROM training_exchanges WHERE id = ?').get(Number(exchangeId));
  if (!row) return null;
  if (db.prepare('SELECT 1 FROM memory_extractions WHERE exchange_id = ?').get(row.id)) {
    throw Object.assign(new Error('This game was already extracted. Reprocess it to add a new reflection.'), { status: 409 });
  }
  const archive = JSON.parse(row.turns_json);
  const have = new Set(archive.map(t => `${t.kind}\u0000${t.content}`));
  const fresh = turns.filter(t => t?.content && !have.has(`${t.kind}\u0000${t.content}`));
  if (!fresh.length) return { exchangeId: row.id, added: 0 };
  const ref = JSON.parse(row.activity_refs_json || '[]')[0] ?? {};
  const gameId = ref.activity_run_id ?? String(row.session_id).replace(/^workshop_game:/u, '');
  const title = db.prepare('SELECT conversation_title FROM stm_turns WHERE id = ?').get(archive[0]?.id)?.conversation_title ?? null;
  const now = new Date().toISOString();
  const ids = JSON.parse(row.source_turn_ids || '[]');
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare(`INSERT INTO stm_turns
      (session_id, role, content, created_at, consolidated, clear_disposition, activity_id, activity_run_id, activity_context_id, mode, conversation_title)
      VALUES (?, ?, ?, ?, 1, 'saved_for_training', ?, ?, ?, 'text', ?)`);
    for (const t of fresh) {
      const role = t.role === 'assistant' ? 'assistant' : 'user';
      const id = Number(insert.run(row.session_id, role, String(t.content), now, ref.activity_id ?? 'magic_play', gameId, ref.activity_context_id ?? null, title).lastInsertRowid);
      ids.push(id);
      archive.push({ id, role, content: String(t.content), created_at: now, activity_id: ref.activity_id ?? 'magic_play',
        activity_run_id: gameId, activity_context_id: ref.activity_context_id ?? null, generation: 2,
        ...(t.kind && { kind: t.kind }), ...(Array.isArray(t.decisions) && { decisions: t.decisions }), ...(Array.isArray(t.moments) && { moments: t.moments }) });
    }
    db.prepare('UPDATE training_exchanges SET turns_json = ?, source_turn_ids = ? WHERE id = ?').run(JSON.stringify(archive), JSON.stringify(ids), row.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { exchangeId: row.id, added: fresh.length };
}

function assertRowScope(row, { deckId = null, memoryBranch = 'main' } = {}, label = 'Record') {
  if (!row) throw Object.assign(new Error(`${label} not found.`), { status: 404 });
  const expectedDeck = deckId ? String(deckId) : null;
  const expectedBranch = expectedDeck ? String(memoryBranch || 'main') : null;
  const actualDeck = row.deck_id ? String(row.deck_id) : null;
  const actualBranch = actualDeck ? String(row.memory_branch || 'main') : null;
  if (actualDeck !== expectedDeck || actualBranch !== expectedBranch) {
    throw Object.assign(new Error(`${label} belongs to a different memory scope.`), { status: 403 });
  }
  return row;
}

export function assertFactScope(d, factId, scope = {}) {
  const row = d.prepare('SELECT id, deck_id, memory_branch FROM ltm_facts WHERE generation = 2 AND id = ?').get(Number(factId));
  return assertRowScope(row, scope, 'Memory');
}

export function assertProposalScope(d, proposalId, scope = {}) {
  const row = d.prepare('SELECT id, deck_id, memory_branch FROM memory_proposals WHERE generation = 2 AND id = ?').get(Number(proposalId));
  return assertRowScope(row, scope, 'Proposal');
}

export function assertExchangeScope(d, exchangeId, scope = {}) {
  const row = d.prepare('SELECT id, deck_id, memory_branch FROM training_exchanges WHERE id = ?').get(Number(exchangeId));
  return assertRowScope(row, scope, 'Conversation');
}

// ── Hypothesis links (Workshop 11, 2026-12-20) ───────────────────────────────────────────────────────────────────
// A deck belief's hypothesis link and Brad's validation status live in its catalog check and evidence status, which
// every deck-memory revision snapshots. Each change commits a revision, so what a belief was linked to and how it was
// judged stays on record.
const parseCheck = json => { try { return JSON.parse(json || 'null') ?? null; } catch { return null; } };

/** A deck's active beliefs with their hypothesis link (or null), for the Workshop's playtests. */
export function listDeckBeliefs({ deckId, branch = 'main', db = getDb() } = {}) {
  if (!deckId) return [];
  return db.prepare(`SELECT id, key, fact, category, card_names_json, evidence_status, catalog_check_json FROM ltm_facts
    WHERE generation = 2 AND kind = 'fact' AND status = 'active' AND deck_id = ? AND memory_branch = ? ORDER BY id`).all(String(deckId), String(branch || 'main'))
    .map(row => {
      const check = parseCheck(row.catalog_check_json);
      return { id: row.id, key: row.key, fact: row.fact, category: row.category, cards: parseCheck(row.card_names_json) ?? [],
        evidenceStatus: row.evidence_status, hypothesis: check?.hypothesis ?? null, hypothesisNote: check?.hypothesisNote ?? null };
    });
}

/**
 * Sets (or with hypothesis null, removes) a belief's hypothesis link, and optionally its evidence status, then commits
 * a deck-memory revision. Only Brad's actions call this: a link he makes or a verdict he gives.
 */
export function setBeliefHypothesis({ deckId, factId, hypothesis, evidenceStatus = null, reason, db = getDb() } = {}) {
  const row = db.prepare(`SELECT * FROM ltm_facts WHERE id = ? AND generation = 2 AND status = 'active' AND deck_id = ?`).get(Number(factId), String(deckId));
  if (!row) throw new Error('That belief is not in this deck\'s memory.');
  const check = parseCheck(row.catalog_check_json) ?? { claim: 'strategic', status: 'hypothesis' };
  const { hypothesis: _old, hypothesisNote: _note, ...rest } = check;
  const next = hypothesis === undefined ? check : hypothesis === null ? rest : { ...rest, hypothesis };
  db.prepare('UPDATE ltm_facts SET catalog_check_json = ?, evidence_status = COALESCE(?, evidence_status) WHERE id = ?')
    .run(JSON.stringify(next), evidenceStatus, row.id);
  const revision = commitDeckMemoryRevision(db, row.deck_id, row.memory_branch || 'main', reason || `hypothesis:${row.id}`);
  return { id: row.id, hypothesis: next.hypothesis ?? null, evidenceStatus: evidenceStatus ?? row.evidence_status, revision };
}
