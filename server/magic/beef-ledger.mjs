/**
 * The Beef Ledger (2026-12-31, Brad): how each player at a Commander table stands with each of the others, as that player
 * sees it. The planner's table read (plans.mjs) is about the board: how dangerous somebody is, and what to do about it. This
 * is the social half, and it goes along with planning, moves and table talk alike.
 *
 * It is a belief, kept by the player and never corrected. Nobody else at the table is shown it, so what a player says out
 * loud and what its ledger says may differ. It decides no move, scores nothing and triggers nothing.
 *
 * Three things are kept apart (2027-01-01, Brad: "subjective interpretation, with independently recorded evidence"):
 *  - what the player thinks, in its own words, which may be wrong;
 *  - what it pointed to (`because`): lines of this game it was allowed to see, or its own notes from earlier games, with the words
 *    copied in. It may point to nothing, and then that is what the record says. Until 2027-01-01 such an entry was refused;
 *  - what the game saw between the two (`saw`), copied from the record when the entry is written. Its player doesn't choose it.
 * None of it shows that a reason caused a move.
 *
 * The dealer can be in it too (2027-01-01, Brad: "think of it like if you had beef with the dm"). `dm` is their name when they hold
 * no chair. They dealt every card, so any line of the game will do as a receipt against them.
 *
 * XMage's log says "Claude lost 7 life" on GPT's turn, and not who did it. So a line is told with whose turn it was, and
 * what to make of that is up to the player.
 */
import { feelingIn, readBeef, whoIs } from './plain-words.mjs';
import { historyLines } from './player-memory.mjs';

export const STANDS = { beef: 'beef', even: 'even', allies: 'allies', i_owe_them: 'you owe them', they_owe_me: 'they owe you', squashed: 'squashed' };
export const LINE = 200;
const RECEIPTS = 3, LATELY = 4, SAW = 3;
/** One's own draws, casts and gains say nothing about how somebody was treated. Blocks come many to an attack. */
const OWN_BUSINESS = / (?:drew|cast|activated|played|blocked|gained \d+ life)\b/u;

const clean = text => [...String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, LINE).join('');
const names = (text, name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
const refs = value => [...new Set([value ?? []].flat().flatMap(v => String(v ?? '').toUpperCase().match(/[TLM]\d+/gu) ?? []))].slice(0, RECEIPTS);
/** A line as a receipt reads: when, and whose turn or whose words. */
const told = l => (l.who ? `${l.who}${l.round ? `, round ${l.round}` : ''}: ${JSON.stringify(l.text)}` : `${l.active ? `on ${l.active}'s turn: ` : ''}${l.text}`);

/**
 * `players`: everybody at the table. `history(seat)`: the events that seat may see. `notes(seat)`: its own notes about those
 * here, [{ id, text, about: [seats] }], always in the same order. `onEntry` hears about each entry that is kept.
 */
export function createBeefLedger({ players, history, notes = () => [], onEntry = () => {}, dm = null }) {
  const kept = Object.fromEntries(players.map(p => [p, { rows: {}, refused: [] }])), out = new Set();
  const others = seat => players.filter(p => p !== seat && !out.has(p));
  /** Whom an entry may be about: the players, and the dealer. */
  const people = [...players, ...(dm ? [dm] : [])], called = who => (who === dm ? `${who} (the DM)` : who);
  const last = seat => history(seat).at(-1)?.n ?? 0;

  /** Everything this seat can point at, by its ref. */
  function receipts(seat) {
    const lines = new Map(historyLines(history(seat)).filter(l => l.ref[0] !== 'I').map(l => [l.ref, { ...l, text: clean(l.text) }]));
    notes(seat).forEach((m, i) => lines.set(`M${i + 1}`, { ref: `M${i + 1}`, memory: m.id, text: clean(m.text), about: m.about }));
    return lines;
  }
  /** Whether a line has to do with this player: theirs, on their turn, about them, or said to them. */
  const concerns = (l, who) => who === dm || l.who === who || l.active === who || l.about?.includes(who) || names(l.text, who);

  /** What passed between two players since event `after`, newest last. */
  function between(seat, who, after = 0) {
    const fresh = history(seat).filter(e => e.n > after);
    return historyLines(fresh).filter(l => {
      if (l.ref[0] === 'T') return l.who === who ? names(l.text, seat) || players.length === 2 : l.who === seat && names(l.text, who);
      if (l.ref[0] !== 'L' || OWN_BUSINESS.test(l.text)) return false;
      return (l.active === who && names(l.text, seat)) || (l.active === seat && names(l.text, who));
    }).slice(-LATELY);
  }

  /** What the record has on the two of them: what the game did and the deals they shook on. Not their talk, and not a choice of theirs. */
  const recorded = (seat, who) => historyLines(history(seat)).filter(l => (l.ref[0] === 'L' ? !OWN_BUSINESS.test(l.text) && ((l.active === who && names(l.text, seat)) || (l.active === seat && names(l.text, who)))
    : /^🤝 Deal,/u.test(l.text) && ((l.who === who && names(l.text, seat)) || (l.who === seat && names(l.text, who))))).slice(-SAW).map(l => ({ ref: l.ref, text: told({ ...l, text: clean(l.text) }) }));

  /**
   * One player writes down how it stands with others. Each entry stands alone, and a refused one says why. An agent hears at once
   * about a line that doesn't hold up and can fix it. With `loose`, for a model, only that line is left off, and it is told.
   */
  function write(seat, input, { round = null, loose = false } = {}) {
    const mine = kept[seat], saved = [], refused = [], left = [];
    const lines = receipts(seat);
    for (const e of readBeef(input ?? [], people.filter(p => p !== seat)).slice(0, people.length)) {
      const who = whoIs(e?.player, people), no = why => refused.push(`${who ?? (clean(e?.player) || 'An entry')}: ${why}`);
      if (!who || who === seat) { no(`name one of ${[...others(seat), ...(dm ? [dm] : [])].join(', ')} as "player".`); continue; }
      if (out.has(who)) { no('they are out of the game.'); continue; }
      const old = mine.rows[who] ?? null; let stands = clean(e.stands ?? old?.stands).toLowerCase().replace(/[\s-]+/gu, '_');
      if (!Object.hasOwn(STANDS, stands)) stands = feelingIn(e.stands) ?? '';
      if (!stands) { no(`"stands" is one of ${Object.keys(STANDS).join(', ')}.`); continue; }
      // Only something can be squashed. With nothing between them, they are even.
      if (stands === 'squashed' && (!old || old.stands === 'even')) stands = 'even';
      const same = old?.stands === stands, why = clean(e.why) || (same ? old.why : ''), asked = refs(e.because), because = [];
      if (!why) { no('say why, in a few words.'); continue; }
      const missing = asked.filter(r => !lines.has(r)), off = asked.filter(r => lines.has(r) && !concerns(lines.get(r), who)), good = asked.filter(r => !missing.includes(r) && !off.includes(r));
      const wrong = [missing.length && `there is no ${missing.join(' or ')} in what you saw.`, off.length && `${off.join(' and ')} has nothing to do with ${who}.`].filter(Boolean).join(' ');
      if (wrong && !loose) { no(wrong); continue; }
      if (wrong) left.push(`${who}: ${wrong}`);
      because.push(...(asked.length ? good.map(r => { const l = lines.get(r); return { ref: r, text: told(l), ...(l.who && { who: l.who }), ...(l.turn && { turn: l.turn }), ...(l.round && { round: l.round }), ...(l.memory && { memory: l.memory }) }; }) : same && why === old.why ? old.because : []));
      const row = { stands, why, wants: clean(e.wants) || old?.wants || '', angle: clean(e.angle) || old?.angle || '', because };
      if (old && JSON.stringify({ ...row }) === JSON.stringify({ stands: old.stands, why: old.why, wants: old.wants, angle: old.angle, because: old.because })) continue;
      Object.assign(row, { saw: recorded(seat, who) });
      mine.rows[who] = { ...row, round, n: last(seat) };
      saved.push(who);
      onEntry({ seat, player: who, ...row, round, was: old?.stands ?? null });
      mine.rows[who].n = last(seat);
    }
    Object.assign(mine, { refused, left });
    return { saved, refused };
  }

  /**
   * What the game did between two players since the entry was written, by name: the entry may be out of date. Table talk
   * alone doesn't count, or a chatty table would never stop asking. In the first pod three of four players let theirs lie.
   */
  const stale = seat => others(seat).flatMap(who => { const l = between(seat, who, kept[seat].rows[who]?.n ?? 0).findLast(l => l.ref[0] === 'L' || /^🤝 Deal,/u.test(l.text)); return l ? [{ player: who, ref: l.ref, line: told({ ...l, text: clean(l.text) }) }] : []; });
  /** The short word about that, for a player who isn't shown the whole ledger with every question. `key` changes with the news. */
  function due(seat) {
    const list = stale(seat);
    return list.length ? { key: list.map(l => l.ref).join(), text: `YOUR BEEF LEDGER IS BEHIND. Since you last wrote:\n${list.map(l => `  ${l.player}: [${l.ref}] ${l.line}`).join('\n')}\nSay where you stand now. If it is over between you, it can be squashed.` } : null;
  }

  /** The ledger as its owner reads it, with what happened since each entry and what can be pointed at. */
  function block(seat) {
    const mine = kept[seat], here = others(seat);
    if (!here.length) return '';
    const notesHere = notes(seat);
    const rows = [...here, ...(dm ? [dm] : [])].flatMap(who => {
      const r = mine.rows[who], since = between(seat, who, r?.n ?? 0).map(l => `      [${l.ref}] ${told({ ...l, text: clean(l.text) })}`);
      const memories = r ? [] : notesHere.flatMap((m, i) => (m.about.includes(who) ? [`      [M${i + 1}] from before: ${JSON.stringify(clean(m.text))}`] : [])).slice(0, 3);
      const head = r ? `  ${called(who)}: ${STANDS[r.stands]}${r.round ? ` (round ${r.round})` : ''}. ${r.why}${r.because.length ? ` [${r.because.map(b => b.text).join(' | ')}]` : ''}${r.wants ? `\n      What they want: ${r.wants}` : ''}${r.angle ? `\n      Your angle: ${r.angle}` : ''}` : `  ${called(who)}: nothing written yet.${who === dm ? ' They dealt this table and talk at it, but hold no cards and can’t be attacked. Any line can be held against them.' : ''}`;
      return [head, ...memories, ...(since.length ? [`      ${r ? 'Since then' : 'So far'}:`, ...since] : [])];
    });
    const behind = stale(seat).map(l => l.player);
    return ['=== YOUR BEEF LEDGER ===', 'How you stand with everybody, as you see it. Only you can read it. It is your own read and not a fact, and it never decides a move for you. Use it to bargain, threaten, collect on a favor, or pick who pays. A game line says whose turn it was, not who did it.', ...rows,
      ...(behind.length ? [`Out of date: ${behind.join(', ')}. Something happened since you wrote that. Say where you stand now.`] : []),
      ...(mine.refused.length ? [`Your last entry wasn't kept. ${mine.refused.join(' ')}`] : []), ...(mine.left?.length ? [`Your last entry was kept without the lines that don't hold up. ${mine.left.join(' ')}`] : [])].join('\n');
  }

  /** How everything stood at the end, for the look back after the game. */
  // Only this game's lines are named: the look back numbers them the same way.
  const closing = seat => Object.entries(kept[seat]?.rows ?? {}).map(([who, r]) => { const here = r.because.map(b => b.ref).filter(x => x[0] !== 'M'); return `  ${who}: ${STANDS[r.stands]}. ${r.why}${here.length ? ` [${here.join(', ')}]` : ''}`; }).join('\n');

  return { write, block, due, closing, rows: seat => structuredClone(kept[seat]?.rows ?? {}), left: who => { out.add(who); } };
}

/** What a model may add to the JSON it is replying with anyway. */
export const BEEF_OFFER = `=== YOU MAY ALSO UPDATE YOUR BEEF LEDGER ===
The same JSON may carry "beef": a list with an entry for each player whose standing with you changed, or who has nothing written yet. Say who, how you stand and why, in your own words. For example: {"beef": [{"player": "their name", "stands": "beef", "why": "took my deal, then hit me anyway"}]}.
"stands" is ${Object.keys(STANDS).join(', ')}. You may add "because" with the lines or memories in brackets above that it rests on, such as ["T12", "L88"], "wants" for what they are after, and "angle" for what you will do about it. "squashed" ends a beef, a debt or an alliance: say how in "why", and say it out loud if they should know. Leave "beef" out when nothing changed. It is never a move.`;
