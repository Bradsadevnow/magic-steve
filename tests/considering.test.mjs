// Workshop Stage 4 (2026-12-19): the Considering board. Steve proposes swaps (out, in with provenance, rationale,
// improvement, tradeoffs); Brad accepts or rejects; nothing Steve says changes the deck by itself. Synthetic catalog,
// throwaway SQLite only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop, WORKSHOP_VERSION } from '../server/magic/workshop.mjs';
import { boardLines, normalizeSwap } from '../server/magic/considering.mjs';

const card = fields => ({ cost: '{R}', mv: 1, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common',
  legal: ['commander', 'modern'], identity: 'R', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Mountain', oracle_id: 'o-mtn', type: 'Basic Land — Mountain', cost: '', mv: 0 }),
  card({ name: 'Bolt Example', oracle_id: 'o-bolt', text: 'Deal 3 damage to any target.' }),
  card({ name: 'Burn Example', oracle_id: 'o-burn', text: 'Deal 3 damage to any target.' }),
];
const catalog = { built_at: '2026-12-14', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };
const full = { rationale: 'more reach', improvement: 'closes games a turn sooner against creature decks', tradeoffs: 'fewer lands' };

function setup(t, outputs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-considering-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify(outputs.shift() ?? { reply: 'ok' }) }; } });
  let deck = home.create('Burn', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Mountain', count: 56 }, { action: 'add', name: 'Bolt Example', count: 4 }] });
  const s = { home, prompts, deck };
  s.chat = async message => (s.deck = await home.chat(s.deck.id, { generation: s.deck.generation, message }));
  s.decide = (swap, decision, note) => (s.deck = home.decide(s.deck.id, { generation: s.deck.generation, swap, decision, note }));
  return s;
}
const search = { reply: 'Looking.', lookup: { kind: 'cards', query: 'damage' } };

test('a swap with every field is filed and waits; the deck does not change until Brad accepts', async t => {
  const s = setup(t, [search, { reply: "I'd swap two Mountains for Burn.", swaps: [{ out: [{ name: 'Mountain', count: 2 }], in: [{ name: 'Burn Example', count: 2, from: 'r1' }], ...full }] }]);
  await s.chat('What would you change?');
  const [entry] = s.deck.considering;
  assert.deepEqual([entry.id, entry.status, entry.by, entry.rationale, entry.improvement, entry.tradeoffs],
    ['c1', 'pending', 'steve', full.rationale, full.improvement, full.tradeoffs]);
  assert.deepEqual(entry.in, [{ name: 'Burn Example', count: 2, zone: 'main', from: 'r1', research_catalog_revision: '2026-12-14' }]);
  assert.equal(entry.workshop, WORKSHOP_VERSION);
  assert.ok(entry.catalog_revision && Number.isInteger(entry.generation));
  assert.deepEqual(entry.preview, ['−2 Mountain', '+2 Burn Example']);
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Mountain').count, 56);
  assert.equal(s.deck.boardCards['Burn Example'].oracle_id, 'o-burn', 'the board chips carry faces');
  s.decide('c1', 'accept');
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Mountain').count, 54);
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Burn Example').count, 2);
  assert.deepEqual(s.deck.considering[0].changes, ['−2 Mountain', '+2 Burn Example (from r1)']);
  assert.throws(() => s.decide('c1', 'reject'), /c1 is already accepted/u);
});

test('a swap missing its rationale, improvement or tradeoffs is refused and he hears which', async t => {
  const s = setup(t, [{ reply: 'Swap.', swaps: [{ out: [{ name: 'Mountain' }], in: [{ name: 'Bolt Example', from: 'deck' }], rationale: 'why not' }] },
    { reply: 'Old style.', edits: [{ action: 'remove', name: 'Mountain' }] }]);
  await s.chat('Change something.');
  assert.deepEqual(s.deck.turns[0].outcome, { status: 'refused',
    reasons: ['A swap needs an intended improvement (what should get better), its tradeoffs (what the deck gives up).'] });
  assert.equal(s.deck.considering, undefined);
  await s.chat('Try again.');
  assert.match(s.prompts[1].at(-1).content, /^\(Workshop: a swap you proposed was NOT filed: A swap needs an intended improvement/u);
  assert.match(s.deck.turns[1].outcome.reasons[0], /^A swap needs a rationale/u, 'an old-style edit list is a swap without its fields');
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Mountain').count, 56);
});

test('a swap the deck could not take is never filed; an accepted one comes back off the board with one Undo', async t => {
  const s = setup(t, [{ reply: 'A fifth Bolt.', swaps: [{ out: [{ name: 'Mountain' }], in: [{ name: 'Bolt Example', from: 'deck' }], ...full }] },
    { reply: 'Cut one.', swaps: [{ out: [{ name: 'Bolt Example' }], in: [], ...full }] }]);
  await s.chat('More Bolts?');
  assert.match(s.deck.turns[0].outcome.reasons[0], /Bolt Example exceeds its copy limit of 4/u);
  assert.equal(s.deck.considering, undefined);
  await s.chat('Cut one then.');
  const before = structuredClone(s.deck.draft);
  s.decide('c1', 'accept');
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Bolt Example').count, 3);
  s.deck = s.home.change(s.deck.id, { generation: s.deck.generation, undo: true });
  assert.deepEqual(s.deck.draft, before);
  assert.equal(s.deck.considering[0].status, 'pending', 'back on the board');
});

test('an accepted Modern sideboard swap moves copies in one change, and Undo reopens it', async t => {
  const s = setup(t, [{ reply: 'Board one Bolt.', swaps: [{ out: [{ name: 'Bolt Example' }], in: [{ name: 'Bolt Example', zone: 'side', from: 'deck' }], ...full }] }]);
  await s.chat('Move a Bolt to the side.');
  s.decide('c1', 'accept');
  assert.equal(s.deck.considering[0].status, 'accepted');
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Bolt Example').count, 3);
  assert.deepEqual(s.deck.draft.sideboard, [{ name: 'Bolt Example', count: 1 }]);
  s.deck = s.home.change(s.deck.id, { generation: s.deck.generation, undo: true });
  assert.equal(s.deck.draft.cards.find(c => c.name === 'Bolt Example').count, 4);
  assert.deepEqual(s.deck.considering[0].status, 'pending');
  assert.equal(s.deck.considering[0].changes, undefined);
});

test('a rejection and its note reach his next prompt on the board, and pending swaps are listed first', async t => {
  const s = setup(t, [search, { reply: 'Two ideas.', swaps: [
    { out: [{ name: 'Mountain' }], in: [{ name: 'Burn Example', from: 'r1' }], ...full },
    { out: [{ name: 'Mountain', count: 2 }], in: [], ...full }] }, { reply: 'Got it.' }]);
  await s.chat('Ideas?');
  s.decide('c1', 'reject', 'too few lands already');
  await s.chat('Thoughts?');
  const system = s.prompts.at(-1)[0].content;
  assert.match(system, /"consideringBoard":\["c2 \[pending\] out 2 Mountain; in nothing; expected: closes games/u);
  assert.match(system, /c1 \[rejected: \\"too few lands already\\"\] out Mountain; in Burn Example/u);
  assert.match(system, /You never change the deck yourself/u);
});

test('Save version records the swaps accepted since the last one, once', async t => {
  const s = setup(t, [search, { reply: 'Swap.', swaps: [
    { out: [{ name: 'Mountain' }], in: [{ name: 'Burn Example', from: 'r1' }], ...full },
    { out: [{ name: 'Mountain' }], in: [{ name: 'Burn Example', from: 'r1' }], ...full }] }]);
  await s.chat('Swaps?');
  s.decide('c1', 'accept');
  s.deck = await s.home.save(s.deck.id, { generation: s.deck.generation });
  s.decide('c2', 'accept');
  s.deck = await s.home.save(s.deck.id, { generation: s.deck.generation });
  assert.deepEqual(s.deck.versions.map(v => v.swaps), [['c1'], ['c2']]);
});

test('swaps are normalized: counts, zones, caps and an empty swap', () => {
  const { swap, missing } = normalizeSwap({ out: [{ name: 'A', count: 0 }, { name: 'B', zone: 'commander' }], in: [{ name: 'C', count: 3, zone: 'side', from: 'r2' }] });
  assert.deepEqual(swap.out, [{ name: 'A', count: 1, zone: 'main' }]);
  assert.deepEqual(swap.in, [{ name: 'C', count: 3, zone: 'side', from: 'r2' }]);
  assert.deepEqual(missing, ['rationale', 'improvement', 'tradeoffs']);
  assert.deepEqual(normalizeSwap({}).missing[0], 'cards');
  assert.deepEqual(boardLines([]), []);
});

test('a lookup in Gemma\'s own tool-call syntax runs, and a swap in broken JSON is repaired rather than lost', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-considering-raw-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const raw = [
    'Let me check.\n<|tool_call>call:research{"query":"damage","type":"cards"}<tool_call|>',
    '```json\n{"reply":"Swap two.","swaps":[{"out":[{"name":"Mountain","count":2}]],"in":[{"name":"Burn Example","count":2,"from":"r1"}],"rationale":"r","improvement":"i","tradeoffs":"t"}]}\n```',
    '{"reply":"Broken again.","swaps":[{"out":[{"name":"Mountain"}],"in":[{"name":"Burn Example","from":"r1"}]}}',
    JSON.stringify({ reply: 'Fixed.', swaps: [{ out: [{ name: 'Mountain' }], in: [{ name: 'Burn Example', from: 'r1' }], rationale: 'r', improvement: 'i', tradeoffs: 't' }] }),
  ];
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: raw.shift() }; } });
  let deck = home.create('Burn', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Mountain', count: 60 }] });
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Find burn and swap.' });
  assert.equal(deck.research[0].id, 'r1', 'the native call was run as a lookup');
  assert.equal(deck.research[0].query.type ?? null, null, '"type": "cards" was the kind, not a card type');
  assert.deepEqual(deck.considering.map(c => [c.id, c.out[0].count, c.in[0].name]), [['c1', 2, 'Burn Example']], 'the "]]" slip is mended');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Another.' });
  assert.match(prompts.at(-1).at(-1).content, /^Your last answer was not valid JSON, so the swap in it was lost/u);
  assert.equal(deck.turns[1].reply, 'Fixed.');
  assert.equal(deck.considering[1].id, 'c2');
});
