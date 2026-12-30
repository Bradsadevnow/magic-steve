// Static facts worked out from the board (environment 35, 2026-12-18), so Steve and his planner read them instead of
// deriving them from rules text. Last night's failures, all on GPT with no knowledge or memory in the prompt:
// - Ketramose, the New Dawn "can't attack or block unless there are seven or more cards in exile": the planner made it
//   a blocker with 3 in exile (game 2026-12-18_03-09, P16) and a "defend" policy that said "it cannot block yet"
//   (03-47, policy11). The two exile zones were in the prompt; nothing added them up.
// - Lord of Atlantis gives islandwalk. Steve played around a basic Island (03-47 #83) while his Hallowed Fountain and
//   Undercity Sewers were already Islands, because land types never reached the prompt.
// These are facts about the current board. A restriction can change before the next combat; callers say "now".
import { cardByName, loadCatalog } from './catalog.mjs';

const BASIC = { Plains: 'Plains', Island: 'Island', Swamp: 'Swamp', Mountain: 'Mountain', Forest: 'Forest' };
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const LAND_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
const PLURAL = { Plains: 'Plains', Island: 'Islands', Swamp: 'Swamps', Mountain: 'Mountains', Forest: 'Forests' };

const catalogCard = name => { try { return cardByName(loadCatalog(), name); } catch { return null; } };
const rulesOf = c => (Array.isArray(c?.rules) ? c.rules : []).map(r => String(r));
const allBattlefield = board => (Array.isArray(board) ? board : []).flatMap(s => s?.battlefield ?? []);

export const RESTRICTION_ICON = 'ICON_RESTRICT';

/** XMage has already evaluated this restriction for the current battlefield. */
export function reportedAttackRestriction(card) {
  return rulesOf(card).filter(line => line.startsWith(RESTRICTION_ICON))
    .map(line => line.slice(RESTRICTION_ICON.length).trim())
    .find(line => /^(?:can't|cannot) attack(?: or block)?(?: \(|\.?$)/iu.test(line)) ?? null;
}

/** Every card in every exile zone. XMage's own count line wins when a card carries it. */
export function exileTotal(board) {
  for (const c of allBattlefield(board)) {
    for (const r of rulesOf(c)) {
      const m = /number of cards owned by all players in exile:\s*(\d+)/iu.exec(r);
      if (m) return Number(m[1]);
    }
  }
  return (Array.isArray(board) ? board : []).reduce((n, s) => n + (Array.isArray(s?.exile) ? s.exile.length : 0), 0);
}

/**
 * Whether a creature can attack and block right now, from its own rules text. Returns null when nothing restricts it.
 * { canAttack, canBlock, text } where text is what the prompt shows.
 */
export function combatRestriction(card, board) {
  for (const r of rulesOf(card)) {
    const m = /can't (attack or block|attack|block) unless there are (\w+) or more cards in exile/iu.exec(r);
    if (m) {
      const need = NUMBER_WORDS[m[2].toLowerCase()] ?? Number(m[2]);
      if (!Number.isFinite(need)) continue;
      const have = exileTotal(board);
      const what = m[1].toLowerCase();
      const ok = have >= need;
      return {
        canAttack: ok || what === 'block', canBlock: ok || what === 'attack',
        text: ok ? `can ${what} now (${have} of ${need} cards in exile)` : `can't ${what} now: ${have} of ${need} cards in exile`,
        condition: { kind: 'exile_count', have, need },
      };
    }
    const self = new RegExp(`^(\\{this\\}|this creature|${String(card?.name ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}) can't block\\.?$`, 'iu');
    if (self.test(r.trim())) {
      return { canAttack: true, canBlock: false, text: "can't block" };
    }
  }
  if (rulesOf(card).some(r => /^defender\b/iu.test(r.trim()))) return { canAttack: false, canBlock: true, text: "can't attack (defender)" };
  return null;
}

/** "Nonbasic lands are Islands" (Harbinger of the Seas), "... are Mountains" (Blood Moon): the type every nonbasic becomes. */
export function nonbasicOverride(board) {
  for (const c of allBattlefield(board)) {
    for (const r of rulesOf(c)) {
      const m = /nonbasic lands are (plains|islands|swamps|mountains|forests)/iu.exec(r);
      if (m) return LAND_TYPES.find(t => PLURAL[t].toLowerCase() === m[1].toLowerCase());
    }
  }
  return null;
}

/** A land's basic land types: its own name for a basic, else the catalog's subtypes (or a board-wide override). */
export function landTypes(card, board = null) {
  const name = String(card?.name ?? '');
  if (BASIC[name]) return [BASIC[name]];
  const override = board ? nonbasicOverride(board) : null;
  if (override) return [override];
  const type = String(catalogCard(name)?.type ?? '').split(' // ')[0];
  const sub = type.split(/[—–-]/u)[1] ?? '';
  return LAND_TYPES.filter(t => new RegExp(`\\b${t}\\b`, 'u').test(sub));
}

/** "p34 Hallowed Fountain (Plains Island)" for a nonbasic land with types; the plain name otherwise. */
const LAND_COUNTER_RE = /\bwith X ([a-z+/0-9-]+) counters?\b|\b(?:number of|any number of) ([a-z+/0-9-]+) counters?\b|\b(?:put|remove) (?:a|an|\d+|X|one or more) ([a-z+/0-9-]+) counters?\b/giu;

export function landLabel(card, board = null) {
  const types = BASIC[card?.name] ? [] : landTypes(card, board);
  const raw = card?.counters;
  const counters = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const rules = (card?.rules ?? []).join(' ');
  for (const m of rules.matchAll(LAND_COUNTER_RE)) {
    const kind = (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase();
    if (kind && !Object.keys(counters).some(k => k.toLowerCase() === kind)) {
      counters[kind] = 0;
    }
  }
  const hasAny = Object.keys(counters).length > 0;
  const counterText = hasAny ? ` [counters ${JSON.stringify(counters)}]` : '';
  // Environment 83: a land's chosen creature type decides what its restricted mana can pay for (Secluded Courtyard on
  // Drone could never pay for Wastescape Battlemage, an Eldrazi Wizard).
  const chosen = (card?.rules ?? []).map(rule => /^Chosen type:\s*(.+?)\.?$/iu.exec(String(rule))?.[1]).find(Boolean);
  return `${card.id} ${card.name}${types.length ? ` (${types.join(' ')})` : ''}${chosen ? ` [chosen type: ${chosen}]` : ''}${counterText}`;
}

/**
 * Landwalk: an attacker with islandwalk can't be blocked while the defending player controls an Island. The defender
 * is the other seat in a two-player game. Returns the line to show, or null.
 */
export function landwalkLine(card, board, ownerSeat) {
  const walks = [...new Set(rulesOf(card).flatMap(r => [...r.matchAll(/\b(plains|island|swamp|mountain|forest)walk\b/giu)]
    .map(m => LAND_TYPES.find(t => t.toLowerCase() === m[1].toLowerCase()))))];
  if (!walks.length) return null;
  const defender = (Array.isArray(board) ? board : []).find(s => s !== ownerSeat);
  if (!defender) return null;
  // Environment 108: Leyline of the Guildpact names every land type and is no land itself.
  const lands = (defender.battlefield ?? []).filter(c => BASIC[c.name] || c.is_land || (c.card_types?.length ? c.card_types.includes('Land') : landTypes(c, board).length));
  const who = defender.is_you ? 'you' : defender.name;
  const parts = [];
  for (const w of walks) {
    const hits = lands.filter(c => landTypes(c, board).includes(w));
    parts.push(hits.length
      ? `can't be blocked by ${who}: ${w.toLowerCase()}walk, and ${who} control${defender.is_you ? '' : 's'} ${PLURAL[w]} (${hits.map(c => c.name).join(', ')})`
      : `${w.toLowerCase()}walk, but ${who} control${defender.is_you ? '' : 's'} no ${PLURAL[w]}, so it can be blocked`);
  }
  return parts.join('; ');
}

/** Mana value of a card from the catalog (preferring front face) or its mana cost string; null if unknown. */
export function cardManaValue(card) {
  const info = catalogCard(card?.name);
  if (info && Number.isFinite(Number(info.mv))) return Number(info.mv);
  const cost = String(card?.mana_cost || info?.cost || '').split(' // ')[0].trim();
  if (!cost) return null;
  let total = 0;
  for (const m of cost.matchAll(/\{([^}]+)\}/gu)) {
    const tok = m[1].toUpperCase();
    if (/^\d+$/u.test(tok)) total += Number(tok);
    else if (tok === 'X' || tok === 'Y' || tok === 'Z') continue;
    else if (tok.includes('/')) {
      const halves = tok.split('/');
      const num = halves.find(h => /^\d+$/u.test(h));
      total += num ? Number(num) : 1;
    } else total += 1;
  }
  return total;
}

/** Whether a card in hand is a creature card, using catalog type (front face) or bridge fields. */
export function isCreatureCard(card) {
  const type = String(catalogCard(card?.name)?.type || card?.type_line || '').split(' // ')[0];
  if (type) return /\bCreature\b/iu.test(type);
  if (Array.isArray(card?.card_types) && card.card_types.length) {
    return card.card_types.some(t => String(t).toLowerCase() === 'creature');
  }
  return card?.power != null && card?.power !== '';
}

/**
 * Aether Vial (and equivalents putting a creature with MV == charge counters from hand onto the battlefield).
 * Uses the controlling seat (not owner), reads no counters sent as 0 and an unreadable count as unknown, separates
 * activation availability (untapped vs tapped) from creature eligibility, and never peeks into hidden hands.
 */
export function aetherVialStatus(card, controllerSeat) {
  const rules = rulesOf(card);
  const isVial = rules.some(r => /put a creature card with mana value equal to the number of charge counters/iu.test(r))
    || /^Aether Vial$/iu.test(String(card?.name ?? ''));
  if (!isVial) return null;
  const hasCounters = Boolean(card?.counters && typeof card.counters === 'object'
    && Object.prototype.hasOwnProperty.call(card.counters, 'charge'));
  // Environment 110: the bridge sends counters only when a permanent has some, so none sent is 0. The line said both
  // "charge":0 and "charge counters unknown" (2026-12-30_14-15-58 #6). A count that can't be read is still unknown.
  const rawCharge = hasCounters ? card.counters.charge : 0;
  const charge = rawCharge !== null && rawCharge !== undefined && rawCharge !== '' && Number.isFinite(Number(rawCharge))
    ? Number(rawCharge) : null;
  const available = card?.tapped === true ? false : card?.tapped === false ? true : null;
  const availText = available === true ? 'untapped (available)' : available === false ? 'tapped (unavailable now)' : 'tap state unknown';
  const known = charge !== null;
  const canInspectHand = Boolean(controllerSeat?.is_you && Array.isArray(controllerSeat?.hand));
  if (!known) {
    return {
      known: false, charge: null, available, matches: null, unknownMv: 0,
      text: `charge counters unknown, ${availText}`,
    };
  }
  if (!canInspectHand) {
    return {
      known: true, charge, available, matches: null, unknownMv: 0,
      text: `charge ${charge}, ${availText}`,
    };
  }
  const handCreatures = controllerSeat.hand.filter(isCreatureCard);
  const matches = [];
  let unknownMv = 0;
  for (const hc of handCreatures) {
    const mv = cardManaValue(hc);
    if (mv === null) unknownMv++;
    else if (mv === charge) matches.push({ id: String(hc.id ?? ''), name: String(hc.name ?? ''), mv });
  }
  let eligText;
  if (matches.length) {
    eligText = `matching creatures in hand (MV ${charge}): ${matches.map(c => `${c.id ? `${c.id} ` : ''}${c.name}`).join(', ')}`;
  } else if (unknownMv > 0) {
    eligText = `no known MV ${charge} creature in hand (${unknownMv} unknown MV)`;
  } else {
    eligText = `no MV ${charge} creature in hand`;
  }
  return {
    known: true, charge, available, matches, unknownMv,
    text: `charge ${charge}, ${availText}; ${eligText}`,
  };
}

/** The computed facts to show beside a battlefield creature. */
export function creatureFacts(card, board, ownerSeat) {
  const out = [];
  const r = combatRestriction(card, board);
  if (r) out.push(r.text);
  const walk = landwalkLine(card, board, ownerSeat);
  if (walk) out.push(walk);
  return out;
}

/** Attachment links reported for this permanent, using instance IDs when XMage supplies them. */
export function attachmentFacts(card) {
  const label = (id, name) => [id, name].filter(value => value != null && value !== '').join(' ');
  const attachments = (Array.isArray(card?.attachments) ? card.attachments : [])
    .map(item => typeof item === 'string' ? item : label(item?.id, item?.name)).filter(Boolean);
  const attachedTo = card?.attached_to;
  const host = typeof attachedTo === 'string' ? label(card.attached_to_id, attachedTo)
    : label(card?.attached_to_id ?? attachedTo?.id, attachedTo?.name);
  return [
    ...(attachments.length ? [`attachments: ${attachments.join(', ')}`] : []),
    ...(host ? [`attached to ${host}`] : []),
  ];
}

/** The computed facts to show beside any battlefield permanent (creatures + Aether Vial-style permanents). */
export function permanentFacts(card, board, controllerSeat) {
  const out = [...creatureFacts(card, board, controllerSeat), ...attachmentFacts(card)];
  const vial = aetherVialStatus(card, controllerSeat);
  if (vial) out.push(vial.text);
  return out;
}

/**
 * Defend commitments rechecked at a combat window (environment 35): an active "defend" policy whose creature can't block
 * now says so, instead of reading as a reason to keep it home. Lines for the decision prompt; [] when nothing applies.
 */
export function defendRecheck(ledger, p) {
  if (!ledger?.entries || !/attacker|blocker/iu.test(`${p?.message ?? ''} ${p?.action_type ?? ''}`)) return [];
  const me = (p.board ?? []).find(s => s.is_you);
  const lines = [];
  for (const e of ledger.entries.filter(x => x.type === 'policy' && x.status === 'active')) {
    const v = e.versions.at(-1);
    if (v.kind !== 'defend') continue;
    for (const c of v.cards ?? []) {
      const card = (me?.battlefield ?? []).find(x => String(x.id) === String(c.id));
      const r = card ? combatRestriction(card, p.board) : null;
      if (r && !r.canBlock) lines.push(`${e.id} keeps ${c.id} ${c.name} home to block, but it ${r.text}. Keeping it home blocks nothing this combat.`);
    }
  }
  return lines;
}
