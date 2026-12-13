// The table runtime in the server: run modes, pause and step, reviewing a proposal (approve, reconsider,
// Brad's own move), coaching notes, and keeping coached games out of the benchmark pool.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { readGames } from '../server/magic/record.mjs';
import { summarize, conditionKey } from '../server/magic/summarize.mjs';

const board = [
  { name: 'Steve', is_you: true, is_active: true, life: 20, library_size: 50, hand_size: 2,
    hand: [{ id: 'p3', name: 'Burst Lightning' }, { id: 'p8', name: 'Mountain', is_land: true }], battlefield: [] },
  { name: 'Mage', is_you: false, life: 20, library_size: 50, hand_size: 6, battlefield: [] },
];
const decision = (turn) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
  context: `T${turn} Precombat Main (Steve)`, board, choices: [{ id: 'p3', name: 'Burst Lightning', action: 'cast' }, { id: 'p8', name: 'Mountain', action: 'land' }] });

function fakeBridge(script) {
  let i = 0;
  const moves = [];
  return {
    moves,
    async call(name, args) {
      if (name === 'pass_priority') return script[i];
      if (name === 'choose_action') { moves.push(args); i++; return script[i]; }
      if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
      if (name === 'get_game_log') return { log: '', cursor: 1 };
      return {};
    },
  };
}

function setup(t, replies, script, { talk = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-runtime-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bridge = fakeBridge(script);
  const seen = [];
  const updates = [];
  const runtime = createMagicRuntime({
    dir, bridgeFactory: () => bridge, resolveModel: async () => 'fake-model', onUpdate: (s) => updates.push(s),
    callModel: async ({ messages }) => { seen.push(messages); return { content: replies.shift(), usage: { prompt_tokens: 10, completion_tokens: 2 } }; },
    openTable: async () => { throw new Error('no launching in tests'); }, talk,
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
  await runtime.start({ mode: 'baseline', temperature: 0.2, startRetryMs: 1 });
  assert.throws(() => runtime.pause(), /only coaching games/);
  await runtime.current().done;
  const [game] = readGames(dir);
  assert.equal(game.meta.run_mode, 'benchmark');
  assert.equal(game.meta.system_prompt_sha, 'a45796ef6d93');
  assert.deepEqual(game.decisions.map((d) => d.outcome), ['chose']);
  assert.equal(game.decisions[0].coaching, undefined);
  assert.ok(updates.some((u) => u.pending?.choices?.length === 2), 'the Table saw the pending decision');
  assert.equal(runtime.snapshot().game.status, 'finished');
  await assert.rejects(runtime.start({ mode: 'memory' }), /isn't built yet/);
});

test('coaching: paused at the start, one step at a time, and every proposal reviewed', async (t) => {
  const replies = [
    '{"choice": "p3", "why": "burn face"}',       // decision 1: proposed, Brad asks him to reconsider
    '{"choice": "p8", "why": "land first"}',      // reconsidered, approved
    '{"choice": "p3", "why": "burn"}',            // decision 2: Brad plays the land himself
  ];
  const { dir, runtime, bridge, seen } = setup(t, replies, [decision(1), decision(2), { game_over: true }]);
  await runtime.start({ mode: 'baseline', run_mode: 'coaching', paused: true, review: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, 0, 'paused: Steve is not asked');
  assert.equal(runtime.snapshot().pending.message, 'Play spells and abilities');

  runtime.addChat({ who: 'brad', text: 'Lands before spells when you can.' });
  runtime.step();
  const first = await until(() => runtime.snapshot().proposal, 'the first proposal');
  assert.match(first.raw, /burn face/);
  assert.match(first.prompt, /^Brad, your coach, said this game:\n- Lands before spells when you can\.\n\nDecision:/);
  assert.throws(() => runtime.decide({ action: 'override', reply: { choice: 'p99' } }), /not one of the legal choices/);
  runtime.decide({ action: 'reconsider', note: 'play your land first' });
  const second = await until(() => runtime.snapshot().proposal?.raw?.includes('land first') && runtime.snapshot().proposal, 'the reconsidered proposal');
  assert.match(seen[1].at(-1).content, /Brad, your coach, asks you to reconsider: play your land first/);
  assert.equal(second.attempts[0].result, 'reconsider');
  runtime.decide({ action: 'approve' });
  await until(() => runtime.snapshot().decisions.length === 1, 'the first decision');
  assert.equal(runtime.snapshot().controls.paused, true, 'a step lets one decision through');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, 2, 'still paused before decision 2');

  runtime.resume();
  await until(() => runtime.snapshot().proposal, 'the second proposal');
  runtime.decide({ action: 'override', reply: { choice: 'p8' }, why: 'land drop matters more' });
  await runtime.current().done;

  assert.deepEqual(bridge.moves, [{ choice: 'p8' }, { choice: 'p8' }]);
  const [game] = readGames(dir);
  assert.equal(game.meta.run_mode, 'coaching');
  const [d1, d2] = game.decisions;
  assert.equal(d1.outcome, 'chose');
  assert.equal(d1.first_attempt_valid, true, 'a reconsidered answer was still a legal first answer');
  assert.deepEqual(d1.coaching.map((c) => c.kind), ['reconsider', 'approve']);
  assert.equal(d2.outcome, 'brad_chose');
  assert.equal(d2.decided_by, 'brad');
  assert.deepEqual(d2.coaching[0].proposed, { verb: 'mtg_choose', args: { choice: 'p3' } });
  const receipts = fs.readFileSync(path.join(dir, game.id, 'receipts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(receipts.some((r) => r.principal === 'brad' && r.decision === 'ACCEPT'), "Brad's move went through the Warden under his name");

  // Coached games never pool with benchmark games.
  assert.notEqual(conditionKey(game.meta), conditionKey({ ...game.meta, run_mode: 'benchmark' }));
  assert.match(summarize(readGames(dir))[0].condition, /\| coaching \|/);
});

test('stopping a coached game that waits for review ends it as stopped', async (t) => {
  const { runtime } = setup(t, ['{"choice": "p3", "why": "burn"}'], [decision(1), decision(2), { game_over: true }]);
  await runtime.start({ mode: 'baseline', run_mode: 'coaching', review: true });
  await until(() => runtime.snapshot().proposal, 'a proposal');
  runtime.stop();
  await runtime.current().done;
  assert.equal(runtime.snapshot().game.result.end_reason, 'stopped');
});

test('chat at the table: refused in benchmark, recorded with its turn, and heard by his next decision when coaching', async (t) => {
  const talked = [];
  const talk = async (args) => { talked.push(args); return { reply: 'Okay, land first.', reaction: 'assured' }; };
  const bench = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(1), decision(2), { game_over: true }], { talk });
  await bench.runtime.start({ mode: 'baseline', run_mode: 'benchmark' });
  await assert.rejects(bench.runtime.chat('hi'), /benchmark game: unassisted, so no chat/);
  bench.runtime.stop();
  await bench.runtime.current().done;

  const { dir, runtime, seen } = setup(t, ['{"choice": "p8", "why": "land"}'], [decision(3), { game_over: true }], { talk });
  await runtime.start({ mode: 'baseline', run_mode: 'coaching', paused: true });
  await until(() => runtime.snapshot().pending, 'the first decision');
  await assert.rejects(runtime.chat('   '), /Say something first/);
  await runtime.chat('Play your land before you cast anything.');
  assert.match(talked[0].table, /^T3 Precombat Main \(Steve\)\n/, 'Steve hears the table as the engine sees it');
  assert.deepEqual(runtime.snapshot().chat.map((c) => [c.who, c.turn]), [['brad', 3], ['steve', 3]]);
  runtime.resume();
  await runtime.current().done;
  assert.match(seen[0].at(-1).content, /^Brad, your coach, said this game:\n- Play your land before you cast anything\./);
  const lines = fs.readFileSync(path.join(dir, runtime.current().id, 'coach.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.who, l.text, l.turn, l.decision_n]),
    [['brad', 'Play your land before you cast anything.', 3, 0], ['steve', 'Okay, land first.', 3, 0]]);
  await assert.rejects(runtime.chat('gg'), /No game is being played/);
});
