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
  if (tacticalIncludes(mode, 'sequence') && (p.action_type === 'GAME_SELECT' || review?.sequence)) {
    parts.push(`=== SEQUENCING ===\n${sequenceInstructions}`);
  }
  return parts.join('\n\n');
}
