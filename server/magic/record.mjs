/**
 * One folder per game, keeping EVIDENCE apart from INTERPRETATION.
 *
 *   meta.json        the run's fixed settings: mode, model, temperature, decks, opponent
 *   decisions.jsonl  one row per decision: prompt, raw model output, parsed choice,
 *                    every attempt, the outcome label, Warden verdicts, cost
 *   receipts.jsonl   every Warden receipt, verbatim
 *   events.jsonl     XMage's own game history (evidence; written from the engine, never by Steve)
 *   game-log.txt     XMage's game log text (evidence)
 *   plans.jsonl      Planning rung and up: every planning call, its ops, and the whole ledger after
 *   result.json      how it ended, plus per-game totals (and the final ledger on planning rungs)
 *
 * Steve's interpretation (a postgame recap, later phases) goes in its own file,
 * labelled as his, and never into events.jsonl or game-log.txt.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function gamesDir() {
  return process.env.STEVE_MAGIC_DIR?.trim() || path.join(ROOT, 'data', 'magic', 'games');
}

function stamp(date) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

export function createGameRecord(meta, { now = new Date(), dir = gamesDir() } = {}) {
  const time = stamp(now);
  let id = `${time}_${meta.mode}`;
  let folder = path.join(dir, id);
  fs.mkdirSync(dir, { recursive: true });
  for (let duplicate = 1; ; duplicate++) {
    try {
      fs.mkdirSync(folder);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      id = `${time}-${duplicate}_${meta.mode}`;
      folder = path.join(dir, id);
    }
  }
  const write = (name, value) => fs.writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
  const append = (name, row) => fs.appendFileSync(path.join(folder, name), `${JSON.stringify(row)}\n`);
  write('meta.json', { id, started_at: now.toISOString(), ...meta });

  return {
    id,
    folder,
    decision: (row) => append('decisions.jsonl', row),
    receipt: (row) => append('receipts.jsonl', row),
    plan: (row) => append('plans.jsonl', row),
    events: (rows) => { for (const r of rows) append('events.jsonl', r); },
    observation: (row) => append('observations.jsonl', row),
    appendLog: (text) => fs.appendFileSync(path.join(folder, 'game-log.txt'), String(text || '')),
    // Settings only known once the table is open (the bridge jar that was loaded) join the fixed settings.
    amend: (fields) => {
      const file = path.join(folder, 'meta.json');
      write('meta.json', { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...fields });
    },
    finish: (result) => write('result.json', { finished_at: new Date().toISOString(), ...result }),
  };
}

/** A game Brad played himself (2026-12-24). It is for watching Steve, so no win rate, deck record or report pools it. */
export const playedByBrad = meta => meta?.opponent === 'brad';

/** Read every finished game back, for the summarizer. */
export function readGames(dir = gamesDir()) {
  if (!fs.existsSync(dir)) return [];
  const games = [];
  for (const id of fs.readdirSync(dir).sort()) {
    const folder = path.join(dir, id);
    const metaPath = path.join(folder, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    const readJsonl = (name) => {
      const p = path.join(folder, name);
      if (!fs.existsSync(p)) return [];
      return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    };
    const resultPath = path.join(folder, 'result.json');
    games.push({
      id,
      meta: JSON.parse(fs.readFileSync(metaPath, 'utf8')),
      result: fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null,
      decisions: readJsonl('decisions.jsonl'),
      plans: readJsonl('plans.jsonl'),
    });
  }
  return games;
}
