/**
 * Obligations (environment 96, 2026-12-26): what an action taken now makes him owe later. In the environment-95 batch
 * Steve cast Summoner's Pact on turns 1-3 as "a free spell" and lost 12 of Valakut Titan's 15 lost games to its bill,
 * {2}{G}{G} or lose the game. Brad: "An action taken now can create a mandatory constraint on future actions."
 *
 * Goals and plans are what he wants, and he may drop them. An obligation is what the game will collect. The runtime
 * writes them down from what XMage shows; he can't add, reword or close one. Brad's five rules (2026-12-26):
 *  - Projected capacity counts colors, untap restrictions, mana creatures and the other debts.
 *  - Debts due together are paid together: two Pacts are {4}{G}{G}{G}{G}.
 *  - A debt exists once the spell has resolved, and ends when XMage shows it ended. A countered Pact makes none, and an
 *    answered "yes" is a submitted payment, not a paid one.
 *  - PAYABLE, UNPAYABLE and UNCERTAIN are three answers. UNPAYABLE means even the generous count falls short.
 *  - A fatal debt he can't pay is allowed only on evidence of a win this turn: a lethal attack on the board.
 */
import { cardByName, loadCatalog } from './catalog.mjs';
import { lethalAttackLines } from './line-facts.mjs';
import { coverManaOptions, floatingMana, liveManaAbilities } from './mana-payment.mjs';
import { addCosts } from './payment-context.mjs';
import { cardManaValue } from './static-facts.mjs';

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };
const yours = p => (p?.board ?? []).find(s => s?.is_you) ?? null;
const clean = text => String(text ?? '').replace(/<[^>]+>/gu, '').replace(/&mdash;/gu, '—').replace(/&bull;?/gu, '•').trim();
const plain = text => clean(text).replace(/\([^()]*\)/gu, '').trim();
const typed = (c, type) => (c?.card_types ?? []).some(t => String(t).toLowerCase() === type);
const isLand = c => Boolean(c?.is_land) || typed(c, 'land') || /\bLand\b/u.test(String(catalogCard(c?.name)?.type ?? ''));
const isCreature = c => typed(c, 'creature') || c?.power != null;
const rulesOf = c => (c?.rules?.length ? c.rules : String(catalogCard(c?.name)?.text ?? '').split('\n')).map(plain).filter(Boolean);
const CANT_LOSE = /\byou can't lose the game\b/iu;
const MANA = '((?:\\{[^}]+\\})+)';
const isPriority = p => p?.action_type === 'GAME_SELECT' && !/^select (?:attackers|blockers)/iu.test(String(p.message ?? ''));

// ---- reading the terms ---------------------------------------------------------------------------------------------

const PACT = new RegExp(`at the beginning of your next upkeep, pay ${MANA}\\. If you don't, you lose the game`, 'iu');
const ECHO = /^echo(?:\s+|\s*—\s*)(.+?)\.?$/iu;
const CUMULATIVE = /^cumulative upkeep(?:\s+|\s*—\s*)(.+?)\.?$/iu;
const UNLESS = /^at the beginning of your upkeep, (you lose the game|sacrifice [^.]+?) unless you ([^.]+?)\.?$/iu;
const END_STEP = /\b(sacrifice|exile|return) ([^.]*?),? at the beginning of the next end step|\bat the beginning of the next end step, (sacrifice|exile|return) ([^.]+)/iu;
const manaCost = text => new RegExp(`^(?:pay )?${MANA}$`, 'iu').exec(String(text).trim())?.[1] ?? null;
const priced = text => { const cost = manaCost(text); return cost ? { cost, other: null } : { cost: null, other: String(text).trim().replace(/^[A-Z]/u, x => x.toLowerCase()) }; };

/** What this card will make its controller owe: [{ kind, when, cost, other, loss, fatal, recurring }]. */
export function readTerms(card) {
  const out = [];
  for (const rule of rulesOf(card)) {
    const pact = PACT.exec(rule);
    if (pact) { out.push({ kind: 'pact', when: 'next upkeep', cost: pact[1], other: null, loss: 'you lose the game', fatal: true, recurring: false }); continue; }
    const echo = ECHO.exec(rule);
    if (echo) { out.push({ kind: 'echo', when: 'next upkeep', ...priced(echo[1]), loss: `sacrifice ${card.name}`, fatal: false, recurring: false }); continue; }
    const cumulative = CUMULATIVE.exec(rule);
    if (cumulative) { out.push({ kind: 'cumulative', when: 'every upkeep', ...priced(cumulative[1]), loss: `sacrifice ${card.name}`, fatal: false, recurring: true }); continue; }
    const unless = UNLESS.exec(rule);
    if (unless) {
      const fatal = /^you lose/iu.test(unless[1]);
      out.push({ kind: 'upkeep', when: 'every upkeep', ...priced(unless[2]), loss: fatal ? 'you lose the game' : unless[1].replace(/\{this\}/gu, card.name), fatal, recurring: true });
      continue;
    }
    const end = END_STEP.exec(rule);
    if (end) out.push({ kind: 'end_step', when: 'next end step', cost: null, other: null, loss: `${(end[1] ?? end[3]).toLowerCase()} ${(end[2] ?? end[4]).trim().replace(/\{this\}/gu, card.name)}`, fatal: false, recurring: false });
  }
  return out;
}
const BY_PERMANENT = new Set(['echo', 'cumulative', 'upkeep']);

// ---- what he can pay with ------------------------------------------------------------------------------------------

const COUNT = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const ANY = n => ['W', 'U', 'B', 'R', 'G', 'C'].map(color => Array(n).fill(color));
const NO_UNTAP = /\b(?:doesn't|don't|can't) untap during (?:your|its controller's|their controllers')\b/iu;
const BOARD_NO_UNTAP = /^(?:nonbasic |basic |snow |tapped )?(?:lands|permanents|creatures|artifacts|plains|islands|swamps|mountains|forests|players)\b[^.]*\b(?:don't untap|can't untap|skip their untap)/iu;
const BOUNCE = /\breturn a land you control to its owner's hand\b/iu;
const FINDS_LAND = /\b(?:search your library for|put)\b[^.]*\b(?:land|plains|island|swamp|mountain|forest)\b[^.]*\bonto the battlefield\b/iu;

// Environment 99: these help only with a land in his hand to put down. Summoner's Pact was called UNCERTAIN "if Arboreal
// Grazer adds mana" with no land in hand, he fetched a third Primeval Titan, and lost at 20 life (2026-12-26_15-21-27).
const HAND_LAND = /\bput (?:a|an|up to \w+|any number of) [^.]*\bcards? from your hand onto the battlefield\b|\badditional lands?\b/iu;
const OTHER_ROUTE = /\bsearch your library\b|\bdraws?\b|\btop (?:card|\w+ cards)\b|\bgraveyard\b|\badd (?:\{|one|two|three|x\b)|\btokens?\b|\breveal\b/iu;
const EVERY_TYPE = /\blands you control are every basic land type\b/iu;
const BASIC_MANA = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
/** A land's mana by its basic types: Dryad Arbor's rules only mention its {G} in a reminder. */
const typeMana = c => Object.entries(BASIC_MANA).filter(([type]) => new RegExp(`\\b${type}\\b`, 'u').test(String(catalogCard(c?.name)?.type ?? ''))).map(([, color]) => [color]);

/** The most mana an ability that can't be read exactly could give: a count of any color, 0, or Infinity when unknown. */
function mostFrom(line, field) {
  const [, cost, effect] = /^([^:]+):\s*Add\s+(.+)$/iu.exec(line) ?? [];
  if (!effect || /\bspend this mana only\b/iu.test(effect)) return 0;   // a debt is not a spell or an ability he activates
  const spent = [...cost.matchAll(/\{(\d+|[WUBRGC])\}/gu)].reduce((n, m) => n + (/^\d+$/u.test(m[1]) ? Number(m[1]) : 1), 0);
  if (/\bdevotion\b/iu.test(effect)) {
    const pips = field.reduce((n, c) => n + [...String(c.mana_cost ?? catalogCard(c.name)?.cost ?? '').matchAll(/\{[^}]*[WUBRG][^}]*\}/gu)].length, 0);
    return Math.max(0, pips - spent);
  }
  if (/\bfor each\b|\bequal to\b|\bX\b/u.test(effect)) return Infinity;
  const made = /^((?:\{[WUBRGC]\})+)/u.exec(effect)?.[1].match(/\{/gu).length ?? COUNT[/^(\w+)/u.exec(effect)?.[1]?.toLowerCase()];
  return made == null ? Infinity : Math.max(0, made - spent);
}

/**
 * The mana he can count on when the debt comes due. `sure`: read exactly, and nothing on the board says it will be gone.
 * `maybe`: only if something holds (a creature survives, a Treasure is kept, a land is played first), with why.
 * Next upkeep comes after his untap step, so mana spent this turn is back; `now` is a debt being paid at this moment.
 */
export function capacity(p, { now = false, casting = null } = {}) {
  const seat = yours(p);
  if (!seat) return { sure: [], maybe: [], unknown: true, returns: 0 };
  const field = seat.battlefield ?? [];   // the bridge leaves an empty zone out
  const locks = (p.board ?? []).flatMap(s => s.battlefield ?? []).filter(c => rulesOf(c).some(r => BOARD_NO_UNTAP.test(r)));
  const sure = now ? floatingMana(seat).map(color => ({ options: [[color]], from: 'floating mana' })) : [];
  const maybe = [];
  let unknown = false;
  for (const card of field) {
    const at = now ? card : { ...card, tapped: false, summoning_sick: false };
    const abilities = liveManaAbilities(at, field).filter(a => !a.unavailable);
    const aura = field.concat((p.board ?? []).filter(s => s !== seat).flatMap(s => s.battlefield ?? []))
      .find(c => c.attached_to_id != null && String(c.attached_to_id) === String(card.id) && rulesOf(c).some(r => NO_UNTAP.test(r)));
    const stuck = !now && (rulesOf(card).some(r => /^(?:\{this\}|this )/iu.test(r) && NO_UNTAP.test(r)) || aura || Number(card.counters?.stun ?? card.counters?.Stun) > 0);
    const lock = !now && locks.length ? locks[0].name : null;
    const label = `${card.id} ${card.name}`;
    // Tapped and never untapping: it gives nothing. Untapped, it gives its mana only if he leaves it alone.
    if (stuck && card.tapped) continue;
    const readable = [];
    const soft = [];
    let most = 0;
    for (const a of abilities) {
      if (a.options?.length) {
        const life = Number(/^pay (\d+) life$/iu.exec(a.condition ?? '')?.[1] ?? 0);
        if (a.uncertain || a.storage != null || a.sacrifice || life) soft.push(...a.options); else readable.push(...a.options);
        if (a.uncertain) most = Math.max(most, 3);
      } else if (a.options === null) {
        const n = mostFrom(a.line, field);
        // "Add one mana of the chosen color": one mana for certain, of a color this can't read.
        if (n === 1 && a.cost === '{T}' && /\bof the chosen color\b/iu.test(a.line)) readable.push(['?']);
        most = Math.max(most, n);
      }
    }
    if (most === Infinity) { unknown = true; most = 0; }
    const why = isCreature(card) && !now ? `${label} is still alive` : stuck ? `you leave ${label} untapped (it doesn't untap)`
      : lock ? `${label} untaps under ${lock}` : null;
    if (readable.length && !why) sure.push({ id: card.id, options: readable, from: label });
    else if (readable.length) maybe.push({ id: card.id, options: readable, from: label, why });
    if (soft.length || most) maybe.push({ id: card.id, options: [...readable, ...soft, ...(most ? ANY(most) : [])], from: label, why: why ?? `${label} is still there and can make that much` });
    if (!abilities.length && !now && /^[^:]*(?:\{T\}|sacrifice)[^:]*:/iu.test(rulesOf(card).find(r => FINDS_LAND.test(r)) ?? '')) {
      maybe.push({ id: card.id, options: ANY(1), from: label, why: `you use ${label} and the land it finds is untapped by then` });
    }
  }
  if (!now) {
    // Everything he could still add before then, counted generously, so "can't pay" is only said when it is so.
    const mine = String(p.context ?? '').includes(`(${seat.name})`);
    const hand = Array.isArray(seat.hand) ? seat.hand : [];
    // Environment 102: on an opponent's turn his upkeep comes before he can play a land or cast at sorcery speed, so only
    // instants and flash can still add mana. In 2026-12-26_18-37-48 #23 a land drop he didn't have let a fatal Pact through.
    const turnOf = /\(([^()]+)\)/u.exec(String(p.context ?? ''))?.[1];
    const away = turnOf != null && turnOf !== seat.name && (p.board ?? []).some(s => s !== seat && s.name === turnOf);
    const anytime = field.some(c => rulesOf(c).some(r => /as though (?:it|they) had flash/iu.test(r)));
    const inTime = (types, rules) => !away || anytime || /\bInstant\b/u.test(types) || /(?:^|\n|, )flash\b/iu.test(rules);
    const catalogInTime = c => inTime(String(c.type ?? '').split(' // ')[0], plain(c.text));
    const offered = (p.choices ?? []).filter(c => c.action === 'land').map(c => String(c.id));
    const settled = isPriority(p) && /YOUR_MAIN/u.test(p.context ?? '') && !(p.stack ?? []).length;
    const lands = !mine ? [] : settled ? hand.filter(c => offered.includes(String(c.id))) : hand.filter(isLand);
    const ready = capacity(p, { now: true });
    const readyMana = total([...ready.sure, ...ready.maybe]);
    const extra = [...field, ...hand.filter(c => !isLand(c) && (cardManaValue(c) ?? 0) <= readyMana + 1)].filter(c => rulesOf(c).some(r => /\badditional lands?\b/iu.test(r))).length;
    // Lands he has already played this turn (from the game log); unknown counts as none, so nothing is refused on a guess.
    const free = away ? 0 : Math.max(0, 1 + extra - (Number(p.lands_played) || 0));
    const drops = lands.length ? Math.min(hand.filter(isLand).length, free) : 0;
    for (let i = 0; i < drops; i++) {
      const options = lands.flatMap(c => {
        const abilities = liveManaAbilities({ ...c, tapped: false, summoning_sick: false }, field);
        const most = Math.max(FINDS_LAND.test(rulesOf(c).join('\n')) ? 1 : 0, ...abilities.filter(a => a.options === null).map(a => mostFrom(a.line, field)));
        if (most === Infinity) unknown = true;
        const all = [...abilities.flatMap(a => a.options ?? []), ...typeMana(c), ...(most > 0 && most < Infinity ? ANY(most) : [])];
        // A bounce land gives two and takes one land back.
        return BOUNCE.test(rulesOf(c).join('\n')) ? all.flatMap(o => o.map((_, i) => o.filter((__, j) => j !== i))) : all;
      });
      if (options.length) maybe.push({ options, from: 'a land drop', why: `you play ${lands.slice(0, 3).map(c => `${c.id} ${c.name}`).join(' or ')} first`, drop: true });
    }
    let budget = readyMana + (drops ? 1 : 0);
    const adds = [];
    // Lands left in his hand for an effect to put down, after his own land drops.
    let handLands = hand.filter(isLand).length - drops;
    const stranded = text => HAND_LAND.test(text) && !OTHER_ROUTE.test(text) && handLands <= 0;
    // A creature that fetches a creature can fetch Dryad Arbor: only his decklist can rule that out.
    const fetches = (text, mv) => /\bsearch your library for [^.]*\bcard\b[^.]*\binto your hand\b/iu.test(text) && !PACT.test(text)
      && (!Array.isArray(p.deck_names) || !/\bfor an? creature card\b/iu.test(text) || p.deck_names.some(name => {
        const c = catalogCard(name);
        return !c || (/\bCreature\b/u.test(String(c.type ?? '')) && (/\bLand\b/u.test(String(c.type ?? '')) || catalogInTime(c)) && (cardManaValue({ name }) ?? 0) <= budget - mv
          && ((free > 0 && /\bLand\b/u.test(String(c.type ?? ''))) || /\badd (?:\{|one|two|three|x\b)/iu.test(plain(c.text))));
      }));
    for (const c of hand) {
      if (isLand(c)) continue;
      const text = rulesOf(c).join('\n');
      const pitched = /\bexile [^:]*from your hand: add\b/iu.test(text);
      if (!pitched && !inTime((c.card_types ?? [catalogCard(c.name)?.type ?? 'Instant']).join(' '), text)) continue;
      if (EVERY_TYPE.test(text) && (cardManaValue(c) ?? 0) <= budget) {
        for (const s of [...sure]) if (s.id != null && isLand(field.find(x => x.id === s.id))) maybe.push({ id: s.id, options: ANY(Math.max(...s.options.map(o => o.length))), from: s.from, why: `${c.id} ${c.name} is in play and your lands make any color` });
      }
      if (stranded(text)) continue;
      if (!pitched && !/\badd (?:\{|one|two|three|x\b)/iu.test(text) && !FINDS_LAND.test(text) && !/\b(?:treasure|powerstone|eldrazi (?:spawn|scion)|gold) tokens?\b/iu.test(text)
        && !/\bsearch your library for [^.]*\bcreature card\b[^.]*\bonto the battlefield\b/iu.test(text) && !/\badditional lands?\b/iu.test(text)
        && !fetches(text, cardManaValue(c) ?? 0)) continue;
      const mv = pitched ? 0 : cardManaValue(c) ?? 0;
      if (mv > budget) continue;
      if (/\bfor each\b/iu.test(text) && /\badd\b/iu.test(text)) unknown = true;
      if (HAND_LAND.test(text) && !OTHER_ROUTE.test(text)) handLands -= 1;
      adds.push({ mv, n: /\bthree\b/iu.test(text) ? 3 : /\btwo\b/iu.test(text) ? 2 : 1, name: `${c.id} ${c.name}`, cost: pitched ? null : c.mana_cost });
    }
    // The colors have to be there too, counting a land drop and whatever the other cards could make (2026-12-29_22-11-12
    // #35: Planar Genesis, {G}{U}, counted as a way out with one green or blue source and a red one).
    const payable = add => !/^(?:\{(?:\d+|[WUBRGC])\})+$/u.test(String(add.cost ?? '')) || covers(add.cost, [...ready.sure, ...ready.maybe,
      ...maybe.filter(m => m.drop), ...adds.filter(x => x !== add).map(x => ({ options: ANY(x.n) }))]);
    if (!ready.unknown && !unknown) adds.splice(0, adds.length, ...adds.filter(payable));
    // The card a Pact finds could itself add mana. His own decklist says whether it can.
    if (casting && /\bsearch your library for [^.]*\bcard\b/iu.test(rulesOf(casting).join('\n')) && budget >= 1) {
      const green = /\ba green creature card\b/iu.test(rulesOf(casting).join('\n'));
      const finds = green && Array.isArray(p.deck_names) ? p.deck_names.filter(name => {
        const c = catalogCard(name);
        if (!c) return true;
        if (/\bLand\b/u.test(String(c.type ?? '')) ? !free : !catalogInTime(c)) return false;
        if (stranded(plain(c.text))) return EVERY_TYPE.test(plain(c.text)) && (cardManaValue({ name }) ?? 0) <= budget;
        return /\bCreature\b/u.test(String(c.type ?? '')) && (/G/u.test(String(c.cost ?? '')) || /\bForest\b/u.test(String(c.type ?? ''))) && (cardManaValue({ name }) ?? 0) <= budget
          && (/\badd (?:\{|one|two|three|x\b)/iu.test(plain(c.text)) || FINDS_LAND.test(plain(c.text)) || /\badditional lands?\b/iu.test(plain(c.text)) || /\bForest\b/u.test(String(c.type ?? '')) || fetches(plain(c.text), cardManaValue({ name }) ?? 0));
      // It has to be castable with the colors he has as well (2026-12-30_00-07-58 #56: Arboreal Grazer, {G}, with only
      // Nykthos's {C} untapped, so the Pact went through and lost the game).
      }).filter(name => ready.unknown || unknown || payable({ cost: /\bLand\b/u.test(String(catalogCard(name)?.type ?? '')) ? null : catalogCard(name)?.cost })) : null;
      if (!finds) adds.push({ mv: 1, n: 1, name: `the card ${casting.name} finds` });
      else if (finds.length) adds.push({ mv: Math.min(...finds.map(name => cardManaValue({ name }) ?? 0)), n: 1, name: `${finds.slice(0, 3).join(' or ')}, found with ${casting.name} and played this turn,` });
    }
    for (const add of adds.sort((a, b) => a.mv / a.n - b.mv / b.n)) {
      if (add.mv > budget) continue;
      budget -= add.mv;
      maybe.push({ options: ANY(add.n), from: add.name, why: `${add.name} adds mana before then` });
    }
    for (const c of field) {
      const rule = rulesOf(c).find(r => FINDS_LAND.test(r) && /^when/iu.test(r) && /\battacks\b/iu.test(r));
      if (rule) maybe.push({ options: ANY(/\btwo\b/iu.test(rule) ? 2 : 1), from: `${c.id} ${c.name}`, why: `${c.id} ${c.name} attacks and finds lands` });
    }
  }
  // A bounce land's trigger still on the stack will take a land back: nothing is sure until he has picked it.
  const returns = now ? 0 : (p.stack ?? []).filter(s => s?.owner === seat.name && BOUNCE.test(clean(s.ability_text))).length;
  if (returns) return { sure: [], maybe: [...sure.map(s => ({ ...s, why: `${s.from} isn't the land you return to your hand` })), ...maybe], unknown, returns };
  return { sure, maybe, unknown, returns };
}

/** Does this pay the cost? Colors the cost doesn't name are all the same to it, which keeps the search small. */
function covers(cost, sources) {
  const named = new Set([...cost.matchAll(/\{([WUBRGC])\}/gu)].map(m => m[1]));
  const blank = ['C', 'W', 'U', 'B', 'R', 'G'].find(color => !named.has(color)) ?? 'C';
  // One source can appear twice (a sure reading and a generous one): it is still one permanent.
  const byCard = new Map();
  sources.forEach((s, i) => { const key = s.id != null ? String(s.id) : `#${i}`; byCard.set(key, [...(byCard.get(key) ?? []), ...s.options]); });
  const reduced = [...byCard.values()].map(options => {
    const seen = new Map(options.filter(o => o.length).map(o => { const x = o.map(color => (named.has(color) ? color : blank)).sort(); return [x.join(''), x]; }));
    return [...seen.values()];
  }).filter(options => options.length);
  return coverManaOptions(cost, [], reduced);
}
const total = sources => {
  const best = new Map();
  sources.forEach((s, i) => { const key = s.id != null ? String(s.id) : `#${i}`; best.set(key, Math.max(best.get(key) ?? 0, ...s.options.map(o => o.length))); });
  return [...best.values()].reduce((a, b) => a + b, 0);
};
const owedMana = cost => [...cost.matchAll(/\{(\d+|[WUBRGC])\}/gu)].reduce((n, m) => n + (/^\d+$/u.test(m[1]) ? Number(m[1]) : 1), 0);

/**
 * Can he pay all of these together? { verdict: PAYABLE | UNPAYABLE | UNCERTAIN, cost, why }.
 * A debt that may not exist (a spell gone from the stack while something was countered) is judged both ways.
 */
export function assess(debts, p, options = {}) {
  const doubtful = debts.filter(d => d.status === 'unconfirmed');
  if (doubtful.length && doubtful.length < debts.length) {
    const all = assess(debts.map(d => ({ ...d, status: 'owed' })), p, options);
    const known = assess(debts.filter(d => d.status !== 'unconfirmed'), p, options);
    if (all.verdict === known.verdict) return all;
    return known.verdict === 'UNPAYABLE' ? known : { ...all, verdict: 'UNCERTAIN', why: `it depends on whether ${doubtful.map(d => d.source).join(' and ')} resolved: ${all.why}` };
  }
  const other = debts.filter(d => d.cost == null);
  const mana = debts.filter(d => d.cost != null);
  const cost = mana.length ? addCosts(...mana.map(d => d.cost)) : '{0}';
  if (cost == null) return { verdict: 'UNCERTAIN', cost: mana.map(d => d.cost).join(' + '), why: 'the cost has X, hybrid or Phyrexian mana, which this can\'t add up' };
  const { sure, maybe, unknown, returns } = capacity(p, options);
  const need = owedMana(cost);
  const when = options.now ? 'now' : 'at your next upkeep';
  const have = total(sure);
  const read = `you owe ${need} mana (${cost}) and can count on ${have} ${when}`;
  if (covers(cost, sure)) {
    return other.length ? { verdict: 'UNCERTAIN', cost, why: `the mana is there, but whether you can ${other.map(d => d.other).join(' and ')} isn't checked` } : { verdict: 'PAYABLE', cost, why: `${read}, in the right colors` };
  }
  const lost = !returns ? 0 : maybe.filter(s => s.id != null && isLand((yours(p).battlefield ?? []).find(c => c.id === s.id))).map(s => Math.max(...s.options.map(x => x.length))).sort((a, b) => a - b).slice(0, returns).reduce((a, b) => a + b, 0);
  const most = total([...sure, ...maybe]) - lost;
  if (!unknown && (most < need || !covers(cost, [...sure, ...maybe]))) {
    return { verdict: 'UNPAYABLE', cost, why: most >= need
      ? `you owe ${need} mana (${cost}) and the colors fall short${options.now ? '' : ', even counting everything you could add'}` : `you owe ${need} mana (${cost}) and can have at most ${most} ${when}${options.now ? '' : ', even counting a land drop and everything in your hand that could add mana'}` };
  }
  // One land is about to go back to his hand: say which one that has to be, not that none of them goes.
  if (returns === 1 && !unknown) {
    const lands = maybe.filter(s => s.id != null && / isn't the land you return to your hand$/u.test(s.why ?? '') && isLand((yours(p).battlefield ?? []).find(c => c.id === s.id)));
    const without = land => [...sure, ...maybe.filter(s => s.id !== land.id)];
    const back = lands.filter(land => covers(cost, without(land)));
    if (lands.length && !back.length) return { verdict: 'UNPAYABLE', cost, why: `you owe ${need} mana (${cost}), and whichever land you return to your hand, the rest can't pay it ${when}, even counting everything you could add` };
    if (back.length) {
      const rest = maybe.filter(s => !lands.includes(s) && s.id !== back[0].id);
      const kept = [...sure, ...lands.filter(s => s !== back[0])];
      for (let i = rest.length - 1; i >= 0; i--) if (covers(cost, [...kept, ...rest.filter((_, j) => j !== i)])) rest.splice(i, 1);
      return { verdict: 'UNCERTAIN', cost, why: `${read} until you pick the land that goes back to your hand. It works only if the land you return to your hand is ${back.map(s => s.from).join(' or ')}${rest.length ? `, and ${[...new Set(rest.slice(0, 4).map(s => s.why))].join(', and ')}` : ''}` };
    }
  }
  // The fewest conditions that make it work, so he knows what it hangs on.
  const needed = [...maybe];
  for (let i = needed.length - 1; i >= 0; i--) if (covers(cost, [...sure, ...needed.filter((_, j) => j !== i)])) needed.splice(i, 1);
  const only = covers(cost, [...sure, ...needed]) ? needed.slice(0, 4).map(s => s.why) : [];
  return { verdict: 'UNCERTAIN', cost, why: `${read}. ${only.length ? `It works only if ${[...new Set(only)].join(', and ')}` : 'Some of your mana can\'t be read, so this can\'t say'}` };
}

// ---- the tracker ---------------------------------------------------------------------------------------------------

const OPEN = new Set(['pending', 'unconfirmed', 'owed', 'due', 'submitted']);
const clock = p => {
  const context = String(p?.context ?? '');
  const active = /\(([^()]*)\)/u.exec(context)?.[1] ?? null;
  return { turn: Number(/^T(\d+)/u.exec(context)?.[1] ?? NaN), active, key: `${/^T(\d+)/u.exec(context)?.[1]}|${active}`, early: /\b(?:Beginning|Untap|Upkeep)\b/u.test(context) && !/\bDraw\b/u.test(context) };
};

/** Lands he has played this turn, from the game log ("Steve turn 4:" ... "Steve played Forest"). 0 when it isn't his turn. */
export function landsPlayed(p, logText = '') {
  const name = yours(p)?.name;
  if (!name || clock(p).active !== name) return 0;
  const at = [...String(logText).matchAll(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} turn \\d+:`, 'gu'))].at(-1);
  return at ? String(logText).slice(at.index).split(`${name} played `).length - 1 : 0;
}

/** One seat's obligations, from what XMage shows. observe() returns what changed, for the receipts. */
export function createObligations() {
  const items = [];
  const seen = new Map();       // card name → its rules, for a spell that is only a name on the stack
  const settledEcho = new Set();
  const totals = { created: 0, countered: 0, unconfirmed: 0, discharged: 0, defaulted: 0, refused: 0 };
  let next = 1;
  let place = { n: null, turn: null };

  const event = (item, name, evidence) => {
    item.history.push({ event: name, ...place, evidence });
    if (Object.hasOwn(totals, name)) totals[name] += 1;
    return { event: name, id: item.id, source: item.source, kind: item.kind, cost: item.cost ?? item.other, fatal: item.fatal, status: item.status, evidence, ...place };
  };
  const add = (terms, fields) => {
    const item = { id: `o${next++}`, ...terms, ...fields, history: [] };
    items.push(item);
    return item;
  };
  const close = (item, status, name, evidence) => { item.status = status; return event(item, name, evidence); };

  function observe(p, { n = null, logText = '' } = {}) {
    const seat = yours(p);
    if (!seat || !p?.context) return [];
    const now = clock(p);
    place = { n, turn: now.turn };
    const out = [];
    for (const zone of ['hand', 'graveyard', 'exile', 'command_zone', 'battlefield']) for (const c of seat[zone] ?? []) if (c?.name && c.rules?.length) seen.set(c.name, c.rules);
    // The bridge leaves the stack out when it is empty; away from a priority stop a missing stack says nothing.
    const stack = Array.isArray(p.stack) ? p.stack : isPriority(p) ? [] : null;
    const mine = (stack ?? []).filter(s => s?.owner === seat.name);
    const countered = from => /\bcountered\b/iu.test(String(logText).slice(from ?? 0));
    const mineNow = now.active === seat.name;

    if (stack) {
      // Bills that arrived: the delayed trigger itself is on the stack.
      const bills = mine.filter(s => s.ability_text && /^:?\s*at the beginning of/iu.test(clean(s.ability_text)) && PACT.test(clean(s.ability_text)));
      const taken = new Set();
      for (const bill of bills) {
        const name = bill.source_card ?? bill.name;
        let item = items.find(i => i.kind === 'pact' && ['due', 'submitted'].includes(i.status) && i.bill === String(bill.source_id) && !taken.has(i));
        if (!item) {
          item = items.find(i => i.kind === 'pact' && ['owed', 'unconfirmed', 'pending'].includes(i.status) && i.source === name && !taken.has(i));
          if (!item) {
            item = add(readTerms({ name, rules: [clean(bill.ability_text).replace(/^:\s*/u, '')] })[0], { source: name, status: 'due', key: now.key });
            out.push(event(item, 'created', 'its trigger is on the stack; the spell was not seen resolving'));
          }
          item.status = 'due'; item.bill = String(bill.source_id); item.due_offset = logText.length;
          out.push(event(item, 'due', 'its trigger is on the stack'));
        }
        taken.add(item);
      }
      for (const item of items.filter(i => i.kind === 'pact' && ['due', 'submitted'].includes(i.status) && !taken.has(i))) {
        if (countered(item.due_offset)) out.push(close(item, 'ended', 'ended', 'the trigger left the stack while the game logged a counter, and you are still in the game'));
        else if (item.status === 'submitted') out.push(close(item, 'discharged', 'discharged', 'the trigger resolved after your payment, and you are still in the game'));
        else out.push(close(item, 'ended', 'ended', 'the trigger left the stack and you are still in the game'));
      }
      // Spells and abilities that will create one, while they wait to resolve.
      const making = new Map();
      for (const s of mine) {
        const text = clean(s.ability_text);
        if (s.ability_text && /^:?\s*at the beginning of/iu.test(text)) continue;
        const name = s.source_card ?? s.name;
        for (const terms of readTerms({ name, rules: s.ability_text ? [text] : seen.get(s.name) })) {
          if (BY_PERMANENT.has(terms.kind) || (s.ability_text && terms.kind !== 'end_step')) continue;
          const key = `${name}|${terms.kind}`;
          making.set(key, { name, terms, count: (making.get(key)?.count ?? 0) + 1 });
        }
      }
      for (const [key, m] of making) {
        const waiting = items.filter(i => i.status === 'pending' && i.making === key).length;
        for (let i = waiting; i < m.count; i++) out.push(event(add(m.terms, { source: m.name, status: 'pending', key: now.key, making: key, log_offset: logText.length }), 'pending', 'on the stack; owed only if it resolves'));
      }
      for (const key of new Set(items.filter(i => i.status === 'pending').map(i => i.making))) {
        const waiting = items.filter(i => i.status === 'pending' && i.making === key);
        for (const item of waiting.slice(0, waiting.length - (making.get(key)?.count ?? 0))) {
          const text = String(logText).slice(item.log_offset);
          const named = text.toLowerCase().includes(`${item.source.toLowerCase()} was countered`);
          item.key = now.key;
          if (named) out.push(close(item, 'countered', 'countered', `the game logged that ${item.source} was countered`));
          else if (countered(item.log_offset)) { item.status = 'unconfirmed'; out.push(event(item, 'unconfirmed', 'it left the stack while the game logged a counter without naming the spell')); }
          else if (item.kind === 'end_step' && items.some(i => i !== item && i.status === 'owed' && i.making === key && i.key === now.key)) { item.status = 'merged'; items.find(i => i !== item && i.status === 'owed' && i.making === key).times += 1; }
          else { item.status = 'owed'; item.times = 1; out.push(event(item, 'created', 'it left the stack and the game logged no counter')); }
        }
      }
    }

    // Permanents: owed for as long as they stay.
    if (Array.isArray(seat.battlefield)) {
      const here = new Map(seat.battlefield.map(c => [String(c.id), c]));
      for (const id of [...settledEcho]) if (!here.has(id)) settledEcho.delete(id);
      for (const [id, card] of here) {
        for (const terms of readTerms(card)) {
          if (!BY_PERMANENT.has(terms.kind) || (terms.kind === 'echo' && settledEcho.has(id))) continue;
          let item = items.find(i => OPEN.has(i.status) && i.permanent === id && i.kind === terms.kind);
          if (!item) {
            item = add(terms, { source: card.name, permanent: id, status: 'owed', key: now.key, each: terms.cost });
            out.push(event(item, 'created', `${card.name} is on your battlefield`));
          }
          const bill = mine.some(s => String(s.source_id) === id && /\bupkeep\b|\becho\b|\bunless you\b/iu.test(clean(s.ability_text)));
          if (terms.kind === 'cumulative' && item.each && item.status === 'owed' && !bill) {
            const age = Number(Object.entries(card.counters ?? {}).find(([k]) => k.toLowerCase() === 'age')?.[1] ?? 0);
            item.cost = addCosts(...Array(age + 1).fill(item.each)) ?? item.each.repeat(age + 1);
          }
          if (bill && item.status === 'owed') { item.status = 'due'; out.push(event(item, 'due', 'its trigger is on the stack')); }
          const passed = mineNow && now.key !== item.key && !now.early;
          if (passed && !bill) {
            item.key = now.key;
            const evidence = `your upkeep passed and ${card.name} is still in play`;
            if (terms.recurring) { item.status = 'owed'; out.push(event(item, 'paid', evidence)); }
            else { settledEcho.add(id); out.push(close(item, 'discharged', 'discharged', evidence)); }
          }
        }
      }
      for (const item of items) if (OPEN.has(item.status) && item.permanent && !here.has(item.permanent)) out.push(close(item, 'ended', 'ended', `${item.source} left your battlefield`));
    }

    for (const item of items) {
      if (!['owed', 'unconfirmed'].includes(item.status) || item.permanent || now.key === item.key) continue;
      if (item.kind === 'end_step') out.push(close(item, 'ended', 'ended', 'the end step passed'));
      else if (mineNow && !now.early && stack) out.push(close(item, 'ended', 'ended', 'your upkeep passed without its trigger, and you are still in the game'));
    }
    return out;
  }

  return {
    observe, totals, items,
    open: () => items.filter(i => OPEN.has(i.status)).map(({ history, ...item }) => ({ ...item })),
    /** He answered the bill. Submitted, not paid: XMage has the last word. */
    answered(p, args, { n = null } = {}) {
      const bill = billAsked({ ...p, obligations: items.filter(i => OPEN.has(i.status)) });
      const item = bill && items.find(i => i.id === bill.id);
      if (!item || !/^yes$/iu.test(String(args?.choice ?? ''))) return [];
      place = { n, turn: clock(p).turn };
      item.status = 'submitted';
      return [event(item, 'submitted', 'you answered yes; waiting for the game to confirm')];
    },
    /** The game is over. A fatal bill that was on the stack when he lost is the one that went unpaid. */
    finish({ winner = null, n = null } = {}) {
      place = { n, turn: place.turn };
      return items.filter(i => i.fatal && ['due', 'submitted'].includes(i.status)).map(item => (winner === 'opponent'
        ? close(item, 'defaulted', 'defaulted', 'the game ended in a loss while its trigger was resolving')
        : close(item, 'ended', 'ended', 'the game ended first')));
    },
  };
}

// ---- what he is told, and what is refused --------------------------------------------------------------------------

const debtsOf = p => (p?.obligations ?? []).filter(d => d.kind !== 'end_step');
const nextDebts = p => debtsOf(p).filter(d => !['due', 'submitted'].includes(d.status));
const safeSeat = seat => (seat?.battlefield ?? []).some(c => rulesOf(c).some(r => CANT_LOSE.test(r)));
const price = d => d.cost ?? d.other;
const sentence = text => `${text[0].toUpperCase()}${text.slice(1)}`;
const STATE = { pending: ' (on the stack: owed only if it resolves)', unconfirmed: " (may have been countered: the game didn't say which spell was)", due: ' (due now)', submitted: ' (payment sent, not confirmed yet)' };

/** The bill this yes/no question asks him to pay, or null. */
export function billAsked(p) {
  if (p?.response_type !== 'boolean' || isPriority(p) || !p.obligations) return null;
  const message = String(p.message ?? '');
  const top = (p.stack ?? [])[0];
  const seat = yours(p);
  if (!top || top.owner !== seat?.name) return null;
  const due = p.obligations.filter(d => ['due', 'submitted'].includes(d.status) && (d.bill ?? d.permanent) === String(top.source_id));
  const asked = new RegExp(`^Pay ${MANA}\\s*\\?`, 'iu').exec(message)?.[1];
  const item = due.find(d => asked && d.cost && addCosts(asked) === addCosts(d.cost)) ?? (due.length === 1 && asked && due[0].kind === 'cumulative' ? due[0] : null);
  return item ? { ...item, cost: asked } : null;
}

/** This yes/no is a payment that loses him the game if it isn't made. Read from the stack too, in case the debt wasn't tracked. */
export function fatalBill(p) {
  if (billAsked(p)?.fatal) return true;
  const top = (p?.stack ?? [])[0];
  return p?.response_type === 'boolean' && /^Pay\b/iu.test(String(p.message ?? '')) && !!top && top.owner === yours(p)?.name
    && /\bif you don't, you lose the game\b/iu.test(String(top.ability_text ?? ''));
}

/** Evidence, not intent, that this turn wins: an attack that is lethal through every block. */
export function winEvidence(p, card = null) {
  const lethal = lethalAttackLines({ ...p, obligations: undefined })[0];
  if (lethal) return lethal;
  // A Pact that destroys a creature can be what makes the attack lethal: check each blocker it could legally remove.
  const text = rulesOf(card).join('\n');
  const kills = /\bdestroy target (nonblack |nonartifact )?creature\b/iu.exec(text);
  if (!kills) return null;
  const foe = (p.board ?? []).find(s => s && !s.is_you);
  for (const c of foe?.battlefield ?? []) {
    if (!isCreature(c) || rulesOf(c).some(r => /\b(?:hexproof|shroud|ward|indestructible|protection from)\b/iu.test(r))) continue;
    const known = catalogCard(c.name);
    if (/nonblack/iu.test(kills[1] ?? '') && (!known || /B/u.test(String(known.cost ?? '')))) continue;
    if (/nonartifact/iu.test(kills[1] ?? '') && typed(c, 'artifact')) continue;
    const board = p.board.map(s => (s === foe ? { ...s, battlefield: s.battlefield.filter(x => x !== c) } : s));
    const line = lethalAttackLines({ ...p, board })[0];
    if (line) return `With ${c.id} ${c.name} destroyed: ${line}`;
  }
  return null;
}

function castCard(p, choice) {
  if (!isPriority(p)) return null;
  const c = (p.choices ?? []).find(x => x.action === 'cast' && String(x.id ?? x.index) === String(choice));
  if (!c) return null;
  const seat = yours(p);
  const card = ['hand', 'graveyard', 'exile', 'command_zone'].flatMap(zone => seat?.[zone] ?? []).find(x => String(x.id) === String(c.id));
  return { ...c, ...card, rules: card?.rules ?? c.rules };
}

/** The deal on one card: its terms and whether he could pay them, with everything he already owes then. */
function underwrite(p, card) {
  const terms = readTerms(card).filter(t => t.kind !== 'end_step');
  if (!terms.length) return null;
  const debts = terms.map(t => ({ ...t, source: card.name, status: 'owed' }));
  const fatal = debts.some(d => d.fatal);
  const already = nextDebts(p).filter(d => !fatal || d.fatal);
  const verdict = assess([...already, ...debts], p, { casting: card });
  return { terms, fatal, already, ...verdict, win: fatal && verdict.verdict === 'UNPAYABLE' ? winEvidence(p, card) : null };
}

/** Why this cast is refused, or null: it makes a fatal debt he can't pay, and nothing on the board wins this turn. */
export function obligationRefusal(p, choice) {
  if (!p?.obligations) return null;
  const card = castCard(p, choice);
  if (!card || safeSeat(yours(p))) return null;
  const deal = underwrite(p, card);
  if (!deal?.fatal || deal.verdict !== 'UNPAYABLE' || deal.win) return null;
  return `${card.name} would lose you the game: ${deal.why}${deal.already.length ? ` (with what you already owe for ${deal.already.map(d => d.source).join(' and ')})` : ''}. Meaning to win this turn doesn't change that; only an attack that is already lethal would.`;
}

/**
 * A search for a card while a fatal debt is owed (environment 99): what each card offered does to paying it. The Pact
 * itself could be paid for by fetching Dryad Arbor; the Titan he took made it a loss. Null when it changes nothing.
 */
export function pickOutcomes(p) {
  const fatal = nextDebts(p).filter(d => d.fatal);
  const seat = yours(p);
  if (!fatal.length || !seat || p.action_type !== 'GAME_TARGET' || safeSeat(seat) || !/^select\b[^.]*\bcard\b/iu.test(String(p.message ?? ''))) return null;
  // Cards from outside the zones he can see: a library search. A discard or a graveyard pick isn't this question.
  const seen = new Set((p.board ?? []).flatMap(s => ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone'].flatMap(z => (Array.isArray(s?.[z]) ? s[z] : []).map(c => String(c.id)))));
  const cards = (p.choices ?? []).filter(c => c.target_type === 'card');
  const search = (p.stack ?? [])[0];
  const text = search ? (search.ability_text ? clean(search.ability_text) : rulesOf(search).join('\n')) : '';
  if (!cards.length || cards.some(c => seen.has(String(c.id))) || !/\bsearch your library\b[^.]*\binto your hand\b/iu.test(text)) return null;
  if (assess(fatal, p).verdict === 'PAYABLE') return null;
  const judge = extra => assess(fatal, { ...p, board: p.board.map(s => (s === seat ? { ...s, hand: [...(Array.isArray(s.hand) ? s.hand : []), ...extra] } : s)) });
  const byName = new Map();
  const picks = cards.map(c => {
    if (!byName.has(c.name)) {
      const known = catalogCard(c.name);
      const types = String(known?.type ?? '').split(/\s+—\s+/u)[0].split(/\s+/u).filter(Boolean);
      byName.set(c.name, known ? judge([{ id: c.id, name: c.name, mana_cost: known.cost ?? '', card_types: types, rules: String(known.text ?? '').split('\n') }]) : { verdict: 'UNCERTAIN', why: "this card isn't in the catalog" });
    }
    return { id: String(c.id ?? c.index), name: c.name, ...byName.get(c.name) };
  });
  const none = judge([]);
  if (picks.every(x => x.verdict === 'UNPAYABLE') || (picks.every(x => x.verdict !== 'UNPAYABLE') && none.verdict !== 'UNPAYABLE') || winEvidence(p)) return null;
  return { fatal, picks, none };
}

/** Why this pick (or taking nothing) is refused: it leaves a fatal debt unpayable when another card offered would not. */
export function pickRefusal(p, choice) {
  const found = p?.obligations?.length ? pickOutcomes(p) : null;
  if (!found) return null;
  const pick = choice === 'no' ? { name: 'Taking nothing', ...found.none } : found.picks.find(x => x.id === String(choice));
  if (pick?.verdict !== 'UNPAYABLE') return null;
  const saves = [...new Map(found.picks.filter(x => x.verdict !== 'UNPAYABLE').map(x => [x.name, x])).values()];
  return `${pick.name} loses you the game: ${pick.why}, for ${found.fatal.map(d => d.source).join(' and ')}. These leave you able to pay: ${saves.map(x => `${x.id} ${x.name}`).join(', ')}.`;
}

/** The same, shown with the choices. */
export function pickLines(p) {
  const found = p?.obligations?.length ? pickOutcomes(p) : null;
  if (!found) return [];
  const named = list => [...new Map(list.map(x => [x.name, x])).values()];
  return [`⚠ You owe ${found.fatal.map(d => `${d.source} ${price(d)}`).join(' and ')} at your next upkeep, or you lose the game. What each card you take does to that:`,
    ...named(found.picks.filter(x => x.verdict !== 'UNPAYABLE')).map(x => `- ${x.id} ${x.name}: you can still pay. ${x.why.replace(/^you owe [^.]*\. /u, '')}.`),
    ...(found.picks.some(x => x.verdict === 'UNPAYABLE') ? [`- ${named(found.picks.filter(x => x.verdict === 'UNPAYABLE')).map(x => x.name).join(', ')}: you can't pay, and you lose the game. Refused.`] : [])];
}

/** Answering "no" to a fatal bill. Refused unless the payment is out of reach anyway. */
export function defaultRefusal(p) {
  const bill = billAsked(p);
  if (!bill?.fatal || safeSeat(yours(p))) return null;
  if (assess([bill], p, { now: true }).verdict === 'UNPAYABLE') return null;
  return `"no" loses you the game: this is the payment for ${bill.source}. Answer "yes" to pay ${bill.cost}.`;
}

/** Paying a smaller bill first with the mana a fatal one due now needs: what the two come to, or null. */
function starves(p, bill) {
  if (!bill || bill.fatal || !bill.cost || safeSeat(yours(p))) return null;
  const fatal = debtsOf(p).filter(d => d.fatal && d.status === 'due' && d.id !== bill.id);
  if (!fatal.length || assess(fatal, p, { now: true }).verdict === 'UNPAYABLE') return null;
  const both = assess([...fatal, bill], p, { now: true });
  return both.verdict === 'UNPAYABLE' ? { fatal, why: both.why } : null;
}

/** Answering "yes" to a bill he can only pay by losing the game to another one due in the same upkeep. */
export function starvingRefusal(p) {
  const bill = billAsked(p);
  const short = starves(p, bill);
  return short && `paying ${bill.source} now would lose you the game: ${short.fatal.map(d => `${d.source} (${d.cost})`).join(' and ')} is due this upkeep too, and with both ${short.why}. Answer "no": you ${bill.loss} and keep the mana.`;
}

/** The OBLIGATIONS section: what the game will collect, and whether he can pay it all. */
export function obligationLines(p) {
  const open = p?.obligations ?? [];
  if (!open.length) return [];
  const out = ['The game will collect these. They are not goals: you can\'t drop them.'];
  for (const d of open) {
    out.push(d.kind === 'end_step' ? `- ${d.source}: at the next end step, ${d.loss}${d.times > 1 ? ` (${d.times} of these)` : ''}. Use it this turn.${d.status === 'pending' ? STATE.pending : ''}`
      : `- ${d.source}: ${d.cost ? `pay ${d.cost}` : d.other} at your ${['due', 'submitted'].includes(d.status) ? 'upkeep' : d.when === 'every upkeep' ? 'next upkeep (it comes back every upkeep)' : 'next upkeep'}, or ${d.loss}.${STATE[d.status] ?? ''}`);
  }
  const next = nextDebts(p);
  if (next.length) {
    const all = assess(next, p);
    out.push(`${next.length > 1 ? 'All of it together' : 'Payment'}: ${all.verdict}. ${sentence(all.why)}.`);
    const fatal = next.filter(d => d.fatal);
    if (fatal.length && fatal.length < next.length && all.verdict !== 'PAYABLE') {
      const first = assess(fatal, p);
      out.push(`Pay what loses the game first (${fatal.map(d => d.source).join(', ')}): ${first.verdict}. ${sentence(first.why)}.`);
    }
    if (fatal.length) out.push(assess(fatal, p).verdict === 'UNPAYABLE' ? '⚠ You lose at your next upkeep unless you win before it or find the mana.'
      : 'Your permanents untap before that upkeep, so mana you spend this turn comes back. A land or mana source you lose or sacrifice does not.');
  }
  return out;
}

/** The whole price of the cards he could cast now (or holds, for the planner). */
export function underwritingLines(p, { hand = false } = {}) {
  if (!p?.obligations) return [];
  const seat = yours(p);
  const cards = hand ? (seat?.hand ?? []) : (p.choices ?? []).filter(c => c.action === 'cast').map(c => castCard(p, c.id ?? c.index)).filter(Boolean);
  const out = [];
  const said = new Set();
  for (const card of cards) {
    if (said.has(card.name)) continue;
    const deal = underwrite(p, card);
    if (!deal) continue;
    said.add(card.name);
    const refused = deal.fatal && deal.verdict === 'UNPAYABLE' && !deal.win && !safeSeat(seat);
    out.push(`${card.id} ${card.name} costs ${card.mana_cost || '{0}'} now, and then: ${deal.terms.map(t => `${t.cost ? `pay ${t.cost}` : t.other} at your ${t.when === 'every upkeep' ? 'next upkeep and every one after' : 'next upkeep'}, or ${t.loss}`).join('; ')}. ${deal.verdict}: ${deal.why}.${
      refused ? ' Casting it now is refused.' : deal.win ? ` You lose next upkeep unless you win this turn. ${deal.win}` : deal.fatal && deal.verdict === 'UNCERTAIN' ? ' If that fails, you lose the game.' : ''}`);
  }
  return out;
}

/** At the bill itself: what each answer does. */
export function billLines(p) {
  const bill = billAsked(p);
  if (!bill) return [];
  // A payment already sent has spent its mana, so it isn't added again.
  const due = debtsOf(p).filter(d => d.status === 'due' || d.id === bill.id);
  const one = assess([bill], p, { now: true });
  const out = [`This is the payment for ${bill.source}. "no" means ${bill.loss}. "yes" pays ${bill.cost}. ${one.verdict}: ${one.why}.`];
  if (due.length > 1) {
    const all = assess(due.map(d => (d.id === bill.id ? { ...d, cost: bill.cost } : d)), p, { now: true });
    out.push(`${due.length} payments are due this upkeep: ${due.map(d => `${d.source} ${price(d)}`).join(', ')}. Together: ${all.verdict}. ${sentence(all.why)}.`);
  }
  const short = starves(p, bill);
  if (short) out.push(`⚠ Say "no" here. Keep the mana for ${short.fatal.map(d => d.source).join(' and ')}, or you lose the game.`);
  return out;
}

/** Choices that give up mana a fatal debt needs. A warning: he may have a reason. */
export function threatLines(p) {
  const fatal = nextDebts(p).filter(d => d.fatal);
  if (!fatal.length || !isPriority(p)) return [];
  const before = assess(fatal, p);
  if (before.verdict === 'UNPAYABLE') return [];
  const seat = yours(p);
  const out = [];
  for (const c of p.choices ?? []) {
    if (c.action !== 'activate') continue;
    const card = (seat?.battlefield ?? []).find(x => String(x.id) === String(c.id));
    const gone = card && (c.playable_abilities ?? rulesOf(card)).map(plain).find(a => /^[^:]*\bsacrifice (?:\{this\}|this\b)/iu.test(a.replaceAll(card.name, '{this}')));
    if (!gone || FINDS_LAND.test(rulesOf(card).join('\n'))) continue;
    const board = p.board.map(s => (s === seat ? { ...s, battlefield: s.battlefield.filter(x => x !== card) } : s));
    const after = assess(fatal, { ...p, board });
    if (after.verdict !== before.verdict) out.push(`⚠ Sacrificing ${c.id} ${c.name} changes what you owe for ${fatal.map(d => d.source).join(' and ')} from ${before.verdict} to ${after.verdict}: ${after.why}.`);
  }
  return out;
}
