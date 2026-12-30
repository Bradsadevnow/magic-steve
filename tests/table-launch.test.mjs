import test from 'node:test';
import assert from 'node:assert/strict';
import { tableLaunch } from '../server/magic/launch.mjs';

const chair = (name, extra = {}) => ({ name, deckFile: `C:\\decks\\${name}.dck`, ...extra });
const opts = { gameType: 'Commander Free For All', deckType: 'Variant Magic - Commander', script: 'run.sh' };

test('any mix of chairs: each player gets a bridge and port of their own, and the host seats the bots', () => {
  const out = tableLaunch([chair('Ember', { bot: true }), chair('Gemma'), chair('Codex'), chair('Brad')], { ...opts, tableId: 'T1' });
  assert.deepEqual(out.map(s => [s.name, s.port, s.host]), [['Gemma', 19000, true], ['Codex', 19001, false], ['Brad', 19002, false]]);
  assert.equal(out[0].env.MAGIC_BRIDGE_OPPONENT_TYPE, 'bridge');
  assert.equal(out[0].env.MAGIC_BRIDGE_PLAYER_SEATS, '3');
  assert.equal(out[0].env.MAGIC_BRIDGE_POD_DECKS, 'C:/decks/Ember.dck');
  assert.equal(out[0].env.MAGIC_BRIDGE_POD_NAMES, 'Ember');
  assert.equal(out[0].env.MAGIC_BRIDGE_TABLE_ID, '');
  for (const s of out.slice(1)) { assert.equal(s.env.MAGIC_BRIDGE_TABLE_ID, 'T1'); assert.equal(s.env.MAGIC_BRIDGE_POD_DECKS, ''); }
});

test('names are plain letters and all different, whatever their case; Steve is a player like any other', () => {
  assert.throws(() => tableLaunch([chair('Gemma'), chair('gemma')], opts), /Two players are called gemma/u);
  assert.throws(() => tableLaunch([chair('Gemma'), chair('GPT-5')], opts), /3 to 14 letters/u);
  assert.equal(tableLaunch([chair('Codex'), chair('Steve')], opts)[1].name, 'Steve');
});

test('a table that cannot be dealt says why', () => {
  assert.throws(() => tableLaunch([chair('Gemma')], opts), /2 to 4 chairs/u);
  assert.throws(() => tableLaunch(['Ann', 'Bob', 'Cat', 'Dan', 'Eve'].map(n => chair(n)), opts), /2 to 4 chairs/u);
  assert.throws(() => tableLaunch([chair('Gemma'), chair('Ember', { bot: true })], opts), /at least two players/u);
  assert.throws(() => tableLaunch([chair('Gemma'), { name: 'Codex' }], opts), /Codex has no deck/u);
});

test('the scripted player answers every kind of question, and a hand seen from another chair is a leak', async () => {
  const { scriptedAnswer, leakedHand } = await import('../tools/pod-check.mjs');
  const tried = new Set();
  const main = { action_type: 'GAME_SELECT', choices: [{ id: 'p1', action: 'cast' }] };
  assert.deepEqual(scriptedAnswer(main, { tried }), { choice: 'p1', auto_tap: true });
  assert.deepEqual(scriptedAnswer(main, { tried }), { choice: 'no' });
  assert.deepEqual(scriptedAnswer({ action_type: 'GAME_SELECT', choices: [{ id: 'p2', choice_type: 'attacker' }, { id: 'p3', choice_type: 'attacker' }] }), { attackers: 'p2,p3' });
  assert.deepEqual(scriptedAnswer({ action_type: 'GAME_TARGET', choices: [{ id: 'p8', is_you: true, name: 'Ann' }, { id: 'p9', name: 'Bea' }] }, { me: 'Ann' }), { choice: 'p9' });
  assert.deepEqual(scriptedAnswer({ action_type: 'GAME_ASK', response_type: 'boolean' }), { choice: 'no' });
  assert.equal(leakedHand({ players: [{ name: 'Ann', hand: [{ name: 'Island' }] }, { name: 'Bea', hand_size: 7 }] }, 'Ann'), null);
  assert.match(leakedHand({ players: [{ name: 'Bea', hand: [{ name: 'Island' }] }] }, 'Ann'), /Ann could see Bea's hand/u);
});
