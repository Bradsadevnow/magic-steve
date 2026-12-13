import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function makeTempWorkspace() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-dream-show-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.cpSync(path.join(repo, 'content/starters'), path.join(root, 'content/starters'), { recursive: true });
  fs.cpSync(path.join(repo, 'content/debate'), path.join(root, 'content/debate'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const PNG = Buffer.from('fake-png-bytes');
const isImage = url => String(url).includes('/images/generations');
const picture = () => Response.json({ data: [{ b64_json: PNG.toString('base64') }] });
const scene = (n, extra = {}) => ({
  image: `A glowing jellyfish lantern drifting over a sleepy town, scene ${n}.`,
  lines: `Okay so scene ${n} starts here. Then it gets weird, right? And it ends.`,
  reaction: 'surging', intensity: 3,
  ...extra,
});

async function setup(t) {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  memory.initMemoryStore();
  const shows = await load('dream-show');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, memory, shows };
}

test('a storybook keeps four pages and governs every page’s feeling like a chat turn', async (t) => {
  const { shows } = await setup(t);
  const script = shows.validateScript({ palette: 'moonlit lilac', scenes: [
    scene(1, { cues: [{ id: 'eyes_glance_left', sentence: 1 }] }),
    scene(2, { reaction: 'furious', intensity: 12, lines: 'Hi [laughing] there. [sigh] Again.' }),
    scene(3), scene(4, { intensity: 0 }),
  ] });
  assert.equal(script.scenes.length, 4);
  const [first, second, third, fourth] = script.scenes;
  assert.equal(first.cues, undefined, 'a leftover gesture list is not kept');
  assert.equal(second.reaction, 'neutral');
  assert.equal(second.intensity, 5);
  assert.equal(second.lines, 'Hi there. Again.', 'voice tags never reach the page');
  assert.equal(third.reaction, 'surging');
  assert.equal(third.imageStatus, 'pending');
  assert.equal(fourth.intensity, 1);
  assert.throws(() => shows.validateScript({ scenes: [scene(1), scene(2), scene(3)] }), /exactly 4 scenes/);
  assert.throws(() => shows.validateScript({ scenes: [scene(1), scene(2), scene(3), scene(4, { lines: '[sigh]' })] }), /without lines/);
});

test('a consolidation dream gets a storybook made in the background: the story, then its pictures', async (t) => {
  const { memory, shows } = await setup(t);
  let request;
  const imageRequests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (isImage(url)) {
      imageRequests.push(JSON.parse(options.body));
      return picture();
    }
    request = JSON.parse(options.body);
    assert.ok(request.messages.some(message => /json/i.test(message.content)));
    const content = JSON.stringify({ palette: 'candy pink starlight', scenes: [scene(1), scene(2), scene(3), scene(4)] });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  const dream = memory.recordDream({ title: 'The Pudding Boat', summary: 'I sailed a pudding boat.', motifs: ['pudding'], consolidationRunId: 1 });
  assert.equal(shows.queueShowForDream(dream.id), true);
  assert.equal(shows.getShowConsole().making.dreamId, dream.id);
  assert.throws(() => shows.startShow(dream.id), /still making a show/);
  for (let i = 0; i < 80 && shows.getShowConsole().making; i++) await tick();

  const { shows: [show], making } = shows.getShowConsole();
  assert.equal(making, null);
  assert.equal(show.status, 'ready');
  assert.equal(show.trigger, 'consolidation');
  assert.match(request.messages[0].content, /storybook/, 'Steve is asked for a storybook');
  assert.doesNotMatch(request.messages[0].content, /eyes_glance_left|cues/, 'and not for a performance');
  assert.match(request.messages[1].content, /pudding boat/);
  assert.equal(show.scenes.length, 4);
  assert.equal(imageRequests.length, 8, 'both shots are painted for every scene');
  assert.ok(imageRequests.every(body => body.model === shows.DREAM_IMAGE_MODEL && body.size === '1536x1024'));
  assert.ok(imageRequests.every(body => body.prompt.startsWith(shows.HOUSE_STYLE) && body.prompt.includes('candy pink starlight')));
  for (const item of show.scenes) {
    const shots = imageRequests.filter(body => body.prompt.includes(`scene ${item.n}.`));
    assert.equal(shots.length, 2);
    assert.match(shots[0].prompt, /wide establishing shot/);
    assert.match(shots[1].prompt, /close-up/);
    assert.equal(item.imageStatus, 'ready');
    assert.equal(item.detailShot.imageStatus, 'ready');
    assert.deepEqual(fs.readFileSync(shows.scenePicturePath(show.id, item.n)), PNG);
    assert.deepEqual(fs.readFileSync(shows.scenePicturePath(show.id, item.n, 'detail')), PNG);
    assert.equal(item.hasVoice, undefined, 'nothing is recorded');
  }

  shows.deleteShow(show.id);
  assert.equal(shows.getShowConsole().shows.length, 0);
  assert.equal(fs.existsSync(path.dirname(shows.scenePicturePath(show.id, 1))), false);
  assert.ok(memory.getDb().prepare('SELECT 1 FROM dreams WHERE id = ?').get(dream.id), 'deleting a show keeps its dream');
});

test('a show paints anchors for the world pieces it uses first, then paints its scenes with them', async (t) => {
  const { root, memory, shows } = await setup(t);
  const imagination = await import(pathToFileURL(path.join(root, 'server', 'imagination.mjs')).href);
  const db = memory.getDb();
  imagination.ensureImaginationTables(db);
  const now = new Date().toISOString();
  const add = (name, type) => Number(db.prepare('INSERT INTO imagination_nodes (name, type, details, created_at) VALUES (?, ?, ?, ?)')
    .run(name, type, `${name} details`, now).lastInsertRowid);
  const lantern = add('Jellyfish Lantern', 'artifact');   // named in every scene picture
  const captain = add('Pudding Captain', 'character');    // touched by the dream, never named
  const stranger = add('Faraway Mall', 'place');          // nothing to do with this dream
  const dream = memory.recordDream({ title: 'The Pudding Boat', summary: 'I sailed a pudding boat.', motifs: ['pudding'], consolidationRunId: 1 });
  db.prepare('INSERT INTO imagination_dream_nodes (dream_id, node_id, created_at) VALUES (?, ?, ?)').run(dream.id, captain, now);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/images/')) {
      calls.push({ url: String(url), refs: options.body instanceof FormData ? options.body.getAll('image[]').length : 0 });
      return picture();
    }
    const content = JSON.stringify({ palette: 'candy pink starlight', scenes: [scene(1), scene(2), scene(3), scene(4)] });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  shows.queueShowForDream(dream.id);
  for (let i = 0; i < 120 && shows.getShowConsole().making; i++) await tick();
  const [show] = shows.getShowConsole().shows;
  assert.equal(show.status, 'ready');
  const anchorPath = id => imagination.anchorImagePath(id);
  assert.ok(fs.existsSync(anchorPath(lantern)) && fs.existsSync(anchorPath(captain)), 'the pieces the show uses get anchors');
  assert.equal(fs.existsSync(anchorPath(stranger)), false, 'pieces the show never uses stay unpainted');
  assert.deepEqual(calls.slice(0, 2).map(call => call.url.endsWith('/generations')), [true, true], 'anchors are painted first');
  const scenesCalls = calls.slice(2);
  assert.equal(scenesCalls.length, 8);
  assert.ok(scenesCalls.every(call => call.url.endsWith('/edits') && call.refs === 2), 'every scene is painted with both new anchors');
  assert.deepEqual(shows.missingShowAnchors(dream.id, show), [], 'a later show reuses them instead of painting again');
  fs.rmSync(anchorPath(lantern));
  fs.rmSync(anchorPath(captain));
  assert.deepEqual(shows.missingShowAnchors(dream.id, show, { max: 1 }).map(piece => piece.name), ['Jellyfish Lantern'],
    'named pieces come first, and a show paints at most its cap');
});

test('a refused picture gets one gentler rewrite, then a soft card; a picture can be painted again on its own', async (t) => {
  const { memory, shows } = await setup(t);
  const prompts = [];
  let failCloseUp = false;
  const refuse = () => Response.json({ error: { code: 'moderation_blocked', message: 'Rejected by the safety system.' } }, { status: 400 });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    if (isImage(url)) {
      prompts.push(body.prompt);
      if (failCloseUp && body.prompt.includes('scene 1.') && body.prompt.includes('close-up')) {
        return Response.json({ error: { message: 'Server overloaded' } }, { status: 500 });
      }
      if (body.prompt.includes('scene 2') || body.prompt.includes('SCARY')) return refuse();
      if (body.prompt.includes('scene 4')) return Response.json({ error: { message: 'Server overloaded' } }, { status: 500 });
      return picture();
    }
    const system = body.messages[0].content;
    if (system.includes('declined to draw')) {
      const { image } = JSON.parse(body.messages[1].content);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ image: image.includes('scene 2')
        ? 'A gentle bunny lantern over a sleepy town, retold kindly.' : 'Still SCARY.' }) }, finish_reason: 'stop' }] });
    }
    const content = JSON.stringify({ palette: 'peach', scenes: [scene(1), scene(2), scene(3, { image: 'Something SCARY on the roof.' }), scene(4)] });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  const dream = memory.recordDream({ title: 'Peach', summary: 'A peach dream.' });
  await shows.startShow(dream.id).done;
  let [show] = shows.getShowConsole().shows;
  assert.equal(show.status, 'ready', 'missing pictures never stop the storybook from being readable');
  assert.deepEqual(show.scenes.map(scene => scene.imageStatus), ['ready', 'ready', 'fallback', 'failed']);
  assert.equal(show.scenes[1].image, 'A gentle bunny lantern over a sleepy town, retold kindly.', 'the gentler scene is kept');
  assert.match(show.scenes[3].imageError, /Server overloaded/);
  assert.equal(fs.existsSync(shows.scenePicturePath(show.id, 3)), false);

  const before = prompts.length;
  await shows.startPainting(show.id, 1).done;
  assert.equal(prompts.length, before + 1, 'redoing the wide shot paints only that shot');
  const wideBefore = shows.getShow(show.id).scenes[0].paintedAt;
  failCloseUp = true;
  await shows.startPainting(show.id, 1, 'detail').done;
  assert.equal(prompts.length, before + 2, 'redoing the close-up paints only that shot');
  assert.equal(shows.getShow(show.id).scenes[0].paintedAt, wideBefore);
  assert.equal(shows.getShow(show.id).scenes[0].detailShot.imageStatus, 'ready', 'failed repaint keeps the saved shot');
  assert.match(shows.getShow(show.id).scenes[0].detailShot.imageError, /Server overloaded/);
  assert.deepEqual(fs.readFileSync(shows.scenePicturePath(show.id, 1, 'detail')), PNG);
  const beforeRetry = prompts.length;
  await shows.startPainting(show.id).done;
  assert.equal(prompts.length - beforeRetry, 6, 'only the two declined and two failed shots are retried');
  assert.throws(() => shows.startPainting(show.id, 9), /scene was not found/);
});

