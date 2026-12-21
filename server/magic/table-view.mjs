/**
 * Environment 65 (Brad, 2026-12-21): the table made plain for the model. The first finished four-player game
 * (2026-12-21_22-03-20_knowledge) showed Steve could not see who attacked whom: the history read "PerrieMage3 lost 5
 * life" seven times on AesiMage1's turn with no attacker, and the decision that picks whom to attack had no history.
 * This module turns XMage's history into attacks with an attacker and a total, tallies them across the game, and
 * writes the one-line-per-player summary at the top of the board.
 */

/** XMage counts each player's turn; a round is every player's. */
export function recentNote(players = 2) {
  if (players <= 2) return '(Here each player\'s turn counts: round N is turns 2N-1 and 2N.)';
  return `(Here each player's turn counts: with ${players} players, round N is turns ${players}N-${players - 1} to ${players}N.)`;
}

const TURN = /^Turn (\d+) \(([^)]*)\):$/u;
const STEP = /^ {2}(\S[^:]*):$/u;
const LOST = /^ {4}- (.+?) lost (\d+) life$/u;

/** Every combat hit in a history text: { turn, from (the active player), to, amount }. In Magic only the player
 * whose turn it is attacks, so life lost in a combat damage step on X's turn is X's attack. */
export function combatHits(text) {
  const hits = [];
  let turn = null;
  let active = null;
  let step = '';
  for (const line of String(text || '').split('\n')) {
    const t = TURN.exec(line);
    if (t) { turn = Number(t[1]); active = t[2]; step = ''; continue; }
    const s = STEP.exec(line);
    if (s) { step = s[1]; continue; }
    const l = LOST.exec(line);
    if (l && active && /combat damage/iu.test(step) && l[1] !== active) hits.push({ turn, from: active, to: l[1], amount: Number(l[2]) });
  }
  return hits;
}

/** The history as the model reads it: a combat damage step's life losses become one line per player hit, with the
 * attacker and the total ("AesiMage1's attack: PerrieMage3 lost 28 life (7 hits)"). Everything else is unchanged. */
export function readableHistory(text, { you = null } = {}) {
  const lines = String(text || '').split('\n');
  const out = [];
  let active = null;
  let step = '';
  let i = 0;
  const name = who => (you && who === you ? `${who} (you)` : who);
  while (i < lines.length) {
    const line = lines[i];
    const t = TURN.exec(line);
    if (t) { active = t[2]; step = ''; out.push(line); i++; continue; }
    const s = STEP.exec(line);
    if (s) { step = s[1]; out.push(line); i++; continue; }
    if (active && /combat damage/iu.test(step) && LOST.test(line)) {
      // The run of life-loss lines in this step, summed per player, in the order first hit.
      const totals = new Map();
      while (i < lines.length && LOST.test(lines[i])) {
        const [, who, n] = LOST.exec(lines[i]);
        const seen = totals.get(who) ?? { amount: 0, hits: 0 };
        totals.set(who, { amount: seen.amount + Number(n), hits: seen.hits + 1 });
        i++;
      }
      for (const [who, { amount, hits }] of totals) {
        const tail = hits > 1 ? ` (${hits} hits)` : '';
        out.push(who === active
          ? `    - ${name(who)} lost ${amount} life${tail}`
          : `    - ${name(active)}'s attack: ${name(who)} lost ${amount} life${tail}`);
      }
      continue;
    }
    out.push(line);
    i++;
  }
  return out.join('\n');
}

/** The last n turns of a history text, each with its own "Turn N (X):" line. */
export function lastTurns(text, n) {
  const all = String(text || '').trim();
  const starts = [...all.matchAll(/^Turn \d+ \(/gmu)].map(m => m.index);
  if (starts.length <= n) return all;
  return all.slice(starts[starts.length - n]).trim();
}

const out = seat => Boolean(seat?.has_left) || Number(seat?.life) <= 0;
const isCreature = c => c?.power != null && c?.toughness != null && !c?.is_land;

/** One line per player: life, creatures and their power, cards in hand, and whose attacks hit whom, this game and
 * in the last round. hits come from combatHits over the whole game's history. */
export function tableGlance(board, hits = [], { players = board?.length ?? 2 } = {}) {
  if (!Array.isArray(board) || !board.length) return [];
  const youName = board.find(s => s.is_you)?.name;
  const label = who => (who === youName ? 'you' : who);
  const lastTurn = hits.reduce((m, h) => Math.max(m, h.turn ?? 0), 0);
  const sum = list => {
    const by = new Map();
    for (const h of list) by.set(h.to, (by.get(h.to) ?? 0) + h.amount);
    return [...by].sort((a, b) => b[1] - a[1]).map(([to, n]) => `${label(to)} ${n}`).join(', ');
  };
  const seats = [...board].sort((a, b) => Number(Boolean(b.is_you)) - Number(Boolean(a.is_you)));
  const lines = ['=== TABLE AT A GLANCE ==='];
  for (const seat of seats) {
    const who = seat.is_you ? `${seat.name} (you)` : seat.name;
    if (out(seat) && !seat.is_you) { lines.push(`${who}: OUT OF THE GAME`); continue; }
    const creatures = (seat.battlefield ?? []).filter(isCreature);
    const power = creatures.reduce((s, c) => s + (Number(c.power) || 0), 0);
    const ready = creatures.filter(c => !c.tapped).reduce((s, c) => s + (Number(c.power) || 0), 0);
    const parts = [`${seat.life} life`,
      `${creatures.length} creature${creatures.length === 1 ? '' : 's'}, ${power} power (${ready} untapped)`,
      `${seat.hand_size ?? (seat.hand ?? []).length} cards in hand`];
    const mine = hits.filter(h => h.from === seat.name);
    if (mine.length) {
      const recent = mine.filter(h => h.turn > lastTurn - players);
      parts.push(`attacks dealt this game: ${sum(mine)}${recent.length ? `; last round: ${sum(recent)}` : ''}`);
    } else parts.push('attacks dealt this game: none seen');
    const taken = hits.filter(h => h.to === seat.name);
    if (taken.length) parts.push(`taken from attacks: ${sum(taken.map(h => ({ ...h, to: h.from })))}`);
    lines.push(`${who}: ${parts.join(' · ')}`);
  }
  lines.push('(Attacks come from the turn history: life lost in combat on a player\'s own turn is that player\'s attack. Damage outside combat is not counted here.)');
  return lines;
}
