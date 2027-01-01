// The Beef Ledger (2026-12-31): what may be written, who reads it, and what it rests on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { aloud, beefLine, beefOf, beefStory, beefTab, beefTags, worthIt } from '../public/js/beef-board.js';
import { mcpInvite, planGame, fresh, tableInvite } from '../public/js/table-plan.js';
import { createBeefLedger } from '../server/magic/beef-ledger.mjs';
import { parseReply, validateReply } from '../server/magic/decide.mjs';
import { buildEpisode } from '../server/magic/episode.mjs';
import { tableDoor } from '../server/magic/mcp-doors.mjs';
import { createMcpSeats } from '../server/magic/mcp-seat.mjs';
import { createPlayerMemory } from '../server/magic/player-memory.mjs';
import { atTable } from '../server/magic/seat-client.mjs';
import { createTables } from '../server/magic/tables.mjs';

// The words XMage's own log uses: whose turn it was, never who did it.
const LOG = [{ n: 1, type: 'talk', line: 1, player: 'Codex', text: 'Deal, Claude. I leave you alone.', round: 3 }, { n: 2, type: 'log', text: 'Claude lost 7 life', turn: 14, active: 'Codex' },
  { n: 3, type: 'log', text: 'Claude drew a card', turn: 14, active: 'Codex' }, { n: 4, type: 'log', text: 'Sol Ring [abc] was destroyed (GPT)', turn: 15, active: 'Claude' }];
const ledger = (more = {}) => { const events = structuredClone(LOG), heard = []; return { events, heard, ...createBeefLedger({ players: ['Claude', 'Codex', 'GPT'], history: () => events, onEntry: e => heard.push(e), ...more }) }; };

test('an entry rests on a line its player saw, and the words are kept with it', () => {
  const l = ledger({ notes: () => [{ id: 'm-1', text: 'Codex breaks deals.', about: ['Codex'] }] }), b = { player: 'codex', stands: 'beef', why: 'Took my deal, then hit me' };
  for (const [e, why] of [[{ ...b, because: 'L99' }, /no L99/u], [{ ...b, stands: 'purple' }, /one of beef/u], [{ ...b, player: 'Claude', because: 'L2' }, /name one of/u],
    [{ ...b, because: ['L4'] }, /nothing to do with Codex/u], [{ ...b, why: '', because: 'L2' }, /say why/u]]) assert.match(l.write('Claude', e).refused.join(), why);
  assert.match(l.block('Claude'), /wasn't kept[\s\S]*say why/u);
  assert.deepEqual(l.write('Claude', [{ ...b, because: '[t1], L2, M1', angle: 'wait' }], { round: 4 }), { saved: ['Codex'], refused: [] });
  assert.deepEqual(l.heard[0].because.map(r => r.text), ['Codex, round 3: "Deal, Claude. I leave you alone."', "on Codex's turn: Claude lost 7 life", 'Codex breaks deals.']);
  assert.equal(l.heard[0].because[2].memory, 'm-1');
  l.write('Claude', { ...b, because: ['T1', 'L2', 'M1'] }); assert.equal(l.heard.length, 1, 'the same again is no news');
  l.write('Claude', { player: 'Codex', angle: 'strike first' });
  const row = l.rows('Claude').Codex; assert.deepEqual([row.stands, row.why, row.because.length, row.angle], ['beef', b.why, 3, 'strike first'], 'what wasn’t sent stays');
  assert.deepEqual(l.write('Claude', { player: 'GPT', stands: 'even', why: 'Nothing yet' }).saved, ['GPT'], 'even needs no receipt');
  assert.equal(l.closing('Claude').split('\n')[0], '  Codex: beef. Took my deal, then hit me [T1, L2]');
});

test('the ledger shows what happened since, leaves out a player who is gone, and is its owner’s alone', () => {
  const l = ledger(), first = l.block('Claude');
  assert.match(first, /Codex: nothing written yet\.\n {6}So far:\n {6}\[T1\] Codex, round 3[^\n]*\n {6}\[L2\] on Codex's turn: Claude lost 7 life\n {2}GPT: nothing/u);
  assert.match(first, /\[L4\] on Claude's turn: Sol Ring was destroyed \(GPT\)/u); assert.doesNotMatch(first, /drew a card/u);
  l.write('Claude', { player: 'Codex', stands: 'beef', why: 'Hit me', because: 'L2' });
  assert.doesNotMatch(l.block('Claude'), /\n {6}\[L2\]/u);
  l.events.push({ n: 5, type: 'log', text: 'Claude lost 3 life', turn: 18, active: 'Codex' });
  assert.match(l.block('Claude'), /Since then:\n {6}\[L5\]/u);
  assert.doesNotMatch(l.block('Codex') + l.block('GPT'), /Hit me/u);
  l.left('Codex'); assert.doesNotMatch(l.block('Claude'), /Codex/u); assert.match(l.write('Claude', { player: 'Codex', stands: 'even', why: 'x' }).refused[0], /out of the game/u);
});

const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };
const shut = { seatOf: () => null, call: () => { throw new Error('closed'); } };
/** Gemma is a model, Cody an agent playing direct, Brad a person, at a real table with a made-up game. */
function pod(t, { setup = {}, reply = () => '{"choice":"no"}', memories = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beef-')), names = ['Gemma', 'Cody', 'Brad'], calls = [], seats = {}, over = {}; t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tables = createTables({ dir, memories, retryMs: 1, tickMs: 100000, readEnding: async () => null, openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:${19200 + i}/mcp` })), bridge: {}, close: async () => {}, endMatch: async () => { over.Gemma?.({ endReason: 'stopped' }); } }),
    bridgeFactory: url => { const me = names[new URL(url).port - 19200]; return { url, call: async tool => (tool === 'get_action_choices' ? tables.view().table?.status === 'playing' && stopped.on ? { game_over: true } : me === 'Cody' ? { action_pending: true, action_type: 'GAME_ASK', message: 'Keep?', response_type: 'boolean', choices: [] } : { action_pending: false }
      : tool === 'get_game_state' ? { available: true, snapshot_id: Math.random(), turn: 1, players: names.map(name => ({ name, life: 40, battlefield: [], ...(name === me && { is_you: true, hand: [] }) })) } : {}) }; },
    play: o => { seats[o.seatName] = o; return new Promise(r => { over[o.seatName] = x => r({ events: 1, totals: { think_ms: [], outcomes: {} }, ledger: null, ...x }); }); } }), stopped = { on: false };
  const base = name => ({ name, deck: { name, id: name, draft: { commander: name, cards: [] } }, plays: 'x', deckFile: 'x', player: { id: name.toLowerCase(), name, app: null, memory: name === 'Brad' ? 'off' : 'write' } });
  const out = tables.start({ setup, chairs: [{ ...base('Gemma'), harness: 'reasoning', pilot: { provider: 'local', model: 'x', maxTokens: 9, call: async req => { calls.push(req); return { content: reply(req) }; } } }, { ...base('Cody'), agent: true, harness: 'direct', pilot: { provider: 'agent', model: 'x' } }, { ...base('Brad'), person: true, harness: 'direct', pilot: { provider: 'person', model: 'person', maxTokens: 0 } }] });
  t.after(async () => { stopped.on = true; if (tables.busy()) { await tables.stop(out.operator_key).catch(() => {}); const p = tables.view(out.keys.Cody).you.seat?.prompt; if (p) await tables.act(out.keys.Cody, { id: p.id, reply: { choice: 'yes' } }).catch(() => {}); await out.done; } });
  const app = createMcpSeats({ tables: tableDoor(tables), duel: shut, waitMs: 300 }), use = async (name, args) => { const { reply: r, delivered } = await app.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { seat_key: out.keys.Cody, ...args } } }); delivered?.(); return r.result.content[0].text; };
  const ask = async (extra = {}) => { await seats.Gemma.callModel({ messages: [{ role: 'system', content: 'You are Steve.' }, { role: 'user', content: 'Your move?' }], ...extra }); return calls.at(-1).messages[1].content; };
  return { tables, calls, seats, use, ask, dir, ...out };
}

test('a model and an agent each keep one at a real table, and neither ever reads the other’s', { timeout: 20000 }, async t => {
  const beef = { player: 'Cody', stands: 'beef', why: 'SECRET GEMMA REASON', because: ['T1'] };
  const d = pod(t, { reply: () => JSON.stringify({ ops: [], choice: 'no', beef: [beef] }), memories: createPlayerMemory({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'beefm-')) }) });
  await until(() => d.seats.Gemma);
  const sat = await d.use('take_seat'); assert.match(sat, /YOUR BEEF LEDGER[\s\S]*use the beef tool[\s\S]*QUESTION/u); assert.doesNotMatch(sat, /--why/u);
  await d.use('say', { text: 'You are next, Gemma' });
  assert.match(await d.ask({ phase: 'planning' }), /YOUR BEEF LEDGER[\s\S]*\[T1\] Cody[\s\S]*Your move\?[\s\S]*UPDATE YOUR BEEF LEDGER/u);
  assert.match(await d.ask(), /Cody: beef[^\n]*SECRET GEMMA REASON \[Cody, round 1: "You are next, Gemma"\]/u);
  assert.match(await d.use('beef', { player: 'Gemma', stands: 'beef', why: 'SECRET CODY REASON', because: 'L9999' }), /no L9999/u);
  assert.match(await d.use('beef', { player: 'Gemma', stands: 'they_owe_me', why: 'SECRET CODY REASON', because: 'T1' }), /updated\. Your question is still open/u);
  assert.doesNotMatch(await d.use('wait_for_question'), /BEEF LEDGER/u, 'once a round'); assert.match(await d.use('wait_for_question', { show_all: true }), /SECRET CODY REASON/u);
  await d.ask();
  assert.doesNotMatch(JSON.stringify(d.calls), /CODY REASON/u); assert.doesNotMatch(JSON.stringify(d.tables.view(d.keys.Cody)), /GEMMA REASON/u);
  for (const key of [null, d.keys.Brad]) assert.doesNotMatch(JSON.stringify(d.tables.view(key)), /SECRET/u, 'nobody watching, and not Brad while he plays');
  const seen = beefOf(d.tables.view(d.operator_key), ['Gemma', 'Cody', 'Brad']); assert.deepEqual([seen.on, seen.open, seen.rows[0][0].who, seen.news.length], [true, true, 1, 2]);
  // A person keeps one too (2027-01-01), by tapping. It is theirs alone, and the page shows it while they play.
  await d.tables.act(d.keys.Brad, { beef: [{ player: 'Cody', stands: 'beef', why: 'SECRET BRAD REASON' }] });
  await assert.rejects(d.tables.act(d.keys.Brad, { beef: [{ player: 'Brad', stands: 'beef', why: 'x' }] }), /wasn't changed/u);
  const own = beefOf(d.tables.view(d.keys.Brad), ['Gemma', 'Cody', 'Brad']); assert.deepEqual([own.open, own.mine, own.rows[2][0].who, own.rows[0], own.news.length], [false, 2, 1, null, 1]);
  await d.ask(); assert.doesNotMatch(JSON.stringify([d.calls, d.tables.view(d.keys.Cody), d.tables.view(null)]), /BRAD REASON/u);
  const said = []; await atTable({ flags: { key: d.keys.Cody, why: 'We good', because: 'T1' }, words: ['beef', 'Gemma', 'allies'], until: 0, print: x => said.push(x), storeFor: () => ({ load: () => ({}), save() {} }), api: async (p, body) => (p.endsWith('/act') ? d.tables.act(d.keys.Cody, body) : d.tables.view(d.keys.Cody)) });
  assert.match(said[0], /updated/u); assert.equal(d.tables.view(d.keys.Cody).you.beef.Gemma.stands, 'allies');
});

test('with it off nothing mentions it, and a reply that carries it is still just a move', { timeout: 20000 }, async t => {
  const d = pod(t, { setup: { beef: false } }); await until(() => d.seats.Gemma);
  assert.doesNotMatch(await d.ask() + await d.use('take_seat'), /beef/iu); assert.match(await d.use('beef', { player: 'Gemma', stands: 'even', why: 'x' }), /no Beef Ledger/u);
  const p = { action_type: 'GAME_ASK', response_type: 'boolean', message: 'Keep?', choices: [] }, { reply } = parseReply('{"why":"x","choice":"yes","beef":[{"player":"Cody"}]}'); assert.equal(validateReply(reply, p).ok, true);
});

test('the look back is told how it stood, and the episode keeps every turn of it', () => {
  const store = createPlayerMemory({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'beefm-')) }), who = n => ({ seat: n, player: { id: n.toLowerCase(), name: n, app: null, memory: 'write' } });
  const s = store.open({ game: 'g', label: 'a pod', seats: [who('Claude'), who('Codex')], history: () => LOG });
  assert.match(s.question('Claude', { beef: '  Codex: beef. Hit me [L2]' }), /HOW YOUR BEEF LEDGER STOOD AT THE END\n {2}Codex: beef/u); assert.doesNotMatch(s.question('Claude'), /BEEF/u);
  const ep = buildEpisode({ id: 'g', kind: 'x', format: 'commander', started_at: '2026-12-31T00:00:00Z', finished_at: '2026-12-31T01:00:00Z', result: {}, cast: [], events: [{ type: 'beef', at: '2026-12-31T00:10:00Z', to: 'Claude', player: 'Codex', stands: 'beef', was: 'allies', why: 'Hit me', because: [{ ref: 'L2', text: 'x' }], round: 4 }] });
  const { who: by, about, stands, was, text, rests_on, turn } = ep.beats[0]; assert.deepEqual([by, about, stands, was, text, rests_on[0].ref, turn, ep.marks.beef], ['Claude', 'Codex', 'beef', 'allies', 'Hit me', 'L2', 4, [1]]);
});

test('a beef can be squashed, and a player hears when its ledger has fallen behind', () => {
  const l = ledger(), put = (stands, more) => l.write('Claude', { player: 'Codex', stands, why: 'x', ...more }, { round: 4 });
  put('squashed'); assert.equal(l.rows('Claude').Codex.stands, 'even', 'there was nothing to squash');
  put('beef', { why: 'Hit me', because: 'L2' }); assert.equal(l.due('Claude').key, 'L4', 'only GPT is news'); put('squashed', { why: 'They said sorry' });
  assert.deepEqual(l.heard.map(e => [e.was, e.stands]), [[null, 'even'], ['even', 'beef'], ['beef', 'squashed']]); assert.match(l.block('Claude'), /Codex: squashed/u);
  l.write('Claude', { player: 'GPT', stands: 'even', why: 'x' }); assert.equal(l.due('Claude'), null);
  l.events.push({ n: 5, type: 'talk', line: 2, player: 'Codex', text: 'Claude, nice board', round: 5 }); assert.equal(l.due('Claude'), null, 'talk alone is no news');
  l.events.push({ n: 6, type: 'log', text: 'Claude lost 9 life', turn: 18, active: 'Codex' }); assert.match(l.due('Claude').text, /Codex: \[L6\]/u); assert.match(l.block('Claude'), /Out of date: Codex\./u);
});

test('the tab tells what is going on, what was squashed and how, and what somebody died with', () => {
  const who = i => ({ name: ['A', 'B', 'C'][i], out: i === 2 }), ev = (n, by, to, stands, was, why) => ({ n, by, who: to, stands, was, why, round: n });
  const news = [ev(1, 0, 1, 'beef', null, 'ate my elf'), ev(2, 1, 0, 'beef', null, 'started it'), ev(3, 0, 2, 'beef', null, 'stole my ring'), ev(4, 0, 1, 'squashed', 'beef', 'bought me a new elf')], rows = [[{ ...news[3] }, { ...news[2] }], [{ ...news[1] }], []];
  const s = beefStory({ news, rows }, who); assert.deepEqual([s.live.map(r => r.n), s.grave.map(r => r.n), s.squashed.map(r => [r.about, r.why, r.both])], [[2], [3], [['ate my elf', 'bought me a new elf', false]]]);
  const html = beefTab({ on: true, open: true, news, rows }, [], who); assert.match(html, /B hasn’t let it go/u); assert.match(html, /C died with this open/u);
  rows[1][0] = ev(5, 1, 0, 'squashed', 'beef', 'fine'); assert.ok(beefStory({ news: [...news, rows[1][0]], rows }, who).squashed.every(r => r.both));
});

test('the board draws it safely, and New game and the invites know it', () => {
  const who = i => ({ name: ['<b>A', 'B'][i], c: '#fff', face: 'x' }), e = { by: 0, who: 1, stands: 'beef', was: null, why: '<img>', because: [{ text: '<i>' }] };
  const html = beefTags([e, { ...e, stands: 'even' }, { ...e, stands: 'squashed' }], who) + beefLine(e, who) + beefTab({ on: true, open: true, rows: [[e], null], news: [] }, [], who);
  assert.doesNotMatch(html, /<img>|<i>\s*<|<b>A/u); assert.equal(html.match(/class="bf beef"/gu).length, 1); assert.match(html, /Beef with B/u);
  assert.match(beefTab({ on: true, open: false }, [], who), /Hidden while you play/u);
  assert.deepEqual([e, { ...e, stands: 'even' }, { ...e, stands: 'even', was: 'beef' }, { ...e, was: 'beef' }, { ...e, stands: 'squashed', was: 'even' }].map(worthIt), [true, false, true, false, false]);
  const ask = { name: 'A', others: ['B', 'C', 'D'], deck: 'Elves', key: 'k', script: 'x.mjs' };
  assert.match(tableInvite({ ...ask, beef: true }), /Beef Ledger[\s\S]*beef "name" beef --why/u); assert.match(mcpInvite({ ...ask, beef: true }), /beef tool/u); assert.doesNotMatch(tableInvite(ask) + mcpInvite(ask), /Beef/u);
  const s = { ...fresh(), board: 'pod' }, decks = [1, 2, 3, 4].map(n => ({ ref: `d${n}`, name: `D${n}` })), plan = beef => planGame({ ...s, beef }, { decks, ready: null }).body.beef; assert.deepEqual([plan(true), plan(undefined), plan(false)], [true, true, false]);
});

test('his own ledger while he plays: a tap for each feeling, and nothing of anybody else’s', () => {
  const ps = [{ name: '<Co>', xmage: 'Cody', c: '#fff', face: 'x' }, { name: 'Brad', xmage: 'Brad', c: '#fff', face: 'y' }], who = i => ps[i], people = [{ i: 0, xmage: 'Cody' }];
  const book = stands => ({ on: true, open: false, mine: 1, news: [], rows: [null, stands ? [{ who: 0, stands, why: '<b>wiped me</b>' }] : []] });
  const none = beefTab(book(), [], who, [], { people, dealing: true });
  assert.match(none, /No deals on right now/u); assert.match(none, /Nothing between you yet/u); assert.match(none, /Theirs stay hidden/u); assert.doesNotMatch(none, /data-feel="squashed"|bf-why|<Co>/u);
  const open = beefTab(book('beef'), [{ n: 1, a: 0, b: 1, terms: 'peace', state: 'over', until: {} }], who, [], { people, dealing: true, pick: { who: 'Cody', stands: 'squashed', loud: true } });
  assert.match(open, /data-feel="squashed"[^>]*aria-pressed="true"/u); assert.match(open, /&lt;b&gt;wiped me/u); assert.match(open, /bf-why[\s\S]*Out loud/u); assert.match(open, /🏁[\s\S]*peace/u);
  assert.equal(aloud('beef', 'Codex', 'you wiped me'), '🥩 Codex, we’ve got beef: you wiped me'); assert.equal(aloud('squashed', 'Codex'), '🧊 Codex, we’re good');
});

test('an agent that waits hears plays and talk as they come, once, and a person at once', { timeout: 20000 }, async () => {
  const kept = {}, heard = { n: 0 }, v = { active: true, table: { id: 't', status: 'playing', talk: [], chairs: [{ name: 'Cody', status: 'playing' }, { name: 'Gem', status: 'playing' }, { name: 'Brad', status: 'playing', person: true }] }, events: [], you: { name: 'Cody', talk_heard: 0, seat: { name: 'Cody', log: 'Turn 3 (Gem):\n  - Gem played Island\n', prompt: null } } };
  const wait = async (more = {}) => { const out = []; await atTable({ flags: { key: 'k' }, words: [], until: Date.now() + 5000, bundleMs: 0, print: x => out.push(x), storeFor: () => ({ load: () => structuredClone(kept), save: m => Object.assign(kept, structuredClone(m)) }), api: async (p, body) => { if (body?.heard) { heard.n = body.heard; v.you.talk_heard = body.heard; } return structuredClone(v); }, ...more }); return out.join('\n'); };
  assert.match(await wait(), /WHILE YOU WAITED[\s\S]*Gem played Island[\s\S]*STILL WAITING/u);
  v.you.seat.log += '  - Gem cast Austere Command\n'; v.table.talk.push({ n: 1, name: 'Gem', text: 'Sorry not sorry' });
  const second = await wait(); assert.match(second, /Austere Command[\s\S]*STILL WAITING[\s\S]*Sorry not sorry/u); assert.doesNotMatch(second, /played Island/u); assert.equal(heard.n, 1);
  // Nothing new: it waits its wait out. A person's line cuts a long bundle short.
  const quiet = await wait({ until: Date.now() + 700 }); assert.doesNotMatch(quiet, /WHILE YOU WAITED|TABLE TALK/u);
  v.table.talk.push({ n: 2, name: 'Brad', text: 'where did my bee go' }); const began = Date.now();
  assert.match(await wait({ bundleMs: 60000 }), /SOMEBODY IS TALKING TO YOU[\s\S]*where did my bee go/u); assert.ok(Date.now() - began < 2000);
});
