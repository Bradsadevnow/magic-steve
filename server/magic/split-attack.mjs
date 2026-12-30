/**
 * An attack named in one answer stays one attack (environment 108, Claude against Codex, 2026-12-29).
 *
 * With a planeswalker (or a third player) to attack, XMage asks "whom?" after each attacker. The bridge declares the first
 * of a list, meets that question and lets go of the rest, so "p10,p12" sent only p10 and a "no" next would have ended a
 * lethal attack. Both chairs keep the list here: each "whom?" is still the player's, and the next named attacker follows
 * by itself. When the list is done the attack is asked about as before, so another attacker can still join.
 */
import { requestKind } from './request-kind.mjs';

const attackers = p => (p?.choices ?? []).filter(c => c.choice_type === 'attacker' && c.id != null).map(c => String(c.id));

export function createAttackList() {
  let left = [];          // named, not yet declared as far as the game has shown
  let asking = null;      // the attacker "whom?" is about
  let asked = false;      // a "whom?" came since the last declaration
  const drop = () => { left = []; asking = null; asked = false; };
  return {
    /** Call with every answer the game took. */
    answered(p, args) {
      const kind = requestKind(p).kind;
      if (kind === 'attackers') {
        const offered = attackers(p);
        // "all" needs no list: XMage asks once and sends everyone at the answer.
        const named = String(args?.attackers ?? '').split(/[,\s]+/u).filter(id => offered.includes(id));
        left = [...new Set(named)];
        asking = left.shift() ?? null;
        asked = false;
      } else if (kind === 'attack_target') asked = true;
      else drop();
    },
    /** The attackers still to declare now, as an answer, or null when this question is the player's. */
    next(p) {
      const kind = requestKind(p).kind;
      if (kind === 'attack_target') return null;
      if (kind !== 'attackers') { drop(); return null; }
      if (!asked || !left.length) return null;
      const offered = attackers(p);
      const rest = left.filter(id => offered.includes(id));
      if (!rest.length) { drop(); return null; }
      return { attackers: rest.join(',') };
    },
    /** For the "whom?" prompt: the attacker it is about and the ones that follow. */
    now: () => (asking && left.length ? { asking, then: [...left] } : null),
    /** The attacker a "whom?" is about, the last one of a list too; null when all go together. */
    asking: () => asking,
    drop,
  };
}
