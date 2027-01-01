/**
 * The Commander table from a chair (2027-01-01, Brad): the others stand across the top, and the person's own side has the
 * whole width below, with cards big enough to read. Three boards share the top, so that row is the taller one (Brad, after his
 * first game: "my area is too large, the opp areas are too small"). Only for somebody playing; a pod that is only watched keeps its corners.
 * Sizes are in --u, the page's own unit.
 */
const FREE = 98.2, HAND = 17.6, HEAD = 6.2, WIDE = 2.4, GONE = .4;

/**
 * Where everybody goes, or null when nobody at this pod is playing by hand. `big` names an opponent he opened up: that one
 * gets most of the top row and more of the height, and the others stay beside it, narrow. Somebody who is out gives up
 * room to whoever is still playing.
 */
export function chairGrid(players, { big = null, width = 149, hand = true } = {}) {
  const mine = players.findIndex(p => p.yours);
  if (mine < 0) return null;
  const others = players.map((_, i) => i).filter(i => i !== mine), open = others.find(i => big && players[i].name === big && !players[i].out) ?? null, alone = others.length === 1;
  const shares = others.map(i => (alone ? 1 : i === open ? WIDE : players[i].out ? GONE : 1)), all = shares.reduce((a, b) => a + b, 0), top = open == null ? 1.12 : 1.24, free = FREE - (hand ? HAND : 0);
  return { open, columns: shares.map(s => `minmax(0, ${s}fr)`).join(' '), rows: [top, +(2 - top).toFixed(2)],
    seats: players.map((_, i) => i === mine ? { area: '3 / 1 / 4 / -1', w: width - 4.5, h: free * (2 - top) / 2 - HEAD, full: true }
      : { area: `1 / ${others.indexOf(i) + 1}`, w: width * shares[others.indexOf(i)] / all - 4.5, h: free * top / 2 - HEAD, full: i === open, slim: (open != null && i !== open) || (!alone && Boolean(players[i].out)) }) };
}

/** An opponent's lands as colors: how many of them can make each one, how many make any, and the rest. */
export function landColors(lands) {
  const n = new Map(); let other = 0, any = 0;
  for (const c of lands) {
    const makes = [...new Set(String(c.mana ?? '').match(/[WUBRGC]/gu) ?? [])];
    if (/\bany (?:one )?color|any type/iu.test((c.lines ?? []).join(' '))) { any += c.x ?? 1; continue; }
    if (!makes.length) other += c.x ?? 1;
    for (const m of makes) n.set(m, (n.get(m) ?? 0) + (c.x ?? 1));
  }
  return { colors: [...'WUBRGC'].filter(m => n.has(m)).map(m => [m, n.get(m)]), any, other };
}

/** Lands he could click, or that something points at, have to be seen as cards. */
export const landsMatter = lands => lands.some(c => c.aim || c.mark?.can || c.mark?.aim || c.mark?.on || c.atk != null);
