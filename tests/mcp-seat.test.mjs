import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentPilot } from '../server/magic/agent-pilot.mjs';
import { createCommanderRuns } from '../server/magic/commander-runs.mjs';
import { duelDoor, tableDoor } from '../server/magic/mcp-doors.mjs';
import { createMcpSeats, createMcpServer, MCP_TOOLS } from '../server/magic/mcp-seat.mjs';
import { createTables } from '../server/magic/tables.mjs';

const NAMES = ['Ann', 'Bob', 'Cat', 'Brad'], TURNS = 5;
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };
const shut = { seatOf: () => null, call: () => { throw new Error('closed'); } };

/** The real server on a port of its own, and a client that knows only HTTP. */
async function client(t, doors) {
  const server = createMcpServer(createMcpSeats({ tables: shut, duel: shut, waitMs: 1500, ...doors }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port, url = `http://127.0.0.1:${port}/mcp`;
  const rpc = async (method, params) => (await fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) })).json();
  const use = async (name, args) => { const { result } = await rpc('tools/call', { name, arguments: args }); return { text: result.content[0].text, bad: Boolean(result.isError) }; };
  return { url, port, rpc, use };
}

/** Three agents and a person. Each agent is asked TURNS questions; Ann outlives them all. */
function table(t) {
  const sent = [], n = {}, over = new Set();
  const bridge = me => ({ call: async (tool, args) => {
    if (tool === 'concede') { over.add(me); return {}; }
    if (tool === 'get_action_choices') return over.has(me) ? { game_over: true } : me === 'Brad' ? { action_pending: false } : { action_pending: true, action_type: 'GAME_ASK', message: `Question ${n[me] ?? 0} for ${me}?`, response_type: 'boolean', context: 'T1 Main (Ann)' };
    if (tool === 'choose_action') { sent.push([me, args.choice]); n[me] = (n[me] ?? 0) + 1; if (n[me] >= TURNS) over.add(me); if (over.size === 3) over.add('Brad'); return over.has(me) ? { game_over: true } : { success: true }; }
    if (tool === 'get_game_state') return { available: true, snapshot_id: Math.random(), turn: 1, players: NAMES.map(name => ({ name, life: 40, hand_size: 1, battlefield: [], ...(name === me && { is_you: true, hand: [{ id: 'p1', name: `${name} secret`, rules: ['Card text here.'] }] }) })) };
    return {};
  } });
  const tables = createTables({ dir: tmp(t), retryMs: 1, tickMs: 10, readEnding: async () => over.size >= 3 ? { events: ['Ann has won the game', 'Bob has lost the game', 'Cat has lost the game', 'Brad has lost the game'], game_over: true } : null,
    openTable: async () => ({ seats: NAMES.map((name, i) => ({ name, url: `http://localhost:1900${i}/mcp` })), close: async () => {}, endMatch: async () => { NAMES.forEach(x => over.add(x)); return true; } }), bridgeFactory: url => bridge(NAMES[Number(/1900(\d)/u.exec(url)[1])]) });
  const out = tables.start({ chairs: NAMES.map(name => ({ name, deck: { name: `${name} deck`, id: name, draft: { commander: name, cards: [] } }, plays: 'x', harness: 'direct', deckFile: 'x', ...(name === 'Brad' ? { person: true, pilot: { provider: 'person', model: 'person' } } : { agent: true, pilot: agentPilot('x') }) })) });
  t.after(async () => { if (tables.busy()) { await tables.stop(out.operator_key); await out.done; } });
  return { tables, sent, over, ...out };
}

test('the port answers MCP and nothing else', async t => {
  const c = await client(t, {});
  const hello = (await c.rpc('initialize', { protocolVersion: '2025-06-18' })).result;
  assert.deepEqual([hello.protocolVersion, hello.serverInfo.name, Object.keys(hello.capabilities)], ['2025-06-18', 'magic-table', ['tools']]);
  assert.equal((await c.rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  const { tools } = (await c.rpc('tools/list')).result;
  assert.deepEqual(tools.map(x => x.name), ['take_seat', 'wait_for_question', 'answer', 'say', 'flag', 'remember', 'concede']);
  assert.ok(tools.every(x => x.inputSchema.required.includes('seat_key')));
  assert.deepEqual(tools.filter(x => x.annotations.readOnlyHint).map(x => x.name), ['wait_for_question'], 'only looking is called reading');
  const status = async (where, init) => (await fetch(`http://127.0.0.1:${c.port}${where}`, init)).status;
  for (const where of ['/', '/controls', '/api/table/state', '/api/play/state', '/mcp/../api/table/state', '/mcp2']) assert.equal(await status(where, { method: 'POST', body: '{}' }), 404, where);
  assert.equal(await status('/mcp'), 405);
  assert.equal(await status('/mcp', { method: 'POST', body: '{}', headers: { Origin: 'https://example.com' } }), 403);
  assert.equal(await status('/mcp', { method: 'POST', body: 'nope' }), 400);
  assert.equal(await status('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }), 202);
  assert.ok((await c.rpc('resources/list')).error && (await c.rpc('tools/call', { name: 'stop' })).error);
});

test('an app can try its connection with no game', async t => {
  const c = await client(t, {});
  assert.match((await c.use('take_seat', { seat_key: 'practice' })).text, /QUESTION 1/u);
  assert.match((await c.use('answer', { seat_key: 'practice', question: 1, move: 'yes' })).text, /PRACTICE DONE/u);
  for (const { name } of MCP_TOOLS) for (const seat_key of ['nope', '', undefined]) { const r = await c.use(name, { seat_key, question: 1, move: 'yes', text: 'x' }); assert.ok(r.bad); assert.match(r.text, /doesn’t open a seat/u); }
});

test('three agents play a whole game through MCP, each seeing only its own seat', { timeout: 20000 }, async t => {
  const g = table(t), c = await client(t, { tables: tableDoor(g.tables) }), heard = { Ann: '', Bob: '', Cat: '' };
  const use = async (who, name, args = {}) => { const r = await c.use(name, { seat_key: g.keys[who], ...args }); heard[who] += `${r.text}\n`; return r; };
  const asks = text => Number(/QUESTION (\d+)/u.exec(text)?.[1]);
  const first = Object.fromEntries(await Promise.all(['Ann', 'Bob', 'Cat'].map(async who => [who, (await use(who, 'take_seat')).text])));
  assert.match(first.Ann, /ANSWER WITH the answer tool: question \d+, and move: yes   or   no/u);
  assert.match(first.Ann, /Card text here/u);
  // Neither the operator's key nor a person's is a seat here.
  for (const key of [g.operator_key, g.keys.Brad]) assert.match((await c.use('wait_for_question', { seat_key: key })).text, /doesn’t open a seat/u);
  // Another seat's question number, a stale one, and things that aren't moves.
  assert.match((await use('Bob', 'answer', { question: asks(first.Ann), move: 'yes' })).text, /PROBLEM: There is a newer question.*[Cc]all wait_for_question first/u);
  assert.ok((await use('Bob', 'answer', { question: asks(first.Bob), move: 'dance' })).bad);
  assert.match((await use('Bob', 'answer', { question: asks(first.Bob), move: 'concede' })).text, /tool called concede/u);
  assert.ok((await use('Bob', 'answer', { move: 'yes' })).bad);
  assert.equal(g.sent.length, 0);
  await use('Bob', 'say', { text: 'Truce, Ann?', intent: 'I will hit her next turn' });
  await use('Cat', 'flag', { text: 'odd card' });
  assert.match(JSON.stringify(g.tables.view(g.operator_key).events), /odd card/u);
  assert.equal(g.sent.length, 0, 'talking and flagging move nothing');
  const again = (await use('Ann', 'wait_for_question')).text;
  assert.match(again, /Truce, Ann\?/u);
  assert.doesNotMatch(again, /Card text here/u, 'a card is explained once');
  assert.match((await use('Ann', 'wait_for_question', { show_all: true })).text, /Card text here/u);
  const play = async who => { let text = (await use(who, 'wait_for_question', { show_all: true })).text; while (!/You are done/u.test(text)) { assert.ok(asks(text) || /STILL WAITING/u.test(text), text); text = (await (asks(text) ? use(who, 'answer', { question: asks(text), move: 'yes' }) : use(who, 'wait_for_question'))).text; } return text; };
  const ends = await Promise.all(['Bob', 'Cat', 'Ann'].map(play));
  await g.done;
  assert.equal(g.sent.length, 3 * TURNS);
  assert.ok(ends.every(x => /GAME OVER|YOU ARE OUT/u.test(x)));
  assert.match((await use('Ann', 'wait_for_question')).text, /GAME OVER: you won/u);
  assert.match((await use('Bob', 'wait_for_question')).text, /GAME OVER: Ann won/u);
  assert.match((await use('Bob', 'say', { text: 'gg' })).text, /Said/u);
  for (const who of ['Ann', 'Bob', 'Cat']) {
    for (const other of NAMES.filter(x => x !== who)) assert.ok(!heard[who].includes(`${other} secret`), `${who} saw ${other}'s hand`);
    if (who !== 'Bob') assert.doesNotMatch(heard[who], /hit her next turn/u);
    assert.doesNotMatch(heard[who], /--q|--say|--key|\brun (?:it|the same|this)/iu, 'nothing tells an app to run a command');
    assert.ok(!Object.values(g.keys).some(k => heard[who].includes(k)));
  }
});

test('conceding through MCP leaves the others playing', async t => {
  const g = table(t), c = await client(t, { tables: tableDoor(g.tables) });
  await c.use('take_seat', { seat_key: g.keys.Bob });
  assert.match((await c.use('concede', { seat_key: g.keys.Bob })).text, /YOU ARE OUT/u);
  assert.equal(g.tables.busy(), true);
});

test('a duel hands a key to each agent, and a key moves only its own chair', async t => {
  const dir = tmp(t), pilot = { provider: 'agent', model: 'claude', endpoint: null, thinking: false, maxTokens: 10 }, did = [];
  let game = null, other = null;
  const file = path.join(dir, 'a.dck');
  fs.writeFileSync(file, '1 Forest\n');
  const deck = { ref: 'a', id: 'a', name: 'A', path: file, draft: { cards: [] } };
  const seat = { name: 'Codex', turn: 1, active: 'Codex', board: [{ name: 'Codex', is_you: true, life: 20, hand: [{ id: 'p1', name: 'Bear' }] }, { name: 'Steve', life: 20, hand_size: 7 }], prompt: { id: 5, action_type: 'GAME_ASK', message: 'Keep?', response_type: 'boolean' } };
  const across = { snapshot: () => ({ game: other ?? game, seat: other || game ? seat : null }), brain: () => ({ game: game && { ...game, agent: true }, ask: game && { id: 9, phase: 'executor', messages: [{ role: 'user', content: 'Steve hand: Forest' }] } }),
    act: (id, reply) => did.push(['guest', id, reply]), think: (id, content) => did.push(['steve', id, content]), concede: async () => did.push(['concede']) };
  let finish;
  const magic = { across, current: () => game, async start() { game = { id: 'g1', busy: true, status: 'running', totals: {}, done: new Promise(r => { finish = r; }) }; } };
  const runs = createCommanderRuns({ magic, directory: () => dir, pinPilot: async () => pilot, snapshotKnowledge: () => [], prepare: () => file, pause: async () => {}, workshop: { deckChoices: () => [], resolveDeck: () => deck }, readDeckMemory: () => ({ revision: 0 }), getRecallConfig: () => null });
  const run = await runs.startMatch({ format: 'modern', steve: 'a', opponent: 'b', opponent_pilot: 'brad', opponent_name: 'Codex', provider: 'agent', rules: false, shared: false, best_of: 1 });
  t.after(() => { finish?.(); });
  const keys = runs.seatKeys(), c = await client(t, { duel: duelDoor({ across, runs }) });
  assert.deepEqual(Object.keys(keys), ['steve', 'guest']);
  const kept = fs.readFileSync(path.join(dir, 'commander-runs', `${run.id}.json`), 'utf8') + JSON.stringify(run) + JSON.stringify(runs.matchView());
  assert.ok(!Object.values(keys).some(k => kept.includes(k)), 'a key is never saved or shown');
  // Looking is not sitting down.
  assert.match((await c.use('wait_for_question', { seat_key: keys.guest })).text, /Call take_seat/u);
  assert.equal(runs.matchView().match.seats.guest.ready, false);
  const sits = Promise.all([c.use('take_seat', { seat_key: keys.guest }), c.use('take_seat', { seat_key: keys.steve })]);
  await until(() => game && runs.matchView().match.current === 'g1');
  const [guest, steve] = (await sits).map(r => r.text);
  assert.match(guest, /QUESTION 5: Keep\?/u); assert.doesNotMatch(guest, /Forest/u);
  assert.match(steve, /Steve hand: Forest/u); assert.doesNotMatch(steve, /Bear/u);
  await c.use('answer', { seat_key: keys.guest, question: 5, move: 'yes', say: 'hello' });
  await c.use('answer', { seat_key: keys.steve, question: 9, move: '{"choice":"no", "why":"a, b"}' });
  assert.deepEqual(did, [['guest', 5, { choice: 'yes' }], ['steve', 9, '{"choice":"no", "why":"a, b"}']]);
  assert.match((await c.use('concede', { seat_key: keys.steve })).text, /can’t concede/u);
  // A later game that isn't this match's is not theirs to see or play.
  other = { id: 'somebody else', status: 'running' };
  const door = duelDoor({ across, runs });
  assert.equal((await door.call(keys.guest, 'guest', '/api/play/state')).play.seat, null);
  await assert.rejects(() => door.call(keys.guest, 'guest', '/api/play/act', { id: 5, reply: {} }), /isn’t something/u);
  other = null;
  for (const [seat, where] of [['guest', '/api/play/brain'], ['guest', '/api/play/peek'], ['guest', '/api/play/freeze'], ['steve', '/api/play/state'], ['steve', '/api/play/act'], ['steve', '/api/magic/stop']]) await assert.rejects(() => door.call(keys[seat], seat, where, where.endsWith('state') || where.endsWith('brain') || where.endsWith('peek') ? undefined : {}), /isn’t something/u, `${seat} ${where}`);
  await assert.rejects(() => door.call(keys.guest, 'steve', '/api/play/brain'), /isn’t something/u);
});

test('an app that starts programs reaches the same table', async t => {
  const c = await client(t, {}), child = spawn(process.execPath, ['tools/mcp.mjs', '--port', String(c.port)]);
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  await until(() => out.includes('\n'), 8000);
  assert.equal(JSON.parse(out.trim()).result.serverInfo.name, 'magic-table');
});
