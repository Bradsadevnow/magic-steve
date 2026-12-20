import { blockAttackers, blockerChoices, blockError } from './block-assignment.mjs';
import { combatRestriction, landwalkLine } from './static-facts.mjs';

const has = (card, keyword) => (card?.rules ?? []).some(rule =>
  rule.split(/,\s*/u).some(text => text.trim().toLowerCase().replace(/\.$/u, '') === keyword));
const id = card => String(card.id ?? card.index);
const power = card => Math.max(0, Number(card.power));
const label = card => `${card.name} (${id(card)})`;
const wideCombat = /^(first strike|double strike|infect|wither|trample|lifelink|undying|persist|umbra armor|assign(?:s)? combat damage|prevent all combat damage|protection from|afflict|toxic|flanking|bushido|rampage|banding|shadow|horsemanship|skulk|fear|intimidate)\b/iu;

function comparisonRows(p, blockers, attackers, board) {
  const seen = [];
  const attackingSeat = board.find(seat => !seat.is_you);
  const available = blockers.map(blocker => combatRestriction(blocker, board)?.canBlock === false ? [] :
    attackers.filter(attacker => {
      if (landwalkLine(attacker, board, attackingSeat)?.includes("can't be blocked")) return false;
      if (has(attacker, 'flying') && !has(blocker, 'flying') && !has(blocker, 'reach')) return false;
      return !Array.isArray(blocker.block_targets) || blocker.block_targets.some(target => String(target.id ?? target) === id(attacker));
    }));
  function visit(i, pairs) {
    if (i === blockers.length) {
      if (!pairs.length || !blockError(p, pairs)) seen.push(pairs);
      return;
    }
    visit(i + 1, pairs);
    for (const attacker of available[i]) {
      visit(i + 1, [...pairs, `${id(blockers[i])}:${id(attacker)}`]);
    }
  }
  visit(0, []);
  return seen;
}

function coverage(p, card) {
  const seat = p.board.find(player => player.is_you);
  const capabilities = (card.rules ?? []).filter(rule => rule.length > 15).map(rule => String(rule).slice(0, 190)).slice(0, 3);
  const threshold = /Colorless spells you cast from your hand with mana value (\d+) or greater/iu.exec(capabilities.join(' '));
  const enabled = threshold ? (seat.hand ?? []).filter(spell => {
    const cost = /^\{(\d+)\}(?:\{C\})*$/u.exec(spell.mana_cost ?? '');
    return cost && Number(cost[1]) + ((spell.mana_cost ?? '').match(/\{C\}/gu)?.length ?? 0) >= Number(threshold[1]) &&
      !spell.color?.length && !spell.colors?.length;
  }).map(label) : [];
  const replacements = [...(seat.hand ?? []), ...(seat.battlefield ?? [])].filter(other =>
    id(other) !== id(card) && (other.name === card.name ||
      capabilities.length && capabilities.every(rule => other.rules?.includes(rule)))).map(label);
  return { card: label(card), capabilities, enabled, replacements };
}

/** Compare visible blocks without pricing life or permanents. The engine still owns combat legality. */
export function combatValuation(p) {
  if (!blockerChoices(p).length || !(p.incoming_attackers?.length)) return null;
  const board = p.board ?? [];
  const seat = board.find(player => player.is_you);
  if (!Number.isFinite(seat?.life)) return null;
  const permanents = new Map(board.flatMap(player => (player.battlefield ?? []).map(card => [id(card), card])));
  const attackers = blockAttackers(p).map(card => ({ ...card, ...permanents.get(id(card)) }));
  const blockers = blockerChoices(p).map(card => ({ ...card, ...permanents.get(id(card)) }));
  const context = 'Compare survival now and credible lethal on the next turn. For each surviving line, compare repeatable capabilities lost, visible ways to replace them, follow-up plays foregone, and routes to winning.';
  const complex = board.length !== 2 || p.combat?.some(group => group.defending && group.defending !== seat.name) ||
    [...attackers, ...blockers].some(card => card.power == null || card.toughness == null ||
      !Number.isFinite(power(card)) || !Number.isFinite(Number(card.toughness)) ||
      card.damage > 0 || card.marked_damage > 0 || (card.rules ?? []).some(rule =>
        rule.split(/,\s*/u).some(part => wideCombat.test(part.trim())) ||
        /\b(can't be blocked|can block only|blocks only|blocks each combat|blocks if able)\b/iu.test(rule)));
  if (complex || blockers.length > 4 || attackers.length > 6) return {
    lines: [context, 'This combat has interactions beyond the estimate. Work through damage and losses using the actual board and legal blocks.'],
    options: [],
  };
  const capabilities = new Map(blockers.map(blocker => [id(blocker), coverage(p, blocker)]));
  const options = comparisonRows(p, blockers, attackers, board).map(pairs => {
    const assigned = new Map(attackers.map(attacker => [id(attacker), blockers.filter(blocker => pairs.includes(`${id(blocker)}:${id(attacker)}`))]));
    const damage = attackers.reduce((sum, attacker) => sum + (assigned.get(id(attacker)).length ? 0 : power(attacker)), 0);
    const lost = [];
    const removed = [];
    const remainingAttackPower = [];
    const possible = [];
    for (const attacker of attackers) {
      const group = assigned.get(id(attacker));
      if (!group.length) { remainingAttackPower.push(attacker); continue; }
      if (!has(attacker, 'indestructible') && (attacker.regenerate_shields ?? attacker.regeneration_shields ?? 0) === 0 &&
        (group.some(b => power(b) && has(b, 'deathtouch')) || group.reduce((sum, b) => sum + power(b), 0) >= Number(attacker.toughness))) {
        removed.push(label(attacker));
      } else remainingAttackPower.push(attacker);
      for (const blocker of group) {
        if (has(blocker, 'indestructible') || !power(attacker) ||
          !has(attacker, 'deathtouch') && power(attacker) < Number(blocker.toughness)) continue;
        (group.length === 1 ? lost : possible).push(capabilities.get(id(blocker)));
      }
    }
    return { pairs, damage, life: seat.life - damage, lost, possible, removed,
      survivingAttackPower: remainingAttackPower.reduce((sum, attacker) => sum + power(attacker), 0) };
  });
  const unblocked = options[0];
  // Keep examples of distinct trades, including the no-block baseline. Only rank the immediate survival question.
  const ranked = options.slice(1).sort((a, b) => Number(b.life > 0) - Number(a.life > 0) ||
    a.lost.length - b.lost.length || a.possible.length - b.possible.length || a.damage - b.damage);
  const distinct = new Set();
  const shown = [unblocked, ...ranked.filter(option => {
    const key = JSON.stringify([option.damage, option.lost.map(c => c.card), option.possible.map(c => c.card), option.removed]);
    if (distinct.has(key)) return false;
    distinct.add(key);
    return true;
  }).slice(0, 7)];
  const describeLoss = loss => [
    loss.card,
    ...loss.capabilities,
    ...(loss.enabled.length ? [`Visible follow-up affected: ${loss.enabled.join(', ')}.`] : []),
    loss.replacements.length ? `Visible replacement: ${loss.replacements.join(', ')}.` : 'No equivalent capability identified on your board or in hand.',
  ].join(' ');
  return {
    options: shown,
    lines: [
      'Projected combat without responses or additional effects. Recheck equipment, triggers, other abilities, and legal assignments in XMage.',
      ...shown.map(option => `${option.pairs.length ? option.pairs.join(', ') : 'No blocks'} → take ${option.damage}, ${option.life} life${option.life <= 0 ? ' (lethal)' : ''}.${
        option.lost.length ? ` Lose ${option.lost.map(describeLoss).join(' | ')}` : ''
      }${option.possible.length ? ` May lose ${option.possible.map(describeLoss).join(' | ')} depending on damage assignments.` : ''
      }${option.removed.length ? ` Potentially removes ${option.removed.join(', ')}.` : ''}${
        option.life > 0 && option.survivingAttackPower >= option.life
          ? ` Surviving attackers currently represent ${option.survivingAttackPower} power, enough for lethal if they get through again.` : ''
      }`),
      context,
    ],
  };
}
