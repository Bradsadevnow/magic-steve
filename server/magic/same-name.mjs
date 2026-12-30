// Environment 110: with two permanents of one name in play, an ability or a question about one of them says which.
// Two Aether Vials each asked "you may put a charge counter on Aether Vial" (2026-12-30_14-15-58 #33 and #35).
const permanents = board => (board ?? []).flatMap(seat => seat?.battlefield ?? []);

/** "p10 Aether Vial" when another permanent shares its name; the name alone when it is the only one. */
export function sourceLabel(item, board) {
  const name = item.source_card || item.name;
  const twins = permanents(board).filter(card => card.name === name);
  return item.source_id != null && twins.length > 1 && twins.some(card => String(card.id) === String(item.source_id)) ? `${item.source_id} ${name}` : name;
}

/** Which permanent a yes-or-no question is about, from the ability resolving on top of the stack; '' when there is no doubt. */
export function askedAbout(p) {
  const top = p?.stack?.[0];
  if (p?.action_type !== 'GAME_ASK' || !top?.ability_text || !top.source_card || !String(p.message ?? '').includes(top.source_card)) return '';
  const label = sourceLabel(top, p.board);
  if (label === top.source_card) return '';
  const card = permanents(p.board).find(c => String(c.id) === String(top.source_id));
  const counters = Object.entries(card?.counters ?? {}).map(([kind, n]) => `${n} ${kind}`).join(', ') || 'no counters';
  return `This is about ${label} (${counters} on it).`;
}
