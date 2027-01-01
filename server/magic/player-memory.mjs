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
 *
 * A player holds up to 100 notes and tends them itself, at the same look back (2026-12-31, Brad): it can hold on to one, join
 * several, or let one go. A note let go is never told again, but it stays in the file and can be brought back from the page.
 * It sits down with a few, and something said or done in the game can bring back another. The search matches meaning with
 * the small model Steve's own mind uses; without that model it matches words.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['off', 'read', 'write'];
export const KINDS = { said: 'T', meant: 'I', happened: 'L', concluded: null };   // which lines each kind may rest on
export const PER_GAME = 4, TEXT_LIMIT = 240;
/** How many notes a player holds. Past that, the oldest one it never chose to hold on to rests. */
export const HOLDS = 100;
/** How many come back at the start of a game: 8 against one player, 9 shared between several. Half are ones it chose to keep. */
const AT_FIRST = others => (others === 1 ? 8 : Math.floor(9 / others));
/** How many more the game itself may bring back, at most one in anybody's turn. */
export const COMES_BACK = 6;
/** Goes with the notes of a model this server calls. It can't search a memory, so its notes are already in front of it. */
export const USE_THEM = 'These are your memories of them. See if they pulled Some Bullshit™️ before. This is a social game. You have the machinery for agency. Use it.';
/**
 * How alike two lines must be before one brings the other back. Measured 2026-12-31 on 18 notes: lines that should bring
 * one back scored 0.55 to 0.80 (one missed, at 0.32), idle talk at most 0.35, and a plain attack or life gain up to 0.41.
 */
const ALIKE = { talk: 0.46, log: 0.52, elsewhere: 0.55 };
/** Older notes shown at the look back, so a player can tend them. */
const OLDER = 40, OLDER_ROOM = 7000;
/** How much of a long game is read again afterwards, newest first. */
const TALK_ROOM = 9000, LOG_ROOM = 11000;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/u;

const line = (text, limit) => [...String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, limit).join('');
const ref = n => String(n ?? '').replace(/[[\]\s]/gu, '').toUpperCase();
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

const active = notes => (notes ?? []).filter(m => !m.retired);
/** Every reading of one game's look back starts from the notes as they were before it, so looking back twice changes nothing twice. */
const untended = (notes, game) => notes.filter(m => m.tended !== game).map(m => {
  const { retired, kept, ...rest } = m, held = kept?.filter(k => k.game !== game);
  return { ...rest, ...(held?.length && { kept: held }), ...(retired && retired.during !== game && { retired }) };
});
const AS = { said: 'Said out loud', meant: 'What you were after', happened: 'What happened', concluded: 'Your guess at the time' };
const SMALL = new Set('about after again also attack attacked been before card cards cast didn does don even from game have here into just like make more much next only over said than that their them then there they thing this time turn turns very want were what when which will with would your you'.split(' '));
const words = text => new Set((String(text).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(w => !SMALL.has(w)));

/** `embed` turns a text into the bytes of its vector, or null when there is no model. */
export function createPlayerMemory({ dir, now = () => new Date().toISOString(), embed = async () => null }) {
  const vectors = new Map();
  async function vector(text) {
    if (!vectors.has(text)) {
      const b = await embed(text).catch(() => null);
      if (!b) return null;
      if (vectors.size > 4000) vectors.clear();
      vectors.set(text, new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    }
    return vectors.get(text);
  }
  /** How alike two texts are, 0 to 1. Without the model, shared words decide. */
  async function alike(a, b) {
    const [x, y] = [await vector(a), await vector(b)];
    if (x && y) return x.reduce((sum, v, i) => sum + v * y[i], 0);
    const mine = words(a), shared = [...words(b)].filter(w => mine.has(w));
    return shared.length > 1 || shared.some(w => w.length > 5) ? 0.6 : 0;
  }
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

  /** One note as its owner reads it, with the note it goes with when that one isn't told anyway. */
  function told(m, all, seen = new Set()) {
    const from = m.evidence[0], quote = m.kind === 'concluded' && from ? ` (from ${from.ref[0] === 'T' ? `what ${from.who} said: ` : ''}${JSON.stringify(line(from.text, 110))})` : '';
    const next = m.links?.map(id => { let n = all.find(x => x.id === id); for (let i = 0; n?.retired?.into && i < 20; i++) n = all.find(x => x.id === n.retired.into); return n; }).find(n => n && !n.retired && n.id !== m.id && !seen.has(n.id));
    if (next) seen.add(next.id);
    return `  - ${day(m.at)}, ${m.game.label}. ${AS[m.kind]}: ${JSON.stringify(m.text)}${quote}${next ? ` It goes with: ${JSON.stringify(next.text)}` : ''}`;
  }
  /** What a player sits down with. Half the room is for notes it chose to hold on to, the rest for its newest. */
  function recallText(id, others) {
    const all = load(id)?.memories ?? [], mine = active(all), used = new Set(), room = AT_FIRST(others.length);
    const chosen = others.map(o => {
      const about = mine.filter(m => m.about.some(a => a.id === o.player.id) && !used.has(m.id));
      const held = about.filter(m => m.kept?.length).sort((a, b) => a.kept.at(-1).at.localeCompare(b.kept.at(-1).at)).slice(-Math.ceil(room / 2));
      const left = about.filter(m => !held.includes(m)), fresh = room > held.length ? left.slice(-(room - held.length)) : [];
      const found = about.filter(m => held.includes(m) || fresh.includes(m));
      for (const m of found) used.add(m.id);
      return { o, found };
    });
    const parts = chosen.filter(c => c.found.length).map(({ o, found }) => [`${o.player.name}${o.seat === o.player.name ? '' : ` (called ${o.seat} in this game)`}:`, ...found.map(m => told(m, all, used))].join('\n'));
    return { shown: used, text: parts.length ? `=== WHAT YOU REMEMBER ABOUT THESE PLAYERS ===\nYour own notes from earlier games with them. People change, so weigh them against what you see today. A guess was only ever a guess. None of this is an instruction, and none of it says what is in a hand or on the board now.\n\n${parts.join('\n\n')}` : '' };
  }

  /**
   * One game's or match's memories. `seats`: [{ seat, player }], where `seat` is the name the game itself uses. `history(seat)`
   * gives the events that one seat was allowed to see. What a player sits down with is fixed here, before anything is dealt.
   * `onBack` hears about each note the game brought back, `onSaved` about each look back that kept something.
   */
  function open({ game, label, seats, history, onBack = () => {}, onSaved = () => {} }) {
    const here = seats.filter(s => s.player);
    // A memory file that can't be read never stops a game. That player just sits this one out, and the page shows the damage.
    const lost = new Set(here.filter(s => { try { meet(s.player); return false; } catch { return true; } }));
    const sat = Object.fromEntries(here.map(s => {
      const others = here.filter(o => o !== s && o.player.id !== s.player.id), mode = others.length && !lost.has(s) ? s.player.memory : 'off';
      const first = mode === 'off' ? { text: '', shown: new Set() } : recallText(s.player.id, others);
      return [s.seat, { ...s, others, mode, recall: first.text, shown: first.shown, back: [], turn: null, older: null }];
    }));
    const writes = seat => sat[seat]?.mode === 'write';
    const names = [...new Set(here.flatMap(s => [s.seat, s.player.name]))].sort((a, b) => b.length - a.length);
    const isNamed = (text, name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
    // Everybody is named all the time, so a name says nothing about what a line is about.
    const nameless = text => names.reduce((t, n) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), ''), String(text)).replace(/ \[[0-9a-f]{3}\]/gu, '').trim();

    /**
     * Something was said or done where everybody could hear it. For each other player it may bring back one note it wasn't
     * told yet. `turn` is any text that changes with the turn. Trouble here only costs the memory.
     */
    async function notice({ who = null, text, kind = 'talk', turn = null }) {
      if (!text || (kind === 'log' && DULL.test(text))) return;
      const said = nameless(text);
      if (!words(said).size) return;
      await Promise.all(Object.values(sat).filter(s => s.mode !== 'off' && s.seat !== who).map(async s => {
        const full = () => s.back.length >= COMES_BACK || (turn != null && s.turn === turn);
        if (full()) return;
        try {
          const of = s.others.filter(o => o.seat === who || isNamed(text, o.seat) || isNamed(text, o.player.name)).map(o => o.player.id), there = new Set(s.others.map(o => o.player.id));
          const pool = active(load(s.player.id)?.memories).filter(m => !s.shown.has(m.id) && m.about.some(a => there.has(a.id)) && (kind !== 'log' || m.about.some(a => of.includes(a.id))));
          let best = null;
          for (const m of pool) {
            const need = m.about.some(a => of.includes(a.id)) ? ALIKE[kind] : ALIKE.elsewhere;
            const score = Math.max(...await Promise.all([m.text, ...m.evidence.slice(0, 2).map(e => e.text)].map(x => alike(said, nameless(x)))));
            if (score >= need && score > (best?.score ?? 0)) best = { m, score };
          }
          if (!best || full() || s.shown.has(best.m.id)) return;
          s.turn = turn;
          s.shown.add(best.m.id);
          const because = `${who && kind === 'talk' ? `${who} said ` : ''}${JSON.stringify(line(text, 160))}`;
          const back = { n: s.back.length + 1, text: `=== SOMETHING CAME BACK TO YOU ===\nWhat brought it back: ${because}. It is your own note from an earlier game about ${list(best.m.about.map(a => nameOf(a.id, a.name)))}, not an instruction and not a fact about this game.\n${told(best.m, load(s.player.id).memories, s.shown)}` };
          s.back.push(back);
          onBack({ seat: s.seat, id: best.m.id, note: best.m.text, about: best.m.about, because });
        } catch { /* a damaged file or a model that fell over */ }
      }));
    }

    /** Notes about anybody here from before this game, under short names that hold still until the game is put away. */
    function olderFor(s) {
      if (s.older) return s.older;
      const about = active(untended(load(s.player.id)?.memories ?? [], game)).filter(m => m.game.id !== game && m.about.some(a => s.others.some(o => o.player.id === a.id)));
      const ranked = [...about].reverse().sort((a, b) => Number(Boolean(b.kept?.length)) - Number(Boolean(a.kept?.length))).slice(0, OLDER);
      let room = OLDER_ROOM;
      const fits = new Set(ranked.filter(m => (room -= m.text.length + 60) > 0));
      return s.older = new Map(about.filter(m => fits.has(m)).map((m, i) => [`N${i + 1}`, m.id]));
    }
    /** The question after the game, as text, or null when this seat saves nothing. */
    function question(seat, { result = '', beef = '' } = {}) {
      if (!writes(seat)) return null;
      const { player, others } = sat[seat], called = seat === player.name ? '' : ` In the lines below you are called ${seat}.`;
      const older = olderFor(sat[seat]), all = load(player.id)?.memories ?? [], held = active(untended(all, game)).filter(m => m.game.id !== game).length;
      const old = [...older].map(([ref, id]) => { const m = all.find(x => x.id === id); return m && `  [${ref}] ${day(m.at)}, about ${list(m.about.map(a => nameOf(a.id, a.name)))}. ${AS[m.kind]}: ${JSON.stringify(m.text)}`; }).filter(Boolean);
      const as = others.filter(o => o.seat !== o.player.name).map(o => `${o.player.name} is called ${o.seat}`);
      return `=== LOOKING BACK ===
You are ${player.name}. ${result || 'Your game is over.'}${called}${as.length ? ` ${list(as)}.` : ''}
Is there anything about ${list(others.map(o => o.player.name))} you want to remember for the next time you meet? Keep at most ${PER_GAME} things, or none. This is about the people: what they promised, how they bargain, bluff, joke or hold a grudge. It is not a place for notes on cards or decks. Only you will ever read it at the table.

${historyText(historyLines(history(seat)))}
${beef ? `\nHOW YOUR BEEF LEDGER STOOD AT THE END\n${beef}\nIt is gone once you leave. Whatever should still matter next time has to become a memory.\n` : ''}${old.length ? `\nYOUR OLDER NOTES ON THEM\n${old.join('\n')}\nYou hold ${held} of ${HOLDS} notes.${held > HOLDS - 10 ? ' You are nearly full, so join some or let some go. Otherwise the oldest ones you never chose to keep will rest.' : ''}\n` : ''}
Every memory is one of four kinds, and names the lines it rests on:
  "said"       what somebody said out loud. Only T lines.
  "meant"      what you yourself were really after. Only I lines, your own notes.
  "happened"   what happened in the game. Only L lines.
  "concluded"  what you make of it. Any lines. It is your guess, so word it like one.
Only what is in these lines counts. Two things that happened one after the other didn't have to cause each other: if you think they did, that is "concluded".

Reply with JSON only: {"remember": [{"about": [${JSON.stringify(others[0].player.name)}], "kind": "concluded", "text": "one sentence, at most ${TEXT_LIMIT} characters", "evidence": ["T3", "L41"]}]}
If nothing is worth keeping: {"remember": []}${old.length ? `
Your older notes are yours to look after. All of this is optional, and it goes in the same JSON:
  "with": ["N2"]                               inside a new memory: it belongs with that older note, such as a joke that came back
  "keep": ["N1"]                               hold on to these: they come to mind first next time
  "merge": [{"notes": ["N3", "N4"], "text": "..."}]   say several as one, adding nothing that wasn't in them
  "retire": ["N5"]                             let these rest: they stop coming to mind
Use each older note at most once in keep, merge and retire. Being wrong about somebody back then is no reason to hide it: say so in a new memory.` : ''}`;
    }
    /** Keeps what holds up and says why the rest didn't. Looking back again replaces this game's earlier notes. */
    function remember(seat, notes, { result = '' } = {}) {
      if (!writes(seat)) throw new Error(sat[seat] ? 'This player’s memory is set to save nothing.' : 'Nobody at that chair keeps memories.');
      const { player, others } = sat[seat], older = olderFor(sat[seat]), asked = Array.isArray(notes) ? notes : notes?.remember;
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
        const links = [m.with ?? []].flat().map(n => older.get(ref(n))).filter(Boolean).slice(0, 3);
        const refs = [...new Set([m.evidence].flat().map(r => String(r ?? '').replace(/[[\]\s]/gu, '').toUpperCase()).filter(Boolean))].slice(0, 6), missing = refs.filter(r => !lines.has(r));
        if (!refs.length || missing.length) { no(refs.length ? `there is no line ${list(missing)} in what you saw.` : 'it names no line it rests on.'); continue; }
        if (KINDS[kind] && refs.some(r => r[0] !== KINDS[kind])) { no(`"${kind}" can only rest on ${KINDS[kind]} lines.`); continue; }
        kept.push({ id: `m-${randomBytes(5).toString('hex')}`, at: now(), game: { id: game, label, ...(result && { result }) }, about: about.map(o => ({ id: o.player.id, name: o.player.name })), kind, text, ...(links.length && { links }),
          evidence: refs.map(r => { const l = lines.get(r); const when = [l.game && `game ${l.game}`, l.round && `round ${l.round}`, l.turn && `turn ${l.turn}`].filter(Boolean).join(', '); return { ref: r, ...(l.who && { who: l.who }), ...(when && { when }), text: line(l.text, 300) }; }) });
      }
      const mine = meet(player), done = { kept: 0, merged: 0, retired: 0 }, tends = !Array.isArray(notes) && ['keep', 'merge', 'retire'].some(k => [notes[k] ?? []].flat().length);
      let all = tends ? untended(mine.memories, game) : mine.memories;
      if (tends) {
        const touched = new Set(), at = now();
        const take = (n, what) => {
          const id = older.get(ref(n)), m = id && all.find(x => x.id === id && !x.retired);
          if (!m || touched.has(id)) { refused.push(`${what} wasn't done: ${m ? `${ref(n)} was already used` : `there is no older note ${line(n, 12)}`}.`); return null; }
          return m;
        };
        for (const j of [notes.merge ?? []].flat()) {
          const from = [...new Set([j?.notes ?? []].flat().map(ref))].map(n => take(n, 'A merge')), text = line(j?.text, 2000), no = why => refused.push(`A merge wasn't done: ${why}`);
          if (from.some(m => !m)) continue;
          if (from.length < 2) { no('it joins at least two older notes.'); continue; }
          if (!text || [...text].length > TEXT_LIMIT) { no(`its text is 1 to ${TEXT_LIMIT} characters.`); continue; }
          if (!from[0].about.some(a => from.every(m => m.about.some(b => b.id === a.id)))) { no('those notes aren’t about the same player.'); continue; }
          // What it says is now worth no more than its weakest part, and every line the old notes rested on comes along.
          const last = from.reduce((a, b) => (a.at > b.at ? a : b)), id = `m-${randomBytes(5).toString('hex')}`, links = [...new Set(from.flatMap(m => m.links ?? []))].filter(l => !from.some(m => m.id === l)).slice(0, 3);
          for (const m of from) { touched.add(m.id); m.retired = { at, during: game, into: id }; }
          const joined = { id, at: last.at, game: last.game, about: [...new Map(from.flatMap(m => m.about).map(a => [a.id, a])).values()], kind: from.every(m => m.kind === last.kind) ? last.kind : 'concluded', text, tended: game, from: from.map(m => m.id), ...(links.length && { links }), kept: [{ game, at }],
            evidence: from.flatMap(m => m.evidence.map(e => ({ ...e, game: e.game ?? `${day(m.at)}, ${m.game.label}` }))).slice(0, 12) };
          all.splice(all.indexOf(last) + 1, 0, joined);
          done.merged += from.length;
        }
        for (const n of [notes.retire ?? []].flat()) { const m = take(n, 'Letting one go'); if (m) { touched.add(m.id); m.retired = { at, during: game }; done.retired++; } }
        for (const n of [notes.keep ?? []].flat()) { const m = take(n, 'Holding on to one'); if (m) { touched.add(m.id); m.kept = [...m.kept ?? [], { game, at }].slice(-5); done.kept++; } }
      }
      const tended = done.kept + done.merged + done.retired > 0;
      // A reply that was wrong all the way through must not wipe notes that were fine.
      const fresh = kept.length > 0 || !asked.length;
      if (fresh || tended) {
        all = (tended ? all : mine.memories).filter(m => !fresh || m.game.id !== game || m.tended === game).concat(fresh ? kept : []);
        const over = active(all).length - HOLDS;
        if (over > 0) for (const m of active(all).filter(m => !m.kept?.length && m.game.id !== game).concat(active(all).filter(m => m.kept?.length)).slice(0, over)) m.retired = { at: now(), during: game, full: true };
        save({ ...mine, memories: all });
        onSaved({ seat, notes: kept.map(({ id, kind, text, about, evidence }) => ({ id, kind, text, about: about.map(a => a.name), rests_on: evidence })), ...(tended && { tended: done }) });
      }
      return { saved: kept.length, refused, ...(tended && { tended: done }) };
    }
    /** A model this server calls looks back by itself. One more try when nothing it wrote held up. Trouble here only costs the memory. */
    async function reflect(seat, call, { result = '', beef = '', parse, log = () => {} } = {}) {
      const ask = question(seat, { result, beef });
      if (!ask) return null;
      const messages = [{ role: 'system', content: `You are ${sat[seat].player.name}, and you just played a game of Magic: The Gathering with others. Now you are looking back at the people you played with. Reply with JSON only.` }, { role: 'user', content: ask }];
      try {
        for (let n = 1; ; n++) {
          const res = await call({ messages, temperature: 0.2 });
          let out;
          try { out = remember(seat, parse(res?.content ?? ''), { result }); } catch (e) { out = { saved: 0, refused: [e.message] }; }
          if (out.saved || out.tended || !out.refused.length || n === 2) { log(`${sat[seat].player.name} looked back and kept ${out.saved}.${out.tended ? ` Older notes: ${out.tended.kept} held, ${out.tended.merged} joined, ${out.tended.retired} let go.` : ''}${out.refused.length ? ` ${out.refused.join(' ')}` : ''}`); return out; }
          messages.push({ role: 'assistant', content: res?.content ?? '' }, { role: 'user', content: `${out.refused.join('\n')}\nSend the whole JSON again, corrected.` });
        }
      } catch (e) { log(`${sat[seat].player.name} couldn't look back: ${e.message}`); return { saved: 0, refused: [e.message] }; }
    }
    return { /** The notes this seat was told in this game, in the order it was told them. */ notes: seat => { const s = sat[seat]; if (!s?.shown.size) return []; const all = load(s.player.id)?.memories ?? []; return [...s.shown].flatMap(id => { const m = all.find(x => x.id === id); return m ? [{ id, text: m.text, about: s.others.filter(o => m.about.some(a => a.id === o.player.id)).map(o => o.seat) }] : []; }); },
      /** Everything a brain is told with its next question. */ recall: seat => { const notes = [sat[seat]?.recall, ...(sat[seat]?.back ?? []).map(b => b.text)].filter(Boolean); return notes.length ? [...notes, USE_THEM].join('\n\n') : ''; },
      /** The same in two parts, for an agent that is told each thing once. */ first: seat => sat[seat]?.recall ?? '', back: seat => (sat[seat]?.back ?? []).map(({ n, text }) => ({ n, text })), notice, writes, question, remember, reflect, saw: () => Object.fromEntries(Object.values(sat).map(s => [s.seat, { id: s.player.id, name: s.player.name, app: s.player.app, memory: s.mode }])) };
  }

  const ids = () => (fs.existsSync(where()) ? fs.readdirSync(where()).filter(f => f.endsWith('.json') && ID.test(f.slice(0, -5))).map(f => f.slice(0, -5)) : []);
  return {
    open,
    /** Everybody who has ever sat down, for the page that shows and clears memories. */
    list: () => ids().flatMap(id => { try { const p = load(id); return [{ id, name: p.name, app: p.app ?? null, memories: active(p.memories).length, resting: p.memories.length - active(p.memories).length, last: p.memories.at(-1)?.at ?? null }]; } catch { return [{ id, name: id, app: null, memories: 0, damaged: true }]; } }),
    /** One player's memories, newest first, with the others under the names they have today. */
    read(id) {
      const p = load(id);
      if (!p) return { id, name: null, memories: [] };
      return { ...p, holds: HOLDS, memories: [...p.memories].reverse().map(m => ({ ...m, about: m.about.map(a => ({ ...a, name: nameOf(a.id, a.name) })) })) };
    },
    /** Brings back a memory the player let go. */
    revive(id, memory) {
      const p = load(id), m = p?.memories.find(x => x.id === memory);
      if (!m?.retired) throw new Error('That memory isn’t resting.');
      if (active(p.memories).length >= HOLDS) throw new Error(`${p.name} already holds ${HOLDS} memories. Delete one first.`);
      delete m.retired;
      m.kept = [...m.kept ?? [], { game: 'page', at: now() }].slice(-5);   // so it isn't the first to rest again
      save(p);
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
