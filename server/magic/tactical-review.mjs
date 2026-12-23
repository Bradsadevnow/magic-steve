import { combatValuation } from './combat-valuation.mjs';
import { sequenceInstructions, sequencingReview, tacticalIncludes } from './tactical-sequence.mjs';

export function reviewTactics(p, mode, { line = null, transition = null } = {}) {
  if (!mode) return null;
  const sequence = tacticalIncludes(mode, 'sequence') ? sequencingReview(p, line, transition) : null;
  const valuation = tacticalIncludes(mode, 'valuation') ? combatValuation(p)?.lines ?? null : null;
  if (!sequence && !valuation) return null;
  return { ...(sequence && { sequence }), ...(valuation && { valuation }) };
}

export function tacticalPrompt(review, mode, p) {
  const parts = [];
  if (review?.valuation) parts.push(`=== RESOURCE TRADEOFFS ===\n${review.valuation.join('\n')}`);
  if (review?.sequence) parts.push(`=== CURRENT SEQUENCE ===\n${review.sequence.join('\n')}`);
  // Environment 80 (Brad, 2026-12-23): the how-to is shown only while a line is set. Every open priority stop carried
  // it (7% of a decision prompt), and in 2,954 showings across 60 games neither Gemma nor GPT ever sent a line.
  if (tacticalIncludes(mode, 'sequence') && review?.sequence) {
    parts.push(`=== SEQUENCING ===\n${sequenceInstructions}`);
  }
  return parts.join('\n\n');
}
