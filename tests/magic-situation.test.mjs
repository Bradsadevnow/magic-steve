import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { playGame } from '../server/magic/play.mjs';
import { createSituation } from '../server/magic/situation.mjs';

const lathril = { id: 'p1', name: 'Lathril', tapped: false, power: 2, toughness: 3 };
const board = (present = true, life = 40) => [
  { is_you: true, name: 'Steve', life: 40, battlefield: present ? [lathril] : [], hand: [] },
  { name: 'Mage', life, battlefield: [], hand: [{ name: 'Private card' }], library: ['Private deck'] },
];
const snapshot = (id, players) => ({ available: true, snapshot_id: id, game_seq: id, turn: 1, players });
const decision = (id, players) => ({
  action_pending: true, game_seq: id, action_type: 'GAME_SELECT', context: 'T1 Main', response_type: 'select',
  message: 'Play spells and abilities', board: players, choices: [{ id: 'p3', name: 'Murder', action: 'cast' }],
});
const over = { game_over: true };

test('seat revisions ignore duplicate and late snapshots and preserve uncertain provenance', () => {
  const committed = [];
  const state = createSituation(revision => committed.push(revision));
  const start = state.observe({ ...snapshot(1, board()), active_player: 'Mage', priority_player: 'Steve' });
  assert.equal(start.active_player, 'Mage');
  assert.equal(start.priority_player, 'Steve');
  const next = state.observe(snapshot(3, board(false, 42)));
  state.observe(snapshot(3, board(false, 42)));
  state.observe(snapshot(2, board()));
  assert.equal(committed.length, 2);
  assert.equal(next.gap, true);
  assert.equal(next.causality, 'unknown');
  assert.equal(next.previous_snapshot_id, 1);
  assert.deepEqual(next.left_battlefield, ['p1']);
  assert.doesNotMatch(JSON.stringify(next), /Private card|Private deck/);
  assert.deepEqual(state.freshness(start, { premises: ['life'] }), { status: 'stale', observations: ['O2'] });
  assert.equal(state.freshness(start, { premises: ['stack'] }).status, 'unknown');
  const returned = state.observe({ ...snapshot(1, board()), game_seq: 3 });
  assert.equal(returned.revision, 3, 'a content hash can recur when the visible state returns');
});

const ops = [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Win with Lathril' },
  { op: 'establish', type: 'objective', for: 'strategy1', text: 'Make ten Elves',
    criteria: [{ kind: 'control', subtype: 'Elf', count: 10 }] },
  { op: 'establish', type: 'plan', for: 'objective1', text: 'Activate this Lathril', requires: ['p1'] },
];

function recordInto(rows) {
  return {
    observation: row => rows.observations.push(row),
    decision: row => rows.decisions.push(row),
    plan() {}, receipt() {}, events() {}, appendLog() {},
  };
}

test('Lathril leaving between choices updates the plan without asking the model', { timeout: 5000 }, async () => {
  let view = snapshot(1, board());
  const rows = { observations: [], decisions: [] };
  let calls = 0;
  let releaseMove;
  const bridge = {
    readObservation: async () => view,
    async call(name) {
      if (name === 'pass_priority') return decision(1, board());
      if (name === 'choose_action' && !releaseMove) return new Promise(resolve => { releaseMove = resolve; });
      if (name === 'choose_action') return over;
      return {};
    },
  };
  const game = playGame({ bridge, commander: true, record: recordInto(rows), callModel: async ({ messages }) => {
    calls++;
    if (calls === 1) return { content: JSON.stringify({ ops }) };
    if (calls === 3) {
      assert.doesNotMatch(messages[1].content, /Activate this Lathril/);
    }
    return { content: '{"choice":"p3"}' };
  } });
  while (!releaseMove) await delay(5);
  view = snapshot(2, board(false));
  while (rows.observations.length < 2) await delay(5);
  assert.equal(calls, 2);
  assert.deepEqual(rows.observations[1].planning.map(row => [row.id, row.status]), [['plan1', 'invalidated']]);
  assert.equal(rows.observations[1].planning[0].evidence[0].observation, 'O2');
  assert.equal(rows.observations[1].recall, 'stale');
  releaseMove(decision(2, board(false)));
  const result = await game;
  assert.equal(result.ledger.entries.find(row => row.id === 'strategy1').status, 'active');
  assert.deepEqual(rows.decisions.map(row => row.state_revision), [1, 2]);
});

test('a legal move with a stale life premise is reconsidered before execution', { timeout: 5000 }, async () => {
  let view = snapshot(1, board());
  const rows = { observations: [], decisions: [] };
  const played = [];
  const bridge = {
    readObservation: async () => view,
    readChoice: async () => decision(1, view.players),
    async call(name, args) {
      if (name === 'pass_priority') return decision(1, board());
      if (name === 'choose_action') { played.push(args); return over; }
      return {};
    },
  };
  let calls = 0;
  await playGame({ bridge, commander: true, record: recordInto(rows), callModel: async ({ messages }) => {
    calls++;
    if (calls === 1) return { content: '{"ops":[]}' };
    if (calls === 2) {
      // The same opportunity stays pending while the seat-visible situation changes.
      view = { ...snapshot(2, board(true, 42)), game_seq: 1 };
      return { content: '{"choice":"p3","depends_on":["life"]}' };
    }
    assert.match(messages[1].content, /Mage 42/);
    return { content: '{"choice":"no"}' };
  } });
  assert.deepEqual(played, [{ choice: 'no' }]);
  assert.deepEqual(rows.decisions[0].attempts.map(row => [row.state_revision, row.result]), [[1, 'situation_reconsider'], [2, 'ok']]);
  assert.deepEqual(rows.decisions[0].attempts[0].revalidation,
    { status: 'stale', observations: ['O2'], current_revision: 2, legality: 'legal' });
  assert.equal(rows.decisions[0].first_attempt_valid, true);
});
