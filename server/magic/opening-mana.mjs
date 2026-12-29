// What an opening hand's mana does, turn by turn (Brad, 2026-12-23). In the overnight Abzan Armor batch Steve sent back
// Plains + Overgrown Farmland + Sol Ring ("only 2 lands and 1 mana rock") and kept four mana cards and no spells at four
// cards. The old check counted lands, ignored rocks and mana creatures, and gave up on any land that can enter tapped.
//
// This plays the hand forward from its own cards, one land a turn and no draws: lands in the best order, enter-tapped
// conditions checked against the lands already down, rocks usable the turn they land, mana creatures the turn after.
// Guaranteed means these cards alone do it. Conditional means it rests on something this can't settle: a land whose
// entry text it doesn't know, or a mana ability whose amount it can't read. Everything else needs a land draw.

import { cardByName, loadCatalog } from './catalog.mjs';

const BASIC = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };
const BASIC_TYPE = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const COLORS = ['W', 'U', 'B', 'R', 'G'];
const TURNS = 4;

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };
const sym = text => [...String(text).matchAll(/\{([WUBRGC])\}/gu)].map(m => m[1]);

function rulesOf(card) {
  const own = Array.isArray(card?.rules) && card.rules.length ? card.rules : String(catalogCard(card?.name)?.text ?? '').split('\n');
  return own.map(line => String(line).trim().replaceAll('{this}', 'This').replace(/^(?:This land|This creature|This artifact)/u, 'This'))
    .filter(line => line && !/^\(/u.test(line));
}

const isLand = card => Boolean(card?.is_land) || Object.hasOwn(BASIC, card?.name) || /\bLand\b/u.test(String(catalogCard(card?.name)?.type ?? '').split(' // ')[0]);
const costOf = card => String(card?.mana_cost ?? catalogCard(card?.name)?.cost ?? '');
const fixedCost = cost => /^(?:\{(?:\d+|[WUBRGC])\})*$/u.test(cost);
const colorsOfCost = cost => new Set(sym(cost).filter(c => c !== 'C'));
const typesOf = card => {
  const type = String(catalogCard(card?.name)?.type ?? '');
  const sub = type.split('—')[1] ?? '';
  return new Set([...(Object.hasOwn(BASIC, card.name) ? [card.name] : []), ...sub.trim().split(/\s+/u).filter(t => Object.values(BASIC_TYPE).includes(t))]);
};

/**
 * One mana ability's output: options (arrays of colors, one array per way to tap it), a generic tax (a Signet's {1}),
 * whether it taps (a mana creature waits a turn), or a function of the board it's on. null when the text isn't one this
 * reads.
 */
function manaAbility(line, card, identity) {
  const m = /^(.+?):\s*(?:Add\s+(.+?)|(For each color among permanents you control, add one mana of that color))\.?$/iu.exec(line);
  if (!m) return null;
  const cost = m[1].trim();
  const effect = (m[2] ?? m[3]).trim();
  const taps = /\{T\}/u.test(cost);
  // A Signet's "{1}, {T}" and a filter land's "{B/G}, {T}" cost one other mana: a tax paid from another source.
  const tax = /^\{(\d+|[WUBRGC]\/[WUBRGC])\}, \{T\}$/u.exec(cost);
  if (!taps && !/^Put a -0\/-1 counter on This/u.test(cost)) return null;
  if (!tax && cost !== '{T}' && taps) return null;
  // A filter land's ability is real mana, but the harness can't pay with it yet (environment 75): conditional.
  const base = { taps, tax: tax ? (/^\d+$/u.test(tax[1]) ? Number(tax[1]) : 1) : 0, filter: Boolean(tax && !/^\d+$/u.test(tax[1])) };
  const groups = effect.split(/,? or |, /u);
  if (groups.every(g => /^(?:\{[WUBRGC]\})+$/u.test(g))) return { ...base, options: groups.map(sym) };
  if (/^one mana of any color$/iu.test(effect)) return { ...base, options: COLORS.map(c => [c]) };
  if (/^one mana of any color in your commander's color identity/iu.test(effect)) {
    return identity ? { ...base, options: [...identity].map(c => [c]) } : null;
  }
  const defenders = /^(?:\{([WUBRGC])\} for each creature you control with defender|X mana in any combination of colors, where X is the number of creatures you control with defender)$/iu.exec(effect);
  if (defenders) {
    return { ...base, count: (board) => board.filter(c => rulesOf(c).some(r => /^Defender\b/u.test(r))).length,
      colors: defenders[1] ? [defenders[1]] : COLORS };
  }
  if (m[3]) {
    return { ...base, count: board => new Set(board.flatMap(c => [...colorsOfCost(costOf(c))])).size, perColor: true };
  }
  return null;
}

/** How a land enters: 'untapped', 'tapped', a check against the lands already down, or null when unread. */
function landEntry(card) {
  if (Object.hasOwn(BASIC, card.name)) return { untapped: () => true };
  const rules = rulesOf(card);
  const text = rules.join(' ');
  if (/you may pay 2 life\. If you don't, it enters tapped/iu.test(text)) return { untapped: () => true, note: 'pay 2 life' };
  const unless = /enters tapped unless (.+?)\./iu.exec(text)?.[1];
  if (!unless) {
    if (/enters tapped/iu.test(text)) return { untapped: () => false };
    if (/^\{T\}, Sacrifice This: Search your library for a basic land card, put it onto the battlefield tapped/iu.test(rules[0] ?? '')) return { fetch: true, untapped: () => false };
    return { untapped: () => true };
  }
  let check = /^you control (two|three) or more other lands$/iu.exec(unless);
  if (check) { const n = check[1] === 'two' ? 2 : 3; return { untapped: down => down.length >= n, why: `needs ${n} other lands down` }; }
  check = /^you control (two|three) or fewer other lands$/iu.exec(unless);
  if (check) { const n = check[1] === 'two' ? 2 : 3; return { untapped: down => down.length <= n, why: `needs ${n} or fewer other lands down` }; }
  check = /^you control an? (\w+) or an? (\w+)$/iu.exec(unless);
  if (check) return { untapped: down => down.some(l => typesOf(l).has(check[1]) || typesOf(l).has(check[2])), why: `needs a ${check[1]} or ${check[2]} down` };
  return { untapped: null, why: `enters tapped unless ${unless}` };
}

/** The colors a fetchland's own text finds ("an Island or Mountain card"), or null for any other land. */
function fetchedColors(card) {
  for (const line of rulesOf(card)) {
    const kinds = /^\{T\}, (?:Pay 1 life, )?Sacrifice This: Search your library for an? (.+?) card, put it onto the battlefield, then shuffle/iu.exec(line)?.[1];
    if (!kinds) continue;
    if (/^basic land$/iu.test(kinds)) return COLORS;
    const colors = kinds.split(/,? or |, /u).map(k => COLORS.find(c => BASIC_TYPE[c] === k.replace(/^basic /iu, '')));
    return colors.every(Boolean) ? colors : null;
  }
  return null;
}

/** A Saga land whose first chapter gives it a mana ability: that ability, and how many turns it taps before the last chapter. */
function sagaMana(card, identity) {
  const rules = rulesOf(card);
  const line = rules.map(r => /^I\s*[-—–]\s*.+? gains "(\{T\}: Add [^"]+?)\.?"/u.exec(r)?.[1]).find(Boolean);
  const ability = line && manaAbility(line, card, identity);
  const chapters = rules.filter(r => /^[IVX]+(?:, [IVX]+)*\s*[-—–]/u.test(r)).length;
  return ability && chapters > 1 ? { ability, lasts: chapters - 1 } : null;
}

/** A hand card's mana: a land, a rock (usable the turn it lands) or a mana creature (from the next turn). */
function sourceOf(card, identity) {
  const land = isLand(card);
  const entry = land ? landEntry(card) : null;
  if (land && entry.fetch) {
    return { card, land, entry, abilities: [{ taps: true, tax: 0, options: [...(identity ?? 'WUBRG')].map(c => [c]) }], fetch: true };
  }
  // Environment 105: a fetchland is played as the basic it finds, and Urza's Saga taps for mana until its last chapter.
  // Both used to count as no mana, so Island + Scalding Tarn + Urza's Saga read as one mana for four turns.
  const found = land ? fetchedColors(card) : null;
  if (found) {
    return { card, land, entry, fetched: true, abilities: [{ taps: true, tax: 0, options: found.map(c => [c]) }],
      variants: found.map(c => ({ card: { name: BASIC_TYPE[c], is_land: true }, land, entry, abilities: [{ taps: true, tax: 0, options: [[c]] }] })) };
  }
  const saga = land ? sagaMana(card, identity) : null;
  if (saga) return { card, land, entry, abilities: [saga.ability], lasts: saga.lasts };
  const abilities = Object.hasOwn(BASIC, card.name) ? [{ taps: true, tax: 0, options: [[BASIC[card.name]]] }]
    : rulesOf(card).filter(r => /:\s*(?:Add\b|For each color among permanents you control, add)/iu.test(r)).map(r => manaAbility(r, card, identity));
  if (!land && !abilities.length) return null;
  const creature = !land && (card.power != null || /\bCreature\b/u.test(String(catalogCard(card.name)?.type ?? '')));
  return { card, land, entry, abilities, creature, unread: abilities.some(a => a === null) || (land && !abilities.length) };
}

/**
 * Can these mana sources pay this cost? Each source is a list of options { c: colors, tax }; a source gives one option
 * or nothing. A taxed option (a Signet, a filter land) is paid for with mana from an untaxed source, which is then gone.
 */
function payable(cost, sources) {
  const need = sym(cost.replace(/\{\d+\}/gu, ''));
  const generic = [...cost.matchAll(/\{(\d+)\}/gu)].reduce((sum, m) => sum + Number(m[1]), 0);
  const fits = (pool) => {
    const left = [...pool];
    for (const c of need) { const at = left.indexOf(c); if (at < 0) return false; left.splice(at, 1); }
    return left.length >= generic;
  };
  // Pay the tax with untaxed mana: try each way of choosing which units go (pools are a handful of units).
  const settle = (free, taxed, tax) => {
    if (tax > free.length) return false;
    const pick = (start, left, rest) => {
      if (!left) return fits([...rest, ...free.slice(start), ...taxed]);
      for (let i = start; i < free.length; i++) if (pick(i + 1, left - 1, [...rest, ...free.slice(start, i)])) return true;
      return false;
    };
    return pick(0, tax, []);
  };
  const seen = new Set();
  function visit(i, free, taxed, tax) {
    if (i === sources.length) return settle(free, taxed, tax);
    const key = `${i}:${tax}:${[...free].sort().join('')}:${[...taxed].sort().join('')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (visit(i + 1, free, taxed, tax)) return true;
    return sources[i].some(o => (o.tax ? visit(i + 1, free, [...taxed, ...o.c], tax + o.tax) : visit(i + 1, [...free, ...o.c], taxed, tax)));
  }
  return visit(0, [], [], 0);
}

/** Every way to pay this cost from these sources: the mana left over each time, as one-unit sources. */
function leftovers(cost, sources) {
  const need = sym(cost.replace(/\{\d+\}/gu, ''));
  const generic = [...cost.matchAll(/\{(\d+)\}/gu)].reduce((sum, m) => sum + Number(m[1]), 0);
  const results = new Map();
  const drop = (units, n, at = 0, kept = []) => {
    if (!n) { const key = [...kept, ...units.slice(at)].sort().join(''); return [key]; }
    const out = [];
    for (let i = at; i < units.length; i++) out.push(...drop(units, n - 1, i + 1, [...kept, ...units.slice(at, i)]));
    return out;
  };
  const seen = new Set();
  function visit(i, free, taxed, tax) {
    const key = `${i}:${tax}:${[...free].sort().join('')}:${[...taxed].sort().join('')}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (i < sources.length) {
      visit(i + 1, free, taxed, tax);
      for (const o of sources[i]) (o.tax ? visit(i + 1, free, [...taxed, ...o.c], tax + o.tax) : visit(i + 1, [...free, ...o.c], taxed, tax));
      return;
    }
    if (tax > free.length) return;
    for (const afterTax of drop(free, tax)) {
      const left = [...afterTax, ...taxed];
      let ok = true;
      for (const c of need) { const at = left.indexOf(c); if (at < 0) { ok = false; break; } left.splice(at, 1); }
      if (!ok || left.length < generic) continue;
      for (const rest of drop(left, generic)) results.set(rest, rest);
    }
  }
  visit(0, [], [], 0);
  return [...results.keys()].map(key => [...key].map(c => [{ c: [c], tax: 0 }]));
}

// Ways a spell gets cheaper than its printed cost. Named beside it, never counted: these turns only look at mana.
const DISCOUNT = /^(?:affinity for \w+|improvise|convoke|delve)\b/imu;
const genericOf = cost => [...cost.matchAll(/\{(\d+)\}/gu)].reduce((sum, m) => sum + Number(m[1]), 0);
const coloredOf = cost => cost.replace(/\{\d+\}/gu, '');
const withGeneric = (cost, n) => `${n || genericOf(cost) ? `{${genericOf(cost) + n}}` : ''}${coloredOf(cost)}`;
const sizeOf = sources => sources.reduce((sum, s) => sum + Math.max(0, ...s.map(o => o.c.length - o.tax)), 0);

/**
 * The opening hand played forward, from its own cards. Returns the lands and mana pieces, the most mana each turn, and
 * for each spell (and the commander) the first turn it can be cast, guaranteed or only conditionally.
 */
export function openingManaPlan(hand, commanders = []) {
  if (!Array.isArray(hand) || !hand.length) return null;
  const names = (commanders ?? []).map(c => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
  const identities = names.map(n => catalogCard(n)?.identity).filter(i => typeof i === 'string');
  const identity = identities.length ? new Set(identities.join('')) : null;
  const sources = hand.map(card => sourceOf(card, identity));
  const lands = sources.filter(s => s?.land);
  const pieces = sources.filter(s => s && !s.land && s.abilities.length && s.abilities.every(Boolean) && fixedCost(costOf(s.card)));
  const commanderCards = names.map(name => ({ name, mana_cost: catalogCard(name)?.cost ?? '', commander: true }));
  const targets = [...hand.filter(c => !isLand(c)), ...commanderCards];

  function run(mode) {
    const best = mode === 'best';
    const first = new Map();
    const manaByTurn = Array(TURNS).fill(0);
    const visited = new Set();
    // What a permanent gives on this board: options { c, tax }, or null when nothing yet.
    const give = (s, board, ready) => {
      const options = [];
      for (const a of s.abilities) {
        if (!a) { if (best) options.push(...[...(identity ?? COLORS)].map(c => ({ c: [c], tax: 0 }))); continue; }
        if (a.taps && !ready) continue;
        if (a.filter && !best) continue;
        const add = c => options.push({ c, tax: a.tax });
        if (a.options) { a.options.forEach(add); continue; }
        const n = a.count(board);
        if (!n) continue;
        if (a.perColor) add([...new Set(board.flatMap(c => [...colorsOfCost(costOf(c))]))]);
        else a.colors.forEach(c => add(Array(n).fill(c)));
      }
      return options.length ? options : null;
    };
    function visit(turn, before, inPlay, handLeft) {
      if (turn > TURNS) return;
      const down = before.filter(d => !d.s.lasts || turn - d.at < d.s.lasts);
      const key = `${turn}|${down.map(d => d.s.card.name + (d.s.lasts ? d.at : '')).sort().join(',')}|${inPlay.map(p => p.s.card.name + p.at).sort().join(',')}`;
      if (visited.has(key)) return;
      visited.add(key);
      const landsLeft = handLeft.filter(s => s.land);
      const tried = new Set();
      for (const [land, held] of landsLeft.length ? landsLeft.flatMap(s => (s.variants ?? [s]).map(v => [v, s])) : [[null, null]]) {
        const what = land && `${held.card.name}>${land.card.name}`;
        if (land && tried.has(what)) continue;
        if (land) tried.add(what);
        const ready = land ? (land.entry?.untapped ? land.entry.untapped(down.map(d => d.s.card)) : best) : false;
        const nowDown = land ? [...down, { s: land, ready, at: turn }] : down;
        const rest = handLeft.filter(s => s !== held);
        const board = [...nowDown.map(d => d.s.card), ...inPlay.map(p => p.s.card)];
        const base = [
          ...nowDown.filter(d => d !== nowDown.at(-1) || !land || d.ready).map(d => give(d.s, board, true)),
          ...inPlay.map(p => give(p.s, board, !p.s.creature || p.at < turn)),
        ].filter(Boolean);
        const castable = rest.filter(s => pieces.includes(s));
        for (let mask = 0; mask < 1 << castable.length; mask++) {
          const now = castable.filter((_, i) => mask & (1 << i));
          const after = [...board, ...now.map(s => s.card)];
          const pool = [...base, ...now.filter(s => !s.creature).map(s => give(s, after, true)).filter(Boolean)];
          const invest = now.reduce((acc, s) => ({ generic: acc.generic + genericOf(costOf(s.card)), colored: acc.colored + coloredOf(costOf(s.card)) }), { generic: 0, colored: '' });
          const investCost = withGeneric(invest.colored, invest.generic);
          // Mana pieces are paid for from what was already there; the turn's other spells use what's left plus the new rocks.
          const rocks = pool.slice(base.length);
          const pools = now.length ? leftovers(investCost, base).map(left => [...left, ...rocks]) : [pool];
          if (!pools.length) continue;
          manaByTurn[turn - 1] = Math.max(manaByTurn[turn - 1], ...pools.map(sizeOf));
          for (const s of now) if (!first.has(s.card) || first.get(s.card) > turn) first.set(s.card, turn);
          for (const t of targets) {
            if (pieces.some(s => s.card === t)) continue;
            if (first.has(t) && first.get(t) <= turn) continue;
            const cost = costOf(t);
            if (!fixedCost(cost)) continue;
            if (pools.some(left => payable(cost, left))) first.set(t, turn);
          }
          visit(turn + 1, nowDown.map(d => ({ ...d, ready: true })), [...inPlay, ...now.map(s => ({ s, at: turn }))], rest.filter(s => !now.includes(s)));
        }
      }
    }
    visit(1, [], [], sources.filter(Boolean));
    return { first, manaByTurn };
  }

  const sure = run('sure');
  const best = run('best');
  const unread = [...lands.filter(s => s.entry?.untapped == null || s.unread), ...sources.filter(s => s && !s.land && s.abilities.some(a => a === null))];
  const filters = sources.filter(s => s?.abilities?.some(a => a?.filter)).map(s => `${s.card.name}'s filter ability (the harness can't pay with it yet)`);
  const conditions = lands.filter(s => s.entry?.why && s.entry.untapped).map(s => `${s.card.name} ${s.entry.why} to enter untapped`);
  const spells = targets.map(t => {
    const cost = costOf(t);
    const sureTurn = sure.first.get(t) ?? null;
    const bestTurn = best.first.get(t) ?? null;
    return { name: t.name, cost, discount: DISCOUNT.exec(rulesOf(t).join('\n'))?.[0].toLowerCase() ?? null, commander: Boolean(t.commander), fixed: fixedCost(cost), turn: sureTurn,
      conditionalTurn: bestTurn != null && (sureTurn == null || bestTurn < sureTurn) ? bestTurn : null };
  });
  return {
    lands: lands.map(s => ({ name: s.card.name, entry: s.entry?.untapped == null ? 'unread' : s.entry.why ?? (s.entry.untapped([]) ? 'untapped' : 'tapped'), note: s.entry?.note ?? (s.fetched ? 'counted as the basic it finds' : s.lasts ? `makes mana for ${s.lasts} turns, then is sacrificed` : null) })),
    rocks: pieces.filter(s => !s.creature).map(s => s.card.name),
    creatures: [...pieces.filter(s => s.creature).map(s => s.card.name)],
    manaByTurn: sure.manaByTurn,
    spells, conditions, unread: unread.map(s => s.card.name), because: [...unread.map(s => `${s.card.name} (rules text this doesn't read)`), ...filters],
  };
}

/** The OPENING HAND MANA section: what the hand's own mana does, by turn, without drawing a land. */
export function openingManaLines(hand, commanders = []) {
  const plan = openingManaPlan(hand, commanders);
  if (!plan) return [];
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const pieces = [...plan.rocks, ...plan.creatures];
  const out = [`This hand has ${count(plan.lands.length, 'land')}${pieces.length ? ` and ${count(pieces.length, 'mana piece')} (${pieces.join(', ')})` : ''} in ${hand.length} cards. ` +
    `${plan.lands.length ? `Its lands cover your land drop on turn${plan.lands.length === 1 ? ' 1' : `s 1–${Math.min(plan.lands.length, TURNS)}`}` : 'It has no land drop'}${plan.lands.length < TURNS ? `; after that you need to draw lands` : ''}.`];
  out.push(`Lands in hand: ${plan.lands.length}${plan.lands.length ? ` (${plan.lands.map(l => `${l.name}: ${l.entry}${l.note ? `, ${l.note}` : ''}`).join('; ')})` : ''}.`);
  out.push(`Most mana you can have, playing these cards and drawing no land: ${plan.manaByTurn.map((n, i) => `turn ${i + 1}: ${n}`).join(', ')}.`);
  const sure = plan.spells.filter(s => s.turn != null);
  const conditional = plan.spells.filter(s => s.turn == null && s.conditionalTurn != null);
  const later = plan.spells.filter(s => s.turn == null && s.conditionalTurn == null);
  const label = s => `${s.name}${s.commander ? ' (commander)' : ''} ${s.cost}${s.discount ? ` (can cost less: ${s.discount}, not counted here)` : ''}`;
  out.push(`Guaranteed from these cards alone: ${sure.length ? sure.map(s => `${label(s)} on turn ${s.turn}`).join('; ') : 'nothing by turn 4'}.`);
  if (conditional.length) out.push(`Conditional, only through ${plan.because.join(' or ')}: ${conditional.map(s => `${label(s)} on turn ${s.conditionalTurn}`).join('; ')}.`);
  if (later.length) out.push(`Needs a land draw (or more mana) first: ${later.map(label).join('; ')}.`);
  if (plan.conditions.length) out.push(`Sequencing: ${plan.conditions.join('; ')}.`);
  out.push('These turns assume no card draws: every land you draw adds to them.');
  return out;
}

/**
 * What a mulligan costs, from XMage's own question (Brad, 2026-12-23: "Mulligan economics belong in the harness").
 * XMage asks "Mulligan for free, draw another 7 cards?" (a multiplayer Commander game's first mulligan) or "Mulligan
 * down to N cards?", after the cards from the last one are already on the bottom. Gemma read "Mulligan down to 5" while
 * holding 6 as a way back to 7, and mulliganed to three cards in four games of the overnight batch.
 */
export function mulliganLines(message, handSize) {
  const text = String(message ?? '');
  const free = /^Mulligan for free, draw another (\d+) cards?\?$/iu.exec(text);
  const down = /^Mulligan down to (\d+) cards?\?$/iu.exec(text);
  if (!free && !down || !Number.isSafeInteger(handSize)) return [];
  const cards = n => `${n} card${n === 1 ? '' : 's'}`;
  if (free) {
    const n = Number(free[1]);
    return [`You hold ${cards(handSize)}. "no" keeps them.`,
      `"yes" shuffles this hand away and draws a new random ${n}. This mulligan is free: you keep all ${n}, so you start with ${cards(n)} either way.`,
      `After this one, mulligans are not free: each later one puts one more card on the bottom (${n - 1}, then ${n - 2}, and so on).`];
  }
  const to = Number(down[1]);
  const cost = handSize - to;
  const bottom = 7 - to;
  return [`You hold ${cards(handSize)}. "no" keeps them: you start the game with these ${cards(handSize)}.`,
    `"yes" shuffles them away, draws a new random 7, and puts ${cards(bottom)} of it on the bottom: you start with ${cards(to)}${to > 1 ? ', and may be asked again' : ''}.`,
    `Rejecting this hand costs ${cards(cost)} for the whole game: ${handSize} now, ${to} after. A mulligan never gives you more cards than you hold now.`];
}
