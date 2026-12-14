/**
 * Talking a decision through (Brad, 2026-12-13; the pattern of his shitpost-malone review loop). Any decision of a
 * game opens its own chat between Brad and Steve, pinned to that moment: what Steve saw, what he did and why, and
 * what happened next. The conversation is stored word for word (its own session, binned when closed: the rows stay).
 * Closing it compresses it into lessons, each with its source (lessons.mjs), the reasoning written before the lesson,
 * and evidence the code checks:
 *   coaching    must cite one of Brad's turns
 *   reflection  must cite one of Steve's turns: it is admitted as his belief, never as a fact
 *   record      must quote the game record word for word
 * The conversation is the evidence, so lessons are admitted straight in (after a snapshot), as Brad chose.
 */
import fs from 'node:fs';
import path from 'node:path';
import { clearActiveExchange, getActiveStmTurns } from '../memory.mjs';
import { changeActivity } from '../activities.mjs';
import { gamesDir } from './record.mjs';
import { GAME_ID, describeMove } from './file-game.mjs';
import { gameRecordText } from './lesson-checks.mjs';
import { CATEGORY_FOR, SOURCES, appendLesson, lessonsFile } from './lessons.mjs';

export const REVIEW_ACTIVITY = 'magic_decision_review';
export const reviewSessionFor = (game, n) => `magic-review:${game}:${n}`;
const LIMITS = { lessons: 4, text: 240 };

const readJsonl = (file) => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
  : []);

/** One decision of a finished or running game, as the review shows it. */
export function decisionUnderReview(game, n, dir = gamesDir()) {
  if (!GAME_ID.test(String(game))) throw new Error('That is not a game record.');
  const row = readJsonl(path.join(dir, game, 'decisions.jsonl')).find((d) => d.n === Number(n));
  if (!row) throw new Error(`Game ${game} has no decision ${n}.`);
  const ok = [...(row.attempts || [])].reverse().find((a) => a.result === 'ok');
  return {
    game, n: row.n, turn: row.turn ?? null, message: row.message || row.action_type, prompt: row.prompt || '',
    move: describeMove(row), why: ok?.parsed?.why || '', decided_by: row.decided_by, outcome: row.outcome,
  };
}

function contextBlock(d) {
  return [
    `(The decision under review, from the table's record: game ${d.game}, decision ${d.n}, game turn ${d.turn ?? '?'}.`,
    'What you saw:', d.prompt, '',
    `What you did: ${d.move}${d.why ? `. Your reason then: "${d.why}"` : ''}${d.decided_by === 'brad' ? ' (Brad played this one)' : ''}.)`,
  ].join('\n');
}

/** The review conversation so far, word for word. */
export function reviewTranscript(game, n) {
  return getActiveStmTurns(reviewSessionFor(game, n), -1).filter((t) => t.role === 'user' || t.role === 'assistant')
    .map((t) => ({ id: t.id, role: t.role, content: t.content, at: t.created_at }));
}

/** One turn of the review: Brad's message, through Steve's whole chat turn. The first one carries the decision. */
export async function reviewTalk({ game, n, message, runTurn, onBrainUpdate, dir = gamesDir() }) {
  const text = String(message || '').trim();
  if (!text) throw new Error('Say something about the decision.');
  const d = decisionUnderReview(game, n, dir);
  const sessionId = reviewSessionFor(game, n);
  const first = !getActiveStmTurns(sessionId, -1).length;
  if (first) changeActivity({ sessionId, activityId: REVIEW_ACTIVITY, payload: { decision: { game, n: d.n, turn: d.turn, message: d.message } } });
  const res = await runTurn({ message: first ? `${contextBlock(d)}\n\n${text}` : text, speaker: 'Brad', sessionId, onBrainUpdate });
  if (!res?.ok) throw new Error(res?.error || 'Steve could not answer.');
  return { reply: res.response.trim(), transcript: reviewTranscript(game, n) };
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/gu, ' ').trim();

/** Checks the compression's lessons against their evidence. Returns { lessons, refused }; nothing is admitted here. */
export function checkLessons(raw, { transcript, record }) {
  const brad = new Set(transcript.filter((t) => t.role === 'user').map((t) => t.id));
  const steve = new Set(transcript.filter((t) => t.role === 'assistant').map((t) => t.id));
  const lessons = [];
  const refused = [];
  for (const item of (Array.isArray(raw?.lessons) ? raw.lessons : []).slice(0, LIMITS.lessons)) {
    const lesson = String(item?.lesson || '').trim();
    const source = String(item?.source || '');
    const cites = (Array.isArray(item?.cites) ? item.cites : []).map(Number).filter(Number.isSafeInteger);
    const why = String(item?.reasoning || '').trim();
    const refuse = (reason) => refused.push({ lesson, source, reason });
    if (!lesson || lesson.length > LIMITS.text) { refuse(`a lesson needs 1 to ${LIMITS.text} characters`); continue; }
    if (!why) { refuse('no reasoning before the lesson'); continue; }
    if (!SOURCES.includes(source)) { refuse(`source must be one of ${SOURCES.join(', ')}`); continue; }
    if (source === 'coaching' && !cites.some((id) => brad.has(id))) { refuse('coaching must cite one of Brad\'s turns'); continue; }
    if (source === 'reflection' && !cites.some((id) => steve.has(id))) { refuse('a reflection must cite one of Steve\'s turns'); continue; }
    if (source === 'record') {
      const quote = norm(item?.quote);
      if (quote.length < 8 || !norm(record).includes(quote)) { refuse('a record lesson must quote the game record word for word'); continue; }
    }
    const turnIds = source === 'record' ? [...brad].slice(0, 1) : cites.filter((id) => brad.has(id) || steve.has(id));
    lessons.push({ lesson, source, reasoning: why, cites: turnIds, quote: source === 'record' ? String(item.quote).trim() : null });
  }
  return { lessons, refused };
}

const COMPRESS_SYSTEM = `You turn a review conversation about one Magic decision into lessons for Steve, the player. Brad is his coach.
Each lesson has a source, and the source decides what it can claim:
- "coaching": what Brad taught. Cite the ids of Brad's turns that teach it.
- "reflection": what Steve believes about the decision and why. Cite the ids of Steve's turns. It stays his belief.
- "record": what actually happened at the table. Give "quote": words copied exactly from the game record.
Write each lesson as one short rule or observation about this kind of moment, naming the cards, under 240 characters.
Only lessons the conversation actually supports; none is fine. At most 4.
Reply with one JSON object: {"lessons": [{"reasoning": "...", "source": "...", "lesson": "...", "cites": [ids], "quote": "..."}]}.
Write the reasoning first, then the lesson.`;

/** Compresses a finished review into checked lessons and admits them; then closes the conversation (kept, binned). */
export async function closeReview({ game, n, callModel, admit, snapshot, file = lessonsFile(), dir = gamesDir() }) {
  const transcript = reviewTranscript(game, n);
  if (!transcript.length) throw new Error('There is no conversation about this decision yet.');
  const record = gameRecordText(game, dir) || '';
  const convo = transcript.map((t) => `[${t.id}] ${t.role === 'user' ? 'Brad' : 'Steve'}: ${t.content}`).join('\n\n');
  const res = await callModel({ messages: [{ role: 'system', content: COMPRESS_SYSTEM },
    { role: 'user', content: `The conversation:\n${convo}\n\nThe game record:\n${record.slice(0, 7000)}` }], temperature: 0, maxTokens: 900 });
  const text = String(res?.content || '');
  let raw = null;
  try { raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { raw = null; }
  if (!raw) throw new Error('The compression did not return lessons; the conversation stays open.');
  const { lessons, refused } = checkLessons(raw, { transcript, record });
  const admitted = [];
  if (lessons.length) snapshot?.();
  lessons.forEach((l, i) => {
    const saved = admit({ key: `magic_review_${game}_${n}_${i + 1}`, fact: l.lesson, category: CATEGORY_FOR[l.source], provenance: 'magic_review',
      confidence: 0.9, sourceTurnIds: l.cites, sourceScope: 'operator' });
    const id = saved?.memory?.id ?? saved?.id ?? null;
    if (id != null) appendLesson(file, { type: 'origin', memory_id: id, game, n: Number(n), source: l.source, cites: l.cites, reasoning: l.reasoning, quote: l.quote });
    admitted.push({ id, ...l });
  });
  clearActiveExchange({ disposition: 'binned', sessionId: reviewSessionFor(game, n) });
  return { admitted, refused };
}
