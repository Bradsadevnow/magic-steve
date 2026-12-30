/**
 * Plays a table of scripted players, with no model and no tokens, to prove the seats themselves (2026-12-30).
 *
 *   node tools/pod-check.mjs --players Gemma,Codex,Claude,Brad [--bots Ember,Moss] [--jar path] [--out Gemma:2,Codex:3]
 *                            [--crash Gemma:2] [--minutes 20] [--format commander|modern|ffa] [--port 19000]
 *
 *   --out    that player concedes in that round, so a knockout can be tried at any chair
 *   --crash  that player's bridge is stopped in that round, as if their computer died
 *   --jar    try a bridge that isn't the one games load
 *
 * It touches no game records and nothing of Steve's. It checks, all the way through: nobody's view holds another player's
 * hand, a player is told they are out only when they are, and the others play on. It prints what it saw as JSON.
 */
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createBridge } from '../server/magic/bridge.mjs';
import { seatTable } from '../server/magic/launch.mjs';
import { defaultSplit } from '../server/magic/decide.mjs';
import { commanderPrecons, modernDecks } from '../server/magic/decks.mjs';
import { momentOf } from '../server/magic/human-seat.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A simple, always-legal answer: play what it can, attack with everything, say no to the rest. `tried` stops repeats. */
export function scriptedAnswer(p, { tried = new Set(), random = Math.random, me = null } = {}) {
  const choices = p.choices ?? [], id = c => String(c.id ?? c.index);
  if (p.action_type === 'GAME_SELECT') {
    if (choices.some(c => c.choice_type === 'attacker')) return tried.has('attack') ? { choice: 'no' } : (tried.add('attack'), { attackers: choices.filter(c => c.choice_type === 'attacker').map(id).join(',') });
    if (choices.some(c => c.choice_type === 'blocker')) return { choice: 'no' };
    if (p.stack?.length) return { choice: 'no' };
    const next = choices.find(c => ['land', 'play_land', 'play', 'cast'].includes(c.action) && !tried.has(id(c)));
    if (!next) return { choice: 'no' };
    tried.add(id(next));
    return { choice: id(next), auto_tap: true };
  }
  if (p.items?.length) return { amounts: defaultSplit(p) };
  if (p.pile1 || p.pile2) return { pile: 1 };
  if (p.min != null && p.max != null && !choices.length) return { amount: p.min };
  if (p.response_type === 'boolean' || p.action_type === 'GAME_ASK') return { choice: 'no' };
  const others = choices.filter(c => !c.is_you && c.name !== me);
  const from = others.length ? others : choices;
  return from.length ? { choice: id(from[Math.floor(random() * from.length)]) } : { choice: 'no' };
}

/** Another player's hand in this seat's view, or null. A count is public; a card is not. */
export function leakedHand(state, me) {
  for (const p of state?.players ?? []) if (p.name !== me && p.hand?.length) return `${me} could see ${p.name}'s hand`;
  return null;
}

async function playSeat(seat, table, { plan, note }) {
  const bridge = createBridge({ url: seat.url });
  const out = { name: seat.name, answers: 0, refused: 0, views: 0, round: 0, end: null };
  let tried = new Set(), turn = '', waiting = Date.now(), lastRefusal = '';
  while (!table.done) {
    let p;
    try { p = await bridge.call('get_action_choices', {}, { timeout: 8000 }); } catch (e) {
      if (plan.crashed) { out.end = 'crashed'; break; }
      if (Date.now() - waiting > 60000) { out.end = `lost the bridge: ${e.message}`; break; }
      await sleep(500); continue;
    }
    if (p.game_over || p.player_dead) { out.end = p.game_over ? 'game_over' : 'player_dead'; break; }
    const s = await bridge.call('get_game_state', {}, { timeout: 8000 }).catch(() => null);
    if (s?.players) {
      out.views++;
      out.round = s.turn ?? out.round;
      table.rounds = Math.max(table.rounds, out.round);
      table.board = s.players.map(x => ({ name: x.name, life: x.life, left: Boolean(x.has_left) }));
      const leak = leakedHand(s, seat.name);
      if (leak && !table.leaks.includes(leak)) { table.leaks.push(leak); note(leak); }
      if (plan.out && out.round >= plan.out) { note(`${seat.name} concedes in round ${out.round}`); await bridge.call('concede', {}, { timeout: 10000 }); plan.out = null; continue; }
      if (plan.crash && out.round >= plan.crash) { plan.crash = null; plan.crashed = true; note(`${seat.name}'s bridge stops in round ${out.round}`); await seat.stop(); continue; }
    }
    if (!p.action_pending) { await sleep(150); continue; }
    waiting = Date.now();
    const now = `${momentOf(p.context).turn} ${momentOf(p.context).active}`;
    if (now !== turn) { turn = now; tried = new Set(); }
    const args = out.refused > 5 && lastRefusal === JSON.stringify(p.message) ? { choice: 'no' } : scriptedAnswer(p, { tried, me: seat.name });
    const sent = await bridge.call('choose_action', args, { timeout: 15 * 60000 }).catch(e => ({ lost: e.message }));
    out.answers++;
    if (sent.error || sent.success === false) { out.refused++; lastRefusal = JSON.stringify(p.message); (out.refusals ??= []).length < 5 && out.refusals.push(`${p.action_type} ${p.message}: ${sent.error}`.slice(0, 200)); }
    if (sent.game_over || sent.player_dead) { out.end = sent.game_over ? 'game_over' : 'player_dead'; break; }
  }
  out.end ??= table.done ? 'stopped' : 'time ran out';
  out.at = new Date().toISOString();
  note(`${seat.name}: ${out.end} (round ${out.round})`);
  return out;
}

/** Memory the bridges hold, in MB, by port. */
function memory(ports) {
  try {
    const text = execFileSync('powershell', ['-NoProfile', '-Command', `foreach($p in ${ports.join(',')}){ $c=Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if($c){ '{0} {1}' -f $p,[int]((Get-Process -Id $c.OwningProcess).WorkingSet64/1MB) } }; 'free {0}' -f [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1KB)`], { encoding: 'utf8', windowsHide: true });
    return Object.fromEntries(text.trim().split(/\r?\n/u).map(l => l.split(' ')).map(([k, n]) => [k, Number(n)]));
  } catch { return null; }
}

const list = v => String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);
const rounds = v => Object.fromEntries(list(v).map(x => x.split(':')).map(([n, r]) => [n, Number(r)]));

async function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/u, '')] = argv[i + 1];
  const players = list(opt.players), bots = list(opt.bots), leave = rounds(opt.out), crash = rounds(opt.crash);
  const ffa = opt.format === 'ffa', modern = ffa || opt.format === 'modern';   // ffa: four Modern decks at 20 life, so someone dies soon
  const decks = modern ? modernDecks() : commanderPrecons();
  const from = Number(opt.deck ?? 0);
  const chairs = [...players.map(name => ({ name })), ...bots.map(name => ({ name, bot: true }))].map((c, i) => ({ ...c, deckFile: decks[(from + i * 7) % decks.length].path }));
  const t0 = Date.now(), note = text => console.error(`${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s  ${text}`);
  const table = { leaks: [], rounds: 0, board: null, done: false };
  const seated = await seatTable({ chairs, log: note, firstPort: Number(opt.port ?? 19000), ...(opt.jar && { env: { MAGIC_BRIDGE_JAR: opt.jar } }),
    deckType: modern ? 'Constructed - Modern' : 'Variant Magic - Commander', gameType: ffa ? 'Free For All' : modern ? 'Two Player Duel' : 'Commander Free For All' });
  const opened = (Date.now() - t0) / 1000;
  const until = Date.now() + Number(opt.minutes ?? 20) * 60000;
  const ram = [];
  let deadline;
  const meter = setInterval(() => ram.push(memory(seated.seats.map(s => s.port))), 30000);
  try {
    // At the limit the match is ended first: a seat waiting on somebody who stopped answering would otherwise wait forever.
    deadline = setTimeout(async () => {
      table.done = true;
      const at = Date.now();
      note(`time is up; the table ${await seated.endMatch() ? 'ended' : 'would not end'} in ${Date.now() - at} ms`);
    }, until - Date.now());
    const results = await Promise.all(seated.seats.map(s => playSeat(s, table, { plan: { out: leave[s.name], crash: crash[s.name] }, note })));
    console.log(JSON.stringify({ chairs: chairs.map(c => `${c.name}${c.bot ? ' (bot)' : ''}: ${path.basename(c.deckFile, '.dck')}`), opened_s: Math.round(opened), took_s: Math.round((Date.now() - t0) / 1000), rounds: table.rounds, board: table.board, leaks: table.leaks, results,
      memory: { highest: ram.filter(Boolean).reduce((m, r) => { for (const [k, n] of Object.entries(r)) m[k] = k === 'free' ? Math.min(m[k] ?? n, n) : Math.max(m[k] ?? 0, n); return m; }, {}) } }, null, 1));
  } finally {
    table.done = true;
    clearInterval(meter);
    clearTimeout(deadline);
    await seated.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
