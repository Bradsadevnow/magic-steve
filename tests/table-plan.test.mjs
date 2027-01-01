// New game at the Table (2026-12-30, Brad: one runner): who may sit where, what the server is asked for, and whose face
// goes on which chair. The rule that must hold: a model never plays without Steve's reasoning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AFTER_GAME, NOTES_FILE, castFor, chair, fresh, inviteFor, planGame, mcpInvite, connectStep, mixedUp, needsDoor, playerFor, reasons, SEATS, tableInvite } from '../public/js/table-plan.js';
import { grid, pastRuns, progress } from '../public/js/run-results.js';
import { guestReply } from '../tools/seat.mjs';

const decks = ['Jund', 'Merfolk', 'Tron', 'Burn', 'Mill'].map(name => ({ ref: `d:${name}`, name }));
const ready = { xmage: true, unsloth: true, hasOpenAi: true, local_default: 'gemma', local_models: ['gemma', 'oss'] };
const seat = (who, deck, more = {}) => ({ ...chair(who), decks: { modern: [].concat(deck ?? []).map(n => `d:${n}`), commander: [].concat(deck ?? []).map(n => `d:${n}`) }, ...more });
const table = (board, chairs, more = {}) => ({ ...fresh(), board, best: 1, ...more, chairs: { ...fresh().chairs, [board]: chairs } });
const plan = (s, extra) => planGame(s, { decks, ready, random: () => 0, ...extra });

test('a model always plays through Steve’s reasoning, whatever the chair says', () => {
  for (const ctl of ['local', 'api']) assert.equal(reasons({ ctl, harness: 'direct' }), true);
  assert.equal(reasons({ ctl: 'agent', harness: 'direct' }), false);
  assert.equal(reasons({ ctl: 'human' }), false);
  const p = plan(table('duel', [seat('gemma', 'Jund', { harness: 'direct' }), seat('codex', 'Tron')]));
  assert.deepEqual([p.body.provider, p.body.opponent_name], ['local', 'Codex']);
});

test('two players always make a match, even for one game', () => {
  const one = plan(table('duel', [seat('steve', 'Jund'), seat('brad', 'Merfolk')]));
  assert.deepEqual([one.action, one.body.best_of], ['match', 1]);
  assert.deepEqual([one.body.steve, one.body.opponent, one.body.opponent_pilot, one.body.provider, one.body.run, one.body.deck_memory, one.body.shared], ['d:Jund', 'd:Merfolk', 'brad', 'local', 'benchmark', 'empty', false]);
  assert.equal(one.body.opponent_name, undefined);
  assert.equal(plan(table('duel', [seat('steve', 'Jund'), seat('brad', 'Merfolk')], { best: 3 })).action, 'match');
  const two = plan(table('duel', [seat('claude', 'Jund'), seat('codex', 'Tron')]));
  assert.deepEqual([two.action, two.body.provider, two.body.model, two.body.opponent_name, two.body.best_of], ['match', 'agent', 'claudecode', 'Codex', 1]);
});

test('Steve’s reasoning may sit in either chair, and its deck and face go with it', () => {
  const p = plan(table('duel', [seat('codex', 'Tron'), seat('gpt', 'Jund')]));
  assert.deepEqual([p.body.steve, p.body.opponent, p.body.provider, p.at.steve], ['d:Jund', 'd:Tron', 'openai', 1]);
  assert.deepEqual([p.cast.faces.steve.name, p.cast.faces.guest.name, p.cast.flip], ['GPT', 'Codex', true]);
});

test('chairs the server can’t deal yet say why and post nothing', () => {
  const why = (a, b) => { const p = plan(table('duel', [a, b])); assert.equal(p.body, undefined); return p.why; };
  assert.match(why(seat('gemma', 'Jund', { model: 'oss' }), seat('steve', 'Tron')), /one local model loaded/u);
  assert.match(why(seat('claude', 'Jund'), seat('gpt', 'Tron')), /Set ClaudeCode to play on its own/u);
  assert.match(plan(table('duel', [seat('gemma', 'Jund'), seat('gpt', 'Tron')]), { ready: { ...ready, hasOpenAi: false } }).why, /OpenAI key/u);
  assert.match(why(seat('codex', 'Jund'), seat('brad', 'Tron')), /One chair needs Steve’s reasoning/u);
  assert.match(why(seat('claude', 'Jund'), seat('xmage', 'Tron')), /can’t play an XMage bot/u);
  assert.match(why(seat('steve', 'Jund'), seat('codex', 'Tron', { name: 'R2D2' })), /3 to 14 letters/u);
  assert.match(why(seat('steve', 'Jund'), seat('codex', 'Tron', { name: 'Brad' })), /not Steve or Brad/u);
  assert.match(plan(table('duel', [seat('steve', 'Jund'), seat('brad', 'Tron')]), { ready: { ...ready, xmage: false } }).why, /XMage isn’t running/u);
  assert.match(plan(table('duel', [seat('steve', 'Jund'), seat('brad', 'Tron')]), { ready: { ...ready, local_default: null } }).why, /Unsloth/u);
  assert.ok(!SEATS.bench[0].includes('human'));
});

test('Gemma against GPT: Steve’s reasoning in both chairs, each with its own brain, and deck notes stay parked', () => {
  const p = plan(table('duel', [seat('gemma', 'Jund', { mem: 'deck' }), seat('gpt', 'Tron', { mem: 'shared', social: 'read' })], { best: 3 }));
  assert.deepEqual([p.action, p.body.provider, p.body.opponent_pilot, p.body.deck_memory, p.body.shared, p.body.best_of], ['match', 'local', 'steven', 'empty', false, 3]);
  assert.deepEqual(p.body.opponent_brain, { provider: 'openai', deck_memory: 'empty', shared: false });
  assert.deepEqual([p.body.players.steve.memory, p.body.players.guest.memory], ['write', 'read']);
  assert.deepEqual([p.cast.faces.steve.name, p.cast.faces.guest.name], ['Craig', 'GPT']);
  const bench = plan(table('bench', [seat('gpt', ['Jund', 'Mill']), seat('gemma', 'Tron')], { shape: 'roulette' }));
  assert.deepEqual([bench.action, bench.pairs, bench.body.provider, bench.body.opponent_brain.provider], ['runs', 2, 'openai', 'local']);
  const mirror = plan(table('duel', [seat('gemma', 'Jund', { model: 'oss' }), seat('steve', 'Tron', { model: 'oss' })]));
  assert.deepEqual([mirror.body.opponent_pilot, mirror.body.model, mirror.body.opponent_brain.model], ['steven', 'oss', 'oss']);
});

test('an empty chair gets a random deck nobody else holds, and a bench never guesses', () => {
  const p = plan(table('pod', [seat('steve', 'Jund'), seat('xmage'), seat('xmage', 'Merfolk'), seat('xmage')]));
  const all = [p.body.steve, p.body.opponent, ...p.body.pod_opponents];
  assert.equal(new Set(all).size, 4);
  assert.deepEqual([p.action, p.body.pod, p.body.format, p.body.pod_opponents[0]], ['deal', true, 'commander', 'd:Merfolk']);
  assert.match(plan(table('bench', [seat('gemma', 'Jund'), seat('xmage')])).why, /at least one deck/u);
});

test('the bench runs every pairing with its own settings', () => {
  const s = table('bench', [seat('gemma', ['Jund', 'Tron'], { mem: 'both' }), seat('xmage', ['Burn', 'Mill', 'Merfolk'])], { shape: 'matrix', best: 5, repeat: true });
  s.test = { mode: 'autonomous', temperature: 0.7, rules: false, tactical: 'off' };
  const p = plan(s);
  assert.equal(p.pairs, 6);
  assert.deepEqual({ ...p.body, steves: p.body.steves.length, opponents: p.body.opponents.length }, { format: 'modern', provider: 'local', opponent_pilot: 'xmage', run: 'autonomous', temperature: 0.7, rules: false, tactical_review: 'off', deck_memory: 'empty', shared: false, steves: 2, opponents: 3, repeat: true, best_of: 5 });
  assert.equal(plan({ ...s, shape: 'gauntlet' }).pairs, 3, 'a gauntlet uses only the first deck of a chair that holds one');
  const batch = plan({ ...s, shape: 'batch', games: 12 });
  assert.deepEqual([batch.body.games, batch.body.best_of], [12, undefined]);
  const pods = plan({ ...s, shape: 'batch', podBatch: true, format: { duel: 'modern', bench: 'commander' } });
  assert.deepEqual([pods.body.pod, pods.body.count, pods.body.steve], [true, 10, 'd:Jund']);
});

test('the picked faces go on the game they were picked for and no other', () => {
  const at = Date.parse('2026-12-30T18:00:00Z');
  const cast = { ...plan(table('duel', [seat('codex', 'Tron'), seat('gpt', 'Jund')])).cast, at, match: 'm1' };
  const game = { id: 'g1', deck: 'Jund', opponent_deck: 'Tron', opponent_name: 'Codex', started_at: '2026-12-30T18:01:00Z' };
  const match = { id: 'm1', phase: 'playing', current: 'g1', games: [] };
  assert.equal(castFor(cast, { game, match }), cast);
  assert.equal(castFor(cast, { game: null, match: { ...match, phase: 'waiting', current: null } }), cast);
  assert.equal(castFor(cast, { game, match: { ...match, id: 'm2' } }), null);
  const lone = { ...cast, match: null };
  assert.equal(castFor(lone, { game }), lone);
  assert.equal(castFor(lone, { game: { ...game, started_at: '2026-12-30T17:00:00Z' } }), null, 'an older game keeps its own faces');
  assert.equal(castFor(lone, { game: { ...game, opponent_name: undefined } }), null);
  assert.equal(castFor(null, { game }), null);
});

test('an invite names the real command for its chair, and its examples are moves the script takes', () => {
  const guest = inviteFor('guest', { name: 'Codex', other: 'Gemma', script: 'C:/x/tools/seat.mjs' });
  assert.match(guest, /^node C:\/x\/tools\/seat\.mjs guest$/mu);
  assert.doesNotMatch(guest, /--port/u);
  for (const [, words] of [...guest.matchAll(/`((?:play|yes|no|attack|block|endturn)\b[^`]*)`/gu)]) { const [verb, arg] = words.split(' '); assert.ok(guestReply([verb, arg].filter(Boolean), {}), words); }
  const steve = inviteFor('steve', { name: 'Claude', other: 'Codex', script: 'C:/my files/seat.mjs', port: '3750' });
  assert.match(steve, /^node "C:\/my files\/seat\.mjs" --port 3750 steve answer\.json$/mu);
});

test('results read old and new runs, and keep names out of the markup', () => {
  const settings = { model: 'x/gemma-GGUF', seats: { steve: { name: 'Jund' }, opponent: { name: '<b>Tron' } } };
  const old = { id: 'r1', status: 'finished', started_at: '2026-12-20T00:00:00Z', setup: { steve: 'a', opponent: 'b', count: 2, run: 'benchmark' }, settings, games: [{ id: 'g', status: 'completed', winner: 'steve' }] };
  assert.match(grid(old), /1–0<small>100%/u);
  const now = { id: 'r2', status: 'running', current: 'g9', started_at: '2026-12-21T00:00:00Z', setup: { steves: ['a'], opponents: ['b', 'c'], best_of: 3, run: 'benchmark' }, settings, games: [{ id: 'g', status: 'completed', winner: 'steve' }],
    matches: [{ ref: 'b', name: 'Tron', steve_name: 'Jund', steve: 1, opponent: 0, games: ['g'], status: 'playing' }, { ref: 'c', name: 'Mill', steve_name: 'Jund', steve: 0, opponent: 0, games: [], status: 'pending' }] };
  assert.equal(progress(now).title, 'Jund vs Tron · game 2 of best of 3 (1–0)');
  const html = pastRuns([now, old], 'r1');
  assert.ok(!html.includes('<b>Tron'));
  assert.ok(!html.includes('data-again="r2"') && html.includes('data-again="r1"'), 'a run that is going can’t be set up again');
});

test('a pod seats any mix of four, each with a name, a deck and a brain of its own', () => {
  const p = plan(table('pod', [seat('brad', 'Jund'), seat('gpt', 'Tron', { mem: 'both' }), seat('claude'), seat('xmage')]));
  assert.equal(p.action, 'table');
  const [brad, gpt, claude, bot] = p.body.chairs;
  assert.deepEqual([brad.plays, gpt.plays, gpt.provider, claude.plays, claude.harness, bot.plays], ['person', 'model', 'openai', 'agent', 'reasoning', 'bot']);
  assert.deepEqual(gpt.player, { id: 'gpt', name: 'GPT', app: null, memory: 'write' });
  assert.deepEqual([brad.player.memory, bot.player, gpt.memory], ['off', undefined, undefined]);
  assert.equal(new Set(p.body.chairs.map(c => c.deck)).size, 4);
  assert.deepEqual([p.cast.person, p.cast.names, p.cast.faces.GPT.face], ['Brad', ['Brad', 'GPT', 'ClaudeCode', 'XMage'], '🐙']);
  const bots = plan(table('pod', [seat('gpt'), seat('codex'), seat('xmage'), seat('xmage')])).body.chairs.map(c => c.name);
  assert.equal(new Set(bots).size, 4, 'two bots get names of their own');
});

test('a pod that can’t be dealt says why', () => {
  const why = (...chairs) => plan(table('pod', chairs)).why;
  assert.match(why(seat('brad'), seat('xmage'), seat('xmage'), seat('xmage')), /need a model across/u);
  assert.match(why(seat('brad'), seat('brad', null, { name: 'Ann' }), seat('gpt'), seat('codex')), /one chair/u);
  assert.match(why(seat('brad'), seat('gpt'), seat('gpt'), seat('codex')), /GPT can’t hold two chairs/u);
  assert.match(why(seat('brad'), seat('gemma'), seat('steve', null, { model: 'oss' }), seat('codex')), /one local model/u);
  assert.match(why(seat('brad', null, { name: 'B2' }), seat('gpt'), seat('claude'), seat('codex')), /3 to 14 letters/u);
});

test('a pod invite carries that chair’s key and how it answers', () => {
  const ask = { name: 'Codex', others: ['Claude', 'GPT', 'Brad'], deck: 'Tron', key: 'k1', script: 'C:/x/seat.mjs' };
  assert.match(tableInvite(ask), /four-player game of Commander against Claude, GPT and Brad/u);
  assert.match(tableInvite(ask), /node C:\/x\/seat\.mjs table --key k1\n/u);
  for (const reasoning of [true, false]) for (const text of [tableInvite({ ...ask, reasoning }), mcpInvite({ ...ask, reasoning }), inviteFor(reasoning ? 'steve' : 'guest', { name: 'A', other: 'B', script: 'x.mjs' })]) assert.ok(text.endsWith(`\n- ${AFTER_GAME}`), 'every AI is told to keep its own memories');
  for (const [text, has] of [[tableInvite(ask), true], [inviteFor('guest', { name: 'A', other: 'B', script: 'x.mjs' }), true], [mcpInvite(ask), false]]) assert.equal(text.includes(NOTES_FILE), has, 'only an agent with a shell can keep a file');
  assert.match(tableInvite({ ...ask, reasoning: true, port: '3750' }), /--port 3750 table --key k1 answer\.json/u);
});

test('an MCP invite carries one key and no commands', () => {
  const pod = mcpInvite({ name: 'Codex', others: ['Claude', 'GPT', 'Brad'], deck: 'Elves', key: 'k1' });
  assert.match(pod, /four-player game of Commander against Claude, GPT and Brad\. Everybody for themselves\. Your deck is Elves/u);
  assert.match(pod, /seat_key is k1\n/u);
  assert.doesNotMatch(pod, /node |--|ops/u);
  const duel = mcpInvite({ name: 'Claude', others: ['Codex'], key: 'k2', reasoning: true, game: 'a best of 3 match of Magic: The Gathering' });
  assert.match(duel, /a best of 3 match of Magic: The Gathering against Codex\. Play to win/u);
  assert.match(duel, /"ops"/u);
});

test('only a web app needs the door, and each app gets only its own way in', () => {
  assert.deepEqual(['claudeweb', 'chatgpt', 'claude', 'codex', 'gemini', 'gpt', 'brad'].map(who => needsDoor(chair(who))), [true, true, false, false, false, false, false]);
  assert.equal(connectStep('codex', { url: 'https://a.example/mcp' }), null);
  assert.equal(connectStep('chatgpt', { url: null }), null, 'no address before the door is open');
  assert.equal(connectStep('claude-web', { url: 'https://a.example/mcp' }).copy, 'https://a.example/mcp');
  assert.match(connectStep('claude-desktop', { script: 'C:/x/tools/seat.mjs' }).copy, /C:\/x\/tools\/mcp\.mjs/u);
});

test('a chair an older page called ClaudeWeb is ClaudeWeb, not Claude Code with its memories', () => {
  assert.equal(mixedUp(chair('claude')), null);
  assert.equal(mixedUp({ ...chair('claude'), name: 'Foxy' }), null, 'a new name alone changes nobody');
  assert.equal(mixedUp({ ...chair('claude'), name: 'ClaudeWeb' }), 'claudeweb');
  assert.equal(playerFor('claude-web', chair('claude')), 'claudeweb', 'another app is another player');
  assert.equal(playerFor('mcp', chair('claude')), null);
  assert.equal(playerFor('claude-web', { ...chair('claude'), id: 'p-abc' }), null, 'a player you made stays who it is');
});

test('a player keeps its memories through a new name, and can’t play itself', () => {
  const p = plan(table('duel', [seat('claude', 'Jund', { name: 'Foxy' }), seat('claudeweb', 'Tron')]));
  assert.deepEqual(p.body.players, { steve: { id: 'claude-code', name: 'Foxy', app: 'claude-code', memory: 'write' }, guest: { id: 'claude-web', name: 'ClaudeWeb', app: 'claude-web', memory: 'write' } });
  assert.match(plan(table('duel', [seat('claude', 'Jund'), seat('claude', 'Tron', { name: 'Twin', harness: 'direct' })])).why, /can’t hold both chairs/u);
});

test('Craig and CraigTwo are one model and two players, each with their own memories', () => {
  const duel = plan(table('duel', [seat('gemma', 'Jund'), seat('craigtwo', 'Tron')]));
  assert.equal(duel.why, undefined);
  assert.deepEqual([duel.body.players.steve.id, duel.body.players.guest.id], ['gemma', 'craigtwo']);
  const pod = plan(table('pod', [seat('gemma'), seat('craigtwo'), seat('gpt'), seat('codex')]));
  assert.equal(pod.why, undefined);
  assert.deepEqual(pod.body.chairs.map(c => c.player.id), ['gemma', 'craigtwo', 'gpt', 'codex']);
});
