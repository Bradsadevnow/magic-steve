import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// STEVE_BRAIN and STEVE_JOBS_BRAIN choose who Steve thinks with. Pictures keep the OpenAI key either way.
const LOCAL = 'http://127.0.0.1:8888/v1';
const VARS = ['STEVE_BRAIN', 'STEVE_JOBS_BRAIN', 'STEVE_OPENAI_API_KEY', 'MAGIC_PLANNER_CACHE'];

async function setup(t, env) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-brain-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'));
  const saved = Object.fromEntries(VARS.map(name => [name, process.env[name]]));
  for (const name of VARS) {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  t.after(() => {
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const llm = await import(pathToFileURL(path.join(root, 'server', 'llm.mjs')).href);
  // The Chat & memory panel's pin lives in the temporary copy's data/llm_config.json, never Steve's real one.
  return { ...llm, pinChat: (chatBrain) => fs.writeFileSync(path.join(root, 'data', 'llm_config.json'), JSON.stringify({ chatBrain })) };
}

function fakeModels(t) {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url));
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'gemma-4-e4b' }] });
    return Response.json({ model: 'fixture', choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] });
  });
  return urls;
}

test('OpenAI Magic planner cache marks the same system text only when the pilot opts in', async (t) => {
  const llm = await setup(t, { STEVE_OPENAI_API_KEY: 'fixture-key', MAGIC_PLANNER_CACHE: 'explicit' });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return Response.json({ choices: [{ message: { content: '{"ops":[]}' }, finish_reason: 'stop' }] });
  });
  const messages = [
    { role: 'system', content: 'Stable planning instructions.\nKeep the existing JSON format.' },
    { role: 'user', content: 'Fresh board and ledger.' },
  ];
  const pilot = await llm.pinCommanderPilot('openai');
  delete process.env.MAGIC_PLANNER_CACHE;
  const control = await llm.pinCommanderPilot('openai');
  assert.equal(pilot.plannerCacheMode, 'explicit');
  assert.equal(control.plannerCacheMode, 'implicit');

  await pilot.call({ messages, phase: 'planning' });
  await pilot.call({ messages });
  await control.call({ messages, phase: 'planning' });
  const [planner, executor, baseline] = requests.map(request => request.body);
  assert.ok(requests.every(request => request.url === 'https://api.openai.com/v1/chat/completions'));
  assert.deepEqual(planner.prompt_cache_options, { mode: 'explicit', ttl: '30m' });
  assert.deepEqual(planner.messages[0], { role: 'system', content: [
    { type: 'text', text: messages[0].content, prompt_cache_breakpoint: { mode: 'explicit' } },
  ] });
  assert.deepEqual(planner.messages.slice(1), messages.slice(1));
  assert.equal(typeof messages[0].content, 'string', 'the original prompt record still uses the original messages');
  assert.deepEqual(executor, baseline);
  assert.equal(baseline.prompt_cache_options, undefined);
  assert.deepEqual(baseline.messages, messages);
  const { prompt_cache_options, ...plannerWithoutCacheOptions } = planner;
  assert.deepEqual({ ...plannerWithoutCacheOptions, messages: [
    { ...planner.messages[0], content: planner.messages[0].content[0].text }, ...planner.messages.slice(1),
  ] }, baseline);
});

test('unset, Steve thinks with GPT when there is a key and has no job brain without one', async (t) => {
  let llm = await setup(t, { STEVE_OPENAI_API_KEY: 'fixture-key' });
  assert.equal(llm.getChatConfig().provider, 'openai');
  assert.equal(llm.getJobsConfig().provider, 'openai');
  llm = await setup(t, {});
  assert.equal(llm.getChatConfig(), null, 'the live chat falls back to the local model the old way');
  assert.equal(llm.getJobsConfig(), null, 'background jobs stay off');
});

test('STEVE_BRAIN=local sends every job to Unsloth Studio and keeps the key for pictures', async (t) => {
  const llm = await setup(t, { STEVE_BRAIN: 'local', STEVE_OPENAI_API_KEY: 'fixture-key' });
  const chat = llm.getChatConfig();
  const jobs = llm.getJobsConfig();
  assert.equal(chat.provider, 'local');
  assert.equal(jobs.provider, 'local');
  assert.equal(jobs.apiKey, 'fixture-key', 'painting still has its key');
  const urls = fakeModels(t);
  await llm.callChat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 50, enableThinking: false }, jobs);
  assert.equal(urls.at(-1), `${LOCAL}/chat/completions`);
  assert.ok(!urls.some(url => url.includes('openai.com')), 'no words go to OpenAI');
});

test('STEVE_JOBS_BRAIN=openai moves only the background jobs to GPT', async (t) => {
  const llm = await setup(t, { STEVE_BRAIN: 'local', STEVE_JOBS_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' });
  assert.equal(llm.getChatConfig().provider, 'local');
  const jobs = llm.getJobsConfig();
  assert.equal(jobs.provider, 'openai');
  const urls = fakeModels(t);
  await llm.callChat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 }, jobs);
  assert.equal(urls.at(-1), 'https://api.openai.com/v1/chat/completions');
});

test('a local brain works without any OpenAI key; only pictures need one', async (t) => {
  const llm = await setup(t, { STEVE_BRAIN: 'local' });
  assert.equal(llm.getJobsConfig().provider, 'local');
  assert.equal(llm.getJobsConfig().apiKey, null);
  assert.equal(llm.getOpenAiConfig(), null);
});

test('the chat brain pin outlasts the Table button; "table" follows it (2026-12-20)', async (t) => {
  const llm = await setup(t, { STEVE_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' });
  llm.setChatBrain('local');
  assert.equal(llm.getChatConfig().provider, 'local', 'unpinned, chat follows the Table to Gemma');
  llm.pinChat('openai');
  assert.equal(llm.getChatConfig().provider, 'openai', 'pinned to OpenAI, a Gemma game leaves chat alone');
  llm.pinChat('local');
  llm.setChatBrain('openai');
  assert.equal(llm.getChatConfig().provider, 'local');
  llm.pinChat('table');
  assert.equal(llm.getChatConfig().provider, 'openai');
  const noKey = await setup(t, { STEVE_BRAIN: 'local' });
  noKey.pinChat('openai');
  assert.equal(noKey.getChatConfig().provider, 'local', 'an OpenAI pin without a key falls back instead of breaking chat');
});

test('the background jobs follow the chat brain choice unless STEVE_JOBS_BRAIN says otherwise (2026-12-20)', async (t) => {
  const llm = await setup(t, { STEVE_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' });
  llm.pinChat('local');
  assert.equal(llm.getJobsConfig().provider, 'local', 'pinned to Gemma, extraction runs on Gemma too');
  llm.pinChat('table');
  llm.setChatBrain('local');
  assert.equal(llm.getJobsConfig().provider, 'local', 'following the Table, the jobs follow it as well');
  const fixed = await setup(t, { STEVE_BRAIN: 'openai', STEVE_JOBS_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' });
  fixed.pinChat('local');
  assert.equal(fixed.getJobsConfig().provider, 'openai', 'an explicit STEVE_JOBS_BRAIN still wins');
});
