// The Magic table's memory search, shared by the server's games and the decision replay tool
// (tools/replay-decisions.mjs), so a replay recalls exactly as a live game would. Moved out of index.mjs 2026-12-15.
import { getMagicRecallConfig, memoryEvidence } from '../memory.mjs';
import { prepareMemoryQuery, searchMemories } from '../memory-recall.mjs';
import { decisionRefsForMemory } from './evidence.mjs';
import { lessonFor, lessonsFile, readLessons } from './lessons.mjs';
import { latestScoresForGame, readScores } from './scores.mjs';

export const recallMagicMemory = async (text, deckScope = {}) => {
  const vector = await Promise.race([prepareMemoryQuery(text).catch(() => null), new Promise(resolve => setTimeout(resolve, 1500, null))]);
  // Each memory carries its standing as a lesson: source, check against the record, track record (lessons.mjs).
  const rows = readLessons(lessonsFile());
  // ...and Brad's latest rating of each move it came from: the decision records it indexes (evidence.mjs).
  const scores = readScores();
  const ratingsFor = refs => refs.flatMap(ref => {
    const latest = latestScoresForGame(scores, ref.game)[ref.n];
    return latest ? [latest] : [];
  });
  // Situated ranking passes a memory's id (memory-recall.mjs); before 2026-12-15 this read memory.id from it and threw,
  // so every situated recall in a game failed and Steve played without lessons. Either an id or a memory works now.
  const trackRecordFn = memoryOrId => {
    const memory = typeof memoryOrId === 'object' && memoryOrId ? memoryOrId : { id: memoryOrId };
    const lesson = lessonFor(memory, rows);
    const decisions = decisionRefsForMemory(memory.id);
    const ratings = ratingsFor(decisions).map(r => Number(r.rating)).filter(Number.isFinite);
    const parts = [];
    if (ratings.length) parts.push(ratings.reduce((a, b) => a + b, 0) / (ratings.length * 4));
    if (lesson?.status === 'supported' || lesson?.status === 'verified') parts.push(0.85);
    else if (lesson?.status === 'contested' || lesson?.status === 'contradicted') parts.push(0.15);
    else if (lesson?.status === 'mixed') parts.push(0.5);
    return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0.5;
  };
  const found = searchMemories(text, null, vector, null, {
    ...deckScope,
    recallConfig: deckScope.recallConfig || getMagicRecallConfig(),
    trackRecordFn,
  });
  return { ...found, memories: found.memories.map(memory => {
    const decisions = decisionRefsForMemory(memory.id);
    return { ...memory, lesson: lessonFor(memory, rows), ratings: ratingsFor(decisions),
      recallOrigins: {
        decisions,
        turns: memory.sources?.slice(0, 4),
        quotes: memoryEvidence('memory', memory.id).slice(0, 4).map(({ turn_id, quote, activity_id }) => ({
          turn: turn_id, text: String(quote || '').slice(0, 350), activity: activity_id,
        })),
      } };
  }) };
};
