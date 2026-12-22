// How the game is moving, not just where it stands (Brad, 2026-12-22): "Going from 40 → 27 → 18 should trigger
// reassessment well before reaching 12." A threshold tag like low_life only fires at 12; these tags read the start of each
// of Steve's turns in this game and say when his life or an opponent's board lead is moving the wrong way.
//
// - life_falling: his life now is at least a fifth of his starting life below where it stood at the start of his turn
//   before last (8 at 40 life). 40 → 36 → 27 fires at 27.
// - board_gap_growing: an opponent's power lead over him grew at each of his last two turn starts and is at least 4.
//
// The trajectory is known once a decision has been seen; a fresh one (a replay, an investigation without the game's
// history) reports unknown, and memories that need these tags are then not candidates (unknown never means any).
import { turnOf } from '../knowledge-context.mjs';

export const TRAJECTORY_TAGS = Object.freeze(['life_falling', 'board_gap_growing']);

const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const power = seat => (seat?.battlefield || []).filter(c => c && c.power != null && c.power !== '' && !(c.card_types || []).includes('Land'))
  .reduce((sum, c) => sum + num(c.power), 0);
const activeName = context => /\(([^()]+)\)\s*$/u.exec(String(context || ''))?.[1] ?? null;

export function createTrajectory() {
  const starts = [];       // one per turn of his: { turn, life, leads: { seat: their power - his } }
  let startLife = null;
  let seen = false;
  return {
    /** Read one prompt. The first prompt of each of his turns records where that turn started. */
    observe(p) {
      const board = Array.isArray(p?.board) ? p.board : [];
      const me = board.find(s => s?.is_you);
      if (!me) return;
      seen = true;
      startLife ??= num(me.life);
      const turn = turnOf(p);
      if (!Number.isInteger(turn) || activeName(p.context) !== me.name || starts.some(s => s.turn === turn)) return;
      const mine = power(me);
      starts.push({ turn, life: num(me.life),
        leads: Object.fromEntries(board.filter(s => s && !s.is_you).map(s => [s.name, power(s) - mine])) });
    },
    get known() { return seen; },
    /** The trajectory tags that hold with his life now; [] when none, null when nothing has been seen. */
    tags(p) {
      if (!seen) return null;
      const me = (p?.board || []).find(s => s?.is_you);
      const tags = [];
      const baseline = starts.at(-2)?.life ?? startLife;
      if (me && startLife > 0 && baseline - num(me.life) >= startLife / 5) tags.push('life_falling');
      if (starts.length >= 3) {
        const [a, b, c] = starts.slice(-3);
        if (Object.keys(c.leads).some(seat => c.leads[seat] >= 4 && c.leads[seat] > (b.leads[seat] ?? Infinity) && b.leads[seat] > (a.leads[seat] ?? Infinity))) tags.push('board_gap_growing');
      }
      return tags;
    },
    /** For the record: his life and each lead at the start of his turns. */
    history: () => starts.map(s => ({ ...s, leads: { ...s.leads } })),
  };
}
