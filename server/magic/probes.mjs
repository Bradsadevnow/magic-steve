// Playtest probes (Workshop 10, 2026-12-20): deck-agnostic measurements read from one game's records.
// A probe never knows a deck. A playtest question names cards, and the probes measure those cards in every game the
// deck played. New decks add questions, not code.
//
// Every value says how good its evidence is (Brad, 2026-12-20), so an estimate never reaches Steve as a fact:
//   observed   - a recorded game event (a cast, a draw, a land drop, a decision);
//   last_seen  - read from the last recorded board snapshot (hand size before a cast, lands at the end of a turn);
//   estimated  - worked out from the record (mana available counts lands and permanents whose text says "Add");
//   unresolved - the record can't tell (a card cast without being seen in hand: library top, exile or graveyard);
//   link       - decisions to read, for questions that need judgment.
// Opportunity (Brad, 2026-12-20): raw counts mislead, so a card's numbers say how often it was drawn, how often it was
// affordable, and what Steve cast instead on the turns he could have cast it.
// Turns are Steve's own turns: 1 is his first turn, 0 is before it (the opening hand). Ownership comes from the
// BEGIN_TURN events, since a snapshot's active player can name either player within one turn.
import fs from 'node:fs';
import path from 'node:path';

export const QUALITY = {
  observed: 'recorded event',
  last_seen: 'last recorded snapshot',
  estimated: 'estimate',
  unresolved: 'the record can\'t tell',
  link: 'decisions to read',
};

export const key = name => String(name ?? '').split(' // ')[0].trim().toLowerCase();
export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
};

const MANA_LINE = /\{T\}(?:,[^:]*)?:\s*Add\s+((?:\{[^}]+\}\s*)+)/iu;
/** Mana one permanent can make, estimated: a land 1, anything else whose text says "{T}: Add" its symbols. */
export function manaFrom(card) {
  if ((card.card_types ?? []).includes('Land') || card.is_land) return 1;
  for (const line of card.rules ?? []) {
    const found = MANA_LINE.exec(line);
    if (found) return Math.max(1, (found[1].match(/\{[^}]+\}/gu) ?? []).length);
  }
  return 0;
}

const isLand = card => (card.card_types ?? []).includes('Land') || Boolean(card.is_land);
const cache = new Map();

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim()); } catch { return []; }
}

/**
 * One game's records, read once into what the probes need. Cached per folder and the observation file's size and time.
 * Returns null when the game has no structured events (very early stops).
 */
export function readGame(folder) {
  const file = path.join(folder, 'observations.jsonl');
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  const id = `${folder}|${stat.size}|${stat.mtimeMs}`;
  if (cache.has(id)) return cache.get(id);
  const game = parseGame(readLines(file).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean),
    readLines(path.join(folder, 'decisions.jsonl')), readResult(folder));
  cache.set(id, game);
  if (cache.size > 120) cache.delete(cache.keys().next().value);
  return game;
}

function readResult(folder) {
  try { return JSON.parse(fs.readFileSync(path.join(folder, 'result.json'), 'utf8')); } catch { return {}; }
}

/** The parsing, apart from the file system, so tests can hand it records directly. */
export function parseGame(observations, decisionLines = [], result = {}) {
  let you = null;
  let k = 0;
  let hisTurn = null;
  let hisActive = false;
  let seat = null;
  let events = 0;
  const turns = [];            // per own turn: hand names, end-of-turn lands and mana, life after the round, casts
  const turnOf = n => (turns[n] ??= { hand: new Set(), lands: null, mana: null, life: null, oppLife: null, casts: [], landDrops: 0 });
  const firstInHand = new Map();
  const drawn = new Map();
  const lastZone = new Map();
  const onField = new Set();
  const left = new Map();
  const casts = [];
  const activations = new Map();
  const uses = [];
  const seenInHand = new Set();
  const used = new Set();
  const named = new Map();
  let opening = null;
  const handSizeSeen = new Map();
  let lastHand = null;
  let lastBoard = null;
  const pendingAfter = [];
  const pendingDraws = [];

  for (const observation of observations) {
    const board = Array.isArray(observation.board) ? observation.board : [];
    const me = board.find(player => player?.is_you);
    if (me) you ??= me.name;
    for (const event of observation.events ?? []) {
      events++;
      const mine = event.player === (you ?? 'Steve');
      // A snapshot's "turn" counts rounds while events count turns, so his turn is tracked from BEGIN_TURN alone.
      if (event.type === 'BEGIN_TURN' && seat === null && (event.active_player ?? event.player) === (you ?? 'Steve')) seat = event.turn === 1 ? 'first' : 'second';
      if (event.type === 'BEGIN_TURN') { hisActive = (event.active_player ?? event.player) === (you ?? 'Steve'); if (hisActive) { k++; hisTurn = event.turn; turnOf(k); } }
      if (!event.card) {
        if (event.type === 'DREW_CARD' && mine) for (const p of pendingDraws) if (p.turn === event.turn) p.cast.drawnAfter.v++;
        continue;
      }
      const name = key(event.card);
      named.set(name, event.card);
      if (event.type === 'DREW_CARD' && mine) {
        for (const p of pendingDraws) if (p.turn === event.turn) p.cast.drawnAfter.v++;
        if (k >= 1 && !drawn.has(name)) drawn.set(name, k);
      }
      if (event.type === 'LAND_PLAYED' && mine) { used.add(name); if (k) turnOf(k).landDrops++; }
      if (event.type === 'SPELL_CAST' && mine) {
        used.add(name);
        const zone = lastZone.get(name);
        // From hand: his hand size when the card was last seen in it (the card included). Otherwise his last hand size.
        const handBefore = zone === 'hand' ? handSizeSeen.get(name) : lastHand;
        const cast = {
          card: event.card, k, turn: event.turn,
          from: zone === 'hand' || zone === 'command' ? { v: zone, q: 'last_seen' } : { v: null, q: 'unresolved' },
          handBefore: { v: handBefore ?? null, q: 'last_seen' },
          mana: { v: lastBoard ? lastBoard.mana : null, q: 'estimated' },
          drawnAfter: { v: 0, q: 'observed' },
          board: lastBoard ? { mine: lastBoard.mine, theirs: lastBoard.theirs } : null,
        };
        casts.push(cast);
        if (k && event.turn === hisTurn) turnOf(k).casts.push(event.card);
        pendingDraws.push({ turn: event.turn, cast });
        if (lastBoard) pendingAfter.push({ name, kind: 'cast', k, before: lastBoard });
      }
      if (event.type === 'ACTIVATED_ABILITY' && mine) {
        used.add(name);
        activations.set(name, (activations.get(name) ?? 0) + 1);
        if (lastBoard) pendingAfter.push({ name, kind: 'activation', k, before: lastBoard });
      }
      if (['DESTROYED_PERMANENT', 'SACRIFICED_PERMANENT'].includes(event.type) && mine && !left.has(name) && onField.has(name)) {
        left.set(name, { k, how: event.type === 'DESTROYED_PERMANENT' ? 'destroyed' : 'sacrificed', q: 'observed' });
      }
    }
    if (!me) continue;
    // Snapshot state, after its events.
    const hand = (me.hand ?? []).map(card => key(card.name));
    lastHand = me.hand_size ?? hand.length;
    for (const card of me.hand ?? []) named.set(key(card.name), card.name);
    for (const name of hand) {
      seenInHand.add(name);
      lastZone.set(name, 'hand');
      handSizeSeen.set(name, me.hand_size ?? hand.length);
      if (!firstInHand.has(name)) firstInHand.set(name, k);
    }
    for (const card of me.command_zone ?? []) if (card?.name) lastZone.set(key(card.name), 'command');
    for (const card of me.graveyard ?? []) if (card?.name) lastZone.set(key(card.name), 'graveyard');
    if (k === 1 && opening === null) opening = new Set(hand);
    if (k && hisActive) for (const name of hand) turnOf(k).hand.add(name);
    if (Array.isArray(me.battlefield)) {
      const field = new Set(me.battlefield.map(card => key(card.name)));
      for (const card of me.battlefield) { lastZone.set(key(card.name), 'battlefield'); named.set(key(card.name), card.name); }
      for (const name of onField) if (!field.has(name) && !left.has(name)) left.set(name, { k, how: null, q: 'last_seen' });
      for (const name of field) onField.add(name);
      const mana = me.battlefield.reduce((sum, card) => sum + manaFrom(card), 0);
      const theirs = board.filter(player => !player.is_you).reduce((sum, player) => sum + (player.battlefield?.length ?? 0), 0);
      lastBoard = { mine: me.battlefield.length, theirs, mana };
      if (k) {
        const t = turnOf(k);
        // His hand as last seen on his turn (dashboard, 2026-12-20). Hand cards carry no type line, so the dashboard
        // counts its lands from the deck's own card data.
        if (hisActive) { t.lands = me.battlefield.filter(isLand).length; t.mana = mana; t.handNow = (me.hand ?? []).map(card => key(card.name)); }
        t.life = me.life ?? t.life;
        t.oppLife = board.filter(player => !player.is_you).map(player => player.life).filter(Number.isFinite);
      }
      if (!(observation.stack ?? []).length) {
        for (const p of pendingAfter.splice(0)) uses.push({ ...p, after: { mine: lastBoard.mine, theirs: lastBoard.theirs } });
      }
    }
  }
  const mulligans = decisionLines.filter(line => line.includes('Mulligan')).map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(d => d && /^Mulligan/u.test(d.message ?? '')).filter(d => {
      try { return JSON.parse(d.attempts?.at(-1)?.raw ?? '{}').choice === 'yes'; } catch { return false; }
    }).length;
  // A light index of decisions (number, turn, message, choice names), for the judgment links.
  const decisions = decisionLines.map(line => {
    const n = /"n":\s*(\d+)/u.exec(line)?.[1];
    const turn = /"turn":\s*(\d+)/u.exec(line)?.[1];
    const message = /"message":\s*"((?:[^"\\]|\\.)*)"/u.exec(line)?.[1] ?? '';
    const choices = line.slice(0, 20000).match(/"name":\s*"((?:[^"\\]|\\.)*)"/gu)?.map(m => key(/"name":\s*"(.*)"/u.exec(m)[1])) ?? [];
    return n ? { n: Number(n), turn: Number(turn), message: message.slice(0, 160), names: new Set(choices) } : null;
  }).filter(Boolean);
  return { you, seat, events, turns: k, perTurn: turns, opening: opening ?? new Set(), firstInHand, drawn, casts, activations, uses, left,
    seenInHand, used, named, mulligans, decisions, winner: result.winner ?? null, onField };

}

// ── The probes ───────────────────────────────────────────────────────────────────────────────────────────────────
// Each measures one game and returns fields of { v, q }; summarize() folds the games together.

const firstCast = (game, name) => game.casts.find(cast => key(cast.card) === name) ?? null;
function drawnTurn(game, name) {
  if (game.opening.has(name)) return { v: 0, q: 'last_seen' };
  if (game.drawn.has(name)) return { v: game.drawn.get(name), q: 'observed' };
  if (game.firstInHand.has(name)) return { v: game.firstInHand.get(name), q: 'last_seen' };
  return { v: null, q: 'last_seen' };
}

export const PROBES = {
  card_timeline: {
    label: 'Card timeline', card: true,
    about: 'when the card was drawn, cast and left the battlefield, and how often it was activated',
    measure(game, name) {
      const cast = firstCast(game, name);
      const gone = game.left.get(name);
      return {
        drawn: drawnTurn(game, name),
        cast: { v: cast ? cast.k : null, q: 'observed' },
        casts: { v: game.casts.filter(c => key(c.card) === name).length, q: 'observed' },
        left: { v: cast && gone ? gone.k : null, q: gone?.q ?? 'last_seen' },
        how_left: { v: cast && gone ? (gone.how ?? 'left (how not recorded)') : null, q: gone?.q ?? 'last_seen' },
        activations: { v: game.activations.get(name) ?? 0, q: 'observed' },
      };
    },
  },
  opportunity: {
    label: 'Opportunity', card: true,
    about: 'how often the card was drawn, affordable, and passed over for another play',
    measure(game, name, { mv }) {
      const cast = firstCast(game, name);
      const cost = mv(name);
      const inHand = [];
      for (let k = 1; k <= game.turns; k++) {
        const turn = game.perTurn[k];
        if (!turn?.hand.has(name)) continue;
        if (cast && k > cast.k) break;
        inHand.push(k);
      }
      const affordable = cost == null ? [] : inHand.filter(k => (game.perTurn[k].mana ?? 0) >= cost);
      const waited = affordable.filter(k => !cast || k < cast.k);
      return {
        drawn: { v: game.seenInHand.has(name) || Boolean(cast), q: game.drawn.has(name) ? 'observed' : 'last_seen' },
        turns_in_hand: { v: inHand.length, q: 'last_seen' },
        affordable: { v: cost == null ? null : affordable.length > 0, q: cost == null ? 'unresolved' : 'estimated' },
        cast: { v: Boolean(cast), q: 'observed' },
        waited: { v: cost == null ? null : waited.length, q: cost == null ? 'unresolved' : 'estimated' },
        instead: { v: waited.flatMap(k => game.perTurn[k].casts.filter(card => key(card) !== name)), q: 'observed' },
      };
    },
  },
  at_cast: {
    label: 'At cast', card: true,
    about: 'hand size, mana and boards when the card was first cast, and cards drawn after it that turn',
    measure(game, name) {
      const cast = firstCast(game, name);
      return {
        hand_before: cast?.handBefore ?? { v: null, q: 'last_seen' },
        mana: cast?.mana ?? { v: null, q: 'estimated' },
        drawn_after: cast?.drawnAfter ?? { v: null, q: 'observed' },
        my_board: { v: cast?.board?.mine ?? null, q: 'last_seen' },
        their_board: { v: cast?.board?.theirs ?? null, q: 'last_seen' },
      };
    },
  },
  cast_from: {
    label: 'Cast from', card: true,
    about: 'where each cast came from: hand, command zone, or somewhere the record can\'t tell',
    measure(game, name) {
      const all = game.casts.filter(cast => key(cast.card) === name);
      return {
        from_hand: { v: all.filter(c => c.from.v === 'hand').length, q: 'last_seen' },
        from_command: { v: all.filter(c => c.from.v === 'command').length, q: 'last_seen' },
        not_seen: { v: all.filter(c => c.from.v == null).length, q: 'unresolved' },
      };
    },
  },
  board_delta: {
    label: 'Board change', card: true,
    about: 'permanents on each side before and after the card resolved or was activated',
    measure(game, name) {
      const all = game.uses.filter(use => use.name === name);
      const change = side => (all.length ? Math.round((all.reduce((sum, u) => sum + u.after[side] - u.before[side], 0) / all.length) * 10) / 10 : null);
      return {
        uses: { v: all.length, q: 'observed' },
        mine_change: { v: change('mine'), q: 'last_seen' },
        their_change: { v: change('theirs'), q: 'last_seen' },
      };
    },
  },
  decisions_with: {
    label: 'Decisions to read', card: true,
    about: 'the decisions where the card was a choice or named, for questions that need judgment',
    measure(game, name, { label }) {
      const found = game.decisions.filter(d => d.names.has(name) || d.message.toLowerCase().includes(name)).slice(0, 12);
      return { decisions: { v: found.map(d => ({ n: d.n, message: d.message })), q: 'link', label } };
    },
  },
  mana_curve: {
    label: 'Mana curve', card: false, default: true,
    about: 'lands and estimated mana by his turn, and turns without a land drop',
    measure(game) {
      const upTo = 10;
      const by = field => Array.from({ length: Math.min(upTo, game.turns) }, (_, i) => game.perTurn[i + 1]?.[field] ?? null);
      const mana = by('mana');
      return {
        lands: { v: by('lands'), q: 'last_seen' },
        mana: { v: mana, q: 'estimated' },
        no_land_drop: { v: Array.from({ length: Math.min(6, game.turns) }, (_, i) => game.perTurn[i + 1]?.landDrops ?? 0).filter(n => !n).length, q: 'observed' },
        six_mana_turn: { v: (mana.findIndex(m => m >= 6) + 1) || null, q: 'estimated' },
      };
    },
  },
  life_by_turn: {
    label: 'Life by turn', card: false, default: true,
    about: 'Steve\'s life after each of his turns',
    measure(game) {
      return { life: { v: Array.from({ length: Math.min(10, game.turns) }, (_, i) => game.perTurn[i + 1]?.life ?? null), q: 'last_seen' } };
    },
  },
  commander_cast: {
    label: 'Commander', card: false, default: true,
    about: 'the commander\'s first cast turn and how often it was cast',
    measure(game, _name, { commander }) {
      if (!commander) return {};
      const name = key(commander);
      const all = game.casts.filter(cast => key(cast.card) === name);
      return { first_cast: { v: all[0]?.k ?? null, q: 'observed' }, casts: { v: all.length, q: 'observed' } };
    },
  },
  mulligans: {
    label: 'Mulligans', card: false, default: true,
    about: 'mulligans taken',
    measure(game) { return { taken: { v: game.mulligans, q: 'observed' } }; },
  },
  game_length: {
    label: 'Game length', card: false, default: true,
    about: 'his turns, and who won',
    measure(game) { return { turns: { v: game.turns, q: 'observed' }, won: { v: game.winner ? game.winner === 'steve' : null, q: 'observed' } }; },
  },
  dead_cards: {
    label: 'Stuck in hand', card: false, default: true,
    about: 'cards seen in his hand that he never cast or played',
    measure(game) {
      return { cards: { v: [...game.seenInHand].filter(name => !game.used.has(name)).map(name => game.named.get(name) ?? name), q: 'last_seen' } };
    },
  },
};
export const DEFAULT_PROBES = Object.entries(PROBES).filter(([, probe]) => probe.default).map(([id]) => id);

/** One probe over one game: its fields, or null when the game has no events. */
export function measure(game, probe, card, ctx = {}) {
  if (!game || !game.events) return null;
  const def = PROBES[probe];
  if (!def) return null;
  return def.measure(game, card ? key(card) : null, { mv: () => null, ...ctx, label: card });
}

/**
 * Several games' values of one probe folded into one line per field. A field's quality is the weakest seen.
 * numbers: median and range over the games that had a value; true/false: how many of how many; turn lists: the
 * median at each turn; name lists: the most frequent names; links: the decisions, by game.
 */
export function summarize(rows) {
  const fields = new Map();
  for (const { game, values } of rows) {
    for (const [field, value] of Object.entries(values ?? {})) {
      const entry = fields.get(field) ?? { values: [], q: value.q, games: rows.length };
      entry.values.push({ game, v: value.v });
      if (rank(value.q) > rank(entry.q)) entry.q = value.q;
      fields.set(field, entry);
    }
  }
  const out = {};
  for (const [field, { values, q, games }] of fields) {
    const present = values.filter(x => x.v != null);
    const sample = present[0]?.v;
    if (q === 'link') {
      out[field] = { q, kind: 'links', games, links: present.flatMap(x => x.v.map(d => ({ game: x.game, ...d }))) };
    } else if (typeof sample === 'boolean') {
      out[field] = { q, kind: 'count', games, yes: present.filter(x => x.v).length, of: present.length };
    } else if (typeof sample === 'number') {
      const nums = present.map(x => x.v);
      out[field] = { q, kind: 'number', games, n: nums.length, median: median(nums), min: Math.min(...nums), max: Math.max(...nums) };
    } else if (Array.isArray(sample) && present.some(x => x.v.some(n => typeof n === 'number'))) {
      const length = Math.max(...present.map(x => x.v.length));
      out[field] = { q, kind: 'curve', games, n: present.length, curve: Array.from({ length }, (_, i) => median(present.map(x => x.v[i]).filter(Number.isFinite))) };
    } else if (Array.isArray(sample) || !present.length) {
      const counts = new Map();
      for (const x of present) for (const name of new Set(x.v)) counts.set(name, (counts.get(name) ?? 0) + 1);
      out[field] = { q, kind: 'names', games, n: present.length, top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8) };
    }
  }
  return out;
}
const rank = q => ['observed', 'last_seen', 'link', 'estimated', 'unresolved'].indexOf(q);

/** A summary field as one plain phrase, with its evidence quality named when it isn't a recorded event. */
export function phrase(field, s) {
  const tag = s.q === 'observed' || s.q === 'link' ? '' : ` [${QUALITY[s.q]}]`;
  if (s.kind === 'count') return `${field}: ${s.yes} of ${s.of} games${tag}`;
  if (s.kind === 'number') return s.n ? `${field}: median ${s.median}${s.min !== s.max ? ` (${s.min}–${s.max})` : ''} in ${s.n} of ${s.games} games${tag}` : `${field}: no value in ${s.games} games${tag}`;
  if (s.kind === 'curve') return `${field} by his turn: ${s.curve.map(v => v ?? '–').join(', ')} (median of ${s.n})${tag}`;
  if (s.kind === 'names') return `${field}: ${s.top.length ? s.top.map(([name, n]) => `${name} ×${n}`).join(', ') : 'none'}${tag}`;
  if (s.kind === 'links') return `${field}: ${s.links.length} decision${s.links.length === 1 ? '' : 's'} to read`;
  return field;
}
