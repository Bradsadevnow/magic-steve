// What players remember about each other (2026-12-31): by ID, apart, only from what each was shown, and only when switched on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPlayerMemory, historyLines, playerCard, PER_GAME } from '../server/magic/player-memory.mjs';

const make = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'players-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return { dir, store: createPlayerMemory({ dir }) }; };
const who = (id, name, memory = 'write') => ({ id, name, app: null, memory });
const said = (line, player, text) => ({ type: 'talk', line, player, text, round: 2 });
const EVENTS = { Ann: [said(1, 'Bob', 'I will not attack you'), { type: 'intent', line: 2, text: 'Buying a turn' }, said(2, 'Ann', 'Deal'), { type: 'log', n: 7, text: 'Bob attacked Ann [a1f]', turn: 4, active: 'Bob' }, { type: 'log', n: 8, text: 'Bob drew a card', turn: 4 }],
  Bob: [said(1, 'Bob', 'I will not attack you'), said(2, 'Ann', 'Deal')] };
const game = (store, { ann = who('ann', 'Ann'), bob = who('bob', 'Bob'), id = 'g1' } = {}) => store.open({ game: id, label: 'a pod of Commander', seats: [{ seat: 'Ann', player: ann }, { seat: 'Bob', player: bob }, { seat: 'Botty', player: null }], history: s => EVENTS[s] });
const guess = { about: ['Bob'], kind: 'concluded', text: 'Bob’s promises may be bluffs.', evidence: ['T1', 'L7'] };

test('a memory follows the player through a new name, and nobody else is told it', t => {
  const { store } = make(t);
  assert.deepEqual(game(store).remember('Ann', { remember: [guess] }), { saved: 1, refused: [] });
  const next = game(store, { bob: who('bob', 'Bobby'), ann: who('ann', 'Annie', 'read'), id: 'g2' });
  assert.match(next.recall('Ann'), /Bobby \(called Bob in this game\):\n.*Your guess at the time: "Bob’s promises may be bluffs\." \(from what Bob said: "I will not attack you"\)/u);
  assert.equal(next.recall('Bob'), '');
  assert.equal(store.read('ann').memories[0].about[0].name, 'Bobby');
  assert.deepEqual(store.read('ann').was_called, ['Ann']);
  assert.equal(game(store, { bob: who('zed', 'Bob'), id: 'g3' }).recall('Ann'), '', 'somebody else with Bob’s name isn’t Bob');
});

test('off remembers nothing and is asked nothing; read recalls and saves nothing', t => {
  const { store } = make(t);
  game(store).remember('Ann', [guess]);
  const off = game(store, { ann: who('ann', 'Ann', 'off'), id: 'g2' }), read = game(store, { ann: who('ann', 'Ann', 'read'), id: 'g3' });
  assert.deepEqual([off.recall('Ann'), off.question('Ann')], ['', null]);
  assert.ok(read.recall('Ann')); assert.equal(read.question('Ann'), null);
  for (const g of [off, read]) assert.throws(() => g.remember('Ann', [guess]), /save nothing/u);
  assert.throws(() => off.remember('Botty', []), /Nobody at that chair/u);
});

test('a memory has to rest on lines its own player saw, of the right kind', t => {
  const { store } = make(t), g = game(store), no = (seat, m) => g.remember(seat, [{ ...guess, ...m }]).refused[0];
  assert.match(no('Ann', { evidence: ['L99'] }), /no line L99/u);
  assert.match(no('Ann', { evidence: ['L8'] }), /no line L8/u);
  assert.match(no('Ann', { evidence: [] }), /names no line/u);
  assert.match(no('Ann', { kind: 'said', evidence: ['L7'] }), /only rest on T/u);
  assert.match(no('Ann', { kind: 'happened', evidence: ['T1'] }), /only rest on L/u);
  assert.match(no('Ann', { kind: 'trust' }), /its kind is/u);
  assert.match(no('Ann', { about: ['Botty'] }), /has to be about Bob/u);
  assert.match(no('Bob', { about: ['Ann'], kind: 'meant', evidence: ['I2'] }), /no line I2/u, 'Ann’s private note is hers');
  assert.equal(g.question('Bob').includes('Buying a turn'), false);
  assert.match(g.question('Ann'), /\[I2\] when you said T2: "Buying a turn"/u);
  assert.deepEqual(g.remember('Ann', { remember: [{ ...guess, about: 'bob', evidence: '[t1]' }] }).saved, 1);
  assert.equal(g.remember('Ann', Array(PER_GAME + 1).fill(guess)).saved, PER_GAME);
  assert.equal(store.read('ann').memories.length, PER_GAME, 'looking back again replaces this game’s notes');
  assert.equal(g.remember('Ann', [{ ...guess, evidence: ['L99'] }]).saved, 0);
  assert.equal(store.read('ann').memories.length, PER_GAME, 'a bad reply wipes nothing');
});

test('a model gets one more try, and its trouble only costs the memory', async t => {
  const { store } = make(t), g = game(store), parse = JSON.parse, replies = ['nope', JSON.stringify({ remember: [guess] })], asked = [];
  const out = await g.reflect('Ann', async ({ messages }) => { asked.push(messages.length); return { content: replies.shift() }; }, { parse });
  assert.deepEqual([out.saved, asked], [1, [2, 4]]);
  assert.equal((await g.reflect('Bob', async () => { throw new Error('no answer'); }, { parse })).saved, 0);
  assert.equal(await game(store, { ann: who('ann', 'Ann', 'off'), id: 'g9' }).reflect('Ann', () => assert.fail('asked')), null);
});

test('memories can be deleted, and a damaged file stops no game and is never written over', t => {
  const { store, dir } = make(t);
  game(store).remember('Ann', [guess, { ...guess, text: 'Second.' }]);
  const [last] = store.read('ann').memories;
  assert.equal(last.text, 'Second.');
  assert.equal(store.forget('ann', last.id).forgotten, 1);
  assert.throws(() => store.forget('ann', last.id), /already gone/u);
  assert.equal(store.forget('ann', 'all').forgotten, 1);
  fs.writeFileSync(path.join(dir, 'ann.json'), '{broken');
  assert.equal(game(store, { id: 'g5' }).question('Ann'), null);
  assert.equal(fs.readFileSync(path.join(dir, 'ann.json'), 'utf8'), '{broken');
  assert.ok(store.list().find(p => p.id === 'ann').damaged);
  assert.throws(() => store.read('../ann'), /no such player/u);
});

test('a player card is checked, and dull lines are left out of the look back', () => {
  assert.equal(playerCard(null), null);
  assert.equal(playerCard({ id: 'ann', name: 'Ann' }).memory, 'off');
  for (const bad of [{ id: '../x', name: 'A' }, { id: 'a', name: '' }, { id: 'a', name: 'A', memory: 'both' }]) assert.throws(() => playerCard(bad));
  assert.deepEqual(historyLines(EVENTS.Ann).map(l => l.ref), ['T1', 'I2', 'T2', 'L7']);
  assert.equal(historyLines(EVENTS.Ann)[3].text, 'Bob attacked Ann');
});
