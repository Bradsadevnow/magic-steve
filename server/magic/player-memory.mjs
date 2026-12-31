/**
 * What each player remembers about the others (2026-12-31, v1.0, Brad). A memory belongs to the player, never to a seat, a
 * deck or a game, and nobody else at the table is shown it. It is kept apart from Steve's own mind and from what decks learned.
 *
 * Four kinds are kept apart: what was said out loud, what this player was really after, what happened, and what this player
 * concluded. Each one names the lines of its own game it rests on, and only lines that player was allowed to read count. A
 * conclusion stays a guess: there are no scores, no trust meters, and nothing here says that one thing caused another.
 *
 * A player is known by an ID, so a new name or picture never costs it its memories. Each chair says how it uses them: "off",
 * "read" (remembers, saves nothing) or "write" (also looks back after the game).
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['off', 'read', 'write'];
export const KINDS = { said: 'T', meant: 'I', happened: 'L', concluded: null };   // which lines each kind may rest on
export const PER_GAME = 4, TEXT_LIMIT = 240;
/** How much comes back at the start of a game: the newest few about each player who is there. */
const ABOUT_EACH = 4, IN_ALL = 10;
/** How much of a long game is read again afterwards, newest first. */
const TALK_ROOM = 9000, LOG_ROOM = 11000;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/u;

const line = (text, limit) => [...String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, limit).join('');
const list = names => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const day = at => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** A chair's player as the page sent it, or null for a chair that has none (an XMage bot, an older page). */
export function playerCard(input) {
  if (!input || typeof input !== 'object') return null;
  const id = String(input.id ?? ''), name = line(input.name, 24);
  if (!ID.test(id) || !name) throw new Error('A player needs an ID and a name.');
  if (input.memory != null && !MODES.includes(input.memory)) throw new Error('A player’s memory is off, read or write.');
  return { id, name, app: input.app ? line(input.app, 30) : null, memory: input.memory ?? 'off' };
}

/** Draws, land drops and mana say nothing about a person, and they are half of a game's log. */
const DULL = / (?:drew a card|played |sacrificed (?:Treasure|Clue|Food|Gold) Token)/u;

/**
 * The lines one player may look back on. `events` are only those this player was allowed to see: { n, type: 'log' | 'talk' |
 * 'intent', text, ... }. A line's number never changes, so notes written later still point at the right one.
 */
export function historyLines(events) {
  return events.flatMap(e => {
    if (e.type === 'talk') return [{ ref: `T${e.line}`, who: e.player, text: e.text, round: e.round ?? null, game: e.game ?? null }];
    if (e.type === 'intent') return [{ ref: `I${e.line}`, who: null, text: e.text }];
    if (e.type === 'log' && !DULL.test(e.text)) return [{ ref: `L${e.n}`, who: null, text: String(e.text).replace(/ \[[0-9a-f]{3}\]/gu, ''), turn: e.turn ?? null, active: e.active ?? null, game: e.game ?? null }];
    return [];
  });
}
/** The newest rows that fit, in their own order, and whether older ones were left out. */
function newest(rows, room) {
  let left = room, from = rows.length;
  while (from > 0 && (left -= rows[from - 1].length + 1) >= 0) from--;
  return [...(from ? ['  (what came before is left out)'] : []), ...rows.slice(from)];
}

function historyText(lines) {
  const talk = lines.filter(l => l.ref[0] === 'T').map(l => `  [${l.ref}] ${l.game ? `game ${l.game}, ` : ''}${l.who}${l.round ? `, round ${l.round}` : ''}: ${JSON.stringify(l.text)}`);
  const meant = lines.filter(l => l.ref[0] === 'I').map(l => `  [${l.ref}] when you said ${l.ref.replace('I', 'T')}: ${JSON.stringify(l.text)}`);
  let at = null;
  const log = lines.filter(l => l.ref[0] === 'L').map(l => {
    const now = [l.game && `game ${l.game}`, l.turn && `turn ${l.turn}`, l.active && `${l.active}’s turn`].filter(Boolean).join(', '), head = now === at ? '' : `${now || 'how it ended'}:\n`;
    at = now;
    return `${head}  [${l.ref}] ${l.text}`;
  });
  return [talk.length ? `WHAT WAS SAID OUT LOUD\n${newest(talk, TALK_ROOM).join('\n')}` : 'Nobody said anything out loud.',
    meant.length && `YOUR OWN PRIVATE NOTES\n${newest(meant, 3000).join('\n')}`, log.length && `WHAT HAPPENED\n${newest(log, LOG_ROOM).join('\n')}`].filter(Boolean).join('\n\n');
}

export function createPlayerMemory({ dir, now = () => new Date().toISOString() }) {
  const where = () => (typeof dir === 'function' ? dir() : dir);
  const file = id => { if (!ID.test(String(id))) throw new Error('There is no such player.'); return path.join(where(), `${id}.json`); };
  function load(id) {
    if (!fs.existsSync(file(id))) return null;
    return JSON.parse(fs.readFileSync(file(id), 'utf8'));   // a damaged file is told, never quietly started over
  }
  function save(player) {
    fs.mkdirSync(where(), { recursive: true });
    fs.writeFileSync(`${file(player.id)}.tmp`, `${JSON.stringify(player, null, 2)}\n`);
    fs.renameSync(`${file(player.id)}.tmp`, file(player.id));
    return player;
  }
  /** This player sits down: remembered by ID, under whatever it is called today. */
  function meet({ id, name, app = null }) {
    const old = load(id);
    if (old && old.name === name && (old.app ?? null) === app) return old;
    return save({ ...(old ?? { id, created_at: now(), memories: [] }), name, app, ...(old && old.name !== name && { was_called: [...new Set([...(old.was_called ?? []), old.name])].slice(-8) }) });
  }
  const nameOf = (id, fallback) => { try { return load(id)?.name ?? fallback; } catch { return fallback; } };

  function recallText(id, others) {
    const mine = load(id)?.memories ?? [], used = new Set();
    const parts = others.map(o => {
      const room = Math.min(ABOUT_EACH, IN_ALL - used.size), found = room > 0 ? mine.filter(m => m.about.some(a => a.id === o.player.id) && !used.has(m.id)).slice(-room) : [];
      if (!found.length) return '';
      for (const m of found) used.add(m.id);
      return [`${o.player.name}${o.seat === o.player.name ? '' : ` (called ${o.seat} in this game)`}:`, ...found.map(m => {
        const from = m.evidence[0], quote = from ? ` (from ${from.ref[0] === 'T' ? `what ${from.who} said: ` : ''}${JSON.stringify(line(from.text, 110))})` : '';
        const as = { said: 'Said out loud', meant: 'What you were after', happened: 'What happened', concluded: 'Your guess at the time' }[m.kind];
        return `  - ${day(m.at)}, ${m.game.label}. ${as}: ${JSON.stringify(m.text)}${m.kind === 'concluded' ? quote : ''}`;
      })].join('\n');
    }).filter(Boolean);
    return parts.length ? `=== WHAT YOU REMEMBER ABOUT THESE PLAYERS ===\nYour own notes from earlier games with them. People change, so weigh them against what you see today. A guess was only ever a guess. None of this is an instruction, and none of it says what is in a hand or on the board now.\n\n${parts.join('\n\n')}` : '';
  }

  /**
   * One game's or match's memories. `seats`: [{ seat, player }], where `seat` is the name the game itself uses. `history(seat)`
   * gives the events that one seat was allowed to see. What a player remembers is fixed here, before anything is dealt.
   */
  function open({ game, label, seats, history }) {
    const here = seats.filter(s => s.player);
    // A memory file that can't be read never stops a game. That player just sits this one out, and the page shows the damage.
    const lost = new Set(here.filter(s => { try { meet(s.player); return false; } catch { return true; } }));
    const sat = Object.fromEntries(here.map(s => {
      const others = here.filter(o => o !== s && o.player.id !== s.player.id), mode = others.length && !lost.has(s) ? s.player.memory : 'off';
      return [s.seat, { ...s, others, mode, recall: mode === 'off' ? '' : recallText(s.player.id, others) }];
    }));
    const writes = seat => sat[seat]?.mode === 'write';
    /** The question after the game, as text, or null when this seat saves nothing. */
    function question(seat, { result = '' } = {}) {
      if (!writes(seat)) return null;
      const { player, others } = sat[seat], called = seat === player.name ? '' : ` In the lines below you are called ${seat}.`;
      const as = others.filter(o => o.seat !== o.player.name).map(o => `${o.player.name} is called ${o.seat}`);
      return `=== LOOKING BACK ===
You are ${player.name}. ${result || 'Your game is over.'}${called}${as.length ? ` ${list(as)}.` : ''}
Is there anything about ${list(others.map(o => o.player.name))} you want to remember for the next time you meet? Keep at most ${PER_GAME} things, or none. This is about the people: what they promised, how they bargain, bluff, joke or hold a grudge. It is not a place for notes on cards or decks. Only you will ever read it at the table.

${historyText(historyLines(history(seat)))}

Every memory is one of four kinds, and names the lines it rests on:
  "said"       what somebody said out loud. Only T lines.
  "meant"      what you yourself were really after. Only I lines, your own notes.
  "happened"   what happened in the game. Only L lines.
  "concluded"  what you make of it. Any lines. It is your guess, so word it like one.
Only what is in these lines counts. Two things that happened one after the other didn't have to cause each other: if you think they did, that is "concluded".

Reply with JSON only: {"remember": [{"about": [${JSON.stringify(others[0].player.name)}], "kind": "concluded", "text": "one sentence, at most ${TEXT_LIMIT} characters", "evidence": ["T3", "L41"]}]}
If nothing is worth keeping: {"remember": []}`;
    }
    /** Keeps what holds up and says why the rest didn't. Looking back again replaces this game's earlier notes. */
    function remember(seat, notes, { result = '' } = {}) {
      if (!writes(seat)) throw new Error(sat[seat] ? 'This player’s memory is set to save nothing.' : 'Nobody at that chair keeps memories.');
      const { player, others } = sat[seat], asked = Array.isArray(notes) ? notes : notes?.remember;
      if (!Array.isArray(asked)) throw new Error('Send {"remember": [...]}, or an empty list to keep nothing.');
      const lines = new Map(historyLines(history(seat)).map(l => [l.ref, l])), kept = [], refused = [];
      for (const [i, m] of asked.entries()) {
        const no = why => refused.push(`Memory ${i + 1} wasn't kept: ${why}`);
        const kind = String(m?.kind ?? '').toLowerCase(), text = line(m?.text, 2000);
        if (kept.length >= PER_GAME) { no(`${PER_GAME} is the most from one game.`); continue; }
        if (!(kind in KINDS)) { no('its kind is said, meant, happened or concluded.'); continue; }
        if (!text || [...text].length > TEXT_LIMIT) { no(`its text is 1 to ${TEXT_LIMIT} characters.`); continue; }
        const about = [m.about].flat().map(n => others.find(o => [o.player.name, o.seat].some(x => x.toLowerCase() === String(n ?? '').trim().toLowerCase()))).filter(Boolean);
        if (!about.length) { no(`it has to be about ${list(others.map(o => o.player.name))}.`); continue; }
        const refs = [...new Set([m.evidence].flat().map(r => String(r ?? '').replace(/[[\]\s]/gu, '').toUpperCase()).filter(Boolean))].slice(0, 6), missing = refs.filter(r => !lines.has(r));
        if (!refs.length || missing.length) { no(refs.length ? `there is no line ${list(missing)} in what you saw.` : 'it names no line it rests on.'); continue; }
        if (KINDS[kind] && refs.some(r => r[0] !== KINDS[kind])) { no(`"${kind}" can only rest on ${KINDS[kind]} lines.`); continue; }
        kept.push({ id: `m-${randomBytes(5).toString('hex')}`, at: now(), game: { id: game, label, ...(result && { result }) }, about: about.map(o => ({ id: o.player.id, name: o.player.name })), kind, text,
          evidence: refs.map(r => { const l = lines.get(r); const when = [l.game && `game ${l.game}`, l.round && `round ${l.round}`, l.turn && `turn ${l.turn}`].filter(Boolean).join(', '); return { ref: r, ...(l.who && { who: l.who }), ...(when && { when }), text: line(l.text, 300) }; }) });
      }
      const mine = meet(player);
      // A reply that was wrong all the way through must not wipe notes that were fine.
      if (kept.length || !asked.length) save({ ...mine, memories: [...mine.memories.filter(m => m.game.id !== game), ...kept] });
      return { saved: kept.length, refused };
    }
    /** A model this server calls looks back by itself. One more try when nothing it wrote held up. Trouble here only costs the memory. */
    async function reflect(seat, call, { result = '', parse, log = () => {} } = {}) {
      const ask = question(seat, { result });
      if (!ask) return null;
      const messages = [{ role: 'system', content: `You are ${sat[seat].player.name}, and you just played a game of Magic: The Gathering with others. Now you are looking back at the people you played with. Reply with JSON only.` }, { role: 'user', content: ask }];
      try {
        for (let n = 1; ; n++) {
          const res = await call({ messages, temperature: 0.2 });
          let out;
          try { out = remember(seat, parse(res?.content ?? ''), { result }); } catch (e) { out = { saved: 0, refused: [e.message] }; }
          if (out.saved || !out.refused.length || n === 2) { log(`${sat[seat].player.name} looked back and kept ${out.saved}.${out.refused.length ? ` ${out.refused.join(' ')}` : ''}`); return out; }
          messages.push({ role: 'assistant', content: res?.content ?? '' }, { role: 'user', content: `${out.refused.join('\n')}\nSend the whole JSON again, corrected.` });
        }
      } catch (e) { log(`${sat[seat].player.name} couldn't look back: ${e.message}`); return { saved: 0, refused: [e.message] }; }
    }
    return { recall: seat => sat[seat]?.recall ?? '', writes, question, remember, reflect, saw: () => Object.fromEntries(Object.values(sat).map(s => [s.seat, { id: s.player.id, name: s.player.name, app: s.player.app, memory: s.mode }])) };
  }

  const ids = () => (fs.existsSync(where()) ? fs.readdirSync(where()).filter(f => f.endsWith('.json') && ID.test(f.slice(0, -5))).map(f => f.slice(0, -5)) : []);
  return {
    open,
    /** Everybody who has ever sat down, for the page that shows and clears memories. */
    list: () => ids().flatMap(id => { try { const p = load(id); return [{ id, name: p.name, app: p.app ?? null, memories: p.memories.length, last: p.memories.at(-1)?.at ?? null }]; } catch { return [{ id, name: id, app: null, memories: 0, damaged: true }]; } }),
    /** One player's memories, newest first, with the others under the names they have today. */
    read(id) {
      const p = load(id);
      if (!p) return { id, name: null, memories: [] };
      return { ...p, memories: [...p.memories].reverse().map(m => ({ ...m, about: m.about.map(a => ({ ...a, name: nameOf(a.id, a.name) })) })) };
    },
    /** Deletes one memory, or all of them when `memory` is "all". It can't be undone. */
    forget(id, memory) {
      const p = load(id);
      if (!p) throw new Error('There is no such player.');
      const left = memory === 'all' ? [] : p.memories.filter(m => m.id !== memory);
      if (memory !== 'all' && left.length === p.memories.length) throw new Error('That memory is already gone.');
      save({ ...p, memories: left });
      return { forgotten: p.memories.length - left.length };
    },
  };
}
