/**
 * Narration (2026-12-23, prototype for streaming): Steve's reason for a move, spoken once the game confirms the move.
 *
 * Each move he chooses is held by its decision number until something the game reports confirms it: XMage's history line
 * ("Steve cast X", "Steve played X", "Steve activated X's ability") for casts, land plays and activations, and the
 * attackers' card ids in combat for an attack. The reason travels with that decision number to the cockpit in the same
 * message as the confirming line, so nothing is paired by arrival order. A cast the game cancelled never confirms: a
 * retry of the same card supersedes it, and anything unconfirmed is dropped when the turn moves on. Only his own moves
 * are narrated (not Brad's), and only priority moves (no mana taps or payments).
 */

const KINDS = { cast: 'cast', activate: 'activate', land: 'play' };
const LINE = /^Steve (cast|played|activated) (.+?)(?:'s ability)?$/u;
const VERB = { cast: 'cast', played: 'play', activated: 'activate' };

/** Card ids he writes ("p12") said as the card's name, from the decision's board and choices. */
export function cardNames(p) {
  const names = new Map();
  for (const seat of p?.board ?? []) {
    for (const zone of ['battlefield', 'hand', 'graveyard', 'exile', 'command_zone']) {
      for (const card of Array.isArray(seat?.[zone]) ? seat[zone] : []) if (card?.id != null && card.name) names.set(String(card.id), card.name);
    }
  }
  for (const c of p?.choices ?? []) if (c?.id != null && c.name && !names.has(String(c.id))) names.set(String(c.id), c.name);
  return names;
}

/** The first sentence of his reason, at most `words` words, for the voice; card ids become names (or "it"). */
export function shortWhy(why, words = 20, names = new Map()) {
  const text = String(why ?? '').replace(/(?<![A-Za-z0-9])p\d+(?![A-Za-z0-9])(?:\s+(?=[A-Z]))?/gu, id => {
    // "p12 It That Heralds the End" already says the name after the id: drop the id.
    if (id.endsWith(' ')) return '';
    return names.get(id) ?? 'it';
  }).replace(/\s+/gu, ' ').trim();
  if (!text) return '';
  const first = /^(.+?[.!?])(?:\s|$)/u.exec(text)?.[1] ?? text;
  const parts = first.split(' ');
  return parts.length > words ? `${parts.slice(0, words).join(' ').replace(/[,;:]$/u, '')}…` : first;
}

const sameName = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function createNarrator() {
  let pending = [];
  return {
    get pending() { return pending.map(x => ({ ...x })); },
    /**
     * Holds a move Steve chose at decision `decision`. `p` is the decision's prompt and `args` the move's arguments.
     * Returns the held entry, or null for anything that isn't narrated.
     */
    intend({ decision, turn, p, args, why }) {
      const reason = shortWhy(why, 20, cardNames(p));
      if (!reason || decision == null) return null;
      if (args?.attackers != null) {
        const ids = (Array.isArray(args.attackers) ? args.attackers : String(args.attackers).split(','))
          .map(x => String(x).trim()).filter(x => x && !/^(?:no|none|pass)$/iu.test(x));
        if (!ids.length) return null;
        pending = pending.filter(x => !(x.kind === 'attack' && x.turn === turn));
        const entry = { decision, turn, kind: 'attack', ids, why: reason };
        pending.push(entry);
        return entry;
      }
      if (args?.choice == null) return null;
      const choice = (p?.choices ?? []).find(c => String(c.id ?? c.index) === String(args.choice));
      const kind = KINDS[choice?.action];
      const name = choice?.name;
      if (!kind || !name) return null;
      // A retry of the same card supersedes the attempt the game cancelled.
      pending = pending.filter(x => !(x.kind === kind && sameName(x.name, name)));
      const entry = { decision, turn, kind, name, id: choice.id != null ? String(choice.id) : null, why: reason };
      pending.push(entry);
      return entry;
    },
    /** New history text: each line of Steve's that confirms a held move, with that move's decision and reason. */
    confirmHistory(text) {
      const out = [];
      for (const raw of String(text ?? '').split(/\r?\n/u)) {
        const line = raw.trim().replace(/^[-•]\s*/u, '');
        const m = LINE.exec(line);
        if (!m) continue;
        const kind = VERB[m[1]];
        const held = pending.filter(x => x.kind === kind && sameName(x.name, m[2])).sort((a, b) => b.decision - a.decision)[0];
        if (!held) continue;
        pending = pending.filter(x => x !== held);
        out.push({ decision: held.decision, turn: held.turn, kind, line, why: held.why });
      }
      return out;
    },
    /** The combat the game shows: an attack he declared is confirmed when its attackers are in it. */
    confirmCombat(combat) {
      const attacking = new Map((Array.isArray(combat) ? combat : []).flatMap(group => (group?.attackers ?? [])
        .filter(a => a?.id != null).map(a => [String(a.id), a.name ?? String(a.id)])));
      if (!attacking.size) return [];
      const out = [];
      for (const held of pending.filter(x => x.kind === 'attack')) {
        const names = held.ids.filter(id => attacking.has(id)).map(id => attacking.get(id));
        if (!names.length) continue;
        pending = pending.filter(x => x !== held);
        out.push({ decision: held.decision, turn: held.turn, kind: 'attack', line: null,
          spoken: `Attacking with ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}.`, why: held.why });
      }
      return out;
    },
    /** Drops what the game never confirmed once the turn has moved on. */
    expire(turn) {
      if (turn == null) return;
      pending = pending.filter(x => x.turn == null || x.turn >= turn);
    },
  };
}
