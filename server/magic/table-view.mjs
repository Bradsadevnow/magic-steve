import { combatRestriction } from './static-facts.mjs';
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
const BARE_TURN = /^Turn \d+:$/u;
const PREGAME_DRAW = /^ {4}- .+ drew .+$/u;

/** Whether a pre-game "Turn N:" block, from line `from`, holds anything but opening-hand draws. */
function hasEventBefore(lines, from) {
  for (let k = from; k < lines.length && !BARE_TURN.test(lines[k]) && !TURN.test(lines[k]); k++) {
    if (!PREGAME_DRAW.test(lines[k]) && lines[k].trim()) return true;
  }
  return false;
}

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
    // Environment 80 (Brad, 2026-12-23): before the first turn, draws are opening hands, every mulligan's included.
    // They read as "Steve drew Ragavan" three times on turn 1 (2026-12-23_20-13-45: fourteen draws for a kept six),
    // and YOUR HAND already shows the hand he kept. A "Turn 1:" header left with nothing under it goes too.
    if (!active && PREGAME_DRAW.test(line)) { i++; continue; }
    if (!active && BARE_TURN.test(line) && !hasEventBefore(lines, i + 1)) { i++; continue; }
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
  // Environment 70: a step header with nothing under it says nothing (2026-12-22_00-06-58 #49 had a dozen
  // "Precombat Main:" lines in a row). Keep a header only when an event line follows it.
  // The same step header again within a turn, with only events between, merges into the first.
  const kept = out.filter((line, k) => !(STEP.test(line) && (k + 1 >= out.length || STEP.test(out[k + 1]) || TURN.test(out[k + 1]))));
  let lastStep = null;
  return kept.filter(line => {
    if (TURN.test(line)) { lastStep = null; return true; }
    if (!STEP.test(line)) return true;
    const same = line === lastStep;
    lastStep = line;
    return !same;
  }).join('\n');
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

/**
 * Environment 66 (Brad, 2026-12-21): pressure on him, as estimates, never a death clock. In
 * 2026-12-21_22-33-51 he tapped his only creature to station Hearthhull at 16 life while Saskia hit him for about 10 a
 * round, and died the next round. Two questions, kept apart:
 * - immediate: could he die before his next turn? Every opponent still in acts before then; if all of them sent every
 *   creature at him, would it be his life or more?
 * - sustained: at the combat damage he has taken over the last two rounds, about how many rounds does he have?
 * danger is either one: lethal possible before his next turn, or two rounds or fewer at the current rate.
 */
export function pressure(board, hits = [], { players = board?.length ?? 2 } = {}) {
  const me = (board ?? []).find(s => s.is_you);
  if (!me) return null;
  const life = Number(me.life);
  const live = (board ?? []).filter(s => !s.is_you && !out(s));
  const byOpponent = live.map(s => ({
    name: s.name,
    power: (s.battlefield ?? []).filter(isCreature).reduce((sum, c) => sum + (Number(c.power) || 0), 0),
  })).filter(o => o.power > 0).sort((a, b) => b.power - a.power);
  const incoming = byOpponent.reduce((sum, o) => sum + o.power, 0);
  const blockers = (me.battlefield ?? []).filter(c => isCreature(c) && !c.tapped && combatRestriction(c, board)?.canBlock !== false);
  const lastTurn = hits.reduce((m, h) => Math.max(m, h.turn ?? 0), 0);
  const taken = since => hits.filter(h => h.to === me.name && h.turn > lastTurn - since);
  const lastRound = taken(players).reduce((s, h) => s + h.amount, 0);
  const twoRounds = taken(players * 2);
  const twoTotal = twoRounds.reduce((s, h) => s + h.amount, 0);
  const rate = twoTotal / 2;
  const sources = new Map();
  for (const h of twoRounds) sources.set(h.from, (sources.get(h.from) ?? 0) + h.amount);
  const rounds = rate > 0 ? Math.max(0, Math.ceil(life / rate)) : null;
  const immediate = life > 0 && incoming >= life;
  const sustained = rounds != null && rounds <= 2;
  return { life, incoming, byOpponent, blockers: blockers.map(c => ({ id: c.id, name: c.name, power: Number(c.power) || 0 })),
    lastRound, rate, rounds, sources: [...sources].sort((a, b) => b[1] - a[1]), immediate, sustained, danger: immediate || sustained };
}

/** The pressure block for a prompt: estimates, labelled as such. Empty with no board. */
export function pressureLines(pr) {
  if (!pr) return [];
  const lines = ['=== PRESSURE (estimates from the board and the turn history, not certainties) ==='];
  const who = pr.byOpponent.map(o => `${o.name} ${o.power}`).join(', ');
  lines.push(pr.incoming
    ? `Immediate: before your next turn, opponents with creatures can attack: ${who}. If every one of them sent everything at you, that is ${pr.incoming} damage against your ${pr.life} life${pr.immediate ? ': you could die before your next turn' : ''}. You have ${pr.blockers.length} untapped creature${pr.blockers.length === 1 ? '' : 's'} to block${pr.blockers.length ? ` (${pr.blockers.map(b => `${b.id} ${b.name}`).join(', ')})` : ''}.`
    : 'Immediate: no opponent has a creature to attack you with right now.');
  lines.push(pr.rate > 0
    ? `Sustained: you took ${pr.lastRound} combat damage last round and ${pr.rate * 2} over the last two (${pr.sources.map(([n, a]) => `${n} ${a}`).join(', ')}). At that pace you have about ${pr.rounds} round${pr.rounds === 1 ? '' : 's'}. Blockers, removal and opponents attacking each other change this.`
    : 'Sustained: no combat damage to you in the last two rounds.');
  if (pr.danger) lines.push('You are in danger. Survival comes before long-term value: keep blockers untapped, answer the creatures that hit you, or win before they do. Spending or tapping the creatures you need to block, for value later, can lose the game now.');
  return lines;
}

/**
 * Per-seat facts at one moment, for the record and the Planner's Table read (Brad, 2026-12-21). What the game showed,
 * never his beliefs: life, creatures, power, hand, and the combat damage each opponent's attacks dealt him.
 */
export function seatFacts(board, hits = [], { players = board?.length ?? 2 } = {}) {
  if (!Array.isArray(board)) return [];
  const me = board.find(s => s.is_you)?.name;
  const lastTurn = hits.reduce((m, h) => Math.max(m, h.turn ?? 0), 0);
  const toMe = (from, since) => hits.filter(h => h.from === from && h.to === me && (since == null || h.turn > lastTurn - since))
    .reduce((s, h) => s + h.amount, 0);
  return board.filter(s => !s.is_you).map(s => {
    const creatures = (s.battlefield ?? []).filter(isCreature);
    return {
      name: s.name, life: Number(s.life), out: out(s), hand: s.hand_size ?? (s.hand ?? []).length,
      creatures: creatures.length, power: creatures.reduce((t, c) => t + (Number(c.power) || 0), 0),
      ready_power: creatures.filter(c => !c.tapped).reduce((t, c) => t + (Number(c.power) || 0), 0),
      dealt_you_game: toMe(s.name), dealt_you_last_round: toMe(s.name, players), dealt_you_two_rounds: toMe(s.name, players * 2),
    };
  });
}
