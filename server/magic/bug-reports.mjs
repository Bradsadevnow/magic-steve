/**
 * What went wrong in the games, in one list (2026-12-31, Brad: "repurpose this whole ass tab to 'bug reports'"). It only
 * reads: what players flagged at the table, moves the game refused, and seats or games that broke. Marking one fixed is
 * the only thing written, to data/magic/bug-reports.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { shownName } from './seat-records.mjs';

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const dirs = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort().reverse(); } catch { return []; } };
const lines = file => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const short = (text, max = 700) => String(text ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
const REFUSED = { illegal: 'not a legal move', bridge_rejected: 'XMage said no', unparseable: 'the reply couldn’t be read' };

export function createBugReports({ tables, games, runs = () => [], file }) {
  const kept = new Map();   // decisions files run to 50 MB, so each is read once and again only when it changes
  const marks = () => read(file()) ?? {};

  async function refused(folder) {
    const at = path.join(folder, 'decisions.jsonl'), s = fs.statSync(at, { throwIfNoEntry: false });
    if (!s) return [];
    const stamp = `${s.size}:${s.mtimeMs}`;
    if (kept.get(at)?.stamp !== stamp) {
      const out = [];
      for (const line of (await fs.promises.readFile(at, 'utf8')).split('\n')) {
        if (!/"result":"(?:illegal|bridge_rejected|unparseable)"/u.test(line)) continue;
        try { const d = JSON.parse(line); for (const [i, a] of (d.attempts ?? []).entries()) if (REFUSED[a.result]) out.push({ n: d.n, turn: d.turn ?? null, i, result: a.result, asked: d.message, tried: a.parsed?.choice ?? a.raw, error: a.error, ok: /^(?:chose|passed)/u.test(d.outcome ?? '') }); } catch { /* a line still being written */ }
      }
      kept.set(at, { stamp, out });
    }
    return kept.get(at).out;
  }

  /** Newest first. `limit` is how many tables and how many older games are looked through. */
  async function list({ limit = 40 } = {}) {
    const out = [], done = marks(), add = r => out.push({ ...r, fixed: Boolean(done[r.key]) });
    for (const table of dirs(tables()).slice(0, limit)) {
      const root = path.join(tables(), table), about = read(path.join(root, 'table.json'));
      if (!about?.chairs) continue;
      const base = { game: table, folder: path.join('data', 'magic', 'tables', table).replaceAll('\\', '/'), players: about.chairs.map(c => c.player?.name ?? shownName(c.name)), env: about.env_version ?? null };
      const seats = Object.fromEntries((about.seats ?? []).map(s => [s.name, s])), planned = s => fs.existsSync(path.join(root, s?.record ?? '', 'plans.jsonl')) && s?.record ? `${table}~${s.name}~${path.basename(s.record)}` : null;
      for (const line of lines(path.join(root, 'events.jsonl'))) {
        if (!line.includes('"type":"flag"')) continue;
        try { const e = JSON.parse(line); if (e.type === 'flag') add({ ...base, key: `${table}#${e.n}`, kind: 'flag', who: shownName(e.seat), at: e.at, turn: e.turn, text: short(e.text) }); } catch { /* a line still being written */ }
      }
      for (const s of Object.values(seats)) {
        if (s.error) add({ ...base, key: `${table}#${s.name}:broke`, kind: 'broke', who: shownName(s.name), at: about.finished_at, turn: null, text: short(s.error) });
        if (!s.record) continue;
        for (const r of await refused(path.join(root, s.record))) add({ ...base, key: `${table}#${s.name}:${r.n}:${r.i}`, kind: 'refused', who: shownName(s.name), at: about.finished_at ?? about.started_at, turn: r.turn, n: r.n, link: planned(s),
          title: REFUSED[r.result], text: short(r.error || `${r.asked}: ${r.tried}`), tried: short(r.tried, 160), recovered: r.ok });
      }
      for (const [i, x] of (about.incidents ?? []).entries()) add({ ...base, key: `${table}#incident:${i}`, kind: 'broke', who: x.seat ? shownName(x.seat) : null, at: x.at ?? about.finished_at, turn: x.turn ?? null, text: short([x.kind, x.reason].filter(Boolean).join(": ")) });
      if (about.result && !about.result.winner && about.result.reason !== 'stopped') add({ ...base, key: `${table}#ended`, kind: 'broke', who: null, at: about.finished_at, turn: null, text: short(about.result.reason) });
    }
    for (const id of dirs(games()).slice(0, limit)) {
      const root = path.join(games(), id), meta = read(path.join(root, 'meta.json')) ?? {}, base = { game: id, folder: `data/magic/games/${id}`, players: [meta.deck, meta.opponent_deck].filter(Boolean), env: meta.env_version ?? null };
      const at = `${id.slice(0, 10)}T${id.slice(11, 19).replaceAll('-', ':')}Z`, failed = read(path.join(root, 'failed.json'));
      for (const line of lines(path.join(root, 'flags.jsonl'))) try { const f = JSON.parse(line); add({ ...base, key: `${id}#${f.n}`, kind: 'flag', who: 'Brad', at: f.at ?? at, turn: f.turn ?? null, n: f.n, link: id, text: short([f.kind, f.note].filter(Boolean).join(': ')) }); } catch { /* a damaged line */ }
      if (failed) add({ ...base, key: `${id}#failed`, kind: 'broke', who: null, at: failed.failed_at ?? at, turn: null, text: short(failed.error) });
      for (const r of await refused(root)) add({ ...base, key: `${id}#${r.n}:${r.i}`, kind: 'refused', who: null, at, turn: r.turn, n: r.n, link: id, title: REFUSED[r.result], text: short(r.error || `${r.asked}: ${r.tried}`), tried: short(r.tried, 160), recovered: r.ok });
    }
    for (const run of runs()) for (const [i, note] of (run.table?.notes ?? run.notes ?? []).entries()) add({ key: `run:${run.id}#${i}`, game: run.id, folder: null, players: [], env: null, kind: 'flag', who: note.by ?? note.seat ?? null, at: note.at ?? run.started_at, turn: note.turn ?? null, text: short(note.text) });
    return out.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  }

  function mark(key, fixed) {
    if (typeof key !== 'string' || !/^[\w:~ .#-]{3,200}$/u.test(key)) throw new Error('That is not a report.');
    const all = marks();
    if (fixed) all[key] = { at: new Date().toISOString() }; else delete all[key];
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(`${file()}.tmp`, `${JSON.stringify(all, null, 1)}\n`);
    fs.renameSync(`${file()}.tmp`, file());
  }
  return { list, mark };
}
