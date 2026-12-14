import crypto from 'node:crypto';
import { getDb, appendStmTurn } from './memory.mjs';
import { getActivityDefinition, isStarterActivity, listActivities } from './activity-registry.mjs';
import { activityRef } from './provenance.mjs';
export { listActivities };

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
export function getActivityContext(contextId) {
  const row = getDb().prepare('SELECT * FROM activity_contexts WHERE id = ?').get(contextId);
  if (!row) return null;
  return freeze({ activity_id: row.activity_id, activity_run_id: row.activity_run_id,
    activity_context_id: row.id, definition_version: row.definition_version,
    ...JSON.parse(row.context_json), created_at: row.created_at });
}
export function getCurrentActivity(sessionId = 'main') {
  const saved = getDb().prepare('SELECT activity_context_id FROM activity_sessions WHERE session_id = ?').get(sessionId);
  return saved ? getActivityContext(saved.activity_context_id) : changeActivity({ sessionId, activityId: 'open_conversation', initial: true });
}

function saveActivityContext(db, definition, runId, context, now) {
  const contextId = crypto.randomUUID();
  const saved = {
    summary: String(context.summary || ''), objective: String(context.objective || ''),
    rules: (context.rules || []).map(String), data: context.data || {},
  };
  db.prepare('INSERT INTO activity_contexts (id, activity_id, activity_run_id, definition_version, context_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(contextId, definition.id, runId, definition.version, JSON.stringify({ label: definition.label, context: saved }), now);
  return getActivityContext(contextId);
}

function startActivity(db, sessionId, definition, payload, now) {
  const runId = crypto.randomUUID();
  const { context, state } = definition.start({ payload });
  db.prepare('INSERT INTO activity_runs (id, session_id, activity_id, definition_version, started_at, state_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(runId, sessionId, definition.id, definition.version, now, JSON.stringify(state || {}));
  return saveActivityContext(db, definition, runId, context, now);
}

function findOpenConversation(db, sessionId) {
  const row = db.prepare(`SELECT c.id FROM activity_contexts c JOIN activity_runs r ON r.id = c.activity_run_id
    WHERE r.session_id = ? AND r.activity_id = 'open_conversation' AND r.ended_at IS NULL ORDER BY c.rowid DESC LIMIT 1`).get(sessionId);
  return row ? getActivityContext(row.id) : null;
}

// The deck cursor and the conversation can both exist. A typed message uses the
// ordinary conversation while an explicit opener uses the selected card.
export function getConversationActivity(sessionId = 'main', selected = getCurrentActivity(sessionId)) {
  if (!isStarterActivity(selected.activity_id)) return selected;
  const db = getDb();
  const existing = findOpenConversation(db, sessionId);
  if (existing) return existing;
  db.exec('BEGIN IMMEDIATE');
  try {
    const activity = findOpenConversation(db, sessionId)
      || startActivity(db, sessionId, getActivityDefinition('open_conversation'), {}, new Date().toISOString());
    db.exec('COMMIT');
    return activity;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Activity definitions return temporary context and private run state only.
// They never receive memory, affect, identity, or stage mutation callbacks.
export function changeActivity({ sessionId = 'main', activityId, action, payload = {}, end = false, initial = false, expectedContextId }) {
  if ([Boolean(activityId), Boolean(action), end].filter(Boolean).length !== 1) {
    throw new Error('Choose one activity command to run.');
  }
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const pointer = db.prepare('SELECT activity_context_id FROM activity_sessions WHERE session_id = ?').get(sessionId);
    const previous = pointer ? getActivityContext(pointer.activity_context_id) : null;
    if (expectedContextId && previous?.activity_context_id !== expectedContextId) throw new Error('Activity changed in another window. Refresh and try again.');
    const id = end ? 'open_conversation' : (action ? previous?.activity_id : activityId);
    const def = getActivityDefinition(id);
    const now = new Date().toISOString();
    let snapshot;
    let eventType;
    if (action) {
      const handler = def.actions && Object.hasOwn(def.actions, action) ? def.actions[action] : null;
      if (!handler) throw new Error(`Unknown action for ${id}: ${action}`);
      const runId = previous.activity_run_id;
      const run = db.prepare('SELECT state_json FROM activity_runs WHERE id = ?').get(runId);
      const result = handler.apply({ context: structuredClone(previous.context), state: JSON.parse(run.state_json), payload });
      snapshot = saveActivityContext(db, def, runId, result.context, now);
      db.prepare('UPDATE activity_runs SET state_json = ? WHERE id = ?').run(JSON.stringify(result.state || {}), runId);
      eventType = action;
    } else {
      const keepOpen = previous?.activity_id === 'open_conversation' && (isStarterActivity(id) || id === 'open_conversation');
      if (previous && !keepOpen) db.prepare('UPDATE activity_runs SET ended_at = ? WHERE id = ?').run(now, previous.activity_run_id);
      snapshot = (id === 'open_conversation' && findOpenConversation(db, sessionId)) || startActivity(db, sessionId, def, payload, now);
      eventType = end ? 'ended' : (initial ? 'initialized' : 'started');
    }
    const { activity_context_id: contextId, activity_run_id: runId, context } = snapshot;
    db.prepare('INSERT INTO activity_sessions VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET activity_context_id=excluded.activity_context_id').run(sessionId, contextId);
    let turn = null;
    // Starter setup is operator activity. Only an actual opener belongs in chat.
    const conversationEvent = !isStarterActivity(id) && !(end && isStarterActivity(previous?.activity_id));
    const hadConversation = !end || !previous || Boolean(db.prepare(`SELECT 1 FROM stm_turns
      WHERE session_id = ? AND consolidated = 0 AND activity_run_id = ? LIMIT 1`).get(sessionId, previous.activity_run_id));
    if (!initial && conversationEvent && hadConversation) {
      const text = end ? `Ended ${previous?.label || 'activity'}. Returned to Open Conversation.`
        : `${action ? `Activity action: ${action}` : 'Started activity'} — ${def.label}. ${context.summary}${context.data.challenge ? ` Challenge: ${context.data.challenge}` : ''}`;
      turn = appendStmTurn({ sessionId, role: 'system', content: text, activity: end && previous ? previous : snapshot });
    }
    db.prepare(`INSERT INTO activity_events (session_id, event_type, activity_id, activity_run_id, activity_context_id, previous_context_id, created_at, source_turn_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(sessionId, eventType, id, runId, contextId, previous?.activity_context_id || null, now, turn?.id || null);
    db.exec('COMMIT');
    return snapshot;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function describeActivity(snapshot) {
  return snapshot ? JSON.stringify({ ...activityRef(snapshot), label: snapshot.label, context: snapshot.context }) : 'Legacy activity unknown';
}
