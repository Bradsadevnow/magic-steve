/**
 * The memory inspector's server side (Brad, 2026-12-15): recent games to pick from, and an on-demand reading of
 * whether each move fit the memories shown for it.
 *
 * Four observations per memory and decision, kept apart because none of them alone shows the memory caused the move:
 *   retrieved   recall ranked it (recall.jsonl "selected": the top candidates, injected or cut at the cap)
 *   injected    it was in the prompt (recall.jsonl "shown")
 *   referenced  his reply listed its id in "lessons" (decisions.jsonl "lessons_cited")
 *   consistent  a judge model's reading of move against memory (memory-use.jsonl, written here on request)
 *
 * The consistency reading is interpretation, not evidence. It goes in the game's own folder and nowhere else: unlike
 * the lessons ledger (lessons.mjs), it never becomes a track record Steve reads, so it can't leak between test arms.
 */
import fs from 'node:fs';
import path from 'node:path';
import { appliedPairs, judgeApplied } from './lessons.mjs';

const BATCH = 25;
const readJsonl = file => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } })
  : []);
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The newest recorded games, with what the picker shows: arm, result and length. */
export function listRecentGames(dir, limit = 40) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[0-9_-]+_[a-z]+$/u.test(entry.name))
    .map(entry => entry.name).sort().reverse().slice(0, limit)
    .flatMap(id => {
      const meta = readJson(path.join(dir, id, 'meta.json'));
      if (!meta) return [];
      const result = readJson(path.join(dir, id, 'result.json'));
      const memory = meta.workshop?.deck_memory;
      return [{
        id, deck: meta.workshop?.name ?? meta.deck ?? null, provider: meta.provider ?? null, env: meta.env_version ?? null,
        memory: memory ? (memory.mode === 'empty' ? 'empty' : `rev ${memory.revision}`) : null,
        winner: result?.winner ?? null, turns: result?.totals?.turns ?? null,
        recalls: fs.existsSync(path.join(dir, id, 'recall.jsonl')), judged: fs.existsSync(path.join(dir, id, 'memory-use.jsonl')),
      }];
    });
}

/** Judges every memory shown at one of his decisions in one game, in batches, and writes memory-use.jsonl. */
export async function judgeMemoryUse({ dir, id, callModel, model = null, now = () => new Date().toISOString() }) {
  const folder = path.join(dir, id);
  if (!/^[0-9_-]+_[a-z]+$/u.test(id) || !fs.existsSync(folder)) throw new Error('No such game.');
  const pairs = appliedPairs({ recalls: readJsonl(path.join(folder, 'recall.jsonl')), decisions: readJsonl(path.join(folder, 'decisions.jsonl')), cap: Infinity });
  if (!pairs.length) throw new Error('No memories were shown at his decisions in this game.');
  const rows = [];
  for (let i = 0; i < pairs.length; i += BATCH) {
    const judged = await judgeApplied({ pairs: pairs.slice(i, i + BATCH), callModel });
    for (const p of judged) rows.push({ at: now(), memory_id: p.memory_id, n: p.n, followed: p.followed, reasoning: p.reasoning, ...(model && { model }) });
  }
  fs.writeFileSync(path.join(folder, 'memory-use.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { pairs: rows.length, followed: rows.filter(r => r.followed === 'yes').length, contrary: rows.filter(r => r.followed === 'no').length };
}
