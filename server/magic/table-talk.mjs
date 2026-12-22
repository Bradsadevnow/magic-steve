// Talking with Steve at the table during a game (Brad, 2026-12-12): each message runs through the whole turn pipeline
// in the game's live session. What was said is kept in the game's record (coach.jsonl), so the live session is binned
// when the game is filed. The postgame is not a chat any more: the learning lifecycle runs it (game-learning.mjs).
import { clearActiveExchange, getActiveStmTurns } from '../memory.mjs';
import { changeActivity } from '../activities.mjs';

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
