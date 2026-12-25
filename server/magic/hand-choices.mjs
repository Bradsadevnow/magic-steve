/**
 * What a card in hand can do (environment 91, 2026-12-25). Since bridge bc9fe1a3 a hand card carries XMage's own offered
 * abilities ("Cast Rift Bolt", "Suspend 1-{R}", "Cycling-Pay 2 life"), and one with any ability besides casting arrives
 * as "activate" with no mana cost. Everything here that knows a spell looks for "cast" and its cost: the payable note,
 * strict payment, the suspend watch, the removal note.
 *
 * So a card XMage offers to cast or suspend is a cast again, with the cost from his hand, and what else it can do is
 * kept in `also`. A card offered only for another ability (cycling with no mana to cast it) stays an activation.
 */
const CASTS = /^(?:Cast|Suspend)\b/iu;

export function readHandChoices(p) {
  if (p?.action_type !== 'GAME_SELECT' || !Array.isArray(p.choices) || !Array.isArray(p.board)) return p;
  const hand = p.board.find(seat => seat?.is_you)?.hand;
  if (!Array.isArray(hand)) return p;
  let changed = false;
  const choices = p.choices.map(c => {
    const abilities = c?.playable_abilities;
    if (c?.action !== 'activate' || !Array.isArray(abilities) || !abilities.some(a => CASTS.test(String(a)))) return c;
    const card = hand.find(h => h?.id != null && String(h.id) === String(c.id));
    if (!card) return c;
    changed = true;
    const also = abilities.filter(a => !CASTS.test(String(a))).map(a => String(a).replace(/&mdash;/gu, '—').trim()).filter(Boolean);
    return { ...c, action: 'cast', ...((c.mana_cost ?? card.mana_cost) && { mana_cost: c.mana_cost ?? card.mana_cost }), ...(also.length && { also }) };
  });
  return changed ? { ...p, choices } : p;
}
