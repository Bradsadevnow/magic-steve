// The table runtime in the server: run modes, pause and step, reviewing a proposal (approve, reconsider,
// Brad's own move), coaching notes, and keeping coached games out of the benchmark pool.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { createHash } from 'node:crypto';
import { paymentLines, planningStack, planningSystemPrompt, renderDecision, renderTurnFeasibility, systemPrompt } from '../server/magic/decide.mjs';
import { readGames } from '../server/magic/record.mjs';
import { summarize, conditionKey } from '../server/magic/summarize.mjs';

const board = [
  { name: 'Steve', is_you: true, is_active: true, life: 20, library_size: 50, hand_size: 2,
    hand: [{ id: 'p3', name: 'Burst Lightning' }, { id: 'p8', name: 'Mountain', is_land: true }], battlefield: [] },
  { name: 'Mage', is_you: false, life: 20, library_size: 50, hand_size: 6, battlefield: [] },
];
const decision = (turn) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
  context: `T${turn} Precombat Main (Steve)`, board, choices: [{ id: 'p3', name: 'Burst Lightning', action: 'cast' }, { id: 'p8', name: 'Mountain', action: 'land' }] });

function fakeBridge(script, { noEvents = false } = {}) {
  let i = 0;
  const moves = [];
  return {
    moves,
    async call(name, args) {
      if (name === 'pass_priority') return script[i];
      if (name === 'choose_action') { moves.push(args); i++; return script[i]; }
      if (name === 'get_game_history') return noEvents ? { history: 'No game events recorded yet.', cursor: 1, event_count: 0 } : { history: 'Steve drew a card', cursor: 1, event_count: 1 };
      if (name === 'get_game_log') return { log: '', cursor: 1 };
      return {};
    },
  };
}

function setup(t, replies, script, { talk = null, noEvents = false, fileGame = null, beforeReply = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-runtime-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bridge = fakeBridge(script, { noEvents });
  const seen = [];
  const updates = [];
  const runtime = createMagicRuntime({
    dir, bridgeFactory: () => bridge, resolveModel: async () => 'fake-model', onUpdate: (s) => updates.push(s),
    callModel: async ({ messages }) => {
      // Planning calls at the start of his turns get an empty plan; the replies are for decisions.
      if ([planningSystemPrompt(), planningSystemPrompt('planning', { commander: true })].includes(messages[0]?.content)) return { content: '{"ops": []}', usage: { prompt_tokens: 10, completion_tokens: 2 } };
      seen.push(messages);
      if (beforeReply) await beforeReply(seen.length);
      return { content: replies.shift(), usage: { prompt_tokens: 10, completion_tokens: 2 } };
    },
    openTable: async () => { throw new Error('no launching in tests'); }, talk, fileGame,
  });
  return { dir, bridge, seen, updates, runtime };
}

async function until(fn, what) {
  for (let i = 0; i < 400; i++) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test('a benchmark game runs the plain loop: no pausing, no review, stamped benchmark', async (t) => {
  const { dir, runtime, updates } = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(1), { game_over: true }]);
  await runtime.start({ mode: 'planning', temperature: 0.2, startRetryMs: 1 });
  assert.throws(() => runtime.pause(), /Benchmark games run without pausing/);
  await runtime.current().done;
  const [game] = readGames(dir);
  assert.equal(game.meta.run_mode, 'benchmark');
  assert.equal(game.meta.tactical_review, 'both');
  assert.equal(game.meta.system_prompt_sha, createHash('sha256').update(systemPrompt('planning')).digest('hex').slice(0, 12));
  assert.deepEqual(game.decisions.map((d) => d.outcome), ['chose']);
  assert.equal(game.decisions[0].coaching, undefined);
  // Environment 80: the sequencing how-to shows only while a line is set.
  assert.doesNotMatch(game.decisions[0].prompt, /=== SEQUENCING ===/);
  assert.notEqual(conditionKey(game.meta), conditionKey({ ...game.meta, tactical_review: 'off' }));
  assert.ok(updates.some((u) => u.pending?.choices?.length === 2), 'the Table saw the pending decision');
  assert.equal(runtime.snapshot().game.status, 'finished');
  await assert.rejects(runtime.start({ mode: 'affect' }), /mode must be one of planning, memory, knowledge/);
});

test('at the recorded Prossh payment, decline the filter and pass, then send the verified colorless mode', async (t) => {
  // Game 2026-12-21_18-32-15_knowledge, stops 93–94. Harmless board objects omitted.
  const commander = { id: 'p4', name: 'Prossh, Skyraider of Kher', mana_cost: '{3}{B}{R}{G}', rules: ['Commander'] };
  const land = (id, name, rules) => ({ id, name, card_types: ['Land'], tapped: false, rules });
  const palace = land('p28', 'Opal Palace', ['{T}: Add {C}.', "{1}, {T}: Add one mana of any color in your commander's color identity."]);
  const reborn = land('p35', 'Llanowar Reborn', ['{T}: Add {G}.']);
  const field = [land('p47', 'Golgari Rot Farm', ['{T}: Add {B}{G}.']),
    land('p39', 'Kazandu Refuge', ['{T}: Add {R}.', '{T}: Add {G}.']), reborn, palace, land('p30', 'Swamp', [])];
  const choice = { id: commander.id, name: commander.name, index: 1, action: 'activate', playable_abilities: [`Cast ${commander.name}`] };
  const start = { ...decision(7), choices: [choice], board: [{ ...board[0], hand: [], battlefield: field, command_zone: [commander] }, board[1]] };
  const paying = { ...start, action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Choose spell or ability to play: Opal Palace',
    board: [{ ...board[0], hand: [], battlefield: field.map(card => card === reborn ? { ...card, tapped: true } : card) }, board[1]],
    stack: [{ name: commander.name, owner: 'Steve' }], choices: palace.rules.map((description, index) => ({ description, index })) };
  const feasibility = renderTurnFeasibility(start);
  assert.match(feasibility, /Current mana abilities:\n  - p47 Golgari Rot Farm: \{T\} → \{B\}\{G\}\n  - p39 Kazandu Refuge: \{T\} → \{R\} or \{T\} → \{G\}/);
  assert.match(feasibility, /Commander casts offered:[\s\S]*Golgari Rot Farm \{B\}\{G\}.*Kazandu Refuge \{R\}.*Opal Palace \{C\}/);
  assert.match(renderDecision(start), /Cast Prossh, Skyraider of Kher from the command zone · mana cost \{3\}\{B\}\{R\}\{G\}/);
  const taxed = { ...start, board: [{ ...start.board[0], commander_tax: 1 }, board[1]] };
  assert.match(renderDecision(taxed), /mana cost \{2\}\{3\}\{B\}\{R\}\{G\}/);
  assert.doesNotMatch(renderDecision(taxed), /command zone · .* · payment:/);
  const { runtime, bridge, seen } = setup(t, ['{"choice":"p4"}', '{"choice":"1"}', '{"choice":"no"}'], [start, paying, { game_over: true }]);
  await runtime.start({ mode: 'planning', startRetryMs: 1 });
  await runtime.current().done;
  const transcript = seen.flat().map(message => message.content).join('\n');
  assert.match(transcript, /in the middle of casting Prossh, Skyraider of Kher from the command zone/);
  assert.match(transcript, /Still owed: \{3\}\{B\}\{R\}/);
  assert.match(transcript, /spends \{1\} to make one mana/);
  assert.deepEqual(bridge.moves, [{ choice: 'p4' }, { choice: '0' }]);
});

test('the Bombardment target prompt distinguishes a 5/5 from a one-damage effect and a spell from its ability', () => {
  const demon = { id: 'p53', name: 'Demon Token', card_types: ['Creature'], power: 5, toughness: 5 };
  const stop = { ...decision(7), action_type: 'GAME_TARGET', message: 'Select any target',
    board: [board[0], { ...board[1], battlefield: [demon] }], choices: [{ ...demon, target_type: 'permanent' }],
    stack: [{ name: 'Goblin Bombardment', owner: 'Steve', ability_text: 'Sacrifice a creature: Goblin Bombardment deals 1 damage to any target.' },
      { name: 'Pestilence Demon', owner: 'Mage', rules: ['Flying', '{B}: {this} deals 1 damage to each creature and each player.'] }] };
  assert.match(renderDecision(stop), /Ability cost: Sacrifice a creature/);
  assert.match(renderDecision(stop), /Demon Token: 1 damage alone is below 5 toughness.*4 damage already marked/);
  assert.match(renderDecision(stop), /Pestilence Demon on the stack is a spell being cast/);
  assert.match(planningStack(stop), /Spell: Pestilence Demon/);
});

test('coached tactical review carries an approved line through observed resolution, haste, and combat', async (t) => {
  const bridgeCard = { id: 'p85', name: 'Crashing Drawbridge', rules: ['{T}: Creatures you control gain haste until end of turn.'] };
  const creature = { id: 'p4', name: 'Kozilek, the Great Distortion', card_types: ['Creature'], power: 12, toughness: 12 };
  const context = 'T10 Precombat Main (Steve) YOUR_MAIN';
  const seat = (field, hand = []) => [{ ...board[0], battlefield: field, hand }, board[1]];
  const frame = (field, choices, extra = {}) => ({ ...decision(10), context, choices, board: seat(field), ...extra });
  const activate = { ...bridgeCard, action: 'activate' };
  const line = { goal: 'Attack now with Kozilek', keep: ['p85'], steps: [
    { do: 'Resolve Kozilek', card: 'p4', until: 'battlefield', during: 'your_main' },
    { do: 'Activate Drawbridge', card: 'p4', until: 'haste' },
    { do: 'Attack with Kozilek', card: 'p4', until: 'attacking' },
  ] };
  const hasty = { ...creature, rules: ['Haste'] };
  const script = [
    frame([bridgeCard], [{ ...creature, action: 'cast' }], { board: seat([bridgeCard], [creature]) }),
    frame([bridgeCard], [activate], { stack: [{ name: creature.name, owner: 'Steve' }] }),
    frame([bridgeCard, creature], [activate]),
    frame([bridgeCard, hasty], [{ ...hasty, choice_type: 'attacker' }], { context: 'T10 Combat/Declare Attackers (Steve)', message: 'Select attackers' }),
    frame([bridgeCard, hasty], [], { context: 'T10 Combat/Declare Attackers (Steve)', combat: [{ attackers: [hasty] }] }),
    { game_over: true },
  ];
  const { runtime, dir, seen, bridge } = setup(t, [
    JSON.stringify({ choice: 'p4', line }), '{"choice":"no"}', '{"choice":"p85"}', '{"attackers":"p4"}',
  ], script);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', review: true });
  const first = await until(() => runtime.snapshot().proposal, 'cast and line proposal');
  assert.equal(first.sequence_proposal.line.goal, line.goal);
  runtime.decide({ action: 'approve' });
  const third = await until(() => runtime.snapshot().proposal?.n === 3 && runtime.snapshot().proposal, 'haste proposal after resolution');
  assert.match(third.tactical.sequence.join('\n'), /Observed · Resolve Kozilek[\s\S]*Next · Activate Drawbridge/);
  runtime.decide({ action: 'approve' });
  await until(() => runtime.snapshot().proposal?.n === 4, 'attack proposal');
  runtime.decide({ action: 'approve' });
  await runtime.current().done;
  const [game] = readGames(dir);
  assert.equal(game.meta.tactical_review, 'both');
  assert.match(seen[1][1].content, /Next · Resolve Kozilek/);
  assert.equal(game.decisions[0].sequence_update.event, 'started');
  assert.equal(game.decisions[2].sequence_transition.event, 'advanced');
  assert.equal(game.decisions[4].sequence_transition.event, 'completed');
  assert.deepEqual(bridge.moves, [{ choice: 'p4' }, { choice: 'no' }, { choice: 'p85' }, { attackers: 'p4' }, { choice: 'no' }]);
});

test('a coached game can explicitly turn tactical review off', async (t) => {
  const { dir, runtime } = setup(t, ['{"choice":"p8"}'], [decision(1), { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', tactical_review: 'off' });
  await runtime.current().done;
  const [game] = readGames(dir);
  assert.equal(game.meta.tactical_review, 'off');
  assert.doesNotMatch(game.decisions[0].prompt, /=== SEQUENCING ===|=== RESOURCE TRADEOFFS ===/);
});

test('an Autonomous game gets both tactical tracks without a Setup parameter', async (t) => {
  const blocker = { id: 'p8', name: 'Solemn Simulacrum', power: 2, toughness: 2, choice_type: 'blocker' };
  const fighter = { id: 'p10', name: 'Mortivore', power: 5, toughness: 5 };
  const flyer = { id: 'p11', name: 'Vulturous Zombie', power: 5, toughness: 5, rules: ['Flying'] };
  const block = { ...decision(12), message: 'Select blockers', choices: [blocker], incoming_attackers: [fighter, flyer],
    board: [{ ...board[0], life: 9, battlefield: [blocker] }, { ...board[1], battlefield: [fighter, flyer] }] };
  const { dir, runtime, seen } = setup(t, ['{"blockers":"p8:p10"}'], [block, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'autonomous' });
  await runtime.current().done;
  assert.equal(runtime.snapshot().game.tactical_review, 'both');
  assert.equal(readGames(dir)[0].meta.tactical_review, 'both');
  assert.match(seen[0][1].content, /=== RESOURCE TRADEOFFS ===[\s\S]*p8:p10 → take 5, 9 → 4 life/);
  assert.doesNotMatch(seen[0][1].content, /=== SEQUENCING ===/, 'environment 80: no how-to without a line');
});

test('Autonomous pause lets an in-flight move finish and holds the next actual choice until Resume', async t => {
  const forced = { ...decision(1), action_type: 'GAME_SELECT', response_type: 'boolean', choices: [] };
  const first = Promise.withResolvers();
  const { runtime, bridge, seen, dir } = setup(t, ['{"choice":"p8"}', '{"choice":"p3"}'],
    [decision(1), forced, decision(2), { game_over: true }],
    { beforeReply: n => n === 1 ? first.promise : null });
  await runtime.start({ mode: 'planning', run_mode: 'autonomous' });
  try {
    const game = runtime.snapshot().game.id;
    await until(() => seen.length === 1, 'the first in-flight move');
    assert.throws(() => runtime.pause('different-game'), /live game has changed/);
    assert.equal(runtime.pause(game).controls.paused, true);
    assert.equal(runtime.snapshot().controls.paused_at, null, 'pause is queued while Steve makes the first move');
    assert.throws(() => runtime.step(), /only coaching games/);
    first.resolve();
    const held = await until(() => runtime.snapshot().controls.paused_at === 3 && runtime.snapshot(), 'decision 3 is held');
    assert.equal(held.pending.n, 3);
    assert.equal(seen.length, 1, 'the second model decision has not started');
    assert.equal(readGames(dir)[0].plans.length, 1, 'the next turn has not run its planner call');
    assert.deepEqual(bridge.moves, [{ choice: 'p8' }, { choice: 'no' }], 'only the first choice and the forced pass went through');
    assert.throws(() => runtime.resume('different-game'), /live game has changed/);
    runtime.resume(game);
    await runtime.current().done;
    assert.equal(seen.length, 2);
    assert.equal(runtime.snapshot().controls.paused_at, null);
    assert.deepEqual(bridge.moves, [{ choice: 'p8' }, { choice: 'no' }, { choice: 'p3' }]);
  } finally {
    first.resolve();
    if (runtime.snapshot().active) runtime.stop();
    await runtime.current().done;
  }
});

test('stopping an Autonomous game releases a held decision without asking Steve or submitting a move', async t => {
  const { runtime, bridge, seen, dir } = setup(t, [], [decision(1)]);
  await runtime.start({ mode: 'planning', run_mode: 'autonomous' });
  try {
    runtime.pause();
    await until(() => runtime.snapshot().controls.paused_at === 1, 'first decision held');
  } finally {
    runtime.stop();
    await runtime.current().done;
  }
  assert.equal(readGames(dir)[0].result.end_reason, 'stopped');
  assert.deepEqual(seen, []);
  assert.deepEqual(bridge.moves, []);
});

test('the Table receives turn, priority, stack and combat from new seat observations between decisions', async t => {
  const { runtime, bridge, seen } = setup(t, [], [decision(1)]);
  let view = { available: true, snapshot_id: 1, game_seq: 1, turn: 1, players: board,
    active_player: 'Steve', priority_player: 'Steve', phase: 'Precombat Main', step: 'Precombat Main', stack: [], combat: [] };
  bridge.readObservation = async () => view;
  const deck = { id: 'fixture', name: 'Fixture', version: 1, draft: { commander: 'Lathril' } };
  await runtime.start({ mode: 'planning', run_mode: 'coaching', paused: true, file: false }, { deck, opponent: deck, emptyMemory: true });
  try {
    await until(() => runtime.snapshot().pending, 'initial pending choice');
    view = { ...view, snapshot_id: 2, game_seq: 2, turn: 2, active_player: 'Mage', priority_player: 'Steve',
      phase: 'Combat', step: 'Declare Blockers', stack: [{ name: 'Putrefy', owner: 'Mage' }],
      combat: [{ attackers: [{ name: 'Lathril' }], blockers: [{ name: 'Elf' }], blocked: true, defending: 'Steve' }] };
    const updated = await until(() => runtime.snapshot().seat_state?.turn === 2 && runtime.snapshot(), 'observed turn');
    assert.equal(updated.pending.context, 'T1 Precombat Main (Steve)', 'the decision request did not advance');
    assert.deepEqual(updated.seat_state, { turn: 2, active_player: 'Mage', priority_player: 'Steve', phase: 'Combat', step: 'Declare Blockers',
      stack: view.stack, combat: view.combat });
    assert.equal(seen.length, 0, 'display updates do not require asking Steve');
  } finally { runtime.stop(); await runtime.current().done; }
});

test('coaching: paused at the start, one step at a time, and only real moves reviewed', async (t) => {
  const replies = [
    '{"choice": "p3", "why": "burn face"}',          // decision 1: a cast waits; Brad asks him to reconsider
    '{"choice": "p3", "why": "burn the elf"}',       // reconsidered, approved
    '{"choice": "p8", "why": "land drop"}',          // decision 2: a land drop goes straight in
    '{"choice": "no", "why": "nothing to do"}',      // decision 3: a pass goes straight in
    '{"choice": "p3", "why": "burn"}',               // decision 4: a cast waits; Brad plays the land himself
  ];
  const script = [decision(1), decision(2), decision(2), decision(3), { game_over: true }];
  const { dir, runtime, bridge, seen } = setup(t, replies, script);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', paused: true, review: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, 0, 'paused: Steve is not asked');
  assert.equal(runtime.snapshot().pending.message, 'Play spells and abilities');

  runtime.addChat({ who: 'brad', text: 'Lands before spells when you can.' });
  runtime.step();
  const first = await until(() => runtime.snapshot().proposal, 'the first proposal');
  assert.equal(first.attempt, 1);
  assert.match(first.raw, /burn face/);
  assert.match(first.prompt, /^=== COACHING ===\nCoaching conversation this game:\n- Brad: Lands before spells when you can\.\n\n=== GOALS & PLANS ===\nYour goals and plans: none yet\.\n\n=== [\s\S]*?\n\n=== DECISION ===/);
  assert.throws(() => runtime.decide({ action: 'override', reply: { choice: 'p99' } }), /not one of the legal choices/);
  runtime.decide({ action: 'reconsider', note: 'is face the right target?' });
  const second = await until(() => runtime.snapshot().proposal?.raw?.includes('the elf') && runtime.snapshot().proposal, 'the reconsidered proposal');
  assert.match(seen[1].at(-1).content, /Coaching conversation this game:/);
  assert.match(seen[1].at(-1).content, /Brad, your coach, asks you to reconsider: is face the right target\?/);
  assert.equal(second.attempts[0].result, 'reconsider');
  assert.equal(second.n, first.n);
  assert.equal(second.attempt, 2);
  const target = { game_id: runtime.snapshot().game.id, decision_n: first.n, attempt_n: first.attempt };
  assert.throws(() => runtime.decide({ action: 'approve', target }), /decision has moved on/);
  runtime.decide({ action: 'approve', target: { ...target, attempt_n: second.attempt } });
  await until(() => runtime.snapshot().decisions.length === 1, 'the first decision');
  assert.equal(runtime.snapshot().decisions[0].attempt, second.attempt);
  assert.equal(runtime.snapshot().controls.paused, true, 'a step lets one decision through');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, 2, 'still paused before decision 2');

  runtime.resume();
  // The land drop and the pass never wait; the next cast does.
  const fourth = await until(() => runtime.snapshot().proposal, 'the cast in decision 4');
  assert.equal(fourth.n, 4);
  assert.equal(runtime.snapshot().decisions.length, 3);
  runtime.decide({ action: 'override', reply: { choice: 'p8' }, why: 'land drop matters more' });
  await runtime.current().done;

  assert.deepEqual(bridge.moves, [{ choice: 'p3' }, { choice: 'p8' }, { choice: 'no' }, { choice: 'p8' }]);
  const [game] = readGames(dir);
  assert.equal(game.meta.run_mode, 'coaching');
  const [d1, d2, d3, d4] = game.decisions;
  assert.equal(d1.outcome, 'chose');
  assert.equal(d1.first_attempt_valid, true, 'a reconsidered answer was still a legal first answer');
  assert.deepEqual(d1.coaching.map((c) => c.kind), ['reconsider', 'approve']);
  assert.deepEqual([d2.outcome, d2.coaching], ['chose', undefined], 'a land drop is not reviewed');
  assert.deepEqual([d3.outcome, d3.coaching], ['passed', undefined], 'a pass is not reviewed');
  assert.equal(d4.outcome, 'brad_chose');
  assert.equal(d4.decided_by, 'brad');
  assert.deepEqual(d4.coaching[0].proposed, { verb: 'mtg_choose', args: { choice: 'p3' } });
  const receipts = fs.readFileSync(path.join(dir, game.id, 'receipts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(receipts.some((r) => r.principal === 'brad' && r.decision === 'ACCEPT'), "Brad's move went through the Warden under his name");

  // Coached games never pool with benchmark games.
  assert.notEqual(conditionKey(game.meta), conditionKey({ ...game.meta, run_mode: 'benchmark' }));
  assert.match(summarize(readGames(dir))[0].condition, /\| coaching \|/);
});

test('coaching can replace no blocks with two blockers and records creature names', async (t) => {
  const p = { ...decision(1), message: 'Select blockers',
    choices: [{ id: 'p5', name: 'Elvish Mystic', choice_type: 'blocker' }, { id: 'p6', name: 'Scarblade', choice_type: 'blocker' }],
    incoming_attackers: [{ id: 'p1', name: 'Abomination of Llanowar', rules: ['Menace'] }] };
  const { runtime, bridge } = setup(t, ['{"choice":"no"}'], [p, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', review: true });
  await until(() => runtime.snapshot().proposal, 'review of no blocks');
  assert.throws(() => runtime.decide({ action: 'override', reply: { blockers: 'p5:p1' } }), /menace/);
  runtime.decide({ action: 'override', reply: { blockers: 'p5:p1,p6:p1' } });
  await runtime.current().done;
  assert.deepEqual(bridge.moves, [{ blockers: 'p5:p1,p6:p1' }]);
  assert.match(runtime.snapshot().decisions[0].move, /Elvish Mystic blocks Abomination of Llanowar.*Scarblade blocks Abomination of Llanowar/);
});

test('calibration captures an inspectable land proposal before XMage receives the move', async (t) => {
  const { dir, runtime, bridge, seen } = setup(t, ['{"choice":"p8","why":"develop mana"}'], [decision(1), { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', calibration: true, paused: true });
  try {
    await until(() => runtime.snapshot().pending, 'paused choice');
    assert.equal(seen.length, 0);
    runtime.step();
    const review = await until(() => runtime.snapshot().calibration_review, 'calibration review');
    assert.equal(review.attempts.at(-1).result, 'proposed');
    assert.equal(review.calibration_system, seen[0][0].content);
    assert.deepEqual(bridge.moves, []);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, runtime.current().id, 'calibration.jsonl'), 'utf8'));
    assert.equal(saved.prompt, review.prompt);
    assert.equal(runtime.snapshot().decisions.length, 0);
    runtime.decide({ action: 'approve' });
    await runtime.current().done;
    assert.deepEqual(bridge.moves, [{ choice: 'p8' }]);
    assert.equal(runtime.snapshot().calibration_review, null);
  } finally {
    if (runtime.current()?.busy) { runtime.stop(); await runtime.current().done; }
  }
});

test('stopping a coached game that waits for review ends it as stopped', async (t) => {
  const { runtime } = setup(t, ['{"choice": "p3", "why": "burn"}'], [decision(1), decision(2), { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', review: true });
  await until(() => runtime.snapshot().proposal, 'a proposal');
  runtime.stop();
  await runtime.current().done;
  assert.equal(runtime.snapshot().game.result.end_reason, 'stopped');
});

test('chat at the table: refused in benchmark, recorded with its turn, and heard by his next decision when coaching', async (t) => {
  const talked = [];
  const talk = async (args) => { talked.push(args); return { reply: 'Okay, land first.', reaction: 'assured' }; };
  const bench = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(1), decision(2), { game_over: true }], { talk });
  await bench.runtime.start({ mode: 'planning', run_mode: 'benchmark' });
  await assert.rejects(bench.runtime.chat('hi'), /benchmark game: unassisted, so no chat/);
  bench.runtime.stop();
  await bench.runtime.current().done;

  const { dir, runtime, seen } = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(3), { game_over: true }], { talk });
  await runtime.start({ mode: 'planning', run_mode: 'coaching', paused: true });
  await until(() => runtime.snapshot().pending, 'the first decision');
  await assert.rejects(runtime.chat('   '), /Say something first/);
  const target = { game_id: runtime.snapshot().game.id, decision_n: 1, attempt_n: null };
  await assert.rejects(runtime.chat('Wrong decision', { ...target, decision_n: 0 }), /decision has moved on/);
  await runtime.chat('Play your land before you cast anything.', target);
  assert.match(talked[0].table, /^=== RECENT TURNS ===[\s\S]*Steve \(you\) ══ life 20[\s\S]*Mage ══ life 20[\s\S]*=== DECISION ===\nDecision: Play spells and abilities\nWhen: Round 3 Precombat Main \(Steve\)/, 'Steve hears the full decision, life totals, and recent turns');
  assert.deepEqual(runtime.snapshot().chat.map((c) => [c.who, c.turn]), [['brad', 3], ['steve', 3]]);
  runtime.resume();
  await runtime.current().done;
  assert.match(seen[0].at(-1).content, /^=== COACHING ===\nCoaching conversation this game:\n- Brad: Play your land before you cast anything\.\n- You: Okay, land first\./);
  const lines = fs.readFileSync(path.join(dir, runtime.current().id, 'coach.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.who, l.text, l.turn, l.decision_n]),
    [['brad', 'Play your land before you cast anything.', 3, 1], ['steve', 'Okay, land first.', 3, 1]]);
  await assert.rejects(runtime.chat('gg'), /No game is being played/);
});

test('Coach chat and its delayed reply stay attached to the proposal under review', async (t) => {
  let answer;
  const talk = async () => new Promise(resolve => { answer = resolve; });
  const { runtime } = setup(t, ['{"choice":"p3"}', '{"choice":"p3"}'],
    [decision(1), decision(2), { game_over: true }], { talk });
  await runtime.start({ mode: 'planning', run_mode: 'coaching', review: true });
  const first = await until(() => runtime.snapshot().proposal, 'first proposal');
  const target = { game_id: runtime.snapshot().game.id, decision_n: first.n, attempt_n: first.attempt };
  const chat = runtime.chat('How much mana will this take?', target);
  await until(() => answer, 'pending chat reply');
  runtime.decide({ action: 'approve', target });
  await until(() => runtime.snapshot().proposal?.n === 2, 'second proposal');
  answer({ reply: 'One red mana.' });
  await chat;
  assert.deepEqual(runtime.snapshot().chat.map(c => [c.who, c.decision_n, c.attempt_n]), [['brad', 1, 1], ['steve', 1, 1]]);
  runtime.stop();
  await runtime.current().done;
});

test('a game has no game mind (cut 2026-12-13): nothing reads its turns, and no mind.jsonl is written', async (t) => {
  const { dir, runtime } = setup(t, ['{"choice": "no", "why": "pass"}', '{"choice": "no", "why": "pass"}'],
    [decision(1), decision(2), { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'benchmark' });
  await runtime.current().done;
  const id = runtime.current().id;
  assert.equal(fs.existsSync(path.join(dir, id, 'mind.jsonl')), false);
  assert.equal('mind' in runtime.snapshot(), false);
  assert.equal('mind' in runtime.history(id), false);
});

test('a game that ends before XMage records anything is refused: no winner, no result, never filed', async (t) => {
  let filed = 0;
  const { dir, runtime } = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(1), { game_over: true }],
    { noEvents: true, fileGame: async () => { filed += 1; return { ok: true }; } });
  await runtime.start({ mode: 'planning', file: true });
  await runtime.current().done;
  const g = runtime.snapshot().game;
  assert.equal(g.status, 'failed');
  assert.match(g.error, /before XMage recorded anything/);
  assert.equal(filed, 0, 'never filed into his memory');
  const folder = path.join(dir, g.id);
  assert.ok(fs.existsSync(path.join(folder, 'failed.json')));
  assert.ok(!fs.existsSync(path.join(folder, 'result.json')), 'the summary never counts it');
  assert.equal(readGames(dir)[0].result, null);
  assert.deepEqual(summarize(readGames(dir)), [], 'no condition counts it');
});

test('a reconsider note reaches his later decisions, and his reason follows a spell through its steps', async (t) => {
  const charm = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
    context: 'T1 Precombat Main (Steve)', board, choices: [{ id: 'p3', name: 'Boros Charm', action: 'cast' }, { id: 'p8', name: 'Mountain', action: 'land' }] };
  const mode = { action_pending: true, action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose mode (selected 0 of 1, min 1): Boros Charm', response_type: 'select',
    context: 'T1 Precombat Main (Steve)', board, stack: [{ name: 'Boros Charm', owner: 'Steve' }],
    choices: [{ index: 0, description: 'Boros Charm deals 4 damage to target player or planeswalker.' }, { index: 2, description: 'Target creature gains double strike until end of turn.' }] };
  const { runtime, seen } = setup(t, [
    '{"choice": "p3", "why": "double strike"}', '{"choice": "p3", "why": "Direct damage wins the race"}', '{"choice": "0", "why": "4 to the face"}',
  ], [charm, mode, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'coaching', review: true });
  await until(() => runtime.snapshot().proposal, 'the cast to review');
  runtime.decide({ action: 'reconsider', note: 'why not cast it for damage?' });
  await until(() => runtime.snapshot().proposal?.why === 'Direct damage wins the race', 'his second answer');
  runtime.decide({ action: 'approve' });
  await until(() => runtime.snapshot().proposal?.n === 2, 'the mode to review');
  const modePrompt = seen.at(-1)[1].content;
  assert.match(modePrompt, /- Brad \(asking you to reconsider\): why not cast it for damage\?/);
  assert.match(modePrompt, /You're in the middle of casting your Boros Charm; your reason when you chose it: "Direct damage wins the race"\. This decision is part of it\./);
  runtime.decide({ action: 'approve' });
  await runtime.current().done;
  assert.doesNotMatch(seen[0][1].content, /in the middle of casting/, 'nothing carried before he started');
});

test('payment steps say what the spell costs, what is paid, and which color strands it (environment 28)', async (t) => {
  // Game 2026-12-17_22-03-23 decisions 50-52: XMage tapped the Swamp itself, then asked about Stomping Ground with
  // no cost in view; Steve chose {R}, and Blood Crypt could not make the {G}, so XMage cancelled Wrenn and Six.
  const land = (id, name, rules, tapped = false) => ({ id, name, is_land: true, tapped, rules });
  const crypt = (tapped) => land('p26', 'Blood Crypt', ['{T}: Add {B} or {R}.'], tapped);
  const stomping = (tapped) => land('p13', 'Stomping Ground', ['{T}: Add {R} or {G}.'], tapped);
  const swamp = (tapped) => land('p56', 'Swamp', ['{T}: Add {B}.'], tapped);
  const seat = (bf) => [{ name: 'Steve', is_you: true, life: 8, battlefield: bf, hand: [] }, { name: 'Mage', life: 20, battlefield: [] }];
  const ctx = 'T3 Precombat Main (Steve)';
  const cast = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: ctx,
    board: seat([crypt(false), stomping(false), swamp(false)]), choices: [{ id: 'p16', name: 'Wrenn and Six', action: 'cast', mana_cost: '{R}{G}' }] };
  const fromStomping = { action_pending: true, action_type: 'GAME_CHOOSE_ABILITY', response_type: 'select', context: ctx,
    message: 'Choose which mana to produce from Stomping Ground (tapping to pay for a spell)', stack: [{ name: 'Wrenn and Six', owner: 'Steve' }],
    board: seat([crypt(false), stomping(false), swamp(true)]), choices: [{ index: 0, description: '{T}: Add {R}.' }, { index: 1, description: '{T}: Add {G}.' }] };
  const fromCrypt = { ...fromStomping, message: 'Choose which mana to produce from Blood Crypt (tapping to pay for a spell)',
    board: seat([crypt(false), stomping(true), swamp(true)]), choices: [{ index: 0, description: '{T}: Add {B}.' }, { index: 1, description: '{T}: Add {R}.' }] };
  const { runtime, seen } = setup(t, ['{"choice": "p16", "why": "Wrenn"}', '{"choice": "1", "why": "green"}', '{"choice": "1", "why": "red"}'],
    [cast, fromStomping, fromCrypt, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'benchmark' });
  await runtime.current().done;
  const prompts = seen.map(m => m[1].content).filter(c => c.includes('=== PAYING ==='));
  assert.equal(prompts.length, 2, 'both payment steps, and not the cast itself');
  // Environment 83: the shared payment header (what, cost so far, paid, owed).
  assert.match(prompts[0], /Casting: Wrenn and Six \(\{R\}\{G\} Legendary Planeswalker — Wrenn\)\.\nCost so far: \{R\}\{G\} printed\.\nPaid so far: \{B\}\.\nStill owed: \{R\}\{G\}\./);
  assert.match(prompts[0], /Sources that can pay for it: p26 Blood Crypt \{B\} or \{R\}/);
  assert.match(prompts[0], /"0" \{T\} → \{R\}\. Leaves the cost unpayable\./);
  assert.match(prompts[0], /"1" \{T\} → \{G\}\. Keeps the spell payable/);
  assert.match(prompts[1], /Paid so far: \{G\}\{B\}/, 'his choice from the land before is remembered');
  assert.match(prompts[1], /Still owed: \{R\}\.[\s\S]*"1" \{T\} → \{R\}\. Keeps the spell payable/);
});

test('a "Pay {B}?" question says when nothing untapped can pay it', () => {
  // Game 2026-12-17_21-32-35 decision 91: Nihil Spellbomb's draw, every land tapped, and he said yes.
  const tapped = { id: 'p6', name: 'Blood Crypt', is_land: true, tapped: true, rules: ['{T}: Add {B} or {R}.'] };
  const ask = (bf, pool) => ({ action_type: 'GAME_ASK', response_type: 'boolean', message: 'Pay {B} and draw a card?', board: [{ name: 'Steve', is_you: true, battlefield: bf, mana_pool: pool }] });
  assert.deepEqual(paymentLines(ask([tapped])), ['Visible mana cannot pay {B}.']);
  assert.match(paymentLines(ask([{ ...tapped, tapped: false }])).join('\n'), /You can pay \{B\}\./);
  assert.match(paymentLines(ask([tapped], { B: 1 })).join('\n'), /Floating: \{B\}[\s\S]*You can pay \{B\}\./, 'floating mana counts');
  assert.deepEqual(paymentLines({ ...ask([tapped]), message: 'Pay {X}{B}?' }), [], 'costs it cannot model say nothing');
});

test('an empty Mage-Ring storage payment is refused before crossing the bridge', async (t) => {
  const battlefield = [
    { id: 'p15', name: 'Mage-Ring Network', card_types: ['Land'], tapped: false, rules: [
      '{T}: Add {C}.', '{1}, {T}: Put a storage counter on {this}.',
      '{T}, Remove any number of storage counters from {this}: Add {C} for each storage counter removed this way.',
    ] },
    ...Array.from({ length: 5 }, (_, i) => ({ id: `p${20 + i}`, name: 'Wastes', card_types: ['Land'], tapped: false })),
  ];
  const cast = { ...decision(7), board: [{ name: 'Steve', is_you: true, life: 20, battlefield }],
    choices: [{ id: 'p46', name: 'Zhulodok, Void Gorger', action: 'cast', mana_cost: '{5}{C}' }] };
  const pay = { ...cast, action_type: 'GAME_CHOOSE_ABILITY',
    message: 'Choose which mana to produce from Mage-Ring Network (tapping to pay for a spell)',
    choices: [{ index: 0, description: battlefield[0].rules[0] },
      { index: 1, description: battlefield[0].rules[2].replace('{this}', 'Mage-Ring Network') }] };
  const { runtime, bridge, seen } = setup(t, ['{"choice":"p46"}', '{"choice":"1"}', '{"choice":"0"}'],
    [cast, pay, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'benchmark' });
  await runtime.current().done;
  assert.deepEqual(bridge.moves, [{ choice: 'p46' }, { choice: '0' }]);
  assert.match(seen.at(-1).at(-1).content, /zero mana \(0 storage counters\).*cannot finish paying/);
});

test('the Memory rung recalls at planning and at each decision, shows only matches, and records what it recalled', async (t) => {
  const asked = [];
  const judged = [];
  const memory = (id, fact, category, score) => ({ memory: { id, fact, category }, detail: { id, bucket: score ? 'topic' : 'linked', score, matchedWords: [] } });
  const pool = [memory(7, 'Brad: cast Boros Charm for 4 damage when nothing can connect.', 'instruction', 9), memory(3, 'Steve likes Burst Lightning.', 'preference', 2), memory(5, 'A linked note with nothing in common.', 'experience', 0)];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-runtime-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const replies = ['{"choice": "p8", "why": "land"}'];
  const runtime = createMagicRuntime({
    dir, bridgeFactory: () => fakeBridge([decision(1), { game_over: true }]), resolveModel: async () => 'fake-model',
    callModel: async ({ messages }) => {
      seen.push(messages);
      if (messages[0].content.startsWith(planningSystemPrompt())) return { content: '{"ops": []}', usage: {} };
      if (messages[0].content.startsWith('You read a Magic player')) {
        judged.push(messages[1].content);
        return { content: '{"pairs": [{"i": 1, "reasoning": "no Boros Charm here", "followed": "not_relevant"}, {"i": 2, "reasoning": "he played the land", "followed": "no"}]}', usage: {} };
      }
      return { content: replies.shift(), usage: {} };
    },
    lessonsFile: path.join(dir, 'lessons.jsonl'),
    recall: async (text) => { asked.push(text); return { candidates: 3, strategy: 'keywords', memories: pool.map((x) => x.memory), details: pool.map((x) => x.detail), skipped: [], displaced: [] }; },
  });
  await runtime.start({ mode: 'memory' });
  await runtime.current().done;
  assert.equal(asked.length, 2, 'one recall for the planning call, one for the decision');
  assert.match(asked[0], /Burst Lightning\. Mountain/);
  assert.match(asked[1], /^Play spells and abilities\. Burst Lightning\. Mountain$/);
  const [planCall, decisionCall] = seen;
  assert.match(planCall[0].content, /What you remember:/);
  assert.match(planCall[1].content, /^Things you remember from past games:\n- \[m7\] Brad taught you: Brad: cast Boros Charm for 4 damage when nothing can connect\.\n- \[m3\] You thought after a game: Steve likes Burst Lightning\.\n\nRound 1/);
  assert.doesNotMatch(decisionCall[1].content, /linked note/, 'a zero-score linked memory is never shown');
  const g = runtime.history(runtime.snapshot().game.id);
  assert.equal(g.recalls.length, 2);
  assert.deepEqual(g.recalls.map(r => [r.kind, r.n, r.at_decision]), [['planning', 1, 1], ['decision', 1, 1]]);
  assert.deepEqual(g.recalls[1].shown, [7, 3]);
  assert.ok(decisionCall[1].content.includes(g.recalls[1].injected_text));
  assert.equal(g.recalls[1].selected.find(r => r.id === 5).injected, false);
  assert.deepEqual(g.decisions[0].recall.shown, [7, 3]);
  const result = JSON.parse(fs.readFileSync(path.join(dir, runtime.snapshot().game.id, 'result.json'), 'utf8'));
  assert.deepEqual(result.totals.memory, { recalls: 2, shown: 4, distinct: 2, recalled: { 7: 2, 3: 2 } });
  // No post-game "did he follow it?" judging (retired 2026-12-15, Brad: "that's theater"): no call, no ledger rows.
  assert.equal(judged.length, 0, 'no judging call after the game');
  assert.equal(fs.existsSync(path.join(dir, 'lessons.jsonl')), false);
  assert.ok(!runtime.snapshot().lessons);
});

// Environment 79 (Brad, 2026-12-23): Slaughter the Strong, answered once. The table sends each kept creature, finishes
// the selection, and answers XMage's "Creature selection" with yes = End the selection. Steve is asked once.
test('a keep list is sent one pick at a time, then the selection is finished and ended', async (t) => {
  const mine = [{ id: 'p26', name: 'Overgrown Battlement', power: '0', toughness: '4' }, { id: 'p53', name: 'Indomitable Ancients', power: '2', toughness: '10' },
    { id: 'p86', name: 'Bird Token', power: '1', toughness: '1' }];
  const seat = { ...board[0], battlefield: mine };
  const pick = selected => ({ action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', required: false, can_cancel: true,
    message: `Select up to one any number of creatures you control with total power 4 or less (already selected total power ${selected})`,
    context: 'T7 Precombat Main (Steve)', board: [seat, board[1]], choices: mine.map((c, index) => ({ ...c, index, target_type: 'permanent' })) });
  const ask = { action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', message: 'Creature selection',
    yes_label: 'End the selection', no_label: 'Continue the selection', detail: 'Selected: Overgrown Battlement Indomitable Ancients Bird Token',
    context: 'T7 Precombat Main (Steve)', board: [seat, board[1]], choices: [] };
  const { dir, bridge, seen, runtime } = setup(t, ['{"keep":["p26","p53","p86"],"why":"total power 3 fits"}'],
    [pick(0), pick(0), pick(2), pick(3), ask, { game_over: true }]);
  await runtime.start({ mode: 'planning', run_mode: 'autonomous' });
  await runtime.current().done;
  assert.equal(seen.length, 1, 'Steve answers once');
  assert.deepEqual(bridge.moves.map(m => m.choice), ['p26', 'p53', 'p86', 'no', 'yes']);
  const rows = readGames(dir)[0].decisions;
  assert.deepEqual(rows.map(r => r.decided_by), ['steve', 'runtime', 'runtime', 'runtime', 'runtime']);
  assert.equal(rows.at(-1).yes_label, 'End the selection');
});
