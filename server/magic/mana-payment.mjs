const SOURCE_ENTRY = /^p\d+(?::[WUBRGC])?$/u;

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

/**
 * Environment 49 (Brad, 2026-12-19): a strict payment's sources are checked by the mana abilities they have, not by
 * being basic lands. In 2026-12-19_17-14-13 (#24) Steve paid Mind Stone {2} with Sea Gate Wreckage and Wastes, a
 * legal payment, and was refused because Wreckage isn't basic.
 *
 * Each "Add" line in a permanent's rules is one mana ability, in XMage's order (dual lands list "{T}: Add {B}." and
 * "{T}: Add {R}." as two). A plain "{T}: Add {X}{Y}." is supported. Others are legal Magic the strict mechanism can't
 * carry yet, and say so: extra costs, amounts that vary, color choices, spend restrictions, activation conditions.
 */
const MANA_LINE = /^[^:]*\{T\}[^:]*:\s*Add\b/iu;
export function manaAbilities(card) {
  const lines = (card?.rules ?? []).map(r => String(r ?? '').trim()).filter(r => !/^\(/u.test(r) && MANA_LINE.test(r));
  return lines.map((line, index) => {
    const colon = line.indexOf(':');
    const cost = line.slice(0, colon).trim();
    const effect = line.slice(colon + 1).trim();
    const base = { index, line };
    if (cost !== '{T}') return { ...base, supported: false, reason: `its cost is more than {T} (${cost})` };
    if (/spend this mana only/iu.test(effect)) return { ...base, supported: false, reason: 'its mana can only be spent on some things' };
    if (/activate only/iu.test(effect)) return { ...base, supported: false, reason: 'it can only be activated under a condition' };
    if (/for each|equal to|\{X\}/iu.test(effect)) return { ...base, supported: false, reason: 'how much it makes varies' };
    if (/\binstead\b|\bif you\b/iu.test(effect)) return { ...base, supported: false, reason: 'what it makes depends on the board' };
    const fixed = /^Add ((?:\{[WUBRGC]\})+)\.?$/u.exec(effect);
    if (!fixed) return { ...base, supported: false, reason: 'it asks for a choice (a color, or one of several amounts)' };
    return { ...base, supported: true, produces: [...fixed[1].matchAll(/\{([WUBRGC])\}/gu)].map(m => m[1]) };
  });
}

/**
 * Whether the bridge's ":N" ability index is known to follow the rules order. Until a live fixture shows it does
 * (Brad: verify before execution), a source with more than one mana ability stays unsupported in strict payment.
 */
export const ABILITY_ORDER_VERIFIED = false;

const sickCreature = card => card?.summoning_sick === true && (card.card_types?.includes('Creature') || card.power != null)
  && !(card.rules ?? []).some(r => /^Haste\b/iu.test(String(r)));

/**
 * One permanent as a strict-payment source: its supported abilities, or why it can't be used. `legal: false` is a
 * Magic reason (tapped, summoning-sick); `legal: true` with no abilities is the harness's limit.
 */
export function manaSource(card) {
  const abilities = manaAbilities(card);
  const name = `${card.id} ${card.name}`;
  if (!abilities.length) return { card, abilities, legal: false, reason: `${name} has no mana ability` };
  if (!isUntapped(card)) return { card, abilities, legal: false, reason: `${name} is tapped` };
  if (sickCreature(card)) return { card, abilities, legal: false, reason: `${name} is a creature that came under your control this turn (summoning sick), so it can't tap for mana` };
  const usable = abilities.filter(a => a.supported);
  if (!usable.length) return { card, abilities, legal: true, usable, reason: `${name}'s mana ability is legal, but strict payment can't use it yet: ${abilities[0].reason}` };
  if (abilities.length > 1 && !ABILITY_ORDER_VERIFIED) {
    return { card, abilities, legal: true, usable: [], reason: `${name} has ${abilities.length} mana abilities; strict payment can't pick one of them yet` };
  }
  return { card, abilities, legal: true, usable };
}

/** Steve's untapped sources a strict plan can name, with what each makes: "p37 Sea Gate Wreckage {C}". */
export function strictSources(board) {
  return lands(board).filter(c => c.id).map(manaSource).filter(s => s.usable?.length)
    .map(s => ({ id: s.card.id, name: s.card.name, options: s.usable.map(a => a.produces), many: s.abilities.length > 1 }));
}

export function describeSources(sources) {
  return sources.map(s => `${s.id} ${s.name} ${s.options.map(o => `{${o.join('}{')}}`).join(' or ')}`).join(', ');
}

const fixedCost = cost => /^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(cost);
const costSymbols = cost => [...cost.matchAll(/\{(\d+|[WUBRGC])\}/gu)].map(m => m[1]);

/**
 * Does this mana pay this cost? Colored pips take their own color ({C} pips take only colorless), generic takes any.
 * Mana beyond the cost is legal: it stays in the pool and is returned as `excess`. Returns { short } when it can't pay.
 */
export function coverCost(cost, mana) {
  const left = [...mana];
  let generic = 0;
  const short = [];
  for (const sym of costSymbols(cost)) {
    if (/^\d+$/u.test(sym)) { generic += Number(sym); continue; }
    const i = left.indexOf(sym);
    if (i < 0) short.push(sym); else left.splice(i, 1);
  }
  if (short.length) return { ok: false, short };
  if (left.length < generic) return { ok: false, short: [`${generic - left.length} more mana`] };
  return { ok: true, excess: left.slice(generic) };
}

/**
 * Check a strict payment: { ok, kind, message, entries, produced, excess, wire }.
 * kind "malformed" (the reply's shape), "illegal" (Magic says no: a source that isn't yours, is tapped or can't
 * tap; too little mana; the wrong color), or "unsupported" (legal, but the strict mechanism can't carry it yet).
 * Mana beyond the cost is accepted and reported as excess. `wire` is the plan in the bridge's form ("p12:1").
 */
export function checkPayment(reply, p) {
  const bad = (kind, message) => ({ ok: false, kind, message });
  const cast = castChoice(p, reply.choice);
  if (!cast) return bad('malformed', 'Explicit mana payment requires a legal cast choice.');
  if (typeof reply.mana_plan !== 'string' || reply.mana_plan.length > 120) {
    return bad('malformed', 'mana_plan lists your mana sources\' ids separated by commas, like "p37,p38" (add ":G" to say which color a source with several makes).');
  }
  if (reply.auto_tap !== false) return bad('malformed', 'Explicit payment requires auto_tap: false.');
  const entries = reply.mana_plan.split(',').map(e => e.trim());
  if (entries.some(e => !SOURCE_ENTRY.test(e))) {
    return bad('malformed', `mana_plan entries are source ids, optionally with a color: "p37" or "p12:R" (got ${JSON.stringify(reply.mana_plan)}).`);
  }
  const ids = entries.map(e => e.split(':')[0]);
  if (new Set(ids).size !== ids.length) return bad('illegal', 'Each mana source can be tapped only once.');
  const cost = cast.mana_cost ?? '';
  if (!fixedCost(cost)) return bad('unsupported', `Strict payment covers a fixed printed cost only; ${cast.name} costs ${cost || 'nothing printed'} (X, hybrid or alternative costs are legal, but leave mana_plan out for them).`);
  if (Object.values(own(p.board)?.mana_pool ?? {}).some(value => Number(value) > 0)) {
    return bad('unsupported', 'Strict payment needs an empty mana pool for now; with mana floating, leave mana_plan out.');
  }
  const board = lands(p.board);
  const produced = [];
  const wire = [];
  for (const entry of entries) {
    const [id, color] = entry.split(':');
    const card = board.find(c => c.id === id);
    if (!card) return bad('illegal', `${id} is not a permanent you control right now.`);
    const source = manaSource(card);
    if (!source.legal) return bad('illegal', `${source.reason}.`);
    if (!source.usable?.length) return bad('unsupported', `${source.reason}. Leave mana_plan out to let auto-tap use it, or name other sources.`);
    const pick = color ? source.usable.filter(a => a.produces.includes(color)) : source.usable;
    if (!pick.length) return bad('illegal', `${id} ${card.name} can't make {${color}}; it makes ${source.usable.map(a => `{${a.produces.join('}{')}}`).join(' or ')}.`);
    if (pick.length > 1) return bad('malformed', `${id} ${card.name} makes ${pick.map(a => `{${a.produces.join('}{')}}`).join(' or ')}: name the color, like "${id}:${pick[0].produces[0]}".`);
    produced.push(...pick[0].produces);
    wire.push(source.abilities.length > 1 ? `${id}:${pick[0].index}` : id);
  }
  const paid = coverCost(cost, produced);
  if (!paid.ok) return bad('illegal', `${entries.join(',')} makes {${produced.join('}{')}}, which doesn't pay ${cast.name} ${cost}: missing ${paid.short.map(x => /^[WUBRGC]$/u.test(x) ? `{${x}}` : x).join(', ')}.`);
  // Each source the bridge taps answers one payment prompt; once the cost is paid there is no prompt left for the rest.
  let running = [];
  for (let i = 0; i < entries.length - 1; i++) {
    running = [...running, ...manaSource(board.find(c => c.id === ids[i])).usable.find(a => !entries[i].includes(':') || a.produces.includes(entries[i].split(':')[1])).produces];
    if (coverCost(cost, running).ok) {
      return bad('unsupported', `${entries.slice(0, i + 1).join(',')} already pays ${cost}, so ${entries.slice(i + 1).join(',')} would never be tapped; strict payment taps sources only while the cost is unpaid. Drop the extra sources.`);
    }
  }
  return { ok: true, kind: 'ok', entries, produced, excess: paid.excess, wire: wire.join(',') };
}

/** The refusal text Steve sees, with his usable sources when the plan itself was the problem. */
export function paymentError(reply, p) {
  const check = checkPayment(reply, p);
  if (check.ok) return null;
  const label = check.kind === 'unsupported' ? 'Legal, but not supported by strict payment yet: ' : check.kind === 'illegal' ? 'Not legal: ' : '';
  const sources = check.kind === 'malformed' && /cast choice|auto_tap/u.test(check.message) ? [] : strictSources(p.board);
  return `${label}${check.message}${sources.length ? ` Sources strict payment can use now: ${describeSources(sources)}.` : ''}`;
}

/**
 * A strict plan for a fixed cost from the sources a strict payment can use, for the hints: colored pips first,
 * then the generic part, preferring single-ability sources and the least excess. `exclude` keeps protected sources out.
 * Returns { plan, excess } or null.
 */
export function planFromSources(costRaw, board, { exclude = [] } = {}) {
  const cost = String(costRaw ?? '').toUpperCase();
  if (!fixedCost(cost)) return null;
  if (Object.values(own(board)?.mana_pool ?? {}).some(v => Number(v) > 0)) return null;
  const sources = strictSources(board).filter(s => !exclude.includes(s.id));
  const options = sources.flatMap(s => s.options.map(produces => ({ id: s.id, entry: s.many ? `${s.id}:${produces[0]}` : s.id, produces })));
  let best = null;
  const search = (i, chosen, mana, used) => {
    if (best && chosen.length >= best.plan.length) return;
    const paid = coverCost(cost, mana);
    if (paid.ok) {
      if (!best || paid.excess.length < best.excess.length || chosen.length < best.plan.length) best = { plan: chosen.map(o => o.entry), excess: paid.excess };
      return;
    }
    for (let j = i; j < options.length; j++) {
      if (used.has(options[j].id)) continue;
      search(j + 1, [...chosen, options[j]], [...mana, ...options[j].produces], new Set([...used, options[j].id]));
    }
  };
  search(0, [], [], new Set());
  // The shortest plan has no prefix that already pays, so the bridge taps every source it names.
  return best;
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
  const expected = transmitted.mana_plan.split(',').map(entry => entry.split(':')[0]);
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
  const orderMismatch = orderObserved && order.join(',') !== expected.join(',');
  // Environment 49: mana beyond the cost is legal and stays in the pool; what the pool held after the cast.
  const pool_after = cast >= 0 ? own(last.players)?.mana_pool ?? null : null;
  const status = cast >= 0 ? (unexpected.length || missing.length || orderMismatch ? 'discrepancy' : 'matched') :
    returned ? 'cancelled' : 'unverified';
  const remaining_untapped = lands(last.players).filter(card => isUntapped(card) &&
    lands(before.players).some(start => start.id === card.id && isUntapped(start) &&
      start.rules?.some(rule => /^\{T\}: Add /u.test(rule)))).map(card => ({ id: card.id, name: card.name }));
  return { status, tapped: changed, ...(pool_after && { pool_after }), timeline, missing, unexpected, remaining_untapped, order_observed: orderObserved, order_mismatch: orderMismatch, cast_game_seq: cast >= 0 ? last.game_seq : null,
    ...(returned && { restored, resources_restored: changed.length === 0 &&
      JSON.stringify(own(before.players)?.mana_pool ?? {}) === JSON.stringify(own(last.players)?.mana_pool ?? {}) }) };
}
