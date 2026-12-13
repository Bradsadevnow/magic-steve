import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const scene = n => ({ image: `Carol guarding a pudding ledger, scene ${n}.`, lines: `Scene ${n}. It got weird.`, reaction: 'surging', intensity: 3, cues: [] });

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-daydream-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  for (const dir of ['content/starters', 'content/debate']) fs.cpSync(path.join(repo, dir), path.join(root, dir), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  memory.initMemoryStore();
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { memory, daydream: await load('daydream'), shows: await load('dream-show'), imagination: await load('imagination'), dreams: await load('dream-preview') };
}

test('a black card takes the white card in its blank', async (t) => {
  const { daydream } = await setup(t);
  assert.equal(daydream.fillCard('Breaking: local man arrested for _____', 'Thirty-two greasy apology triangles.'),
    'Breaking: local man arrested for Thirty-two greasy apology triangles');
  assert.equal(daydream.fillCard('No blank here:', 'a goose'), 'No blank here: a goose');
  const dealt = daydream.dealDaydream({ pack: 'uw' });
  assert.match(dealt.prompt.text, /_____/);
  assert.equal(dealt.hand.length, 6);
  assert.equal(dealt.remaining, 9, 'the Unicorn Warehouse pack has ten single-blank prompts');
  const redrawn = daydream.redrawDaydreamHand();
  assert.equal(redrawn.prompt.text, dealt.prompt.text, 'a redraw keeps the black card');
  assert.equal(redrawn.hand.filter(card => dealt.hand.some(old => old.text === card.text)).length, 0, 'and deals new white cards');
});

test('playing a card writes a daydream cast from the world, then makes its show', async (t) => {
  const { memory, daydream, shows, imagination, dreams } = await setup(t);
  const db = memory.getDb();
  imagination.ensureImaginationTables(db);
  const carol = Number(db.prepare("INSERT INTO imagination_nodes (name, type, details, created_at) VALUES ('Carol from Payroll', 'character', 'Guards the ledger.', ?)")
    .run(new Date().toISOString()).lastInsertRowid);
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/images/')) return Response.json({ data: [{ b64_json: Buffer.from('png').toString('base64') }] });
    const body = JSON.parse(options.body);
    asked.push(body.messages);
    const daydreaming = /daydream/i.test(body.messages[0].content) && !/scenes/i.test(body.messages[0].content);
    const content = JSON.stringify(daydreaming
      ? { title: 'The Ledger Heist', dream: 'Carol from Payroll caught me smuggling apology triangles.', motifs: ['ledger'] }
      : { palette: 'candy pink', scenes: [scene(1), scene(2), scene(3), scene(4)] });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  assert.throws(() => daydream.playDaydream('anything'), /Draw a black card first/);
  daydream.dealDaydream({ pack: 'uw' });
  const started = daydream.playDaydream('Carol from Payroll’s plastic cutlery sword');
  assert.equal(started.status.step, 'writing');
  assert.throws(() => daydream.playDaydream('again'), /still daydreaming/);
  await started.done;
  for (let i = 0; i < 120 && shows.getShowConsole().making; i++) await tick();

  const { status } = daydream.getDaydream();
  assert.equal(status.title, 'The Ledger Heist');
  assert.match(status.filled, /plastic cutlery sword/);
  const sent = JSON.parse(asked[0][1].content);
  assert.equal(sent.card, status.filled, 'Steve gets the filled-in card');
  assert.match(sent.imagination, /Carol from Payroll/, 'and pieces of his world to cast');
  const [listed] = dreams.getDreamConsole().dreams;
  assert.equal(listed.daydream, true, 'the daydream joins the dream library');
  assert.equal(listed.card, status.filled, 'and keeps the card it came from');
  assert.deepEqual(db.prepare('SELECT node_id FROM imagination_dream_nodes WHERE dream_id = ?').all(status.dreamId).map(r => r.node_id), [carol],
    'the pieces it names are its cast');
  const show = shows.getShowConsole().shows.find(item => item.dreamId === status.dreamId);
  assert.equal(show.trigger, 'daydream');
  assert.equal(show.scenes.length, 4);
  assert.ok(fs.existsSync(imagination.anchorImagePath(carol)), 'its cast gets an anchor on the way');
  assert.equal(status.showId, show.id);
});

test('a daydream’s cast is every world piece it names: place, characters and props', async (t) => {
  const { memory, daydream, imagination } = await setup(t);
  const db = memory.getDb();
  imagination.ensureImaginationTables(db);
  const now = new Date().toISOString();
  const add = (name, type, aliases = []) => db.prepare('INSERT INTO imagination_nodes (name, type, details, aliases_json, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, type, '', JSON.stringify(aliases), now);
  add('Blade of Fiscal Responsibility', 'artifact');
  add('Gerald, Lord of the Quarterly Review', 'character');
  add('Horn & Fries', 'place');
  add('Keeper', 'character');
  add('Craig', 'character', ['Craigbot']);
  add('Unicorn Warehouse Market', 'place');
  const text = 'At Horn & Fries, GERALD, LORD OF THE QUARTERLY REVIEW raised the blade of fiscal responsibility. The keeper of the fryer shrugged. Craigbot beeped.';
  assert.deepEqual(daydream.daydreamCast(text, ['Unicorn Warehouse Market', 'Not In The World'], db).map(node => node.name),
    ['Horn & Fries', 'Unicorn Warehouse Market', 'Gerald, Lord of the Quarterly Review', 'Craig', 'Blade of Fiscal Responsibility'],
    'names in any case, aliases, and listed names count; a one-word name only as written, so “the keeper” is not Keeper');
});
