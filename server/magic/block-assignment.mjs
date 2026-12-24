export function blockerChoices(p) {
  return (p.choices ?? []).filter(c => c.choice_type === 'blocker');
}

const permanentsOf = p => new Map((p.board ?? []).flatMap(player => player.battlefield ?? []).map(card => [card.id, card]));
const keyword = (rules, word) => rules.some(rule => new RegExp(`^${word}\\b`, 'iu').test(String(rule ?? '').trim()));

export function blockAttackers(p) {
  const permanents = permanentsOf(p);
  return (p.incoming_attackers ?? []).filter(card => card.id != null).map(card => {
    const permanent = permanents.get(card.id);
    const rules = [...(card.rules ?? []), ...(permanent?.rules ?? [])];
    return { ...card, name: card.name || permanent?.name || card.id, menace: keyword(rules, 'menace'),
      flying: keyword(rules, 'flying'), shadow: keyword(rules, 'shadow') };
  });
}

/**
 * Why this blocker can't block this attacker, from evasion printed in the rules text XMage sends (granted abilities
 * included), or null. Only what the text establishes: intimidate and protection need colors the board doesn't carry,
 * so they are left to XMage. (Harness audit 2026-12-20: five blocks onto flyers reached the bridge, were refused, and
 * XMage closed the step before the retry, so no block happened.)
 */
export function evasionError(blocker, attacker) {
  const rules = blocker?.rules ?? [];
  if (attacker.flying && !keyword(rules, 'flying') && !keyword(rules, 'reach')) {
    return `${attacker.name} has flying: only a creature with flying or reach can block it, and ${blocker.name ?? blocker.id} has neither.`;
  }
  if (attacker.shadow && !keyword(rules, 'shadow')) return `${attacker.name} has shadow: only a creature with shadow can block it.`;
  return null;
}

export function blockError(p, pairs) {
  const blockers = new Set(blockerChoices(p).map(card => String(card.id ?? card.index)));
  const attackers = new Map(blockAttackers(p).map(card => [String(card.id), card]));
  const permanents = permanentsOf(p);
  const used = new Set();
  const counts = new Map();
  if (!pairs.length) return 'Assign blockers or choose No blocks.';
  for (const pair of pairs) {
    const [blocker, attacker, extra] = pair.split(':');
    if (extra !== undefined || !blockers.has(blocker) || !attackers.has(attacker)) return `Invalid block assignment: ${pair}.`;
    if (used.has(blocker)) return 'Assign each blocker to at most one attacker. ' + blocker + ' is repeated in ' + pairs.filter(p => p.split(':')[0] === blocker).join(', ') + '. Keep one assignment for that blocker, or use a different available blocker.';
    const choice = blockerChoices(p).find(card => String(card.id ?? card.index) === blocker);
    const evaded = evasionError({ ...choice, rules: [...(choice?.rules ?? []), ...(permanents.get(choice?.id)?.rules ?? [])] }, attackers.get(attacker));
    if (evaded) return `${evaded} Choose another block for it, or leave it unblocked.`;
    used.add(blocker);
    counts.set(attacker, (counts.get(attacker) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    const card = attackers.get(id);
    if (card.menace && count === 1) return `${card.name} has menace. Assign at least two blockers to it or leave it unblocked.`;
  }
  return null;
}
