/**
 * Track records on the Stats page (M-14, Brad 2026-12-15: "overhaul the existing stats page to see wsup with it there").
 *
 * Facts only, read from the game records: which games recalled each deck memory, how often it was in his prompt
 * (recall.jsonl "shown"), how often he named it (decisions.jsonl "lessons_cited", his own report), Brad's ratings of
 * the moves it came from, the record check of a reflection, and the score recall ranks it by (lessons.mjs).
 *
 * The post-game "did he follow it?" check built here the same day was retired within hours (Brad: "that's theater"):
 * a model reading one line of a move can't tell whether a lesson was used, vague lessons pass every time, and the
 * game's result was credited to every lesson at once. Whether a memory changes his move is a question for replaying
 * the decision without it (ROADMAP M-14).
 */
import fs from 'node:fs';
import path from 'node:path';
import { lessonFor, sourceOf, trackRecordScore } from './lessons.mjs';
import { decisionRefsForMemory } from './evidence.mjs';
import { GAME_ID } from './file-game.mjs';
import { latestScoresForGame } from './scores.mjs';

// A memory in his prompt at more than half his decisions crowds out the rest (ROADMAP M-13).
export const CROWDING_SHARE = 0.5;

const readJsonl = (file) => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
  : []);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The deck a Commander game's memory belongs to. */
const deckOf = (meta) => meta?.workshop?.deck_memory?.deck_id ?? meta?.workshop?.deck_id ?? null;

/** The Commander decks that have played, for the Stats page's picker. */
export function trackedDecks(dir) {
  if (!fs.existsSync(dir)) return [];
  const decks = new Map();
  for (const id of fs.readdirSync(dir).filter((x) => GAME_ID.test(x))) {
    const meta = readJson(path.join(dir, id, 'meta.json'));
    const deck = deckOf(meta);
    if (!deck) continue;
    const d = decks.get(deck) || { deck_id: deck, name: meta.workshop?.name || meta.deck || deck, games: 0 };
    d.games += 1;
    decks.set(deck, d);
  }
  return [...decks.values()].sort((a, b) => b.games - a.games);
}

/**
 * One deck's track records. `memories` are the deck's memory rows ({id, fact, category, confidence, status,
 * from_play}); `scores` the ratings file's rows; `ledger` the lessons ledger's rows (only its record checks are read).
 */
export function trackRecords({ dir, deckId, memories = [], scores = [], ledger = [], knowledge = [] }) {
  const ids = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => GAME_ID.test(x)).sort() : [];
  const games = [];
  const use = new Map();   // memory id -> { games, injected, cited, crowded games, top share }
  const principles = new Map();
  const mem = (id) => use.get(String(id)) || use.set(String(id), { games: new Set(), injected: 0, cited: 0, crowded: new Set(), share: 0 }).get(String(id));
  for (const id of ids) {
    const meta = readJson(path.join(dir, id, 'meta.json'));
    if (deckOf(meta) !== deckId || meta.opponent === 'brad') continue;
    const result = readJson(path.join(dir, id, 'result.json'));
    const decisions = readJsonl(path.join(dir, id, 'decisions.jsonl'));
    const asked = decisions.filter((d) => d.decided_by === 'steve');
    const recalls = readJsonl(path.join(dir, id, 'recall.jsonl')).filter((r) => r.kind === 'decision');
    const shownAt = new Map();
    for (const r of recalls) for (const m of r.shown || r.memories || []) {
      const key = String(m?.id ?? m);
      shownAt.set(key, (shownAt.get(key) || 0) + 1);
    }
    for (const [key, count] of shownAt) {
      const u = mem(key);
      u.games.add(id);
      u.injected += count;
      const share = asked.length ? count / asked.length : 0;
      u.share = Math.max(u.share, share);
      if (share > CROWDING_SHARE) u.crowded.add(id);
    }
    let cited = 0;
    for (const d of decisions) for (const c of d.lessons_cited || []) { mem(c).cited += 1; cited += 1; }
    for (const d of decisions) for (const node of d.knowledge_recall?.nodes || []) {
      const p = principles.get(node.id) || { id: node.id, title: node.title, shown: 0, games: new Set() };
      p.shown += 1;
      p.games.add(id);
      principles.set(node.id, p);
    }
    games.push({
      id, at: meta.started_at ?? null, run_mode: meta.run_mode ?? null, revision: meta.workshop?.deck_memory?.revision ?? null,
      memory_mode: meta.workshop?.deck_memory?.mode ?? null, winner: result?.winner ?? null, end_reason: result?.end_reason ?? null,
      turns: result?.totals?.turns ?? null, asked: asked.length, recalls: recalls.length, cited,
    });
  }
  const rated = (memory) => decisionRefsForMemory(memory.id).flatMap((ref) => {
    const r = latestScoresForGame(scores, ref.game)[ref.n];
    return r ? [{ score: r.score, label: r.label, game: ref.game, n: ref.n }] : [];
  });
  const rows = memories.map((m) => {
    const lesson = lessonFor(m, ledger);
    const u = use.get(String(m.id)) || { games: new Set(), injected: 0, cited: 0, crowded: new Set(), share: 0 };
    const ratings = rated(m);
    return {
      id: m.id, fact: m.fact, category: m.category, confidence: m.confidence, status: m.status ?? 'active',
      source: sourceOf(m), check: lesson.status,
      recalled_games: u.games.size, injected: u.injected, cited: u.cited, top_share: Math.round(u.share * 100) / 100,
      crowded_games: u.crowded.size,
      ratings, score: Math.round(trackRecordScore(lesson, ratings.map((r) => r.score)) * 1000) / 1000,
    };
  });
  return {
    deck_id: deckId,
    games: games.reverse(),
    memories: rows,
    principles: [...principles.values()].map((p) => {
      const node = knowledge.find((k) => k.id === p.id);
      return { id: p.id, title: node?.title ?? p.title, standing: node?.standing ?? null, shown: p.shown, games: p.games.size };
    }).sort((a, b) => b.shown - a.shown),
    crowding_share: CROWDING_SHARE,
  };
}
