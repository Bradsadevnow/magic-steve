/** What kind of permanent a card is, for the Game Table and the stream tab. */
const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
/** XMage's board doesn't always mark lands. Its card types decide when it reports them (Mind Stone is an Artifact,
 * not a land, though it taps for mana: 2026-12-19); otherwise a card with no power that is a basic or taps for mana
 * is drawn as one. Mana creatures and lands turned into creatures keep their power, so they stay with the creatures. */
export function isLand(c) {
  if (c.is_land != null) return Boolean(c.is_land);
  const types = Array.isArray(c.card_types) ? c.card_types : Array.isArray(c.types) ? c.types : null;
  if (types?.length) return types.some(t => /^land$/iu.test(String(t)));
  if (c.power != null) return false;
  return BASICS.has(c.name) || (c.rules || []).some(r => /^\{T\}: Add \{/u.test(r));
}

export function classifyPermanent(c, catalogType = '') {
  const explicitTypes = Array.isArray(c?.card_types) ? c.card_types
    : Array.isArray(c?.types) ? c.types : null;
  const typeText = explicitTypes ? explicitTypes.join(' ') : String(c?.type || catalogType || '');
  const hasTypeText = Boolean(typeText.trim());
  const hasType = (word) => new RegExp(`\\b${word}\\b`, 'iu').test(typeText);

  if (c?.is_land || (hasTypeText && hasType('Land')) || isLand(c)) return 'land';
  if (c?.is_creature || (hasTypeText && hasType('Creature'))) return 'creature';
  if (c?.is_planeswalker || (hasTypeText && hasType('Planeswalker'))) return 'planeswalker';
  if (c?.is_artifact || (hasTypeText && hasType('Artifact'))) return 'artifact';
  if (c?.is_enchantment || (hasTypeText && hasType('Enchantment'))) return 'enchantment';
  if (!hasTypeText && c?.power != null && c?.toughness != null) return 'creature';
  return 'other';
}

// A stack item that makes a player discard or show their hand: Thoughtseize, Inquisition, Grief, Duress.
const HAND_ATTACK = /\bdiscards?\b|\breveals? (?:their|his or her) hand\b|\blooks? at (?:target (?:player|opponent)'s|their) hand\b/iu;
const EACH_HAND = /\beach (opponent|player) (?:discards?|reveals?)\b/iu;

/**
 * What the stack aims at, keyed for the board: card id → the stack items targeting it, player name → the same, and
 * players whose hand a stack item attacks. XMage reports a player target as `{name: "Steve (you)", id: "p2"}` with
 * an id no card carries, so players are matched by name. A target listed twice by one item counts once.
 */
export function stackTargets(stack = [], board = []) {
  const cards = new Map();
  const players = new Map();
  const hands = new Map();
  const cardById = new Map();
  const add = (map, key, entry) => { if (!map.has(key)) map.set(key, []); map.get(key).push(entry); };
  for (const p of board || []) {
    for (const c of [...(p.battlefield || []), ...(p.hand || [])]) if (c?.id != null) cardById.set(String(c.id), c);
  }
  const playerNamed = raw => {
    const name = String(raw ?? '').replace(/\s*\(you\)\s*$/u, '').trim();
    return (board || []).find(p => p.name === name)?.name ?? null;
  };
  for (const [index, s] of (stack || []).entries()) {
    const entry = { index, source: s.name || s.description || 'Stack item' };
    const text = [s.ability_text, ...(s.rules || []), s.description].filter(Boolean).join(' ');
    const seen = new Set();
    for (const t of s.targets || []) {
      const id = t?.id != null ? String(t.id) : null;
      const key = id ?? String(t?.name ?? t);
      if (seen.has(key)) continue;
      seen.add(key);
      if (id && cardById.has(id)) { add(cards, id, entry); continue; }
      const player = playerNamed(t?.name ?? t);
      if (!player) continue;
      add(players, player, entry);
      if (HAND_ATTACK.test(text)) add(hands, player, entry);
    }
    const each = EACH_HAND.exec(text);
    if (each) {
      for (const p of board || []) {
        if (each[1].toLowerCase() === 'opponent' && p.name === s.owner) continue;
        if (!(hands.get(p.name) || []).some(e => e.index === index)) add(hands, p.name, entry);
      }
    }
  }
  return { cards, players, hands, cardById };
}

// Counters whose number the card's own rules depend on ("enters with X charge counters", "the number of charge counters
// on {this}"): Chalice of the Void, Engineered Explosives, Aether Vial. The bridge sends "counters" only when a permanent
// has some (BridgeGameStateBuilder), so a missing count here is zero, and it is shown as 0, not left out. Added
// 2026-12-17: Mage's Chalice entered with X = 0 and neither Steve nor the Table showed what it was set to.
// The same helper is in server/magic/decide.mjs.
function countedCounters(card) {
  const rules = Array.isArray(card?.rules) ? card.rules.join('\n') : '';
  const kinds = new Set();
  for (const m of rules.matchAll(/\bwith X ([a-z+/0-9-]+) counters?\b|\bnumber of ([a-z+/0-9-]+) counters? on \{this\}/giu)) {
    kinds.add((m[1] ?? m[2]).toLowerCase());
  }
  if (!kinds.size) return card?.counters ?? null;
  const counters = { ...(card.counters ?? {}) };
  for (const kind of kinds) if (!Object.keys(counters).some(k => k.toLowerCase() === kind)) counters[kind] = 0;
  return counters;
}

/** The glowing pill for counts a card's rules depend on: "X = 0" when it entered with X of them, else "charge 2". */
export function settingPills(card) {
  const counted = Object.keys(countedCounters({ rules: card.rules }) ?? {});
  if (!counted.length) return [];
  const counters = countedCounters(card);
  const rules = (card.rules ?? []).join('\n');
  return counted.map(kind => {
    const value = Object.entries(counters).find(([k]) => k.toLowerCase() === kind)?.[1] ?? 0;
    const isX = new RegExp(`\\bwith X ${kind.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')} counters?\\b`, 'iu').test(rules);
    return { kind, value, text: isX ? `X = ${value}` : `${kind} ${value}` };
  });
}
