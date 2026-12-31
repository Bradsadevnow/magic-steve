import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPublicLog, createTableEvents, publicBoard } from '../server/magic/table-events.mjs';
import { createTables, endingBridge, standings } from '../server/magic/tables.mjs';
import { agentPilot } from '../server/magic/agent-pilot.mjs';
import { pinTable } from '../server/magic/table-deal.mjs';
import { matchupLine, buildMatchup } from '../server/magic/archetypes.mjs';

const NAMES = ['Gemma', 'Codex', 'Claude', 'Brad'];
const deck = n => ({ name: `${n} deck`, id: n, deckId: `workshop:${n}`, version: 1, draft: { commander: `${n} commander`, cards: [] } });
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'table-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const board = me => NAMES.map(name => ({ name, life: 40, hand_size: 7, battlefield: [], graveyard: [], ...(name === me && { is_you: true, hand: [{ name: `${name} secret`, id: 'p1' }] }) }));
const until = async (check, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };

/** Four chairs whose loop is a script: `acts[name]({ emit, call, stopped, tries })` returns what playGame would. */
function deal(t, acts, { names = NAMES, bots = [], silent = null, ...options } = {}) {
  const dir = tmp(t), conceded = [], tries = {};
  const tables = createTables({ dir, retryMs: 1, tickMs: 10, readEnding: async () => null,
    openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:${19000 + i}/mcp` })), bridge: { bridge_jar: 'x.jar' }, close: async () => {}, endMatch: async () => true }),
    bridgeFactory: url => ({ url, call: async tool => { if (tool === 'concede') conceded.push(names[Number(url.match(/:1900(\d)/u)[1])]); return {}; } }),
    play: async o => { tries[o.seatName] = (tries[o.seatName] ?? 0) + 1; return { events: 1, totals: { think_ms: [], outcomes: {} }, ledger: null, ...await acts[o.seatName]({ o, emit: o.control.onEvent, stopped: () => o.control.shouldStop(), tries: tries[o.seatName] }) }; }, ...options });
  const out = tables.start({ chairs: [...names.map(name => ({ name, deck: deck(name), plays: 'test', deckFile: 'x', pilot: { provider: 'local', model: 'test', maxTokens: 100, call: () => name === silent ? new Promise(() => {}) : Promise.resolve({ content: '{}' }) } })),
    ...bots.map(name => ({ name, bot: true, plays: 'XMage', deck: deck(name), deckFile: 'x' }))] });
  return { tables, conceded, tries, ...out };
}
const lost = async ({ emit }) => ({ endReason: 'player_dead', winner: 'opponent' });

test('an event nobody labelled reaches the operator only', () => {
  const e = createTableEvents({ names: NAMES });
  e.emit('forgot', { hand: 'secret' });
  e.emit('plan', { think: 'mine' }, { audience: 'private', to: 'Codex' });
  e.emit('log', { text: 'hello' }, { audience: 'public' });
  const types = who => e.since(who).map(x => x.type);
  assert.deepEqual(types(null), ['log']);
  assert.deepEqual(types('Gemma'), ['log']);
  assert.deepEqual(types('Codex'), ['plan', 'log']);
  assert.deepEqual(types('operator'), ['forgot', 'plan', 'log']);
  assert.throws(() => e.emit('x', {}, { audience: 'private' }), /whose/u);
  assert.throws(() => e.emit('x', {}, { audience: 'everyone' }), /not everyone/u);
});

test('the public log never names a drawn card, and one line is told once', () => {
  const lines = [], log = createPublicLog({ names: ['Ann', 'Bob', 'Cat'], publish: l => lines.push(l.text) });
  const said = me => `Turn 1 (Ann):\n    - Ann drew ${me === 'Ann' ? 'Black Lotus' : 'a card'}\n    - Ann drew ${me === 'Ann' ? 'Mox' : 'a card'}\n    - Bob drew ${me === 'Bob' ? 'Island' : 'a card'}\n    - A spell was countered\n`;
  for (const me of ['Ann', 'Bob', 'Cat']) log.hear(me, said(me));
  assert.deepEqual([...lines].sort(), ['A spell was countered', 'Ann drew a card', 'Ann drew a card', 'Bob drew a card']);
  // Bob told Ann's part. When he leaves, Cat goes on from the same place.
  log.left('Bob');
  log.hear('Cat', '    - Ann played Swamp\n');
  assert.equal(lines.filter(l => l === 'Ann played Swamp').length, 1);
  log.restart('Cat');
  log.hear('Cat', `${said('Cat')}    - Ann played Swamp\n    - Ann cast Ritual\n`);
  assert.equal(lines.length, 6);
  assert.equal(lines.at(-1), 'Ann cast Ritual');
});

test('the public board has no hand and no name on a face-down card', () => {
  const views = ['Gemma', 'Codex'].map((name, i) => ({ name, at: i, board: board(name).map(p => ({ ...p, battlefield: [{ id: 'p9', name: p.name === name ? 'Exalted Angel' : 'Morph', face_down: true, tapped: false }] })) }));
  const text = JSON.stringify(publicBoard(views, NAMES));
  assert.doesNotMatch(text, /secret|Angel|"hand"/u);
  assert.equal(publicBoard(views, NAMES).length, 4);
  // The last seat still watching is drawn from its own view, still without the hand.
  assert.doesNotMatch(JSON.stringify(publicBoard([views[0]], ['Gemma'])), /secret|Angel/u);
  // Somebody who died earlier no longer sees what happens, so the board doesn't freeze at their last look.
  const [gemma, codex] = views.map((v, i) => ({ ...v, out: i === 1, at: i ? 1 : 9, board: v.board.map(p => ({ ...p, life: i ? 41 : 14 })) }));
  const late = publicBoard([gemma, codex], NAMES);
  assert.deepEqual(late.map(p => p.life), NAMES.map(() => 14));
  assert.doesNotMatch(JSON.stringify(late.find(p => p.name === 'Gemma')), /secret|Angel|"hand"/u);
});

test('each key opens its own seat and nothing else', async t => {
  let go; const gate = new Promise(r => { go = r; });
  const act = name => async ({ emit }) => {
    emit('observation', { observation: { board: board(name), turn: 3 }, ledger: null });
    emit('decision', { row: { n: 1, message: 'Play?', outcome: 'chose', attempts: [{ parsed: { why: `${name} reasons` } }] }, totals: {}, ledger: null });
    await gate;
    return name === 'Codex' ? { endReason: 'game_over', winner: 'steve' } : lost({ emit });
  };
  const g = deal(t, Object.fromEntries(NAMES.map(n => [n, act(n)])));
  await until(() => g.tables.view(g.operator_key).seats?.every(s => s.last));
  assert.equal(new Set([g.operator_key, ...Object.values(g.keys)]).size, 5);
  const open = JSON.stringify(g.tables.view());
  assert.doesNotMatch(open, /secret|reasons/u);
  for (const name of NAMES) {
    const mine = JSON.stringify(g.tables.view(g.keys[name]));
    assert.match(mine, new RegExp(`${name} secret`, 'u'));
    assert.match(mine, new RegExp(`${name} reasons`, 'u'));
    for (const other of NAMES.filter(n => n !== name)) assert.doesNotMatch(mine, new RegExp(`${other} (?:secret|reasons)`, 'u'));
    assert.doesNotMatch(mine, new RegExp(Object.values(g.keys).join('|'), 'u'));
  }
  const all = JSON.stringify(g.tables.view(g.operator_key));
  for (const name of NAMES) assert.match(all, new RegExp(`${name} secret`, 'u'));
  assert.throws(() => g.tables.view('guess'), /doesn’t open/u);
  await assert.rejects(() => g.tables.stop(g.keys.Codex), /Only whoever dealt/u);
  go();
  await g.done;
  assert.equal(g.tables.view().table.result.winner, 'Codex');
  // Nothing on disk holds a key.
  const read = d => fs.readdirSync(d, { withFileTypes: true }).map(f => f.isDirectory() ? read(path.join(d, f.name)) : fs.readFileSync(path.join(d, f.name), 'utf8')).join('\n');
  assert.doesNotMatch(read(g.folder), new RegExp([g.operator_key, ...Object.values(g.keys)].join('|'), 'u'));
});

test('every seat has a record of its own, and the winner is written the same in all of them', async t => {
  const g = deal(t, { Gemma: lost, Codex: async () => { await new Promise(r => setTimeout(r, 20)); return { endReason: 'game_over', winner: 'steve' }; }, Claude: lost, Brad: lost });
  await g.done;
  const table = JSON.parse(fs.readFileSync(path.join(g.folder, 'table.json'), 'utf8'));
  assert.deepEqual([table.result.winner, table.result.complete, table.result.counts], ['Codex', true, true]);
  assert.deepEqual(table.result.standings.map(s => s.place), [4, 1, 3, 2]);
  for (const s of table.seats) {
    const r = JSON.parse(fs.readFileSync(path.join(g.folder, s.record, 'result.json'), 'utf8')), meta = JSON.parse(fs.readFileSync(path.join(g.folder, s.record, 'meta.json'), 'utf8'));
    assert.equal(meta.player, s.name);
    assert.equal(r.table.winner, 'Codex');
    assert.equal(r.winner, s.name === 'Codex' ? 'steve' : 'opponent');
  }
});

test('a seat whose brain fails twice plays on', async t => {
  const g = deal(t, { Gemma: async ({ tries }) => tries < 3 ? { endReason: 'model_unreachable', modelError: 'no reply' } : { endReason: 'game_over', winner: 'steve' }, Codex: lost, Claude: lost, Brad: lost });
  await g.done;
  assert.equal(g.tries.Gemma, 3);
  const { result } = g.tables.view().table;
  assert.deepEqual([result.winner, result.counts, g.conceded.length], ['Gemma', true, 0]);
});

test('a seat that keeps failing concedes, the others play on, and the game is marked', async t => {
  const g = deal(t, { Gemma: async () => { throw new Error('the model fell over'); }, Codex: lost, Claude: async ({ stopped }) => { await new Promise(r => setTimeout(r, 60)); assert.equal(stopped(), false); return { endReason: 'game_over', winner: 'steve' }; }, Brad: lost });
  await g.done;
  assert.equal(g.tries.Gemma, 3);
  assert.deepEqual(g.conceded, ['Gemma']);
  const { result, chairs } = g.tables.view().table;
  assert.deepEqual([result.winner, result.complete, result.counts], ['Claude', true, false]);
  assert.equal(chairs[0].status, 'gave up');
  // The others hear that a player left, never why.
  assert.doesNotMatch(JSON.stringify(g.tables.view(g.keys.Codex)), /fell over/u);
  assert.match(JSON.stringify(g.tables.view(g.operator_key)), /fell over/u);
});

test('a question left open too long concedes for that seat only', async t => {
  const g = deal(t, { Gemma: async ({ o }) => { await o.callModel({ messages: [] }); return { endReason: 'game_over', winner: 'steve' }; }, Codex: lost, Claude: async () => { await new Promise(r => setTimeout(r, 150)); return { endReason: 'game_over', winner: 'steve' }; }, Brad: lost },
    { quietMs: 40, silent: 'Gemma' });
  await g.done;
  assert.deepEqual([g.conceded, g.tries.Gemma], [['Gemma'], 1]);
  const { result } = g.tables.view().table;
  assert.deepEqual([result.winner, result.counts], ['Claude', false]);
  assert.match(JSON.stringify(g.tables.view(g.operator_key).seats[0].incidents), /quiet/u);
});

test('a table with a bot left standing says the bot won', async t => {
  const g = deal(t, { Gemma: lost, Codex: lost }, { names: ['Gemma', 'Codex'], bots: ['Ember'] });
  await g.done;
  assert.equal(g.tables.view().table.result.winner, 'Ember');
  assert.deepEqual(g.tables.view().table.chairs.map(c => c.status), ['out', 'out', 'won']);
});

test('stopping leaves no winner, and a second table can’t start under the first', async t => {
  const hold = async ({ stopped }) => { while (!stopped()) await new Promise(r => setTimeout(r, 5)); return { endReason: 'stopped', winner: 'unknown' }; };
  const g = deal(t, Object.fromEntries(NAMES.map(n => [n, hold])));
  await until(() => g.tables.view().table.status === 'playing');
  assert.throws(() => g.tables.start({ chairs: [] }), /already being played/u);
  await g.tables.stop(g.operator_key);
  await g.done;
  const { result, status } = g.tables.view().table;
  assert.deepEqual([status, result.winner, result.counts, g.conceded.length], ['stopped', null, false, 0]);
});

test('a bridge that closed because the game ended is the end, not a failure', async () => {
  const gone = { call: async () => { throw new Error('ECONNREFUSED'); } };
  assert.equal((await endingBridge(gone, { over: async () => true }).call('x')).game_over, true);
  await assert.rejects(() => endingBridge(gone, { over: async () => false }).call('x'), /ECONNREFUSED/u);
  assert.equal((await endingBridge({ call: async () => { throw new Error('Bridge processor is shut down'); } }, { over: async () => false }).call('x')).game_over, true);
});

test('places are only given to players who were seen to leave', () => {
  assert.deepEqual(standings({ names: NAMES, winner: 'Brad', outs: ['Codex', 'Gemma'] }).map(s => s.place), [3, 4, 2, 1], 'the last to die is second even if nobody was left to see it');
  assert.deepEqual(standings({ names: NAMES, winner: 'Brad', outs: ['Codex'] }).map(s => s.place).filter(p => p === null).length, 2, 'with two missing, nobody is guessed');
});

test('every chair is pinned the same way, and a mix that can’t be dealt says why', async () => {
  const pinned = [];
  const deps = { workshop: { deckChoices: () => [], resolveDeck: ref => deck(ref) }, directory: () => 'x', prepare: d => `${d.name}.dck`, rules: () => null, recallConfig: () => ({}), readDeckMemory: () => ({ revision: 7 }),
    snapshotKnowledge: () => [{ id: 'k', revision: 1 }], pinPilot: async (provider, model) => { pinned.push(model); return { provider, model, maxTokens: 9, call: async () => ({}) }; } };
  const chair = (name, more = {}) => ({ name, deck: name, plays: 'model', provider: 'local', model: 'gemma', ...more });
  const { chairs, setup } = await pinTable({ chairs: [chair('Steve', { memory: { deck: true, knowledge: true } }), chair('Gemma'), chair('Codex', { provider: 'openai', model: 'gpt' }), { name: 'Ember', deck: 'e', plays: 'bot' }] }, deps);
  assert.deepEqual(chairs.map(c => c.plays), ['gemma', 'gemma', 'gpt', 'XMage']);
  assert.deepEqual(chairs.map(c => c.memory?.revision), [7, 0, 0, undefined]);
  assert.deepEqual(chairs.map(c => c.memory?.library.length), [1, 0, 0, undefined]);
  assert.ok(setup.pinnedPrompts.system);
  const refuse = (input, why) => assert.rejects(() => pinTable(input, deps), why);
  await refuse({ chairs: [chair('Gemma')] }, /2 to 4/u);
  await refuse({ format: 'modern', chairs: [chair('Ann'), chair('Bob'), chair('Cat')] }, /Modern is for two/u);
  await refuse({ chairs: [chair('Gemma'), chair('Gemma')] }, /called Gemma/u);
  await refuse({ chairs: [chair('Gemma'), chair('Oss', { model: 'oss' })] }, /one local model/u);
  await refuse({ chairs: [chair('Gemma'), chair('Brad', { plays: 'ghost' })] }, /needs a player/u);
  await refuse({ chairs: [chair('Ann', { plays: 'person' }), chair('Brad', { plays: 'person' })] }, /One person/u);
  const [me] = (await pinTable({ chairs: [chair('Brad', { plays: 'person', provider: undefined }), chair('Gemma')] }, deps)).chairs;
  assert.deepEqual([me.person, me.harness, me.pilot.provider, me.memory.revision], [true, 'direct', 'person', 0]);
  const agents = (await pinTable({ chairs: [chair('Claude', { plays: 'agent', model: 'claude' }), chair('Codex', { plays: 'agent', harness: 'reasoning' })] }, deps)).chairs;
  assert.deepEqual(agents.map(c => [c.agent, c.harness, c.pilot.model]), [[true, 'direct', 'claude'], [true, 'reasoning', 'gemma']]);
});

test('a table of three is told there are two opponents', () => {
  const pod = n => matchupLine(buildMatchup({ format: 'commander', deck: deck('a'), opponent: deck('b'), pod: NAMES.slice(0, n).map(player => ({ player, deck: deck(player) })) }));
  assert.match(pod(2), /three-player Commander game, free-for-all: you and two opponents/u);
  assert.match(pod(3), /four-player Commander game, free-for-all: you and three opponents/u);
});

/** Two agents playing direct, on a made-up bridge that asks each one question and then ends the game. */
function agentsTable(t, { harness = 'direct', quietMs = 5000, person = null } = {}) {
  const asked = { Ann: 0, Bob: 0 }, sent = [], over = new Set(), names = ['Ann', 'Bob'];
  const seat = name => ({
    call: async (tool, args) => {
      if (tool === 'concede') { over.add(name); return {}; }
      if (tool === 'get_action_choices') return over.has(name) ? { game_over: true } : { action_pending: true, action_type: 'GAME_ASK', message: `Mulligan, ${name}?`, response_type: 'boolean', context: 'T1 Main (Ann)' };
      if (tool === 'choose_action') { sent.push([name, args.choice]); over.add(name); return { game_over: true }; }
      if (tool === 'get_game_state') return { available: true, snapshot_id: ++asked[name], turn: 1, players: names.map(n => ({ name: n, life: 40, hand_size: 1, battlefield: [], ...(n === name && { is_you: true, hand: [{ id: 'p1', name: `${n} secret` }] }) })) };
      return {};
    } });
  const tables = createTables({ dir: tmp(t), retryMs: 1, tickMs: 10, quietMs, readEnding: async () => ({ events: ['Ann has won the game', 'Bob has lost the game'], game_over: true }),
    openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:1900${i}/mcp` })), close: async () => {}, endMatch: async () => true }),
    bridgeFactory: url => seat(names[Number(/1900(\d)/u.exec(url)[1])]),
    ...(harness === 'reasoning' && { play: async o => { const r = await o.callModel({ messages: [{ role: 'user', content: 'You are Steve. Move?' }], phase: 'executor' }); sent.push([o.seatName, r.content]); return { endReason: 'game_over', winner: o.seatName === 'Ann' ? 'steve' : 'opponent', events: 1, ledger: null, totals: { think_ms: [], outcomes: {} } }; } }) });
  return { sent, tables, ...tables.start({ chairs: names.map(name => ({ name, deck: deck(name), plays: 'x', ...(name === person ? { person: true } : { agent: true }), harness, deckFile: 'x', pilot: agentPilot('x') })) }) };
}

test('two agents play direct, each from its own seat only', async t => {
  const g = agentsTable(t), mine = n => g.tables.view(g.keys[n]).you;
  await until(() => mine('Ann')?.seat?.prompt && mine('Bob')?.seat?.prompt);
  assert.match(JSON.stringify(mine('Ann')), /Ann secret/u);
  assert.doesNotMatch(JSON.stringify(g.tables.view(g.keys.Ann)), /Bob secret/u);
  assert.doesNotMatch(JSON.stringify(g.tables.view()), /secret|Mulligan/u);
  const id = mine('Ann').seat.prompt.id;
  assert.notEqual(id, mine('Bob').seat.prompt.id);
  await assert.rejects(() => g.tables.act(g.keys.Bob, { id, reply: { choice: 'no' } }), /passed/u);
  await assert.rejects(() => g.tables.act(null, { id, reply: { choice: 'no' } }), /plays by hand/u);
  await g.tables.act(g.keys.Ann, { flag: 'odd card' });
  assert.match(JSON.stringify(g.tables.view(g.operator_key).events), /odd card/u);
  assert.doesNotMatch(JSON.stringify(g.tables.view(g.keys.Bob)), /odd card/u);
  await g.tables.act(g.keys.Bob, { id: mine('Bob').seat.prompt.id, reply: { choice: 'no' } });
  await g.tables.act(g.keys.Ann, { id, reply: { choice: 'no' } });
  await g.done;
  const { result } = g.tables.view().table;
  assert.deepEqual([result.winner, result.counts, g.sent.length], ['Ann', true, 2]);
});

test('an agent that concedes is out, and that is not a fault', async t => {
  const g = agentsTable(t);
  await until(() => g.tables.view(g.keys.Bob).you?.seat?.prompt && g.tables.view(g.keys.Ann).you?.seat?.prompt);
  await g.tables.act(g.keys.Bob, { concede: true });
  await g.tables.act(g.keys.Ann, { id: g.tables.view(g.keys.Ann).you.seat.prompt.id, reply: { choice: 'no' } });
  await g.done;
  assert.deepEqual(g.tables.view().table.result.standings.map(s => s.place), [1, 2]);
  assert.equal(g.tables.view().table.result.counts, true);
});

test('an agent can answer through the reasoning, under its own name', async t => {
  const g = agentsTable(t, { harness: 'reasoning' }), ask = n => g.tables.view(g.keys[n]).you?.ask;
  await until(() => ask('Ann') && ask('Bob'));
  assert.match(ask('Bob').messages[0].content, /^You are Bob\. Move\?\n\n=== YOU MAY ALSO TALK/u);
  for (const n of ['Ann', 'Bob']) await g.tables.act(g.keys[n], { id: ask(n).id, content: `{"choice":"${n}"}` });
  await g.done;
  assert.equal(g.tables.view().table.result.winner, 'Ann');
});

test('an agent nobody seated yet has three times as long', async t => {
  const g = agentsTable(t, { quietMs: 60 });
  await until(() => g.tables.view(g.keys.Ann).you?.seat?.prompt);
  g.tables.sit(g.keys.Ann);
  await until(() => g.tables.view(g.operator_key).seats[0].incidents.length);
  assert.equal(g.tables.view(g.operator_key).seats[1].incidents.length, 0);
  await g.done;
  assert.equal(g.tables.view().table.result.counts, false);
});

test('a person has no clock, says where to stop, and sees only their own hand', async t => {
  const g = agentsTable(t, { quietMs: 40, person: 'Ann' }), ann = () => g.tables.view(g.keys.Ann);
  await until(() => ann().you?.seat?.prompt);
  g.tables.sit(g.keys.Bob);
  await until(() => g.tables.view(g.operator_key).seats[1].incidents.length);
  assert.equal(g.tables.view(g.operator_key).seats[0].incidents.length, 0, 'the agent timed out, the person did not');
  assert.equal(ann().table.chairs[0].person, true);
  assert.doesNotMatch(JSON.stringify(ann()), /Bob secret/u);
  await g.tables.act(g.keys.Ann, { prefs: { every: true, stops: ['End', 'nonsense'] } });
  assert.deepEqual(ann().you.prefs, { every: true, stops: ['End'] });
  await g.tables.act(g.keys.Ann, { id: ann().you.seat.prompt.id, reply: { choice: 'no' } });
  await g.done;
  assert.equal(g.tables.view().table.result.winner, 'Ann');
});
