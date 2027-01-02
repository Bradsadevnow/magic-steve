import { requiredTarget } from './request-kind.mjs';
// Environment 50 (2026-12-19): "choose one or more" spells. XMage asks for the modes one at a time: each pick leaves
// the list, the rest are renumbered, its own labels keep stray numbers ("3. Destroy target enchantment."), and "Done"
// appears. Nothing said what was already chosen. In 2026-12-19_23-17-34 (decisions 130-143) Steve picked "Destroy
// target creature" for Casualties of War, then read it as missing from the list, kept adding modes (artifact,
// enchantment, land), and at "Select an artifact" the only artifact was his own Food Token: he passed, which cancelled
// the spell, and he cast it again three times. This reads the mode loop back to him: what is chosen, what Done does,
// and which modes have no target he would want.

const TYPES = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle'];
const HARM = /\b(destroy|exile)\b[^.]*?\btarget (artifact|creature|enchantment|land|planeswalker|battle)\b/iu;
const MESSAGE = /^Choose mode \(selected (\d+) of (\d+)(?:, min (\d+))?\):\s*(.+)$/u;

/** The row that calls the whole spell off. */
export const isCancel = c => c?.id == null && c?.index != null && /^cancel$/iu.test(String(c.description ?? c.name ?? '').trim());
export const cleanLabel = text => String(text ?? '').replace(/^\s*\d+\.\s+/u, '').trim();
const same = (a, b) => cleanLabel(a).toLowerCase() === cleanLabel(b).toLowerCase();
const has = (card, type) => (card?.card_types ?? []).some(t => String(t).toLowerCase() === type)
  || (type === 'land' && card?.is_land === true);

/** Permanents of a type, split into the opponents' and yours. */
function holders(board, type) {
  const theirs = [];
  const yours = [];
  for (const player of board ?? []) {
    for (const card of player.battlefield ?? []) if (has(card, type)) (player.is_you ? yours : theirs).push(card);
  }
  return { theirs, yours };
}

/** A harmful mode's target note: none of theirs to hit, only yours. Null when an opponent has one. */
export function targetNote(text, board) {
  const found = HARM.exec(String(text ?? ''));
  if (!found) return null;
  const type = found[2].toLowerCase();
  const { theirs, yours } = holders(board, type);
  if (theirs.length) return null;
  if (yours.length) return `the only ${type}${yours.length > 1 ? 's' : ''} on the battlefield ${yours.length > 1 ? 'are' : 'is'} yours: ${yours.map(c => `${c.id} ${c.name}`).join(', ')}`;
  return `no ${type} on the battlefield`;
}

// 2026-12-21 (game 2026-12-21_13-53-05_knowledge, decisions 57-129): Kozilek's Command at X = 1 with "Exile target
// creature with mana value X or less" for Fear of Missing Out, which is mana value 2. XMage offers the mode, then finds
// no legal target and drops the spell without a word; Steve tried the same line 16 times. These say, from the
// catalog's mana values, which permanents an "X or less" target can reach.
const MV_LIMIT = /\btarget ((?:nonland )?(?:artifact|creature|enchantment|planeswalker|permanent|battle)(?: or (?:artifact|creature|enchantment|planeswalker|battle))?) with mana value X or less\b/iu;

const fitsKind = (card, kind) => kind === 'permanent' ? true
  : kind === 'nonland permanent' ? !has(card, 'land')
    : kind.replace(/^nonland /u, '').split(' or ').some(t => has(card, t));

/** The battlefield permanents an "X or less" target could ever reach, with each one's mana value; null when no such text. */
export function manaValueTargets(text, board, mvOf) {
  const found = MV_LIMIT.exec(String(text ?? ''));
  if (!found) return null;
  const kind = found[1].toLowerCase();
  const of = (mine) => (board ?? []).filter(pl => Boolean(pl.is_you) === mine).flatMap(pl => pl.battlefield ?? [])
    .filter(card => fitsKind(card, kind)).map(card => ({ card, mv: mvOf?.(card) ?? null }));
  return { kind, theirs: of(false), yours: of(true) };
}

const named = list => list.map(t => `${t.card.id} ${t.card.name} (MV ${t.mv ?? '?'})`).join(', ');

/**
 * At a known X: whether an "X or less" mode has a legal target. Returns { legal, text } or null when the text has no such
 * target, X is unknown, or a mana value is unknown (then nothing is claimed).
 */
export function manaValueTargetNote(text, x, board, mvOf) {
  if (!Number.isInteger(x)) return null;
  const t = manaValueTargets(text, board, mvOf);
  if (!t || [...t.theirs, ...t.yours].some(e => e.mv == null)) return null;
  const hit = t.theirs.filter(e => e.mv <= x);
  if (hit.length) return { legal: true, text: `at X = ${x} it can target ${named(hit)}` };
  const own = t.yours.filter(e => e.mv <= x);
  const theirs = t.theirs.length ? `no opposing ${t.kind} has mana value ${x} or less (${named(t.theirs)})` : `the opponent has no ${t.kind}`;
  if (own.length) return { legal: true, text: `at X = ${x} ${theirs}; only your own ${named(own)} would be a legal target` };
  return { legal: false, text: `at X = ${x} ${theirs}, so this mode has no legal target and the game cancels the spell` };
}

/** The modes printed on the card ("• Destroy target artifact."). */
export const printedModes = text => String(text ?? '').split(' // ')[0].split('\n').map(l => l.trim()).filter(l => /^[•●]/u.test(l)).map(l => l.replace(/^[•●]\s*/u, ''));

/**
 * The mode loop as Steve should read it, or null when this isn't one. `labels` gives each choice's clean text (with
 * a target note when one applies); `lines` say what is chosen and what Done does.
 */
export function modeChoice(p, cardText, { mvOf = null } = {}) {
  const found = MESSAGE.exec(String(p?.message ?? ''));
  if (!found) return null;
  const [, selected, total, min, spell] = found;
  const choices = p.choices ?? [];
  const isControl = c => /^(done|cancel)$/iu.test(cleanLabel(c.description));
  const remaining = choices.filter(c => !isControl(c)).map(c => cleanLabel(c.description));
  const modes = printedModes(cardText);
  // Modes missing from the list are either chosen or have no legal target at all (XMage leaves those out).
  const absent = modes.filter(m => !remaining.some(r => same(r, m)));
  const unavailable = absent.filter(m => targetNote(m, p.board)?.startsWith('no '));
  const chosen = absent.filter(m => !unavailable.includes(m));
  const n = Number(selected);
  const known = modes.length > 0 && chosen.length === n;
  const labels = new Map(choices.map(c => {
    const label = cleanLabel(c.description);
    const mvNote = isControl(c) ? null : manaValueTargetNote(label, p.casting?.x, p.board, mvOf)?.text;
    const note = isControl(c) ? null : mvNote ?? targetNote(label, p.board);
    return [c.index ?? c.id, note ? `${label} (${note})` : label];
  }));
  const done = choices.some(c => /^done$/iu.test(cleanLabel(c.description)));
  const lines = [
    `${spell} has you choose its modes one at a time (${n} of ${total} chosen so far${min ? `, at least ${min}` : ''}). A chosen mode leaves this list; its target is picked after you finish.`,
    n === 0 ? 'Pick the mode you want most; you can add more after.'
      : known ? `Already chosen: ${chosen.join(' ')}`
        : `${n} mode${n === 1 ? ' is' : 's are'} chosen already; this list no longer shows ${n === 1 ? 'it' : 'them'}.`,
    ...(done ? ['"Done" casts the spell with the modes already chosen. Add another mode only if you want its effect too: every chosen mode needs a target.'] : []),
    ...(unavailable.length ? [`Not offered because nothing can be targeted: ${unavailable.join(' ')}`] : []),
  ];
  return { spell, selected: n, total: Number(total), chosen: known ? chosen : null, labels, lines };
}

/**
 * A required target where every choice is his own permanent: passing doesn't skip just this target, it cancels the
 * spell (decision 140 of 2026-12-19_23-17-34: Casualties of War went back to his hand).
 */
export function ownTargetsLine(p) {
  // A target pick XMage marks required (environment 78: by its flags, not the word "Select", which blocks share).
  if (!requiredTarget(p)) return null;
  // Environment 107: the legend rule asks which one to KEEP, so the pick is not the one he loses.
  if (/\bto keep\b/iu.test(String(p.message ?? ''))) return 'The one you pick stays; the others with that name go to the graveyard. Keep an untapped one if you still need it this turn.';
  const choices = (p.choices ?? []).filter(c => c.id != null);
  if (!choices.length) return null;
  const yours = new Set((p.board ?? []).filter(pl => pl.is_you).flatMap(pl => pl.battlefield ?? []).map(c => String(c.id)));
  if (!choices.every(c => yours.has(String(c.id)) || c.controller === (p.board ?? []).find(pl => pl.is_you)?.name)) return null;
  const you = (p.board ?? []).find(pl => pl.is_you)?.name;
  // Nothing is lost when the pick goes back to his hand (2026-12-30_00-07-58 #31: Gemma "sacrificed" Simic Growth Chamber to
  // its own trigger to save Nykthos).
  const bounce = (p.stack ?? []).find(s => s.owner === you && /\breturn (?:a|an|another|target) [^.]*\byou control to its owner's hand\b/iu.test(String(s.ability_text ?? '')));
  if (bounce) {
    const self = choices.find(c => bounce.source_id != null && String(c.id) === String(bounce.source_id));
    return `The one you pick goes back to your hand. It isn't lost: you can play it again on a later turn.${self ? ` Picking ${self.id} ${self.name} itself undoes playing it.` : ''}`;
  }
  const spell = [...(p.stack ?? [])].reverse().find(s => !s.owner || s.owner === you)?.name;
  return `Every choice here is your own permanent. This target is required: passing cancels ${spell ? `your ${spell} entirely, so none of its modes happen` : 'the whole spell, not just this target'}. Weigh losing this permanent against losing the spell.`;
}
