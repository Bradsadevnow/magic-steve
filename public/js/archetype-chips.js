// Archetype and theme chips (environment 24): one look for Setup, the Table's matchup banner and the Knowledge page.
// Mirrors server/magic/archetypes.mjs's vocabulary; each archetype has its own glow colour and a little sigil.

export const ARCHETYPE_STYLE = Object.freeze({
  aggro: { label: 'Aggro', sigil: '⚔', hue: '#ff5a7a' },
  tempo: { label: 'Tempo', sigil: '🌀', hue: '#4ad8ff' },
  midrange: { label: 'Midrange', sigil: '🛡', hue: '#a98bff' },
  control: { label: 'Control', sigil: '❄', hue: '#7fb2ff' },
  ramp: { label: 'Ramp', sigil: '🌱', hue: '#6fe39a' },
  combo: { label: 'Combo', sigil: '✨', hue: '#ffd35a' },
});

export const ARCHETYPE_ORDER = Object.freeze(['aggro', 'tempo', 'midrange', 'control', 'ramp', 'combo']);

const themeLabel = (t) => String(t).replaceAll('_', ' ');

/** A glowing archetype chip; "any" or unknown get a quiet one. */
export function archetypeChip(doc, archetype, { prefix = '', unknown = 'Unknown' } = {}) {
  const style = ARCHETYPE_STYLE[archetype];
  const chip = doc.createElement('span');
  chip.className = `arch-chip${style ? ` is-${archetype}` : ' is-unknown'}`;
  if (style) chip.style.setProperty('--arch-hue', style.hue);
  chip.textContent = `${prefix}${style ? `${style.sigil} ${style.label}` : unknown}`;
  return chip;
}

/** Small theme pills ("graveyard", "big mana"). */
export function themeChips(doc, themes = [], { mark = '' } = {}) {
  return (themes || []).map((t) => {
    const pill = doc.createElement('span');
    pill.className = 'theme-chip';
    pill.textContent = `${mark}${themeLabel(t)}`;
    return pill;
  });
}

/** "Ramp vs Aggro" as two chips with a sparkly "vs" between them. */
export function matchupChips(doc, as, against, { unknownAgainst = 'Unknown opponent' } = {}) {
  const wrap = doc.createElement('span');
  wrap.className = 'arch-matchup';
  const vs = doc.createElement('span');
  vs.className = 'arch-vs';
  vs.textContent = 'vs';
  wrap.append(archetypeChip(doc, as, { unknown: 'Any' }), vs, archetypeChip(doc, against, { unknown: unknownAgainst }));
  return wrap;
}

/** Friendly words for the gate's reasons (knowledge-scope.mjs and memory recall). */
export const GATE_REASONS = Object.freeze({
  not_your_archetype: 'for a different archetype of yours',
  your_archetype_unknown: 'your deck has no archetype',
  not_this_opponent_archetype: 'for a different opponent archetype',
  opponent_archetype_unknown: "opponent's archetype unknown",
  not_your_themes: "not your deck's themes",
  not_this_opponent_themes: "not the opponent's themes",
  opponent_themes_unknown: "opponent's themes unknown",
  other_deck: 'learned for another deck',
  other_phase: 'a different phase of the game',
  other_decision_type: 'a different kind of decision',
  format_modern_only: 'Modern only',
  format_commander_only: 'Commander only',
  format_unknown: 'format unknown',
  below_min_score: 'applies, but scored under the floor',
  other_opponent_archetype: 'learned against a different archetype',
  nothing_in_this_situation: 'nothing in this situation',
});

export const gateReason = (reason) => GATE_REASONS[reason] ?? String(reason ?? '').replaceAll('_', ' ');

/** A lesson's scope in one line, like the server's describeScope: "Ramp vs Aggro · their tokens · combat". */
export function scopeText(scope) {
  if (!scope) return 'Any deck vs any opponent (from before scopes)';
  const names = (list) => list.map((a) => ARCHETYPE_STYLE[a]?.label ?? a).join('/');
  const parts = [`${scope.as?.length ? names(scope.as) : 'Any'} vs ${scope.against?.length ? names(scope.against) : 'any'}`];
  if (scope.as_themes?.length) parts.push(`your ${scope.as_themes.map(themeLabel).join(', ')}`);
  if (scope.against_themes?.length) parts.push(`their ${scope.against_themes.map(themeLabel).join(', ')}`);
  if (scope.format) parts.push(scope.format === 'modern' ? 'Modern' : 'Commander');
  if (scope.deck_id) parts.push('one deck');
  if (scope.phases?.length) parts.push(scope.phases.map(themeLabel).join('/'));
  if (scope.decision_types?.length) parts.push(`at ${scope.decision_types.map(themeLabel).join('/')}`);
  return parts.join(' · ');
}
