/**
 * A match between two seats (2026-12-29, Brad): best of 1, 3, 5 or 7, with an agent or a person in either chair.
 *
 * A seat belongs to the match, and games come and go under it. Nothing is dealt until both seats have checked in, because
 * two deals on December 27 died with Codex's opening hand unanswered. A game is void, and played again, when the plumbing
 * broke or a seat went quiet; a bad play, a concession or an empty library is a real loss.
 *
 * This file only keeps the score and the chairs. Dealing and saving belong to commander-runs.mjs.
 */
export const BEST_OF = [1, 3, 5, 7];
/** XMage drops a seat that is idle too long. If its own words are missing, a question open this long says the same. */
export const QUIET_MS = 4 * 60 * 1000;
/**
 * How long an agent may leave a question open before we end the game ourselves. XMage drops an idle player after ten
 * minutes (five until 2026-12-29), but it left "Select a starting player" hanging for over 13 (2026-12-29), which would freeze a match for good.
 * It is longer than XMage's own limit, so it only acts where XMage doesn't. It never runs on Brad's chair.
 */
export const AGENT_QUIET_MS = Number(process.env.STEVE_SEAT_QUIET_MS) || 12 * 60 * 1000;
const SEATS = ['steve', 'guest'];

/**
 * Which seat went quiet, 'steve' or 'guest', or null. `asked` holds when each seat's unanswered question was asked.
 * Never call it for a game that was conceded or stopped: a question is open then too.
 */
export function quietSeat({ log = '', guest = 'Brad', asked = {}, at = Date.now() } = {}) {
  const idle = [...String(log).replace(/<[^>]*>/gu, '').matchAll(/([A-Za-z]{2,14})(?:\s*\[[^\]]*\])? was idle for too long/gu)].at(-1)?.[1];
  if (idle) return idle === 'Steve' ? 'steve' : idle === guest ? 'guest' : null;
  const waited = SEATS.filter(s => asked[s] != null && at - asked[s] >= QUIET_MS).sort((a, b) => asked[a] - asked[b]);
  return waited[0] ?? null;
}

/** Who starts the next game: the seat that lost the last one that counted, 'steve' or 'guest'. Null before any has. */
export function starts(games) {
  const last = (games ?? []).filter(g => g.winner).at(-1);
  return last ? last.winner === 'steve' ? 'guest' : 'steve' : null;
}

/**
 * XMage deals each game as a new table, so it picks at random who chooses the starting player (Codex won game 2 and was
 * asked for game 3, 2026-12-29). The loser chooses. When the other chair is asked instead, this is the answer for it: the
 * loser starts, the usual choice. Null when `me` should answer for itself.
 */
export function startingPick(p, me, first) {
  if (!first || first === me || p?.action_type !== 'GAME_TARGET' || !/^select a starting player\b/iu.test(String(p.message ?? ''))) return null;
  const pick = (p.choices ?? []).find(c => c.name === first);
  return pick ? String(pick.id ?? pick.index) : null;
}

/** Why a finished game doesn't count, or null when it does: 'quiet', 'stopped', 'broken' or 'no_winner'. */
export function voidReason(record, quiet) {
  if (quiet) return 'quiet';
  if (record.end === 'stopped') return 'stopped';
  if (record.status !== 'completed') return 'broken';
  return ['steve', 'opponent'].includes(record.winner) ? null : 'no_winner';
}

/** `auto`: a seat with nobody to wait for (GPT or Gemma as Steve), always ready. `here`: ready for the first game. */
export function createSeatMatch({ id, bestOf, seats, onChange = () => {} }) {
  if (!BEST_OF.includes(bestOf)) throw new Error('A match is best of 1, 3, 5 or 7.');
  const need = Math.floor(bestOf / 2) + 1;
  const chairs = Object.fromEntries(SEATS.map(s => [s, { ...seats[s], ready: Boolean(seats[s].auto || seats[s].here) }]));
  const score = { steve: 0, guest: 0 };
  const games = [];
  let phase = 'waiting', current = null, release = null, reason = null;
  const allReady = () => SEATS.every(s => chairs[s].ready);
  const wake = () => { const r = release; release = null; r?.(); };
  return {
    decided: () => score.steve >= need || score.guest >= need,
    /** Resolves true once both chairs are taken, or false if the match ended first. */
    async seated() {
      if (phase === 'over') return false;
      phase = 'waiting';
      onChange();
      while (!allReady() && phase === 'waiting') await new Promise(r => { release = r; });
      if (phase !== 'waiting') return false;
      phase = 'playing';
      onChange();
      return true;
    },
    checkIn(seat) {
      if (!chairs[seat]) throw new Error('Say which seat is checking in: steve or guest.');
      if (phase !== 'waiting') return;
      chairs[seat].ready = true;
      wake();
      onChange();
    },
    playing(gameId) { current = gameId; onChange(); },
    /** Scores a game, and empties the chairs: each agent says again that it is there before the next deal. */
    scored({ id: game, winner, why = null, quiet = null, error = null }) {
      const entry = { id: game, winner: why ? null : winner === 'steve' ? 'steve' : 'guest', ...(why && { void: why }), ...(quiet && { quiet }), ...(error && { error }) };
      games.push(entry);
      if (!why) score[entry.winner]++;
      for (const s of SEATS) chairs[s].ready = Boolean(chairs[s].auto);
      current = null;
      phase = 'waiting';
      onChange();
      return entry;
    },
    over(why = null) { phase = 'over'; reason = why; current = null; wake(); onChange(); },
    /** What either seat may see: names, the score and who is being waited for. Never a hand. */
    view: () => ({ id, phase, best_of: bestOf, need, score: { ...score }, current, reason,
      number: Math.min(score.steve + score.guest + (phase === 'over' ? 0 : 1), bestOf), games: games.map(g => ({ ...g })),
      seats: Object.fromEntries(SEATS.map(s => [s, { name: chairs[s].name, plays: chairs[s].plays ?? null, deck: chairs[s].deck ?? null, ready: chairs[s].ready }])) }),
  };
}
