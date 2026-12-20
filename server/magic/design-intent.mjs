// Deck design intent for the Commander planner (environment 58, Brad 2026-12-20).
//
// Four sources, four roles:
//   authoritative rules     what is legally possible
//   observed game state     what is true now
//   deck design intent      strategic direction: what the deck is built to do, what it leaves out, when to switch routes
//   experiential memory     judgment from earlier play
//
// The planner has never read deck memory (environment 22: "never experiential deck memories"), and still doesn't read
// beliefs from play. Design intent is the one exception: Brew beliefs (lessons.mjs sourceOf === 'brew') in the
// strategic categories, from the deck memory revision the game pinned. It is shown when he forms a strategy and when he
// reconsiders one (a contradicted strategy assumption, or no active strategy because he just abandoned it), so a route
// that dies on turn eight can be replaced with the alternatives worked out in the Workshop. Not on routine calls.
import { sourceOf } from './lessons.mjs';

export const STRATEGIC_CATEGORIES = ['design', 'game_plan', 'threats'];
const ORDER = new Map(STRATEGIC_CATEGORIES.map((c, i) => [c, i]));

/** Brew design intent from a deck memory revision's items: strategic categories, never a belief from play. */
export function designIntentFrom(items, { limit = 12 } = {}) {
  return (items ?? [])
    .map(item => ({
      id: item.fact_id ?? item.id, fact: String(item.fact ?? '').trim(), category: String(item.category ?? ''),
      from_play: item.from_play ?? String(item.activity_refs_json ?? '').includes('"magic_play"'),
    }))
    .filter(m => m.fact && ORDER.has(m.category) && sourceOf(m) === 'brew')
    .sort((a, b) => ORDER.get(a.category) - ORDER.get(b.category) || Number(a.id) - Number(b.id))
    .slice(0, limit)
    .map(({ id, fact, category }) => ({ id, fact, category }));
}

/** Why this planning call is strategic, or null for a routine one. */
export function strategicPlanningReason(ledger, trigger = null) {
  if (!ledger?.commander) return null;
  if (!(ledger.entries ?? []).some(e => e.type === 'strategy' && (e.status === 'active' || e.status === 'proposed'))) return 'formulation';
  if (trigger?.reason === 'strategy_reconsideration') return 'reconsideration';
  if ((ledger.flags ?? []).some(f => !f.resolved_at && f.scope === 'strategy')) return 'reconsideration';
  return null;
}

/** The prompt block. Empty when there is nothing to show. */
export function renderDesignIntent(intent, reason) {
  if (!intent?.length || !reason) return '';
  const head = reason === 'formulation'
    ? 'What you and Brad worked out about this deck in the Workshop, before playing it. Use it to choose a route for this game.'
    : 'What you and Brad worked out about this deck in the Workshop. An assumption behind your strategy no longer holds: weigh the routes below against the board before you keep, revise or replace it.';
  return ['=== DECK DESIGN INTENT ===', head,
    'It is direction, not proof: the rules decide what is legal and the board decides what is true.',
    ...intent.map(m => `- [m${m.id}] (${m.category}) ${m.fact}`)].join('\n');
}
