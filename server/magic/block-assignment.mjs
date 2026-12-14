export function blockerChoices(p) {
  return (p.choices ?? []).filter(c => c.choice_type === 'blocker');
}

export function blockAttackers(p) {
  const permanents = new Map((p.board ?? []).flatMap(player => player.battlefield ?? []).map(card => [card.id, card]));
  return (p.incoming_attackers ?? []).filter(card => card.id != null).map(card => {
    const permanent = permanents.get(card.id);
    const menace = [...(card.rules ?? []), ...(permanent?.rules ?? [])].some(rule => /^menace\b/i.test(rule.trim()));
    return { ...card, name: card.name || permanent?.name || card.id, menace };
  });
}

export function blockError(p, pairs) {
  const blockers = new Set(blockerChoices(p).map(card => String(card.id ?? card.index)));
  const attackers = new Map(blockAttackers(p).map(card => [String(card.id), card]));
  const used = new Set();
  const counts = new Map();
  if (!pairs.length) return 'Assign blockers or choose No blocks.';
  for (const pair of pairs) {
    const [blocker, attacker, extra] = pair.split(':');
    if (extra !== undefined || !blockers.has(blocker) || !attackers.has(attacker)) return `Invalid block assignment: ${pair}.`;
    if (used.has(blocker)) return 'Assign each blocker to at most one attacker.';
    used.add(blocker);
    counts.set(attacker, (counts.get(attacker) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    const card = attackers.get(id);
    if (card.menace && count === 1) return `${card.name} has menace. Assign at least two blockers to it or leave it unblocked.`;
  }
  return null;
}
