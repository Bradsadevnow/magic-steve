// Steve's feelings, as a Magic player: the six reaction families the appraisal picks from, two per
// dimension of his game mind (posture, momentum, confidence), and the helpers that read saved ids.
// Recall, memory and affect use these. (Magic Steve, 2026-12-12: these replaced the six emotions.)

// One reaction family per direction: the family id is the way it mainly moves his game mind.
// Stable IDs are shared by recall and affect. The text labels can evolve.
export const REACTION_FAMILIES = [
  { id: 'pressing', label: 'Pressing', description: 'He sees an opening and wants to go in harder.', influence: { posture: 0.13, confidence: 0.03 }, reactions: [
    ['saw_an_opening', 'Saw an opening', 'opening'], ['racing_them', 'Racing them', 'race'],
    ['went_all_in', 'Went all in', 'all in'], ['punished_a_stumble', 'Punished a stumble', 'punish'],
  ] },
  { id: 'bracing', label: 'Bracing', description: 'A threat is coming and he wants to hold back and protect himself.', influence: { posture: -0.13 }, reactions: [
    ['big_threat_coming', 'Sees a big threat coming', 'threat'], ['holding_back', 'Holding back', 'hold'],
    ['protecting_his_life', 'Protecting his life total', 'defend'], ['waiting_them_out', 'Waiting them out', 'wait'],
  ] },
  { id: 'surging', label: 'Surging', description: 'The game swung his way or he won.', influence: { momentum: 0.13, confidence: 0.04 }, reactions: [
    ['game_swung', 'The game swung his way', 'swing'], ['won_it', 'Won it', 'win'],
    ['drew_the_answer', 'Drew the answer', 'topdeck'], ['broke_through', 'Broke through', 'breakthrough'],
  ] },
  { id: 'slipping', label: 'Slipping', description: 'He fell behind, got blown out, or lost.', influence: { momentum: -0.13, confidence: -0.03 }, reactions: [
    ['fell_behind', 'Fell behind', 'behind'], ['blown_out', 'Got blown out', 'blowout'],
    ['lost_it', 'Lost it', 'loss'], ['ran_out_of_gas', 'Ran out of gas', 'empty hand'],
  ] },
  { id: 'assured', label: 'Assured', description: 'His plan worked or he read the game right.', influence: { confidence: 0.13 }, reactions: [
    ['plan_worked', 'His plan worked', 'plan'], ['saw_lethal', 'Saw lethal', 'lethal'],
    ['read_them_right', 'Read them right', 'read'], ['clean_turn', 'Played a clean turn', 'clean'],
  ] },
  { id: 'doubting', label: 'Doubting', description: 'He misplayed, the plan fell apart, or his reason did not match his move.', influence: { confidence: -0.13 }, reactions: [
    ['misplayed', 'Misplayed', 'misplay'], ['plan_fell_apart', 'The plan fell apart', 'plan failed'],
    ['reason_missed_move', 'His reason didn\'t match his move', 'mismatch'], ['second_guessing', 'Second-guessing himself', 'doubt'],
  ] },
].map(family => ({ ...family, reactions: family.reactions.map(([id, label, alias]) => ({
  id: `${family.id}.${id}`, label, aliases: [alias],
})) }));

// Saved turns from before the game mind name emotion families; they map to nothing now and read as no reaction.
export const LEGACY_REACTION_FAMILIES = Object.freeze({});

/** Today's id for a family or sub-reaction id ("surging.won_it" stays "surging.won_it"). */
export function currentReactionId(id) {
  if (typeof id !== 'string' || !id) return id;
  const [family, ...rest] = id.split('.');
  const current = LEGACY_REACTION_FAMILIES[family];
  return current ? [current, ...rest].join('.') : id;
}

const REACTION_KEY = /^(reaction|primaryReaction|secondaryReaction|primary_reaction|secondary_reaction|trace_reaction|reactions)$/u;
/** JSON.parse for saved turns and events: old reaction names come back as today's ids. */
export function parseWithCurrentReactions(text) {
  return JSON.parse(text, (key, value) => {
    if (!REACTION_KEY.test(key)) return value;
    if (Array.isArray(value)) return value.map(currentReactionId);
    return currentReactionId(value);
  });
}

/** The emotion family for any reaction id, old or new; null when it isn't one. */
export function reactionFamilyOf(id) {
  const family = currentReactionId(id)?.split?.('.')[0];
  return REACTION_FAMILIES.some(entry => entry.id === family) ? family : null;
}
