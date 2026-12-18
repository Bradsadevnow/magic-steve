// "Pay life or enter tapped" telemetry (environment 36, 2026-12-18). Brad's split: utilization is observed, necessity
// mostly is not. Each payment is followed until Steve's next untap step:
// - used: the land was seen tapped before then;
// - unused: it never was (life spent with no observed mana from it);
// - enabled: at some point every land he controlled was tapped at once, so one fewer untapped land would have left him
//   a mana short (the payment's benefit is demonstrated);
// - necessity unknown: used, but another land stayed untapped throughout, so the same spend might not have needed it.
// Holding up interaction has value the opponent may never test; "unused" is unutilized, not wasted.

const roundOf = context => Number((/^T(\d+)/u.exec(String(context ?? '')) ?? [])[1]) || 0;

export function createLandEntries() {
  return { list: [], next: 1 };
}

/** A decided land-entry question. choice is "yes" (paid) or anything else (entered tapped). */
export function recordLandEntry(state, { entry, paid, n, p, prompt_said_none = false }) {
  const you = p?.board?.find(pl => pl.is_you);
  const known = new Set((you?.battlefield ?? []).map(c => String(c.id)));
  const item = {
    id: `l${state.next++}`, n, land: entry.land, life: paid ? entry.life : 0, paid: Boolean(paid),
    round: roundOf(p?.context), own_turn: Boolean(you?.is_active), prompt_said_none,
    status: paid ? 'open' : 'declined', known_before: [...known], land_id: null, used: false, all_tapped: false,
  };
  state.list.push(item);
  return item;
}

const isLand = c => Boolean(c?.is_land) || /\bLand\b/u.test(String(c?.type_line ?? '')) || (Array.isArray(c?.card_types) && c.card_types.some(t => /land/iu.test(t)));

/** Follow open payments with what the board shows now; closes them at Steve's next untap. Returns the ones closed. */
export function observeLandEntries(state, p) {
  const you = p?.board?.find(pl => pl.is_you);
  if (!you) return [];
  const round = roundOf(p.context);
  const closed = [];
  for (const item of state.list.filter(x => x.status === 'open')) {
    if (round > item.round && you.is_active) {
      item.status = item.used ? (item.all_tapped ? 'enabled' : 'necessity_unknown') : 'unused';
      item.closed_at = p.n ?? null;
      closed.push(item);
      continue;
    }
    const bf = you.battlefield ?? [];
    if (!item.land_id) {
      const fresh = bf.find(c => c.name === item.land && !item.known_before.includes(String(c.id)));
      if (fresh) item.land_id = String(fresh.id);
    }
    const card = bf.find(c => String(c.id) === item.land_id);
    if (card?.tapped) item.used = true;
    const lands = bf.filter(c => isLand(c) || c.name === item.land);
    if (item.land_id && lands.length && lands.every(c => c.tapped)) item.all_tapped = true;
  }
  return closed;
}

/** Close what is still open when the game ends, from what was observed. */
export function finishLandEntries(state) {
  for (const item of state.list.filter(x => x.status === 'open')) {
    item.status = item.used ? (item.all_tapped ? 'enabled' : 'necessity_unknown') : 'unused';
    item.closed_at = 'game_end';
  }
}

export function landEntryMetrics(state) {
  const paid = state.list.filter(x => x.paid);
  const count = s => paid.filter(x => x.status === s).length;
  return {
    asked: state.list.length,
    paid: paid.length,
    declined: state.list.length - paid.length,
    life_spent: paid.reduce((n, x) => n + x.life, 0),
    used_before_untap: paid.filter(x => x.used).length,
    unused: count('unused'),
    unused_life: paid.filter(x => x.status === 'unused').reduce((n, x) => n + x.life, 0),
    enabled_observed: count('enabled'),
    necessity_unknown: count('necessity_unknown'),
    paid_when_prompt_said_none: paid.filter(x => x.prompt_said_none).length,
  };
}
