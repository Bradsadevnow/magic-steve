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

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const callOf = c => pick(c, ['prompt_tokens', 'completion_tokens', 'estimated', 'latency_ms']);
const recallOf = r => ({ ms: r.ms, estimated: r.estimated, ...(r.tokens && { tokens: { estimated: r.tokens.estimated } }) });
const DECISION = ['n', 'turn', 'context', 'message', 'action_type', 'choice', 'outcome', 'decided_by', 'first_attempt_valid', 'think_ms', 'ms',
  'tokens', 'usage', 'plan_check', 'serves', 'serves_valid', 'claim_mismatch', 'ledger_tokens'];

/** One decision with only what Stats and the scorecard read. `seen` holds the card names this game already listed. */
function slimDecision(d, seen) {
  const out = pick(d, DECISION);
  if (d.calls) out.calls = d.calls.map(callOf);
  if (d.attempts) out.attempts = d.attempts.map(a => ({ ...pick(a, ['result', 'validation_ms', 'repeated_first']), ...(a.move && { move: true }) }));
  if (d.recall) out.recall = recallOf(d.recall);
  if (d.policy_trace) out.policy_trace = true;
  if (d.diagnostic_timing) out.diagnostic_timing = pick(d.diagnostic_timing, ['policy_ms']);
  const me = Array.isArray(d.visible_state?.board) ? d.visible_state.board.find(s => s.is_you) : null;
  const fresh = [...new Set([...(me?.battlefield ?? []), ...(me?.graveyard ?? [])].map(c => c?.name).filter(name => name && !seen.has(name)))];
  if (fresh.length) {
    for (const name of fresh) seen.add(name);
    out.visible_state = { board: [{ is_you: true, battlefield: fresh.map(name => ({ name })) }] };
  }
  return out;
}
const statuses = list => (list ?? []).map(e => ({ status: e?.status }));
const slimPlan = p => ({
  ...pick(p, ['n', 'turn', 'outcome', 'think_ms']),
  ...(p.calls && { calls: p.calls.map(callOf) }),
  ...(p.recall && { recall: recallOf(p.recall) }),
  ...(p.ledger_after && { ledger_after: { entries: (p.ledger_after.entries ?? []).map(e => pick(e, ['id', 'status', 'closed_turn'])) } }),
  ...(p.ledger && { ledger: { objectives: statuses(p.ledger.objectives), plans: statuses(p.ledger.plans), tasks: statuses(p.ledger.tasks) } }),
});

const slimmed = new Map();   // folder → { stamp, game }
const reading = new Map();     // dir → the read under way, shared by everyone asking

/**
 * Every game for the Stats tab and the table's scorecard, without the prompts and boards (2026-12-26: 316 games held
 * whole took over 4 GB and the server died a few seconds after a page asked). One game at a time, so the table keeps
 * answering, and a game that hasn't changed is not read again.
 */
export function readGameStats(dir = gamesDir()) {
  if (!reading.has(dir)) reading.set(dir, readSlim(dir).finally(() => reading.delete(dir)));
  return reading.get(dir);
}
async function readSlim(dir) {
  if (!fs.existsSync(dir)) return [];
  const games = [];
  for (const id of fs.readdirSync(dir).sort()) {
    const folder = path.join(dir, id);
    const file = name => path.join(folder, name);
    if (!fs.existsSync(file('meta.json'))) continue;
    const stamp = ['meta.json', 'result.json', 'decisions.jsonl', 'plans.jsonl'].map(name => { const s = fs.statSync(file(name), { throwIfNoEntry: false }); return s ? `${s.size}:${s.mtimeMs}` : '-'; }).join('|');
    let kept = slimmed.get(folder);
    if (kept?.stamp !== stamp) {
      const lines = async (name, slim) => (fs.existsSync(file(name)) ? (await fs.promises.readFile(file(name), 'utf8')).split('\n').filter(Boolean).map(l => slim(JSON.parse(l))) : []);
      const seen = new Set();
      kept = { stamp, game: {
        id,
        meta: JSON.parse(fs.readFileSync(file('meta.json'), 'utf8')),
        result: fs.existsSync(file('result.json')) ? JSON.parse(fs.readFileSync(file('result.json'), 'utf8')) : null,
        decisions: await lines('decisions.jsonl', d => slimDecision(d, seen)),
        plans: await lines('plans.jsonl', slimPlan),
      } };
      slimmed.set(folder, kept);
      await new Promise(done => setImmediate(done));
    }
    games.push(kept.game);
  }
  return games;
}

/** The newest games in the folder, one short line each, for the pages that open one. Reads two small files a game. */
export function listRecentGames(dir = gamesDir(), limit = 40) {
  if (!fs.existsSync(dir)) return [];
  const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[0-9_-]+_[a-z]+$/u.test(entry.name))
    .map(entry => entry.name).sort().reverse().slice(0, limit)
    .flatMap(id => {
      const meta = read(path.join(dir, id, 'meta.json'));
      if (!meta) return [];
      const result = read(path.join(dir, id, 'result.json'));
      return [{ id, deck: meta.workshop?.name ?? meta.deck ?? null, provider: meta.provider ?? null, env: meta.env_version ?? null,
        winner: result?.winner ?? null, turns: result?.totals?.turns ?? null }];
    });
}
