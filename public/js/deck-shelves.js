/**
 * The deck picker's shelves (2027-01-01, Brad: "can we organize the decks a little bit during the selection").
 * Commander: starred, saved in the Workshop, never saved there, and the precons. Modern: the same, with the meta decks by kind.
 * A deck stands on one shelf only. No page here, so it can be tested.
 */
const KINDS = { aggro: '⚔️ Aggro', midrange: '🐻 Midrange', tempo: '💨 Tempo', control: '🧊 Control', combo: '🧪 Combo', ramp: '🌳 Ramp' };
/** The pips show the colors already, so "Sliver Swarm (WUBRG)" needn't. */
export const shelfName = name => String(name ?? '').replace(/\s*\([WUBRGC]+\)$/u, '');
function shelfOf(d, stars) {
  if (stars.includes(d.ref)) return ['star', '⭐ Starred', 0];
  if (d.source === 'stock') return ['precon', '📦 Precons', 9];
  if (!Number.isInteger(d.version)) return ['draft', '✏️ Not saved yet', 8];
  if (!d.archetype) return ['mine', '🏠 Saved here', 1];
  const at = Object.keys(KINDS).indexOf(d.archetype);
  return [d.archetype, KINDS[d.archetype] ?? `🎴 ${d.archetype[0].toUpperCase()}${d.archetype.slice(1)}`, at < 0 ? 7.5 : 2 + at / 2];
}
/** [{ id, title, decks }], in the order they stand, each by name. Empty shelves are left out. */
export function deckShelves(decks, stars = []) {
  const shelves = new Map();
  for (const d of decks) { const [id, title, at] = shelfOf(d, stars); if (!shelves.has(id)) shelves.set(id, { id, title, at, decks: [] }); shelves.get(id).decks.push(d); }
  return [...shelves.values()].sort((a, b) => a.at - b.at).map(({ id, title, decks: list }) => ({ id, title, decks: list.sort((a, b) => shelfName(a.name).localeCompare(shelfName(b.name), 'en', { sensitivity: 'base' })) }));
}
