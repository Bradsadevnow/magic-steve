/** Arithmetic over explicit fixed-damage stack entries. No damage is treated as resolved. */
export function fixedTargetDamage(item) {
  const text = String(item?.ability_text ?? '');
  // Only an explicit fixed packet to one target. Exclude divided/variable/conditional amounts.
  const match = /\bdeals? ([1-9]\d*) damage to (?:any target|target creature|target player)\.?$/iu.exec(text);
  return match ? Number(match[1]) : null;
}

export function pendingDamageLines(position, current) {
  const damage = fixedTargetDamage(current);
  if (!damage) return [];
  const me = position.board?.find(p => p.is_you);
  if (!me || current.owner !== me.name) return [];
  const offered = new Set((position.choices ?? []).map(c => String(c.id ?? c.index)));
  const queued = new Map();
  for (const item of position.stack ?? []) {
    const amount = fixedTargetDamage(item);
    if (item.owner !== me.name || !amount || item.targets?.length !== 1 || item.targets[0]?.id == null) continue;
    const id = String(item.targets[0].id);
    const prev = queued.get(id) ?? { damage: 0, hits: 0 };
    queued.set(id, { damage: prev.damage + amount, hits: prev.hits + 1 });
  }
  const lines = [
    '=== DAMAGE TARGETING ===',
    'Queued damage below is unresolved: assume each listed ability resolves and optional damage is accepted. Prevention, protection, replacement effects, changed targets and responses can change the outcome.',
  ];
  for (const seat of position.board ?? []) {
    for (const card of seat.battlefield ?? []) {
      const id = String(card.id);
      const packet = queued.get(id);
      if (!offered.has(id) || !packet) continue;
      const toughness = Number(card.toughness);
      const marked = card.marked_damage ?? card.damage;
      const already = typeof marked === 'number' && Number.isFinite(marked) ? marked : 0;
      const enough = Number.isFinite(toughness) && toughness > 0 && packet.damage + already >= toughness;
      lines.push(id + ' ' + card.name + ': ' + packet.damage + ' damage already queued in ' + packet.hits + ' targeted abilities'
        + (enough ? ', reaching its ' + toughness + ' toughness without another hit' : '')
        + '. Another ' + damage + ' damage would add to this same target. Re-evaluate whether that damage is needed.');
    }
    if (seat.is_you) continue;
    const player = (position.choices ?? []).find(c => c.target_type === 'player' && c.name === seat.name);
    if (!player || !Number.isFinite(Number(seat.life)) || Number(seat.life) <= 0) continue;
    const id = String(player.id ?? player.index);
    const packet = queued.get(id) ?? { damage: 0, hits: 0 };
    const remaining = Math.max(0, Number(seat.life) - packet.damage);
    const hits = Math.ceil(remaining / damage);
    lines.push(id + ' ' + seat.name + ': ' + seat.life + ' life, ' + packet.damage + ' damage already queued. '
      + hits + ' further hit' + (hits === 1 ? '' : 's') + ' of ' + damage + ' would reach that life total'
      + (hits ? ' (' + hits * damage + ' additional damage)' : '') + ', if they resolve without mitigation.');
  }
  lines.push('Consider the combined outcome of all queued targets before assigning this hit. Preserve a winning line when one is available.');
  return lines;
}

/** Collapse adjacent identical targeted damage packets while preserving stack order and multiplicity. */
export function compactDamageStack(items, render) {
  const groups = [];
  for (const item of items ?? []) {
    const line = render(item);
    const grouped = fixedTargetDamage(item) != null && item.targets?.length === 1;
    const previous = groups.at(-1);
    if (grouped && previous?.grouped && previous.line === line) previous.count++;
    else groups.push({ line, grouped, count: 1 });
  }
  return groups.map(g => g.line + (g.count > 1 ? ' [' + g.count + ' identical stack entries]' : ''));
}
