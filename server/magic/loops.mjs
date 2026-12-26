// Environment 98 (Brad's design, 2026-12-26): loop accounting. What one lap of a repeated ability really costs and gives.
//
//   Lap          from choosing an ability until he could choose it again with the same things waiting on the stack.
//   Productive   something that matters moved: their life, the board, counters something uses, his objective.
//   Draining     two laps in a row cost something and moved nothing he can use. Back to the planner.
//   Unclear      the laps' effect can't be read from what the game shows. He gets the numbers and is never stopped.
//
// Brad's rules: activity isn't productivity (a counter or a storm count matters only if something in reach uses it);
// everything is worked out again from the board at every prompt, so a piece that leaves ends the claim; and a combo piece
// is protected by one question, never by a ban. Game 2026-12-26_01-03-23: Steve paid 15 life to Warren Soultrader for
// nothing, after sacrificing the Marionette Apprentice that made the same loop win.
import { cardByName, loadCatalog } from './catalog.mjs';
import { permanentCounters, zoneCount } from './plans.mjs';

const known = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };
const plain = text => String(text ?? '').replace(/<[^>]+>/gu, '').replace(/&mdash;/gu, '—').replace(/&bull;?/gu, '•').replace(/\([^()]*\)/gu, '').replace(/\s+/gu, ' ').trim();
const rulesOf = c => (c?.rules?.length ? c.rules : String(known(c?.name)?.text ?? '').split('\n')).map(plain).filter(Boolean);
const typed = (c, type) => (c?.card_types ?? []).some(t => String(t).toLowerCase() === type) || (!c?.card_types && new RegExp(`\\b${type}\\b`, 'iu').test(String(known(c?.name)?.type ?? '')));
const isLand = c => Boolean(c?.is_land) || typed(c, 'land');
const isToken = c => Boolean(c?.token) || / Token$/u.test(String(c?.name ?? ''));
const mine = p => (p?.board ?? []).find(s => s?.is_you) ?? null;
const foes = p => (p?.board ?? []).filter(s => s && !s.is_you && !s.eliminated);
const isPriority = p => p?.action_type === 'GAME_SELECT' && !/^select (?:attackers|blockers)/iu.test(String(p.message ?? ''));
const turnKey = p => /^T\d+/u.exec(String(p?.context ?? ''))?.[0] + '|' + (/\(([^()]*)\)/u.exec(String(p?.context ?? ''))?.[1] ?? '');
const idOf = c => String(c?.id ?? c?.index);
const picked = (p, choice) => (p?.choices ?? []).find(c => idOf(c) === String(choice)) ?? null;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const itemName = s => String(s?.source_card ?? s?.name ?? '');

// ---- one ability, by its text ----------------------------------------------------------------------------------------

/** The activated ability's whole line, from the shortened one a choice shows. null when he could mean several. */
function abilityOf(p, choice) {
  const card = (mine(p)?.battlefield ?? []).find(c => idOf(c) === idOf(choice));
  const shown = choice?.playable_abilities ?? [];
  if (shown.length !== 1) return null;
  const start = plain(String(shown[0]).replace(/<i>.*$/u, '').replace(/(?:\.\.\.|…)$/u, '')).replace(/\($/u, '').trim();
  return rulesOf(card ?? choice).find(r => r.startsWith(start)) ?? start;
}

/** One loop per ability; an ability that only changes its own permanent is a different one on each copy. */
const keyOf = (name, id, text) => `${name}${text && /^Crew \d|\{this\}|\bthis (?:creature|vehicle|artifact|land|permanent)\b/iu.test(text.replace(/^[^:]*:/u, '').replaceAll(name, '{this}')) ? `#${id}` : ''}|${text ?? '?'}`;
const CHOOSING = /^Choose spell or ability to play\b/iu;

// Effects that show on the board he is sent. Anything else (scry, prevention, "can't", keywords until end of turn) may
// do something he can't be shown, so laps with it are never called draining.
const VISIBLE = /\b(?:create|add|becomes?|draws?|counters?|untap|tap|gains? \d+ life|loses? \d+ life|mills?|return|destroy|exile|crew|sacrifice|put)\b/iu;
const HIDDEN = /\b(?:scry|surveil|look at|reveal|search|shuffle|prevent|regenerate|can't|protection|hexproof|indestructible|copy|next|damage|name|goad|phase|redirect|control of|gains? (?!\d+ life)[a-z]|have [a-z]|may play|may cast|skip|end the|extra|emblem|monarch|initiative|venture|the ring)\b/iu;
const readable = text => {
  const effect = /^[^"“]*?:\s/u.test(text) ? text.slice(text.indexOf(':') + 1) : text;
  return VISIBLE.test(effect) && !HIDDEN.test(effect);
};

// ---- what is in reach, and what it uses ------------------------------------------------------------------------------

const FROM_GRAVEYARD = /\b(?:flashback|escape|unearth|disturb|jump-start|retrace|aftermath|embalm|eternalize|encore)\b|\bcast (?:this card|\{this\}|this spell) from your graveyard\b/iu;

/** The cards he can reach now: in play, in hand, his commander, and what his graveyard lets him cast. */
export function inReach(p) {
  const seat = mine(p);
  if (!seat) return [];
  return [...(seat.battlefield ?? []), ...(seat.hand ?? []), ...(seat.command_zone ?? []),
    ...(seat.graveyard ?? []).filter(c => rulesOf(c).some(r => FROM_GRAVEYARD.test(r)))].filter(c => c?.name);
}
const unread = c => !rulesOf(c).length && !isToken(c) && !isLand(c) && !known(c.name);

// What a lap does that isn't itself a result. A payoff must scale with it: "if a creature died this turn" is satisfied
// after one, so more laps don't feed it.
const SCALES = /\b(?:for each|number of|equal to|less to cast for each|where X is|total)\b/iu;
const ACTIVITY = {
  spells: { label: 'spells cast this turn', uses: r => /^storm\b/iu.test(r) || (SCALES.test(r) && /\bspells?\b[^.]*\b(?:cast|this turn)\b/iu.test(r)) },
  deaths: { label: 'creatures that died this turn', uses: r => SCALES.test(r) && /\bdied this turn\b/iu.test(r) },
  sacrificed: { label: 'permanents sacrificed this turn', uses: r => SCALES.test(r) && /\bsacrificed\b[^.]*\bthis turn\b/iu.test(r) },
  graveyard: { label: 'cards in your graveyard', uses: r => /\b(?:delve|threshold|delirium|undergrowth|escape)\b/iu.test(r) || (SCALES.test(r) && /\bin your graveyard\b/iu.test(r)) },
};
const counterUsed = (kind, reach) => {
  if (/^(?:[+-]\d+\/[+-]\d+|loyalty)$/u.test(kind)) return ['itself'];
  if (/^energy$/iu.test(kind)) return reach.filter(c => rulesOf(c).some(r => /\bpay\b[^.]*\{E\}/iu.test(r))).map(c => c.name);
  const word = new RegExp(`\\b${kind.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} counters?\\b`, 'iu');
  // Putting them on is not using them.
  return reach.filter(c => rulesOf(c).some(r => word.test(r.replace(new RegExp(`\\b(?:puts?|gets?|gains?|with|enters with) (?:an?|one|two|three|four|five|\\d+|X|another|that many) (?:additional )?${kind} counters?(?: on [^.,:]*)?`, 'giu'), '')))).map(c => c.name);
};

/** What a payoff would need: { active: [names], library: [names] } for one activity. */
function payoffs(p, name, reach) {
  const uses = ACTIVITY[name].uses;
  // A "this turn" count behind {T} is no use once that permanent is tapped.
  const active = [...new Set(reach.filter(c => rulesOf(c).some(r => uses(r) && !(c.tapped && /^[^:]*\{T\}[^:]*:/u.test(r)))).map(c => c.name))];
  const library = active.length ? [] : (p.deck_names ?? []).filter(n => rulesOf({ name: n }).some(uses));
  return { active, library };
}

// ---- the state, as numbers that can be compared ----------------------------------------------------------------------

function snapshot(p, ledger = null) {
  const seat = mine(p);
  if (!seat || !foes(p).length) return null;
  const s = {};
  const add = (k, n) => { s[k] = (s[k] ?? 0) + n; };
  add('life', Number(seat.life ?? 0));
  add('hand', seat.hand?.length ?? seat.hand_size ?? 0);
  add('library', Number(seat.library_size ?? 0));
  add('graveyard', seat.graveyard?.length ?? 0);
  for (const n of Object.values(seat.mana_pool ?? {})) if (Number(n)) add('mana', Number(n));
  for (const [k, n] of Object.entries(seat.counters ?? {})) add(`counter:you:${k}`, Number(n) || 0);
  for (const c of seat.battlefield ?? []) {
    add(`have:${c.name}`, 1);
    if (!c.tapped) add(`ready:${c.name}`, 1);
    if (typed(c, 'creature')) { add(`creature:${c.name}`, 1); add(`size:${c.name}`, (Number(c.power) || 0) + (Number(c.toughness) || 0)); }
    for (const [k, n] of Object.entries(c.counters ?? {})) add(`counter:${c.name}:${k}`, Number(n) || 0);
  }
  for (const f of foes(p)) {
    add(`their life:${f.name}`, Number(f.life ?? 0));
    add('their library', Number(f.library_size ?? 0));
    add('their hand', f.hand?.length ?? f.hand_size ?? 0);
    add('their permanents', (f.battlefield ?? []).length);
    for (const [k, n] of Object.entries(f.counters ?? {})) add(`their counter:${k}`, Number(n) || 0);
    for (const c of f.battlefield ?? []) for (const [k, n] of Object.entries(c.counters ?? {})) if (/^-\d+\/-\d+$/u.test(k)) add('their shrink', Number(n) || 0);
  }
  for (const [i, e] of (ledger?.entries ?? []).filter(x => x.type === 'objective' && x.status === 'active').entries()) {
    for (const rule of e.versions?.at(-1)?.criteria ?? []) {
      let got = null;
      try { got = rule.kind === 'zone_count' ? zoneCount(rule, p.board)?.count : rule.kind === 'counters' ? permanentCounters(rule, p.board)?.count : null; } catch { /* unreadable: no claim */ }
      if (got == null) continue;
      const goal = rule.max ?? rule.min;
      if (goal != null) add(`goal:${e.id ?? i}`, -Math.max(0, rule.max != null ? got - goal : goal - got));
    }
  }
  return s;
}
const change = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, (b[k] ?? 0) - (a[k] ?? 0)]).filter(([, n]) => n));
const waiting = p => JSON.stringify((p.stack ?? []).map(s => `${s.owner}|${itemName(s)}|${s.ability_text ? '*' : ''}`).sort());

/** A change split into gains he can use, resources, plain costs, and activity nothing uses. */
export function weigh(p, diff, acts = {}) {
  const reach = inReach(p);
  const gains = [], resources = [], costs = [], idle = [], library = [];
  for (const [k, n] of Object.entries(diff)) {
    const [kind, name, counter] = k.split(':');
    const by = Math.abs(n);
    if (kind === 'their life') (n < 0 ? gains : costs).push(`${name} ${n < 0 ? 'loses' : 'gains'} ${by} life`);
    else if (['their library', 'their permanents', 'their hand'].includes(kind)) { if (n < 0) gains.push(`their ${kind.slice(6)} down ${by}`); }
    else if (kind === 'their counter' || kind === 'their shrink') { if (n > 0) gains.push(`${by} more ${name ?? '-1/-1'} counters on them`); }
    else if (kind === 'goal') { if (n > 0) gains.push(`${name} is ${by} closer`); }
    else if (kind === 'counter') {
      if (n < 0) { costs.push(`${plural(by, `${counter} counter`)} spent from ${name}`); continue; }
      const users = counterUsed(counter, reach);
      (users.length ? gains : idle).push(`${plural(by, `${counter} counter`)} on ${name}`);
    } else if (kind === 'size') {
      if (!diff[`creature:${name}`] && n > 0) gains.push(`${name} is ${by} bigger`);
    } else if (kind === 'creature') { if (!diff[`have:${name}`] && n > 0) gains.push(`${name} is a creature`); }
    else if (kind === 'have') (n > 0 ? resources : costs).push(`${n > 0 ? 'you gain' : 'you lose'} ${by} ${name}`);
    else if (kind === 'ready') { if (!diff[`have:${name}`]) (n > 0 ? resources : costs).push(`${by} ${name} ${n > 0 ? 'untapped' : 'tapped'}`); }
    else if (kind === 'life') (n > 0 ? gains : costs).push(`you ${n > 0 ? 'gain' : 'lose'} ${by} life`);
    else if (kind === 'hand') (n > 0 ? resources : costs).push(`${by} ${n > 0 ? 'more' : 'fewer'} ${by === 1 ? 'card' : 'cards'} in hand`);
    else if (kind === 'mana') (n > 0 ? resources : costs).push(`${by} mana ${n > 0 ? 'more' : 'less'}`);
    else if (kind === 'library' && n < 0) costs.push(`${plural(by, 'card')} off your library`);
    else if (kind === 'graveyard' && n > 0) acts = { ...acts, graveyard: n };
  }
  for (const [name, n] of Object.entries(acts)) {
    if (!(n > 0) || !ACTIVITY[name]) continue;
    const pay = payoffs(p, name, reach);
    if (pay.active.length) gains.push(`${ACTIVITY[name].label} up ${n}, which ${pay.active.join(' and ')} uses`);
    else { idle.push(`${ACTIVITY[name].label} up ${n}`); library.push(...pay.library); }
  }
  return { gains, resources, costs, idle, library: [...new Set(library)], unread: [...new Set(reach.filter(unread).map(c => c.name))] };
}

// ---- a loop that can be read before it is run ------------------------------------------------------------------------

const number = w => ({ a: 1, an: 1, one: 1, two: 2, three: 3 }[String(w).toLowerCase()] ?? Number(w));
const OUTLET = /^(?:pay (\d+) life, )?sacrifice (another|a) (creature|permanent|artifact or creature|creature or artifact)(?:, pay (\d+) life)?: (.+)$/iu;
const DIES = '(?:dies|is put into (?:a|your) graveyard from the battlefield)';
const WATCHES = new RegExp(`^when(?:ever)? (\\{this\\} or another|another|a|an|one or more(?: other)?|this creature or another|this permanent or another) ([a-z ,]+?)( you control)? (?:${DIES}|are put into (?:a|your) graveyard from the battlefield|die), (.+)$`, 'iu');
const ENTERS = /^whenever (another|a) creature(?: you control)? enters(?: the battlefield)?(?: under your control)?, (.+)$/iu;
const drained = text => Number(/\b(?:each opponent|target opponent|target player|each player)\b[^.]*?\bloses? (\d+) life\b/iu.exec(text)?.[1] ?? /\bdeals (\d+) damage to (?:each opponent|any target|target player|target opponent)\b/iu.exec(text)?.[1] ?? 0);
const gained = text => (/\byou gain that much life\b/iu.test(text) ? drained(text) : Number(/\byou gain (\d+) life\b/iu.exec(text)?.[1] ?? 0));
const selfLoss = text => Number(/\b(?:you lose|each player loses) (\d+) life\b/iu.exec(text)?.[1] ?? 0);
const makesMana = text => { const m = /\bcreate (a|one|two|three) (?:tapped )?Treasure tokens?\b/iu.exec(text); if (m) return { any: number(m[1]), treasure: number(m[1]) }; const a = /^add ((?:\{[WUBRGC]\})+)/iu.exec(text); return a ? { exact: a[1].match(/[WUBRGC](?=\})/gu), treasure: 0 } : /^add one mana of any color/iu.test(text) ? { any: 1, treasure: 0 } : null; };
function pays(cost, mana) {
  const symbols = String(cost ?? '').match(/\{([^}]+)\}/gu)?.map(x => x.slice(1, -1)) ?? [];
  if (!symbols.length || symbols.some(x => !/^(?:\d+|[WUBRGC])$/u.test(x))) return false;
  const pool = [...(mana.exact ?? [])];
  let any = mana.any ?? 0, generic = 0;
  for (const x of symbols) {
    if (/^\d+$/u.test(x)) { generic += Number(x); continue; }
    const at = pool.indexOf(x);
    if (at >= 0) pool.splice(at, 1); else if (any > 0) any--; else return false;
  }
  return pool.length + any >= generic;
}

/**
 * The sacrifice loop on the board, worked out from the cards' own text: a free outlet that makes mana, a creature that can
 * be cast from the graveyard for that mana, and whatever watches creatures die. null when it isn't all there. Nothing is
 * remembered: a piece that left is simply not found.
 */
export function readLoop(p) {
  const seat = mine(p);
  const field = seat?.battlefield ?? [];
  if (!field.length || !foes(p).length) return null;
  const watchers = field.flatMap(c => rulesOf(c).map(r => {
    const m = WATCHES.exec(r.replaceAll(c.name, '{this}'));
    return m && { card: c, self: /^(?:\{this\}|this)/iu.test(m[1]), what: m[2].toLowerCase(), effect: m[4] };
  }).filter(Boolean));
  const entering = field.flatMap(c => rulesOf(c).map(r => { const m = ENTERS.exec(r); return m && { card: c, effect: m[2] }; }).filter(Boolean));
  for (const outlet of field) for (const rule of rulesOf(outlet)) {
    const m = OUTLET.exec(rule);
    if (!m) continue;
    const effect = m[5];
    const cost = Number(m[1] ?? m[4] ?? 0) || 0;
    const fodder = [...field, ...(seat.graveyard ?? []), ...(seat.hand ?? [])].filter(c => c.id !== outlet.id && !isToken(c) && typed(c, 'creature')
      && rulesOf(c).some(r => /\bcast (?:this card|\{this\}|this creature) from your graveyard\b/iu.test(r.replaceAll(c.name, '{this}'))));
    for (const food of fodder) {
      const need = rulesOf(food).map(r => /\bfrom your graveyard as long as you control an? ([A-Z][a-z]+)/u.exec(r)?.[1]).find(Boolean);
      const keeps = need ? field.filter(c => c.id !== food.id && c.name !== food.name && (new RegExp(`\\b${need}\\b`, 'u').test(String(known(c.name)?.type ?? '')) || rulesOf(c).some(r => /^changeling\b/iu.test(r)))) : [];
      if (need && !keeps.length) continue;
      const sees = w => { const words = w.what; return { creature: /\bcreature|permanent\b/u.test(words) && !/nontoken/u.test(words) ? 1 : /nontoken creature/u.test(words) ? 1 : 0, artifact: /\bartifact|permanent\b/u.test(words) && !/nontoken/u.test(words) ? 1 : 0 }; };
      let mana = makesMana(effect);
      const sources = [];
      if (!mana) for (const w of watchers) { const made = sees(w).creature && makesMana(w.effect); if (made) { mana = made; sources.push(w.card); break; } }
      if (!mana || !pays(food.mana_cost ?? known(food.name)?.cost, mana)) continue;
      // Every Treasure a lap makes is spent on the same lap's casting; one left over is a gain, not a death.
      const costOf = String(food.mana_cost ?? known(food.name)?.cost ?? '').match(/\{([^}]+)\}/gu).reduce((n, x) => n + (Number(x.slice(1, -1)) || 1), 0);
      const treasures = mana.treasure ? Math.min(mana.treasure, costOf) : 0;
      let hits = drained(effect), gains = gained(effect), loses = cost + selfLoss(effect);
      const payers = [];
      for (const w of watchers) {
        const seen = sees(w);
        const times = seen.creature + seen.artifact * treasures;
        if (!times || !drained(w.effect)) { if (times && gained(w.effect)) gains += gained(w.effect) * times; continue; }
        hits += drained(w.effect) * times; gains += gained(w.effect) * times; loses += selfLoss(w.effect) * times;
        payers.push(w.card);
      }
      for (const w of entering) if (w.card.id !== food.id && drained(w.effect)) { hits += drained(w.effect); gains += gained(w.effect); payers.push(w.card); }
      return { outlet, ability: rule, food, hits, loses: Math.max(0, loses - gains), spare: (mana.treasure ?? 0) - treasures,
        pieces: [...new Map([outlet, ...sources, ...payers, ...(keeps.length === 1 ? keeps : [])].map(c => [c.id, c])).values()], payers };
    }
  }
  return null;
}

/** Laps to win and laps he can pay for, from the life totals now. */
export function projection(p, loop = readLoop(p)) {
  if (!loop) return null;
  const life = Number(mine(p)?.life ?? 0);
  const targets = foes(p);
  const most = Math.max(...targets.map(f => Number(f.life ?? 0)));
  const need = loop.hits > 0 ? Math.ceil(most / loop.hits) : Infinity;
  const afford = loop.loses > 0 ? Math.floor((life - 1) / loop.loses) : Infinity;
  const stopped = targets.some(f => (f.battlefield ?? []).some(c => rulesOf(c).some(r => /\b(?:can't lose life|life total can't change|can't lose the game|if a (?:card|creature|permanent)[^.]*would (?:be put into a graveyard|die)|can't (?:cast spells|be cast) from[^.]*graveyards?|cards? in graveyards? can't|activated abilities[^.]*can't be activated)\b/iu.test(r))))
    || (mine(p)?.battlefield ?? []).some(c => rulesOf(c).some(r => /\bif a (?:card|creature|permanent)[^.]*would (?:be put into a graveyard|die)\b/iu.test(r)));
  return { need, afford, wins: !stopped && need <= afford, stopped, signature: [loop.outlet.name, loop.food.name, ...loop.pieces.map(c => c.id)].join('|') };
}

const spellText = name => (/\b(?:Instant|Sorcery)\b/u.test(String(known(name)?.type ?? '')) ? known(name).text : '');
const labelOf = c => `${idOf(c)} ${c.name}`;
// His turn up to the second main phase: a piece given up in combat ends the win just the same.
const ownTurnLeft = p => ownMain(p) || (new RegExp(`\\(${String(mine(p)?.name ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\)`, 'u').test(String(p?.context ?? '')) && /\bCombat\//u.test(String(p?.context ?? '')));
const ownMain = p => /YOUR_MAIN/u.test(String(p?.context ?? ''));

/** What to do next in a winning loop, for the prompt he is looking at. */
function nextStep(p, loop) {
  const seat = mine(p);
  if (!isPriority(p)) {
    const food = (p.choices ?? []).find(c => c.name === loop.food.name);
    return /\bsacrifice\b/iu.test(String(p.message ?? '')) && food ? `Pick ${labelOf(food)}.` : null;
  }
  if ((p.stack ?? []).length) return 'Answer "no" to let what is waiting resolve first.';
  const ready = (seat.battlefield ?? []).find(c => c.name === loop.food.name);
  const use = (p.choices ?? []).find(c => c.action === 'activate' && c.name === loop.outlet.name);
  if (ready && use) return `Now: activate ${labelOf(use)} and sacrifice ${labelOf(ready)}.`;
  const cast = (p.choices ?? []).find(c => c.name === loop.food.name && c.action !== 'activate');
  return cast ? `Now: cast ${labelOf(cast)} again.` : null;
}

// ---- the tracker ---------------------------------------------------------------------------------------------------

/** One seat's laps this turn. observe() before each decision, answered() after it; both return receipts. */
export function createLoops() {
  const totals = { laps: 0, draining: 0, stopped: 0, broken: 0, warned: 0, gave_up: 0, wins_shown: 0 };
  let turn = null;
  let uses = new Map();      // ability key → activations this turn, each { state, waiting, acts, texts }
  let failed = new Map();    // activations he went through with that did nothing, on the same board
  let acts = { spells: 0, deaths: 0, sacrificed: 0 };
  let texts = [];
  let before = null;         // his creatures at the last look, to count the ones that died
  let last = null;           // the winning loop shown at the last look
  let interrupt = null;
  let open = null;           // the activation he just made, until it is seen to have happened
  const view = { verdicts: {}, broken: null, asked: {}, purposes: {}, choosing: null };

  function reset(p) {
    turn = turnKey(p); uses = new Map(); failed = new Map(); acts = { spells: 0, deaths: 0, sacrificed: 0 }; texts = []; before = null; last = null; interrupt = null; open = null;
    Object.assign(view, { verdicts: {}, broken: null, asked: {}, purposes: {}, choosing: null });
  }

  function compare(p, list, from, now) {
    const laps = list.length - from;
    const then = list[from];
    const w = weigh(p, change(then.state, now), Object.fromEntries(Object.keys(acts).map(k => [k, acts[k] - then.acts[k]])));
    const strange = [...new Set([then.text, ...texts.slice(then.texts)])].filter(t => t && !readable(t));
    let verdict = 'unclear', reason = null;
    if (w.gains.length) verdict = 'productive';
    else if (strange.length) reason = `"${strange[0].slice(0, 90)}" may do something the board doesn't show`;
    else if (w.unread.length) reason = `the text of ${w.unread[0]} isn't known`;
    else if (w.resources.length) reason = 'whether it is worth the cost depends on what you do with it';
    else if (laps >= 2) verdict = 'draining';
    else reason = 'one lap so far';
    return { laps, verdict, reason, text: then.text, name: then.name, ...w };
  }

  function judge(p, key, list, ledger) {
    const now = snapshot(p, ledger);
    if (!now) return null;
    // Stopped stays stopped for the turn until something real moves or a new card arrives: waiting for the stack to
    // empty is not a reason to start again.
    if (list.drained) {
      const names = Object.keys(now).filter(k => k.startsWith('have:') && !list.drained.names.has(k));
      const w = weigh(p, change(list.drained.state, now), {});
      if (!names.length && !w.gains.length && (now.hand ?? 0) <= (list.drained.state.hand ?? 0)) return { ...list.drained.verdict, key };
      list.drained = null; list.length = 0;
      return null;
    }
    // The same things waiting on the stack: every trigger since has been paid out. Any earlier point he is no better off
    // than, two laps back or more, shows the drain; two creatures sacrificed and recast in turn look like gains lap by lap.
    const here = waiting(p);
    const points = list.map((u, i) => i).filter(i => list[i].waiting === here).reverse();
    if (!points.length) return null;
    const read = points.map(i => compare(p, list, i, now));
    const best = read.find(v => v.verdict === 'draining') ?? read.find(v => v.laps >= 2) ?? read[0];
    if (best.verdict === 'draining') list.drained = { state: now, verdict: best, names: new Set(list.flatMap(u => Object.keys(u.state)).concat(Object.keys(now)).filter(k => k.startsWith('have:'))) };
    return { key, ...best };
  }

  return {
    totals, view,
    observe(p, { n = null, ledger = null } = {}) {
      const out = [];
      if (turnKey(p) !== turn) reset(p);
      const seat = mine(p);
      if (!seat) return out;
      const field = new Map((seat.battlefield ?? []).map(c => [String(c.id), c]));
      if (before) for (const [id, c] of before) if (!field.has(id)) {
        const inYard = (seat.graveyard ?? []).some(g => g.name === c.name);
        if (typed(c, 'creature') && (inYard || isToken(c))) acts.deaths++;
      }
      before = field;
      for (const s of p.stack ?? []) if (s.owner === seat.name) { const t = plain(s.ability_text ?? spellText(s.name)); if (t && !texts.includes(t)) texts.push(t); }
      // An activation he backed out of or couldn't pay for is not a lap: it never reached the stack and nothing changed.
      if (open) {
        const made = (p.stack ?? []).some(s => s.owner === seat.name && itemName(s) === open.use.name) && open.depth < (p.stack ?? []).length;
        if (made) { failed.delete(open.key); open = null; }
        else if (isPriority(p)) {
          if (!Object.keys(change(open.use.state, snapshot(p, ledger) ?? open.use.state)).length) {
            const list = uses.get(open.key);
            const at = list?.indexOf(open.use) ?? -1;
            if (at >= 0) list.splice(at, 1);
            if (list && !list.length) uses.delete(open.key);
            if (!open.backed) {
              const same = failed.get(open.key);
              failed.set(open.key, { name: open.use.name, state: open.use.state, times: (same && !Object.keys(change(same.state, open.use.state)).length ? same.times : 0) + 1, told: same?.told });
            }
          } else failed.delete(open.key);
          open = null;
        }
      }
      view.verdicts = {};
      if (isPriority(p)) for (const [key, list] of uses) {
        const v = judge(p, key, list, ledger);
        if (!v) continue;
        // A lap paid for after he named a purpose is judged from there.
        view.verdicts[key] = v;
        const drained = v.verdict === 'draining' && !list.reported;
        if (list.told !== list.length) totals.laps++;
        if (drained || (v.laps >= 2 && list.told !== list.length)) {
          out.push({ event: 'lap', n, ability: v.name, laps: v.laps, verdict: v.verdict, gains: v.gains, resources: v.resources, costs: v.costs, unused: v.idle, ...(v.reason && { reason: v.reason }) });
        }
        list.told = list.length;
        if (drained) { list.reported = true; totals.draining++; interrupt = { reason: 'loop_draining', text: drainText(v) }; }
      }
      if (isPriority(p)) for (const [key, f] of failed) {
        if (f.times < 2) continue;
        const now = snapshot(p, ledger);
        if (!now || Object.keys(change(f.state, now)).length) continue;
        view.verdicts[key] = { key, name: f.name, laps: f.times, verdict: 'draining', failed: true, gains: [], resources: [], costs: [], idle: [], library: [] };
        if (!f.told) { f.told = true; totals.draining++; interrupt = { reason: 'loop_draining', text: drainText(view.verdicts[key]) }; out.push({ event: 'no_effect', n, ability: f.name, times: f.times }); }
      }
      // Worked out again every time. Only the last answer is kept, to say what ended a win he was shown.
      const loop = ownMain(p) ? readLoop(p) : null;
      const plan = projection(p, loop);
      if (plan?.wins) {
        if (last?.signature !== plan.signature || last?.need !== plan.need) out.push({ event: 'win_projected', n, laps: plan.need, affordable: plan.afford === Infinity ? null : plan.afford, pieces: loop.pieces.map(c => c.name), fodder: loop.food.name });
        if (!last) totals.wins_shown++;
        last = { signature: plan.signature, need: plan.need, pieces: loop.pieces, food: loop.food };
        view.broken = null;
      } else if (last && ownMain(p) && (isPriority(p) || loop)) {
        const gone = last.pieces.filter(c => !field.has(String(c.id)));
        // Mid-cast the fodder is on the stack, and between laps the mana may be too: only a missing piece or a worse count ends it.
        const between = !gone.length && !loop && (p.stack ?? []).length;
        if (!between) {
          const why = gone.length ? `${gone.map(c => c.name).join(' and ')} is gone` : plan?.stopped ? 'something in play now stops it' : plan ? `it now needs ${plan.need === Infinity ? 'more' : plural(plan.need, 'lap')} and you can afford ${plan.afford}` : `${last.food.name} can't come back any more`;
          view.broken = why; totals.broken++;
          interrupt = { reason: 'loop_broken', text: `The winning loop is off: ${why}. Don't keep paying for it.` };
          out.push({ event: 'win_ended', n, evidence: why });
          last = null;
        }
      }
      return out;
    },
    /** After his answer went in. */
    answered(p, args, { n = null, ledger = null, reply = null } = {}) {
      const out = [];
      const c = picked(p, args?.choice);
      if (open && !isPriority(p) && !c && /^(?:|no|undefined)$/u.test(String(args?.choice ?? ''))) open.backed = true;
      if (!c) return out;
      if (open && !open.use.text && CHOOSING.test(String(p.message ?? ''))) {
        const list = uses.get(open.key);
        list?.splice(list.indexOf(open.use), 1);
        if (list && !list.length) uses.delete(open.key);
        open.use.text = plain(c.description ?? c.name ?? '') || null;
        open.key = keyOf(open.use.name, open.id, open.use.text);
        uses.set(open.key, [...(uses.get(open.key) ?? []), open.use]);
        return out;
      }
      if (isPriority(p)) view.choosing = null;
      if (isPriority(p) && c.action === 'activate') {
        const text = abilityOf(p, c);
        const key = keyOf(c.name, idOf(c), text);
        const state = snapshot(p, ledger);
        if (!state) return out;
        const list = uses.get(key) ?? [];
        const purpose = view.purposes[key];
        if (purpose && purpose.left > 0) purpose.left--;
        const use = { name: c.name, text, state, waiting: waiting(p), acts: { ...acts }, texts: texts.length };
        list.push(use);
        uses.set(key, list);
        open = { key, use, id: idOf(c), depth: (p.stack ?? []).length };
        if (!text) view.choosing = { name: c.name, id: idOf(c) };
      } else if (isPriority(p) && c.action !== 'land') acts.spells++;
      else if (/\bsacrifice\b/iu.test(String(p.message ?? ''))) {
        acts.sacrificed++;
        if (view.asked[idOf(c)]) { totals.gave_up++; out.push({ event: 'piece_given_up', n, card: c.name, why: String(reply?.why ?? '').slice(0, 300) }); }
      }
      return out;
    },
    /** A refusal that went to him: the piece he was asked about, or the drain he was stopped in. */
    refused(v, { n = null } = {}) {
      if (v?.piece) { view.asked[v.piece] = v.signature; totals.warned++; return { event: 'piece_warned', n, card: v.name, evidence: v.error }; }
      totals.stopped++;
      return { event: 'stopped', n, ability: v?.loop, evidence: v?.error };
    },
    /** He said what the laps are for: two more, then it has to have moved. */
    allow(purpose, { n = null } = {}) {
      view.purposes[purpose.key] = { ...purpose, left: 2 };
      const list = uses.get(purpose.key);
      if (list) { list.length = 0; list.drained = null; list.reported = false; list.told = 0; }
      return { event: 'purpose', n, ability: purpose.name, laps_for: purpose.laps_for };
    },
    /** The reason to plan again, once. */
    takeInterrupt() { const i = interrupt; interrupt = null; return i; },
    get interrupt() { return interrupt; },
  };
}

const drainText = v => (v.failed ? `${v.name}: you tried this ${v.laps} times and nothing happened. It can't go through as things are.` : `${v.name}: the last ${v.laps} laps ${v.costs.length ? `only cost you: ${v.costs.join(', ')}` : 'changed nothing'}. Nothing you can use was gained.${v.idle.length ? ` ${v.idle.join('; ')}, but nothing you can reach uses that.` : ''}${v.library.length ? ` ${v.library.slice(0, 3).join(' and ')} would, and is still in your library.` : ''}`);

// ---- what he sees, and what is refused -------------------------------------------------------------------------------

export function loopLines(p) {
  if (!p?.loops) return [];
  const out = [];
  const loop = ownMain(p) ? readLoop(p) : null;
  const plan = projection(p, loop);
  if (loop && plan.wins) {
    const next = nextStep(p, loop);
    out.push(`🏆 YOUR WINNING COMBO: ${loop.outlet.name} + ${loop.food.name}${loop.payers.length ? ` + ${[...new Set(loop.payers.map(c => c.name))].join(' + ')}` : ''}. Each lap: sacrifice ${loop.food.name}, let everything resolve, cast it again with the mana. You lose ${loop.loses} life, each opponent loses ${loop.hits}. ${plural(plan.need, 'lap')} ${plan.need === 1 ? 'wins' : 'win'}${plan.afford === Infinity ? '' : ` and you can afford ${plan.afford}`}.${next ? ` ${next}` : ''}`,
      `   It needs ${loop.pieces.map(labelOf).join(', ')}. Sacrifice only ${loop.food.name}.`);
  } else if (loop && isPriority(p) && !loop.hits && !loop.spare && loop.loses > 0) {
    out.push(`↻ ${loop.outlet.name} + ${loop.food.name} can repeat, but a lap only gives back the same mana and creature and costs you ${loop.loses} life. Nothing in play turns it into damage.`);
  } else if (loop && isPriority(p) && loop.hits && !plan.wins) {
    out.push(`↻ ${loop.outlet.name} + ${loop.food.name}: each lap costs you ${loop.loses} life and each opponent ${loop.hits}. ${plan.stopped ? 'A card in play may stop it.' : `A win takes ${plural(plan.need, 'lap')}; you can afford ${plan.afford}.`}`);
  }
  if (p.loops.broken) out.push(`⚠ The winning loop is off: ${p.loops.broken}. More laps no longer win.`);
  if (!plan?.wins) for (const v of Object.values(p.loops.verdicts)) {
    if (v.verdict === 'draining') out.push(`⛔ ${drainText(v)}`);
    else if (v.laps >= 2) out.push(`↻ ${v.name}, last ${v.laps} laps: ${[...v.gains, ...v.resources, ...v.costs].join(', ') || 'no change you can see'}.${v.reason ? ` ${v.reason[0].toUpperCase()}${v.reason.slice(1)}.` : ''}`);
  }
  return out;
}

const purposeOf = (p, reply, ledger) => {
  const said = String(reply?.laps_for ?? '').trim();
  if (!said) return null;
  const low = said.toLowerCase();
  const card = inReach(p).find(c => !isLand(c) && low.includes(c.name.toLowerCase()));
  if (card) return card.name;
  const goal = (ledger?.entries ?? []).find(e => e.type === 'objective' && e.status === 'active' && low.includes(String(e.id).toLowerCase()));
  return goal ? goal.id : null;
};

/** Another lap of a draining loop: refused, unless he names what it is for. { error, loop } | { purpose } | null. */
export function loopRefusal(p, reply, ledger = null) {
  if (!p?.loops) return null;
  const c = picked(p, reply?.choice);
  if (!c) return null;
  let key = null;
  if (isPriority(p) && c.action === 'activate') key = keyOf(c.name, idOf(c), abilityOf(p, c));
  else if (p.loops.choosing && CHOOSING.test(String(p.message ?? ''))) key = keyOf(p.loops.choosing.name, p.loops.choosing.id, plain(c.description ?? c.name ?? ''));
  if (!key) return null;
  if (ownMain(p) && projection(p)?.wins && readLoop(p).outlet.name === (p.loops.choosing?.name ?? c.name)) return null;
  const v = p.loops.verdicts[key];
  if (v?.verdict !== 'draining') return null;
  const earlier = p.loops.purposes[key];
  const laps_for = purposeOf(p, reply, ledger);
  if (laps_for && laps_for !== earlier?.laps_for && laps_for !== v.name) return { purpose: { key, name: v.name, laps_for } };
  return { loop: v.name, error: `${drainText(v)} ${earlier ? `You said the laps were for ${earlier.laps_for}, and nothing came of it. ` : ''}Pick something else${laps_for || earlier ? '' : ', or add "laps_for" with the card in reach or the objective id these laps feed'}` };
}

/** Giving up a piece of a loop that wins now: asked once per piece each turn, then his to decide. */
export function pieceWarning(p, reply) {
  if (!p?.loops || !ownTurnLeft(p)) return null;
  const c = picked(p, reply?.choice);
  if (!c) return null;
  const giving = isPriority(p) ? c.action === 'activate' && /^[^:]*\bsacrifice (?:\{this\}|this\b)/iu.test(String(abilityOf(p, c) ?? '').replaceAll(c.name, '{this}'))
    : /\bsacrifice\b/iu.test(String(p.message ?? ''));
  if (!giving) return null;
  const loop = readLoop(p);
  const plan = projection(p, loop);
  const piece = plan?.wins ? loop.pieces.find(x => idOf(x) === idOf(c)) : null;
  if (!piece || p.loops.asked[idOf(c)] === plan.signature) return null;
  // Another copy does the same job: giving one up ends nothing.
  const board = p.board.map(s => (s.is_you ? { ...s, battlefield: s.battlefield.filter(x => idOf(x) !== idOf(c)) } : s));
  if (projection({ ...p, board })?.wins) return null;
  const others = isPriority(p) ? [] : (p.choices ?? []).filter(x => idOf(x) !== idOf(c) && !loop.pieces.some(y => idOf(y) === idOf(x)));
  return { piece: idOf(c), signature: plan.signature, name: c.name,
    error: `Giving up ${labelOf(c)} ends a loop that wins in ${plural(plan.need, 'lap')} (you can afford ${plan.afford === Infinity ? 'any number' : plan.afford}). ${others.length ? `You could pick ${others.slice(0, 4).map(labelOf).join(', ')} instead.` : p.can_cancel ? 'You can answer "no" to stop here.' : 'It is your only option here.'} If you still want to give it up, choose it again and say why.` };
}
