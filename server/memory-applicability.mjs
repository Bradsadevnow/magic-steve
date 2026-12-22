// When a memory may come up at all (Brad, 2026-12-22): structured conditions over the situation a game can see, checked
// before recall ranks anything. Meaning decides how well a memory fits; applicability decides whether it is a candidate.
//
// A memory's conditions are {all, none, decision_types}: every tag in `all` must hold, no tag in `none` may hold, and the
// decision must be one of `decision_types` when any are given. Tags are the knowledge library's own situation tags
// (knowledge-context.mjs situationTags), computed from the board at each decision. Nothing is read out of a memory's
// wording: "develop mana in turns 1-3" and "if you failed to develop mana in turns 1-3" name the same turns and apply
// at different times, so conditions are written at extraction and reviewed by Brad.
//
// At planning, decision types don't narrow (the plan covers the turn's decisions); situation tags still do.
// Unknown never means any: when the situation could not be read, a memory with conditions is not a candidate. A memory
// with no conditions stays a candidate as before and is counted as unconditioned in the recall record.
import { SITUATION_TAGS } from './knowledge-context.mjs';
import { DECISION_TYPES } from './knowledge-scope.mjs';
import { TRAJECTORY_TAGS } from './magic/trajectory.mjs';

// Where the game stands (SITUATION_TAGS) and how it is moving (TRAJECTORY_TAGS, from this game's history).
export const CONDITION_TAGS = Object.freeze([...SITUATION_TAGS, ...TRAJECTORY_TAGS]);

const pick = (value, allowed, dropped) => [...new Set((Array.isArray(value) ? value : value == null || value === '' ? [] : [value])
  .map(x => String(x).trim().toLowerCase().replace(/[\s-]+/gu, '_'))
  .filter(x => x && (allowed.includes(x) || (dropped.push(x), false))))];

/** Clean conditions from a model's answer or a stored JSON: unknown words are dropped (and listed), never guessed. */
export function normalizeApplicability(raw, dropped = []) {
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  if (!value || typeof value !== 'object') return null;
  const all = pick(value.all, CONDITION_TAGS, dropped);
  const none = pick(value.none, CONDITION_TAGS, dropped).filter(tag => !all.includes(tag));
  const decisionTypes = pick(value.decision_types, DECISION_TYPES, dropped);
  if (!all.length && !none.length && !decisionTypes.length) return null;
  return { all, none, decision_types: decisionTypes };
}

/**
 * Whether a memory may come up here. `situation` is { tags, decisionType } from the game; tags null means the board
 * could not be read. Returns { ok } or { ok: false, reason, detail }.
 */
export function checkApplicability(conditions, situation) {
  const app = normalizeApplicability(conditions);
  if (!app) return { ok: true, unconditioned: true };
  // A turn's plan looks ahead to every decision in it, so decision types don't narrow planning; tags still do.
  if (app.decision_types.length && situation?.decisionType !== 'planning') {
    if (!situation?.decisionType) return { ok: false, reason: 'situation_unknown', detail: 'decision type unknown' };
    if (!app.decision_types.includes(situation.decisionType)) return { ok: false, reason: 'not_applicable', detail: `not at ${situation.decisionType}` };
  }
  if (app.all.length || app.none.length) {
    if (!Array.isArray(situation?.tags)) return { ok: false, reason: 'situation_unknown', detail: 'board not read' };
    if (situation.trajectoryKnown === false && [...app.all, ...app.none].some(tag => TRAJECTORY_TAGS.includes(tag))) {
      return { ok: false, reason: 'situation_unknown', detail: 'game history not read' };
    }
    const tags = new Set(situation.tags);
    const missing = app.all.filter(tag => !tags.has(tag));
    if (missing.length) return { ok: false, reason: 'not_applicable', detail: `needs ${missing.join(', ')}` };
    const present = app.none.filter(tag => tags.has(tag));
    if (present.length) return { ok: false, reason: 'not_applicable', detail: `not when ${present.join(', ')}` };
  }
  return { ok: true };
}

const words = tag => tag.replace(/_/gu, ' ');
/** The conditions in plain words, for review and the library: "when early game · not when behind on board · at mulligan". */
export function describeApplicability(conditions) {
  const app = normalizeApplicability(conditions);
  if (!app) return '';
  return [
    app.all.length && `when ${app.all.map(words).join(' + ')}`,
    app.none.length && `not when ${app.none.map(words).join(' or ')}`,
    app.decision_types.length && `at ${app.decision_types.map(words).join(' or ')}`,
  ].filter(Boolean).join(' · ');
}

/** The prompt's lines asking for conditions, naming every allowed word. */
export const APPLICABILITY_PROMPT = [
  'Give each proposal "applies": the situations where it should come up in a future game, built only from these words.',
  `Situation tags (computed from the board at each decision): ${SITUATION_TAGS.join(', ')}.`,
  `Trajectory tags (how the game is moving): life_falling (life dropped by a fifth of starting life across the last two turns, long before low_life), board_gap_growing (an opponent's board lead grew two turns running). Use these for warnings about a developing threat; low_life means 12 or less.`,
  `Decision types: ${DECISION_TYPES.join(', ')}.`,
  '"applies":{"all":[tags that must all hold],"none":[tags that must not hold],"decision_types":[where it applies]}. Choose by meaning, not by the words in the fact: a rule for developing early is {"all":["early_game"]}; a rule for recovering from slow development is {"all":["mana_short"]}, even though both mention the same turns. Leave a list empty when it does not narrow the situation; use {} when the belief holds in any situation.',
].join(' ');
