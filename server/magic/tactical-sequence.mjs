import { cardByName, loadCatalog } from './catalog.mjs';
import { coverManaOptions, liveMana, manaOptions } from './mana-payment.mjs';

const states = ['battlefield', 'haste', 'attacking', 'left_battlefield', 'in_hand'];
const windows = ['any', 'your_main', 'combat'];
const modes = { sequence: ['sequence'], valuation: ['valuation'], both: ['sequence', 'valuation'] };
export const DEFAULT_TACTICAL_REVIEW = 'both';
const id = card => String(card?.id ?? '');
const label = card => `${card.name} (${id(card)})`;
const land = card => card.is_land || card.card_types?.includes('Land');
const fixedCost = /^(?:\{(?:\d+|[WUBRGC])\})+$/u;
const cardId = /^p\d+$/u;
const maxText = (value, max) => typeof value === 'string' && value.trim() && value.trim().length <= max && !/[\r\n]/u.test(value);
const own = p => p.board?.find(seat => seat.is_you);
const publicCards = p => (p.board ?? []).flatMap(seat => seat.battlefield ?? []);
const ownCards = p => {
  const seat = own(p);
  return [...(seat?.battlefield ?? []), ...(seat?.hand ?? []), ...(seat?.command_zone ?? []), ...(seat?.exile ?? []),
    ...(p.choices ?? []).filter(choice => choice.action === 'cast' || choice.action === 'land')];
};

export function tacticalMode(value) {
  return value === true || /^(?:1|on|true)$/iu.test(String(value ?? '')) ? 'both' :
    Object.hasOwn(modes, value) ? value : null;
}

export function tacticalIncludes(mode, arm) {
  return modes[mode]?.includes(arm) ?? false;
}

export const sequenceInstructions = 'For a move that needs several steps, optionally add {"line":{"goal":"what this accomplishes","steps":[{"do":"wait for the creature to resolve","card":"p4","until":"battlefield","during":"your_main"},{"do":"grant haste","card":"p4","until":"haste"},{"do":"attack","card":"p4","until":"attacking"}],"keep":[],"reserve":{"cost":"{4}","source":"p8"}}} alongside your normal reply. Use visible IDs. Checkpoints are battlefield, haste, attacking, left_battlefield, and in_hand (for a card returning from your graveyard). Optional during is your_main or combat. Put prerequisites first. Keep lists your permanents the line relies on. Reserve is mana needed for a future action. For a tap cost, source names the permanent that must stay untapped and cannot pay the mana part itself. Omit keep and reserve when unnecessary. Send line only to set or revise it, or "line":null to abandon it. Answer the current decision every time.';

export function acceptSequence(value, p, n) {
  if (value === null) return { line: null, event: 'abandoned' };
  if (!value || typeof value !== 'object' || !maxText(value.goal, 160) ||
    !Array.isArray(value.steps) || value.steps.length < 2 || value.steps.length > 4) {
    return { error: 'Give a goal and two to four observable steps.' };
  }
  const yours = ownCards(p);
  const controlled = own(p)?.battlefield ?? [];
  const visible = [...yours, ...publicCards(p)];
  const steps = [];
  for (const step of value.steps) {
    const returning = step?.until === 'in_hand' || steps.some(previous => previous.until === 'in_hand' && previous.card === step?.card);
    const candidates = returning ? [...visible, ...(own(p)?.graveyard ?? [])] : visible;
    const card = candidates.find(candidate => id(candidate) === step?.card);
    if (!card || !cardId.test(step.card) || !maxText(step.do, 160) || !states.includes(step.until) ||
      !windows.includes(step.during ?? 'any')) {
      return { error: 'Each step needs an action, a visible card ID, and a supported checkpoint.' };
    }
    if (step.until === 'left_battlefield' && !publicCards(p).some(c => id(c) === step.card)) {
      return { error: 'A departure checkpoint needs a permanent currently visible on the battlefield.' };
    }
    steps.push({ do: step.do.trim(), card: step.card, until: step.until, name: card.name, ...(step.during && { during: step.during }) });
  }
  const keep = value.keep ?? [];
  if (!Array.isArray(keep) || keep.length > 4 || new Set(keep).size !== keep.length ||
    keep.some(key => !cardId.test(key) || !controlled.some(card => id(card) === key))) {
    return { error: 'Keep can name up to four permanents you currently control.' };
  }
  const reserve = value.reserve ?? null;
  if (reserve && (typeof reserve.cost !== 'string' || !fixedCost.test(reserve.cost) || reserve.cost.length > 30 ||
    (reserve.source != null && (!cardId.test(reserve.source) || !yours.some(card => id(card) === reserve.source))))) {
    return { error: 'Reserve needs a fixed mana cost and, when relevant, your visible tap source.' };
  }
  return { line: { goal: value.goal.trim(), steps, keep, reserve: reserve ? { cost: reserve.cost, source: reserve.source ?? null } : null,
    cursor: 0, startedAt: n }, event: 'started' };
}

function checkpoint(step, p) {
  if (step.during === 'your_main' && !(p.action_type === 'GAME_SELECT' && /\bYOUR_MAIN\b/u.test(p.context ?? ''))) return false;
  if (step.during === 'combat' && !/\bCombat\b/iu.test(p.context ?? '')) return false;
  if (step.until === 'in_hand') return own(p)?.hand?.some(card => id(card) === step.card) ?? false;
  const permanent = publicCards(p).find(card => id(card) === step.card);
  if (step.until === 'left_battlefield') return !permanent;
  if (!permanent) return false;
  if (step.until === 'battlefield') return true;
  if (step.until === 'haste') return permanent.rules?.some(rule => /^haste$/iu.test(rule.trim())) ?? false;
  return (p.combat ?? []).some(group => (group.attackers ?? []).some(card => id(card) === step.card));
}

export function observeSequence(line, p) {
  if (!line || !Array.isArray(p.board) || !own(p) || !p.board.every(seat => Array.isArray(seat.battlefield))) return { line };
  const missing = line.keep.filter(key => !own(p).battlefield.some(card => id(card) === key));
  if (missing.length && p.action_type === 'GAME_SELECT') {
    return { line: null, transition: { event: 'invalidated', reason: `Required permanent left your battlefield: ${missing.join(', ')}.`, previous: line } };
  }
  // An observation can confirm one checkpoint. A later checkpoint cannot complete before its prerequisite.
  if (!checkpoint(line.steps[line.cursor], p)) return { line };
  const updated = { ...line, cursor: line.cursor + 1 };
  const complete = updated.cursor === updated.steps.length;
  return { line: complete ? null : updated, transition: { event: complete ? 'completed' : 'advanced',
    checkpoint: line.steps[line.cursor], ...(complete && { previous: updated }) } };
}

function reserveLine(seat, cost, source, forLandAbility = false) {
  if (source?.tapped) return `${label(source)} is tapped. Its tap ability can't use this window.`;
  const payingSeat = forLandAbility ? { ...seat, battlefield: seat.battlefield.map(card => {
    const rules = card.rules?.filter(rule => !/Spend this mana only to cast colorless (?:spells|Eldrazi spells or activate abilities of colorless Eldrazi)/iu.test(rule));
    return card !== source && rules?.length !== card.rules?.length ? { ...card, rules } : card;
  }) } : seat;
  const mana = liveMana(payingSeat, source);
  const options = manaOptions(mana.sources);
  const pays = coverManaOptions(cost, mana.pool, options);
  const total = mana.pool.length + options.reduce((sum, values) => sum + Math.max(...values.map(value => value.length)), 0);
  return `Reserve ${cost}${source ? ` plus tapping ${label(source)}` : ''}. ${total} mana already in pool or from modeled sources${source ? ' other than that permanent' : ''}. ${
    pays ? 'Those sources cover the reserve.' : mana.unknown ? 'Affordability is unverified.' : 'Those sources fall short.'}`;
}

export function sequencingReview(p, line = null, transition = null, catalog = name => cardByName(loadCatalog(), name)) {
  const seat = own(p);
  if (!seat || !Array.isArray(seat.battlefield)) return null;
  const lines = [];
  if (transition?.event) lines.push(`Previous checkpoint ${transition.event}.${transition.reason ? ' ' + transition.reason : transition.checkpoint ? ' ' + transition.checkpoint.do : ''}`);
  if (line) {
    lines.push(`Goal: ${line.goal}`);
    for (const [i, step] of line.steps.entries()) lines.push(`${i + 1}. ${i < line.cursor ? 'Observed' : i === line.cursor ? 'Next' : 'After that'} · ${step.do} [${step.name} ${step.until.replaceAll('_', ' ')}]`);
    if (line.keep.length) lines.push(`Keep available for the line: ${line.keep.map(key => label(seat.battlefield.find(card => id(card) === key) ?? { id: key, name: 'Unseen permanent' })).join(', ')}.`);
    if (line.reserve) {
      const source = line.reserve.source && seat.battlefield.find(card => id(card) === line.reserve.source);
      lines.push(line.reserve.source && !source ? `Reserve ${line.reserve.cost} once ${line.reserve.source} is on the battlefield.`
        : reserveLine(seat, line.reserve.cost, source, Boolean(source && land(source) && !source.card_types?.includes('Creature'))));
    }
  }
  if (p.action_type === 'GAME_SELECT') {
    const ownUnresolved = [...new Set((p.stack ?? []).filter(item => item.owner === seat.name).map(item => item.name))]
      .filter(name => /\bCreature\b/u.test(catalog(name)?.type ?? '') &&
        !seat.battlefield.some(card => card.name === name));
    for (const offered of (p.choices ?? []).filter(choice => choice.action === 'activate')) {
      const source = seat.battlefield.find(card => id(card) === id(offered));
      if (!source) continue;
      const rules = source.rules ?? [];
      if (ownUnresolved.length && rules.some(rule => /(?:creatures you control|all creatures) gain haste until end of turn/iu.test(rule))) {
        lines.push(`${label(source)} grants haste to creatures already on the battlefield when its ability resolves. To give ${ownUnresolved.join(', ')} haste, let the spell resolve first, then activate before attackers.`);
      }
      for (const rule of rules) {
        const unblockable = /^((?:\{(?:\d+|[WUBRGC])\})+), \{T\}: Target creature can't be blocked this turn/iu.exec(rule);
        if (unblockable && land(source)) lines.push(`If planning an unblockable attack this turn, ${reserveLine(seat, unblockable[1], source, !source.card_types?.includes('Creature'))}`);
      }
    }
  }
  return lines.length ? lines : null;
}
