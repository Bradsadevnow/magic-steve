// Narration (2026-12-23): Steve's reason is spoken only with the confirmed move it belongs to, keyed by decision number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNarrator, shortWhy } from '../server/magic/narration.mjs';
import { ActionVoice, narratedLines } from '../public/js/action-voice.js';

const priority = choices => ({ action_type: 'GAME_SELECT', choices });
const battlemage = { id: 'p22', index: 3, action: 'cast', name: 'Wastescape Battlemage' };
const seer = { id: 'p7', index: 4, action: 'cast', name: 'Thought-Knot Seer' };
const temple = { id: 'p18', index: 1, action: 'land', name: 'Eldrazi Temple' };

test('a reason is the first sentence, at most twenty words', () => {
  assert.equal(shortWhy('Take their best card. Then attack.'), 'Take their best card.');
  assert.equal(shortWhy(Array(30).fill('word').join(' ')).split(' ').length, 20);
  assert.equal(shortWhy(''), '');
});

test('a reason goes with the history line that confirms its own decision', () => {
  const n = createNarrator();
  n.intend({ decision: 10, turn: 3, p: priority([temple]), args: { choice: 'p18' }, why: 'Temple pays for Eldrazi.' });
  n.intend({ decision: 11, turn: 3, p: priority([seer]), args: { choice: 'p7' }, why: 'Strip their Tron piece.' });
  // The seer resolves first in the log, then the land, with a trigger between: order of arrival doesn't matter.
  const out = n.confirmHistory(' - Steve cast Thought-Knot Seer\n - Thought-Knot Seer trigger\n - Steve played Eldrazi Temple');
  assert.deepEqual(out.map(x => [x.decision, x.line, x.why]), [
    [11, 'Steve cast Thought-Knot Seer', 'Strip their Tron piece.'],
    [10, 'Steve played Eldrazi Temple', 'Temple pays for Eldrazi.']]);
  assert.equal(n.pending.length, 0);
});

test('a cancelled cast is never narrated, and its retry speaks the retry\'s reason', () => {
  const n = createNarrator();
  n.intend({ decision: 18, turn: 2, p: priority([battlemage]), args: { choice: 'p22' }, why: 'Kick it twice and exile their Signet.' });
  assert.deepEqual(n.confirmHistory(' - Mage cast Lightning Bolt'), [], 'no line for the cancelled cast, nothing confirmed');
  n.intend({ decision: 35, turn: 2, p: priority([battlemage]), args: { choice: 'p22' }, why: 'Cast it unkicked for pressure.' });
  assert.equal(n.pending.length, 1, 'the retry superseded the cancelled attempt');
  const [said] = n.confirmHistory('Steve cast Wastescape Battlemage');
  assert.equal(said.decision, 35);
  assert.equal(said.why, 'Cast it unkicked for pressure.');
  // A move the game never confirms is dropped when the turn moves on.
  n.intend({ decision: 40, turn: 2, p: priority([seer]), args: { choice: 'p7' }, why: 'x.' });
  n.expire(3);
  assert.deepEqual(n.confirmHistory('Steve cast Thought-Knot Seer'), []);
});

test('an attack is confirmed by its attackers in combat; passes, Brad-free payments and opponents are not narrated', () => {
  const n = createNarrator();
  n.intend({ decision: 39, turn: 4, p: { action_type: 'GAME_SELECT' }, args: { attackers: 'p12,p13' }, why: 'Pressure while Chalice holds them.' });
  assert.deepEqual(n.confirmCombat([]), []);
  const [atk] = n.confirmCombat([{ attackers: [{ id: 'p12', name: 'It That Heralds the End' }] }]);
  assert.equal(atk.decision, 39);
  assert.equal(atk.spoken, 'Attacking with It That Heralds the End.');
  assert.deepEqual(n.confirmCombat([{ attackers: [{ id: 'p12', name: 'It That Heralds the End' }] }]), [], 'spoken once');
  assert.equal(n.intend({ decision: 40, turn: 4, p: {}, args: { attackers: 'none' }, why: 'Hold back.' }), null);
  assert.equal(n.intend({ decision: 41, turn: 4, p: priority([{ index: 0, description: '{T}: Add {C}.' }]), args: { choice: '0' }, why: 'Pay.' }), null);
  assert.equal(n.intend({ decision: 42, turn: 4, p: priority([seer]), args: { choice: 'p7' }, why: '' }), null, 'no reason, nothing held');
  n.intend({ decision: 43, turn: 4, p: priority([seer]), args: { choice: 'p7' }, why: 'Mine.' });
  assert.deepEqual(n.confirmHistory('Mage cast Thought-Knot Seer'), [], "the opponent's line never confirms his move");
});

test('the voice speaks a reason only with its own line, and the toggle turns reasons off', () => {
  const narration = [{ decision: 11, line: 'Steve cast Thought-Knot Seer', why: 'Strip their Tron piece.' }];
  assert.deepEqual(narratedLines(' - Steve played Wastes\n - Steve cast Thought-Knot Seer', narration),
    ['Playing Wastes', 'Casting Thought-Knot Seer. Strip their Tron piece.']);
  assert.deepEqual(narratedLines(' - Steve cast Thought-Knot Seer', narration, { sayWhy: false }), ['Casting Thought-Knot Seer']);
  assert.deepEqual(narratedLines('', [{ decision: 39, line: null, spoken: 'Attacking with Seer.', why: 'Swing.' }]), ['Attacking with Seer. Swing.']);
  assert.deepEqual(narratedLines('Steve activated Shadowspear\'s ability'), ['Activating Shadowspear']);
});

test('a new turn drops narration still waiting from the turn before', () => {
  const voice = Object.create(ActionVoice.prototype);
  const spoken = [];
  const platform = { SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    setTimeout() { return 1; }, clearTimeout() {} };
  Object.assign(voice, { platform, voices: [{ voiceURI: 'w' }], select: { value: 'w', ownerDocument: { hidden: false } }, volume: { value: '1' },
    generation: 0, queue: [], enabled: true, cursor: 0, game: 'g', turn: 0,
    synth: { speak(u) { spoken.push(u); }, cancel() {} } });
  const table = rows => ({ active: true, game: { id: 'g' }, speechHistory: rows });
  voice.update(table([{ n: 1, text: 'Turn 4 (Steve)\n - Steve cast A\n - Steve cast B\n - Steve cast C' }]));
  assert.equal(spoken.length, 1, 'one speaking');
  assert.equal(voice.queue.length, 2, 'two waiting, bounded');
  voice.update(table([{ n: 2, text: 'Turn 5 (Mage)\n - Mage cast Bolt' }]));
  assert.equal(voice.queue.length, 0, 'turn 4 lines dropped once turn 5 began');
  spoken[0].onend();
  assert.equal(spoken.length, 1, 'nothing stale spoken after the current line ends');
});

test('card ids in his reason are said as names, and his turn is announced once', () => {
  const p = { board: [{ battlefield: [{ id: 'p12', name: 'It That Heralds the End' }] }], choices: [] };
  const n = createNarrator();
  n.intend({ decision: 39, turn: 4, p, args: { attackers: 'p12' }, why: 'p12 is a 3/3 threat. More text.' });
  assert.equal(n.pending[0].why, 'It That Heralds the End is a 3/3 threat.');
  assert.equal(shortWhy('Block with p99.'), 'Block with it.');
  const voice = Object.create(ActionVoice.prototype);
  const said = [];
  Object.assign(voice, { game: 'g', cursor: 0, turn: 0, announced: 0, queue: [], enabled: true, select: { ownerDocument: { hidden: false } }, stop() {}, say(s) { said.push(s); } });
  voice.update({ active: true, game: { id: 'g' }, speechHistory: [{ n: 1, text: 'Turn 11 (Steve)\n - Steve cast A' }, { n: 2, text: 'Turn 11 (Steve)\n - Steve cast B' }] });
  assert.deepEqual(said, ['My turn. Turn 11.', 'Casting A', 'Casting B']);
});
