import { combatRestriction } from './combat-restriction.mjs';

export function blockerChoices(p) {
  return (p.choices ?? []).filter(c => c.choice_type === 'blocker');
}

const permanentsOf = p => new Map((p.board ?? []).flatMap(player => player.battlefield ?? []).map(card => [card.id, card]));
const keyword = (rules, word) => rules.some(rule => new RegExp(`^${word}\\b`, 'iu').test(String(rule ?? '').trim()));

export function blockAttackers(p) {
  const permanents = permanentsOf(p);
  const lands = (p.board ?? []).find(player => player.is_you)?.battlefield ?? [];
  return (p.incoming_attackers ?? []).filter(card => card.id != null).map(card => {
    const permanent = permanents.get(card.id);
    const rules = [...(card.rules ?? []), ...(permanent?.rules ?? [])];
    return { ...card, name: card.name || permanent?.name || card.id, menace: keyword(rules, 'menace'),
      flying: keyword(rules, 'flying'), shadow: keyword(rules, 'shadow'), protection: protectedFrom(rules), walks: walked(rules, lands),
      unblockable: rules.some(rule => UNBLOCKABLE.test(String(rule ?? '').replace(/<[^>]*>/gu, '').trim())) };
  });
}

/** A line that says only this. "Can't be blocked by ..." and a trigger that grants it are left to XMage. */
export const UNBLOCKABLE = /^(?:\{this\}|this creature)?\s*(?:can't block and )?can't be blocked(?: this turn)?\.?$/iu;

/**
 * Environment 116: nine Squids with islandwalk were offered to a player with an Island, who then lost to them
 * (2026-12-31_16-29-14, Codex's flag). The land that makes a basic landwalk count, or null. A nonbasic is recognised by
 * its subtypes when they are sent.
 */
function walked(rules, lands) {
  for (const type of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    if (!keyword(rules, `${type}walk`)) continue;
    const land = lands.find(c => c.name === type || c.name === `Snow-Covered ${type}` || c.subtypes?.includes(type));
    if (land) return land.name;
  }
  return null;
}

const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

/** The colors a creature has protection from, out of a line that is only keywords: "Protection from black and from green". */
function protectedFrom(rules) {
  const found = new Set();
  for (const rule of rules) {
    const line = String(rule ?? '').replace(/<[^>]*>/gu, '').replace(/\([^)]*\)/gu, '').trim().replace(/\.$/u, '');
    const from = /^(?:[a-z' ]+, )*protection from ([a-z, ]+)$/iu.exec(line)?.[1];
    if (from) for (const color of Object.keys(COLORS)) if (new RegExp(`\\b${color}\\b`, 'iu').test(from)) found.add(color);
  }
  return [...found];
}

/**
 * Environment 117: the color of this blocker that the attacker is protected from, or null. The bridge sends each
 * creature's colors now (added for convoke). Blood Artist was said to be able to block Mirran Crusader
 * (2026-12-31_18-19-44, rounds 4 and 6).
 */
const shielded = (blocker, attacker) => attacker.protection?.find(color => String(blocker?.colors ?? '').includes(COLORS[color])) ?? null;

/** "This token can block only creatures with flying." */
export const fliersOnly = rules => (rules ?? []).some(rule => /\bcan block only creatures with flying\b/iu.test(String(rule ?? '')));

/** Dauthi Voidwalker's shadow: "can block or be blocked by only creatures with shadow". It was offered for two without it (2026-12-30). */
const shadowOnly = blocker => keyword(blocker?.rules ?? [], 'shadow');

/** Carrion Feeder: "{this} can't block." XMage still offers it, and the prompt said it could (2026-12-29_22-29-13 #70). */
const neverBlocks = blocker => { const r = combatRestriction(blocker, []); return r?.canBlock === false && !r.condition; };

/**
 * Why this blocker can't block this attacker, from evasion printed in the rules text XMage sends (granted abilities
 * included), or null. Only what the text establishes: protection from a color is read too, while intimidate and
 * the other kinds of protection are left to XMage. (Harness audit 2026-12-20: five blocks onto flyers reached the bridge, were refused, and
 * XMage closed the step before the retry, so no block happened.)
 */
export function evasionError(blocker, attacker) {
  const rules = blocker?.rules ?? [];
  if (neverBlocks(blocker)) return `${blocker.name ?? blocker.id} can't block: its own text says so.`;
  if (attacker.unblockable) return `${attacker.name} can't be blocked.`;
  if (attacker.walks) return `${attacker.name} has landwalk and can't be blocked while you control ${attacker.walks}.`;
  const color = shielded(blocker, attacker);
  if (color) return `${attacker.name} has protection from ${color}, and ${blocker.name ?? blocker.id} is ${color}: it can't block it.`;
  if (attacker.flying && !keyword(rules, 'flying') && !keyword(rules, 'reach')) {
    return `${attacker.name} has flying: only a creature with flying or reach can block it, and ${blocker.name ?? blocker.id} has neither.`;
  }
  // Environment 107: a Drone token. It was offered against ground attackers with nothing said (2026-12-29_16-28-34).
  if (!attacker.flying && fliersOnly(rules)) return `${blocker.name ?? blocker.id} can block only creatures with flying, and ${attacker.name} doesn't have it.`;
  if (!attacker.shadow && shadowOnly(blocker)) return `${blocker.name ?? blocker.id} has shadow: it can block only creatures with shadow, and ${attacker.name} doesn't have it.`;
  if (attacker.shadow && !keyword(rules, 'shadow')) return `${attacker.name} has shadow: only a creature with shadow can block it.`;
  return null;
}

/**
 * Environment 89: what each blocker can block, beside the blocker. The attacker's "(flying)" was in the prompt and Gemma
 * still sent ground creatures at flyers 6 times in 11 games; in 2026-12-24_02-51-18 #78 both tries went to flyers while
 * two ground attackers stood there, and no block happened. Only the evasion blockError refuses.
 */
export function blockOptions(p, choice) {
  const permanent = permanentsOf(p).get(choice?.id);
  const blocker = { ...choice, colors: permanent?.colors ?? choice?.colors, rules: [...(choice?.rules ?? []), ...(permanent?.rules ?? [])] };
  const attackers = blockAttackers(p);
  if (!attackers.length) return '';
  if (neverBlocks(blocker)) return " — can't block";
  const label = a => `${a.id} ${a.name}`;
  // Lathril (menace) was offered to a player with one creature (2026-12-30_22-21-54, Codex's flag).
  const permanents = permanentsOf(p);
  const others = blockerChoices(p).filter(c => c.id !== choice?.id).map(c => ({ ...c, colors: permanents.get(c.id)?.colors ?? c.colors, rules: [...(c.rules ?? []), ...(permanents.get(c.id)?.rules ?? [])] }));
  const alone = a => a.menace && !others.some(c => !evasionError(c, a));
  const no = attackers.filter(a => evasionError(blocker, a) || alone(a));
  if (!no.length) return '';
  const why = no.map(a => `${label(a)} (${a.unblockable ? "can't be blocked" : a.walks ? `landwalk: you control ${a.walks}` : shielded(blocker, a) ? `protection from ${shielded(blocker, a)}` : a.shadow !== shadowOnly(blocker) ? a.shadow ? 'shadow' : 'no shadow' : !evasionError(blocker, a) ? 'menace: it takes two blockers' : a.flying ? 'flying' : 'no flying'})`).join(', ');
  const can = attackers.filter(a => !no.includes(a));
  return can.length ? ` — can block ${can.map(label).join(', ')}; can't block ${why}` : ` — can't block any attacker: ${why}`;
}

export function blockError(p, pairs) {
  const blockers = new Set(blockerChoices(p).map(card => String(card.id ?? card.index)));
  const attackers = new Map(blockAttackers(p).map(card => [String(card.id), card]));
  const permanents = permanentsOf(p);
  const used = new Set();
  const counts = new Map();
  if (!pairs.length) return 'Assign blockers or choose No blocks.';
  for (const pair of pairs) {
    const [blocker, attacker, extra] = pair.split(':');
    if (extra !== undefined || !blockers.has(blocker) || !attackers.has(attacker)) return `Invalid block assignment: ${pair}.`;
    if (used.has(blocker)) return 'Assign each blocker to at most one attacker. ' + blocker + ' is repeated in ' + pairs.filter(p => p.split(':')[0] === blocker).join(', ') + '. Keep one assignment for that blocker, or use a different available blocker.';
    const choice = blockerChoices(p).find(card => String(card.id ?? card.index) === blocker);
    const evaded = evasionError({ ...choice, colors: permanents.get(choice?.id)?.colors ?? choice?.colors, rules: [...(choice?.rules ?? []), ...(permanents.get(choice?.id)?.rules ?? [])] }, attackers.get(attacker));
    if (evaded) return `${evaded} Choose another block for it, or leave it unblocked.`;
    used.add(blocker);
    counts.set(attacker, (counts.get(attacker) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    const card = attackers.get(id);
    if (card.menace && count === 1) return `${card.name} has menace. Assign at least two blockers to it or leave it unblocked.`;
  }
  return null;
}

/**
 * The block he wrote outside "blockers", or null (environment 97). Read only when it can mean one thing: blocker:attacker
 * pairs in "choice", "blocker" or "block", or bare blocker ids when a single creature attacks. blockError still judges it.
 * Game 2026-12-26_01-10-38 #86: {"blocker": "p13:p91"} refused twice, no block, dead to two 7/7s from 14 life.
 */
export function writtenBlocks(reply, p) {
  const ids = new Set(blockerChoices(p).map(c => String(c.id ?? c.index)));
  const attackers = blockAttackers(p).map(a => String(a.id));
  const read = value => {
    const parts = (Array.isArray(value) ? value : String(value ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);
    if (!parts.length) return null;
    if (parts.every(x => /^\S+\s*:\s*\S+$/u.test(x) && ids.has(x.split(':')[0].trim()))) return parts.map(x => x.replace(/\s+/gu, '')).join(',');
    if (attackers.length === 1 && parts.every(x => ids.has(x))) return parts.map(x => `${x}:${attackers[0]}`).join(',');
    return null;
  };
  // "blockers" is the field for it: anything there is his answer, and only bare ids need the attacker added.
  if (reply.blockers != null) return read(reply.blockers);
  return read(reply.blocker) ?? read(reply.block) ?? read(reply.choice);
}
