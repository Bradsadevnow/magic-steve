// What XMage is asking, from the request's structure first (Brad, 2026-12-23). A block once read as a required spell
// target because both messages start with "Select", and every block prompt said passing would cancel a spell.
// Order of evidence: XMage's action type, the choices' own types, its required/can_cancel flags, the step in the
// context. The message wording is used only where XMage sends nothing else (a GAME_ASK question, which target pick),
// and each answer says which kind of evidence it came from.

const text = p => String(p?.message ?? '');

/**
 * { kind, source } for a pending request. Kinds: mulligan, blockers, attackers, attack_target, target,
 * mana_choice, mode, priority, ask, other. source is 'action_type', 'choices', 'context' or 'message'.
 */
export function requestKind(p) {
  const at = String(p?.action_type ?? '');
  const choices = p?.choices ?? [];
  const types = new Set(choices.map(c => c?.choice_type).filter(Boolean));
  if (at === 'GAME_MULLIGAN') return { kind: 'mulligan', source: 'action_type' };
  if (at === 'GAME_DECLARE_BLOCKERS' || types.has('blocker')) return { kind: 'blockers', source: types.has('blocker') ? 'choices' : 'action_type' };
  if (at === 'GAME_DECLARE_ATTACKERS' || types.has('attacker')) return { kind: 'attackers', source: types.has('attacker') ? 'choices' : 'action_type' };
  if (at === 'GAME_PLAY_MANA') return { kind: 'mana_choice', source: 'action_type' };
  if (at === 'GAME_SELECT') {
    // With nothing to declare XMage sends the combat steps as a bare yes/no GAME_SELECT; the step says which.
    if (/declare blockers/iu.test(String(p.context ?? '')) && /^select blockers/iu.test(text(p))) return { kind: 'blockers', source: 'context' };
    if (/declare attackers/iu.test(String(p.context ?? '')) && /^select attackers/iu.test(text(p))) return { kind: 'attackers', source: 'context' };
    return { kind: 'priority', source: 'action_type' };
  }
  // A record with no action type (older games, hand-made fixtures) is read by its wording, as before.
  if (at === 'GAME_ASK' || !at && /^mulligan\b/iu.test(text(p))) {
    if (/^mulligan\b/iu.test(text(p))) return { kind: 'mulligan', source: 'message' };
    return { kind: 'ask', source: 'action_type' };
  }
  if (at === 'GAME_TARGET' || at === 'GAME_CHOOSE_TARGET') {
    if (/\bto attack\b/iu.test(text(p))) return { kind: 'attack_target', source: 'message' };
    return { kind: 'target', source: 'action_type' };
  }
  if (at === 'GAME_CHOOSE_ABILITY' || at === 'GAME_CHOOSE_CHOICE') {
    if (/^choose which mana|^pick a mana color/iu.test(text(p))) return { kind: 'mana_choice', source: 'message' };
    if (/^choose mode/iu.test(text(p))) return { kind: 'mode', source: 'message' };
    return { kind: 'ask', source: 'action_type' };
  }
  return { kind: 'other', source: 'action_type' };
}

/**
 * Whether a target pick must be made: XMage's own required flag, or, when a record has none, the wording ("up to").
 * Only a target request can be a required target.
 */
export function requiredTarget(p) {
  if (requestKind(p).kind !== 'target') return false;
  if (typeof p.required === 'boolean') return p.required;
  if (typeof p.can_cancel === 'boolean') return !p.can_cancel;
  return /^Select /u.test(text(p)) && !/\bup to\b/iu.test(text(p));
}
