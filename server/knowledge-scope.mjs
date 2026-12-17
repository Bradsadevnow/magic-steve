/**
 * Where a lesson applies (environment 24, Brad 2026-12-17). Each dimension is its own field, so a later gate can grow
 * without another migration:
 *
 *   format          modern | commander | null (any)        hard match
 *   as              own archetypes, [] = any               hard match
 *   against         opponent archetypes, [] = any          hard match; an unknown opponent passes only []
 *   as_themes       own themes, [] = any                   must overlap Steve's deck's themes
 *   against_themes  opponent themes, [] = any              must overlap the disclosed opponent's themes
 *   deck_id         one deck, or null                      only that deck
 *   phases          opening_hand | development | combat | end_game, [] = any
 *   decision_types  the decision kinds, [] = any
 *
 * Conditions, provenance (evidence refs) and validation (standing) stay on the node as before.
 * Unknown must not mean any: a missing archetype on the situation fails every lesson that names one.
 *
 * Pure: no database, no files.
 */
import { ARCHETYPES, normalizeArchetype, normalizeThemes } from './magic/archetypes.mjs';

export const PHASES = Object.freeze(['opening_hand', 'development', 'combat', 'end_game']);
export const DECISION_TYPES = Object.freeze([
  'mulligan', 'planning', 'priority', 'declare_attackers', 'declare_blockers', 'combat', 'target', 'mode', 'x_value',
  'library', 'discard', 'choice',
]);
export const REACHES = Object.freeze(['matchup', 'mine', 'theirs', 'everyone']);
export const FORMATS = Object.freeze(['modern', 'commander']);

const list = (v, allowed) => [...new Set((Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim().toLowerCase()).filter((x) => allowed.includes(x)))];

/** A clean scope from anything (a stored JSON, a model's proposal): unknown words dropped, never guessed. */
export function normalizeScope(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const format = FORMATS.includes(String(s.format ?? '').toLowerCase()) ? String(s.format).toLowerCase() : null;
  return {
    format,
    as: list((s.as ?? []).map?.(normalizeArchetype) ?? normalizeArchetype(s.as), ARCHETYPES),
    against: list((s.against ?? []).map?.(normalizeArchetype) ?? normalizeArchetype(s.against), ARCHETYPES),
    as_themes: normalizeThemes(s.as_themes),
    against_themes: normalizeThemes(s.against_themes),
    deck_id: s.deck_id ? String(s.deck_id) : null,
    phases: list(s.phases, PHASES),
    decision_types: list(s.decision_types, DECISION_TYPES),
  };
}

/** True when a scope has no dimensions set: a lesson from before environment 24. */
export const isUnscoped = (scope) => {
  const s = normalizeScope(scope);
  return !s.format && !s.as.length && !s.against.length && !s.as_themes.length && !s.against_themes.length && !s.deck_id && !s.phases.length && !s.decision_types.length;
};

/**
 * The phases a decision falls in. More than one can hold: a combat decision at lethal range is combat and end game.
 * Planning looks at the whole turn, so it gets every phase but the opening hand once the game is running.
 */
export function situationPhases(decisionType, facts = null) {
  if (decisionType === 'mulligan') return ['opening_hand'];
  const out = new Set();
  const lethal = facts && ((facts.opp_life != null && facts.opp_life <= 7) || (facts.my_life != null && facts.my_life > 0 && facts.my_life <= 7)
    || (facts.my_life > 0 && facts.opp_power >= facts.my_life));
  if (lethal) out.add('end_game');
  if (['declare_attackers', 'declare_blockers', 'combat'].includes(decisionType)) out.add('combat');
  if (decisionType === 'planning') { out.add('development'); out.add('combat'); }
  if (!out.size || (!lethal && !out.has('combat'))) out.add('development');
  return [...out];
}

/**
 * The scope-facing part of a situation: what the gate checks. `matchup` is the game's (archetypes.mjs buildMatchup);
 * the opponent side is what was disclosed to Steve, never the actual deck he wasn't told.
 */
export function scopeSituation({ matchup = null, format = null, decisionType = null, facts = null } = {}) {
  const me = matchup?.steve ?? {};
  const them = matchup?.opponent?.disclosed ?? {};
  return {
    format: matchup?.format ?? (FORMATS.includes(format) ? format : null),
    as: normalizeArchetype(me.archetype),
    against: normalizeArchetype(them.archetype),
    as_themes: normalizeThemes(me.themes),
    against_themes: normalizeThemes(them.themes),
    deck_id: me.deck_id ?? null,
    decision_type: decisionType,
    phases: situationPhases(decisionType, facts),
  };
}

const overlaps = (a, b) => a.some((x) => b.includes(x));

/**
 * Does a lesson apply here? Checked before any scoring, one dimension at a time; the first that fails is the reason.
 * Planning skips the phase check (it plans the whole turn) but keeps the decision-type check.
 */
export function scopeGate(rawScope, sit) {
  const s = normalizeScope(rawScope);
  if (s.format && s.format !== sit.format) return { ok: false, reason: sit.format ? `format_${s.format}_only` : 'format_unknown' };
  if (s.as.length && !s.as.includes(sit.as)) return { ok: false, reason: sit.as ? 'not_your_archetype' : 'your_archetype_unknown' };
  if (s.against.length && !s.against.includes(sit.against)) return { ok: false, reason: sit.against ? 'not_this_opponent_archetype' : 'opponent_archetype_unknown' };
  if (s.as_themes.length && !overlaps(s.as_themes, sit.as_themes ?? [])) return { ok: false, reason: 'not_your_themes' };
  if (s.against_themes.length && !overlaps(s.against_themes, sit.against_themes ?? [])) return { ok: false, reason: sit.against ? 'not_this_opponent_themes' : 'opponent_themes_unknown' };
  if (s.deck_id && s.deck_id !== sit.deck_id) return { ok: false, reason: 'other_deck' };
  if (s.decision_types.length && sit.decision_type && !s.decision_types.includes(sit.decision_type)) return { ok: false, reason: 'other_decision_type' };
  if (s.phases.length && sit.decision_type !== 'planning' && !overlaps(s.phases, sit.phases ?? [])) return { ok: false, reason: 'other_phase' };
  return { ok: true };
}

/**
 * How closely a lesson is aimed at this game, 0..1: the archetype factor. A lesson for this exact matchup and deck
 * beats one for the archetype, which beats a fundamental. Only called after the gate passed.
 */
export function scopeSpecificity(rawScope) {
  const s = normalizeScope(rawScope);
  let v = 0.55;
  if (s.as.length) v += 0.15;
  if (s.against.length) v += 0.15;
  if (s.as_themes.length || s.against_themes.length) v += 0.1;
  if (s.deck_id) v += 0.05;
  return Math.min(1, Number(v.toFixed(3)));
}

/**
 * The scope the runtime writes for a lesson Steve proposed. The game fills in what it knows (format, both archetypes
 * from the cited evidence's matchups); Steve only says how far it reaches, which themes it is about, and when it
 * applies. Themes he names must belong to the cited games' decks.
 */
export function scopeFromEvidence(refs = [], { reach = 'matchup', themes = null, phases = [], decision_types = [], deck_only = false } = {}) {
  const ups = refs.map((r) => (r && typeof r === 'object' ? r.matchup : null)).filter(Boolean);
  const formats = [...new Set(ups.map((m) => m.format).filter(Boolean))];
  const as = [...new Set(ups.map((m) => normalizeArchetype(m.as)).filter(Boolean))];
  const against = [...new Set(ups.map((m) => normalizeArchetype(m.against)).filter(Boolean))];
  const asThemesAvail = [...new Set(ups.flatMap((m) => normalizeThemes(m.as_themes)))];
  const againstThemesAvail = [...new Set(ups.flatMap((m) => normalizeThemes(m.against_themes)))];
  const decks = [...new Set(refs.map((r) => r?.deck).filter(Boolean))];
  const r = REACHES.includes(reach) ? reach : 'matchup';
  const keepMine = r === 'matchup' || r === 'mine';
  const keepTheirs = r === 'matchup' || r === 'theirs';
  return normalizeScope({
    format: formats.length === 1 ? formats[0] : null,
    as: keepMine ? as : [],
    against: keepTheirs ? against : [],
    as_themes: keepMine ? normalizeThemes(themes?.as).filter((t) => asThemesAvail.includes(t)) : [],
    against_themes: keepTheirs ? normalizeThemes(themes?.against).filter((t) => againstThemesAvail.includes(t)) : [],
    deck_id: deck_only && decks.length === 1 ? decks[0] : null,
    phases, decision_types,
  });
}

/**
 * A lesson wider than its evidence stays a hypothesis: one that claims any archetype of his own needs evidence from at
 * least two of his archetypes, one that claims any opponent needs two opponent archetypes. Returns why, or null.
 */
export function widerThanEvidence(scope, refs = []) {
  const s = normalizeScope(scope);
  const ups = refs.filter((r) => r && typeof r === 'object' && r.stance !== 'contradictory').map((r) => r.matchup).filter(Boolean);
  if (!ups.length) return null;
  const mine = new Set(ups.map((m) => normalizeArchetype(m.as)).filter(Boolean));
  const theirs = new Set(ups.map((m) => normalizeArchetype(m.against)).filter(Boolean));
  if (!s.as.length && mine.size < 2) return `claims any archetype of yours but its evidence comes from ${mine.size ? [...mine].join('/') : 'no labelled'} games only`;
  if (!s.against.length && theirs.size < 2) return `claims any opponent but its evidence comes from games against ${theirs.size ? [...theirs].join('/') : 'unlabelled decks'} only`;
  return null;
}

/** One line a person can read: "Ramp vs Aggro · themes vs tokens · combat". */
export function describeScope(rawScope) {
  const s = normalizeScope(rawScope);
  const cap = (a) => a.charAt(0).toUpperCase() + a.slice(1);
  const parts = [`${s.as.length ? s.as.map(cap).join('/') : 'Any'} vs ${s.against.length ? s.against.map(cap).join('/') : 'any'}`];
  if (s.as_themes.length) parts.push(`your ${s.as_themes.join(', ')}`);
  if (s.against_themes.length) parts.push(`their ${s.against_themes.join(', ')}`);
  if (s.format) parts.push(s.format);
  if (s.deck_id) parts.push('one deck');
  if (s.phases.length) parts.push(s.phases.join('/').replaceAll('_', ' '));
  if (s.decision_types.length) parts.push(`at ${s.decision_types.join('/').replaceAll('_', ' ')}`);
  return parts.join(' · ');
}
