// Environment 36: the "pay 2 life or enter tapped" question carries the facts it depends on, and payments are
// followed to the next untap (synthetic copies of game 2026-12-18_15-52-07).
import test from 'node:test';
import assert from 'node:assert/strict';
import { landEntryChoice, landEntryLines, landPaymentGap, renderDecision } from '../server/magic/decide.mjs';
import { createLandEntries, finishLandEntries, landEntryMetrics, observeLandEntries, recordLandEntry } from '../server/magic/land-entries.mjs';

const card = (id, name, mana_cost) => ({ id, name, mana_cost });
const shock = (land, hand, battlefield = [], active = true) => ({
  action_type: 'GAME_CHOOSE_CHOICE', message: `pay 2 life? (otherwise ${land} becomes tapped)`, context: 'T1 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  board: [{ is_you: true, is_active: active, name: 'Steve', life: 19, hand, battlefield }, { is_you: false, name: 'Mage', life: 20, battlefield: [] }],
  choices: [],
});

test('env 36: turn 1 Fountain with no one-drop says no known spell needs it, without calling it free', () => {
  const p = shock('Hallowed Fountain', [card('p1', 'Quantum Riddler', '{3}{U}{U}'), card('p2', 'Solitude', '{3}{W}{W}'), card('p3', 'Wrath of the Skies', '{X}{W}{W}'), { id: 'p4', name: 'Godless Shrine', is_land: true }]);
  assert.deepEqual(landEntryChoice(p), { life: 2, land: 'Hallowed Fountain' });
  const text = renderDecision(p);
  assert.match(text, /=== HALLOWED FOUNTAIN: PAY 2 LIFE OR ENTER TAPPED ===/);
  assert.match(text, /Hallowed Fountain \(Plains Island\) adds W or U\. Your other untapped lands now: none\./);
  assert.match(text, /castable only if it enters untapped, from lands you have now: none\./);
  assert.match(text, /Variable or alternative costs, not counted: Wrath of the Skies \{X\}\{W\}\{W\}/);
  assert.match(text, /No additional currently known spells become castable by entering untapped\./);
  assert.match(text, /Not counted: activated abilities, cards you draw, another land drop, and bluffing\./);
  assert.doesNotMatch(text, /loses nothing/, 'facts, not a verdict');
  assert.doesNotMatch(text, /Godless Shrine \{/, 'lands in hand are not spells');
});

test('env 36: turn 2 Shrine beside a Fountain makes No More Lies castable, at instant speed on their turn too', () => {
  const p = shock('Godless Shrine', [card('p5', 'No More Lies', '{W}{U}')], [{ id: 'p29', name: 'Hallowed Fountain', is_land: true, tapped: false, rules: ['{T}: Add {W} or {U}.'] }]);
  const lines = landEntryLines(p).join('\n');
  assert.match(lines, /only if it enters untapped, from lands you have now: No More Lies \{W\}\{U\} \(instant speed\)/);
  assert.match(lines, /Instants you could hold up on Mage's turn only with it untapped: No More Lies/);
  assert.doesNotMatch(lines, /No additional currently known spells/);
});

test('env 36: a dual land is not spent on the wrong color (greedy payment read No More Lies as unpayable)', () => {
  const sources = [{ name: 'Hallowed Fountain', amount: 1, colors: ['W', 'U'] }, { name: 'Godless Shrine', amount: 1, colors: ['W', 'B'] }];
  assert.deepEqual(landPaymentGap('{W}{U}', sources), []);
  assert.deepEqual(landPaymentGap('{U}{U}', sources), ['U']);
  assert.deepEqual(landPaymentGap('{2}{W}', sources), ['generic']);
});

test('env 36: a sorcery on the opponent\'s turn is marked as waiting for your turn', () => {
  const p = shock('Overgrown Tomb', [card('p7', 'Tarmogoyf', '{1}{G}')], [{ id: 'p8', name: 'Forest', is_land: true, tapped: false }], false);
  assert.match(landEntryLines(p).join('\n'), /Tarmogoyf \{1\}\{G\} \(sorcery speed: not before your next turn\)/);
  assert.deepEqual(landEntryLines({ message: 'Play spells and abilities', board: p.board }), [], 'other questions get nothing');
});

test('env 36: payments are followed to the next untap: unused, enabled, necessity unknown, declined', () => {
  const st = createLandEntries();
  const at = (round, active, battlefield) => ({ context: `T${round} Main (${active ? 'Steve' : 'Mage'})`, board: [{ is_you: true, is_active: active, battlefield }, { is_you: false, battlefield: [] }] });
  const land = (id, name, tapped = false) => ({ id, name, is_land: true, tapped });
  // Unused: the Fountain never taps before his next turn.
  recordLandEntry(st, { entry: { life: 2, land: 'Hallowed Fountain' }, paid: true, n: 8, p: at(1, true, []), prompt_said_none: true });
  observeLandEntries(st, at(1, true, [land('p29', 'Hallowed Fountain')]));
  observeLandEntries(st, at(1, false, [land('p29', 'Hallowed Fountain')]));
  observeLandEntries(st, at(2, true, [land('p29', 'Hallowed Fountain')]));
  // Enabled: every land tapped at once.
  recordLandEntry(st, { entry: { life: 2, land: 'Godless Shrine' }, paid: true, n: 17, p: at(2, true, [land('p29', 'Hallowed Fountain')]) });
  observeLandEntries(st, at(2, true, [land('p29', 'Hallowed Fountain', true), land('p30', 'Godless Shrine', true)]));
  // Necessity unknown: the Sewers tap, the Fountain stays untapped.
  observeLandEntries(st, at(3, true, [land('p29', 'Hallowed Fountain'), land('p30', 'Godless Shrine')]));
  recordLandEntry(st, { entry: { life: 2, land: 'Undercity Sewers' }, paid: true, n: 30, p: at(3, true, [land('p29', 'Hallowed Fountain'), land('p30', 'Godless Shrine')]) });
  observeLandEntries(st, at(3, true, [land('p29', 'Hallowed Fountain'), land('p30', 'Godless Shrine', true), land('p31', 'Undercity Sewers', true)]));
  recordLandEntry(st, { entry: { life: 2, land: 'Watery Grave' }, paid: false, n: 31, p: at(3, true, []) });
  finishLandEntries(st);
  assert.deepEqual(st.list.map(x => x.status), ['unused', 'enabled', 'necessity_unknown', 'declined']);
  assert.deepEqual(landEntryMetrics(st), {
    asked: 4, paid: 3, declined: 1, life_spent: 6, used_before_untap: 2, unused: 1, unused_life: 2,
    enabled_observed: 1, necessity_unknown: 1, paid_when_prompt_said_none: 1,
  });
});
