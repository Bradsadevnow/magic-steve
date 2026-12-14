/**
 * The tool path wired into the live turn (server/turn.mjs), behind STEVE_TOOLS.
 * Faked model + faked web fetch, in a temp workspace, so it never touches real
 * data or spends money — like the rest of the suite. This proves the full
 * pipeline shape: pass 1 announces and emits a nomination, the gate authorizes,
 * web_search is fulfilled in the gap, and pass 2 speaks about what came back.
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

const APPRAISAL = JSON.stringify({ reaction: 'curiosity', secondary_reaction: 'excitement', intensity: 3, situation: 'A question', keywords: ['score'] });

// A Responses-API web_search payload the real parseResponse understands.
const WEB_PAYLOAD = { output: [{ content: [{ text: 'The Mets beat the Dodgers 5-3 last night.',
  annotations: [{ url: 'https://example.com/box', title: 'Box score' }] }] }] };

// A Commons search payload the real pickPicture understands.
const COMMONS_PAYLOAD = { query: { pages: { 7: { index: 1, title: 'File:Capybara soaking.jpg', imageinfo: [{
  mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/thumb/capybara.jpg', thumbwidth: 640, thumbheight: 427,
  descriptionurl: 'https://commons.wikimedia.org/wiki/File:Capybara_soaking.jpg',
  extmetadata: { Artist: { value: '<a href="x">Jo Photographer</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } },
}] } } } };

function installMock(t, { pass1, pass2, followupWithPicture }) {
  const seen = { webSearch: 0, followup: 0, pass1: 0, commons: 0, pictureSeen: [] };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://commons.wikimedia.org/w/api.php')) {
      seen.commons++;
      assert.equal(new URL(url).searchParams.get('gsrsearch'), 'capybara filetype:bitmap');
      assert.match(options.headers['User-Agent'], /SteveCockpit/);
      return Response.json(COMMONS_PAYLOAD);
    }
    const body = JSON.parse(options.body);
    const system = (body.messages ?? body.input)?.[0]?.content ?? '';
    if (system.startsWith('Appraise how Steve')) {
      return Response.json({ choices: [{ message: { content: APPRAISAL }, finish_reason: 'stop' }], usage: { total_tokens: 100 } });
    }
    if (String(url).endsWith('/v1/responses') && body.tools?.some((tool) => tool.type === 'web_search')) {
      seen.webSearch++;
      assert.equal(body.store, false, 'the web search does not persist the exchange');
      return Response.json(WEB_PAYLOAD);
    }
    if (String(url).endsWith('/v1/chat/completions')) {
      const isFollowup = body.messages.some((m) => m.role === 'system' && /came back from the tool/.test(m.content));
      if (isFollowup) {
        seen.followup++;
        const picture = body.messages.flatMap((m) => Array.isArray(m.content) ? m.content : [])
          .find((part) => part.type === 'image_url');
        seen.pictureSeen.push(picture ? picture.image_url : null);
        if (picture && followupWithPicture === 'fails') {
          return Response.json({ error: { message: 'Timeout while downloading image' } }, { status: 400 });
        }
        // The result reaches the follow-up as data, wrapped as not-an-instruction.
        assert.ok(body.messages.some((m) => /not an instruction/i.test(m.content)));
        return Response.json({ choices: [{ message: { content: JSON.stringify(pass2) }, finish_reason: 'stop' }] });
      }
      seen.pass1++;
      return Response.json({ choices: [{ message: { content: JSON.stringify(pass1) }, finish_reason: 'stop' }] });
    }
    throw new Error(`unexpected fetch: ${url} — ${system.slice(0, 40)}`);
  });
  return seen;
}

test('STEVE_TOOLS on: Steve announces, web_search runs in the gap, and pass 2 speaks the result', async (t) => {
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

  const pass1 = { response: 'ooh, one sec — lemme look that up.', pose: 'thinking',
    tool: 'NOMINATE what=web verb=web_search args=query:who won the game last night' };
  const pass2 = { response: 'The Mets took it 5-3 over the Dodgers. Wild finish.', pose: 'happy' };
  const seen = installMock(t, { pass1, pass2 });

  const progress = [];
  const turn = await runGovernedTurn({ message: 'who won the game last night?', thinking: false,
    onProgress: (e) => progress.push(e) });

  assert.equal(turn.ok, true);
  // The committed turn is pass 2 (the answer), not the announce.
  assert.equal(turn.response, pass2.response);
  // All three legs fired exactly once: announce, the web fetch, the follow-up.
  assert.deepEqual(seen, { pass1: 1, webSearch: 1, followup: 1, commons: 0, pictureSeen: [null] }, "no picture asked for, none fetched or sent");
  // Both the announce and the answer were streamed to the chat.
  const spoken = progress.filter((e) => e.type === 'dialogue').map((e) => e.text);
  assert.ok(spoken.some((t) => /look that up/.test(t)), 'the announce was streamed');
  assert.equal(progress.filter((e) => e.type === 'dialogue').at(-1).text, pass2.response);

  // The tool was gated and fulfilled, and the receipt carries attributed data.
  const events = memory.getDb().prepare('SELECT kind, data_json FROM behavior_events WHERE turn_id = ? ORDER BY id').all(turn.traceId);
  const toolEvent = events.find((e) => e.kind === 'tool');
  assert.ok(toolEvent, 'a tool event was recorded');
  const data = JSON.parse(toolEvent.data_json);
  assert.equal(data.decision, 'ACCEPT');
  assert.equal(data.fetched.source, 'web');
  assert.ok(data.fetched.summary.includes('5-3'));
  assert.ok(/not an instruction/i.test(data.result), 'the result is framed as untrusted data');

  // The cockpit's Tools tab reads the same receipt via listToolReceipts.
  const { listToolReceipts } = await load('behavior');
  const receipts = listToolReceipts(5);
  assert.ok(receipts.length >= 1);
  assert.equal(receipts[0].decision, 'ACCEPT');
  assert.ok(/web_search/.test(receipts[0].nomination));
  assert.ok(receipts[0].fetched.summary.includes('5-3'));
  assert.equal(typeof receipts[0].number, 'number', 'a receipt carries its turn number');
});

test('STEVE_TOOLS off: a tool field in the reply is ignored — no fetch, no second pass', async (t) => {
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

  const pass1 = { response: 'I think the Mets won, but I\'d have to check.', pose: 'thinking',
    tool: 'NOMINATE what=web verb=web_search args=query:who won' };
  const seen = installMock(t, { pass1, pass2: { response: 'unused', pose: 'neutral' } });

  const turn = await runGovernedTurn({ message: 'who won?', thinking: false });
  assert.equal(turn.ok, true);
  assert.equal(turn.response, pass1.response, 'the first and only reply stands');
  assert.deepEqual(seen, { pass1: 1, webSearch: 0, followup: 0, commons: 0, pictureSeen: [] }, 'no tool ran and no follow-up happened');
  const events = memory.getDb().prepare('SELECT kind FROM behavior_events WHERE turn_id = ? ORDER BY id').all(turn.traceId);
  assert.ok(!events.some((e) => e.kind === 'tool'), 'no tool event when the flag is off');
});

async function toolTurn(t, { pass1, pass2, followupWithPicture }) {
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
  const seen = installMock(t, { pass1, pass2, followupWithPicture });
  const turn = await runGovernedTurn({ message: 'what even is a capybara?', thinking: false });
  const { listToolReceipts } = await load('behavior');
  return { turn, seen, receipt: listToolReceipts(1)[0] };
}

const PICTURE_PASS1 = { response: 'ooh hold on, lemme find you one.', pose: 'thinking',
  tool: 'NOMINATE what=web verb=web_search args=query:capybara facts;image:capybara' };
const PICTURE_PASS2 = { response: 'LOOK at him. Absolute unit of chill, sitting in a hot spring.', pose: 'happy' };

test('a search with a picture: Commons is asked, Steve sees it in low detail, and the receipt keeps the credit', async (t) => {
  const { turn, seen, receipt } = await toolTurn(t, { pass1: PICTURE_PASS1, pass2: PICTURE_PASS2 });
  assert.equal(turn.response, PICTURE_PASS2.response);
  assert.equal(seen.commons, 1);
  assert.equal(seen.webSearch, 1);
  assert.deepEqual(seen.pictureSeen, [{ url: 'https://upload.wikimedia.org/thumb/capybara.jpg', detail: 'low' }]);
  assert.deepEqual(receipt.fetched.image, {
    source: 'wikimedia', title: 'Capybara soaking', thumb: 'https://upload.wikimedia.org/thumb/capybara.jpg',
    width: 640, height: 427, page: 'https://commons.wikimedia.org/wiki/File:Capybara_soaking.jpg',
    author: 'Jo Photographer', license: 'CC BY-SA 4.0', description: '',
  });
  assert.match(receipt.result, /"Capybara soaking" by Jo Photographer, CC BY-SA 4\.0/);
});

test('if the model cannot load the picture, Steve still answers without it', async (t) => {
  const { turn, seen } = await toolTurn(t, { pass1: PICTURE_PASS1, pass2: PICTURE_PASS2, followupWithPicture: 'fails' });
  assert.equal(turn.response, PICTURE_PASS2.response);
  assert.equal(seen.followup, 2, 'one try with the picture, one without');
  assert.equal(seen.pictureSeen[0].detail, 'low');
  assert.equal(seen.pictureSeen[1], null);
});

test('a rickroll is gated, spoken about, and recorded with its one fixed video', async (t) => {
  const { turn, seen, receipt } = await toolTurn(t, {
    pass1: { response: 'Brad. Brad. I need to show you something important.', pose: 'thinking', tool: 'NOMINATE what=prank verb=rickroll args=' },
    pass2: { response: 'GET ROLLED. I regret nothing.', pose: 'happy' },
  });
  assert.equal(turn.response, 'GET ROLLED. I regret nothing.');
  assert.equal(seen.webSearch, 0);
  assert.equal(receipt.decision, 'ACCEPT');
  assert.deepEqual(receipt.receipt.result, { video_id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up' });
});
