// What a creature's own rules say about attacking and blocking. The cockpit loads this file through block-assignment.mjs,
// so it may only import files the browser is served too (server/index.mjs, BROWSER_MODULES).
export const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export const rulesOf = c => (Array.isArray(c?.rules) ? c.rules : []).map(r => String(r));
export const allBattlefield = board => (Array.isArray(board) ? board : []).flatMap(s => s?.battlefield ?? []);

/** Every card in every exile zone. XMage's own count line wins when a card carries it. */
export function exileTotal(board) {
  for (const c of allBattlefield(board)) {
    for (const r of rulesOf(c)) {
      const m = /number of cards owned by all players in exile:\s*(\d+)/iu.exec(r);
      if (m) return Number(m[1]);
    }
  }
  return (Array.isArray(board) ? board : []).reduce((n, s) => n + (Array.isArray(s?.exile) ? s.exile.length : 0), 0);
}

/**
 * Whether a creature can attack and block right now, from its own rules text. Returns null when nothing restricts it.
 * { canAttack, canBlock, text } where text is what the prompt shows.
 */
export function combatRestriction(card, board) {
  for (const r of rulesOf(card)) {
    const m = /can't (attack or block|attack|block) unless there are (\w+) or more cards in exile/iu.exec(r);
    if (m) {
      const need = NUMBER_WORDS[m[2].toLowerCase()] ?? Number(m[2]);
      if (!Number.isFinite(need)) continue;
      const have = exileTotal(board);
      const what = m[1].toLowerCase();
      const ok = have >= need;
      return {
        canAttack: ok || what === 'block', canBlock: ok || what === 'attack',
        text: ok ? `can ${what} now (${have} of ${need} cards in exile)` : `can't ${what} now: ${have} of ${need} cards in exile`,
        condition: { kind: 'exile_count', have, need },
      };
    }
    const self = new RegExp(`^(\\{this\\}|this creature|${String(card?.name ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}) can't block\\.?$`, 'iu');
    if (self.test(r.trim())) {
      return { canAttack: true, canBlock: false, text: "can't block" };
    }
  }
  if (rulesOf(card).some(r => /^(?:[\w' -]+, )*decayed\b/iu.test(r.replace(/<[^>]*>/gu, '').trim()))) return { canAttack: true, canBlock: false, text: "can't block (decayed)" };
  if (rulesOf(card).some(r => /^defender\b/iu.test(r.trim()))) return { canAttack: false, canBlock: true, text: "can't attack (defender)" };
  return null;
}
