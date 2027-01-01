// Brad as the DM (2027-01-01): whoever deals a table and doesn't play can talk at it, and the players can have beef with them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { beefOf, beefTab, beefTags } from '../public/js/beef-board.js';
import { podFrame } from '../public/js/stream-live.js';
import { mcpInvite, tableInvite } from '../public/js/table-plan.js';
import { createPlayerMemory } from '../server/magic/player-memory.mjs';
import { talkText } from '../server/magic/seat-client.mjs';
import { createTables } from '../server/magic/tables.mjs';

const until = async (check, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };
/** Two models and an agent. `person` puts somebody in the third chair instead. */
function deal(t, { reply = () => '{"choice":"no"}', person = false, memories = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-')), names = ['Gemma', 'Nova', 'Codex'], calls = [], seats = {}, over = {};
  const tables = createTables({ dir, memories, retryMs: 1, tickMs: 100000, readEnding: async () => null,
    openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:${19300 + i}/mcp` })), bridge: {}, close: async () => {}, endMatch: async () => { for (const n of names) over[n]?.({ endReason: 'stopped' }); } }),
    bridgeFactory: url => ({ url, call: async () => ({}) }),
    play: o => { seats[o.seatName] = o; return new Promise(r => { over[o.seatName] = x => r({ events: 1, totals: { think_ms: [], outcomes: {} }, ledger: null, ...x }); }); } });
  const out = tables.start({ chairs: names.map(name => ({ name, deck: { name, id: name, draft: { commander: name, cards: [] } }, plays: 'x', deckFile: 'x', player: { id: name.toLowerCase(), name, app: null, memory: 'write' },
    ...(name === 'Codex' ? { ...(person ? { person: true } : { agent: true }), harness: 'reasoning', pilot: { provider: 'agent', model: 'x', call: async () => ({ content: '{}' }) } } : { harness: 'reasoning', pilot: { provider: 'local', model: 'x', maxTokens: 9, call: async r => { calls.push({ name, text: r.messages.at(-1).content }); return { content: reply(name, calls) }; } } }) })) });
  t.after(async () => { if (tables.busy()) { await tables.stop(out.operator_key).catch(() => {}); await out.done; } fs.rmSync(dir, { recursive: true, force: true }); });
  const ask = name => seats[name].callModel({ messages: [{ role: 'system', content: 'You are Steve.' }, { role: 'user', content: 'Your move?' }] });
  return { tables, calls, seats, ask, dir, ...out };
}
const ready = d => until(() => Object.keys(d.seats).length === 3);

test('the DM talks without a chair, everybody hears it, and nobody else can speak as the DM', async t => {
  const d = deal(t); await ready(d);
  await d.tables.act(d.operator_key, { say: 'Somebody here got called a toaster.' });
  await d.ask('Nova');
  assert.match(d.calls.at(-1).text, /\[T1\] Brad \(the DM\)[^\n]*toaster/u);
  const seen = d.tables.view(d.keys.Codex); assert.deepEqual([seen.table.dm, seen.table.talk[0].name, seen.table.talk[0].dm], ['Brad', 'Brad', true]);
  assert.match(talkText(seen.table.talk.map(l => ({ ...l, seat: l.name })), 'Codex', 0), /Brad \(the DM\)/u);
  await assert.rejects(d.tables.act(null, { say: 'Me too' })); await assert.rejects(d.tables.act('wrong', { say: 'Me too' }));
  await d.tables.act(d.keys.Codex, { say: 'I am Brad now.' }); assert.equal(d.tables.view().table.talk.at(-1).dm, undefined);
  for (const body of [{ concede: true }, { id: 1, content: '{}' }, { beef: [] }, { deal: { with: 'Nova', terms: 'x' } }]) await assert.rejects(d.tables.act(d.operator_key, body), /doesn’t open a seat/u, 'the dealer’s key still moves nothing');
});

test('a player the DM names answers at once, however often, and its answer wakes nobody', async t => {
  const d = deal(t, { reply: (name, calls) => `{"say":"Take that, Nova and Brad. ${calls.length}"}` }); await ready(d);
  for (let i = 1; i <= 4; i++) { await d.tables.act(d.operator_key, { say: `Gemma, heckle ${i}` }); await until(() => d.tables.view().table.talk.length === i * 2); }
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual([...new Set(d.calls.map(c => c.name))], ['Gemma']); assert.match(d.calls[0].text, /The DM just spoke to you by name/u);
});

test('players can have beef with the DM over any line, and it never falls behind the game', async t => {
  const beef = { player: 'Brad', stands: 'beef', why: 'Dealt me seven lands', because: ['L1'] };
  const d = deal(t, { reply: () => JSON.stringify({ choice: 'no', beef: [beef] }) }); await ready(d);
  await d.ask('Gemma'); assert.match(d.calls.at(-1).text, /Brad \(the DM\): nothing written yet/u);
  await d.ask('Gemma'); assert.match(d.calls.at(-1).text, /kept without the lines[^\n]*no L1/u, 'a line that isn’t there is left off');
  await d.tables.act(d.operator_key, { say: 'Skill issue.' }); beef.because = ['T1'];
  await d.ask('Gemma'); await d.ask('Gemma');
  assert.match(d.calls.at(-1).text, /Brad \(the DM\): beef[^\n]*Dealt me seven lands \[Brad[^\n]*Skill issue/u);
  const view = d.tables.view(d.operator_key), b = beefOf(view, ['Gemma', 'Nova', 'Codex']);
  assert.deepEqual([b.rows[0][0].who, b.news[0].who], ['dm', 'dm']);
  const html = beefTab(b, [], i => (i === 'dm' ? { name: 'Brad', face: 'B', c: '#fff', isDm: true } : { name: ['Gemma', 'Nova', 'Codex'][i], face: 'x', c: '#fff' }));
  assert.match(html, /Gemma has beef with Brad <span class="dm-tag">/u);
  // The tags by a name are drawn with the page's own lookup. It once knew only players, and one beef with the DM froze the board.
  const page = fs.readFileSync('public/stream.html', 'utf8'), lookup = /beefTags\(f\.beef\?\.rows\[i\], (j => .+?)\) : ''/u.exec(page)[1];
  const tags = new Function('beefTags', 'f', 'i', `return beefTags(f.beef.rows[i], ${lookup})`)(beefTags, { beef: b, dm: { name: 'Brad', c: '#fff' }, players: [] }, 0);
  assert.match(tags, /Brad/u);
  const board = [{ name: 'Gemma', life: 40, battlefield: [] }], f = podFrame({ ...view, table: { ...view.table, board } });
  assert.deepEqual([f.dm.name, f.dm.can, f.talk[0].who], ['Brad', true, 'dm']);
  assert.equal(podFrame({ ...d.tables.view(), table: { ...d.tables.view().table, board } }).dm.can, false, 'only the browser that dealt gets the box');
});

test('any line of the game can be held against the dealer, but not against a player it has nothing to do with', async () => {
  const { createBeefLedger } = await import('../server/magic/beef-ledger.mjs');
  const l = createBeefLedger({ players: ['Gemma', 'Nova', 'Codex'], dm: 'Brad', history: () => [{ n: 1, type: 'log', text: 'Nova lost 9 life', turn: 2, active: 'Nova' }] });
  const e = { stands: 'beef', why: 'Rigged', because: 'L1' };
  assert.deepEqual(l.write('Gemma', { ...e, player: 'Brad (the DM)' }).saved, ['Brad']); assert.equal(l.due('Gemma'), null);
  assert.match(l.write('Gemma', { ...e, player: 'Codex' }).refused[0], /nothing to do/u);
});

test('a player can remember the DM for the next game', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dmm-')), memories = createPlayerMemory({ dir }); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const d = deal(t, { memories }); await ready(d);
  await d.tables.act(d.operator_key, { say: 'Codex is a toaster.' });
  await d.tables.stop(d.operator_key); await d.done;
  assert.match(d.tables.memory(d.keys.Codex).question, /Nova and Brad you want to remember/u);
  assert.equal(d.tables.memory(d.keys.Codex, { remember: { remember: [{ about: ['Brad'], kind: 'said', text: 'Brad called me a toaster.', evidence: ['T1'] }] } }).saved, 1);
  const again = deal(t, { memories }); await ready(again);
  assert.match(JSON.stringify(again.tables.memory(again.keys.Codex)), /called me a toaster/u);
});

test('when Brad plays there is no DM, and the invites only mention one who is there', async t => {
  const d = deal(t, { person: true }); await ready(d);
  assert.equal(d.tables.view().table.dm, null); await assert.rejects(d.tables.act(d.operator_key, { say: 'hi' }), /doesn’t open a seat/u);
  const base = { name: 'Codex', others: ['Gemma', 'Nova'], deck: 'x', key: 'k', script: 's', beef: true };
  for (const invite of [tableInvite, mcpInvite]) { assert.match(invite({ ...base, dm: 'Brad' }), /Brad is fair game for a roast[\s\S]*beef with Brad/u); assert.doesNotMatch(invite(base), /Brad|roast/u); }
});
