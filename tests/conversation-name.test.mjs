import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

test('Steve names the conversation, renames it, and the saved conversation keeps its latest name', async (t) => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-name-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.cpSync(path.join(repo, 'content'), path.join(root, 'content'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(root, 'data'));

  // The fake model names the conversation when the message asks it to.
  const prompts = [];
  const model = http.createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    if (req.url === '/v1/audio/speech') { res.writeHead(503); return res.end(); }
    prompts.push(body.messages[0].content);
    const text = body.messages.at(-1).content;
    const title = text.startsWith('name:') ? text.slice(5) : '';
    const content = JSON.stringify({ response: 'Sure thing.', title });
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
  });
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  fs.writeFileSync(path.join(root, 'data/llm_config.json'), JSON.stringify({ baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: 'mock', autoSleep: false }));
  // Its own range, away from the ports Windows hands out: the server also takes the port above this one, and test files run side by side.
  const port = 24000 + (process.pid % 1000) * 2;
  const app = spawn(process.execPath, [path.join(root, 'server/index.mjs')], { cwd: root, env: { ...process.env, STEVE_OPENAI_API_KEY: '', STEVE_VOICE_ENGINE: 'off', HOST: '127.0.0.1', PORT: String(port) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; app.stdout.on('data', b => { logs += b; }); app.stderr.on('data', b => { logs += b; });
  t.after(async () => { if (app.exitCode === null) { app.kill(); await once(app, 'exit').catch(() => {}); } model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200 && !logs.includes('server listening'); i++) await delay(25);
  assert.match(logs, /server listening/, logs);
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const chat = async message => {
    const reply = await (await post('/api/chat', { message, thinking: false })).json();
    assert.equal(reply.ok, true, `${reply.error}\n${logs}`);
    return reply;
  };

  const first = await chat('hello');
  assert.equal(first.conversationTitle, null);
  assert.equal(first.brain.conversationTitle, null);
  assert.match(prompts.at(-1), /This conversation has no name yet/);

  const named = await chat('name:“The Glass Ghost Ferry.”');
  assert.equal(named.renamed, true);
  assert.equal(named.brain.conversationTitle, 'The Glass Ghost Ferry');

  assert.equal((await chat('name:!!!')).renamed, false, 'a name with no words is ignored');
  const same = await chat('name:the glass ghost ferry');
  assert.equal(same.renamed, false, 'the same name again is not a rename');
  assert.match(prompts.at(-1), /This conversation is called "The Glass Ghost Ferry"/);

  const renamed = await chat('name:Tomato Court');
  assert.equal(renamed.renamed, true);
  assert.equal(renamed.brain.conversationTitle, 'Tomato Court');

  const saved = await (await post('/api/chat/clear', { disposition: 'saved_for_training' })).json();
  assert.equal(saved.ok, true);
  const { exchanges } = await (await fetch(base + '/api/memory/exchanges')).json();
  assert.equal(exchanges[0].name, 'Tomato Court', 'the saved conversation keeps his latest name');
  assert.equal((await (await fetch(base + '/api/brain')).json()).brain.conversationTitle, null, 'a cleared chat starts unnamed');
});
