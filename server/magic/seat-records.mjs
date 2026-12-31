/**
 * The games of the shared tables, one player at a time (2026-12-31, Brad: Cognition should show "anything that uses
 * steve's machinery"). A table keeps each seat's record under its own folder, so a game here is a table, a seat and a
 * record: `<table>~<seat>~<record>`. Only seats that planned are listed; a player who chooses directly has no plan.
 */
import fs from 'node:fs';
import path from 'node:path';

const TABLE = /^[0-9_-]+_table_[0-9a-f]{4}$/u, RECORD = /^[0-9_-]+_[a-z]+$/u;
/** Craig played his first games under his model's name. */
const RENAMED = { Gemma: 'Craig' };
export const shownName = name => RENAMED[name] ?? name;
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const folders = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

export const isSeatGame = id => String(id).includes('~');

/** The folder a seat's game is in, or null. Every part is matched against what is really on disk, never joined on trust. */
export function seatGameFolder(root, id) {
  const [table, seat, record, more] = String(id).split('~');
  if (more != null || !TABLE.test(table) || !RECORD.test(record ?? '') || !folders(path.join(root, table, 'seats')).includes(seat)) return null;
  const folder = path.join(root, table, 'seats', seat, record);
  return fs.existsSync(path.join(folder, 'meta.json')) ? folder : null;
}

/** A game with a person still in it keeps the others' hands and plans to themselves. */
export const seatGameHidden = (root, id, live) => { const table = String(id).split('~')[0]; return table === live && Boolean(read(path.join(root, table, 'table.json'))?.chairs?.some(c => c.provider === 'person')); };

export function listSeatGames(root, { live = null, limit = 40 } = {}) {
  const out = [];
  for (const table of folders(root).filter(name => TABLE.test(name)).sort().reverse().slice(0, limit)) {
    const about = read(path.join(root, table, 'table.json'));
    if (!about?.chairs) continue;
    for (const chair of about.chairs) {
      for (const record of folders(path.join(root, table, 'seats', chair.name)).filter(name => RECORD.test(name)).sort().reverse()) {
        const folder = path.join(root, table, 'seats', chair.name, record);
        if (!fs.existsSync(path.join(folder, 'plans.jsonl'))) continue;
        const id = `${table}~${chair.name}~${record}`;
        out.push({ id, player: chair.player?.name ?? shownName(chair.name), model: chair.model ?? null, provider: chair.provider ?? null, deck: chair.deck ?? null, format: about.format ?? null,
          against: about.chairs.filter(c => c.name !== chair.name).map(c => c.player?.name ?? shownName(c.name)), started_at: about.started_at ?? null,
          live: table === live, hidden: seatGameHidden(root, id, live), won: about.result?.winner ? about.result.winner === chair.name : null, place: about.result?.standings?.find(p => p.name === chair.name)?.place ?? null });
      }
    }
  }
  return out;
}
