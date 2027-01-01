/**
 * Deals at a Commander table (2026-12-31, Brad: "kill each other please, you're making too many deals"). Not table-deal.mjs,
 * which deals the cards. In the first Beef Ledger pod somebody sold a truce nearly every round and the game went nowhere.
 *
 * A deal is two players shaking hands out loud. It runs one lap of the table, and that is where the cap is: one at a time
 * each, and a full lap off before the same two shake again. With two players left there are none.
 *
 * Talk never makes one. "Yeah, sure" said out loud is only talk: an answer comes in the deal field, a tool or a tap, and has to
 * mean one offer that its player had read. Until somebody shakes, an offer binds nobody.
 *
 * Only the handshake is checked. Nobody enforces a deal: breaking one is allowed, everybody can see it, and it is what the
 * Beef Ledger is for. Promises made in talk alone can't be stopped, so the players are told they are only talk.
 */
import { isNothing, readDeal } from './plain-words.mjs';
import { LINE_LIMIT } from './seat-talk.mjs';

export const TERMS_LIMIT = 200;
const clean = text => String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const two = (d, a, b) => (d.from === a && d.to === b) || (d.from === b && d.to === a);

/**
 * `players`: everybody who can talk. `seated()`: who is still in the game, silent bots included. `now()`: { turn, active },
 * where `turn` is the round. `say(name, text)` says a line for them and returns it. `onChange` hears of every new state.
 */
export function createPacts({ players, seated, now, say, onChange = () => {} }) {
  const all = [], refused = {};
  const at = () => { const n = now() ?? {}; return { turn: n.turn ?? 0, active: n.active ?? null }; };
  /** Whether the table has gone once around since `from`. If that player is gone, the next round will do. */
  const lapped = from => { const n = at(); return n.turn > from.turn + 1 || (n.turn === from.turn + 1 && (n.active === from.active || !seated().includes(from.active))); };
  const set = (d, state) => { d.state = state; if (state === 'over') d.ended = at(); onChange({ ...d }); };

  /** Time passes, players die. Everything that reads or writes looks here first. */
  function tick() {
    const here = seated(), few = here.length < 3;
    for (const d of all) {
      if (!['offered', 'on'].includes(d.state)) continue;
      if (few || !here.includes(d.from) || !here.includes(d.to) || lapped(d.start)) set(d, d.state === 'on' ? 'over' : 'gone');
    }
  }
  const live = who => all.find(d => d.state === 'on' && (d.from === who || d.to === who));
  const resting = (a, b) => all.findLast(d => d.state === 'over' && two(d, a, b) && !lapped(d.ended));
  const until = (d, from = d.start) => `${from.active ? `${from.active}'s turn` : 'the same turn'} in round ${from.turn + 1}`;
  const offersTo = me => all.filter(d => d.state === 'offered' && d.to === me);
  /** Why these two can't shake now, or null. */
  function bar(me, them) {
    if (seated().length < 3) return 'Only two of you are left, so there are no more deals. Finish it.';
    for (const who of [me, them]) { const d = live(who); if (d) return `${who === me ? 'You already have' : `${who} already has`} a deal, with ${d.from === who ? d.to : d.from}, until ${until(d)}. One at a time.`; }
    return resting(me, them) ? `You and ${them} just had a deal. Go one full lap without one first.` : null;
  }

  /**
   * With terms it is an offer. "Yes", or nothing at all, shakes on what the other one offered, and "no" turns it down. Throws why
   * not. `n` is the offer a person tapped. `read` holds a model to an offer it was shown.
   */
  function propose(me, input = {}, { read = false } = {}) {
    tick();
    const here = players.filter(p => p !== me && seated().includes(p)), want = readDeal(input, players.filter(p => p !== me)), terms = want.answer ? '' : clean(want.terms);
    let them = want.who;
    if (!them) {
      const to = offersTo(me);
      if (!to.length) { if (want.answer === 'no') return null; throw new Error(`Nobody has offered you a deal that is still open. To offer one, say whom it is with (${here.join(', ')}) and the terms.`); }
      if (to.length > 1) throw new Error(`${to.map(d => d.from).join(' and ')} both offered you one. Say whose you mean.`);
      them = to[0].from;
    }
    if (!seated().includes(me) || !seated().includes(them)) throw new Error(`${them} can’t make a deal now: somebody is out of the game.`);
    const open = all.find(d => d.state === 'offered' && d.from === them && d.to === me), mine = all.find(d => d.state === 'offered' && d.from === me);
    if (mine && mine.to === them && mine.terms === terms) return mine;   // a retry of the same answer
    if (want.answer && open && ((input.n != null && input.n !== open.n) || (read && !open.read))) throw new Error(`${them}’s offer changed before you answered. Read it, then answer again.`);
    if (want.answer === 'no') {
      if (!open) throw new Error(`${them} hasn’t offered you a deal that is still open.`);
      open.line = say(me, `🤝 No deal, ${them}.`).n;
      set(open, 'declined');
      return open;
    }
    const no = bar(me, them);
    if (no) throw new Error(no);
    if (!terms) {
      if (!open) throw new Error(`${them} hasn’t offered you a deal that is still open. Add terms to offer one.`);
      const line = say(me, `🤝 Deal, ${them}: ${open.terms}`);
      Object.assign(open, { start: at(), line: line.n });
      set(open, 'on');
      // Either of them may have had another offer out. Nobody can take it up now.
      for (const d of all) if (d.state === 'offered' && [d.from, d.to].some(x => x === me || x === them)) set(d, 'gone');
      return open;
    }
    if ([...terms].length > TERMS_LIMIT) throw new Error(`Keep the terms to ${TERMS_LIMIT} characters.`);
    const line = say(me, [...`🤝 ${them}, a deal? ${terms}`].slice(0, LINE_LIMIT).join(''));
    if (mine) set(mine, 'gone');
    const d = { n: all.length + 1, from: me, to: them, terms, start: at(), line: line.n };
    all.push(d); set(d, 'offered');
    return d;
  }
  /** The same for a model, whose mistakes are told with its next question. */
  function tried(me, input) { if (isNothing(input)) return null; delete refused[me]; try { return propose(me, input, { read: true }); } catch (e) { refused[me] = e.message; return null; } }

  /** How deals stand, for one player. */
  function block(me) {
    tick();
    const here = seated();
    if (!here.includes(me)) return '';
    for (const d of offersTo(me)) d.read = true;
    if (here.length < 3) return '=== DEALS ===\nOnly two of you are left, so there are no more deals. Finish it.';
    const rows = all.flatMap(d => (d.state === 'on' ? [`  ON: ${d.from === me ? 'you' : d.from} and ${d.to === me ? 'you' : d.to}, until ${until(d)}: ${JSON.stringify(d.terms)}`]
      : d.state !== 'offered' ? [] : d.to === me ? [`  OFFERED TO YOU by ${d.from}: ${JSON.stringify(d.terms)}. If you shake now it runs until ${until(d, at())}.`] : d.from === me ? [`  You offered ${d.to}: ${JSON.stringify(d.terms)}. No answer yet.`] : []));
    const rest = players.filter(p => p !== me && here.includes(p) && resting(me, p));
    return ['=== DEALS ===', 'A deal is two players shaking hands out loud. It lasts one lap of the table. You can have one at a time, and the same two need a full lap off before the next. Nobody enforces it, and a promise made only in talk is not a deal. A deal buys time. It never wins: somebody has to attack.',
      ...(rows.length ? rows : ['  No deals right now.']), ...(rest.length ? [`  Not yet again with: ${rest.join(', ')}.`] : []), ...(refused[me] ? [`  Your last one didn't happen. ${refused[me]}`] : [])].join('\n');
  }
  return { propose, tried, block, tick, /** For the board: what is on or offered, and the last ones that ended. */
    list: () => { tick(); return all.filter(d => !['gone', 'declined'].includes(d.state)).slice(-12).map(({ n, from, to, terms, state, start }) => { const runs = state === 'offered' ? at() : start; return { n, from, to, terms, state, round: start.turn, until: { round: runs.turn + 1, player: runs.active } }; }); } };
}

/** What a model may add to the JSON it is replying with anyway. */
export const PACT_OFFER = `=== YOU MAY ALSO MAKE A DEAL ===
The same JSON may carry "deal". To answer an offer made to you: "deal": "yes" or "deal": "no". To offer one: "deal": "their name: what each of you does", at most ${TERMS_LIMIT} characters. The table hears it. Words in "say" never make a deal, so you can say whatever you like there. Most turns need none.`;
