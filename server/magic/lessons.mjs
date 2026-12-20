/**
 * Steve's Magic lessons: where each one came from, whether the game record backs it, and how it has gone since.
 * Brad, 2026-12-13: Steve may learn from his own experience, but never treat his own interpretation as
 * independently verified evidence.
 *
 *   source       what it establishes                         how Steve reads it
 *   record       what actually happened (XMage's events)      "In a past game: ..."
 *   reflection   what Steve believes happened and why         "You thought after a game: ..."
 *   coaching     what Brad taught him                         "Brad taught you: ..."
 *   brew         what Steve worked out about one deck in the   "While brewing this deck you worked out: ...
 *                Workshop, before playing it (2026-12-14)        (untested in play)" until a game follows it
 *   play         what he came to believe from playing the deck  "From your games with this deck: ..." (2026-12-15: a
 *                (a deck memory extracted from a game)          game's beliefs share brew's categories, but aren't brew)
 *   later play   (retired 2026-12-15, Brad: "that's theater") a model's reading of whether a move followed a lesson,
 *                credited with the whole game's result. Old 'applied' rows stay in the ledger; nothing reads them.
 *
 * His memory rows are never rewritten. The source is read from the memory's category; checks and the track record
 * live in an append-only ledger beside the games (data/magic/lessons.jsonl), one JSON row per event:
 *   { type: 'grounding', memory_id, game, verdict: 'grounded'|'contradicted'|'not_addressed', reasoning, at }
 *   { type: 'applied', memory_id, game, n, followed: 'yes'|'no'|'not_relevant', reasoning, result: 'won'|'lost'|null, at,
 *     deck_id?, revision?, run_mode? }   Commander practice games add their deck, pinned memory revision and run mode
 *   { type: 'origin', memory_id, game, n, source, cites, at }   a lesson written by the talk-it-through review
 */
import fs from 'node:fs';
import path from 'node:path';
import { gamesDir } from './record.mjs';

/** The ledger sits beside the games folder: data/magic/lessons.jsonl. */
export const lessonsFile = (games = gamesDir()) => path.join(path.dirname(games), 'lessons.jsonl');

export const SOURCES = ['record', 'reflection', 'coaching'];
export const CATEGORY_FOR = { record: 'game_record', reflection: 'reflection', coaching: 'instruction' };

// The deck-strategy categories a Brew extraction writes (memory-extraction.mjs), besides instruction.
const BREW_CATEGORIES = new Set(['design', 'synergy', 'mulligan', 'game_plan', 'tactics', 'threats']);

/** Where a memory came from, by its category: Brad's instructions are coaching, game-record lessons are the record,
 * deck strategy from the Workshop is brew, and everything else Steve wrote about himself (mistakes, tendencies,
 * preferences, experiences) is his reflection. */
export function sourceOf(memory) {
  if (memory?.category === 'instruction') return 'coaching';
  if (memory?.category === 'game_record') return 'record';
  if (BREW_CATEGORIES.has(memory?.category)) return memory?.from_play ? 'play' : 'brew';
  return 'reflection';
}

export function readLessons(file) {
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

export function appendLesson(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const full = { at: new Date().toISOString(), ...row };
  fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
  return full;
}

/** One memory's standing: its source, its latest check against the record, and its record in later games. */
export function lessonFor(memory, rows) {
  const mine = rows.filter((r) => String(r.memory_id) === String(memory.id));
  const grounding = mine.filter((r) => r.type === 'grounding').at(-1) ?? null;
  const applied = mine.filter((r) => r.type === 'applied');
  // One verdict per game: a lesson shown at five decisions of one game and followed at two counts as followed once.
  const games = new Map();
  for (const r of applied) {
    const g = games.get(r.game) || { followed: false, result: r.result ?? null };
    if (r.followed === 'yes') g.followed = true;
    games.set(r.game, g);
  }
  const followed = [...games.values()].filter((g) => g.followed);
  return {
    source: sourceOf(memory),
    status: grounding?.verdict === 'grounded' || grounding?.verdict === 'contradicted' ? grounding.verdict : 'unchecked',
    games_recalled: games.size,
    followed: followed.length,
    won_when_followed: followed.filter((g) => g.result === 'won').length,
    lost_when_followed: followed.filter((g) => g.result === 'lost').length,
  };
}

/**
 * A memory's track record for recall, 0–1 (0.5 when nothing is known). Before 2026-12-15 recall read the record check
 * under names the ledger never writes and ratings under a field scores never have, so every memory scored 0.5. Two
 * signals, each weighted by how much of it there is (up to 3):
 *   Brad's ratings of the moves it came from   mean score / 4
 *   the record check of his reflection         grounded 0.8, contradicted 0.15
 * Later play is not a signal (Brad, 2026-12-15): a model judging whether a move "followed" a lesson is interpretation,
 * vague lessons pass every time, and the game's result gets credited to every lesson at once.
 */
export function trackRecordScore(lesson, ratings = []) {
  const parts = [];
  const scored = ratings.map(Number).filter(Number.isFinite);
  if (scored.length) parts.push([scored.reduce((a, b) => a + b, 0) / (scored.length * 4), Math.min(scored.length, 3)]);
  if (lesson?.status === 'grounded') parts.push([0.8, 1]);
  else if (lesson?.status === 'contradicted') parts.push([0.15, 1]);
  const weight = parts.reduce((a, [, w]) => a + w, 0);
  return weight ? parts.reduce((a, [v, w]) => a + v * w, 0) / weight : 0.5;
}

/** The line Steve reads for one recalled lesson. */
export function lessonLine(memory) {
  const lesson = memory.lesson || { source: sourceOf(memory), status: 'unchecked', followed: 0 };
  const fact = String(memory.fact || '').trim();
  const head = { coaching: 'Brad taught you', record: 'In a past game', reflection: 'You thought after a game',
    brew: 'While brewing this deck you worked out', play: 'From your games with this deck' }[lesson.source];
  // A brew belief stays "untested in play"; a model's reading of whether he followed it no longer counts (2026-12-15).
  const status = lesson.source === 'brew' ? ' (untested in play)'
    : lesson.source !== 'reflection' ? ''
      : lesson.status === 'contradicted' ? ' (the game record contradicts this)'
        : lesson.status === 'grounded' ? ' (the game record backs this up)' : '';
  // Brad's latest rating of each move the memory came from (evidence.mjs), the lowest first.
  const rated = [...(memory.ratings || [])].sort((a, b) => a.score - b.score).slice(0, 2);
  const ratings = rated.length ? ` (Brad rated the move it came from ${rated.map((r) => `${r.score}/4, ${r.label}`).join('; and another ')})` : '';
  const scope = memory.gameGrounding;
  const hypothesis = scope ? ` (untested hypothesis. Applies when: ${scope.when}. Reconsider if: ${scope.reviseIf}.)` : '';
  return `- ${head}: ${fact}${status}${hypothesis}${ratings}`;
}

/** Memories that still need checking against the record: Steve's reflections with no grounding verdict yet. */
export function needsGrounding(memories, rows) {
  const checked = new Set(rows.filter((r) => r.type === 'grounding').map((r) => String(r.memory_id)));
  return memories.filter((m) => sourceOf(m) === 'reflection' && !checked.has(String(m.id)));
}

// ---- model calls (the caller passes callModel and the texts; nothing here touches the database) ----------------

function firstJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

/** Checks one of Steve's reflections against the game record it came from. Reasoning comes before the verdict. */
export async function groundReflection({ claim, record, callModel }) {
  const messages = [
    { role: 'system', content: 'You check a Magic player\'s belief about a past game against the game engine\'s record of that game. The record is the evidence; the belief is only what the player thinks happened. Judge only what the record shows. Reply with one JSON object: {"reasoning": "...", "verdict": "grounded" | "contradicted" | "not_addressed"}. "grounded": the record shows the events the belief depends on. "contradicted": the record shows something that makes the belief wrong (for example, the player targeted his own creature or himself when he believes he targeted the opponent). "not_addressed": the record doesn\'t show enough to tell. Write the reasoning first, then the verdict.' },
    { role: 'user', content: `The player's belief:\n${claim}\n\nThe game record:\n${String(record || '').slice(0, 7000)}` },
  ];
  const res = await callModel({ messages, temperature: 0, maxTokens: 400 });
  const out = firstJson(res?.content);
  const verdict = ['grounded', 'contradicted', 'not_addressed'].includes(out?.verdict) ? out.verdict : null;
  if (!verdict) throw new Error('the check did not return a verdict');
  return { verdict, reasoning: String(out.reasoning || '').slice(0, 600) };
}

/** After a game: for each lesson shown at a decision, did his move follow it? One call for the whole game. */
export async function judgeApplied({ pairs, callModel }) {
  if (!pairs.length) return [];
  const listed = pairs.map((p, i) => `${i + 1}. Lesson: ${p.lesson}\n   Decision: ${p.decision}\n   His move: ${p.move}${p.why ? ` (his reason: "${p.why}")` : ''}`).join('\n');
  const messages = [
    { role: 'system', content: 'You read a Magic player\'s decisions next to the lessons he was reminded of at each one. For each numbered pair, say whether his move followed the lesson. Reply with one JSON object: {"pairs": [{"i": 1, "reasoning": "...", "followed": "yes" | "no" | "not_relevant"}, ...]}. "not_relevant": the lesson doesn\'t apply to that decision. Write the reasoning before the verdict.' },
    { role: 'user', content: listed },
  ];
  const res = await callModel({ messages, temperature: 0, maxTokens: 200 + 90 * pairs.length });
  const out = firstJson(res?.content);
  const byI = new Map((out?.pairs || []).map((x) => [Number(x.i), x]));
  return pairs.map((p, i) => {
    const x = byI.get(i + 1);
    const followed = ['yes', 'no', 'not_relevant'].includes(x?.followed) ? x.followed : null;
    return { ...p, followed, reasoning: String(x?.reasoning || '').slice(0, 300) };
  });
}

/**
 * The decisions of one game where lessons were shown, as pairs for judgeApplied (at most `cap`, one per lesson per
 * decision). With `perMemory`, each lesson gets at most that many, the ones he cited first and the rest spread over
 * the game: a long Commander game shows one memory at a hundred decisions, and the first thirty pairs would all be
 * from its opening turns.
 */
export function appliedPairs({ recalls, decisions, cap = 30, perMemory = Infinity }) {
  if (Number.isFinite(perMemory)) {
    const all = appliedPairs({ recalls, decisions, cap: Infinity });
    const cited = new Map(decisions.map((d) => [d.n, new Set((d.lessons_cited || []).map(String))]));
    const byMemory = new Map();
    for (const p of all) (byMemory.get(String(p.memory_id)) || byMemory.set(String(p.memory_id), []).get(String(p.memory_id))).push(p);
    const picked = [];
    for (const list of byMemory.values()) {
      const first = list.filter((p) => cited.get(p.n)?.has(String(p.memory_id))).slice(0, perMemory);
      const rest = list.filter((p) => !first.includes(p));
      const room = perMemory - first.length;
      const spread = room > 0 && rest.length ? [...new Set(Array.from({ length: Math.min(room, rest.length) }, (_, i) =>
        rest[Math.floor((i + 0.5) * rest.length / Math.min(room, rest.length))]))] : [];
      picked.push(...first, ...spread);
    }
    return picked.sort((a, b) => a.n - b.n).slice(0, cap);
  }
  const byN = new Map(decisions.map((d) => [d.n, d]));
  const pairs = [];
  for (const r of recalls) {
    if (r.kind !== 'decision') continue;
    const d = byN.get(r.n);
    if (!d || d.decided_by !== 'steve') continue;
    const ok = (d.attempts || []).find((a) => a.result === 'ok');
    const choice = ok?.move?.args ? JSON.stringify(ok.move.args) : 'passed';
    const shownChoice = (() => {
      const key = ok?.move?.args?.choice;
      if (key == null) return choice;
      const line = String(d.prompt || '').split('\n').find((l) => l.includes(`-> "${key}"`));
      return line ? line.trim() : choice;
    })();
    for (const m of r.memories || []) {
      pairs.push({ memory_id: m.id, lesson: m.fact, n: d.n, decision: d.message || '', move: shownChoice, why: ok?.parsed?.why || '' });
      if (pairs.length >= cap) return pairs;
    }
  }
  return pairs;
}
