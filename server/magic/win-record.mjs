/**
 * Who wins, and with what (2026-12-31). Small files only: a table's own result, and an older game's meta and result, so it
 * never opens the big decision records. A table counts when somebody won it and nothing broke. A pod is one win and the
 * rest losses, and is kept apart from duels. Older games against Brad aren't a test of a deck, as before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { shownName } from './seat-records.mjs';

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const dirs = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort(); } catch { return []; } };
const kept = new Map();   // a finished game never changes

async function oldGame(folder) {
  const result = path.join(folder, 'result.json'), stamp = fs.statSync(result, { throwIfNoEntry: false })?.mtimeMs;
  if (!stamp) return null;
  if (kept.get(folder)?.stamp !== stamp) {
    const meta = read(path.join(folder, 'meta.json')), end = read(result);
    kept.set(folder, { stamp, row: meta && end && meta.opponent !== 'brad' && !meta.table && end.end_reason !== 'stopped' && ['steve', 'opponent'].includes(end.winner)
      ? { at: end.finished_at, size: meta.pod ? 4 : 2, seats: [{ player: null, model: meta.model ?? null, deck: meta.workshop?.name ?? meta.deck, id: meta.workshop?.id ?? null, won: end.winner === 'steve' }] } : null });
    await new Promise(done => setImmediate(done));
  }
  return kept.get(folder).row;
}

export async function winRecord({ tables, games }) {
  const rows = [];
  for (const id of dirs(tables)) {
    const t = read(path.join(tables, id, 'table.json'));
    if (!t?.result?.counts) continue;
    rows.push({ id, at: t.finished_at, size: t.chairs.length, seats: t.chairs.map(c => ({ player: c.bot ? null : c.player?.name ?? shownName(c.name), deck: c.deck, id: String(c.deck_id ?? '').replace(/^workshop:/u, '') || null, won: c.name === t.result.winner, bot: c.bot })) });
  }
  for (const id of dirs(games)) { const row = await oldGame(path.join(games, id)); if (row) rows.push({ id, ...row }); }
  const tally = keyOf => {
    const out = new Map();
    for (const row of rows) for (const seat of row.seats) {
      const key = seat.bot ? null : keyOf(seat);
      if (!key) continue;
      const line = out.get(key) ?? out.set(key, { name: seat.player && keyOf === byPlayer ? seat.player : String(seat.deck).trim(), id: seat.id, duels: { won: 0, lost: 0 }, pods: { won: 0, lost: 0 }, last: null }).get(key);
      line[row.size > 2 ? 'pods' : 'duels'][seat.won ? 'won' : 'lost']++;
      if (!line.last || row.at > line.last) line.last = row.at;
    }
    return [...out.values()].map(l => ({ ...l, played: l.duels.won + l.duels.lost + l.pods.won + l.pods.lost, won: l.duels.won + l.pods.won })).sort((a, b) => b.played - a.played || a.name.localeCompare(b.name));
  };
  const byPlayer = s => s.player, byDeck = s => s.id ?? (s.deck ? String(s.deck).trim() : null);
  return { games: rows.length, players: tally(byPlayer), decks: tally(byDeck),
    recent: rows.filter(r => r.seats.some(s => s.won)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 12).map(r => { const w = r.seats.find(s => s.won); return { id: r.id, at: r.at, size: r.size, winner: w.player, deck: String(w.deck).trim(), against: r.seats.filter(s => !s.won && s.player).map(s => s.player) }; }) };
}
