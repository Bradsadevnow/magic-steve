import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEpisode, EPISODE_VERSION } from '../server/magic/episode.mjs';

const at = s => new Date(Date.parse('2026-12-31T20:00:00Z') + s * 1000).toISOString();
const game = {
  id: 'g1', kind: 'a duel', format: 'commander', started_at: at(0), finished_at: at(600), result: { winner: 'Ann', score: null, standings: [{ name: 'Ann', place: 1 }] },
  cast: [{ seat: 'Ann', id: 'ann', name: 'Ann', app: null, model: 'm', deck: 'Elves', commander: 'Lathril' }, { seat: 'Bob', id: null, name: 'Bob', app: null, model: null, deck: 'Goblins', commander: null, bot: true }],
  events: [
    { type: 'log', at: at(1), text: 'Ann drew a card', turn: 1, active: 'Ann' },
    { type: 'log', at: at(2), text: 'Ann cast Lathril [abc]', turn: 1, active: 'Ann' },
    { type: 'talk', at: at(3), line: 1, player: 'Ann', text: 'I come in peace', round: 1 },
    { type: 'intent', at: at(3), line: 1, text: 'I do not' },
    { type: 'came_back', at: at(4.25), seat: 'Bob', id: 'm-1', note: 'Ann lies.', because: 'Ann said "I come in peace"' },
    { type: 'log', at: at(500), text: 'Bob lost 12 life', turn: 6, active: 'Ann' },
    { type: 'log', at: at(501), text: 'Bob has lost the game', turn: 6, active: 'Ann' },
    { type: 'looked_back', at: at(590), seat: 'Ann', notes: [{ id: 'm-2', kind: 'meant', text: 'I fooled Bob.', about: ['Bob'], rests_on: [{ ref: 'I1', text: 'I do not' }] }] },
  ],
};

// docs/EPISODES.md promises this shape to other programs. If this test has to change for anything but a new field, raise
// EPISODE_VERSION and say what changed on that page.
test('the episode file keeps the shape other programs read (version 1)', () => {
  assert.equal(EPISODE_VERSION, 1);
  assert.deepEqual(buildEpisode(game), {
    version: 1, id: 'g1', title: 'Ann and Bob: a duel', kind: 'a duel', format: 'commander', started_at: at(0), finished_at: at(600), seconds: 600,
    cast: game.cast, result: game.result, names: { Ann: 'Ann', Bob: 'Bob' },
    marks: { private_notes: [2], callbacks: [3], beef: [], squashed: [], deals: [], big_swings: [4], knocked_out: [5] },
    beats: [
      { at: at(2), t: 2, type: 'game', turn: 1, active: 'Ann', text: 'Ann cast Lathril', n: 1 },
      { at: at(3), t: 3, type: 'said', turn: 1, active: 'Ann', who: 'Ann', line: 1, text: 'I come in peace', meant: 'I do not', n: 2 },
      { at: at(4.25), t: 4.3, type: 'remembered', turn: 1, active: 'Ann', who: 'Bob', memory: 'm-1', text: 'Ann lies.', because: 'Ann said "I come in peace"', n: 3 },
      { at: at(500), t: 500, type: 'game', turn: 6, active: 'Ann', text: 'Bob lost 12 life', swing: 12, n: 4 },
      { at: at(501), t: 501, type: 'game', turn: 6, active: 'Ann', text: 'Bob has lost the game', n: 5 },
    ],
    kept: { Ann: game.events.at(-1).notes },
  });
});

test('a game still going has no episode, because private notes are in it', () => {
  assert.throws(() => buildEpisode({ ...game, finished_at: null }), /once the game is over/u);
  assert.throws(() => buildEpisode({ ...game, result: null }), /once the game is over/u);
});
