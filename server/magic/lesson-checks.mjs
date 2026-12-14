/**
 * The server side of the lessons ledger (lessons.mjs): finding the game a memory came from, the game record to
 * check it against, and the grounding pass over Steve's reflections. Reads his memory database; writes only the
 * ledger (data/magic/lessons.jsonl), never a memory row.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../memory.mjs';
import { listMemoryLibrary } from '../memory-recall.mjs';
import { gamesDir } from './record.mjs';
import { describeMove, historyByTurn } from './file-game.mjs';
import { appendLesson, groundReflection, lessonFor, lessonsFile, needsGrounding, readLessons } from './lessons.mjs';

const readJsonl = (file) => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
  : []);

/** The game a memory was drawn from: the game session its source turns belong to ("magic:<id>"), or null. */
export function gameForMemory(memory) {
  const ids = (Array.isArray(memory.source_turn_ids) ? memory.source_turn_ids : JSON.parse(memory.source_turn_ids || '[]')).map(Number).filter(Number.isSafeInteger);
  if (!ids.length) return null;
  const rows = getDb().prepare(`SELECT DISTINCT session_id FROM stm_turns WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  for (const row of rows) {
    const m = String(row.session_id).match(/^magic(?:-review)?:([0-9_-]+_[a-z]+)/u);
    if (m) return m[1];
  }
  return null;
}

/** The record of one game as evidence: XMage's history turn by turn, then every move Steve made, in card names. */
export function gameRecordText(id, dir = gamesDir()) {
  const folder = path.join(dir, id);
  if (!fs.existsSync(folder)) return null;
  const turns = historyByTurn(readJsonl(path.join(folder, 'events.jsonl')));
  const history = [...turns.entries()].sort((a, b) => a[0] - b[0])
    .map(([n, t]) => `Turn ${n}${t.player ? ` (${t.player})` : ''}:\n${t.lines.map((l) => `  - ${l}`).join('\n')}`).join('\n');
  const moves = readJsonl(path.join(folder, 'decisions.jsonl')).filter((d) => d.decided_by === 'steve' || d.decided_by === 'brad')
    .map((d) => `  - T${d.turn ?? '?'} ${d.message || d.action_type}: ${describeMove(d) || 'passed'}${d.decided_by === 'brad' ? ' (Brad played this)' : ''}`);
  return `What happened (the game engine's history):\n${history || '  (none)'}\n\nSteve's moves (the table's record):\n${moves.join('\n') || '  (none)'}`;
}

/** Every Magic lesson with its standing: for the Table and the grounding pass. */
export function listLessons({ file = lessonsFile() } = {}) {
  const rows = readLessons(file);
  return listMemoryLibrary().filter((m) => m.kind !== 'episode').map((m) => {
    const game = gameForMemory(m);
    const check = rows.filter((r) => r.type === 'grounding' && String(r.memory_id) === String(m.id)).at(-1) ?? null;
    return { id: m.id, fact: m.fact, category: m.category, game, lesson: lessonFor(m, rows), check: check && { verdict: check.verdict, reasoning: check.reasoning, at: check.at } };
  }).filter((m) => m.game || m.lesson.source !== 'reflection' || m.category === 'game_record');
}

let grounding = null;   // the pass in progress: { started_at, total, done, results }

export function groundingStatus() { return grounding; }

/** Checks each of Steve's reflections that has no verdict yet against the record of the game it came from. */
export function startGrounding({ callModel, file = lessonsFile(), dir = gamesDir(), log = () => {} }) {
  if (grounding && !grounding.finished_at) return grounding;
  const rows = readLessons(file);
  const todo = needsGrounding(listMemoryLibrary().filter((m) => m.kind !== 'episode'), rows)
    .map((m) => ({ memory: m, game: gameForMemory(m) })).filter((x) => x.game);
  grounding = { started_at: new Date().toISOString(), total: todo.length, done: 0, results: [] };
  const run = grounding;
  (async () => {
    for (const { memory, game } of todo) {
      const record = gameRecordText(game, dir);
      try {
        if (!record) throw new Error(`the record of ${game} is not on disk`);
        const out = await groundReflection({ claim: memory.fact, record, callModel });
        appendLesson(file, { type: 'grounding', memory_id: memory.id, game, verdict: out.verdict, reasoning: out.reasoning });
        run.results.push({ id: memory.id, game, verdict: out.verdict });
      } catch (e) {
        run.results.push({ id: memory.id, game, error: e.message });
        log(`grounding memory ${memory.id} failed: ${e.message}`);
      }
      run.done += 1;
    }
    run.finished_at = new Date().toISOString();
  })();
  return run;
}
