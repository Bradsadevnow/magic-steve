/**
 * Target facts read off the board (environment 90). Two mistakes from the environment-89 harness report (2026-12-24):
 * removal cast at an opponent with no creatures (10 casts in 11 games: Shriekmaw evoked for nothing or into his own
 * Ohran Viper, Nameless Inversion aimed at a planeswalker three times and then at his own Llanowar Elves), and a
 * Thoughtseize pick he took for his own hand. Pure: the prompt and the audit read the same functions.
 */
const HARM = /\b(?:destroy|exile|damage|fights?|gains? control|loses all|can't block|sacrifice)\b|[+-][\dX]+\/-[1-9X]/iu;
const OTHER_TRIGGER = /^(?:whenever|at the beginning|when)\b/iu;
const ENTERS = /^when(?:ever)? [^,]*\benters\b/iu;
const ACTIVATED = /^(?:\{[^.]*?:|[+−-]?\d+\s*:|(?:tap|sacrifice|discard|pay|exile) [^.]*?:|[\w' -]+ — [^.]*?:|(?:scavenge|renew|haunt)\b|(?:II|III|IV|V)\b)/iu;

/** The first sentence that must hit someone else's creature to be worth anything, or null. Modal cards are left alone. */
export function creatureOnlyRemoval(rules, { ability = false } = {}) {
  const lines = (Array.isArray(rules) ? rules : [rules]).map(r => String(r ?? '')
    .replace(/\([^()]*\)/gu, '').replace(/"[^"]*"/gu, '').trim()).filter(l => l && !l.includes(' // '));   // no reminder text, granted abilities or other faces
  if (lines.some(l => /\bchoose (?:one|two|three|four|any number|up to)\b/iu.test(l))) return null;
  for (const line of lines) {
    if (!ability && (ACTIVATED.test(line) || (OTHER_TRIGGER.test(line) && !ENTERS.test(line)))) continue;
    for (const sentence of (ability ? line.replace(/^[^:]*:\s*/u, '') : line).split(/(?<=\.)\s+/u)) {
      if (!HARM.test(sentence)) continue;
      for (const m of sentence.matchAll(/\btarget ((?:[\w'-]+,? ){0,4}?)creature\b(?!s? (?:cards?|spells?|tokens? cards?)\b)([^.]{0,24})/giu)) {
        // "Artifact or creature", "creature or planeswalker", "creature, player": something else could be hit.
        if (/\b(?:or|and|player|opponent|permanent|artifact(?=,? $)|enchantment|planeswalker)\b/iu.test(m[1]) || /^(?:,| or\b)/u.test(m[2])) continue;
        if (/^ you control/iu.test(m[2])) continue;
        return sentence.replace(/^when(?:ever)? [^,]*,\s*/iu, '').replace(/\.$/u, '').trim();
      }
    }
  }
  return null;
}

const isCreature = c => (c.card_types ?? []).some(t => /^creature$/iu.test(t));

/** True when the board shows every opponent's battlefield and none holds a creature. */
export function opponentsHaveNoCreature(board) {
  const seats = (board ?? []).filter(s => s && !s.is_you && !s.has_left);
  return seats.length > 0 && seats.every(s => Array.isArray(s.battlefield) || s.battlefield == null) && !seats.some(s => (s.battlefield ?? []).some(isCreature));
}

/** For one cast or activation: what its creature-only removal can hit now. '' when there is nothing to say. */
export function noTargetNote(choice, rules, board) {
  if (!['cast', 'activate'].includes(choice?.action) || !opponentsHaveNoCreature(board)) return '';
  const text = choice.action === 'activate'
    ? (choice.playable_abilities ?? []).map(a => creatureOnlyRemoval(a, { ability: true })).find(Boolean)
    : creatureOnlyRemoval(rules);
  if (!text) return '';
  const walker = board.some(s => !s.is_you && (s.battlefield ?? []).some(c => (c.card_types ?? []).some(t => /^planeswalker$/iu.test(t))));
  return ` [NO OPPOSING CREATURE NOW${walker ? ' (a planeswalker is not one)' : ''}: "${text}" can only hit your own creature, or nothing]`;
}

/** Choosing a card out of an opponent's revealed hand: whose cards these are. */
export function revealedHandLine(p, textOf = () => '') {
  const choices = p.choices ?? [];
  if (!choices.length || !choices.every(c => c.target_type === 'card' && c.id != null)) return null;
  const you = (p.board ?? []).find(s => s.is_you);
  const words = s => [].concat(s.rules ?? [], s.ability_text ?? [], textOf(s.source_card ?? s.name) ?? []).join(' ');
  const spell = (p.stack ?? []).find(s => s.owner === you?.name && /\b(?:reveals? (?:their|his or her|its) hand|looks? at target (?:player|opponent)'s hand)\b/iu.test(words(s)));
  if (!spell) return null;
  const from = spell.targets?.map(t => String(t.name ?? '').replace(/ \(you\)$/u, '')).find(name => (p.board ?? []).some(s => s.name === name && !s.is_you));
  if (!from) return null;
  const seen = new Set((p.board ?? []).flatMap(s => ['hand', 'battlefield', 'graveyard', 'exile', 'command_zone'].flatMap(z => (Array.isArray(s[z]) ? s[z] : []))).map(c => String(c.id)));
  if (choices.some(c => seen.has(String(c.id)))) return null;
  const discards = /\bdiscards? that card\b/iu.test(words(spell));
  return `These cards are in ${from}'s hand, revealed by your ${spell.name}. They are not yours.${discards ? ` ${from} discards the one you pick.` : ''}`;
}
