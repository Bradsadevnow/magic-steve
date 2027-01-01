/**
 * One finished game or match as a story, in one file (2026-12-31, Brad): who said what, what they meant by it, what came
 * back to them, the turns of the game, how it ended and what each kept from it. Written for making videos, so everything
 * carries its time, and nothing needs the game's own records to be understood.
 *
 * The shape is a promise to whatever reads these files: docs/EPISODES.md. Adding a field is fine. Renaming, removing or
 * giving one a new meaning raises EPISODE_VERSION and changes that page; tests/episode.test.mjs holds the shape still.
 *
 * It holds the players' private notes. It is only written once the game is over, to data/magic/episodes on this computer,
 * and no seat can read it.
 */
import fs from 'node:fs';
import path from 'node:path';

export const EPISODE_VERSION = 1;
/** Draws, lands, mana and blocks one by one are the noise of a game. */
const QUIET = / (?:drew a card|drew \d+ cards|played |sacrificed (?:Treasure|Clue|Food|Gold) Token|blocked )/u;
const SWING = 8;   // life lost at once that is worth a cut
const clean = text => String(text).replace(/ \[[0-9a-f]{3}\]/gu, '');

/**
 * `cast`: [{ seat, id, name, app, deck, commander, model, person, bot }]. `events`, in order, each with `at`:
 *   { type: 'talk', line, player, text, game }     { type: 'intent', line, text }     { type: 'log', text, turn, active, game }
 *   { type: 'beef', to, player, stands, was, why, wants, angle, because, saw, round }
 *   { type: 'deal', deal, from, to, terms, state: 'offered' | 'on' | 'over' | 'declined' | 'gone', round }
 *   { type: 'came_back', seat, id, note, because }     { type: 'looked_back', seat, notes }
 */
export function buildEpisode({ id, kind, format, started_at, finished_at, cast, result, events }) {
  // Private notes are in here, so a game still going has no episode.
  if (!finished_at || !result) throw new Error('An episode is only told once the game is over.');
  const start = Date.parse(started_at), names = Object.fromEntries(cast.map(c => [c.seat, c.name]));
  const meant = new Map(events.filter(e => e.type === 'intent').map(e => [e.line, e.text])), kept = {};
  const beats = [];
  let turn = null, active = null;
  for (const e of events) {
    const at = e.at ?? null, beat = { at, t: at ? Math.max(0, Math.round((Date.parse(at) - start) / 100) / 10) : null, ...(e.game && { game: e.game }) };
    if (e.type === 'log') {
      turn = e.turn ?? turn; active = e.active ?? active;
      if (QUIET.test(e.text)) continue;
      const lost = /^(\S+) lost (\d+) life/u.exec(e.text);
      beats.push({ ...beat, type: 'game', turn, active, text: clean(e.text), ...(lost && Number(lost[2]) >= SWING && { swing: Number(lost[2]) }) });
    } else if (e.type === 'talk') beats.push({ ...beat, type: 'said', turn: e.round ?? turn, active, who: e.player, line: e.line, text: e.text, ...(meant.has(e.line) && { meant: meant.get(e.line) }) });
    else if (e.type === 'came_back') beats.push({ ...beat, type: 'remembered', turn, active, who: e.seat, memory: e.id ?? null, text: e.note, because: e.because });
    else if (e.type === 'beef') beats.push({ ...beat, type: 'beef', turn: e.round ?? turn, active, who: e.to, about: e.player, stands: e.stands, was: e.was ?? null, text: e.why, ...(e.wants && { wants: e.wants }), ...(e.angle && { angle: e.angle }), rests_on: e.because, ...(e.saw && { game_saw: e.saw }) });
    else if (e.type === 'deal' && e.state !== 'gone') beats.push({ ...beat, type: 'deal', turn: e.round ?? turn, active, who: e.from, about: e.to, text: e.terms, state: e.state, deal: e.deal });
    else if (e.type === 'looked_back') kept[e.seat] = e.notes;   // looking back again replaces it
  }
  beats.forEach((b, i) => { b.n = i + 1; });
  const pick = test => beats.filter(test).map(b => b.n);
  return {
    version: EPISODE_VERSION, id, title: `${cast.map(c => c.name).join(', ').replace(/, ([^,]*)$/u, ' and $1')}: ${kind}`, kind, format, started_at, finished_at,
    seconds: Math.round((Date.parse(finished_at) - start) / 1000), cast, result, names,
    /** Beat numbers, for finding the good parts first. */
    marks: { private_notes: pick(b => b.meant), callbacks: pick(b => b.type === 'remembered'), beef: pick(b => b.type === 'beef'), squashed: pick(b => b.type === 'beef' && b.was && !['even', 'squashed'].includes(b.was) && ['even', 'squashed'].includes(b.stands)), deals: pick(b => b.type === 'deal' && b.state === 'on'), big_swings: pick(b => b.swing), knocked_out: pick(b => b.type === 'game' && /has lost the game/u.test(b.text)) },
    beats, kept,
  };
}

/** Saves episodes in one folder. Trouble here never reaches a game. */
export function createEpisodes({ dir, log = () => {} }) {
  return {
    write(input) {
      try {
        const folder = dir(), file = path.join(folder, `${String(input.id).replace(/[^\w-]/gu, '_')}.json`);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(buildEpisode(input), null, 2)}\n`);
        fs.renameSync(`${file}.tmp`, file);
        return file;
      } catch (e) { log(`The episode file couldn't be written: ${e.message}`); return null; }
    },
  };
}
