// The Magic table's memory search, shared by the server's games and the decision replay tool
// (tools/replay-decisions.mjs), so a replay recalls exactly as a live game would. Moved out of index.mjs 2026-12-15.
import { getDb, getMagicRecallConfig, memoryEvidence } from '../memory.mjs';
import { prepareMemoryQuery, searchMemories } from '../memory-recall.mjs';
import { decisionRefsForMemory } from './evidence.mjs';
import { lessonFor, lessonsFile, readLessons, trackRecordScore } from './lessons.mjs';
import { latestScoresForGame, readScores } from './scores.mjs';

export const recallMagicMemory = async (text, deckScope = {}, replayEvidence = null) => {
  // The query's embedding, or why there is none: the record says when recall fell back to words (2026-12-22).
  const TIMED_OUT = Symbol('timeout');
  const got = await Promise.race([prepareMemoryQuery(text).catch(error => ({ error })), new Promise(resolve => setTimeout(resolve, 1500, TIMED_OUT))]);
  const vector = got instanceof Uint8Array ? got : null;
  const vectorReason = got === TIMED_OUT ? 'query embedding timed out (1.5 s)' : got?.error ? `query embedding failed: ${got.error.message}` : null;
  // Each memory carries its standing as a lesson: source, check against the record, track record (lessons.mjs).
  const rows = replayEvidence?.lessons ?? readLessons(lessonsFile());
  // ...and Brad's latest rating of each move it came from: the decision records it indexes (evidence.mjs).
  const scores = replayEvidence?.ratings ?? readScores();
  const ratingsFor = refs => refs.flatMap(ref => {
    const latest = latestScoresForGame(scores, ref.game)[ref.n];
    return latest ? [latest] : [];
  });
  // A deck belief extracted from a game reads as "From your games with this deck", not as brew (lessons.mjs).
  const fromPlay = new Set(getDb().prepare(`SELECT id FROM ltm_facts WHERE activity_refs_json LIKE '%"magic_play"%'`).all().map(r => r.id));
  const tagged = memory => (fromPlay.has(memory.id) ? { ...memory, from_play: true } : memory);
  // Situated ranking passes a memory's id (memory-recall.mjs); before 2026-12-15 this read memory.id from it and threw,
  // so every situated recall in a game failed and Steve played without lessons. Either an id or a memory works now.
  // The score itself lives in lessons.mjs (trackRecordScore): until 2026-12-15 this read the wrong field names and
  // ignored later play, so every memory scored 0.5.
  const trackRecordFn = memoryOrId => {
    const memory = typeof memoryOrId === 'object' && memoryOrId ? memoryOrId : { id: memoryOrId };
    const ratings = ratingsFor(decisionRefsForMemory(memory.id)).map(r => r.score);
    return trackRecordScore(lessonFor(memory, rows), ratings);
  };
  const found = searchMemories(text, null, vector, null, {
    ...deckScope,
    vectorReason,
    recallConfig: deckScope.recallConfig || getMagicRecallConfig(),
    trackRecordFn,
  });
  return { ...found, memories: found.memories.map(memory => {
    const decisions = decisionRefsForMemory(memory.id);
    return { ...memory, lesson: lessonFor(tagged(memory), rows), ratings: ratingsFor(decisions),
      recallOrigins: {
        decisions,
        turns: memory.sources?.slice(0, 4),
        quotes: memoryEvidence('memory', memory.id).slice(0, 4).map(({ turn_id, quote, activity_id }) => ({
          turn: turn_id, text: String(quote || '').slice(0, 350), activity: activity_id,
        })),
      } };
  }) };
};
