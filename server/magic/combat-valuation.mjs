import { blockAttackers, blockerChoices, blockError } from './block-assignment.mjs';
import { combatRestriction, landwalkLine } from './static-facts.mjs';

// What each legal block does, as facts: damage taken, life left, which creatures die and how much damage each takes.
// No recommendation (Brad, 2026-12-23): Steve weighs the trade. Multiplayer since environment 78; before, a four-player
// board skipped the estimate entirely and Gemma chump-blocked with Felothar (0/5) into a 5/6, "toughness 5 is enough".
// Modelled: first strike, double strike, trample, deathtouch, lifelink, indestructible, marked damage, menace and flying
// (through legality), and damage assigned by toughness. Anything else is named as not modelled, never guessed.

const has = (card, keyword) => (card?.rules ?? []).some(rule =>
  rule.split(/,\s*/u).some(text => text.trim().toLowerCase().replace(/\.$/u, '') === keyword));
const id = card => String(card.id ?? card.index);
const label = card => `${card.name} (${id(card)})`;
const num = value => Number(value);

// Keywords and abilities that change combat in ways this estimate doesn't compute.
const UNMODELLED = /^(infect|wither|toxic(?: \d+)?|afflict(?: \d+)?|flanking|bushido(?: \d+)?|rampage(?: \d+)?|banding|bands with other|undying|persist|umbra armor|totem armor|protection from [^.]+|prevent all combat damage[^.]*|shadow|horsemanship|exalted|battle cry|annihilator(?: \d+)?|provoke|myriad|melee|training|mentor|dethrone)\b/iu;
const COMBAT_TRIGGER = /\bwhenever [^.]*\b(blocks|becomes blocked|deals combat damage|is dealt damage|dealt damage)\b/iu;

/** Who controls each permanent, and whether that seat's creatures assign combat damage by toughness. */
function seats(board) {
  const owner = new Map();
  const byToughness = new Set();
  for (const seat of board) {
    for (const card of seat.battlefield ?? []) owner.set(id(card), seat);
    if ((seat.battlefield ?? []).some(card => (card.rules ?? []).some(rule =>
      /\b(each creature|creatures) you control assigns? combat damage equal to (its|their) toughness/iu.test(rule)))) byToughness.add(seat.name);
  }
  return { owner, byToughness };
}

function unmodelled(card) {
  const gaps = [];
  for (const rule of card.rules ?? []) {
    for (const part of String(rule).split(/,\s*/u)) if (UNMODELLED.test(part.trim())) gaps.push(part.trim().replace(/\.$/u, ''));
    if (COMBAT_TRIGGER.test(rule)) gaps.push(`"${String(rule).slice(0, 120)}"`);
  }
  if ((card.regenerate_shields ?? card.regeneration_shields ?? 0) > 0) gaps.push('a regeneration shield');
  return [...new Set(gaps)];
}

function comparisonRows(p, blockers, attackers, board) {
  const seen = [];
  const available = blockers.map(blocker => combatRestriction(blocker, board)?.canBlock === false ? [] :
    attackers.filter(attacker => {
      const attackingSeat = board.find(seat => (seat.battlefield ?? []).some(card => id(card) === id(attacker))) ?? board.find(seat => !seat.is_you);
      if (landwalkLine(attacker, board, attackingSeat)?.includes("can't be blocked")) return false;
      if (has(attacker, 'flying') && !has(blocker, 'flying') && !has(blocker, 'reach')) return false;
      return !Array.isArray(blocker.block_targets) || blocker.block_targets.some(target => String(target.id ?? target) === id(attacker));
    }));
  const singles = blockers.flatMap((blocker, i) => available[i].map(attacker => [`${id(blocker)}:${id(attacker)}`]))
    .filter(pairs => !blockError(p, pairs));
  // Every legal combination while that stays small; past it, no blocks and each single block.
  let count = 1;
  for (const list of available) count *= list.length + 1;
  if (count > 256) return [[], ...singles];
  function visit(i, pairs) {
    if (i === blockers.length) {
      if (!pairs.length || !blockError(p, pairs)) seen.push(pairs);
      return;
    }
    visit(i + 1, pairs);
    for (const attacker of available[i]) visit(i + 1, [...pairs, `${id(blockers[i])}:${id(attacker)}`]);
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

const isCommander = card => (card.rules ?? []).some(rule => /^Commander\b/u.test(String(rule)));

/**
 * One block assignment played out in two damage steps. Returns the damage he takes, the life he gains, and per creature
 * the damage it takes and whether it dies. A creature blocked by several is "may" for the blockers: its controller orders them.
 */
function resolve(pairs, attackers, blockers, combat) {
  const state = new Map([...attackers, ...blockers].map(card => [id(card), {
    card, taken: 0, dead: false,
    left: num(card.toughness) - num(card.damage ?? card.marked_damage ?? 0),
  }]));
  const deals = card => Math.max(0, combat.byToughness.has(combat.owner.get(id(card))?.name) ? num(card.toughness) : num(card.power));
  const strikes = (card, step) => step === 1 ? has(card, 'first strike') || has(card, 'double strike')
    : !has(card, 'first strike') || has(card, 'double strike');
  const lethal = (target, source) => (has(source, 'deathtouch') ? 1 : Math.max(0, state.get(id(target)).left - state.get(id(target)).taken));
  const groups = new Map(attackers.map(attacker => [id(attacker), blockers.filter(blocker => pairs.includes(`${id(blocker)}:${id(attacker)}`))]));
  let toYou = 0;
  let gained = 0;
  const uncertain = new Set();
  for (const step of [1, 2]) {
    const hits = [];
    for (const attacker of attackers) {
      const self = state.get(id(attacker));
      if (self.dead || !strikes(attacker, step)) continue;
      const group = groups.get(id(attacker));
      const amount = deals(attacker);
      if (!group.length) { toYou += amount; continue; }
      const alive = group.filter(blocker => !state.get(id(blocker)).dead);
      if (!alive.length) { if (has(attacker, 'trample')) toYou += amount; continue; }
      if (alive.length > 1) alive.forEach(blocker => uncertain.add(id(blocker)));
      // Lethal to each blocker in turn (the attacker's controller picks the order); the rest tramples over or stays.
      let rest = amount;
      for (const blocker of alive) {
        const share = Math.min(rest, lethal(blocker, attacker));
        hits.push([blocker, share, attacker]);
        rest -= share;
      }
      if (rest > 0) has(attacker, 'trample') ? (toYou += rest) : hits.push([alive.at(-1), rest, attacker]);
    }
    for (const blocker of blockers) {
      const self = state.get(id(blocker));
      if (self.dead || !strikes(blocker, step)) continue;
      const attacker = attackers.find(a => groups.get(id(a)).some(b => id(b) === id(blocker)));
      if (!attacker || state.get(id(attacker)).dead) continue;
      const amount = deals(blocker);
      hits.push([attacker, amount, blocker]);
      if (has(blocker, 'lifelink')) gained += amount;
    }
    for (const [target, amount, source] of hits) {
      if (!amount) continue;
      const t = state.get(id(target));
      t.taken += amount;
      if (has(source, 'deathtouch')) t.touched = true;
    }
    for (const t of state.values()) {
      if (!t.dead && !has(t.card, 'indestructible') && (t.taken >= t.left || t.touched && t.taken > 0)) t.dead = true;
    }
  }
  return { toYou, gained, state, uncertain, groups };
}

/** Compare visible blocks as facts. The engine still owns combat legality. */
export function combatValuation(p) {
  if (!blockerChoices(p).length || !(p.incoming_attackers?.length)) return null;
  const board = p.board ?? [];
  const seat = board.find(player => player.is_you);
  if (!Number.isFinite(seat?.life)) return null;
  const permanents = new Map(board.flatMap(player => (player.battlefield ?? []).map(card => [id(card), card])));
  const attackers = blockAttackers(p).map(card => ({ ...card, ...permanents.get(id(card)) }));
  const blockers = blockerChoices(p).map(card => ({ ...card, ...permanents.get(id(card)) }));
  const context = 'Compare survival now and credible lethal on the next turn. For each surviving line, compare repeatable capabilities lost, visible ways to replace them, follow-up plays foregone, and routes to winning.';
  const unknownStats = [...attackers, ...blockers].filter(card => card.power == null || card.toughness == null ||
    !Number.isFinite(num(card.power)) || !Number.isFinite(num(card.toughness)));
  if (unknownStats.length) return {
    lines: [`Combat not estimated: no power or toughness shown for ${unknownStats.map(label).join(', ')}. Work through damage using the board.`, context],
    options: [],
  };
  const combat = seats(board);
  const gaps = new Map([...attackers, ...blockers].map(card => [id(card), unmodelled(card)]).filter(([, list]) => list.length));
  const capabilities = new Map(blockers.map(blocker => [id(blocker), coverage(p, blocker)]));
  const options = comparisonRows(p, blockers, attackers, board).map(pairs => {
    const { toYou, gained, state, uncertain, groups } = resolve(pairs, attackers, blockers, combat);
    const lost = [];
    const possible = [];
    const removed = [];
    const survivors = [];
    for (const blocker of blockers) {
      const s = state.get(id(blocker));
      if (!pairs.some(pair => pair.startsWith(`${id(blocker)}:`))) continue;
      if (s.dead) (uncertain.has(id(blocker)) ? possible : lost).push(capabilities.get(id(blocker)));
    }
    for (const attacker of attackers) (state.get(id(attacker)).dead ? removed.push(label(attacker)) : survivors.push(attacker));
    const involved = new Set([...attackers.map(id), ...pairs.map(pair => pair.split(':')[0])]);
    const unverified = [...gaps].filter(([key]) => involved.has(key)).map(([key, list]) => `${label(state.get(key).card)}: ${list.join('; ')}`);
    return { pairs, damage: toYou, gained, life: seat.life - toYou + gained, lost, possible, removed, state, groups, unverified,
      survivingAttackPower: survivors.reduce((sum, attacker) => sum + Math.max(0, num(attacker.power)), 0) };
  });
  const unblocked = options[0];
  // Keep examples of distinct outcomes, including the no-block baseline. Order is for reading, not a ranking.
  const ranked = options.slice(1).sort((a, b) => a.pairs.length - b.pairs.length || a.damage - b.damage);
  const distinct = new Set();
  const shown = [unblocked, ...ranked.filter(option => {
    const key = JSON.stringify([option.damage, option.gained, option.lost.map(c => c.card), option.possible.map(c => c.card), option.removed]);
    if (distinct.has(key)) return false;
    distinct.add(key);
    return true;
  }).slice(0, 9)];
  const describeLoss = loss => [
    loss.card,
    ...loss.capabilities,
    ...(loss.enabled.length ? [`Visible follow-up affected: ${loss.enabled.join(', ')}.`] : []),
    loss.replacements.length ? `Visible replacement: ${loss.replacements.join(', ')}.` : 'No equivalent capability identified on your board or in hand.',
  ].join(' ');
  const fight = option => [...option.groups].filter(([, group]) => group.length).map(([attackerId, group]) => {
    const a = option.state.get(attackerId);
    const side = card => {
      const s = option.state.get(id(card));
      const fate = s.dead ? (option.possible.some(l => l.card === label(card)) ? 'may die' : 'dies') : 'survives';
      const commander = s.dead && isCommander(card) && blockers.some(b => id(b) === id(card))
        ? ` (your commander: it goes to the command zone or graveyard; casting it again adds {2} more commander tax)` : '';
      return `${card.name} takes ${s.taken}${has(card, 'indestructible') ? ' (indestructible)' : ` (toughness ${num(card.toughness)}${num(card.damage ?? card.marked_damage ?? 0) ? `, ${num(card.damage ?? card.marked_damage)} already marked` : ''})`} and ${fate}${commander}`;
    };
    return `${group.map(side).join('; ')}; ${side(a.card)}`;
  }).join('. ');
  const commanderDamage = attackers.filter(isCommander).map(attacker => {
    const dealt = Number(/did (\d+) combat damage to player (\S+)/u.exec((attacker.rules ?? []).find(r => /combat damage to player/u.test(r) && r.includes(seat.name)) ?? '')?.[1] ?? 0);
    return `${attacker.name} is a commander: it has dealt you ${dealt} combat damage this game; unblocked it adds ${Math.max(0, num(attacker.power))} (21 from one commander loses the game).`;
  });
  const gapLines = [...gaps].map(([key, list]) => {
    const card = [...attackers, ...blockers].find(c => id(c) === key);
    return `Not modelled: ${label(card)} has ${list.join('; ')}. Rows involving it may be wrong.`;
  });
  return {
    options: shown,
    lines: [
      'Combat as it stands, without responses: damage you take, life left, and what each blocked creature takes. Creatures assign damage by power, or by toughness where a permanent says so.',
      ...(combat.byToughness.size ? [`Damage by toughness this combat: creatures controlled by ${[...combat.byToughness].join(', ')}.`] : []),
      ...commanderDamage,
      ...gapLines,
      ...shown.map(option => `${option.pairs.length ? option.pairs.join(', ') : 'No blocks'} → take ${option.damage}${option.gained ? `, gain ${option.gained}` : ''}, ${seat.life} → ${option.life} life${option.life <= 0 ? ' (lethal)' : ''}.${
        option.pairs.length ? ` ${fight(option)}.` : ''
      }${option.lost.length ? ` Lose ${option.lost.map(describeLoss).join(' | ')}` : ''
      }${option.possible.length ? ` May lose ${option.possible.map(describeLoss).join(' | ')} depending on how the attacker orders its damage.` : ''
      }${option.life > 0 && option.survivingAttackPower >= option.life
        ? ` Surviving attackers currently represent ${option.survivingAttackPower} power, enough for lethal if they get through again.` : ''
      }${option.unverified.length ? ' (Involves something not modelled: see above.)' : ''}`),
      context,
    ],
  };
}
