// Player memory at a real table and in a real match (2026-12-31): who is told what, who is asked to look back, and when.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentPilot } from '../server/magic/agent-pilot.mjs';
import { createCommanderRuns } from '../server/magic/commander-runs.mjs';
import { duelDoor, tableDoor } from '../server/magic/mcp-doors.mjs';
import { createMcpSeats } from '../server/magic/mcp-seat.mjs';
import { createPlayerMemory } from '../server/magic/player-memory.mjs';
import { createTables } from '../server/magic/tables.mjs';

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };
const shut = { seatOf: () => null, call: () => { throw new Error('closed'); } };
const app = doors => { const seats = createMcpSeats({ tables: shut, duel: shut, waitMs: 300, ...doors }); return async (name, args) => { const { reply, delivered } = await seats.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); delivered?.(); return reply.result.content[0].text; }; };
const who = (id, name, memory) => ({ id, name, app: null, memory });
const note = (about, text, evidence, kind = 'concluded') => ({ about: [about], kind, text, evidence });
const looking = req => req.messages.at(-1).content.includes('LOOKING BACK');

/** Gemma is a model, Cody an agent playing direct, Brad a person. The test ends the loops. */
function pod(t, memories, modes = {}) {
  const calls = [], seats = {}, over = {}, names = ['Gemma', 'Cody', 'Brad'], ended = new Set();
  const tables = createTables({ dir: tmp(t), memories, retryMs: 1, tickMs: 100000, readEnding: async () => (ended.size ? { events: ['Gemma has won the game', 'Cody has lost the game', 'Brad has lost the game'], game_over: true } : null),
    openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:${19100 + i}/mcp` })), bridge: {}, close: async () => {}, endMatch: async () => { ended.add('all'); over.Gemma?.({ endReason: 'stopped' }); } }),
    bridgeFactory: url => { const me = names[new URL(url).port - 19100]; return { url, call: async tool => (tool === 'get_action_choices' ? ended.size ? { game_over: true } : me === 'Cody' ? { action_pending: true, action_type: 'GAME_ASK', message: 'Keep?', response_type: 'boolean', choices: [] } : { action_pending: false }
      : tool === 'get_game_state' ? { available: true, snapshot_id: Math.random(), turn: 1, players: names.map(name => ({ name, life: 40, battlefield: [], ...(name === me && { is_you: true, hand: [] }) })) } : {}) }; },
    play: o => { seats[o.seatName] = o; return new Promise(r => { over[o.seatName] = x => r({ events: 1, totals: { think_ms: [], outcomes: {} }, ledger: null, ...x }); }); } });
  const deck = n => ({ name: `${n} deck`, id: n, draft: { commander: n, cards: [] } });
  const base = name => ({ name, deck: deck(name), plays: 'x', deckFile: 'x', player: who(name.toLowerCase(), name, modes[name] ?? 'write') });
  const out = tables.start({ chairs: [{ ...base('Gemma'), harness: 'reasoning', pilot: { provider: 'local', model: 'test', maxTokens: 100, call: async req => { calls.push(req); return { content: looking(req) ? JSON.stringify({ remember: [note('Cody', 'Cody may say one thing and do another.', ['T1'])] }) : '{"choice":"no"}' }; } } },
    { ...base('Cody'), agent: true, harness: 'direct', pilot: agentPilot('x') }, { ...base('Brad'), person: true, harness: 'direct', player: who('brad', 'Brad', 'off'), pilot: { provider: 'person', model: 'person', maxTokens: 0 } }] });
  t.after(async () => { if (tables.busy()) { await tables.stop(out.operator_key).catch(() => {}); await out.done; } });
  return { tables, calls, seats, over, ended, use: app({ tables: tableDoor(tables) }), ...out,
    end: async () => { ended.add('all'); const p = tables.view(out.keys.Cody).you.seat?.prompt; if (p) await tables.act(out.keys.Cody, { id: p.id, reply: { choice: 'yes' } }); over.Gemma({ endReason: 'game_over', winner: 'steve' }); await out.done; } };
}

test('a table: each looks back on its own lines, and only that player is told it next time', { timeout: 20000 }, async t => {
  const store = createPlayerMemory({ dir: tmp(t) }), one = pod(t, store), key = { seat_key: one.keys.Cody };
  await until(() => one.seats.Gemma);
  const first = await one.use('take_seat', key);
  assert.doesNotMatch(first, /WHAT YOU REMEMBER/u);
  await one.use('say', { ...key, text: 'I leave you alone, Gemma', intent: 'I hit her next turn' });
  assert.match(await one.use('remember', { ...key, notes: '{"remember":[]}' }), /once your game is over/u);
  await until(() => !one.tables.view(one.operator_key).seats[0].thinking);
  await one.end();
  await until(() => store.read('gemma').memories.length);
  assert.doesNotMatch(JSON.stringify(one.calls), /hit her next turn/u, 'what Cody meant is never shown to Gemma');
  const ending = await one.use('wait_for_question', key);
  assert.match(ending, /GAME OVER: Gemma won[\s\S]*LOOKING BACK[\s\S]*\[I1\] when you said T1: "I hit her next turn"[\s\S]*remember tool/u);
  assert.match(await one.use('remember', key), /LOOKING BACK/u, 'without notes it asks again');
  assert.match(await one.use('remember', { ...key, notes: 'nope' }), /isn’t JSON/u);
  assert.match(await one.use('remember', { ...key, notes: JSON.stringify({ remember: [note('Gemma', 'I bluffed Gemma.', ['I1'], 'meant'), note('Gemma', 'x', ['L999'])] }) }), /Remembered 1\.\nMemory 2 wasn't kept/u);
  assert.equal(store.read('brad').memories.length, 0);

  const two = pod(t, store, { Cody: 'read' });
  await until(() => two.seats.Gemma);
  await two.seats.Gemma.callModel({ messages: [{ role: 'system', content: 'You are Steve.' }, { role: 'user', content: 'Your move?' }] });
  const asked = two.calls.at(-1).messages[1].content;
  assert.match(asked, /Cody may say one thing[\s\S]*Your move\?/u);
  assert.doesNotMatch(asked, /I bluffed Gemma/u);
  const seat = { seat_key: two.keys.Cody }, sat = await two.use('take_seat', seat);
  assert.match(sat, /WHAT YOU REMEMBER[\s\S]*What you were after: "I bluffed Gemma\."[\s\S]*QUESTION/u);
  assert.doesNotMatch(sat, /one thing and do another/u);
  assert.doesNotMatch(await two.use('wait_for_question', seat), /WHAT YOU REMEMBER/u, 'told once');
  assert.match(await two.use('wait_for_question', { ...seat, show_all: true }), /WHAT YOU REMEMBER/u);
  assert.doesNotMatch(JSON.stringify(two.tables.view(null)), /I bluffed|one thing and do/u, 'nobody watching sees a memory');
  await two.end();
  assert.doesNotMatch(await two.use('wait_for_question', seat), /LOOKING BACK/u, 'reading only saves nothing');
});

test('a match: the brain in Steve’s chair and the agent across both look back once it is over', { timeout: 20000 }, async t => {
  const dir = tmp(t), store = createPlayerMemory({ dir: path.join(dir, 'players') }), list = path.join(dir, 'a.dck'), calls = [], tables = [];
  fs.writeFileSync(list, '1 Forest\n');
  const deck = { ref: 'a', id: 'a', name: 'A', path: list, draft: { cards: [] } };
  let game = null, finish = null, n = 0;
  const across = { snapshot: () => ({ game, seat: null }), brain: () => ({ game: null, ask: null }) };
  const magic = { across, current: () => game, async start(_, table) { tables.push(table); const g = game = { id: `g${++n}`, busy: true, status: 'running', totals: { decisions: 3 }, publicLines: [{ text: 'Cody attacked Steve', turn: 3, active: 'Cody' }] };
    g.done = new Promise(r => { finish = () => { Object.assign(g, { busy: false, status: 'finished', result: { winner: 'opponent', events: 5, end_reason: 'game_over', terminal: { ending: { events: ['Steve lost the game'] } } } }); r(); }; }); } };
  const pilot = { provider: 'openai', model: 'gpt', endpoint: null, thinking: false, maxTokens: 10, call: async req => { calls.push(req); return { content: JSON.stringify({ remember: [note('Cody', 'Cody attacked me on turn 3.', ['L1'], 'happened')] }) }; } };
  const runs = createCommanderRuns({ magic, memories: store, directory: () => dir, pinPilot: async () => pilot, snapshotKnowledge: () => [], prepare: () => list, pause: async () => {}, workshop: { deckChoices: () => [], resolveDeck: () => deck }, readDeckMemory: () => ({ revision: 0 }), getRecallConfig: () => null });
  const input = { format: 'modern', steve: 'a', opponent: 'b', opponent_pilot: 'brad', opponent_name: 'Cody', provider: 'openai', rules: false, shared: false, best_of: 1, players: { steve: who('gpt', 'GPT', 'write'), guest: who('cody', 'Cody', 'write') } };
  const use = app({ duel: duelDoor({ across, runs }) });
  await assert.rejects(runs.startMatch({ ...input, players: { steve: who('x', 'X'), guest: who('x', 'Y') } }), /two chairs/u);
  await runs.startMatch(input);
  const seat_key = runs.seatKeys().guest;
  void use('take_seat', { seat_key });
  await until(() => finish);
  assert.equal(tables[0].social.steve, '');
  assert.match(await use('remember', { seat_key, notes: '{"remember":[]}' }), /once the match is over/u);
  finish();
  await until(() => store.read('gpt').memories.length);
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[1].content, /You are GPT\. The match is over\. You lost it, 0 to 1\. In the lines below you are called Steve\.[\s\S]*\[L1\] Cody attacked Steve\nhow it ended:\n {2}\[L2\] Steve lost the game/u);
  assert.match(await use('remember', { seat_key, notes: JSON.stringify([note('GPT', 'GPT let me attack.', ['L1'])]) }), /Remembered 1/u);
  assert.match(await use('remember', { seat_key }), /You won it, 1 to 0\.[\s\S]*GPT is called Steve/u);
  finish = null;
  await until(() => !runs.busy());
  await runs.startMatch(input);
  assert.match(tables[0].social.steve, /^$/u);
  assert.match(runs.memory({ seat: 'guest' }).recall, /GPT \(called Steve in this game\):[\s\S]*GPT let me attack/u);
  assert.doesNotMatch(JSON.stringify([runs.matchView(), runs.list()]), /let me attack/u);
  void use('take_seat', { seat_key: runs.seatKeys().guest });
  await until(() => finish);
  assert.match(tables[1].social.steve, /Cody:\n.*What happened: "Cody attacked me on turn 3\."/u);
  finish(); await until(() => !runs.busy());
});
