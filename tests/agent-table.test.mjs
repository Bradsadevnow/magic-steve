// Agents at the table (2026-12-27): one answers as Steve through his own harness, another plays the chair across from
// him. What must hold: the agent gets the same messages a model gets, neither seat's view carries the other's hand, an
// answer reaches only the question it was written for, a finished or stopped game never leaves a call waiting, and
// Brad's own games and the other brains are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agentPilot, createAgentMailbox } from '../server/magic/agent-pilot.mjs';
import { pinCommanderPilot } from '../server/llm.mjs';
import { guestName } from '../server/magic/human-seat.mjs';
import { createCommanderRuns } from '../server/magic/commander-runs.mjs';
import { createWorkshop, workshopDeckFile, workshopRef } from '../server/magic/workshop.mjs';
import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { STEVEN_PORT } from '../server/magic/launch.mjs';
import { ending, guestReply, guestText, howTo, steveText } from '../tools/seat.mjs';

const until = async (check, what) => {
  for (let i = 0; i < 400; i++) { const v = check(); if (v) return v; await new Promise(r => setTimeout(r, 10)); }
  assert.fail(`never happened: ${what}`);
};

test('the mailbox answers the question it was asked, in order, and lets go when the game ends', async () => {
  const box = createAgentMailbox({ now: () => 5 });
  assert.equal(box.pending(), null);
  const first = box.ask({ messages: [{ role: 'user', content: 'a' }], phase: 'planning' });
  const second = box.ask({ messages: [{ role: 'user', content: 'b' }] });
  assert.deepEqual(box.pending(), { id: 1, phase: 'planner', messages: [{ role: 'user', content: 'a' }], asked_at: 5 });
  assert.throws(() => box.answer(1, '  '), /empty/);
  box.answer(1, '{"ops":[]}');
  assert.equal((await first).content, '{"ops":[]}');
  assert.throws(() => box.answer(1, 'again'), /no longer waiting/);
  assert.equal(box.pending().phase, 'executor');
  box.cancel('The game is over.');
  await assert.rejects(second, /over/);
  await assert.rejects(box.ask({ messages: [] }), /over/, 'a retry after the end is refused at once');
});

test('the agent is a brain of its own, pinned by name and only when asked for', async () => {
  const pilot = await pinCommanderPilot('agent', 'claude-opus-5-6');
  assert.deepEqual([pilot.provider, pilot.model, pilot.endpoint, pilot.thinking], ['agent', 'claude-opus-5-6', null, false]);
  await assert.rejects(pinCommanderPilot('agent', 'claude', 'low'), /local model/);
  assert.throws(() => agentPilot('<b>'), /Name the agent/);
});

test('guest names fit XMage and never collide with Steve', () => {
  assert.equal(guestName(undefined), 'Brad');
  assert.equal(guestName('Codex'), 'Codex');
  for (const bad of ['Steve', 'steven', 'a', 'Codex 5', 'x'.repeat(15)]) assert.throws(() => guestName(bad));
});

const cards = [
  { name: 'Token Boss', commander: true, identity: 'R', type: 'Legendary Creature', text: 'Create a token.' },
  { name: 'Mountain', identity: 'R', type: 'Basic Land', text: '' },
].map(card => ({ legal: ['commander'], xmage: true, cost: '', mv: 0, keywords: [], tags: [], ...card }));
const catalog = { cards, byName: new Map(cards.map(card => [card.name.toLowerCase(), card])) };
const printings = new Map(cards.map((card, index) => [card.name.toLowerCase(), { name: card.name, set: 'FIX', number: index + 1 }]));

async function table(t, runtime = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-table-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const home = createWorkshop({ db: () => db, callModel: async () => ({ content: '{}' }), load: () => catalog, directory: () => dir });
  const draft = home.create('Red Workshop');
  const brewed = home.change(draft.id, { generation: draft.generation, edits: [{ action: 'commander', name: 'Token Boss' }, { action: 'add', name: 'Mountain', count: 99 }] });
  const saved = await home.save(brewed.id, { generation: brewed.generation });
  const board = (me, them, secret) => [
    { name: me, is_you: true, is_active: true, life: 40, library_size: 90, hand_size: 2, hand: [{ id: 'p8', name: 'Mountain', is_land: true }, { id: 'h1', name: secret }], battlefield: [] },
    { name: them, life: 40, library_size: 90, hand_size: 2, battlefield: [] }];
  const window = (me, them, secret) => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play', context: `T1 Precombat Main/Precombat Main (${me})`,
    choices: [{ id: 'p8', index: 0, name: 'Mountain', action: 'land' }], board: board(me, them, secret) });
  let steveMoved = false, guestMoved = false, release;
  const guestDone = new Promise(r => { release = r; });
  const sent = { steve: [], guest: [] };
  const steve = { async call(name, args) {
    if (name === 'pass_priority') { if (steveMoved) { await guestDone; return { game_over: true }; } return window('Steve', 'Codex', 'STEVE SECRET'); }
    if (name === 'choose_action') { sent.steve.push(args); steveMoved = true; await guestDone; return { game_over: true }; }
    if (name === 'get_game_history') return { history: 'Turn 1 (Steve):\n    - Steve played Mountain', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: 'Codex has lost the game. Steve has won the game', cursor: 1 };
    return {};
  } };
  const guest = { async call(name, args) {
    if (name === 'get_action_choices') return steveMoved && !guestMoved ? window('Codex', 'Steve', 'GUEST SECRET') : { action_pending: false };
    if (name === 'choose_action') { sent.guest.push(args); guestMoved = true; release(); return { success: true, game_over: true }; }
    if (name === 'get_game_state') return { available: true, snapshot_id: 1, turn: 1, phase: 'Precombat Main', step: 'Precombat Main', active_player: 'Codex', players: board('Codex', 'Steve', 'GUEST SECRET'), stack: [], combat: [] };
    return {};
  } };
  const opened = [];
  const magic = createMagicRuntime({ dir, prepareWorkshopDeck: (item, folder) => workshopDeckFile(item, folder, printings),
    openPair: async o => { opened.push(o); return { url: 'http://localhost:19000/mcp', stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, terminalFile: null, close: async () => {}, endMatch: async () => release() }; },
    bridgeFactory: url => url.includes(String(STEVEN_PORT)) ? guest : steve,
    callModel: async () => assert.fail('the server’s own model must not be asked'), fileGame: async () => {}, ...runtime });
  const ref = workshopRef(saved.id, 1);
  const runs = createCommanderRuns({ magic, workshop: home, directory: () => dir, pinPilot: pinCommanderPilot, snapshotKnowledge: () => [],
    prepare: (deck, folder) => workshopDeckFile(deck, folder, printings), readDeckMemory: () => ({ revision: 0 }), getRecallConfig: () => null });
  const input = { format: 'commander', steve: ref, opponent: ref, opponent_pilot: 'brad', opponent_name: 'Codex', provider: 'agent', model: 'claude-opus-5-6', run: 'benchmark', shared: false, deck_memory: 'empty', rules: false };
  return { dir, magic, runs, input, opened, sent };
}

test('a whole game with an agent in each chair', async t => {
  const g = await table(t);
  await assert.rejects(g.runs.deal({ ...g.input, opponent_pilot: 'xmage' }), /single duel/);
  await g.runs.deal(g.input);
  const { across } = g.magic;
  let moved = null;
  // Planner questions may come first; each gets an empty plan, as a model could give.
  while (!moved) {
    const ask = await until(() => across.brain().ask, 'a question for Steve');
    assert.equal(ask.messages[0].role, 'system');
    assert.ok(!JSON.stringify(ask.messages).includes('GUEST SECRET'), 'Steve never sees the other hand');
    if (ask.phase === 'planner') across.think(ask.id, '{"ops":[]}');
    else { moved = ask; assert.ok(JSON.stringify(ask.messages).includes('STEVE SECRET')); across.think(ask.id, '{"choice":"p8","why":"Land drop"}'); }
  }
  const prompt = await until(() => across.snapshot().seat.prompt, 'the guest’s turn');
  const view = JSON.stringify(across.snapshot());
  assert.ok(!view.includes('STEVE SECRET') && view.includes('GUEST SECRET'), 'the guest sees only its own hand');
  const text = guestText(across.snapshot().seat, {});
  assert.match(text, /YOU \(Codex\): 40 life/);
  assert.match(text, /\[p8\] Mountain/);
  assert.ok(!text.includes('STEVE SECRET'));
  across.act(prompt.id, guestReply(['play', 'p8']));
  await g.magic.current().done;
  const end = across.brain().game;
  assert.equal(end.status, 'finished', end.error);
  assert.equal(ending(end), `GAME OVER: Steve won (${end.result.end_reason}). Game ${end.id}.`);
  assert.equal(g.opened[0].guest, 'Codex');
  assert.equal(g.sent.steve[0].choice, 'p8');
  const meta = JSON.parse(fs.readFileSync(path.join(g.dir, end.id, 'meta.json'), 'utf8'));
  assert.deepEqual([meta.provider, meta.model, meta.opponent, meta.opponent_name], ['agent', 'claude-opus-5-6', 'brad', 'Codex']);
});

test('an agent that never answers: our own clock ends the game and names the quiet seat', async t => {
  const g = await table(t, { agentQuietMs: 150 });
  await g.runs.deal(g.input);
  await until(() => g.magic.across.brain().ask, 'a question for Steve');
  await g.magic.current().done;
  assert.equal(g.magic.current().busy, false);
  assert.equal(g.magic.across.brain().game.quiet, 'steve');
  assert.match(ending(g.magic.across.brain().game), /GAME VOID: Steve went quiet/);
});

test('stopping while the agent is thinking as Steve ends the game', async t => {
  const g = await table(t);
  await g.runs.deal(g.input);
  const ask = await until(() => g.magic.across.brain().ask, 'a question for Steve');
  g.magic.stop();
  await g.magic.current().done;
  assert.equal(g.magic.current().busy, false);
  assert.throws(() => g.magic.across.think(ask.id, '{"choice":"p8"}'), /no longer waiting/);
});

test('the script: Steve’s prompt is whole the first time, and repeated parts are named', () => {
  const memory = {}, ask = { id: 1, phase: 'executor', messages: [{ role: 'system', content: 'RULES' }, { role: 'user', content: 'Turn 1' }] };
  assert.match(steveText(ask, memory), /RULES[\s\S]*Turn 1/);
  const next = steveText({ ...ask, id: 2, messages: [ask.messages[0], { role: 'user', content: 'Turn 2' }] }, memory);
  assert.ok(!next.includes('RULES') && next.includes('Turn 2') && next.includes('shown before'));
});

test('the script: every kind of guest answer, and how it is asked for', () => {
  assert.deepEqual(guestReply(['play', 'p9'], { mana: 'p1,p2' }), { choice: 'p9', mana_plan: 'p1,p2' });
  assert.deepEqual(guestReply(['endturn']), { choice: 'no', end_turn: true });
  assert.deepEqual(guestReply(['attack', 'p1,p2']), { attackers: 'p1,p2' });
  assert.deepEqual(guestReply(['block', 'p3:p1']), { blockers: 'p3:p1' });
  assert.deepEqual(guestReply(['amounts', '1,2']), { amounts: [1, 2] });
  assert.deepEqual(guestReply(['text', 'Dryad', 'Arbor']), { text: 'Dryad Arbor' });
  assert.throws(() => guestReply(['play']), /needs a value/);
  assert.throws(() => guestReply(['yolo']), /don't know/);
  assert.match(howTo({ why: 'main', action_type: 'GAME_SELECT', choices: [{}] }), /endturn/);
  assert.match(howTo({ why: 'question', action_type: 'GAME_ASK' }), /yes/);
});

test('the script: the log only shows what is new, and card text once', () => {
  const memory = {}, card = { id: 'p1', name: 'Kird Ape', rules: ['Gets +1/+2 with a Forest.'], power: 1, toughness: 1 };
  const seat = { name: 'Codex', turn: 1, step: 'Main', active: 'Codex', log: 'Turn 1: Codex played Forest\n', board: [{ name: 'Codex', is_you: true, life: 20, hand: [], battlefield: [card] }], prompt: null };
  assert.match(guestText(seat, memory), /played Forest[\s\S]*Gets \+1\/\+2/);
  const second = guestText({ ...seat, log: `${seat.log}Turn 2: Steve played Island\n` }, memory);
  assert.ok(!second.includes('played Forest') && second.includes('played Island') && !second.includes('Gets +1/+2'));
});

test('the script answers over HTTP from a sandbox that keeps no temp files, and never a newer question', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-seat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const got = [];
  let id = 1;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; }).on('end', () => {
      if (req.method === 'POST') { got.push(JSON.parse(body)); id++; }
      res.end(JSON.stringify({ ok: true, play: { game: { id: 'g1', status: 'running' }, seat: { name: 'Codex', board: [], prompt: { id, why: 'question', action_type: 'GAME_TARGET', message: 'Who starts?', required: true, choices: [{ id: 'p1', name: 'Codex' }] } } } }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  let n = 0;
  const run = (cwd, ...words) => new Promise(resolve => {
    const temp = path.join(dir, `temp${n++}`);   // a new, empty temp folder every time, as Codex has
    fs.mkdirSync(temp);
    execFile(process.execPath, [path.resolve('tools/seat.mjs'), 'guest', ...words, '--port', String(server.address().port), '--wait', '1'],
      { cwd, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp } }, (_, out, err) => resolve(out + err));
  });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  assert.match(await run(work), /QUESTION 1:[\s\S]*--q 1/);
  assert.match(await run(work, 'play', 'p1'), /QUESTION 2:/, 'remembered in its own folder');
  const forgetful = path.join(dir, 'other');
  fs.mkdirSync(forgetful);
  assert.match(await run(forgetful, 'play', 'p1'), /add --q/, 'nothing remembered: it has to say which question');
  assert.match(await run(forgetful, 'play', 'p1', '--q', '1'), /newer question/);
  assert.match(await run(forgetful, 'play', 'p1', '--q', '2'), /QUESTION 3:/);
  assert.deepEqual(got, [{ id: 1, reply: { choice: 'p1' } }, { id: 2, reply: { choice: 'p1' } }]);
});

test('table talk stays out of Steve’s prompts and does not stop the clock on a quiet seat', async t => {
  const g = await table(t, { agentQuietMs: 400 });
  await g.runs.startMatch({ ...g.input, best_of: 1 });
  g.runs.checkIn({ seat: 'steve', ready: true });
  g.runs.checkIn({ seat: 'guest', ready: true });
  const ask = await until(() => g.magic.across.brain().ask, 'a question for Steve');
  g.runs.say({ seat: 'guest', text: 'BLUFFING ABOUT A COUNTERSPELL' });
  assert.equal(g.magic.across.brain().ask.id, ask.id, 'his question is still the open one');
  g.magic.across.think(ask.id, ask.phase === 'planner' ? '{"ops":[]}' : 'not json');
  const next = await until(() => { const q = g.magic.across.brain().ask; return q && q.id !== ask.id ? q : null; }, 'his next question');
  assert.ok(!JSON.stringify(next.messages).includes('BLUFFING'), 'the harness prompt never carries it');
  const talking = setInterval(() => g.runs.say({ seat: 'steve', text: 'thinking…' }), 40);
  await g.magic.current().done;
  clearInterval(talking);
  assert.equal(g.magic.across.brain().game.quiet, 'steve', 'talking while not answering is still quiet');
  assert.ok(g.runs.matchView().talk.length > 3);
  g.runs.stop();
});

test('nobody can talk to a Steve who has his own brain', async t => {
  const g = await table(t);
  await g.runs.startMatch({ ...g.input, provider: 'local', model: undefined, best_of: 1 }).catch(() => null);
  assert.equal(g.runs.matchView().talk, null);
  assert.throws(() => g.runs.say({ seat: 'guest', text: 'hi' }), /own brain|no match/);
  if (g.runs.busy()) g.runs.stop();
});
