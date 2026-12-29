/**
 * Steve vs. Steven (2026-12-18): two instances of the same loop at one XMage table, one per seat.
 *
 * Seat isolation is by construction: each seat has its own bridge (its own JVM and port, so its own private
 * observations and pending decisions), its own game record, ledger, Warden and receipts, and its own loop. This module
 * holds the only thing the two share: whether the match is still healthy. It never sees either seat's state.
 *
 * Brad's acceptance criteria: if either loop crashes, stalls or disconnects, both records are kept and the match is
 * marked incomplete, never scored as a loss; failures are attributed (model, harness, bridge, or the opposing seat).
 */

export const SEATS = ['steve', 'steven'];
export const SEAT_NAMES = { steve: 'Steve', steven: 'Steven' };
const LEGIT_ENDS = new Set(['game_over', 'player_dead']);

/** What kind of failure ended a seat's loop: 'bridge', 'model', 'harness', 'stopped', or null when it ended normally. */
export function classifyFailure({ error = null, endReason = null } = {}) {
  if (error) {
    const msg = String(error.message ?? error);
    if (/bridge|MCP|ECONNREFUSED|ECONNRESET|fetch failed|socket|port \d+|answered for a game/iu.test(msg)) return 'bridge';
    if (/model|LM Studio|completion|openai|rate limit|context length/iu.test(msg)) return 'model';
    return 'harness';
  }
  if (!endReason || LEGIT_ENDS.has(endReason)) return null;
  if (endReason === 'bridge_errors') return 'bridge';
  if (endReason === 'model_unreachable') return 'model';
  if (endReason === 'stopped') return 'stopped';
  return 'harness';   // decision_cap, numeric_recovery_stopped and anything else the loop gave up on
}

/** Watches both seats: the first failure aborts the match for both; a long silence from both is a stall. */
export function createPairWatch({ stallMs = 15 * 60 * 1000, now = () => Date.now() } = {}) {
  let aborted = null;
  const lastActive = { steve: now(), steven: now() };
  return {
    get aborted() { return aborted; },
    active(seat) { lastActive[seat] = now(); },
    abort(seat, kind, reason) { if (!aborted) aborted = { seat, kind, reason, at: new Date(now()).toISOString() }; return aborted; },
    /** A stall: neither seat has made a decision for stallMs. Returns the abort or null. */
    checkStall() {
      if (aborted) return null;
      const quiet = Math.min(...SEATS.map(s => now() - lastActive[s]));
      if (quiet < stallMs) return null;
      const seat = SEATS.reduce((a, b) => (lastActive[a] <= lastActive[b] ? a : b));
      return this.abort(seat, 'stall', `no decision from either seat for ${Math.round(quiet / 60000)} minutes`);
    },
  };
}

/**
 * The match block written into both seats' result.json. Complete only when both loops ended on the game's own end and
 * no seat was aborted; otherwise incomplete, with the failing seat and kind, and no winner (so it is never scored).
 */
export function matchOutcome({ matchId, seats, aborted = null }) {
  const failures = SEATS.map(seat => ({ seat, kind: classifyFailure(seats[seat] ?? {}) })).filter(f => f.kind && f.kind !== 'stopped');
  const first = aborted && aborted.kind !== 'stopped' ? { seat: aborted.seat, kind: aborted.kind, reason: aborted.reason } : failures[0] ?? null;
  const allEnded = SEATS.every(seat => LEGIT_ENDS.has(seats[seat]?.endReason) && !seats[seat]?.error);
  const complete = allEnded && !first;
  // Stopped by Brad, with no failure: incomplete, attributed to the stop.
  const stopped = !complete && !first && SEATS.some(seat => seats[seat]?.endReason === 'stopped');
  const block = (seat) => ({
    id: matchId, seat, seat_name: SEAT_NAMES[seat], opponent_seat: SEAT_NAMES[seat === 'steve' ? 'steven' : 'steve'],
    status: complete ? 'complete' : 'incomplete',
    ...(!complete && {
      reason: first?.reason ?? (stopped ? 'stopped from the cockpit' : 'a seat did not reach the end of the game'),
      failed_seat: first?.seat ?? null,
      failure_kind: first?.kind ?? (stopped ? 'stopped' : 'unknown'),
      // From this seat's point of view: its own failure, or one that came from across the table.
      attribution: first ? (first.seat === seat ? first.kind : 'opposing_seat') : (stopped ? 'stopped' : 'unknown'),
    }),
  });
  return { steve: block('steve'), steven: block('steven'), complete };
}
