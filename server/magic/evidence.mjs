/**
 * The decision record is the evidence; memories are its index (Brad, 2026-12-13: "Unify the evidence, not the
 * interpretation"). A game memory points back, through the turns and quotes it was extracted from, to the decisions
 * (game, n) it is about. Consolidation reads those decision records themselves, with Brad's ratings attached, so an
 * extraction error can't become a lasting misconception. A rating given after extraction enriches the same record:
 * it never makes a new memory.
 *
 * Server side: reads Steve's database (read-only) and the game folders. Writes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../memory.mjs';
import { gamesDir } from './record.mjs';
import { describeMove, GAME_ID } from './file-game.mjs';
import { readScores, scoresFile } from './scores.mjs';

const GAME_SESSION = /^magic:(.+)$/u;
const REVIEW_SESSION = /^magic-review:([^:]+):(\d+)$/u;
const squash = (text) => String(text || '').replace(/\s+/gu, ' ').trim().toLowerCase();
const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
const key = (ref) => `${ref.game}:${ref.n}`;

/** The decisions one cited turn is about: the numbered lines that hold the quote ("#57" or "(#57)"), or, when the
 * quote isn't on a numbered line, every decision the turn covers. */
export function refsInTurn(turn, quote = null) {
  const marked = (line) => [...String(line).matchAll(/#(\d+)/gu)].map((m) => Number(m[1]));
  if (quote) {
    const q = squash(quote);
    const lines = String(turn.content || '').split('\n').filter((line) => q && squash(line).includes(q));
    const found = [...new Set(lines.flatMap(marked))];
    if (found.length) return found;
  }
  return [...new Set((turn.decisions || []).map(Number).filter(Number.isInteger))];
}

/** The decision records a memory indexes: [{ game, n }], from its evidence quotes and its source turns. */
export function decisionRefsForMemory(memoryId, { db = getDb() } = {}) {
  const memory = db.prepare('SELECT source_turn_ids FROM ltm_facts WHERE id = ?').get(memoryId);
  if (!memory) return [];
  const cited = db.prepare('SELECT turn_id, quote FROM memory_evidence WHERE memory_id = ?').all(memoryId)
    .map((row) => ({ id: row.turn_id, quote: row.quote }));
  for (const id of parse(memory.source_turn_ids, [])) if (!cited.some((c) => c.id === id)) cited.push({ id, quote: null });
  const sessionOf = db.prepare('SELECT session_id FROM stm_turns WHERE id = ?');
  const archives = new Map();
  const archived = (sessionId) => {
    if (!archives.has(sessionId)) {
      const row = db.prepare('SELECT turns_json FROM training_exchanges WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId);
      archives.set(sessionId, row ? parse(row.turns_json, []) : []);
    }
    return archives.get(sessionId);
  };
  const out = new Map();
  for (const { id, quote } of cited) {
    const session = sessionOf.get(id)?.session_id || '';
    const review = REVIEW_SESSION.exec(session);
    if (review) { const ref = { game: review[1], n: Number(review[2]) }; out.set(key(ref), ref); continue; }
    const game = GAME_SESSION.exec(session)?.[1];
    if (!game || !GAME_ID.test(game)) continue;
    const turn = archived(session).find((t) => t.id === id);
    if (!turn) continue;
    for (const n of refsInTurn(turn, quote)) out.set(key({ game, n }), { game, n });
  }
  return [...out.values()].sort((a, b) => a.game.localeCompare(b.game) || a.n - b.n);
}

/** Every active memory that indexes each decision: "game:n" -> [memory ids]. */
export function decisionIndex({ db = getDb() } = {}) {
  const index = new Map();
  for (const { id } of db.prepare("SELECT id FROM ltm_facts WHERE status = 'active'").all()) {
    for (const ref of decisionRefsForMemory(id, { db })) {
      if (!index.has(key(ref))) index.set(key(ref), []);
      index.get(key(ref)).push(id);
    }
  }
  return index;
}

const readLines = (file) => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }) : []);

/** One decision as it was recorded: what he was asked and saw, the choices, the move and who made it, his reason
 * then, how the game ended, and every rating Brad gave it. Null when the game or the decision isn't on disk. */
export function readDecision(game, n, { dir = gamesDir(), scores = readScores(scoresFile(dir)) } = {}) {
  if (!GAME_ID.test(String(game))) return null;
  const folder = path.join(dir, game);
  const row = readLines(path.join(folder, 'decisions.jsonl')).find((r) => r.n === Number(n));
  if (!row) return null;
  const meta = fs.existsSync(path.join(folder, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'meta.json'), 'utf8')) : {};
  const result = fs.existsSync(path.join(folder, 'result.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'result.json'), 'utf8')) : null;
  const ok = [...(row.attempts || [])].reverse().find((a) => a.result === 'ok');
  const why = row.decided_by === 'brad' ? '' : String(ok?.parsed?.why || row.why || '');
  return {
    game, n: row.n, turn: row.turn ?? null, message: row.message || '', decided_by: row.decided_by || '', move: describeMove(row), why,
    choices: (row.choices || []).map((c) => c.name).filter(Boolean),
    board: boardOf(row.prompt), deck: meta.deck || '', opponent_deck: meta.opponent_deck || '',
    winner: result?.winner ?? null, workshop: meta.workshop?.id ?? null, planning_evidence: row.planning_evidence ?? [],
    ratings: scores.filter((s) => s.game === game && s.n === row.n),
  };
}

/** The board as he saw it at the decision, from the prompt the record kept. */
function boardOf(prompt) {
  const m = /=== BOARD ===\n([\s\S]*?)(?:\n=== |$)/u.exec(String(prompt || ''));
  return m ? m[1].trim() : '';
}

/** A decision record as consolidation reads it: the record first, then Brad's ratings, then the memories that index it. */
export function decisionEvidenceText(rec, { memories = [], max = 1400 } = {}) {
  const who = rec.decided_by === 'brad' ? 'Brad played it for him' : rec.decided_by === 'steve' ? 'Steve chose it' : rec.decided_by;
  const outcome = rec.winner === 'steve' ? 'Steve won the game' : rec.winner === 'opponent' ? 'Steve lost the game' : 'the game had no winner';
  const lines = [
    `Decision #${rec.n} of game ${rec.game} (game turn ${rec.turn ?? '?'}; ${rec.deck || 'his deck'} vs ${rec.opponent_deck || 'the Mage'}; ${outcome}).`,
    `Asked: ${rec.message}`,
    rec.choices.length ? `Legal choices: ${rec.choices.slice(0, 10).join('; ')}${rec.choices.length > 10 ? '; …' : ''}` : '',
    `Move: ${rec.move} (${who}).`,
    rec.why ? `His reason then: "${rec.why}"` : '',
    ...rec.ratings.map((r) => `Brad rated it ${r.score}/4 (${r.label})${r.tags?.length ? ` [${r.tags.join(', ')}]` : ''}${r.better_play ? `; better: ${r.better_play}` : ''}${r.note ? `; ${r.note}` : ''}.`),
    memories.length ? `Indexed by memory ${memories.map((id) => `#${id}`).join(', ')}.` : '',
    rec.board ? `Board then:\n${rec.board}` : '',
  ].filter(Boolean);
  const text = lines.join('\n');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
