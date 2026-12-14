// The postgame, as a real conversation (Brad, 2026-12-12). The game itself never touches Steve's mind:
// Baseline decisions see no memory and no mood. Afterwards, the game is replayed into its own chat
// session and the Table asks Steve how it went. His answer runs through the whole turn pipeline
// (appraisal, recall, mood, Warden, behavior trace and receipt), and the conversation is then saved
// for training like any chat, waiting for Brad to extract and review.
//
// Evidence and interpretation stay apart. Table turns ("user" in the session, spoken by the Table) are
// XMage's record. Steve's turns are his reasons at the table (in_game) and his postgame answer (recap).
import fs from 'node:fs';
import path from 'node:path';
import { appendStmTurn, clearActiveExchange, getActiveStmTurns, getDb } from '../memory.mjs';
import { changeActivity } from '../activities.mjs';
import { GAME_ID, MAGIC_ACTIVITY, gameConversation } from './file-game.mjs';

export const DEBRIEF_QUESTION = 'That’s the game. Look back on it: how did it go, what worked, and what would you do differently next time?';
export const sessionFor = id => `magic:${id}`;
/** The live session where Brad talks with Steve during a game. It is binned at filing: the game's record keeps what was said. */
export const liveSessionFor = id => `magic-live:${id}`;
export const TABLE_TALK_ACTIVITY = 'magic_table_talk';

/** One chat turn at the table, through the whole turn pipeline. `table` is the engine's view right now; it opens Brad's message. */
export async function talkAtTable({ id, game, message, table = '', runTurn, onBrainUpdate } = {}) {
  const sessionId = liveSessionFor(id);
  if (!getActiveStmTurns(sessionId, -1).length) changeActivity({ sessionId, activityId: TABLE_TALK_ACTIVITY, payload: { game: { ...game, id } } });
  const text = table ? `(The table right now, from the game engine)\n\n${table}\n\n---\n\nBrad: ${message}` : message;
  const res = await runTurn({ message: text, speaker: 'Brad', sessionId, onBrainUpdate });
  if (!res?.ok) throw new Error(res?.error || 'Steve could not answer.');
  return { reply: res.response.trim(), reaction: res.reaction ?? null, trace_id: res.traceId ?? null };
}

/** Bin a game's live talk session, if there is one. */
export function binTableTalk(id) {
  const sessionId = liveSessionFor(id);
  if (getActiveStmTurns(sessionId, -1).length) clearActiveExchange({ disposition: 'binned', sessionId });
}

/** Plays the postgame for one finished game and saves it for review. Debriefing a game twice returns the first save. */
export async function debriefGame(dir, { runTurn, onBrainUpdate } = {}) {
  const id = path.basename(dir);
  if (!GAME_ID.test(id)) throw new Error('That is not a game record.');
  const d = getDb();
  const sessionId = sessionFor(id);
  const existing = d.prepare('SELECT id FROM training_exchanges WHERE session_id = ?').get(sessionId);
  if (existing) return { archiveId: existing.id, alreadyFiled: true };
  binTableTalk(id);
  // A debrief that failed halfway leaves its session open: bin it and start over.
  if (getActiveStmTurns(sessionId, -1).length) clearActiveExchange({ disposition: 'binned', sessionId });

  const game = gameConversation(dir);
  const activity = changeActivity({ sessionId, activityId: MAGIC_ACTIVITY, payload: { game: { ...game.meta, winner: game.result.winner } } });
  const kinds = new Map();
  for (const turn of game.turns.filter(item => ['table', 'in_game', 'coach', 'coach_reply'].includes(item.kind))) {
    const row = appendStmTurn({ sessionId, role: turn.role === 'assistant' ? 'assistant' : 'user', content: turn.content, activity,
      conversationTitle: game.title });
    kinds.set(row.id, { kind: turn.kind, game_turn: turn.game_turn ?? null, decisions: turn.decisions ?? [] });
  }
  const result = game.turns.find(turn => turn.kind === 'result');
  const res = await runTurn({ message: `${result.content}\n\n${DEBRIEF_QUESTION}`, speaker: 'Table', sessionId, onBrainUpdate });
  if (!res?.ok) throw new Error(res?.error || 'Steve could not answer the Table.');
  kinds.set(res.userTurn.id, { kind: 'result', game_turn: null });
  kinds.set(res.assistantTurn.id, { kind: 'recap', game_turn: null });

  fs.writeFileSync(path.join(dir, 'recap.md'), `${res.response.trim()}\n`);
  fs.writeFileSync(path.join(dir, 'recap.json'), `${JSON.stringify({
    kind: 'interpretation', via: 'turn_pipeline', session: sessionId, trace_id: res.traceId, model: res.receipt?.model ?? null,
    usage: res.receipt?.usage ?? null, gate: res.gateDecision, reaction: res.reaction ?? null,
    recalled_fact_ids: res.receipt?.recalledFactIds ?? [], affect_after: res.affect ?? null, written_at: new Date().toISOString(),
  }, null, 2)}\n`);

  const saved = clearActiveExchange({ disposition: 'saved_for_training', sessionId });
  if (!saved.ok || !saved.archiveId) throw new Error(saved.error || 'The postgame could not be saved.');
  // Mark each saved turn as table record, in-game reason, result or recap, for extraction and the cockpit.
  const archive = d.prepare('SELECT turns_json FROM training_exchanges WHERE id = ?').get(saved.archiveId);
  const turns = JSON.parse(archive.turns_json).map(turn => ({ ...turn, ...(kinds.get(turn.id) || { kind: 'event' }) }));
  d.prepare('UPDATE training_exchanges SET turns_json = ? WHERE id = ?').run(JSON.stringify(turns), saved.archiveId);
  return { archiveId: saved.archiveId, alreadyFiled: false, turns: turns.length, recap: res.response, reaction: res.reaction ?? null,
    recalled: res.receipt?.recalledFactIds?.length ?? 0 };
}
