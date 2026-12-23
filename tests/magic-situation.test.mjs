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

test('moving an attachment between same-named permanents changes the attachment observation', () => {
  const position = host => [
    board()[0],
    { name: 'Mage', life: 40, battlefield: [
      { id: 'p2', name: 'Zombie Token' },
      { id: 'p3', name: 'Zombie Token' },
      { id: 'p4', name: 'Swiftfoot Boots', attached_to: 'Zombie Token', attached_to_id: host },
    ] },
  ];
  const state = createSituation(() => {});
  const observed = state.observe(snapshot(1, position('p2')));
  assert.deepEqual(state.observe(snapshot(2, position('p3'))).changed_cards, ['p4']);
  assert.equal(state.freshness(observed, { premises: ['p4'] }).status, 'stale');
});

test('ordered transitions drain intermediate states with XMage event causality and no gap', () => {
  const committed = [];
  const state = createSituation(revision => committed.push(revision));
  state.observe(snapshot(1, board()));
  const latest = state.observe({
    ...snapshot(3, board(false, 37)),
    transitions: [
      { ...snapshot(2, board(true, 40)), events: [{ seq: 1, type: 'SPELL_CAST', card: 'Murder' }] },
      { ...snapshot(3, board(false, 37)), events: [{ seq: 2, type: 'ZONE_CHANGE', card: 'Lathril' }, { seq: 3, type: 'DAMAGED_PLAYER', amount: 3 }] },
    ],
  });
  assert.equal(committed.length, 3);
  assert.equal(committed[1].source, 'xmage_transition');
  assert.equal(committed[1].causality, 'xmage_events:SPELL_CAST');
  assert.equal(committed[1].gap, false);
  assert.equal(latest.revision, 3);
  assert.equal(latest.causality, 'xmage_events:ZONE_CHANGE,DAMAGED_PLAYER');
  assert.equal(latest.events.length, 2);
  assert.equal(latest.gap, false);

  const overflow = state.observe({
    ...snapshot(300, board(true, 30)),
    transitions_truncated: true,
    earliest_transition_snapshot_id: 45,
    transitions: [
      { ...snapshot(300, [{ is_you: true, name: 'Steve', life: 30, battlefield: [] }, { name: 'Mage', life: 40, commander_damage_from: { Lathril: 5 }, commander_damage_received: 5 }]), events: [{ seq: 9, type: 'DAMAGED_PLAYER', amount: 5 }] },
    ],
  });
  assert.equal(overflow.gap, true, 'truncated transition buffer marks gap');
  assert.deepEqual(overflow.board[1].commander_damage_from, { Lathril: 5 });
});

test('snapshot ids are content hashes: game_seq orders states, and the live board is never held back by its id', () => {
  // Game 2026-12-15_22-00-15: after a state with a large hash, the bridge sent old states whose hashes were larger
  // still, and the live board (a smaller hash) was refused, so the board froze through turns 2 and 3.
  const committed = [];
  const state = createSituation(revision => committed.push(revision));
  const at = (id, seq, life) => ({ ...snapshot(id, board(false, life)), game_seq: seq });
  state.observe(at(1078435841672, 63, 40));
  const live = state.observe({
    ...at(532721369385, 141, 31),
    transitions: [at(1090000000000, 20, 40), at(1095000000000, 30, 40)],   // stale history with larger hashes
  });
  assert.equal(live.game_seq, 141, 'the live board is taken');
  assert.equal(live.gap, true, 'nothing covered seq 63 → 141, so it says so');
  assert.equal(committed.length, 2, 'stale history is not replayed');

  // Out-of-order transitions with arbitrary hashes are applied by game_seq, then the live repeat is skipped.
  const next = state.observe({
    ...at(7, 150, 25),
    transitions: [at(7, 150, 25), at(5, 143, 29), at(1200000000000, 146, 27)],
  });
  assert.deepEqual(committed.slice(2).map(o => o.game_seq), [143, 146, 150]);
  assert.ok(committed.slice(2).every(o => o.gap === false), 'covered transitions are no gap');
  assert.equal(next.game_seq, 150);
  assert.equal(committed.length, 5, 'the live board equal to the last transition is not a new revision');
});

test('a partial transition buffer leaves a gap before the newer live state', () => {
  const rows = [];
  const state = createSituation(row => rows.push(row));
  state.observe(snapshot(10, board()));
  state.observe({ ...snapshot(19, board(false, 38)), transitions: [snapshot(11, board())] });
  assert.deepEqual(rows.map(row => [row.game_seq, row.gap]), [[10, false], [11, false], [19, true]]);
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
  assert.deepEqual(rows.observations[1].planning.map(row => [row.id, row.status]), [['plan1', 'invalidated'], ['objective1', 'proposed']]);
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
    assert.match(messages[1].content, /Mage ══ life 42/);
    return { content: '{"choice":"no"}' };
  } });
  assert.deepEqual(played, [{ choice: 'no' }]);
  assert.deepEqual(rows.decisions[0].attempts.map(row => [row.state_revision, row.result]), [[1, 'situation_reconsider'], [2, 'ok']]);
  assert.deepEqual(rows.decisions[0].attempts[0].revalidation,
    { status: 'stale', observations: ['O2'], current_revision: 2, legality: 'legal' });
  assert.equal(rows.decisions[0].first_attempt_valid, true);
});
