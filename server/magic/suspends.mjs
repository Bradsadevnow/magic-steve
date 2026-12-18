/**
 * Suspend, as it happened (environment 45, 2026-12-18). Game 2026-12-18_19-19-15: with two Mountains untapped he chose
 * Rift Bolt as "a direct win condition if cast now". XMage suspended it, the only mode he could pay, and nothing said so:
 * the next prompt listed p20 in his exile with its rules, and the record called the decision "chose".
 *
 * XMage sends no time counters, so a suspend is inferred from what happened to the card he chose: a suspend card that
 * goes from his hand to his exile, not to the stack, was suspended. The inference is labelled wherever it is shown.
 */

const SUSPEND = /^Suspend (\d+)\s*-\s*((?:\{[^}]+\})+)/u;

/** "Suspend 1—{R}" from a card's rules: { counters, cost }, or null. */
export function suspendRule(rules = []) {
  for (const raw of rules ?? []) {
    const m = SUSPEND.exec(String(raw).replace(/&mdash;|—|–/gu, '-'));
    if (m) return { counters: Number(m[1]), cost: m[2] };
  }
  return null;
}

const mine = (p) => (p?.board ?? []).find((pl) => pl.is_you) ?? null;
const zoneHas = (zone, id) => (Array.isArray(zone) ? zone : []).some((c) => String(c?.id) === String(id));

/** He chose a card with suspend from his hand: watch where it goes. */
export function watchSuspend(p, choice, { n, turn } = {}) {
  if (choice == null) return null;
  const c = (p?.choices ?? []).find((x) => String(x.id ?? x.index) === String(choice));
  if (!c || c.action !== 'cast') return null;
  const card = (mine(p)?.hand ?? []).find((h) => String(h.id) === String(c.id));
  const rule = card && suspendRule(card.rules);
  if (!rule) return null;
  return { id: String(card.id), name: card.name, ...rule, chosen_at: n ?? null, turn: turn ?? null, waited: 0 };
}

/**
 * Where the watched card went, at the next decision: 'suspended' (in his exile), 'cast' (on the stack or already
 * resolved to the graveyard), 'cancelled' (back in hand with no cast), or null while it is still in between.
 */
export function settleSuspend(watch, p) {
  if (!watch) return null;
  const me = mine(p);
  if (!me) return null;
  if (zoneHas(me.exile, watch.id)) return 'suspended';
  if ((p.stack ?? []).some((s) => String(s.id) === watch.id || (s.name === watch.name && s.owner === me.name))) return 'cast';
  if (zoneHas(me.graveyard, watch.id)) return 'cast';
  if (zoneHas(me.hand, watch.id) && p.action_type !== 'GAME_PLAY_MANA') return watch.waited >= 1 ? 'cancelled' : null;
  return null;
}

/** The record's words for a settled watch. */
export function suspendRecord(watch, outcome) {
  return {
    id: watch.id, name: watch.name, chosen_at: watch.chosen_at, turn: watch.turn, outcome,
    ...(outcome === 'suspended' && {
      note: `suspended for ${watch.cost}, not cast: ${watch.counters} time counter${watch.counters === 1 ? '' : 's'}`,
      inferred: 'from the card moving from hand to exile; XMage sends no time counters',
    }),
  };
}

/** The decision state with his suspended cards marked in his exile. A card that left exile is dropped from `suspended`. */
export function withSuspends(p, suspended) {
  const me = mine(p);
  if (!me || !suspended?.size) return p;
  for (const id of [...suspended.keys()]) if (!zoneHas(me.exile, id)) suspended.delete(id);
  if (!suspended.size) return p;
  const exile = me.exile.map((c) => {
    const s = suspended.get(String(c.id));
    if (!s) return c;
    const when = s.counters === 1 ? 'comes off at your next upkeep' : `comes off after ${s.counters} of your upkeeps`;
    return { ...c, suspend_note: `suspended by you on turn ${s.turn ?? '?'} (inferred: XMage sends no time counters); ${when} and is cast free then, not now` };
  });
  return { ...p, board: p.board.map((pl) => (pl === me ? { ...pl, exile } : pl)) };
}
