// Steve vs. Steven (2026-12-18): two instances of the same loop at one table. Brad's acceptance criteria: seat
// isolation, coordinated termination (incomplete, never a loss), symmetrical records, failure attribution, and no
// hidden-state contamination between the seats.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop, workshopDeckFile, workshopRef } from '../server/magic/workshop.mjs';
import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { readGames } from '../server/magic/record.mjs';
import { decideWinner } from '../server/magic/play.mjs';
import { pairSeatLaunch, STEVEN_PORT } from '../server/magic/launch.mjs';
import { classifyFailure, createPairWatch, matchOutcome } from '../server/magic/pair.mjs';

const cards = [
  { name: 'Token Boss', commander: true, identity: 'R', type: 'Legendary Creature', text: 'Create a token.' },
  { name: 'Mountain', identity: 'R', type: 'Basic Land', text: '' },
].map(card => ({ legal: ['commander'], xmage: true, cost: '', mv: 0, keywords: [], tags: [], ...card }));
const catalog = { cards, byName: new Map(cards.map(card => [card.name.toLowerCase(), card])) };
const printings = new Map(cards.map((card, index) => [card.name.toLowerCase(), { name: card.name, set: 'FIX', number: index + 1 }]));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-vs-steven-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const home = createWorkshop({ db: () => db, callModel: async () => ({ content: '{"playbook":"Tokens."}' }), load: () => catalog, directory: () => dir });
  const draft = home.create('Red Workshop');
  const brewed = home.change(draft.id, { generation: draft.generation, edits: [{ action: 'commander', name: 'Token Boss' }, { action: 'add', name: 'Mountain', count: 99 }] });
  return { dir, home, saved: home.save(brewed.id, { generation: brewed.generation }) };
}

// Each seat's private view: its own hand is visible to it alone.
const seatState = (me, them, secret) => ({
  action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
  context: `T1 Precombat Main (${me})`, choices: [{ id: 'p8', name: 'Mountain', action: 'land' }],
  board: [
    { name: me, is_you: true, is_active: true, life: 40, library_size: 90, hand_size: 2, hand: [{ id: 'p8', name: 'Mountain', is_land: true }, { id: 'h1', name: secret }], battlefield: [] },
    { name: them, is_you: false, life: 40, library_size: 90, hand_size: 2, battlefield: [] },
  ],
});

function seatBridge({ me, them, secret, fail = false, endless = false, log = '' }) {
  let moves = 0;
  return { async call(name) {
    if (fail) throw new Error(`bridge for ${me} refused the connection (ECONNREFUSED)`);
    if (name === 'pass_priority') return moves && !endless ? { game_over: true } : seatState(me, them, secret);
    if (name === 'choose_action') { moves++; return endless ? seatState(me, them, secret) : { game_over: true }; }
    if (name === 'get_game_history') return { history: `${me} played Mountain`, event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log, cursor: 1 };
    return {};
  } };
}

function runtimeFor(dir, { bridges, prompts, filed, ...more }) {
  return createMagicRuntime({
    dir, prepareWorkshopDeck: (item, folder) => workshopDeckFile(item, folder, printings),
    openTable: async () => { throw new Error('a Steven game opens a pair, never a single table'); },
    openPair: async (options) => {
      assert.notEqual(options.terminalFile, options.stevenTerminalFile, 'each seat has its own terminal evidence file');
      return { url: 'http://localhost:19000/mcp', stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, terminalFile: null, stevenTerminalFile: null, close: async () => {} };
    },
    bridgeFactory: (url) => (url.includes(String(STEVEN_PORT)) ? bridges.steven : bridges.steve),
    recall: async () => ({ memories: [], branch: 'main', revision: 0 }),
    callModel: async ({ messages }) => {
      prompts.push(messages.map(m => m.content).join('\n'));
      return { content: messages[0].content.includes('goals and plans') ? '{"ops":[]}' : '{"choice":"p8","why":"Land drop"}' };
    },
    fileGame: async (id) => { filed.push(id); return { ok: true }; },
    ...more,
    pairStallMs: 60000,
  });
}

test('pairSeatLaunch: the host seats Steve and hosts a two-human table; the joiner is Steven on his own port, by table id', () => {
  const base = { deckFile: 'a.dck', opponentFile: 'b.dck', deckType: 'Constructed - Freeform', gameType: 'Two Player Duel', script: 'run.sh' };
  const host = pairSeatLaunch({ ...base, seat: 'host', port: 19000, terminalFile: 'C:\\x\\t.json' });
  const join = pairSeatLaunch({ ...base, seat: 'join', port: STEVEN_PORT, terminalFile: 'C:\\y\\t.json', tableId: 'tbl-1' });
  assert.deepEqual(host.env, { MAGIC_BRIDGE_USERNAME: 'Steve', MAGIC_BRIDGE_OPPONENT_TYPE: 'bridge', MAGIC_BRIDGE_TABLE_ID: '' });
  assert.deepEqual(join.env, { MAGIC_BRIDGE_USERNAME: 'Steven', MAGIC_BRIDGE_OPPONENT_TYPE: 'cpu', MAGIC_BRIDGE_TABLE_ID: 'tbl-1' });
  assert.equal(host.args[2], '19000');
  assert.equal(join.args[2], String(STEVEN_PORT));
  assert.equal(host.args[3], 'b.dck', 'the host carries the opponent list');
  assert.equal(join.args[3], '', 'the joiner brings only its own deck');
  assert.equal(join.args[6], 'C:/y/t.json');
});

test('the winner is read by the seat\'s own name, so Steven\'s log "Steve has lost the game" is his win', () => {
  const log = 'Steve has lost the game.Steven has won the game';
  assert.equal(decideWinner({ endReason: 'game_over', logText: log, seatName: 'Steven' }), 'steve');
  assert.equal(decideWinner({ endReason: 'game_over', logText: log, seatName: 'Steve' }), 'opponent');
  assert.equal(decideWinner({ endReason: 'game_over', logText: 'Steven has lost the game.' }), 'steve', 'Steve is not fooled by Steven\'s name');
});

test('failure attribution: bridge, model and harness failures are told apart, and the other seat is marked opposing_seat', () => {
  assert.equal(classifyFailure({ error: new Error('fetch failed (ECONNREFUSED)') }), 'bridge');
  assert.equal(classifyFailure({ error: new Error('the model call failed: rate limit') }), 'model');
  assert.equal(classifyFailure({ error: new Error('Cannot read properties of undefined') }), 'harness');
  assert.equal(classifyFailure({ endReason: 'bridge_errors' }), 'bridge');
  assert.equal(classifyFailure({ endReason: 'decision_cap' }), 'harness');
  assert.equal(classifyFailure({ endReason: 'game_over' }), null);
  const out = matchOutcome({ matchId: 'm1', seats: { steve: { endReason: 'stopped' }, steven: { error: new Error('ECONNRESET') } },
    aborted: { seat: 'steven', kind: 'bridge', reason: 'ECONNRESET' } });
  assert.equal(out.complete, false);
  assert.equal(out.steve.attribution, 'opposing_seat');
  assert.equal(out.steven.attribution, 'bridge');
  assert.equal(out.steve.failed_seat, 'steven');
  const done = matchOutcome({ matchId: 'm1', seats: { steve: { endReason: 'game_over' }, steven: { endReason: 'player_dead' } } });
  assert.equal(done.complete, true);
  assert.equal(done.steve.status, 'complete');
  const stopped = matchOutcome({ matchId: 'm1', seats: { steve: { endReason: 'stopped' }, steven: { endReason: 'stopped' } } });
  assert.equal(stopped.steve.attribution, 'stopped');
});

test('a stall is when neither seat has decided for the stall window, blamed on the quieter seat', () => {
  let clock = 0;
  const watch = createPairWatch({ stallMs: 1000, now: () => clock });
  clock = 500; watch.active('steve');
  assert.equal(watch.checkStall(), null);
  clock = 1200;
  assert.equal(watch.checkStall(), null, 'Steve decided 700 ms ago');
  clock = 1600;
  const stall = watch.checkStall();
  assert.equal(stall.kind, 'stall');
  assert.equal(stall.seat, 'steven');
});

test('a complete match keeps two linked records, isolated seats, no hidden state across, and files only Steve\'s game', async (t) => {
  const { dir, home, saved } = setup(t);
  const deck = home.resolve(workshopRef((await saved).id, 1));
  const prompts = [];
  const filed = [];
  const bridges = {
    steve: seatBridge({ me: 'Steve', them: 'Steven', secret: 'Steves Secret Card', log: 'Steven has lost the game.' }),
    steven: seatBridge({ me: 'Steven', them: 'Steve', secret: 'Stevens Secret Card', log: 'Steven has lost the game.' }),
  };
  const runtime = runtimeFor(dir, { bridges, prompts, filed });
  await runtime.start({ mode: 'knowledge', run_mode: 'autonomous', launch: true, file: true, opponent: 'steven' }, { deck, opponent: deck });
  await runtime.current().done;
  const snap = runtime.snapshot();
  assert.equal(runtime.current().status, 'finished', runtime.current().error);
  const games = readGames(dir);
  const steve = games.find(g => g.meta.match?.seat === 'steve');
  const steven = games.find(g => g.meta.match?.seat === 'steven');
  assert.ok(steve && steven, 'both seats have their own record');
  assert.notEqual(steve.id, steven.id);
  assert.equal(steven.meta.match.id, steve.id, 'the records share the match id');
  assert.equal(steve.meta.opponent, 'steven');
  assert.equal(steven.meta.workshop, undefined, 'Steven\'s game never joins the Workshop deck history');
  assert.equal(steven.meta.model, steve.meta.model, 'same model');
  assert.equal(steven.meta.env_version, steve.meta.env_version, 'same rungs');
  assert.equal(steve.meta.tactical_review, 'both');
  assert.equal(steven.meta.tactical_review, steve.meta.tactical_review, 'the same tactical tracks reach both seats');
  // Symmetrical instrumentation: both seats have decisions, receipts and a result with the match block.
  for (const g of [steve, steven]) {
    assert.ok(g.decisions.length >= 1, `${g.meta.match.seat} recorded decisions`);
    assert.ok(fs.existsSync(path.join(dir, g.id, 'receipts.jsonl')), `${g.meta.match.seat} has receipts`);
    assert.equal(g.result.match.status, 'complete');
  }
  assert.equal(steve.result.winner, 'steve');
  assert.equal(steven.result.winner, 'opponent');
  // Seat isolation: different receipts; each ledger is its own.
  const receipts = (g) => fs.readFileSync(path.join(dir, g.id, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).id);
  assert.equal(receipts(steve).filter(id => receipts(steven).includes(id)).length, 0, 'no receipt is shared');
  // No hidden-state contamination: neither seat's prompts carry the other's hand.
  const steveSaw = prompts.filter(p => p.includes('Steves Secret Card'));
  const stevenSaw = prompts.filter(p => p.includes('Stevens Secret Card'));
  assert.ok(steveSaw.length && stevenSaw.length, 'each seat saw its own hand');
  assert.equal(prompts.filter(p => p.includes('Steves Secret Card') && p.includes('Stevens Secret Card')).length, 0, 'no prompt holds both hands');
  // Brad's cockpit sees both perspectives.
  assert.equal(snap.steven.status, 'finished');
  assert.equal(snap.game.match.status, 'complete');
  assert.deepEqual(filed, [steve.id], 'only Steve\'s game is filed; Steven writes no memory');
});

test('if Steven\'s bridge fails, both records are kept, the match is incomplete, and nobody is scored a loss', async (t) => {
  const { dir, home, saved } = setup(t);
  const deck = home.resolve(workshopRef((await saved).id, 1));
  const filed = [];
  const bridges = {
    steve: seatBridge({ me: 'Steve', them: 'Steven', secret: 'A', endless: true }),
    steven: seatBridge({ me: 'Steven', them: 'Steve', secret: 'B', fail: true }),
  };
  const runtime = runtimeFor(dir, { bridges, prompts: [], filed });
  await runtime.start({ mode: 'knowledge', run_mode: 'autonomous', launch: true, file: true, opponent: 'steven' }, { deck, opponent: deck });
  await runtime.current().done;
  const games = readGames(dir);
  const steve = games.find(g => g.meta.match?.seat === 'steve');
  assert.equal(steve.result.match.status, 'incomplete');
  assert.equal(steve.result.match.attribution, 'opposing_seat');
  assert.equal(steve.result.match.failure_kind, 'bridge');
  assert.equal(steve.result.winner, null, 'an incomplete match has no winner');
  const stevenFolder = fs.readdirSync(dir).find(f => f !== steve.id && fs.existsSync(path.join(dir, f, 'meta.json'))
    && JSON.parse(fs.readFileSync(path.join(dir, f, 'meta.json'), 'utf8')).match?.seat === 'steven');
  const failed = JSON.parse(fs.readFileSync(path.join(dir, stevenFolder, 'failed.json'), 'utf8'));
  assert.equal(failed.match.attribution, 'bridge');
  assert.equal(failed.match.failed_seat, 'steven');
  assert.deepEqual(filed, [], 'an incomplete match is never filed');
  assert.match(runtime.current().error, /Match incomplete/);
});

test('Steve vs. Steven needs a Workshop deal opened from the cockpit', async (t) => {
  const { dir } = setup(t);
  const runtime = runtimeFor(dir, { bridges: {}, prompts: [], filed: [] });
  await assert.rejects(runtime.start({ mode: 'planning', opponent: 'steven' }), /Workshop deal/);
});

// 2026-12-23: Stop left a Steve vs. Steven game running: each seat's bridge call waited for the other seat, so neither
// loop reached a decision to see the stop. Stop now ends the match in XMage (endMatch → the host bridge's close_table),
// both waiting calls wake to the game's end, and both records say stopped, not a result.
test('Stop ends a Steve vs. Steven match whose seats are both waiting on the bridge', async (t) => {
  const { dir, home, saved } = setup(t);
  const deck = home.resolve(workshopRef((await saved).id, 1));
  let endMatch = 0;
  let wake;
  const ended = new Promise(resolve => { wake = resolve; });
  // Steven's call wakes to the game over; Steve's bridge shuts down first, so his call fails (live game 18-09-12).
  const shutDown = () => ended.then(() => { throw new Error('bridge tools/call failed: Bridge processor is shut down'); });
  const waiting = (me) => ({
    // Steven's next read after the stop fails the same way (live game 18-11-19), through readChoice, not call.
    readChoice: async () => (me === 'Steven' ? shutDown() : {}),
    async call(name) {
    if (name === 'pass_priority') return me === 'Steve'
      ? ended.then(() => { throw new Error('bridge tools/call failed: Bridge processor is shut down'); })
      : ended;                                           // waiting for the other seat, until the match ends
    if (name === 'get_game_history') return { history: '', event_count: 0, cursor: 1 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } });
  const runtime = createMagicRuntime({
    dir, prepareWorkshopDeck: (item, folder) => workshopDeckFile(item, folder, printings),
    openTable: async () => { throw new Error('pair only'); },
    openPair: async () => ({ url: 'http://localhost:19000/mcp', stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, terminalFile: null, stevenTerminalFile: null,
      close: async () => {}, endMatch: async () => { endMatch++; wake({ game_over: true }); return true; } }),
    bridgeFactory: (url) => (url.includes(String(STEVEN_PORT)) ? waiting('Steven') : waiting('Steve')),
    recall: async () => ({ memories: [], branch: 'main', revision: 0 }),
    callModel: async () => ({ content: '{"ops":[]}' }),
    fileGame: async () => ({ ok: true }),
    pairStallMs: 60000,
  });
  await runtime.start({ mode: 'knowledge', run_mode: 'autonomous', launch: true, file: false, opponent: 'steven' }, { deck, opponent: deck });
  for (let i = 0; i < 200 && runtime.current().status !== 'running'; i++) await new Promise(r => setTimeout(r, 5));
  await new Promise(r => setTimeout(r, 30));
  runtime.stop();
  const done = await Promise.race([runtime.current().done.then(() => 'done'), new Promise(r => setTimeout(() => r('still waiting'), 3000))]);
  assert.equal(done, 'done', 'both seats stop once the match is ended');
  assert.equal(endMatch, 1, 'Stop ends the match in XMage once');
  assert.notEqual(runtime.current().status, 'failed', runtime.current().error);
  const games = readGames(dir);
  for (const seat of ['steve', 'steven']) {
    const g = games.find(x => x.meta.match?.seat === seat);
    assert.equal(g.result.end_reason, 'stopped', `${seat}'s record says stopped, not a game result`);
  }
});

// Gemma against GPT (Brad, 2026-12-30).
test('two brains at one table: each chair asks its own model, remembers only its own deck, and is recorded as itself', async (t) => {
  const { dir, home, saved } = setup(t);
  const deck = home.resolve(workshopRef((await saved).id, 1));
  const opponent = { ...deck, deckId: 'workshop:his' };
  const asked = { gemma: [], gpt: [] }, recalls = [], items = [];
  const brain = (provider, model) => ({ provider, model, endpoint: `http://${model}`, thinking: false, maxTokens: 4096, call: async ({ messages }) => {
    asked[model].push(messages.map(m => m.content).join('\n'));
    return { content: messages[0].content.includes('goals and plans') ? '{"ops":[]}' : '{"choice":"p8","why":"Land drop"}' };
  } });
  const runtime = runtimeFor(dir, { prompts: [], filed: [], bridges: {
    steve: seatBridge({ me: 'Steve', them: 'Steven', secret: 'Steves Secret Card', log: 'Steven has lost the game.' }),
    steven: seatBridge({ me: 'Steven', them: 'Steve', secret: 'Stevens Secret Card', log: 'Steven has lost the game.' }) },
    callModel: async () => assert.fail('the default brain is never asked'),
    recall: async (_, extra) => { recalls.push([extra.deckId, extra.pinnedRevision]); return { memories: [], branch: 'main', revision: extra.pinnedRevision }; },
    deckMemoryItems: ask => { items.push([ask.deckId, ask.revision]); return []; } });
  await runtime.start({ mode: 'knowledge', run_mode: 'benchmark', launch: true, opponent: 'steven' }, { deck, opponent, library: [], emptyMemory: true, pilot: brain('local', 'gemma'),
    across: { pilot: brain('openai', 'gpt'), emptyMemory: false, pinnedRevision: 7, library: [] } });
  await runtime.current().done;
  assert.equal(runtime.current().error, null);
  assert.ok(asked.gemma.length && asked.gpt.length);
  assert.ok(asked.gemma.every(p => !p.includes('Stevens Secret Card')) && asked.gpt.every(p => !p.includes('Steves Secret Card')), 'neither brain is shown the other hand');
  assert.ok(asked.gpt.some(p => p.includes('Stevens Secret Card')));
  assert.ok(recalls.length && recalls.every(([id, revision]) => id === 'workshop:his' && revision === 7), 'only his chair asked for memory, and it is his deck’s');
  assert.deepEqual(items, [['workshop:his', 7]]);
  const games = readGames(dir), seat = s => games.find(g => g.meta.match?.seat === s).meta;
  assert.deepEqual([seat('steve').model, seat('steve').opponent_model, seat('steve').provider], ['gemma', 'gpt', 'local']);
  assert.deepEqual([seat('steven').model, seat('steven').opponent_model, seat('steven').provider, seat('steven').inference_endpoint], ['gpt', 'gemma', 'openai', 'http://gpt']);
  assert.deepEqual([seat('steven').deck_memory.mode, seat('steven').deck_memory.revision], ['pinned', 7]);
  const snap = runtime.snapshot().steven;
  assert.equal(snap.model, 'gpt');
});
