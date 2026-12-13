import { getLatestAffectState, recordAffectEvent } from './memory.mjs';

// Steve's game mind (Magic Steve, Brad 2026-12-12): three dimensions in place of the six emotions,
// one state system for a Magic player. Each runs 0–1 and rests at 0.5, the middle of its two ends.
export const MIND_KEYS = Object.freeze([
  'posture',     // 0 careful … 1 aggressive
  'momentum',    // 0 losing ground … 1 on a roll
  'confidence',  // 0 doubtful … 1 sure
]);

// The words for each end, for feelings on memories, dreams and recall.
export const MIND_POLES = Object.freeze({
  posture: ['careful', 'aggressive'],
  momentum: ['losing ground', 'on a roll'],
  confidence: ['doubtful', 'sure'],
});

export const AFFECT_BASELINE = Object.freeze({ posture: 0.5, momentum: 0.5, confidence: 0.5 });
const BASELINE = AFFECT_BASELINE;

let affectState = { ...BASELINE };

function finiteNum(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function zeroDelta() {
  return Object.fromEntries(MIND_KEYS.map(key => [key, 0]));
}

export function normalizeAffectState(raw) {
  const next = {};
  for (const key of MIND_KEYS) {
    next[key] = round2(clamp(finiteNum(raw?.[key], BASELINE[key]), 0, 1));
  }
  return next;
}

export function initAffect() {
  const saved = getLatestAffectState();
  affectState = (saved && typeof saved === 'object') ? normalizeAffectState(saved) : { ...BASELINE };
  return getAffectState();
}

export function getAffectState() {
  return { ...affectState };
}

export function applyAffectShift(rawDelta = {}, cause = 'interaction_modulation', lineage = {}) {
  const decayRate = 0.18;
  const delta = {};
  const nextState = {};
  let anyShift = false;

  for (const key of MIND_KEYS) {
    const cur = finiteNum(affectState[key], BASELINE[key]);
    const decayed = cur + (BASELINE[key] - cur) * decayRate;
    const d = round2(clamp(finiteNum(rawDelta?.[key], 0), -0.35, 0.35));
    if (d !== 0) anyShift = true;
    delta[key] = d;
    nextState[key] = round2(clamp(decayed + d, 0, 1));
  }

  affectState = nextState;

  recordAffectEvent({
    kind: anyShift ? 'signal.shift' : 'signal.decay',
    cause,
    delta,
    resultingState: affectState,
    ...lineage,
  });

  return getAffectState();
}

export function resetAffectOnSleep(lineage = {}) {
  affectState = { ...BASELINE };
  recordAffectEvent({
    kind: 'signal.decay',
    cause: 'sleep_consolidation_reset',
    delta: zeroDelta(),
    resultingState: affectState,
    ...lineage,
  });
  return getAffectState();
}

/** The game mind belongs to one game (Brad, 2026-12-13): every game starts from rest. */
export function resetAffectForGame() {
  affectState = { ...BASELINE };
  recordAffectEvent({ kind: 'signal.decay', cause: 'game_start_reset', delta: zeroDelta(), resultingState: affectState });
  return getAffectState();
}

export function moodLabelOf(s) {
  if (s.momentum >= 0.65 && s.confidence >= 0.6) return 'on a roll';
  if (s.momentum <= 0.35 && s.confidence <= 0.4) return 'rattled';
  if (s.posture >= 0.68) return 'all-in';
  if (s.momentum <= 0.35) return 'on the back foot';
  if (s.confidence >= 0.65) return 'locked in';
  if (s.posture <= 0.32) return 'cautious';
  return 'steady';
}

export function getAffectMoodLabel() {
  return moodLabelOf(affectState);
}

// How alike two moods feel, 1 = the same, 0 = far apart. Straight-line distance across the
// three dimensions, so on-a-roll vs rattled land far apart. (Comparing raw values by angle
// called calm and hyped 91% alike, because the resting mood is above zero everywhere.)
// MOOD_FAR is how far apart counts as no resemblance: about 0.8 of swing across the three dimensions.
const MOOD_FAR = 0.8;
export function moodSimilarity(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return 0;
  let sumSq = 0;
  let hasAny = false;
  for (const key of MIND_KEYS) {
    if (a[key] === undefined || b[key] === undefined) continue;
    const diff = clamp(finiteNum(a[key], 0), 0, 1) - clamp(finiteNum(b[key], 0), 0, 1);
    sumSq += diff * diff;
    hasAny = true;
  }
  if (!hasAny) return 0;
  return round2(clamp(1 - Math.sqrt(sumSq) / MOOD_FAR, 0, 1));
}

// What Steve felt in a mood: up to two dimensions clearly away from rest, strongest first, in the
// words for the end they lean to ("losing ground, doubtful"). Null for a resting mood or no mood.
export function feelingOf(state) {
  if (!state || typeof state !== 'object') return null;
  const leaning = MIND_KEYS.map(key => [key, Number(state[key]) - AFFECT_BASELINE[key]])
    .filter(([, lean]) => Number.isFinite(lean) && Math.abs(lean) >= 0.1).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2);
  return leaning.length ? leaning.map(([key, lean]) => MIND_POLES[key][lean > 0 ? 1 : 0]).join(', ') : null;
}

// The reaction family a mood leans toward most, for a turn whose appraisal gave none. Null at rest.
const LEAN_FAMILY = { posture: ['bracing', 'pressing'], momentum: ['slipping', 'surging'], confidence: ['doubting', 'assured'] };
export function leaningFamilyOf(state) {
  if (!state || typeof state !== 'object') return null;
  const [top] = MIND_KEYS.map(key => [key, Number(state[key]) - AFFECT_BASELINE[key]])
    .filter(([, lean]) => Number.isFinite(lean) && Math.abs(lean) >= 0.1).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return top ? LEAN_FAMILY[top[0]][top[1] > 0 ? 1 : 0] : null;
}
