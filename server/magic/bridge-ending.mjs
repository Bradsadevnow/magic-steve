/**
 * How the game ended, from the bridge's own log (environment 45, 2026-12-18).
 *
 * Without keepAlive the bridge leaves its main loop once the client stops at GAME_OVER, and the JVM exits within about
 * a second. Our last get_game_history call lost that race (it threw, and the catch called it "the game may have just
 * ended"), and so did END_GAME_INFO, which XMage sends after GAME_OVER: 40 of 44 recorded games had no final life.
 * Game 2026-12-18_19-19-15 recorded Mage at 2, then "won"; the bridge log said Mage fetched Steam Vents, paid 2, and
 * died. The log file outlives the process, so the ending is read from it: XMage's GAME lines and the last life totals
 * after our last successful pull, up to GAME_OVER. Read-only, best-effort, and labelled with where it came from.
 */
import fs from 'node:fs';
import path from 'node:path';
import { interventionsFromLogLines } from './bridge-interventions.mjs';

const TAIL_BYTES = 4 * 1024 * 1024;

/** The bridge's log for a port: MAGIC_BRIDGE_LOG_DIR, or the launchers folder both launch scripts write to. */
export function bridgeLogFile(port, env = process.env) {
  const dir = env.MAGIC_BRIDGE_LOG_DIR?.trim() || env.MAGIC_LAUNCHERS?.trim() || 'C:/Users/bradl/dev';
  return path.join(dir, `steve-bridge-game-${port}.log`);
}

const plain = (html) => String(html).replace(/<[^>]*>/gu, '').replace(/&nbsp;/gu, ' ').replace(/&amp;/gu, '&').trim();

/** "T5 Postcombat Main | Mage:0hp,4h,9bf | Steve(me):6hp,2h,2bf | ..." → [{seat, life}]. */
export function lifeFromUpdate(data) {
  return [...String(data).matchAll(/\|\s*([^|:]+?)(?:\(me\))?:(-?\d+)hp/gu)].map((m) => ({ seat: m[1].trim(), life: Number(m[2]) }));
}

/** The ending in log lines (already parsed) after `since` (ms): GAME lines, the last life totals, and whether GAME_OVER came. */
export function endingFromLines(lines, since) {
  const events = [];
  let life = [];
  let gameOver = false;
  for (const line of lines) {
    const at = Date.parse(line.ts);
    if (!Number.isFinite(at) || at < since) continue;
    if (line.method === 'CHATMESSAGE' && /^GAME:/u.test(String(line.data))) events.push(plain(String(line.data).slice(5)));
    else if (/^GAME_UPDATE/u.test(line.method)) { const l = lifeFromUpdate(line.data); if (l.length) life = l; }
    else if (line.method === 'GAME_OVER') { gameOver = true; break; }
  }
  return { events, life, game_over: gameOver };
}

/** Reads the tail of the bridge log. Returns null when the file is missing or holds nothing after `since`. */
export async function readBridgeEnding(file, { since }) {
  let text;
  try {
    const fh = await fs.promises.open(file, 'r');
    try {
      const { size } = await fh.stat();
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { await fh.close(); }
  } catch { return null; }
  const lines = text.split('\n').flatMap((raw) => { try { return [JSON.parse(raw)]; } catch { return []; } });
  // Bridge interventions (environment 51) are logged as they happen, so one that came right before the end is here.
  const ending = { ...endingFromLines(lines, since), interventions: interventionsFromLogLines(lines, since) };
  if (!ending.events.length && !ending.life.length && !ending.game_over && !ending.interventions.length) return null;
  return { source: 'bridge_log', since: new Date(since).toISOString(), ...ending };
}
