// Mana analysis (Workshop Stage 5, 2026-12-19). Two measurements of the list itself:
//   Deck: observable characteristics (what costs require, what sources could make),
//   Odds: source availability estimates (hypergeometric), never "casting probabilities".
// Neither reads the play harness: Pilot diagnostics live in mana-pilot.mjs, so a harness change can't move these
// numbers. Neither feeds legality, the card pool or swap admission. Brad: "Mana value is not necessarily the turn a
// card needs to be played", so requirements are stated at their mana value, not as a turn they're needed by.
import { cardByName } from './catalog.mjs';

/** Revision of the Deck and Odds model. Bump it when what these numbers mean changes. */
export const MANA_MODEL = 1;

const COLORS = [...'WUBRG'];
const SYMBOLS = [...COLORS, 'C'];
const BASIC_TYPES = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const front = value => String(value ?? '').split(' // ')[0];
const frontText = value => String(value ?? '').split(' // ')[0];
const order = set => SYMBOLS.filter(s => set.has(s));

/**
 * A mana cost's requirements, front face only. Colored pips, specifically colorless {C}, two-color hybrid
 * ({W/U}: either color), and the ones that ask for no color at all: {2/W} (two generic instead), Phyrexian ({G/P}:
 * 2 life instead), generic and X.
 */
export function readCost(cost) {
  const out = { pips: {}, colorless: 0, hybrid: [], twobrid: [], phyrexian: [], generic: 0, x: 0 };
  for (const [, raw] of String(front(cost)).matchAll(/\{([^}]+)\}/gu)) {
    const parts = raw.split('/');
    if (/^\d+$/u.test(raw)) out.generic += Number(raw);
    else if (raw === 'X' || raw === 'Y' || raw === 'Z') out.x++;
    else if (raw === 'C') out.colorless++;
    else if (COLORS.includes(raw)) out.pips[raw] = (out.pips[raw] ?? 0) + 1;
    else if (parts.includes('P')) out.phyrexian.push(parts.find(p => p !== 'P'));
    else if (parts.length === 2 && /^\d+$/u.test(parts[0])) out.twobrid.push(parts[1]);
    else if (parts.length === 2 && parts.every(p => SYMBOLS.includes(p))) out.hybrid.push(parts.join('/'));
  }
  return out;
}

/** The pips a card's sources must pay, one entry each, as the set of symbols that can pay it. */
export function requiredPips(read) {
  return [
    ...Object.entries(read.pips).flatMap(([color, n]) => Array.from({ length: n }, () => [color])),
    ...Array.from({ length: read.colorless }, () => ['C']),
    ...read.hybrid.map(pair => pair.split('/')),
  ];
}

const cleanLines = text => frontText(text).split('\n').map(line => line.trim().replace(/^\((.*)\)$/u, '$1')).filter(Boolean);

/**
 * What one card could contribute as a mana source, read from its catalog text and type line (no field says what a card
 * produces). `potential` colors are every color it could ever give; `direct` are from a plain "{T}: Add" ability;
 * `fetch` names basic land types it can search for. `unread` says why a mana-looking card could not be read.
 */
export function readSource(card, { identity = '' } = {}) {
  const type = front(card?.type);
  const isLand = /\bLand\b/u.test(type);
  const kind = isLand ? 'land' : /\bCreature\b/u.test(type) ? 'dork' : /\bArtifact\b/u.test(type) ? 'rock'
    : /\b(Instant|Sorcery)\b/u.test(type) ? 'ritual' : 'other';
  const lines = cleanLines(card?.text);
  const direct = new Set();
  const conditional = new Set();
  const notes = [];
  let any = false;
  let manaLines = 0;
  let readLines = 0;
  for (const line of lines) {
    const colon = line.indexOf(':');
    // "Add" inside quotes is a token's ability (a Treasure's reminder text), not this card's.
    const add = /\bAdd\b/u.test(line.replace(/"[^"]*"/gu, ''));
    if (!add || colon < 0 || !/\{T\}|Sacrifice|\{\d+\}|Pay/u.test(line.slice(0, colon))) continue;
    manaLines++;
    const cost = line.slice(0, colon).trim();
    const effect = line.slice(colon + 1);
    const made = new Set([...effect.matchAll(/\{([WUBRGC])\}/gu)].map(m => m[1]));
    if (/any color in your commander['’]s color identity/iu.test(effect)) for (const c of identity) made.add(c);
    else if (/mana of any (one )?color|any combination of colors/iu.test(effect)) { for (const c of COLORS) made.add(c); any = true; }
    if (!made.size) { notes.push(`couldn't read "${line}"`); continue; }
    readLines++;
    const reasons = [];
    if (cost !== '{T}') reasons.push(`costs more than {T} (${cost})`);
    if (/spend this mana only/iu.test(effect)) reasons.push('its mana is restricted');
    if (/activate only|\bif you control\b|\binstead\b/iu.test(effect)) reasons.push('depends on the board');
    if (/for each|equal to|\{X\}/iu.test(effect)) reasons.push('the amount varies');
    for (const c of made) (reasons.length ? conditional : direct).add(c);
    if (reasons.length) notes.push(`${order(made).map(c => `{${c}}`).join('')}: ${reasons.join(', ')}`);
  }
  const fetch = new Set();
  let fetchBasic = false;
  for (const line of lines) {
    const found = /Search your library for (?:an?|up to (?:one|two)|two) (.+?) cards?\b/iu.exec(line);
    if (!found || !/\bland\b|Plains|Island|Swamp|Mountain|Forest/u.test(found[1])) continue;
    for (const [word, color] of Object.entries(BASIC_TYPES)) if (found[1].includes(word)) fetch.add(color);
    if (/basic land/iu.test(found[1])) fetchBasic = true;
  }
  const typed = Object.entries(BASIC_TYPES).filter(([word]) => new RegExp(`\\b${word}\\b`, 'u').test(type)).map(([, c]) => c);
  for (const c of typed) if (!direct.has(c) && !conditional.has(c)) direct.add(c);
  const text = lines.join(' ');
  const entry = !isLand ? null
    : /enters tapped/iu.test(text) ? (/unless|if you don't|you may pay|if you control/iu.test(text) ? 'conditional' : 'tapped') : 'untapped';
  const unread = (manaLines && !readLines) ? notes[0] ?? 'mana ability not read'
    : (isLand && !direct.size && !conditional.size && !fetch.size && !fetchBasic) ? 'no mana ability or land search read' : null;
  return { kind, direct, conditional, fetch, fetchBasic, any, entry, unread, notes };
}

const sum = list => list.reduce((n, entry) => n + entry.count, 0);

/** Deck characteristics: requirements and sources, nothing inferred about when a card "needs" to be cast. */
export function manaDeck(draft, catalog) {
  const identity = cardByName(catalog, draft.commander)?.identity ?? '';
  const main = (draft.cards ?? []).map(entry => ({ ...entry, card: cardByName(catalog, entry.name) }));
  const sources = [];
  const unread = [];
  const unknown = [];
  for (const entry of main) {
    if (!entry.card) { unknown.push({ name: entry.name, count: entry.count }); continue; }
    const s = readSource(entry.card, { identity });
    if (s.unread) unread.push({ name: entry.name, count: entry.count, reason: s.unread });
    const has = s.direct.size || s.conditional.size || s.fetch.size || s.fetchBasic;
    if (has || s.kind === 'land') sources.push({ name: entry.name, count: entry.count, ...s });
  }
  // A fetch can give the colors of the lands it can find in this deck: a "Swamp or Forest" fetch finds Overgrown Tomb.
  const lands = sources.filter(s => s.kind === 'land');
  for (const s of sources) {
    const found = new Set();
    for (const target of lands) {
      if (target === s) continue;
      const card = main.find(e => e.name === target.name)?.card;
      const types = Object.entries(BASIC_TYPES).filter(([word]) => new RegExp(`\\b${word}\\b`, 'u').test(front(card?.type))).map(([, c]) => c);
      const basic = /\bBasic\b/u.test(front(card?.type));
      if (types.some(c => s.fetch.has(c)) || (s.fetchBasic && basic)) for (const c of [...target.direct, ...target.conditional]) found.add(c);
    }
    s.fetched = found;
  }
  const potential = s => new Set([...s.direct, ...s.conditional, ...s.fetched]);
  const colors = {};
  for (const c of SYMBOLS) {
    const landsFor = lands.filter(s => potential(s).has(c));
    colors[c] = {
      potential: sum(landsFor),
      direct: sum(landsFor.filter(s => s.direct.has(c) && !s.any)),
      fetch: sum(landsFor.filter(s => !s.any && !s.direct.has(c) && !s.conditional.has(c) && s.fetched.has(c))),
      any: sum(landsFor.filter(s => s.any)),
      conditionalOnly: sum(landsFor.filter(s => !s.any && !s.direct.has(c) && s.conditional.has(c))),
      unconditional: sum(landsFor.filter(s => s.direct.has(c) && s.entry === 'untapped')),
      tappedOrConditional: sum(landsFor.filter(s => s.entry !== 'untapped')),
      rocks: sum(sources.filter(s => s.kind === 'rock' && potential(s).has(c))),
      dorks: sum(sources.filter(s => s.kind === 'dork' && potential(s).has(c))),
      other: sum(sources.filter(s => s.kind === 'other' && potential(s).has(c))),
    };
  }
  const groups = new Map();
  const note = (key, row, entry) => {
    if (!groups.has(key)) groups.set(key, { ...row, cards: [] });
    groups.get(key).cards.push({ name: entry.name, count: entry.count });
  };
  const spells = [...main, ...(draft.commander ? [{ name: draft.commander, count: 1, commander: true, card: cardByName(catalog, draft.commander) }] : [])]
    .filter(e => e.card && !/\bLand\b/u.test(front(e.card.type)));
  const costs = [];
  for (const entry of spells) {
    const read = readCost(entry.card.cost);
    const mv = Number.isFinite(entry.card.mv) ? entry.card.mv : 0;
    costs.push({ name: entry.name, count: entry.count, commander: Boolean(entry.commander), mv, cost: front(entry.card.cost), read });
    for (const [c, n] of Object.entries(read.pips)) note(`colored ${c} ${n} ${mv}`, { kind: 'colored', symbol: c.repeat(n), color: c, pips: n, mv }, entry);
    if (read.colorless) note(`colorless ${read.colorless} ${mv}`, { kind: 'colorless', symbol: 'C'.repeat(read.colorless), color: 'C', pips: read.colorless, mv }, entry);
    for (const pair of new Set(read.hybrid)) {
      const n = read.hybrid.filter(p => p === pair).length;
      note(`hybrid ${pair} ${n} ${mv}`, { kind: 'hybrid', symbol: `{${pair}}`.repeat(n), color: pair, pips: n, mv }, entry);
    }
    for (const c of new Set(read.phyrexian)) note(`phyrexian ${c} ${mv}`, { kind: 'phyrexian', symbol: `{${c}/P}`, color: c, pips: read.phyrexian.filter(p => p === c).length, mv }, entry);
    for (const c of new Set(read.twobrid)) note(`twobrid ${c} ${mv}`, { kind: 'twobrid', symbol: `{2/${c}}`, color: c, pips: read.twobrid.filter(p => p === c).length, mv }, entry);
  }
  const requirements = [...groups.values()].map(row => {
    const cards = sum(row.cards);
    const what = { colored: row.symbol, colorless: `{C}`.repeat(row.pips), hybrid: row.symbol, phyrexian: `${row.symbol} (or 2 life each)`, twobrid: `${row.symbol} (or 2 generic each)` }[row.kind];
    return { ...row, count: cards, text: `${cards} card${cards === 1 ? '' : 's'} require${cards === 1 ? 's' : ''} ${what} at mana value ${row.mv}` };
  }).sort((a, b) => SYMBOLS.indexOf(a.color[0]) - SYMBOLS.indexOf(b.color[0]) || a.kind.localeCompare(b.kind) || a.mv - b.mv || b.pips - a.pips);
  return {
    identity,
    library: sum(main),
    landCount: sum(main.filter(e => e.card && /\bLand\b/u.test(front(e.card.type)))),
    colors, requirements, costs,
    sources: sources.map(s => ({
      name: s.name, count: s.count, kind: s.kind, any: s.any, entry: s.entry,
      direct: order(s.direct), conditional: order(s.conditional), fetched: order(s.fetched), notes: s.notes,
      potential: order(potential(s)),
    })),
    unread, unknown,
    xCards: sum(costs.filter(c => c.read.x)),
  };
}

// --- Odds ---------------------------------------------------------------------------------------------------------

const logFact = [0];
const lf = n => { for (let i = logFact.length; i <= n; i++) logFact[i] = logFact[i - 1] + Math.log(i); return logFact[n]; };
const logChoose = (n, k) => (k < 0 || k > n ? -Infinity : lf(n) - lf(k) - lf(n - k));

/** P(at least `need` successes in `draws` from `size` cards holding `hits`): the hypergeometric tail. */
export function atLeast(size, hits, draws, need) {
  if (need <= 0) return 1;
  let p = 0;
  for (let k = need; k <= Math.min(hits, draws); k++) p += Math.exp(logChoose(hits, k) + logChoose(size - hits, draws - k) - logChoose(size, draws));
  return Math.min(1, p);
}

/** Whether sources (mask → count) can pay every pip at once, each source paying one pip. */
function payable(pips, groups) {
  const left = groups.map(g => g.count);
  const place = i => {
    if (i === pips.length) return true;
    for (let g = 0; g < groups.length; g++) {
      if (!left[g] || !(groups[g].mask & pips[i])) continue;
      left[g]--;
      if (place(i + 1)) return true;
      left[g]++;
    }
    return false;
  };
  return place(0);
}

const maskOf = symbols => symbols.reduce((m, s) => m | (1 << SYMBOLS.indexOf(s)), 0);

/**
 * P(the sources seen can pay every listed pip at once). A source counts once: a Blood Crypt can pay {B} or {R}, not
 * both, so a {B}{R} card needs two sources. Sources are grouped by which of the needed symbols they make (an exact
 * multivariate hypergeometric over those groups).
 */
export function payProbability({ size, draws, pips, sources }) {
  if (!pips.length) return { p: 1, method: 'exact' };
  const need = pips.map(maskOf);
  const wanted = need.reduce((m, x) => m | x, 0);
  const byMask = new Map();
  for (const s of sources) {
    const mask = maskOf(s.symbols) & wanted;
    if (mask) byMask.set(mask, (byMask.get(mask) ?? 0) + s.count);
  }
  const groups = [...byMask].map(([mask, count]) => ({ mask, count }));
  const useful = groups.reduce((n, g) => n + g.count, 0);
  const rest = size - useful;
  const total = logChoose(size, draws);
  const cap = pips.length;
  const tableSize = groups.reduce((n, g) => n * (Math.min(g.count, draws, cap) + 1), 1) * (draws + 1);
  if (tableSize > EXACT_LIMIT) return { p: simulate({ size, draws, need, groups }), method: 'simulated' };
  // Counts above the number of pips can't help, so each group's count is kept capped: states are (cards used, capped
  // counts), with the number of ways to reach each, summed exactly.
  let states = new Map([['0|', { used: 0, capped: [], ways: 0 }]]);
  for (const group of groups) {
    const next = new Map();
    for (const state of states.values()) {
      for (let k = 0; k <= Math.min(group.count, draws - state.used); k++) {
        const capped = [...state.capped, Math.min(k, cap)];
        const used = state.used + k;
        const key = `${used}|${capped.join(',')}`;
        const ways = state.ways + logChoose(group.count, k);
        const known = next.get(key);
        if (!known) next.set(key, { used, capped, ways });
        else known.ways = Math.max(known.ways, ways) + Math.log1p(Math.exp(-Math.abs(known.ways - ways)));
      }
    }
    states = next;
  }
  const verdict = new Map();
  let p = 0;
  for (const state of states.values()) {
    const key = state.capped.join(',');
    if (!verdict.has(key)) verdict.set(key, payable(need, groups.map((g, i) => ({ mask: g.mask, count: state.capped[i] }))));
    if (verdict.get(key)) p += Math.exp(state.ways + logChoose(rest, draws - state.used) - total);
  }
  return { p: Math.min(1, p), method: 'exact' };
}

// Cards whose sources fall into many groups (a five-color card in a five-color deck) would make the exact table too
// big, so they are estimated by a seeded simulation instead and say so.
const EXACT_LIMIT = 200000;
const TRIALS = 20000;
function simulate({ size, draws, need, groups }) {
  let seed = 0x5eed;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const deck = groups.flatMap((g, i) => Array.from({ length: g.count }, () => i));
  while (deck.length < size) deck.push(-1);
  let hits = 0;
  for (let t = 0; t < TRIALS; t++) {
    const counts = new Array(groups.length).fill(0);
    for (let i = 0; i < draws; i++) {
      const j = i + Math.floor(random() * (size - i));
      [deck[i], deck[j]] = [deck[j], deck[i]];
      if (deck[i] >= 0) counts[deck[i]]++;
    }
    if (payable(need, groups.map((g, i) => ({ mask: g.mask, count: Math.min(counts[i], need.length) })))) hits++;
  }
  return hits / TRIALS;
}

export const DRAW_MODES = {
  modern: { first: 'On the play', second: 'On the draw' },
  commander: { first: 'Two-player, going first (no turn-1 draw)', second: 'With a turn-1 draw (multiplayer, or not going first)' },
};
const seenBy = (turn, mode) => 7 + (turn - 1) + (mode === 'second' ? 1 : 0);
const round = p => Math.round(p * 1000) / 1000;

/**
 * Source availability estimates. For each card: the chance that, by the turn equal to its mana value, the sources seen
 * could pay its colored and {C} pips at once. "lands" counts land sources only; "upper" adds rocks, dorks and other
 * permanents as if each were already on the battlefield, an upper-bound proxy rather than a ramp probability.
 */
export function manaOdds(deck, { format = 'modern' } = {}) {
  const size = deck.library;
  const asSource = s => ({ count: s.count, symbols: s.potential });
  const landSources = deck.sources.filter(s => s.kind === 'land').map(asSource);
  const allSources = deck.sources.filter(s => s.kind !== 'ritual').map(asSource);
  const modes = ['first', 'second'];
  const labels = DRAW_MODES[format === 'commander' ? 'commander' : 'modern'];
  const landDrops = Object.fromEntries(modes.map(mode => [mode, Array.from({ length: 6 }, (_, i) => ({
    turn: i + 1, p: size ? round(atLeast(size, deck.landCount, Math.min(size, seenBy(i + 1, mode)), i + 1)) : 0,
  }))]));
  const memo = new Map();
  const cards = [];
  for (const c of deck.costs) {
    const pips = requiredPips(c.read);
    if (!pips.length || c.mv < 1) continue;
    const key = JSON.stringify([pips, c.mv]);
    if (!memo.has(key)) {
      const odds = {};
      for (const mode of modes) {
        const draws = Math.min(size, seenBy(c.mv, mode));
        const lands = payProbability({ size, draws, pips, sources: landSources });
        const upper = payProbability({ size, draws, pips, sources: allSources });
        odds[mode] = { lands: round(lands.p), upper: round(upper.p), ...((lands.method !== 'exact' || upper.method !== 'exact') && { method: 'simulated' }) };
      }
      memo.set(key, odds);
    }
    cards.push({ name: c.name, count: c.count, commander: c.commander, mv: c.mv, cost: c.cost, needs: pips.map(p => p.join('/')), ...memo.get(key) });
  }
  const colors = {};
  for (const symbol of SYMBOLS) {
    const rows = cards.filter(c => c.needs.some(n => n.split('/').includes(symbol)));
    if (!rows.length) continue;
    const weight = rows.reduce((n, r) => n + r.count, 0);
    colors[symbol] = Object.fromEntries(modes.map(mode => {
      const worst = rows.reduce((a, b) => (b[mode].lands < a[mode].lands ? b : a));
      return [mode, { average: round(rows.reduce((n, r) => n + r[mode].lands * r.count, 0) / weight), worst: { name: worst.name, needs: worst.needs.join(''), mv: worst.mv, p: worst[mode].lands } }];
    }));
  }
  return {
    label: 'Source availability estimates',
    model: MANA_MODEL,
    modes: labels,
    assumptions: [
      `mana_model ${MANA_MODEL}: exact hypergeometric draws from a ${size}-card library (main deck only${format === 'commander' ? ', the commander is not in the library' : ''})`,
      'Opening hand of 7, no mulligans. Front faces only: a spell whose back face is a land counts as a spell.',
      `${labels.first}: 7 + (turn − 1) cards seen by a turn. ${labels.second}: one more.`,
      'A card is checked on the turn equal to its mana value. That is a convention, not the turn it must be cast.',
      'Only colored and {C} pips are checked. Generic mana, X, {2/W} and Phyrexian pips are not.',
      'Each source pays one pip: a dual land counts for either color, never both at once.',
      'Lands that enter tapped or conditionally, and fetchlands, count as available. This is availability, not castability.',
      `Exact unless a card is marked simulated: one whose sources fall into too many groups is estimated from ${TRIALS} seeded shuffles.`,
      'The upper line adds rocks, dorks and other mana permanents as if already in play: an upper-bound proxy, not a ramp probability.',
    ],
    landDrops, cards, colors,
  };
}

/** Deck and Odds together, the part Steve and Brad both see. */
export function manaAnalysis(draft, catalog, { format = 'modern' } = {}) {
  const deck = manaDeck(draft, catalog);
  return { model: MANA_MODEL, deck, odds: manaOdds(deck, { format }) };
}

const pct = p => `${Math.round(p * 100)}%`;

/** The compact form for Steve's Brew prompt: Deck characteristics and Odds estimates, nothing from the harness. */
export function manaBrief(mana) {
  const { deck, odds } = mana;
  const used = SYMBOLS.filter(c => deck.colors[c].potential > deck.colors[c].any || deck.requirements.some(r => r.color.includes(c)));
  return {
    mana_model: mana.model,
    sources: used.map(c => {
      const s = deck.colors[c];
      return `${c}: ${s.potential} potential land sources (${s.direct} direct, ${s.fetch} by fetch, ${s.any} any-color, ${s.conditionalOnly} conditional only; ${s.unconditional} untapped and unconditional)${s.rocks ? `, ${s.rocks} rocks` : ''}${s.dorks ? `, ${s.dorks} dorks` : ''}`;
    }),
    requirements: deck.requirements.map(r => r.text),
    ...(deck.unread.length && { unread: deck.unread.map(u => `${u.name}: ${u.reason}`) }),
    estimates: {
      label: odds.label,
      landDrops: Object.fromEntries(Object.entries(odds.landDrops).map(([mode, rows]) => [odds.modes[mode], rows.map(r => `T${r.turn} ${pct(r.p)}`).join(', ')])),
      byColor: Object.entries(odds.colors).map(([c, m]) => `${c}: ${Object.entries(m).map(([mode, v]) => `${odds.modes[mode]} average ${pct(v.average)}, lowest ${v.worst.name} (${v.worst.needs} at mana value ${v.worst.mv}) ${pct(v.worst.p)}`).join('; ')}`),
      assumptions: odds.assumptions,
    },
  };
}
