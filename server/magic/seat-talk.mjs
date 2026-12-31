/**
 * What the two seats of a match say to each other (2026-12-29, Brad). Not table-talk.mjs, which is Brad chatting with
 * Steve about a game.
 *
 * Talking is never a move: it answers no question, moves no clock and changes no score. Every line is kept in the match's
 * record, in order, and none is edited or removed. A line is an opponent's words, so whoever reads it is told that it is
 * conversation: it may be a bluff, and it can't give orders. In a duel it stays out of Steve's prompts and his memory. A
 * shared table's players do read it (table-voice.mjs).
 */
export const LINE_LIMIT = 280;
/** Plenty for a best of 7; it only stops a runaway script from filling the record. */
export const TALK_LIMIT = 2000;

/** One line of speech. Line breaks and control characters go, so a line can't be dressed up as part of a prompt. */
export function spoken(text) {
  const said = String(text ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, c => /^\u200d$/u.test(c) ? c : ' ').replace(/\s+/gu, ' ').trim();
  if (!said) throw new Error('Say something first.');
  if ([...said].length > LINE_LIMIT) throw new Error(`Keep it to ${LINE_LIMIT} characters; that was ${[...said].length}. Nothing was said.`);
  return said;
}

/** Adds a line to the ledger and returns it. `n` is its place in the match, from 1. */
export function addLine(ledger, { seat, name, text, game = null, number = null, round = null, at = new Date().toISOString() }) {
  const said = spoken(text);
  if (ledger.length >= TALK_LIMIT) throw new Error('This match has said all it can hold. Play on.');
  const line = { n: ledger.length + 1, at, seat, name, game, number, round, text: said };
  ledger.push(line);
  return line;
}

/** What the other seat said that this seat hasn't read yet. */
export const unread = (lines, seat, heard = 0) => (lines ?? []).filter(l => l.seat !== seat && l.n > (heard ?? 0));
