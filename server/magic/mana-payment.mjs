const BASIC_MANA = /^(?:Snow-Covered )?(?:Plains|Island|Swamp|Mountain|Forest)$|^Wastes$/u;
const SOURCE_IDS = /^p\d+(?:,p\d+)*$/u;

export const hasPayment = reply => reply?.mana_plan !== undefined || reply?.auto_tap !== undefined;
export const paymentFields = reply => Object.fromEntries(['mana_plan', 'auto_tap']
  .filter(key => reply?.[key] !== undefined).map(key => [key, reply[key]]));

export function castChoice(p, choice) {
  return p?.action_type === 'GAME_SELECT' && (p.choices ?? []).find(card =>
    card.action === 'cast' && [card.id, card.index].some(key => key != null && String(key) === String(choice)));
}

const own = board => board?.find(player => player.is_you === true);
const lands = board => own(board)?.battlefield ?? [];
const isUntapped = card => card?.tapped === false;

export function paymentError(reply, p) {
  const cast = castChoice(p, reply.choice);
  if (!cast) return 'Explicit mana payment requires a legal cast choice.';
  if (typeof reply.mana_plan !== 'string' || reply.mana_plan.length > 120 || !SOURCE_IDS.test(reply.mana_plan)) {
    return 'mana_plan must list distinct basic land IDs separated by commas.';
  }
  if (reply.auto_tap !== false) return 'Explicit payment requires auto_tap: false.';
  const ids = reply.mana_plan.split(',');
  if (new Set(ids).size !== ids.length) return 'Each mana source may appear only once.';
  const available = ids.map(id => {
    const card = lands(p.board).find(item => item.id === id);
    const mana = card?.rules?.length === 1 && /^\{T\}: Add \{([WUBRGC])\}\.$/u.exec(card.rules[0]);
    return isUntapped(card) && BASIC_MANA.test(card.name) && !card.card_types?.includes('Creature') && mana?.[1];
  });
  if (available.some(color => !color)) return 'Each source must be an untapped basic land Steve controls with one supported mana ability.';
  const cost = cast.mana_cost ?? '';
  if (!/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost)) return 'Strict payment requires a fixed printed mana cost.';
  const symbols = [...cost.matchAll(/\{(\d+|[WUBRGC])\}/gu)].map(match => match[1]);
  let generic = 0;
  for (const symbol of symbols) {
    if (/^\d+$/u.test(symbol)) generic += Number(symbol);
    else {
      const index = available.indexOf(symbol);
      if (index < 0) return 'Strict payment does not cover the printed colored mana cost.';
      available.splice(index, 1);
    }
  }
  if (available.length !== generic) return 'Strict payment must cover the printed mana cost exactly.';
  if (Object.values(own(p.board)?.mana_pool ?? {}).some(value => Number(value) > 0)) {
    return 'Strict basic-land payment requires an empty mana pool.';
  }
  return null;
}

export function observePayment(before, after, choice, source, transmitted, reply) {
  if (!before?.available || !after?.available || after.transitions_truncated || !Array.isArray(after.transitions)) {
    return { status: 'unverified', reason: 'Ordered bridge observations unavailable.' };
  }
  const states = after.transitions.filter(step => step.game_seq > before.game_seq);
  const caster = own(before.players)?.name;
  const cast = states.findIndex(step => step.events?.some(event =>
    event.type === 'SPELL_CAST' && event.player === caster && event.card === source.name));
  const last = cast >= 0 ? states[cast] : after;
  const tapped = (start, end) => lands(start).filter(card => isUntapped(card) &&
    lands(end).some(later => later.id === card.id && later.tapped === true)).map(card => ({ id: card.id, name: card.name }));
  const changed = tapped(before.players, last.players);
  const expected = transmitted.mana_plan.split(',');
  const unexpected = changed.filter(card => !expected.includes(card.id));
  const missing = expected.filter(id => !changed.some(card => card.id === id));
  const timeline = [];
  let previous = before;
  for (const step of states.slice(0, cast >= 0 ? cast + 1 : states.length)) {
    const sources = tapped(previous.players, step.players);
    if (sources.length) timeline.push({ game_seq: step.game_seq, sources });
    previous = step;
  }
  const returned = cast < 0 && castChoice(reply, choice) && own(last.players)?.hand?.some(card => card.id === source.id);
  const restored = returned ? timeline.flatMap(step => step.sources).filter(card => !changed.some(end => end.id === card.id)) : [];
  const order = timeline.flatMap(step => step.sources.map(card => card.id));
  const orderObserved = timeline.length > 0 && timeline.every(step => step.sources.length === 1);
  const orderMismatch = orderObserved && order.join(',') !== transmitted.mana_plan;
  const status = cast >= 0 ? (unexpected.length || missing.length || orderMismatch ? 'discrepancy' : 'matched') :
    returned ? 'cancelled' : 'unverified';
  const remaining_untapped = lands(last.players).filter(card => isUntapped(card) &&
    lands(before.players).some(start => start.id === card.id && isUntapped(start) &&
      start.rules?.some(rule => /^\{T\}: Add /u.test(rule)))).map(card => ({ id: card.id, name: card.name }));
  return { status, tapped: changed, timeline, missing, unexpected, remaining_untapped, order_observed: orderObserved, order_mismatch: orderMismatch, cast_game_seq: cast >= 0 ? last.game_seq : null,
    ...(returned && { restored, resources_restored: changed.length === 0 &&
      JSON.stringify(own(before.players)?.mana_pool ?? {}) === JSON.stringify(own(last.players)?.mana_pool ?? {}) }) };
}
