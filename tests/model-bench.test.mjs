// The model bench (2026-12-26): what a call did is recorded apart from why, thinking is counted as spent, planner and
// executor never share a number, and a run without a thinking setting sends the same request as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attributeFailure, observeCall, observedFailure } from '../server/magic/model-evidence.mjs';
import { benchArm, benchMarkdown, decisionKind } from '../server/magic/model-bench.mjs';

// llm.mjs can save a model choice to data/llm_config.json, so these run on a throwaway copy, never Steve's own data.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-bench-test-'));
fs.cpSync(path.join(repo, 'server'), path.join(copy, 'server'), { recursive: true });
fs.mkdirSync(path.join(copy, 'public/js'), { recursive: true });
fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(copy, 'public/js/sse.js'));
fs.copyFileSync(path.join(repo, 'package.json'), path.join(copy, 'package.json'));
fs.mkdirSync(path.join(copy, 'data'));
test.after(() => fs.rmSync(copy, { recursive: true, force: true }));
const { callUnslothChat, pinCommanderPilot, thinkingSetting } = await import(pathToFileURL(path.join(copy, 'server/llm.mjs')).href);

const MODELS = [{ id: 'gemma', capabilities: { reasoning_style: 'enable_thinking' } }, { id: 'oss', capabilities: { reasoning_style: 'reasoning_effort' } }];
function studio(t, { active = 'gemma', budget = -1 } = {}) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (String(url).endsWith('/models')) return Response.json({ data: MODELS });
    if (String(url).endsWith('/api/inference/status')) return Response.json({ active_model: active, reasoning_budget: budget, context_length: 81408 });
    sent.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: '{"choice":"no"}', reasoning_content: 'hm' }, finish_reason: 'stop' }], usage: { completion_tokens: 10 } });
  });
  return sent;
}

test('no thinking setting: the request is the one sent before the setting existed', async t => {
  const sent = studio(t);
  const pilot = await pinCommanderPilot('local', 'gemma');
  await pilot.call({ messages: [{ role: 'user', content: 'x' }], temperature: 0.2, maxTokens: 300 });
  assert.deepEqual(sent, [{ model: 'gemma', messages: [{ role: 'user', content: 'x' }], temperature: 0.2, max_tokens: 4096, stream: false, enable_thinking: false }]);
  assert.equal(pilot.thinking, false);
});

test('planner and executor take their own levels, and thinking gets its own room', async t => {
  const sent = studio(t, { active: 'oss' });
  const pilot = await pinCommanderPilot('local', 'oss', { planner: 'high', executor: 'low', room: 8000 });
  await pilot.call({ messages: [], phase: 'planning' });
  const res = await pilot.call({ messages: [] });
  assert.deepEqual(sent.map(b => [b.reasoning_effort, b.max_tokens, b.enable_thinking, b.stream]), [['high', 12096, true, true], ['low', 12096, true, true]]);
  assert.equal(res.limits.level, 'low');
  assert.equal(pilot.thinking.planner.answer_tokens, 4096);
});

test('a setting the model or the load cannot honor is refused instead of mislabelled', async t => {
  studio(t, { active: 'gemma', budget: 1000 });
  await assert.rejects(pinCommanderPilot('local', 'gemma', 'high'), /only turns thinking on or off/u);
  await assert.rejects(pinCommanderPilot('local', 'oss', 'off'), /low, medium or high/u);
  await assert.rejects(pinCommanderPilot('local', 'oss', 'low'), /gemma loaded/u);
  await assert.rejects(pinCommanderPilot('local', 'gemma', { planner: 'on', budget: 4000 }), /loaded the model with 1000/u);
  assert.equal((await pinCommanderPilot('local', 'gemma', { planner: 'on', executor: 'off', budget: 1000 })).thinking.planner.max_tokens, 5096);
  assert.equal(thinkingSetting(undefined), null);
  assert.throws(() => thinkingSetting('lots'), /must be one of/u);
});

/** A real stream that sends pieces, then hangs. */
async function timedOut(t, pieces, gap) {
  const server = http.createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    for (let i = 0; i < pieces && !res.destroyed; i++) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'hmm ' } }] })}\n\n`);
      await new Promise(r => setTimeout(r, gap));
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return callUnslothChat({ messages: [], timeoutMs: 400, onDelta: () => {} }, { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'm' }).then(() => assert.fail('should time out'), e => e);
}

test('a timeout keeps what had arrived, and the cause is worked out from it', async t => {
  const busy = { observed: observeCall({ error: await timedOut(t, 1000, 10) }) };
  const attempt = { result: 'model_error', error: 'x' };
  assert.equal(observedFailure(attempt, busy), 'timeout');
  assert.ok(busy.observed.thinking_tokens > 3);
  assert.equal(busy.observed.thinking_source, 'counted');
  assert.deepEqual([attributeFailure('timeout', attempt, busy)].map(x => [x.owner, x.cause]), [['model', 'long_thinking']]);
  const dead = { observed: observeCall({ error: await timedOut(t, 0, 0) }) };
  assert.equal(attributeFailure('timeout', attempt, dead).cause, 'no_output');
  const stalled = { observed: { streamed: { thinking_pieces: 9, answer_pieces: 0, last_ms: 5000, ended_ms: 120000 } } };
  assert.equal(attributeFailure('timeout', attempt, stalled).owner, 'server');
  assert.equal(attributeFailure('timeout', attempt, { observed: {} }).owner, 'unclear', 'no evidence, no blame');
});

test('empty, cut off and unreadable answers are told apart', () => {
  const see = (res, raw = res.content) => { const call = { observed: observeCall({ res }) }; const a = { result: 'unparseable', raw }; const f = observedFailure(a, call); return [f, attributeFailure(f, a, call).cause, attributeFailure(f, a, call).owner]; };
  const usage = { completion_tokens: 100 };
  assert.deepEqual(see({ content: '', reasoning: 'long', finishReason: 'length', usage }), ['cut_off', 'long_thinking', 'model']);
  assert.deepEqual(see({ content: '{"choice": "p1", "why": "a long', reasoning: '', finishReason: 'length', usage }), ['cut_off', 'long_answer', 'model']);
  assert.deepEqual(see({ content: '', reasoning: 'done', finishReason: 'stop', usage }), ['empty_answer', 'no_answer', 'model']);
  assert.deepEqual(see({ content: '', reasoning: 'so {"choice": "p1"}', finishReason: 'stop', usage }), ['empty_answer', 'answer_left_in_thinking', 'unclear']);
  assert.deepEqual(see({ content: '{choice p1}', finishReason: 'stop', usage }), ['unreadable_answer', 'format_or_parser', 'unclear']);
  assert.deepEqual(see({ content: 'I pass', finishReason: 'stop', usage }), ['unreadable_answer', 'no_json', 'model']);
});

test('thinking is what was spent, and says how it was counted', () => {
  assert.deepEqual((({ thinking_tokens, answer_tokens, thinking_source }) => [thinking_tokens, answer_tokens, thinking_source])(observeCall({ res: { content: 'abcd', reasoning: 'x'.repeat(12), usage: { completion_tokens: 40 } } })), [30, 10, 'split']);
  assert.equal(observeCall({ res: { content: 'a', usage: { completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 45 } } } }).thinking_source, 'reported');
  const inline = observeCall({ res: { content: '<think>abcdefgh</think>{"choice":"no"}', usage: { completion_tokens: 20 }, finishReason: 'stop' } });
  assert.ok(inline.thinking_tokens > 0 && inline.thinking_inside_reply);
});

test('the report keeps planner and executor apart and splits executor work by kind', () => {
  const call = (thinking, ms) => ({ latency_ms: ms, observed: { ended: 'stop', thinking_tokens: thinking, answer_tokens: 50, thinking_source: 'split', limits: { level: 'on', max_tokens: 8096 } } });
  const land = { n: 1, action_type: 'GAME_SELECT', choices: [{ action: 'land' }], outcome: 'chose', attempts: [{ n: 1, result: 'ok', call: 0 }], calls: [call(20, 1000)] };
  const bad = { n: 2, action_type: 'GAME_TARGET', choices: [], outcome: 'invalid_fallback', attempts: [{ n: 1, result: 'illegal', call: 0 }, { n: 2, result: 'ok', repaired: 'x', call: 1 }], calls: [call(10, 1000), call(10, 1000)] };
  const bench = benchArm([{ id: 'g', result: { winner: 'steve' }, plans: [{ n: 1, outcome: 'planned', attempts: [{ n: 1, result: 'ok', call: 0 }], calls: [call(3000, 60000)] }], decisions: [land, bad] }]);
  assert.equal(bench.planner.thinking.median, 3000);
  assert.equal(bench.executor.thinking.max, 20);
  assert.equal(bench.executor.repaired, 1);
  assert.deepEqual([bench.executor.asked, bench.executor.first_try, bench.executor.never], [2, 1, 1]);
  assert.equal(decisionKind(land), 'land only');
  const text = benchMarkdown([{ name: 'A', bench }]);
  assert.match(text, /## Planner[\s\S]*3,000[\s\S]*## Executor[\s\S]*land only/u);
  assert.match(text, /on, 8096 tokens in all/u);
});
