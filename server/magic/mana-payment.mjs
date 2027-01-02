import { cardByName, loadCatalog } from './catalog.mjs';
import { restrictionAllows } from './payment-context.mjs';

const SOURCE_ENTRY = /^p\d+(?::[WUBRGC])?$/u;

export const hasPayment = reply => reply?.mana_plan !== undefined || reply?.auto_tap !== undefined;
/** Environment 118: "auto_tap": true with no plan only says what happens anyway, so it is no payment request. */
export const withoutLoneAutoTap = reply => {
  if (reply?.mana_plan !== undefined || String(reply?.auto_tap) !== 'true') return reply;
  const { auto_tap: _, ...rest } = reply;
  return rest;
};
export const paymentFields = reply => Object.fromEntries(['mana_plan', 'auto_tap']
  .filter(key => reply?.[key] !== undefined).map(key => [key, reply[key]]));

export function castChoice(p, choice) {
  return p?.action_type === 'GAME_SELECT' && (p.choices ?? []).find(card =>
    card.action === 'cast' && [card.id, card.index].some(key => key != null && String(key) === String(choice)));
}

/**
 * Environment 112: an activated ability's mana cost can be paid with named lands too. Formidable Speaker's {1} was refused a
 * plan twice, which passed the main phase, and auto-tap then took Sunken Citadel instead of the basic Forest: one mana
 * short of Primeval Titan (2026-12-30_19-59-51, round 6). Only where one ability is on offer, because the bridge would
 * take the first of several. `taps` says the source taps itself for the ability, so it can't also pay for it.
 * Environment 118: a keyword repeats its cost in its reminder text ("Level up {1}{G} ({1}{G}: Put a level counter ..."), so
 * the cost is read only before the parenthesis. Joraga Treespeaker was billed {1}{G}{1}{G} (2026-12-31_18-39-04 #32).
 */
export function abilityChoice(p, choice) {
  const card = p?.action_type === 'GAME_SELECT' && (p.choices ?? []).find(card =>
    card.action === 'activate' && [card.id, card.index].some(key => key != null && String(key) === String(choice)));
  if (!card || card.playable_abilities?.length !== 1 || card.also?.length) return null;
  const text = String(card.playable_abilities[0]).replace(/<[^>]*>/gu, '');
  const colon = text.search(/:(?!\/\/)/u);
  if (colon < 0 || /^cast\s/iu.test(text)) return null;
  const paid = text.slice(0, colon), cost = (paid.replace(/(\}\s*)\([\s\S]*$/u, '$1').match(/\{[^}]+\}/gu) ?? []).filter(s => !/^\{[TQE]\}$/u.test(s)).join('');
  return cost ? { ...card, mana_cost: cost, ability: true, taps: /\{T\}/u.test(paid) } : null;
}
/** The spell or ability a mana plan would pay for. */
export const paidChoice = (p, choice) => castChoice(p, choice) || abilityChoice(p, choice);

const own = board => board?.find(player => player.is_you === true);
const lands = board => own(board)?.battlefield ?? [];
const isUntapped = card => card?.tapped === false;

/**
 * A spell with an optional extra cost the game asks about after the cast starts (kicker, buyback, entwine). All six
 * kicked casts with a plan on record were cancelled: the plan could name only the printed cost's sources, and with
 * auto-tap off nothing was left to pay the kicker (2026-12-25_18-52-54 #42, environment 94).
 */
const EXTRA_COST = /^(?:Multikicker|Kicker|Buyback|Entwine|Replicate|Squad|Offspring|Escalate)\b[^\n]*?\{|\byou may pay an additional \{/imu;
export function hasExtraCost(cast, board) {
  const seat = own(board);
  const card = [...(seat?.hand ?? []), ...(seat?.graveyard ?? []), ...(seat?.exile ?? [])].find(c => c.id === cast?.id);
  return EXTRA_COST.test((cast?.rules ?? card?.rules ?? []).join('\n').replace(/<[^>]+>/gu, ''));
}

/**
 * Environment 101: XMage offers only the Warp cast ("Cast Pinnacle Emissary with Warp") when the full cost can't be paid,
 * and sends the full cost with it. The cast line said "not payable" for casts that went through (2026-12-26_16-29-08 #44, #48, #66).
 */
export const warpOnly = choice => choice?.action === 'cast' && choice.playable_abilities?.length > 0
  && choice.playable_abilities.every(ability => /^Cast .+ with Warp$/u.test(String(ability)));
export const warpCost = rules => (rules ?? []).map(rule => /^Warp ((?:\{[^}]+\})+)/u.exec(String(rule))?.[1]).find(Boolean) ?? null;

export function commandZoneCast(p, choice) {
  if (p?.action_type !== 'GAME_SELECT' || choice?.id == null) return null;
  const abilities = choice.playable_abilities ?? [];
  if (choice.action !== 'cast' && !(choice.action === 'activate' && abilities.length
    && abilities.every(ability => /^cast\s/iu.test(ability)))) return null;
  const seat = own(p.board);
  const card = seat?.command_zone?.find(card => String(card.id) === String(choice.id));
  if (!card) return null;
  const printed = card.mana_cost ?? choice.mana_cost;
  const castRule = (card.rules ?? []).map(rule => /^Commander (\d+) times? played from the command zone\.?$/iu.exec(rule)).find(Boolean);
  const casts = castRule ? Number(castRule[1]) : (seat.commanders?.length ?? seat.command_zone.length) === 1 ? seat.commander_tax ?? 0 : null;
  const tax = Number.isSafeInteger(casts) && casts >= 0 ? casts * 2 : null;
  return { card, cost: printed && tax != null ? (tax ? `{${tax}}${printed}` : printed) : null, printed, tax };
}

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
const ACTIVATED_MANA = /^([^:]+):\s*Add\s+(.+)$/iu;
const STORAGE_MANA = /^\{T\}, Remove (?:any number of|X) storage counters? from .+: Add \{C\} for each storage counter removed this way\.?$/iu;
const BASIC_MANA = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };
const MANA_COLORS = ['W', 'U', 'B', 'R', 'G'];
const symbols = text => [...text.matchAll(/\{([WUBRGC])\}/gu)].map(match => match[1]);
const permanentName = name => String(name ?? '').toLowerCase().replace(/[-\u2010-\u2015]/gu, ' ');
const normalizeAbility = (line, card) => String(line).trim().replaceAll('{this}', card.name).replace(/\.$/u, '')
  .replace(/^Metalcraft (?:&mdash;|—) (?=\{T\})/u, '');
const manaRules = card => (card.rules ?? []).map(line => normalizeAbility(line, card))
  .filter(line => !/^\(/u.test(line) && ACTIVATED_MANA.test(line));

export function hasActivatedMana(card) {
  return manaRules(card).length > 0;
}

export const floatingMana = seat => Object.entries(seat?.mana_pool ?? {})
  .flatMap(([color, count]) => /^[WUBRGC]$/u.test(color) && Number.isSafeInteger(Number(count)) && count > 0
    ? Array(Number(count)).fill(color) : []);

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };

/**
 * Environment 101: the colors among his legendary creatures and planeswalkers (Mox Amber), or null when one of them
 * can't be read. A double-faced card's catalog colors cover both faces, so only the bridge's color counts for it.
 */
function legendaryColors(battlefield) {
  const colors = new Set();
  for (const card of battlefield) {
    const walker = card.card_types.includes('Planeswalker');
    if (!walker && !card.card_types.includes('Creature')) continue;
    const known = catalogCard(card.name);
    if (!walker && !known && card.token) continue;
    if (!walker && !known) return null;
    if (!walker && !/\bLegendary\b/u.test(String(known.type).split(' // ')[0])) continue;
    const own = card.colors ?? (known && !/ \/\/ /u.test(known.name) ? known.colors : null);
    if (own == null) return null;
    for (const color of String(own).toUpperCase()) if (MANA_COLORS.includes(color)) colors.add(color);
  }
  return [...colors];
}

/**
 * Production options for one activation of each ability, using only facts present in the seat snapshot. With `spell`
 * (environment 83, payment-context.mjs) a spend restriction is judged against it: Eldrazi Temple's {C}{C} counts for a
 * colorless Eldrazi spell and is refused for anything else; a chosen-type land's colored mana counts only for a
 * creature spell of its chosen type. Without a spell, or a restriction it can't read, the ability stays unverified.
 */
const COLOR_LETTERS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const chosenColor = card => COLOR_LETTERS[(card.rules ?? []).map(rule => /^Chosen color:\s*(\w+)/iu.exec(String(rule))?.[1]).find(Boolean)?.toLowerCase()] ?? null;

// Environment 113: the bridge writes the commander's colors under Command Tower and Arcane Signet. Unread, a spell they could
// pay for was only "maybe payable" to every brain in a Commander game (table bb07, 2026-12-30).
const commanderColors = card => symbols((card.rules ?? []).map(rule => /^Your commander's colors: (.+)$/iu.exec(String(rule))?.[1]).find(Boolean) ?? '');

export function liveManaAbilities(card, battlefield = [], spell = null) {
  const rules = manaRules(card);
  const basic = Object.hasOwn(BASIC_MANA, card.name) ? BASIC_MANA[card.name] : null;
  if (!rules.length && basic) rules.push(`{T}: Add {${basic}}`);
  return rules.map(line => {
    const [, cost, written] = ACTIVATED_MANA.exec(line);
    // Environment 109: "one mana of the chosen color" with its color on the card (Sunken Citadel).
    const effect = written.replace(/^(one|two|three) mana of the chosen color/iu, (all, n) =>
      chosenColor(card) ? `{${chosenColor(card)}}`.repeat({ one: 1, two: 2, three: 3 }[n.toLowerCase()]) : all);
    const base = { line, cost, options: null };
    if (/\{T\}/u.test(cost) && (card.tapped || sickCreature(card))) return { ...base, options: [], unavailable: true };
    if (STORAGE_MANA.test(line)) {
      const count = Number(Object.entries(card.counters ?? {}).find(([key]) => key.toLowerCase() === 'storage')?.[1] ?? 0);
      if (!Number.isSafeInteger(count) || count < 0) return base;
      // When checking affordability, the most counters dominates the smaller amounts. The actual amount is a later choice.
      return { ...base, options: [Array(count).fill('C')], storage: count };
    }
    if (cost === '{T}' && /^\{G\} for each Elf you control$/iu.test(effect)) {
      const count = (card.rules ?? []).map(rule => /^Elves you control: (\d+)$/iu.exec(rule)).find(Boolean);
      if (count && Number(count[1]) <= battlefield.length) return { ...base, options: [Array(Number(count[1])).fill('G')] };
    }
    const sacrificeTarget = /^(?:\{T\}, )?Sacrifice (.+)$/u.exec(cost)?.[1];
    const sacrifice = sacrificeTarget === card.name || /^this (?:artifact|creature|permanent)$/u.test(sacrificeTarget ?? '');
    // Environment 89: Horizon Canopy's "{T}, Pay 1 life" and Gemstone Mine's "{T}, Remove a mining counter" are read. The
    // bridge pays through both; unread, they made cast lines say "they make 0; missing {G}" (2026-12-24_12-37-01 #4).
    const life = /^\{T\}, Pay (\d+) life$/iu.exec(cost);
    const counter = /^\{T\}, Remove (?:a|an|one) ([\w+/-]+) counter from .+$/iu.exec(cost);
    if (life || counter) {
      const left = counter && Number(Object.entries(card.counters ?? {}).find(([key]) => key.toLowerCase() === counter[1].toLowerCase())?.[1] ?? 0);
      if (counter && !(left > 0)) return { ...base, options: [], unavailable: true };
      const made = effect.replace(/\. If there are no \S+ counters on .+, sacrifice .+$/iu, '');
      const extra = life ? `pay ${life[1]} life` : `removes a ${counter[1]} counter, ${left} left`;
      if (/^one mana of any (?:one )?color$/iu.test(made)) return { ...base, options: MANA_COLORS.map(color => [color]), condition: extra };
      if (/^(?:\{[WUBRGC]\})+$/u.test(made)) return { ...base, options: [symbols(made)], condition: extra };
      if (/^\{[WUBRGC]\}(?:,? (?:or )?\{[WUBRGC]\})+$/u.test(made)) return { ...base, options: symbols(made).map(color => [color]), condition: extra };
      return base;
    }
    if (cost !== '{T}' && !sacrifice) {
      // Castle Garenbrig's six {G}: whatever it costs, creature-only mana can't pay a bill.
      const only = spell?.bill && /^((?:\{[WUBRGC]\})+)\. Spend this mana only (.+)$/u.exec(effect);
      return only && restrictionAllows(only[2], spell, card) === false
        ? { ...base, options: [], refused: true, restriction: `only ${only[2]}`, allowed: false, production: [symbols(only[1])] } : base;
    }
    // Environment 101: Mox Amber and Mox Opal. Unread, a {5}{U} Kappa Cannoneer said "maybe payable" with five mana's worth
    // on the table and was cancelled twice (2026-12-26_18-11-19 #132, #148).
    const seen = battlefield.length > 0 && battlefield.every(permanent => Array.isArray(permanent.card_types));
    if (/^one mana of any color among legendary creatures and planeswalkers you control$/iu.test(effect)) {
      const made = seen ? legendaryColors(battlefield) : null;
      return made == null ? base : made.length ? { ...base, options: made.map(color => [color]) } : { ...base, options: [], unavailable: true };
    }
    if (/^one mana of any color\. Activate only if you control three or more artifacts$/iu.test(effect)) {
      if (!seen) return base;
      return battlefield.filter(permanent => permanent.card_types.includes('Artifact')).length >= 3
        ? { ...base, options: MANA_COLORS.map(color => [color]) } : { ...base, options: [], unavailable: true };
    }
    if (/Activate only if you control seven or more lands/iu.test(effect) &&
      battlefield.filter(permanent => permanent.is_land || permanent.card_types?.includes('Land') ||
        Object.hasOwn(BASIC_MANA, permanent.name)).length < 7) return { ...base, options: [], unavailable: true };
    const spend = /^(.+?)\. Spend this mana only (.+)$/u.exec(effect);
    if (spend && spell) {
      const allowed = restrictionAllows(spend[2], spell, card);
      const fixedSpend = /^((?:\{[WUBRGC]\})+)$/u.exec(spend[1]);
      const anySpend = /^(one|two|three) mana of any (?:one )?color$/iu.exec(spend[1]);
      const options = fixedSpend ? [symbols(fixedSpend[1])]
        : anySpend ? MANA_COLORS.map(color => Array({ one: 1, two: 2, three: 3 }[anySpend[1].toLowerCase()]).fill(color)) : null;
      const restriction = `only ${spend[2]}`;
      if (options && allowed === true) return { ...base, options, sacrifice, restriction, allowed: true };
      if (options && allowed === false) return { ...base, options: [], refused: true, restriction, allowed: false, production: options };
      return { ...base, condition: `${spend[1]} ${restriction}` };
    }
    const damage = /\. (.+ deals \d+ damage to you)$/u.exec(effect);
    const unrestricted = damage ? effect.slice(0, damage.index) : effect;
    const fixed = /^((?:\{[WUBRGC]\})+)(?:\. If (.+), add ((?:\{[WUBRGC]\})+) instead)?$/u.exec(unrestricted);
    if (fixed) {
      const names = fixed[2]?.replace(/^you control /u, '').split(/,? and /u).map(name => permanentName(name.replace(/^an? /u, '')));
      // These are named-permanent conditions. Other conditions stay unknown.
      if (names && !names.every(name => /^urza's (?:mine|power plant|tower)$/u.test(name))) {
        const original = symbols(fixed[1]);
        const alternative = symbols(fixed[3]);
        const minimum = original.filter((color, index) => alternative[index] === color);
        return { ...base, options: [minimum], uncertain: true, condition: `${fixed[3]} instead if ${fixed[2]} (not visible)` };
      }
      const production = names?.every(name => battlefield.some(permanent => permanentName(permanent.name) === name))
        ? fixed[3] : fixed[1];
      return { ...base, options: [symbols(production)], sacrifice, ...(damage && { condition: damage[1] }) };
    }
    if (/^one mana of any color in your commander's color identity$/iu.test(effect)) {
      const colors = commanderColors(card);
      return colors.length ? { ...base, options: colors.map(color => [color]), sacrifice } : base;
    }
    const any = /^(one|two|three) mana of any (?:one )?color$/iu.exec(effect);
    if (any) {
      const count = { one: 1, two: 2, three: 3 }[any[1].toLowerCase()];
      return { ...base, options: MANA_COLORS.map(color => Array(count).fill(color)), sacrifice };
    }
    if (/^\{[WUBRGC]\}(?:,? (?:or )?\{[WUBRGC]\})+$/u.test(unrestricted)) {
      return { ...base, options: symbols(unrestricted).map(color => [color]), sacrifice, ...(damage && { condition: damage[1] }) };
    }
    const restricted = /^((?:\{[WUBRGC]\})+)\. Spend this mana only (.+)$/u.exec(effect);
    return restricted ? { ...base, condition: `${restricted[1]} only ${restricted[2]}` } : base;
  });
}

export function liveMana(seat, exclude = null, spell = null) {
  if (!Array.isArray(seat?.battlefield)) return { pool: floatingMana(seat), sources: [], unknown: true };
  const battlefield = seat.battlefield;
  const sources = battlefield.filter(card => card !== exclude).map(card => ({
    card, abilities: liveManaAbilities(card, battlefield, spell).filter(ability => !ability.unavailable),
  }));
  return { pool: floatingMana(seat), sources, unknown: sources.some(({ card, abilities }) =>
    abilities.some(ability => ability.options === null || ability.uncertain) ||
    (!card.tapped && (card.is_land || card.card_types?.includes('Land')) && !(card.rules?.length || Object.hasOwn(BASIC_MANA, card.name))))
    || battlefield.some(card => card.rules?.some(rule => /\b(?:whenever|if)\b.*\b(?:taps?|tapped)\b.*\b(?:add|produces?|mana pool)\b/iu.test(rule))) };
}

export function manaOptions(sources) {
  return sources.map(({ abilities }) => abilities.flatMap(ability => ability.options ?? []))
    .filter(options => options.some(option => option.length));
}

/**
 * A payment XMage asks for outside a cast (environment 109): "Pay {2}{G}{G}?" for a Pact, "Pay {1}?" for a tax. Kept from the
 * question until the next priority stop, so the "which mana" questions that follow can say what they pay for. OSS thought
 * its Pact's mana was for Leyline of the Guildpact and lost with exactly enough lands (2026-12-30_05-29-32 #91).
 */
export function billInProgress(bill, p) {
  if (p?.action_type === 'GAME_SELECT' || p?.casting) return null;
  const cost = p?.response_type === 'boolean' ? /^Pay ((?:\{[^}]+\})+)/u.exec(String(p.message ?? ''))?.[1] : null;
  if (!cost) return bill ?? null;
  const seat = (p.board ?? []).find(s => s?.is_you);
  const top = (p.stack ?? [])[0];
  const name = top?.source_card ?? top?.name ?? null;
  const field = (seat?.battlefield ?? []).filter(c => !c.tapped && c.id != null);
  return { name: name ?? 'this payment', action: 'bill', cost, spell: { name, bill: true },
    fatal: /\bif you don't, you lose the game\b/iu.test(String(top?.ability_text ?? '')),
    untapped: field.map(c => String(c.id)), manaSources: field, initialMana: floatingMana(seat) };
}

const MANA_PROMPT = /^Choose which mana to produce from (.+?) \(/u;
export function pendingMana(p, casting = p?.casting ?? p?.bill) {
  const message = String(p?.message ?? '');
  const pickerName = /^Choose spell or ability to play: (.+)$/u.exec(message)?.[1];
  // Older bridge formatting misses descriptions such as "Add one mana of any color".
  const picker = Boolean(p.action_type === 'GAME_CHOOSE_ABILITY' && pickerName && (p.casting ? p.casting.action === 'cast' : p.bill)
    && p.choices?.length && p.choices.every(choice => ACTIVATED_MANA.test(String(choice.description ?? ''))));
  const name = MANA_PROMPT.exec(message)?.[1] ?? (picker ? pickerName : null);
  if (!name) return null;
  const seat = own(p.board);
  const field = seat?.battlefield ?? [];
  const matches = field.filter(card => card.name === name && !card.tapped && !sickCreature(card));
  // Same-name permanents can have different counters. Text ties a choice to an ability, not to an object ID.
  // Environment 85: copies with the same rules, counters and chosen type are interchangeable for paying, so any of them
  // stands for the one being tapped. Two Unclaimed Territories on Eldrazi left both modes "unverified" in game
  // 2026-12-24_01-37-54 #82-83, and he tapped both for colored mana a {1}{C} Battlemage couldn't use.
  const sameness = card => JSON.stringify([card.rules ?? null, card.counters ?? null, card.power ?? null, card.toughness ?? null]);
  const card = matches.length === 1 || (matches.length > 1 && matches.every(x => sameness(x) === sameness(matches[0]))) ? matches[0] : null;
  const abilities = card ? liveManaAbilities(card, field, casting?.spell ?? null) : [];
  const choices = (p.choices ?? []).map(choice => {
    const key = String(choice.id ?? choice.index);
    const line = card ? normalizeAbility(choice.description ?? '', card) : '';
    const exact = abilities.find(ability => ability.line === line);
    const fixed = /^\{T\}: Add ((?:\{[WUBRGC]\})+)$/u.exec(line);
    const produced = fixed && symbols(fixed[1]);
    // XMage can present each color in its own row while the permanent describes the colors together.
    const mode = produced && abilities.find(ability => ability.cost === '{T}' && !ability.uncertain &&
      ability.options?.some(option => option.join() === produced.join()));
    return { key, ability: exact ?? (mode ? { ...mode, options: [produced] } : null) };
  });
  return { name, seat, card, choices, picker };
}

/** Cover a fixed cost with floating mana and at most one production option per permanent. */
export function coverManaOptions(cost, pool, sources) {
  if (cost !== '' && !fixedCost(cost)) return null;
  const options = [];
  const guaranteed = [...pool];
  for (const source of sources) {
    if (source.length === 1) guaranteed.push(...source[0]);
    else options.push(source);
  }
  const required = costSymbols(cost);
  const available = guaranteed.length + options.reduce((total, source) => total + Math.max(...source.map(option => option.length)), 0);
  if (required.reduce((total, symbol) => total + (/^\d+$/u.test(symbol) ? Number(symbol) : 1), 0) > available) return false;
  for (const color of new Set(required.filter(symbol => /^[WUBRGC]$/u.test(symbol)))) {
    const count = mana => mana.filter(symbol => symbol === color).length;
    const possible = count(guaranteed) + options.reduce((total, source) => total + Math.max(...source.map(count)), 0);
    if (possible < count(required)) return false;
  }
  const seen = new Set();
  function visit(i, mana) {
    if (coverCost(cost, mana).ok) return true;
    if (i === options.length) return false;
    const key = `${i}:${[...mana].sort().join('')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return options[i].some(option => visit(i + 1, [...mana, ...option]));
  }
  return visit(0, guaranteed);
}

/** A payment the visible mana can cover, without assuming unknown production or activation costs. */
export function livePaymentPlan(cost, mana) {
  const sources = mana.sources.map(({ card, abilities }) => ({
    card, options: abilities.flatMap(ability => ability.uncertain || ability.storage != null ? [] : ability.options ?? [])
      .filter(option => option.length),
  })).filter(source => source.options.length);
  const covers = sources => coverManaOptions(cost, mana.pool, sources.map(source => source.options));
  if (!covers(sources)) return null;
  // Remove unnecessary sources, preferring to leave mana creatures available for combat.
  const preferred = [...sources].sort((a, b) => Number(a.card.power != null) - Number(b.card.power != null));
  for (let i = preferred.length - 1; i >= 0; i--) {
    const rest = preferred.filter((_, index) => index !== i);
    if (covers(rest)) preferred.splice(i, 1);
  }
  return preferred.map(source => {
    const production = source.options.find(option => covers(preferred.map(other =>
      other === source ? { ...source, options: [option] } : other)));
    source.options = [production];
    return { id: source.card.id, name: source.card.name, production };
  });
}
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
 * The colored pips of a cost still unpaid after this mana, applied to colored pips first (as XMage pays).
 */
export function unpaidPips(cost, mana) {
  const left = [...mana];
  const unpaid = [];
  for (const sym of costSymbols(cost)) {
    if (/^\d+$/u.test(sym)) continue;
    const i = left.indexOf(sym);
    if (i < 0) unpaid.push(sym); else left.splice(i, 1);
  }
  return unpaid;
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
    return { card, abilities, legal: true, usable: [], byPip: usable,
      reason: `${name} has ${abilities.length} mana abilities; strict payment can use it only where exactly one of them pays a colored pip still unpaid when it is tapped` };
  }
  return { card, abilities, legal: true, usable };
}

/** The colors one free tap of this permanent can make by choice, read from the board now; null when that isn't all it does. */
function anyColor(card, battlefield) {
  const [ability, ...more] = liveManaAbilities(card, battlefield);
  if (!ability || more.length || ability.cost !== '{T}' || ability.sacrifice || ability.condition || ability.uncertain || !ability.options?.length) return null;
  return ability.options.every(option => option.length === 1) ? [...new Set(ability.options.flat())] : null;
}

/**
 * Environment 129: making mana by hand before the spell ("tap:p12", the move Brad's chair got in 128). A plan can't name a source
 * whose amount varies, or whose mana is only for some spells, and auto-tap took others instead: Arbor Adherent for Towering Titan
 * (2027-01-01_21-23-07, Gemini), Haven of the Spirit Dragon and Cavern of Souls before it. The bridge checks it once more.
 */
export const TAP = /^tap:(p\d+)$/u;
// Selvala's parley makes mana without a line that starts "Add": "{T}: Each player reveals... add {G}".
const oddMana = card => isUntapped(card) && !sickCreature(card) && !manaAbilities(card).length && (card.rules ?? []).some(r => /\{T\}: Each player reveals[^]*\badd \{[WUBRGC]\}/iu.test(String(r)));
export function tapSource(board, id) {
  const card = lands(board).find(c => String(c.id) === String(id)), source = card && manaSource(card);
  if (card && oddMana(card)) return { card };
  return !card ? { error: `${id} is not a permanent you control right now.` } : source.legal ? { card } : { error: `${source.reason}.` };
}
/** His untapped sources that a plan can't carry, which are worth tapping by hand: "p354 Arbor Adherent". */
export const handSources = board => lands(board).filter(c => c.id && (oddMana(c) || (s => s.legal
  && s.abilities.some(a => !a.supported && (/varies|only be spent|under a condition|depends on/u.test(a.reason) || /\badd X mana\b/iu.test(a.line))))(manaSource(c)))).map(c => `${c.id} ${c.name}`);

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
  const cast = paidChoice(p, reply.choice);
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
  if (cast.taps && ids.includes(String(cast.id))) return bad('illegal', `${cast.name} taps itself for this ability, so it can't also pay for it.`);
  // Inkmoth and Blinkmoth Nexus paying to animate themselves were cancelled by the bridge (scripted table, 2026-12-30).
  if (cast.ability && ids.includes(String(cast.id))) return bad('unsupported', `a plan can't name ${cast.name} to pay for its own ability.`);
  // Environment 91: with a second ability on offer the bridge would pick the first one for a plan.
  if (cast.also?.length) return bad('unsupported', `${cast.name} can also be used another way (${cast.also.join('; ')}), so the game asks which first. Leave mana_plan out.`);
  if (warpOnly(cast)) return bad('unsupported', `${cast.name} is offered for its warp cost only. Leave mana_plan out.`);
  const cost = cast.mana_cost ?? '';
  if (!fixedCost(cost)) return bad('unsupported', `Strict payment covers a fixed printed cost only; ${cast.name} costs ${cost || 'nothing printed'} (X, hybrid or alternative costs are legal, but leave mana_plan out for them).`);
  if (Object.values(own(p.board)?.mana_pool ?? {}).some(value => Number(value) > 0)) {
    return bad('unsupported', 'Strict payment needs an empty mana pool for now; with mana floating, leave mana_plan out.');
  }
  const board = lands(p.board);
  const produced = [];
  const wire = [];
  const perEntry = [];
  for (const entry of entries) {
    const [id, color] = entry.split(':');
    const card = board.find(c => c.id === id);
    if (!card) return bad('illegal', `${id} is not a permanent you control right now.`);
    const source = manaSource(card);
    if (!source.legal) return bad('illegal', `${source.reason}.`);
    // A source with several mana abilities (Cinder Glade, Blood Crypt) when exactly one of them pays a colored pip
    // that is still unpaid at its turn in the plan. The 2026-12-19 payment fixture showed XMage then takes the ability
    // that fits the pip without asking, whatever index is sent; the ability order itself is still unverified, so a
    // index is sent only where it can't matter (environments 104 and 107 below cover the rest). (2026-12-20_17-45-09 #35,
    // #49, #64: Terra named "p35:G" and "p35:R" for Scouring Swarm and Mayhem Devil and lost all three casts.)
    if (!source.usable?.length && source.byPip?.length) {
      const unpaid = unpaidPips(cost, produced);
      const fits = source.byPip.filter(a => a.produces.length === 1 && unpaid.includes(a.produces[0]));
      if (fits.length === 1 && (!color || fits[0].produces[0] === color)) {
        produced.push(...fits[0].produces);
        perEntry.push(fits[0].produces);
        wire.push(`${id}:${fits[0].index}`);
        continue;
      }
      // Environment 104: for generic mana every "{T}: Add one mana" ability pays the same, so the unverified order can't
      // matter. Only when no unpaid pip takes any of them, and only when every ability is that plain: a pain land's
      // second ability costs life. (GPT lost Persist and Bitter Triumph to this, 2026-12-26_22-07-47 #87, #89, #192-194.)
      const plain = source.abilities.every(a => a.supported && a.produces.length === 1);
      const named = color ? source.abilities.find(a => a.produces?.[0] === color) : source.abilities[0];
      if (!fits.length && plain && named) {
        produced.push(...named.produces);
        perEntry.push(named.produces);
        wire.push(`${id}:${named.index}`);
        continue;
      }
      // Environment 107: two unpaid pips both fit (Thundering Falls for {1}{U}{R}), so XMage asks which ability, and the
      // bridge now answers with the color he named instead of an index nobody has verified.
      const chosen = color ? fits.filter(a => a.produces[0] === color) : [];
      if (chosen.length === 1) {
        produced.push(color);
        perEntry.push([color]);
        wire.push(`${id}:${color}`);
        continue;
      }
      // Environment 125: a Vivid land makes its own color, or any color for a charge counter. When he names a color that is still
      // owed and only the counter ability makes it, XMage has one ability to use, then asks the color, which the bridge answers
      // with his. (ClaudeCode lost a whole main phase to this, 2027-01-01_02-46-52 #349.)
      const spends = c => liveManaAbilities(card, board).filter(a => /^\{T\}, Remove a [\w/+-]+ counter from [^,:]+$/u.test(a.cost) && !a.unavailable && !a.sacrifice && !a.uncertain && a.options?.some(o => o.length === 1 && o[0] === c)).length === 1;
      if (color && !fits.length && unpaid.includes(color) && spends(color)) {
        produced.push(color);
        perEntry.push([color]);
        wire.push(`${id}:${color}`);
        continue;
      }
      const pip = fits.length > 1 && !color ? ` Name the color it should make, like "${id}:${fits[0].produces[0]}".` : fits.length === 1 ? ` At this point in the plan it can only pay {${fits[0].produces[0]}}: name it "${id}:${fits[0].produces[0]}".` : !color && unpaid.some(spends) ? ` Name the color to spend a counter for, like "${id}:${unpaid.find(spends)}".` : '';
      return bad('unsupported', `${source.reason}.${pip} Move it to where it pays an unpaid colored pip, name other sources, or leave mana_plan out to let auto-tap use it.`);
    }
    // Environment 107: Mox Opal, Mox Amber and the like make a color he names. The bridge answers XMage's color question with it.
    const colors = source.usable?.length ? null : anyColor(card, board);
    if (colors) {
      if (!color) return bad('unsupported', `${id} ${card.name} makes one mana of a color you choose: name it, like "${id}:${colors[0]}".`);
      if (!colors.includes(color)) return bad('unsupported', `${id} ${card.name} can't make {${color}} now; it makes ${colors.map(c => `{${c}}`).join(' or ')}.`);
      produced.push(color);
      perEntry.push([color]);
      wire.push(`${id}:${color}`);
      continue;
    }
    if (!source.usable?.length) return bad('unsupported', `${source.reason}. Leave mana_plan out to let auto-tap use it, or name other sources.`);
    const pick = color ? source.usable.filter(a => a.produces.includes(color)) : source.usable;
    if (!pick.length) return bad('illegal', `${id} ${card.name} can't make {${color}}; it makes ${source.usable.map(a => `{${a.produces.join('}{')}}`).join(' or ')}.`);
    if (pick.length > 1) return bad('malformed', `${id} ${card.name} makes ${pick.map(a => `{${a.produces.join('}{')}}`).join(' or ')}: name the color, like "${id}:${pick[0].produces[0]}".`);
    produced.push(...pick[0].produces);
    perEntry.push(pick[0].produces);
    wire.push(source.abilities.length > 1 ? `${id}:${pick[0].index}` : id);
  }
  const paid = coverCost(cost, produced);
  if (!paid.ok) return { short: true, ...bad('illegal', `${entries.join(',')} makes {${produced.join('}{')}}, which doesn't pay ${cast.name} ${cost}: missing ${paid.short.map(x => /^[WUBRGC]$/u.test(x) ? `{${x}}` : x).join(', ')}.`) };
  // Each source the bridge taps answers one payment prompt; once the cost is paid there is no prompt left for the rest.
  // With an optional extra cost the rest of the plan pays that, and auto-tap covers whatever the plan leaves out.
  const topUp = hasExtraCost(cast, p.board);
  let running = [];
  for (let i = 0; !topUp && i < entries.length - 1; i++) {
    running = [...running, ...perEntry[i]];
    if (coverCost(cost, running).ok) {
      return bad('unsupported', `${entries.slice(0, i + 1).join(',')} already pays ${cost}, so ${entries.slice(i + 1).join(',')} would never be tapped; strict payment taps sources only while the cost is unpaid. Drop the extra sources.`);
    }
  }
  return { ok: true, kind: 'ok', entries, produced, excess: topUp ? [] : paid.excess, wire: wire.join(','), ...(topUp && { topUp: true }) };
}

/**
 * Environment 104: why his plan can be set aside and the cast paid by auto-tap, or null when the refusal stands.
 * `state` is what the cast line says about paying ("payable", "unchecked", "not_payable"). A plan is set aside only when
 * strict payment can't pay this cast at all: with a working plan in reach he is still handed that one, because a plan may
 * be keeping a land untapped. A plan naming a tapped or missing source is his mistake and stays refused; one that is only
 * short of the printed cost is set aside when the cast is payable, because the check doesn't read discounts.
 */
export function setAsidePlan(reply, p, state) {
  const check = checkPayment(reply, p);
  if (check.ok || !['unsupported', 'illegal'].includes(check.kind)) return null;
  const cast = paidChoice(p, reply.choice);
  if (!cast) return null;
  if (check.kind === 'illegal' ? !(check.short && state === 'payable') : state === 'not_payable') return null;
  const unreadable = cast.also?.length || warpOnly(cast);
  if (!unreadable && planFromSources(cast.mana_cost ?? '', p.board, { exclude: cast.ability ? [String(cast.id)] : [] })) return null;
  return { plan: reply.mana_plan, name: cast.name, kind: check.kind, reason: check.short ? `it was checked against the printed cost, ${cast.mana_cost}, not the lower cost you pay now` : check.message };
}

/** The refusal text Steve sees, with his usable sources when the plan itself was the problem. */
export function paymentError(reply, p) {
  const check = checkPayment(reply, p);
  if (check.ok) return null;
  const label = check.kind === 'unsupported' ? 'Legal, but not supported by strict payment yet: ' : check.kind === 'illegal' ? 'Not legal: ' : '';
  const sources = check.kind === 'malformed' && /cast choice|auto_tap/u.test(check.message) ? [] : strictSources(p.board).filter(s => String(s.id) !== String(abilityChoice(p, reply.choice)?.id));
  // A plan that works, so a retry isn't a second guess (2026-12-20_17-45-09 #49: the retry dropped Cinder Glade and
  // left Forest p48 unused, one mana short, and the cast was lost).
  const cast = check.kind === 'malformed' ? null : paidChoice(p, reply.choice);
  const working = cast ? planFromSources(cast.mana_cost ?? '', p.board, { exclude: cast.ability ? [String(cast.id)] : [] }) : null;
  const suggestion = working ? ` A plan that pays ${cast.name}: "mana_plan": "${working.plan.join(',')}".`
    : cast && fixedCost(String(cast.mana_cost ?? '')) && sources.length ? ` No plan from those sources pays ${cast.name}; leave mana_plan out and auto-tap pays it.` : '';
  // Environment 129: a source the plan can't carry can be tapped first.
  const byHand = check.kind === 'unsupported' ? handSources(p.board).map(s => s.split(' ')[0]).filter(id => String(reply.mana_plan).split(',').some(e => e.trim().split(':')[0] === id)) : [];
  const tap = byHand.length ? ` Or make its mana first: "choice": "tap:${byHand[0]}", then cast with it floating.` : '';
  return `${label}${check.message}${tap}${sources.length ? ` Sources strict payment can use now: ${describeSources(sources)}.` : ''}${suggestion}`;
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
    event.type === (source.ability ? 'ACTIVATED_ABILITY' : 'SPELL_CAST') && event.player === caster && event.card === source.name));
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
