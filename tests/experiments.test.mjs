// Workshop Stage 6 (2026-12-19): experiments. An accepted swap is tested by the games played with it. Evidence comes
// from the game records (exposure, record), Steve's reads are beliefs, Brad's verdict decides, and a revert is a linked
// swap he accepts like any other. Synthetic catalog and game folders, throwaway SQLite only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop } from '../server/magic/workshop.mjs';
import { creditGames, experimentFor, gameExposure, winRange, MIN_GAMES } from '../server/magic/experiments.mjs';

const card = fields => ({ cost: '{R}', mv: 1, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common',
  legal: ['commander', 'modern'], identity: 'R', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Mountain', oracle_id: 'o-mtn', type: 'Basic Land — Mountain', cost: '', mv: 0, text: '({T}: Add {R}.)' }),
  card({ name: 'Bolt Example', oracle_id: 'o-bolt', text: 'Deal 3 damage to any target.' }),
  card({ name: 'Burn Example', oracle_id: 'o-burn', text: 'Deal 3 damage to any target.' }),
];
const catalog = { built_at: '2026-12-14', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };
const full = { rationale: 'more reach', improvement: 'closes games a turn sooner', tradeoffs: 'fewer lands' };
const search = { reply: 'Looking.', lookup: { kind: 'cards', query: 'damage' } };

/** One finished game folder as the table writes it, with Steve's hands and events. */
function game(dir, name, { deck, version, winner = 'steve', opponent = 'Red Example', list = null, hand = [], events = [] }) {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ id: name, opponent: 'cpu', opponent_deck: opponent,
    workshop: { id: deck, version, ...(list && { list_sha256: list }) } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'game_over', winner, finished_at: '2026-12-19T00:00:00Z' }));
  const rows = [
    { board: [{ name: 'Steve', is_you: true, hand: hand.map(n => ({ name: n })), battlefield: [] }, { name: 'Mage' }], events: [] },
    { board: [{ name: 'Steve', is_you: true, hand: [], battlefield: [] }], events: events.map(([type, cardName, player = 'Steve']) => ({ type, card: cardName, player })) },
  ];
  fs.writeFileSync(path.join(folder, 'observations.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return folder;
}

function setup(t, outputs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-experiments-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const games = path.join(dir, 'games');
  fs.mkdirSync(games);
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => games, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify(outputs.shift() ?? { reply: 'ok' }) }; } });
  let deck = home.create('Burn', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Mountain', count: 56 }, { action: 'add', name: 'Bolt Example', count: 4 }] });
  const s = { home, prompts, deck, games };
  s.chat = async message => (s.deck = await home.chat(s.deck.id, { generation: s.deck.generation, message }));
  s.decide = (swap, decision) => (s.deck = home.decide(s.deck.id, { generation: s.deck.generation, swap, decision }));
  s.evaluate = (swap, verdict, note) => (s.deck = home.evaluate(s.deck.id, { generation: s.deck.generation, swap, verdict, note }));
  s.save = async () => (s.deck = await home.save(s.deck.id, { generation: s.deck.generation }));
  s.game = (name, opts) => game(games, name, { deck: s.deck.id, ...opts });
  s.x = id => s.home.detail(s.deck.id).experiments.list.find(item => item.id === id);
  return s;
}

async function withSwap(t, more = []) {
  const s = setup(t, [search, { reply: 'Two Burn for two Mountains.', swaps: [{ out: [{ name: 'Mountain', count: 2 }], in: [{ name: 'Burn Example', count: 2, from: 'r1' }], ...full }] }, ...more]);
  await s.save();
  await s.chat('Find me more burn.');
  s.decide('c1', 'accept');
  return s;
}

test('exposure reads Steve\'s hand, battlefield, draws and plays; the opponent\'s cards don\'t count', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-exposure-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = game(dir, 'g1', { deck: 'd', version: 1, hand: ['Bolt Example'],
    events: [['DREW_CARD', 'Burn Example'], ['SPELL_CAST', 'Bolt Example'], ['SPELL_CAST', 'Mountain Goat', 'Mage'], ['LAND_PLAYED', 'Mountain']] });
  const e = gameExposure(folder);
  assert.deepEqual([...e.seen].sort(), ['bolt example', 'burn example', 'mountain']);
  assert.deepEqual([...e.used].sort(), ['bolt example', 'mountain']);
  assert.equal(gameExposure(path.join(dir, 'nothing')), null, 'a folder without observations has no exposure, not zero exposure');
});

test('a swap is an experiment: unsaved, then waiting, then tested by the games on its version', async t => {
  const s = await withSwap(t);
  assert.equal(s.x('c1').status, 'unsaved');
  assert.match(s.x('c1').said, /Save a version/u);
  await s.save();
  assert.deepEqual([s.x('c1').status, s.x('c1').versions, s.x('c1').baselineVersion], ['waiting', [2], 1]);
  s.game('2026-12-19_10-00-00_a', { version: 1, winner: 'mage', events: [['SPELL_CAST', 'Mountain']] });
  s.game('2026-12-19_10-00-01_b', { version: 2, winner: 'steve', hand: ['Burn Example'], events: [['SPELL_CAST', 'Burn Example']] });
  s.game('2026-12-19_10-00-02_c', { version: 2, winner: 'mage', hand: ['Burn Example'] });
  s.game('2026-12-19_10-00-03_d', { version: 'draft', winner: 'steve', list: 'no-such-list', hand: ['Burn Example'], events: [['SPELL_CAST', 'Burn Example']] });
  const x = s.x('c1');
  assert.equal(x.status, 'testing');
  // Opportunity (Workshop 10): only the game with events counts; no battlefield was recorded, so it was never affordable.
  assert.deepEqual(x.incoming, [{ name: 'Burn Example', zone: 'main', included: 2, read: 2, seen: 2, used: 1,
    opportunity: { games: 1, affordable: 0, cast: 1, waited: 0, quality: 'estimated' },
    heldNote: 'seen in 1 game without being used: held, unaffordable or no target; the record can\'t tell which' }]);
  assert.deepEqual([x.record.wins, x.record.losses, x.record.enough], [1, 1, false]);
  assert.equal(x.record.note, '2 games: too few to tell');
  assert.deepEqual([x.baseline.wins, x.baseline.losses], [0, 1], 'the version before it, for comparison');
  assert.equal(x.outgoing[0].name, 'Mountain');
  assert.equal(s.home.detail(s.deck.id).experiments.unversioned, 1, 'a draft game with another list is not credited');
});

test('a draft game counts for the saved version with the same list hash, and an unseen card means untested', () => {
  const versions = [{ version: 1 }, { version: 2 }];
  const credited = creditGames([{ id: 'g', version: 'draft', list_sha256: 'h2' }, { id: 'h', version: 'draft', list_sha256: 'zz' }, { id: 'i', version: 1 }],
    versions, v => `h${v.version}`);
  assert.deepEqual(credited.map(g => [g.credited, g.how]), [[2, 'draft with the same list'], [null, 'unversioned draft'], [1, 'saved version']]);
  const deck = { versions, considering: [] };
  const entry = { id: 'c1', status: 'accepted', version: 2, out: [], in: [{ name: 'Burn Example', count: 2, zone: 'main' }], improvement: 'x' };
  const x = experimentFor(entry, deck, [{ id: 'g', credited: 2, winner: 'mage' }], () => ({ seen: new Set(), used: new Set() }));
  assert.equal(x.status, 'unexposed', 'never seen is "not tested yet", never "not supported"');
  assert.match(x.said, /Not tested yet/u);
});

test('win ranges stay wide on few games', () => {
  assert.equal(winRange(0, 0), null);
  const [low, high] = winRange(2, 3);
  assert.ok(low < 0.3 && high > 0.9, `2 of 3 is anywhere from ${low} to ${high}`);
  assert.equal(MIN_GAMES, 5);
});

test('Steve sees the evidence and gives a read; it is kept as his belief and never as a verdict', async t => {
  const s = await withSwap(t, [{ reply: 'Burn looks good so far.', assessments: [
    { swap: 'c1', read: 'Supported', why: 'Burn was cast in its only game and we won.' },
    { swap: 'c9', read: 'supported', why: 'no such swap' },
    { swap: 'c1', read: 'amazing', why: 'not a read' },
  ] }]);
  await s.save();
  s.game('2026-12-19_10-00-01_b', { version: 2, winner: 'steve', hand: ['Burn Example'], events: [['SPELL_CAST', 'Burn Example']] });
  await s.chat('How are the swaps doing?');
  const system = s.prompts.at(-1).map(m => m.content).join('\n');
  assert.match(system, /"experiments":\["c1 \[testing\] expected: closes games a turn sooner \| 1-0 in 1 games/u);
  assert.match(system, /Burn Example seen in 1\/1, used in 1\/1/u);
  assert.match(system, /Seen but not used is not a failure/u);
  const x = s.x('c1');
  assert.equal(x.assessments.length, 1);
  assert.deepEqual([x.assessments[0].read, x.assessments[0].by], ['supported', 'steve']);
  assert.equal(x.evaluation, null, 'his read is not a verdict');
  assert.deepEqual(s.deck.turns.at(-1).assessed, ['c1']);
});

test('Brad\'s verdict keeps the evidence it was based on; Revert files a linked swap and the deck waits for Accept', async t => {
  const s = await withSwap(t);
  await s.save();
  s.game('2026-12-19_10-00-01_b', { version: 2, winner: 'mage', hand: ['Burn Example'] });
  s.evaluate('c1', 'testing', 'need more games');
  assert.equal(s.x('c1').evaluation.verdict, '⏳ Keep testing');
  assert.deepEqual(s.x('c1').evaluation.evidence.games, ['2026-12-19_10-00-01_b']);
  const before = JSON.stringify(s.deck.draft);
  s.evaluate('c1', 'revert', 'it sat in hand');
  assert.equal(JSON.stringify(s.deck.draft), before, 'a verdict never changes the deck by itself');
  const c2 = s.deck.considering.find(item => item.id === 'c2');
  assert.deepEqual([c2.status, c2.by, c2.revises], ['pending', 'brad', 'c1']);
  assert.deepEqual(c2.out, [{ name: 'Burn Example', count: 2, zone: 'main' }]);
  assert.deepEqual(c2.in, [{ name: 'Mountain', count: 2, zone: 'main', from: 'c1' }]);
  assert.match(c2.rationale, /Revert c1: it sat in hand/u);
  assert.throws(() => s.evaluate('c1', 'revert'), /already waiting/u);
  s.decide('c2', 'accept');
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Mountain').count, 56);
  assert.deepEqual(s.x('c1').revisedBy, [{ id: 'c2', status: 'accepted' }]);
  await s.save();
  assert.deepEqual(s.x('c1').versions, [2], 'versions after the revert no longer test c1');
  assert.throws(() => s.evaluate('c9', 'keep'), /not on this deck/u);
});

test('Steve can revise a swap; "from" a swap only brings back what it took out', async t => {
  const s = await withSwap(t, [
    { reply: 'Bring back the Bolts.', swaps: [{ out: [{ name: 'Burn Example', count: 2 }], in: [{ name: 'Bolt Example', count: 2, from: 'c1' }], revises: 'c1', ...full }] },
    { reply: 'Revise c7.', swaps: [{ out: [{ name: 'Burn Example', count: 1 }], in: [{ name: 'Mountain', count: 1, from: 'c1' }], revises: 'c7', ...full }] },
    { reply: 'Undo it.', swaps: [{ out: [{ name: 'Burn Example', count: 2 }], in: [{ name: 'Mountain', count: 2, from: 'c1' }], revises: 'c1', ...full }] },
  ]);
  await s.chat('Revise it.');
  assert.match(s.deck.turns.at(-1).outcome.reasons.join(), /c1 didn't take Bolt Example out/u);
  await s.chat('Again.');
  assert.match(s.deck.turns.at(-1).outcome.reasons.join(), /must name an accepted swap/u);
  await s.chat('Undo it.');
  const filed = s.deck.considering.at(-1);
  assert.deepEqual([filed.status, filed.revises, filed.by], ['pending', 'c1', 'steve']);
});
