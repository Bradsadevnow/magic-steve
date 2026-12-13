// Steve's game mind (Magic Steve, 2026-12-12): three dimensions in place of the six emotions, and the six
// reactions the appraisal picks from, two per dimension. Every view shares these names, colours and glyphs,
// so a feeling looks the same in Chat, NerdStats and Memory. Keep in step with server/affect.mjs and
// server/feelings.mjs.

/** The three dimensions, each 0–1 with its two ends. */
export const MIND = ['posture', 'momentum', 'confidence'];
export const MIND_POLES = {
  posture: ['careful', 'aggressive'],
  momentum: ['losing ground', 'on a roll'],
  confidence: ['doubtful', 'sure'],
};
// Steve's resting game mind: the middle of every dimension. Keep in step with AFFECT_BASELINE.
// Each dimension's sticker icon, for the prism corners and the stat labels.
export const MIND_ICONS = { posture: '⚔️', momentum: '🌊', confidence: '⭐' };
export const RESTING_MOOD = { posture: 0.5, momentum: 0.5, confidence: 0.5 };

/** The six reactions: which way each one moves his game mind. */
export const FEELINGS = ['pressing', 'bracing', 'surging', 'slipping', 'assured', 'doubting'];
const LEANS = { posture: ['bracing', 'pressing'], momentum: ['slipping', 'surging'], confidence: ['doubting', 'assured'] };

// One colour lookup for both: a dimension's gradient, and each reaction's (the warm end of the dimension it pushes up).
export const MOOD_COLORS = {
  posture: ['#ff8a5c', '#ff5c7c'],
  momentum: ['#4ee6c9', '#2ec4b6'],
  confidence: ['#ffd166', '#ffb347'],
  pressing: ['#ff8a5c', '#ff5c7c'],
  bracing: ['#72b5ff', '#5a8dee'],
  surging: ['#4ee6c9', '#2ec4b6'],
  slipping: ['#c77dff', '#9d4edd'],
  assured: ['#ffd166', '#ffb347'],
  doubting: ['#ff74c8', '#ff4fa7'],
};

export const FEELING_LABELS = {
  posture: 'Posture', momentum: 'Momentum', confidence: 'Confidence',
  pressing: 'Pressing', bracing: 'Bracing', surging: 'Surging', slipping: 'Slipping', assured: 'Assured', doubting: 'Doubting',
};

/** The reactions a mood leans toward (a dimension 0.1 or more from rest, strongest first), at most two. */
export function liftedFeelings(mood) {
  if (!mood || typeof mood !== 'object') return [];
  return MIND.map(key => [key, Number(mood[key]) - RESTING_MOOD[key]])
    .filter(([, lean]) => Number.isFinite(lean) && Math.abs(lean) >= 0.1).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 2).map(([key, lean]) => LEANS[key][lean > 0 ? 1 : 0]);
}

/** A dimension's value in words: "on a roll 0.71", or "steady" near the middle. */
export function poleWord(key, value) {
  const lean = Number(value) - RESTING_MOOD[key];
  if (!Number.isFinite(lean) || Math.abs(lean) < 0.1) return 'steady';
  return MIND_POLES[key][lean > 0 ? 1 : 0];
}

/** His mood in a few words, the same rules as the server's moodLabelOf. */
export function moodLabel(s) {
  if (!s) return 'steady';
  if (s.momentum >= 0.65 && s.confidence >= 0.6) return 'on a roll';
  if (s.momentum <= 0.35 && s.confidence <= 0.4) return 'rattled';
  if (s.posture >= 0.68) return 'all-in';
  if (s.momentum <= 0.35) return 'on the back foot';
  if (s.confidence >= 0.65) return 'locked in';
  if (s.posture <= 0.32) return 'cautious';
  return 'steady';
}

/** The reaction family behind a reaction id like "surging" or "surging.won_it". */
export function feelingOf(reaction) {
  return String(reaction || '').split('.')[0].trim().toLowerCase();
}

/** "Surging", for a reaction id; the id itself when it isn't a feeling. */
export function feelingLabel(reaction) {
  const family = feelingOf(reaction);
  return FEELING_LABELS[family] || family.charAt(0).toUpperCase() + family.slice(1);
}
