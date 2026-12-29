/**
 * Facts about whole lines of play (environment 95), from the environment-94 harness report (2026-12-25, 12 games against
 * Boros Hammer). Steve lost two games he had won:
 *   2026-12-25_19-50-04 #219-#236: six Spellskite activations at 2 life each, aimed at a creature spell with no target
 *     and at each other. The last payment was made at 2 life. The turn before (#209) he sent one attacker when sending
 *     all of them was lethal through every block.
 *   2026-12-25_19-36-26 #152, #177, #212: Splinter Twin on Deceiver Exarch. Each copy could untap the original, and each
 *     time he tapped something of the Mage's instead.
 * Pure functions over the position. Each says something only when the board proves it, and stays silent otherwise.
 */
import { UNBLOCKABLE, fliersOnly } from './block-assignment.mjs';
import { cardByName, loadCatalog } from './catalog.mjs';
import { combatRestriction, landwalkLine, nonbasicOverride, reportedAttackRestriction } from './static-facts.mjs';

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };
const yours = p => (p?.board ?? []).find(s => s?.is_you) ?? null;
const rulesOf = c => (c?.rules ?? []).map(r => String(r));
const plain = text => String(text ?? '').replace(/\([^()]*\)/gu, '').replace(/&mdash;/gu, '—').replace(/&bull;?/gu, '•');
const typed = (c, type) => (c?.card_types ?? []).some(t => String(t).toLowerCase() === type);
const has = (c, keyword) => rulesOf(c).some(r => plain(r).split(/,\s*/u).some(t => t.trim().toLowerCase().replace(/\.$/u, '') === keyword));
const CANT_LOSE = /\byou can't lose the game\b|\byour life total can't change\b/iu;

// ---- paying life ---------------------------------------------------------------------------------------------------

/** The life a yes/no question charges for "yes": Phyrexian mana, a shockland. An "or" question is not one of these. */
function lifeAsked(p) {
  if (p?.response_type !== 'boolean') return null;
  const m = /^pay (\d+) life(?= instead of|\?)/iu.exec(String(p.message ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** What paying leaves him with, or null when the question doesn't charge life. */
function lifeAfter(p) {
  const seat = yours(p);
  const asked = lifeAsked(p);
  if (asked == null || !Number.isFinite(seat?.life)) return null;
  return { asked, life: seat.life, left: seat.life - asked, safe: (seat.battlefield ?? []).some(c => rulesOf(c).some(r => CANT_LOSE.test(r))) };
}

/** Why "yes" loses the game here, or null. */
export function fatalLife(p) {
  const pay = lifeAfter(p);
  return pay && pay.left <= 0 && !pay.safe
    ? `Paying ${pay.asked} life at ${pay.life} life leaves you at ${pay.left}, and you lose the game. Answer "no".` : null;
}

export function lifePaymentLines(p) {
  const fatal = fatalLife(p);
  if (fatal) return [`⚠ ${fatal}`];
  const pay = lifeAfter(p);
  return pay ? [`You are at ${pay.life} life. "yes" leaves you at ${pay.left}.`] : [];
}

/** " — costs N life…" on an activation whose printed cost would kill him. */
export function fatalActivation(ability, seat) {
  const cost = /^([^:]*):/u.exec(plain(ability))?.[1] ?? '';
  const life = Number(/\bpay (\d+) life\b/iu.exec(cost)?.[1]);
  if (!life || !Number.isFinite(seat?.life) || seat.life > life || (seat.battlefield ?? []).some(c => rulesOf(c).some(r => CANT_LOSE.test(r)))) return '';
  return ` — costs ${life} life, and you have ${seat.life}: paying it loses the game`;
}

// ---- redirects and repeats -----------------------------------------------------------------------------------------

const REDIRECT = /\b(?:change (?:a|the|any) targets? of|choose new targets for) target\b/iu;

/** Can this stack item's target be changed: it has one, and it isn't his own redirect. */
function retargetable(item, me) {
  if (!item?.targets?.length) return false;
  if (item.owner === me && REDIRECT.test(String(item.ability_text ?? ''))) return false;
  // XMage lists the controller as the "target" of an ability whose text targets nothing.
  return !item.ability_text || /\btarget/iu.test(item.ability_text);
}

/** " — …" on a redirect that has nothing left to redirect. Same-owner redirects still waiting each use one up. */
export function deadRedirect(ability, stack = [], seat = null) {
  if (!REDIRECT.test(plain(ability))) return '';
  const me = seat?.name;
  const open = stack.filter(item => retargetable(item, me)).length;
  const waiting = stack.filter(item => item?.owner === me && REDIRECT.test(String(item?.ability_text ?? ''))).length;
  if (!open) return ' — nothing on the stack has a target to change (a creature spell or a library search has none), so it does nothing';
  return waiting >= open ? ` — ${waiting} of these already on the stack for the ${open} target${open === 1 ? '' : 's'} there is: again adds nothing; pass to let it resolve` : '';
}

/** His own activations still waiting to resolve, for abilities he is being offered again. */
export function pendingActivationLines(p) {
  const me = yours(p)?.name;
  const out = [];
  for (const c of p?.choices ?? []) {
    if (c.action !== 'activate' || c.id == null) continue;
    const n = (p.stack ?? []).filter(s => s?.ability_text && s.owner === me && String(s.source_id) === String(c.id)).length;
    if (n) out.push(`Already on the stack and not resolved: ${n} of your ${c.id} ${c.name} ability. Passing lets it resolve. Activating again pays the cost again for one more.`);
  }
  return out;
}

// ---- lethal attacks ------------------------------------------------------------------------------------------------

const phaseIsMain1 = p => /precombat main/iu.test(p?.context ?? '') && /YOUR_MAIN/u.test(p?.context ?? '');
// Anything here makes "the damage gets through" unprovable, so nothing is claimed.
const STOPS_DAMAGE = /\bprevent\b[^.]*\bdamage\b|\bcan't lose the game\b|\blife total can't change\b|\bcan't attack you\b|\bcan't attack\b[^.]*\bunless\b|\bdamage (?:that )?would (?:be dealt to|reduce)\b|\bcan block (?:an additional|any number|two|up to)\b|\battacking creatures? gets? -/iu;
const BY_TOUGHNESS = /\bassigns? combat damage equal to (?:its|their) toughness\b/iu;
const BECOMES_CREATURE = /\bbecomes? an? [^.]*\bcreature\b/iu;

const canAttackNow = c => typed(c, 'creature') && !c.tapped && (!c.summoning_sick || has(c, 'haste'))
  && !reportedAttackRestriction(c) && !rulesOf(c).some(r => /\bcan't attack\b/iu.test(plain(r)));

/**
 * The least damage an attack with everything deals over every block the other player can make, or null when it can't be
 * worked out. Errs low: a menace attacker counts as stopped by one blocker, an untapped land or artifact that can turn
 * into a creature counts as a flying blocker, and a trampler blocked by first strike counts as stopped.
 */
export function leastDamage(attackers, defender, board) {
  const permanents = defender.battlefield ?? [];
  if ((board ?? []).some(s => (s.battlefield ?? []).some(c => rulesOf(c).some(r => STOPS_DAMAGE.test(plain(r)) || BY_TOUGHNESS.test(r))))) return null;
  const me = (board ?? []).find(s => s.is_you);
  const list = attackers.map(c => {
    if (!Number.isFinite(Number(c.power))) return null;
    if (has(c, 'infect')) return { hit: 0 };
    const twice = has(c, 'double strike') ? 2 : 1;
    const walk = landwalkLine(c, board, me)?.startsWith("can't be blocked");
    // A creature land's rules line ("becomes a 3/2 … and can't be blocked this turn") holds once it is a creature.
    const animated = typed(c, 'land') && rulesOf(c).some(r => BECOMES_CREATURE.test(r) && /\bcan't be blocked this turn\b/iu.test(r));
    return { hit: Math.max(0, Number(c.power)) * twice, twice, trample: has(c, 'trample'), flying: has(c, 'flying'),
      free: Boolean(walk) || animated || rulesOf(c).some(r => UNBLOCKABLE.test(plain(r).trim())) };
  });
  if (list.some(a => !a)) return null;
  // A Drone blocks only fliers, so it stops nothing when none of the attackers fly.
  const flyers = list.some(a => a?.flying);
  const blockers = permanents.filter(c => !c.tapped && (flyers || !typed(c, 'creature') || !fliersOnly(rulesOf(c)))).flatMap(c => {
    if (typed(c, 'creature')) return combatRestriction(c, board)?.canBlock === false ? [] : [{ toughness: Number(c.toughness), air: has(c, 'flying') || has(c, 'reach'), first: has(c, 'first strike') || has(c, 'double strike'), gain: has(c, 'lifelink') ? Math.max(0, Number(c.power) || 0) * 2 : 0 }];
    return rulesOf(c).some(r => BECOMES_CREATURE.test(plain(r)) || /^crew \d/iu.test(plain(r).trim())) ? [{ toughness: Infinity, air: true, first: true, gain: 0 }] : [];
  });
  const total = list.reduce((n, a) => n + a.hit, 0);
  if (list.length > 14 || blockers.length > 14) {
    // Too many to try every block (a finished Splinter Twin combo has 20 attackers): each blocker stops the biggest hit left.
    const stopped = list.filter(a => !a.free).map(a => a.hit).sort((a, b) => b - a).slice(0, blockers.length).reduce((n, hit) => n + hit, 0);
    return { damage: Math.max(0, total - stopped - blockers.reduce((n, b) => n + b.gain, 0)), total, blockers: blockers.length };
  }
  // The most the blockers can stop: each blocks one attacker; the mask holds the non-tramplers already stopped.
  let best = new Map([[0, 0]]);
  for (const b of blockers) {
    const next = new Map(best);
    for (const [mask, stopped] of best) {
      list.forEach((a, i) => {
        if (!a.hit || a.free || (a.flying && !b.air)) return;
        const bit = 1 << i;
        const whole = !a.trample || b.first || !Number.isFinite(b.toughness);
        if (whole && mask & bit) return;
        const to = whole ? mask | bit : mask;
        const worth = stopped + b.gain + (whole ? a.hit : Math.min(a.hit, b.toughness * a.twice));
        if (worth > (next.get(to) ?? -1)) next.set(to, worth);
      });
    }
    best = next;
  }
  return { damage: Math.max(0, total - Math.max(...best.values())), total, blockers: blockers.length };
}

/** What to say when one removal spell would stop the win and he can add an attacker this turn first; otherwise null. */
function safetyFirst(p, seat, foe, attackers) {
  const cards = Number(foe.hand_size ?? foe.hand?.length ?? 0);
  const open = (foe.battlefield ?? []).filter(c => !c.tapped && (typed(c, 'land') || c.is_land)).length;
  if (!cards || !open || !attackers.some(a => (leastDamage(attackers.filter(c => c !== a), foe, p.board)?.damage ?? 0) < foe.life)) return null;
  const hand = new Map([...(seat.hand ?? []), ...(seat.battlefield ?? [])].map(c => [String(c.id), c]));
  const offered = (p.choices ?? []).map(c => ({ ...c, card: hand.get(String(c.id)) })).filter(c => c.card);
  const creatures = offered.filter(c => c.action === 'cast' && typed(c.card, 'creature'));
  const gear = offered.find(c => c.action === 'activate' && rulesOf(c.card).some(r => /\bequipped creature\b[^.]*\bhaste\b/iu.test(plain(r))));
  const first = creatures.find(c => has(c.card, 'haste')) ?? (gear ? creatures[0] : null);
  if (!first) return null;
  return `${foe.name} has ${cards} card${cards === 1 ? '' : 's'} in hand and ${open} untapped land${open === 1 ? '' : 's'}: one removal spell could stop this. If you can pay for ${first.id} ${first.card.name}${has(first.card, 'haste') ? '' : ` and then ${gear.id} ${gear.card.name} on it`}, that adds an attacker this turn, so do it first. Otherwise attack now: pass priority to move to combat, then send all of them.`;
}

/** At his attack, or in his first main phase with an empty stack: attacking with everything wins through every block. */
export function lethalAttackLines(p) {
  const seats = (p?.board ?? []).filter(s => !s?.has_left);
  const seat = yours(p);
  if (!seat || seats.length !== 2) return [];
  const foe = seats.find(s => s !== seat);
  if (!Number.isFinite(foe?.life) || foe.life <= 0) return [];
  const offered = (p.choices ?? []).filter(c => c.choice_type === 'attacker' && /^p\d+$/iu.test(String(c.id ?? '')));
  const declaring = offered.length > 0;
  if (!declaring && !(phaseIsMain1(p) && p.action_type === 'GAME_SELECT' && !(p.stack ?? []).length)) return [];
  const byId = new Map((seat.battlefield ?? []).map(c => [String(c.id), c]));
  const attackers = declaring ? offered.map(c => byId.get(String(c.id))) : (seat.battlefield ?? []).filter(canAttackNow);
  if (!attackers.length || attackers.some(c => !c)) return [];
  const least = leastDamage(attackers, foe, p.board);
  if (!least || least.damage < foe.life) return [];
  // Environment 107: with a card in their hand, mana up and one attacker carrying the win, "attack before you play anything"
  // was the losing line (2026-12-29_16-43-47: Fatal Push and a chump would have stopped all of it; a hasty third got there).
  const spare = declaring ? null : safetyFirst(p, seat, foe, attackers);
  const names = attackers.length > 8 ? `all ${attackers.length} of your creatures that can attack` : attackers.map(c => `${c.id} ${c.name}`).join(', ');
  const through = `at least ${least.damage} damage ${least.blockers ? `through every block ${foe.name}'s ${least.blockers} possible blocker${least.blockers === 1 ? '' : 's'} can make` : `(${foe.name} has nothing that can block)`}`;
  return [declaring
    ? `⚔ LETHAL NOW: attacking with everything ("all") deals ${through}. ${foe.name} is at ${foe.life} life. Only a trick they still have could stop it.`
    : `⚔ LETHAL THIS TURN: attacking with ${names} deals ${through}. ${foe.name} is at ${foe.life} life. ${spare ?? 'Attack before you play or activate anything else: pass priority to move to combat, then send all of them.'}`];
}

// ---- untap loops ---------------------------------------------------------------------------------------------------

const COPY_SELF = /\{T\}: Create a token that's a copy of (this creature|\{this\}|target nonlegendary creature you control), except it has haste\b/iu;
const ENTERS_UNTAP = /\bwhen (?:\{this\}|this creature|[^,.]{1,40}) enters\b[^]*?\b(?:untap target (?:permanent|creature)\b|tap or untap target (?:permanent|creature)\b|untap that (?:permanent|creature)\b|untap all creatures you control\b)/iu;
const textOf = c => (rulesOf(c).length ? rulesOf(c).join('\n') : String(catalogCard(c?.name)?.text ?? '')).replace(/&mdash;/gu, '—').replace(/&bull;?/gu, '•');
const untapsOnEntry = c => {
  // The mode has to be in the enters ability itself, not in another line of the card.
  const text = textOf(c);
  const at = text.search(/\bwhen(?:ever)? [^,.]{1,40} enters\b/iu);
  return at >= 0 && ENTERS_UNTAP.test(text.slice(at).split(/\n(?=[A-Z{][^\n]*:)/u)[0].split(/\n\{T\}/u)[0]);
};

/**
 * A creature of his that copies itself (or another creature) by tapping, where the copy untaps it on entering. Returns
 * { engine, copied } or null. The engine's own copy ability must cost only {T}: any mana would run out.
 */
export function untapLoop(p) {
  const field = (yours(p)?.battlefield ?? []).filter(c => typed(c, 'creature'));
  for (const engine of field) {
    const ability = rulesOf(engine).find(r => COPY_SELF.test(r) && /^\{T\}:/u.test(r.trim()));
    if (!ability || (engine.summoning_sick && !has(engine, 'haste'))) continue;
    if (/target nonlegendary/iu.test(COPY_SELF.exec(ability)[1])) {
      const copied = field.find(c => c !== engine && untapsOnEntry(c) && !/\bLegendary\b/u.test(catalogCard(c.name)?.type ?? ''));
      if (copied) return { engine, copied };
    } else if (untapsOnEntry(engine)) return { engine, copied: engine };
  }
  return null;
}

const label = c => `${c.id} ${c.name}`;

/** How many hasty copies end the game this turn, counting every possible blocker as stopping one. */
function copiesNeeded(p, copied) {
  const foe = (p.board ?? []).filter(s => !s.is_you && !s.has_left);
  const power = Number(copied.power);
  if (foe.length !== 1 || !(power > 0) || !Number.isFinite(foe[0].life)) return null;
  const blockers = (foe[0].battlefield ?? []).filter(c => !c.tapped && (typed(c, 'creature') || rulesOf(c).some(r => BECOMES_CREATURE.test(plain(r))))).length;
  const ready = (yours(p)?.battlefield ?? []).filter(c => typed(c, 'creature') && c.name === copied.name && !c.tapped && has(c, 'haste')).length;
  return { need: Math.ceil(foe[0].life / power) + blockers, ready, foe: foe[0], power, blockers };
}

/**
 * The loop, said where it can be started or kept going: his own first main phase, so the copies can attack. It is called
 * his winning combo, never a loop: told "LOOP: untap p11…", Gemma tapped the Mage's permanent 6 times out of 6 "to break
 * the potential loop" (replay of 2026-12-25_19-36-26 #152 and #177).
 */
export function untapLoopLines(p) {
  if (!phaseIsMain1(p)) return [];
  const seat = yours(p);
  const loop = untapLoop(p);
  const out = [];
  if (loop) {
    const { engine, copied } = loop;
    const goal = copiesNeeded(p, copied);
    const count = goal ? ` ${goal.need} attacking copies win (${goal.foe.name} is at ${goal.foe.life} life with ${goal.blockers} possible blocker${goal.blockers === 1 ? '' : 's'}); you have ${goal.ready} so far.` : '';
    const enough = goal && goal.ready >= goal.need;
    const untap = (p.choices ?? []).find(c => /\buntap\b/iu.test(String(c.description ?? '')));
    const entering = (p.stack ?? [])[0];
    const mine = entering?.owner === seat.name && entering.ability_text && entering.source_card === copied.name && /\benters\b/iu.test(entering.ability_text);
    if (enough) return [`🏆 YOUR COMBO IS DONE: ${goal.ready} copies are ready, enough to win. Go to combat and attack with all of them.`];
    if (mine && /^Choose mode\b/iu.test(p.message ?? '') && engine.tapped) out.push(`🏆 YOUR WINNING COMBO: untap your own ${label(engine)}${untap ? ` ("${untap.id ?? untap.index}")` : ''}. Untapped, it makes another hasty copy for free, that copy untaps it again, and you repeat until you attack for the win this turn.${count} Tapping one of their permanents stops your own win.`);
    else if (mine && p.action_type === 'GAME_TARGET' && engine.tapped && (p.choices ?? []).some(c => String(c.id) === String(engine.id))) out.push(`🏆 YOUR WINNING COMBO: pick ${label(engine)}. Untapped, it makes another hasty copy for free.${count}`);
    else if (!engine.tapped && (p.choices ?? []).some(c => c.action === 'activate' && String(c.id) === String(engine.id))) out.push(`🏆 YOUR WINNING COMBO: activate ${label(engine)}. The copy of ${copied.name} that enters untaps it, so you repeat it for free and attack with all the copies this turn.${count} Do it now, before combat.`);
    if (out.length) return out;
  }
  // The Aura that makes a loop is in hand: name the creature that finishes it.
  const target = (seat?.battlefield ?? []).find(c => typed(c, 'creature') && !c.tapped && (!c.summoning_sick || has(c, 'haste')) && untapsOnEntry(c));
  if (!target || loop) return out;
  const grants = name => /enchanted creature has "\{T\}: Create a token that's a copy of this creature, except it has haste\b/iu.test(String(catalogCard(name)?.text ?? ''));
  for (const c of p.choices ?? []) if (c.action === 'cast' && grants(c.name)) out.push(`🏆 YOUR WINNING COMBO: cast ${c.id} ${c.name} on your ${label(target)}. Each copy it makes untaps the original, which copies again for free, and you attack with all of them this turn.`);
  const casting = (p.stack ?? [])[0];
  if (p.action_type === 'GAME_TARGET' && casting && !casting.ability_text && casting.owner === seat.name && grants(casting.name) && (p.choices ?? []).some(c => String(c.id) === String(target.id))) out.push(`🏆 YOUR WINNING COMBO: enchant ${label(target)}. Its copies untap it, and that repeats for free.`);
  return [...new Set(out)];
}

/**
 * Untapping a permanent that is already untapped, with a tapped one on offer: nothing happens. In a live test Gemma
 * picked the Splinter Twin itself about every seventh copy, and the turn's combo ended there. null when it isn't that.
 */
export function uselessUntap(p, choice) {
  const top = (p?.stack ?? [])[0];
  const seat = yours(p);
  if (p?.action_type !== 'GAME_TARGET' || !seat || top?.owner !== seat.name || !/\byou control\b/iu.test(p.message ?? '')) return null;
  const text = plain(top.ability_text);
  if (!/\buntap target (?:permanent|creature|artifact|land) you control\b/iu.test(text) || /\b(?:gets?|gains?|put)\b/iu.test(text)) return null;
  const byId = new Map((seat.battlefield ?? []).map(c => [String(c.id), c]));
  const picked = byId.get(String(choice));
  const tapped = (p.choices ?? []).map(c => byId.get(String(c.id))).filter(c => c?.tapped);
  if (!picked || picked.tapped || !tapped.length) return null;
  const engine = untapLoop(p)?.engine;
  const best = engine?.tapped && tapped.includes(engine) ? ` Your combo needs ${label(engine)}.` : '';
  return `${label(picked)} is already untapped, so untapping it does nothing. Tapped: ${tapped.slice(0, 8).map(label).join(', ')}.${best}`;
}

// ---- Blood Moon ----------------------------------------------------------------------------------------------------

/** For the planner: his fetchlands under "Nonbasic lands are Mountains". */
export function moonLine(p) {
  const type = nonbasicOverride(p?.board);
  if (!type) return null;
  const seat = yours(p);
  const fetches = [...new Set([...(seat?.battlefield ?? []), ...(seat?.hand ?? [])].map(c => c.name)
    .filter(name => /Sacrifice this land: Search your library for/iu.test(String(catalogCard(name)?.text ?? '')) && !/\bBasic\b/u.test(catalogCard(name)?.type ?? '')))];
  return fetches.length ? `Nonbasic lands are ${type === 'Plains' ? type : `${type}s`} now: ${fetches.join(', ')} can only tap for mana, not fetch. Leave the fetch out of the plan.` : null;
}

// ---- X = 0 ---------------------------------------------------------------------------------------------------------

// What X counts. "Mana value X or less" is left out on purpose: at X = 0 it still finds a zero-cost card.
const COUNTS_X = /\b(?:destroy|exile|return|tap|untap|goad) (?:up to )?X (?:other )?target\b|\bdeals? X damage\b|\bdraws? X cards?\b|\bcreates? X\b|\bgets? [+-]X\/[+-]X\b|\bmills? X\b|\b(?:gains?|loses?) X life\b|\bdiscards? X cards?\b|\bscrys? X\b|\bput X [+-]1\/[+-]1 counters?\b/iu;
// A sentence that only carries on from the one before it.
const FOLLOWS = /^(?:for each\b|those\b|that\b|they\b|then\b|it\b|its\b|if (?:X is|a creature dealt|that)\b|exile (?:that|those|them)\b|this spell costs\b|this spell can't be\b)/iu;

/** What casting this at X = 0 does, when that is nothing at all. null when it does something or it isn't certain. */
export function zeroXNote(name) {
  const card = catalogCard(name);
  if (!card || !/\{X\}/u.test(String(card.cost ?? '')) || String(card.type).includes('//')) return null;
  const lines = plain(card.text).split('\n').map(l => l.trim()).filter(Boolean);
  if (/\b(?:Instant|Sorcery)\b/u.test(card.type)) {
    const sentences = lines.flatMap(l => l.split(/(?<=\.)\s+/u)).map(s => s.trim()).filter(s => s.length > 2);
    if (sentences.some(s => /^(?:•|choose\b)/iu.test(s))) return null;
    let counted = false;
    for (const s of sentences) {
      if (COUNTS_X.test(s) && !/\band (?:draws? a|you draw|gain \d)/iu.test(s)) counted = true;
      else if (!FOLLOWS.test(s)) return null;
    }
    return counted ? 'X = 0 does nothing: the card would be wasted' : null;
  }
  if (/\bCreature\b/u.test(card.type) && card.pt === '0/0' && lines.some(l => /^(?:\{this\}|this creature|[^.]{1,40}) enters with (?:X|twice X) \+1\/\+1 counters? on it\.?$/iu.test(l))
    && !lines.some(l => /^when(?:ever)? (?:you cast this spell|this creature (?:enters|dies))/iu.test(l))) return 'at X = 0 it enters as a 0/0 and dies';
  return null;
}
