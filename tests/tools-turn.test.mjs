/**
 * The tool path wired into the live turn (server/turn.mjs), behind STEVE_TOOLS.
 * Faked model in a temp workspace, so it never touches real data or spends money.
 * Proves pass 1 announces and emits a Magic tool nomination, the gate authorizes,
 * rules_lookup runs in the gap, and pass 2 speaks about what came back.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function makeTempWorkspace() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-tools-turn-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

const APPRAISAL = JSON.stringify({ reaction: 'curiosity', secondary_reaction: 'excitement', intensity: 3, situation: 'A rules question', keywords: ['ward'] });

function installMock(t, { pass1, pass2 }) {
  const seen = { followup: 0, pass1: 0 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const system = (body.messages ?? body.input)?.[0]?.content ?? '';
    if (system.startsWith('Appraise how Steve')) {
      return Response.json({ choices: [{ message: { content: APPRAISAL }, finish_reason: 'stop' }], usage: { total_tokens: 100 } });
    }
    if (String(url).endsWith('/v1/chat/completions')) {
      const isFollowup = body.messages.some((m) => m.role === 'system' && /came back from the tool/.test(m.content));
      if (isFollowup) {
        seen.followup++;
        return Response.json({ choices: [{ message: { content: JSON.stringify(pass2) }, finish_reason: 'stop' }] });
      }
      seen.pass1++;
      return Response.json({ choices: [{ message: { content: JSON.stringify(pass1) }, finish_reason: 'stop' }] });
    }
    throw new Error(`unexpected fetch: ${url} — ${system.slice(0, 40)}`);
  });
  return seen;
}

test('STEVE_TOOLS on: Steve announces, rules_lookup runs in the gap, and pass 2 speaks the result', async (t) => {
  const prevKey = process.env.STEVE_OPENAI_API_KEY;
  const prevTools = process.env.STEVE_TOOLS;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  process.env.STEVE_TOOLS = 'on';
  const root = makeTempWorkspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const { initAffect } = await load('affect');
  const { runGovernedTurn } = await load('turn');
  t.after(() => {
    if (prevKey === undefined) delete process.env.STEVE_OPENAI_API_KEY; else process.env.STEVE_OPENAI_API_KEY = prevKey;
    if (prevTools === undefined) delete process.env.STEVE_TOOLS; else process.env.STEVE_TOOLS = prevTools;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  initAffect();

  const pass1 = { response: 'one sec, checking the comprehensive rules on ward.', pose: 'thinking',
    tool: 'NOMINATE what=rules verb=rules_lookup args=query:ward' };
  const pass2 = { response: 'Ward counters a spell or ability unless you pay the ward cost.', pose: 'happy' };
  const seen = installMock(t, { pass1, pass2 });

  const progress = [];
  const turn = await runGovernedTurn({ message: 'how does ward work?', thinking: false,
    onProgress: (e) => progress.push(e) });

  assert.equal(turn.ok, true);
  assert.equal(turn.response, pass2.response);
  assert.deepEqual(seen, { pass1: 1, followup: 1 });
  const spoken = progress.filter((e) => e.type === 'dialogue').map((e) => e.text);
  assert.ok(spoken.some((text) => /ward/.test(text)), 'the announce was streamed');
  assert.equal(progress.filter((e) => e.type === 'dialogue').at(-1).text, pass2.response);

  const events = memory.getDb().prepare('SELECT kind, data_json FROM behavior_events WHERE turn_id = ? ORDER BY id').all(turn.traceId);
  const toolEvent = events.find((e) => e.kind === 'tool');
  assert.ok(toolEvent, 'a tool event was recorded');
  const data = JSON.parse(toolEvent.data_json);
  assert.equal(data.decision, 'ACCEPT');
  assert.equal(data.fetched.source, 'rules');

  const { listToolReceipts } = await load('behavior');
  const receipts = listToolReceipts(5);
  assert.ok(receipts.length >= 1);
  assert.equal(receipts[0].decision, 'ACCEPT');
  assert.ok(/rules_lookup/.test(receipts[0].nomination));
  assert.equal(typeof receipts[0].number, 'number');
});

test('STEVE_TOOLS off: a tool field in the reply is ignored — no tool run, no second pass', async (t) => {
  const prevKey = process.env.STEVE_OPENAI_API_KEY;
  const prevTools = process.env.STEVE_TOOLS;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  process.env.STEVE_TOOLS = 'off';
  const root = makeTempWorkspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const { initAffect } = await load('affect');
  const { runGovernedTurn } = await load('turn');
  t.after(() => {
    if (prevKey === undefined) delete process.env.STEVE_OPENAI_API_KEY; else process.env.STEVE_OPENAI_API_KEY = prevKey;
    if (prevTools === undefined) delete process.env.STEVE_TOOLS; else process.env.STEVE_TOOLS = prevTools;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  initAffect();

  const pass1 = { response: 'Ward counters unless you pay.', pose: 'thinking',
    tool: 'NOMINATE what=rules verb=rules_lookup args=query:ward' };
  const seen = installMock(t, { pass1, pass2: { response: 'unused', pose: 'neutral' } });

  const turn = await runGovernedTurn({ message: 'how does ward work?', thinking: false });
  assert.equal(turn.ok, true);
  assert.equal(turn.response, pass1.response, 'the first and only reply stands');
  assert.deepEqual(seen, { pass1: 1, followup: 0 }, 'no tool ran and no follow-up happened');
  const events = memory.getDb().prepare('SELECT kind FROM behavior_events WHERE turn_id = ? ORDER BY id').all(turn.traceId);
  assert.ok(!events.some((e) => e.kind === 'tool'), 'no tool event when the flag is off');
});
