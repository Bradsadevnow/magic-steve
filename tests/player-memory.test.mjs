// What players remember about each other (2026-12-31): by ID, apart, only from what each was shown, and only when switched on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPlayerMemory, COMES_BACK, historyLines, HOLDS, playerCard, PER_GAME } from '../server/magic/player-memory.mjs';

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

const met = (store, id, texts, more = {}) => { const g = game(store, { id }); const out = g.remember('Ann', { remember: texts.map(text => ({ ...guess, text })), ...more }); return { g, out }; };
const texts = store => store.read('ann').memories.filter(m => !m.retired).map(m => m.text).reverse();

test('a player tends its older notes: holds, joins and lets go, and looking back twice does nothing twice', t => {
  const { store } = make(t);
  met(store, 'g1', ['One.', 'Two.', 'Three.', 'Four.']);
  const g = game(store, { id: 'g2' });
  assert.match(g.question('Ann'), /YOUR OLDER NOTES ON THEM\n {2}\[N1\] .*about Bob\. Your guess at the time: "One\."[\s\S]*You hold 4 of 100/u);
  assert.doesNotMatch(game(store, { id: 'g2' }).question('Bob'), /OLDER NOTES|"merge"/u);
  const reply = { remember: [{ ...guess, text: 'New.', with: ['N4'] }], keep: ['N4'], merge: [{ notes: ['N1', 'n2'], text: 'One and two.' }], retire: ['[N3]'] };
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(g.remember('Ann', reply), { saved: 1, refused: [], tended: { kept: 1, merged: 2, retired: 1 } });
    assert.deepEqual(texts(store), ['One and two.', 'Four.', 'New.']);
  }
  const all = store.read('ann').memories, by = text => all.find(m => m.text === text);
  assert.deepEqual([by('One.').retired.into, by('One and two.').from.length, by('One and two.').evidence.length, by('Four.').kept.length], [by('One and two.').id, 2, 4, 1]);
  assert.match(game(store, { id: 'g3' }).recall('Ann'), /"New\."[^\n]*It goes with|"Four\."/u);
  store.revive('ann', by('Three.').id);
  assert.ok(texts(store).includes('Three.'));
  assert.throws(() => store.revive('ann', by('Three.').id), /isn’t resting/u);
  const bad = game(store, { id: 'g4' }).remember('Ann', { remember: [], merge: [{ notes: ['N1'], text: 'x' }, { notes: ['N1', 'N9'], text: 'x' }], retire: ['N2'], keep: ['N2'] });
  assert.equal(bad.refused.length, 3); assert.deepEqual(bad.tended, { kept: 0, merged: 0, retired: 1 });
});

test('a full diary rests its oldest note nobody held on to, and a held one still comes to mind first', t => {
  const { store } = make(t);
  met(store, 'g0', ['Held.']);
  met(store, 'g0b', [], { keep: ['N1'] });
  for (let i = 0; i < HOLDS / PER_GAME; i++) met(store, `h${i}`, Array.from({ length: PER_GAME }, (_, k) => `Note ${i}-${k}.`));
  assert.equal(texts(store).length, HOLDS);
  assert.deepEqual([texts(store)[0], texts(store)[1]], ['Held.', 'Note 0-1.']);
  assert.deepEqual([store.list().find(p => p.id === 'ann').memories, store.list().find(p => p.id === 'ann').resting], [HOLDS, 1]);
  const sat = game(store, { id: 'z' }).recall('Ann');
  assert.match(sat, /"Held\."/u); assert.equal(sat.match(/Your guess at the time/gu).length, 8);
});

test('something said brings back one note a turn, by meaning when there is a model, and a name alone brings back nothing', async t => {
  const dir = make(t).dir, seen = [], came = [];
  // A stand-in for the model: anything about birds points one way, anything else another.
  const embed = async text => { seen.push(text); return new Uint8Array(new Float32Array(/bird|pigeon/iu.test(text) ? [1, 0] : [0, 1]).buffer); };
  const store = createPlayerMemory({ dir, embed });
  met(store, 'g1', ['Bob loves a pigeon.', 'Bob hates pigeon pie.']);
  for (let i = 0; i < 3; i++) met(store, `f${i}`, ['a', 'b', 'c', 'd'].map(x => `Filler ${x}${i}.`));
  const g = store.open({ game: 'g9', label: 'x', seats: [{ seat: 'Ann', player: who('ann', 'Ann') }, { seat: 'Bob', player: who('bob', 'Bob') }], history: s => EVENTS[s], onBack: b => came.push(b) });
  const say = (text, turn, who = 'Bob') => g.notice({ who, text, turn });
  await say('Even the bird says hello', 1); await say('That bird again', 1);
  assert.deepEqual(came.map(c => [c.seat, c.note]), [['Ann', 'Bob loves a pigeon.']], 'one in a turn');
  await say('Another bird', 2, 'Ann'); assert.equal(came.length, 1, 'your own words don’t count');
  await say('Another bird', 2); await say('Another bird', 3);
  assert.deepEqual([came.length, g.back('Ann').length], [2, 2], 'never the same note twice');
  assert.match(g.recall('Ann'), /WHAT YOU REMEMBER[\s\S]*CAME BACK TO YOU[\s\S]*Bob said "Even the bird says hello"/u);
  assert.doesNotMatch(g.first('Ann'), /CAME BACK/u);
  assert.ok(seen.every(s => !/\bBob\b/u.test(s)), 'a name is no clue');
  assert.ok(COMES_BACK >= 2);
  await store.open({ game: 'g10', label: 'x', seats: [{ seat: 'Ann', player: who('ann', 'Ann', 'off') }, { seat: 'Bob', player: who('bob', 'Bob') }], history: s => EVENTS[s], onBack: () => assert.fail('memory is off') }).notice({ who: 'Bob', text: 'bird', turn: 1 });
});
