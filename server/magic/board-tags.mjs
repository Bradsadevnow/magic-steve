/**
 * The board at a glance: plain facts (life, creatures, power, hand, lands, stack, attackers) turned into tags such as
 * `low_life` or `behind_on_board`. A Commander policy can ask to be reviewed when one of them comes true (plans.mjs).
 * Pure: no database, no files. Boards arrive as XMage seats ({ is_you, life, hand | hand_size, battlefield }).
 */
import { isLandCard } from './decide.mjs';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const creatures = (cards = []) => cards.filter((c) => c && !isLandCard(c) && c.power != null && c.power !== '');

/** The game turn: the prompt's own, or "T8" at the front of XMage's context line. */
function turnOf(p) {
  if (Number.isInteger(p?.turn)) return p.turn;
  const m = /^T(\d+)/u.exec(String(p?.context || ''));
  return m ? Number(m[1]) : null;
}

/** Plain numbers off the board at this moment. Unknown parts stay null rather than guessing. */
export function boardFacts(p = {}) {
  const board = Array.isArray(p.board) ? p.board : [];
  const me = board.find((s) => s?.is_you);
  const them = board.filter((s) => s && !s.is_you);
  if (!me) return null;
  const mine = creatures(me.battlefield);
  const theirs = them.flatMap((s) => creatures(s.battlefield));
  const lands = (me.battlefield || []).filter(isLandCard);
  const hand = Array.isArray(me.hand) ? me.hand.length : (Number.isFinite(Number(me.hand_size)) ? Number(me.hand_size) : null);
  const oppLife = them.length ? Math.min(...them.map((s) => num(s.life))) : null;
  return {
    turn: turnOf(p),
    my_life: num(me.life),
    opp_life: oppLife,
    my_creatures: mine.length,
    opp_creatures: theirs.length,
    my_power: mine.reduce((sum, c) => sum + num(c.power), 0),
    opp_power: theirs.reduce((sum, c) => sum + num(c.power), 0),
    hand,
    lands: lands.length,
    untapped_lands: lands.filter((c) => !c.tapped).length,
    stack: Array.isArray(p.stack) ? p.stack.length : 0,
    attackers: Array.isArray(p.incoming_attackers) ? p.incoming_attackers.length : 0,
  };
}

/**
 * Situation tags: Thresholds are for Commander at 40 life and are
 * deliberately coarse; a tag is a hint, never a rule.
 */
export function situationTags(facts) {
  if (!facts) return [];
  const tags = new Set();
  const t = facts.turn;
  if (Number.isInteger(t)) tags.add(t <= 3 ? 'early_game' : t >= 8 ? 'late_game' : 'mid_game');
  if (facts.opp_life != null && facts.opp_life <= 12) tags.add('opponent_low_life');
  if (facts.my_life <= 12) tags.add('low_life');
  if (facts.my_life > 0 && facts.opp_power >= facts.my_life) tags.add('opponent_raw_lethal_pressure');
  const powerGap = facts.my_power - facts.opp_power;
  const bodyGap = facts.my_creatures - facts.opp_creatures;
  if (powerGap >= 4 || bodyGap >= 3) tags.add('ahead_on_board');
  if (powerGap <= -4 || bodyGap <= -3) tags.add('behind_on_board');
  if (facts.my_creatures >= 5) tags.add('wide_board');
  if (facts.opp_creatures >= 5) tags.add('opponent_wide');
  if (facts.opp_creatures === 0) tags.add('opponent_open');
  if (facts.hand != null && facts.hand <= 1) tags.add('empty_hand');
  if (facts.hand != null && facts.hand >= 6) tags.add('full_hand');
  if (Number.isInteger(t) && t >= 3 && facts.lands < Math.min(t, 6) - 1) tags.add('mana_short');
  if (facts.lands >= 7) tags.add('mana_rich');
  if (facts.attackers > 0) tags.add('facing_attack');
  if (facts.stack > 0) tags.add('stack_active');
  return [...tags];
}
