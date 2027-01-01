// Deals at a Commander table (2026-12-31): a handshake out loud, one lap, one at a time, no two in a row with the same player.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { beefOf, dealCards } from '../public/js/beef-board.js';
import { feedOf } from '../public/js/stream-live.js';
import { mcpInvite, tableInvite } from '../public/js/table-plan.js';
import { tableDoor } from '../server/magic/mcp-doors.mjs';
import { createMcpSeats } from '../server/magic/mcp-seat.mjs';
import { createPacts } from '../server/magic/table-pacts.mjs';
import { createTables } from '../server/magic/tables.mjs';

const ALL = ['Ann', 'Bob', 'Cyd', 'Dee'];
function pacts(players = ALL) {
  const at = { turn: 3, active: 'Ann' }, out = [], said = [], heard = [];
  const p = createPacts({ players, seated: () => ALL.filter(n => !out.includes(n)), now: () => at, say: (who, text) => { said.push({ who, text }); return { n: said.length }; }, onChange: d => heard.push(`${d.from}>${d.to} ${d.state}`) });
  return { ...p, at, out, said, heard, go: (turn, active) => Object.assign(at, { turn, active }) };
}

test('a deal is an offer and a handshake, both out loud, and it ends after one lap', () => {
  const p = pacts(), terms = 'No attacks between us';
  assert.throws(() => p.propose('Bob', { with: 'Ann' }), /hasn’t offered you a deal/u);
  p.propose('Ann', { with: 'bob', terms }); p.propose('Ann', { with: 'Bob', terms });
  assert.deepEqual(p.said.map(s => s.text), [`🤝 Bob, a deal? ${terms}`], 'a retry doesn’t say it twice');
  assert.match(p.block('Bob'), /OFFERED TO YOU by Ann: "No attacks between us"/u); assert.doesNotMatch(p.block('Cyd'), /OFFERED|offered/u);
  p.propose('Bob', { with: 'Ann' });
  assert.deepEqual(p.said.at(-1), { who: 'Bob', text: `🤝 Deal, Ann: ${terms}` });
  assert.match(p.block('Cyd'), /ON: Ann and Bob, until Ann's turn in round 4/u);
  p.go(3, 'Dee'); assert.equal(p.list()[0].state, 'on'); p.go(4, 'Ann'); assert.equal(p.list()[0].state, 'over');
  assert.deepEqual(p.heard, ['Ann>Bob offered', 'Ann>Bob on', 'Ann>Bob over']);
});

test('the cap: one at a time each, and a full lap off before the same two shake again', () => {
  const p = pacts(); p.propose('Ann', { with: 'Bob', terms: 'x' }); p.propose('Cyd', { with: 'Bob', terms: 'peace' }); p.propose('Bob', { with: 'Ann' });
  assert.ok(p.heard.includes('Cyd>Bob gone'), 'Bob has one now, so nobody else’s offer to him stands');
  assert.throws(() => p.propose('Ann', { with: 'Cyd', terms: 'z' }), /You already have a deal, with Bob/u); assert.throws(() => p.propose('Dee', { with: 'Bob', terms: 'z' }), /Bob already has a deal/u);
  p.propose('Cyd', { with: 'Dee', terms: 'the other two can' });
  p.go(4, 'Ann'); assert.throws(() => p.propose('Bob', { with: 'Ann', terms: 'again' }), /one full lap without/u); assert.match(p.block('Ann'), /Not yet again with: Bob/u);
  p.propose('Ann', { with: 'Dee', terms: 'somebody else is fine' });
  p.go(5, 'Ann'); assert.ok(p.propose('Bob', { with: 'Ann', terms: 'again' }));
  assert.equal(p.tried('Ann', { with: 'Nobody', terms: 'x' }), null); assert.match(p.block('Ann'), /didn't happen\. Say whom/u); assert.throws(() => p.propose('Cyd', { with: 'Dee', terms: 'x'.repeat(201) }), /200 characters/u);
});

test('a death ends what it touches, and two players left have to fight', () => {
  const p = pacts(); p.propose('Ann', { with: 'Bob', terms: 'x' }); p.propose('Bob', { with: 'Ann' });
  p.out.push('Bob'); assert.equal(p.list()[0].state, 'over'); assert.throws(() => p.propose('Ann', { with: 'Bob', terms: 'x' }), /out of the game/u);
  p.propose('Cyd', { with: 'Dee', terms: 'x' }); p.out.push('Ann');
  assert.throws(() => p.propose('Dee', { with: 'Cyd' }), /no more deals\. Finish it/u); assert.match(p.block('Cyd'), /Finish it/u); assert.equal(p.block('Ann'), '');
  // When the player it was timed by is gone, the next round ends it.
  const q = pacts(); q.propose('Ann', { with: 'Bob', terms: 'x' }); q.go(3, 'Bob'); q.propose('Bob', { with: 'Ann' }); q.go(4, 'Ann'); assert.equal(q.list()[0].state, 'on'); q.go(4, 'Bob'); assert.equal(q.list()[0].state, 'over');
});

const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 5)); } };
test('a model, an app and a person deal at a real table, and a plan can carry words too', { timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacts-')), names = ['Gemma', 'Cody', 'Brad'], calls = [], seats = {}, over = {}, done = { on: false }; let reply = '{"choice":"no"}';
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tables = createTables({ dir, retryMs: 1, tickMs: 100000, readEnding: async () => null, openTable: async () => ({ seats: names.map((name, i) => ({ name, url: `http://localhost:${19300 + i}/mcp` })), bridge: {}, close: async () => {}, endMatch: async () => { over.Gemma?.({ endReason: 'stopped' }); } }),
    bridgeFactory: url => { const me = names[new URL(url).port - 19300]; return { url, call: async tool => (tool === 'get_action_choices' ? done.on ? { game_over: true } : me === 'Cody' ? { action_pending: true, action_type: 'GAME_ASK', message: 'Keep?', response_type: 'boolean', choices: [] } : { action_pending: false }
      : tool === 'get_game_state' ? { available: true, snapshot_id: Math.random(), turn: 1, active_player: 'Cody', players: names.map(name => ({ name, life: 40, battlefield: [], ...(name === me && { is_you: true, hand: [] }) })) } : {}) }; },
    play: o => { seats[o.seatName] = o; return new Promise(r => { over[o.seatName] = x => r({ events: 1, totals: { think_ms: [], outcomes: {} }, ledger: null, ...x }); }); } });
  const base = name => ({ name, deck: { name, id: name, draft: { commander: name, cards: [] } }, plays: 'x', deckFile: 'x' });
  const out = tables.start({ chairs: [{ ...base('Gemma'), harness: 'reasoning', pilot: { provider: 'local', model: 'x', maxTokens: 9, call: async req => { calls.push(JSON.stringify(req.messages)); return { content: reply }; } } }, { ...base('Cody'), agent: true, harness: 'direct', pilot: { provider: 'agent', model: 'x' } }, { ...base('Brad'), person: true, harness: 'direct', pilot: { provider: 'person', model: 'person', maxTokens: 0 } }] });
  t.after(async () => { done.on = true; if (tables.busy()) { await tables.stop(out.operator_key).catch(() => {}); const p = tables.view(out.keys.Cody).you.seat?.prompt; if (p) await tables.act(out.keys.Cody, { id: p.id, reply: { choice: 'yes' } }).catch(() => {}); await out.done; } });
  await until(() => seats.Gemma);
  const app = createMcpSeats({ tables: tableDoor(tables), duel: { seatOf: () => null, call: () => { throw new Error('closed'); } }, waitMs: 300 }), use = async (name, args) => { const { reply: r, delivered } = await app.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { seat_key: out.keys.Cody, ...args } } }); delivered?.(); return r.result.content[0].text; };
  const ask = phase => seats.Gemma.callModel({ messages: [{ role: 'user', content: 'Your move?' }], ...(phase && { phase }) });
  assert.match(await use('take_seat'), /=== DEALS ===[\s\S]*Use the deal tool/u);
  assert.match(await use('deal', { with: 'Gemma', terms: 'Leave my clock alone' }), /Offered/u);
  await until(() => calls.some(c => /OFFERED TO YOU by Cody/u.test(c)) || tables.view().table.talk.length > 0);
  reply = '{"ops":[],"say":"Fine by me","deal":{"with":"Cody"}}'; await ask('planning');
  assert.deepEqual(tables.view().table.deals.map(d => [d.from, d.to, d.state]), [['Cody', 'Gemma', 'on']]); assert.ok(tables.view().table.talk.some(l => l.text === 'Fine by me'), 'said while planning is still said');
  await assert.rejects(tables.act(out.keys.Brad, { deal: { with: 'Cody', terms: 'x' } }), /Cody already has a deal/u); assert.match(await use('deal', { with: 'Brad', terms: 'x' }), /You already have a deal/u);
  assert.match(await use('wait_for_question'), /ON: you and Gemma/u); assert.doesNotMatch(await use('wait_for_question'), /=== DEALS/u, 'told again only when it changes');
  reply = '{"choice":"no","deal":{"with":"Brad","terms":"x"}}'; await ask(); reply = '{"choice":"no"}'; await ask(); assert.match(calls.at(-1), /last one didn't happen\. You already have a deal/u);
  assert.ok(tables.view(out.keys.Brad).events.some(e => e.type === 'deal' && e.state === 'on'));
});

test('the board shows deals, and puts a change of heart where it happened in the talk', () => {
  const who = i => ({ name: ['<b>A', 'B'][i], c: '#fff', face: 'x' }), d = { n: 1, a: 0, b: 1, terms: '<img>', state: 'offered', mine: true, until: { round: 4, player: 'B' } };
  const html = dealCards([d, { ...d, n: 2, state: 'on' }, { ...d, n: 3, state: 'over' }], who); assert.doesNotMatch(html, /<img>|<b>A/u); assert.equal(html.match(/<article/gu).length, 2); assert.match(html, /data-shake/u); assert.match(html, /until B’s turn, round 4/u);
  const events = [{ n: 5, type: 'talk', line: 1 }, { n: 6, type: 'beef', to: 'A', player: 'B', stands: 'beef', was: null, why: 'x' }, { n: 7, type: 'talk', line: 2 }, { n: 9, type: 'deal', state: 'over', from: 'A', to: 'B' }], names = ['A', 'B'];
  const feed = feedOf(events, [{ n: 1, who: 0, text: 'hi' }, { n: 2, who: 1, text: 'yo' }], beefOf({ seats: [], events }, names), names); assert.deepEqual(feed.map(x => x.kind), ['say', 'beef', 'say', 'over']);
  const invite = { name: 'A', others: ['B', 'C', 'D'], deck: 'Elves', key: 'k', script: 'x.mjs' }; assert.match(tableInvite(invite), /deal "name" "terms"/u); assert.match(mcpInvite(invite), /deal tool/u); assert.doesNotMatch(mcpInvite({ ...invite, others: ['B'] }), /deal tool/u);
});
