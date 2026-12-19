// Workshop Stage 3 (2026-12-19): Brad's pool browser, Steve's research tab, and Modern sideboard edits. Every check here
// runs on a synthetic catalog and a throwaway SQLite file, never Steve's real data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop, editDraft, checkDraft } from '../server/magic/workshop.mjs';
import { searchCards } from '../server/magic/catalog.mjs';

const card = fields => ({ cost: '{R}', mv: 1, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common',
  legal: ['commander', 'modern'], identity: 'R', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Red Boss', oracle_id: 'o-boss', type: 'Legendary Creature', commander: true, legal: ['commander'], rarity: 'mythic', mv: 3 }),
  card({ name: 'Blue Boss', oracle_id: 'o-blue', identity: 'U', type: 'Legendary Creature', commander: true, legal: ['commander'], rarity: 'mythic', mv: 3 }),
  card({ name: 'Mountain', oracle_id: 'o-mtn', type: 'Basic Land — Mountain', cost: '', mv: 0 }),
  card({ name: 'Bolt Example', oracle_id: 'o-bolt', text: 'Deal 3 damage to any target.', edhrec_rank: 1 }),
  card({ name: 'Burn Example', oracle_id: 'o-burn', text: 'Deal 3 damage to any target.', edhrec_rank: 2 }),
  card({ name: 'Rats Example', oracle_id: 'o-rats', type: 'Creature', mv: 3, text: 'A deck can have any number of cards named Rats Example.' }),
  card({ name: 'Seven Example', oracle_id: 'o-seven', type: 'Creature', mv: 2, text: 'A deck can have up to seven cards named Seven Example.' }),
  card({ name: 'Blue Spell', oracle_id: 'o-bluespell', identity: 'U', cost: '{U}', text: 'Counter target spell.', rarity: 'uncommon' }),
  card({ name: 'Gold Example', oracle_id: 'o-gold', identity: 'UR', cost: '{U}{R}', mv: 2, text: 'Draw a card. Deal 1 damage to any target.', rarity: 'uncommon' }),
  card({ name: 'Rock Example', oracle_id: 'o-rock', identity: '', cost: '{2}', mv: 2, type: 'Artifact', text: '{T}: Add {C}.', rarity: 'rare' }),
  card({ name: 'Unbuilt Burn', oracle_id: 'o-unbuilt', xmage: false, text: 'Deal 4 damage to any target.' }),
  // Thirty cards that tie on everything but their name, so paging order rests on the tie-breaks.
  ...Array.from({ length: 30 }, (_, i) => card({ name: `Filler ${String(i).padStart(2, '0')}`, oracle_id: `o-f${i}`, type: 'Sorcery', mv: 4 })),
];
const catalog = { built_at: '2026-12-14', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };

function setup(t, callModel = async () => ({ content: '{"reply":"ok"}' })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-pool-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, callModel });
  return { home, db };
}
const modern = (home, edits) => {
  const deck = home.create('Burn', { format: 'modern' });
  return edits ? home.change(deck.id, { generation: deck.generation, edits }) : deck;
};
const commanderDeck = home => {
  const deck = home.create('Boss');
  return home.change(deck.id, { generation: deck.generation, edits: [{ action: 'commander', name: 'Red Boss' }, { action: 'add', name: 'Mountain', count: 99 }] });
};
const find = (result, name) => result.cards.find(c => c.name === name);

test('a fourth copy stays in the pool with add turned off; copies count across main deck and sideboard', t => {
  const { home } = setup(t);
  let deck = modern(home, [{ action: 'add', name: 'Bolt Example', count: 3 }]);
  assert.equal(find(home.pool(deck.id, { q: 'Bolt Example' }), 'Bolt Example').state, 'addable');
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Bolt Example', zone: 'side' }] });
  const bolt = find(home.pool(deck.id, { q: 'Bolt Example' }), 'Bolt Example');
  assert.deepEqual([bolt.state, bolt.main, bolt.side, bolt.limit], ['full', 3, 1, 4], 'still listed, at its limit');
  assert.throws(() => home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Bolt Example' }] }),
    /Bolt Example exceeds its copy limit of 4 \(main deck and sideboard together\)/u);
});

test('basic lands and cards that say so may run past four', t => {
  const { home } = setup(t);
  const deck = modern(home, [{ action: 'add', name: 'Mountain', count: 20 }, { action: 'add', name: 'Rats Example', count: 30 }, { action: 'add', name: 'Seven Example', count: 7 }]);
  const pool = home.pool(deck.id, { limit: 60 });
  assert.equal(find(pool, 'Mountain').state, 'addable');
  assert.equal(find(pool, 'Rats Example').state, 'addable');
  assert.deepEqual([find(pool, 'Seven Example').state, find(pool, 'Seven Example').limit], ['full', 7]);
});

test('a main-to-sideboard move is one change: checked whole, refused whole, undone whole', t => {
  const { home } = setup(t);
  let deck = modern(home, [{ action: 'add', name: 'Bolt Example', count: 4 }, { action: 'add', name: 'Mountain', count: 56 }]);
  const before = structuredClone(deck.draft);
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'move', name: 'Bolt Example', count: 2, to: 'side' }] });
  assert.deepEqual(deck.draft.cards.find(c => c.name === 'Bolt Example').count, 2);
  assert.deepEqual(deck.draft.sideboard, [{ name: 'Bolt Example', count: 2 }]);
  deck = home.change(deck.id, { generation: deck.generation, undo: true });
  assert.deepEqual(deck.draft.cards, before.cards, 'one undo puts both halves back');
  assert.deepEqual(deck.draft.sideboard ?? [], []);
  // Moving more than the zone holds, or a batch whose second edit fails, changes nothing at all.
  assert.throws(() => home.change(deck.id, { generation: deck.generation, edits: [{ action: 'move', name: 'Bolt Example', count: 5, to: 'side' }] }), /Missing copies to move/u);
  assert.throws(() => home.change(deck.id, { generation: deck.generation, edits: [
    { action: 'move', name: 'Bolt Example', count: 1, to: 'side' }, { action: 'add', name: 'Unbuilt Burn' }] }), /No playable Modern card/u);
  assert.deepEqual(home.detail(deck.id).draft.cards, before.cards);
  assert.throws(() => editDraft({ format: 'commander', commander: 'Red Boss', cards: [{ name: 'Bolt Example', count: 1 }] },
    [{ action: 'move', name: 'Bolt Example', to: 'side' }], catalog), /Only Modern decks have a sideboard/u);
});

test('a sixteenth sideboard card is refused, and a 59-card draft is a draft, not an error', t => {
  const { home } = setup(t);
  let deck = modern(home, [{ action: 'add', name: 'Mountain', count: 59 }, { action: 'add', name: 'Rats Example', count: 15, zone: 'side' }]);
  assert.throws(() => home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Bolt Example', zone: 'side' }] }),
    /A Modern sideboard holds up to 15 cards/u);
  assert.throws(() => home.change(deck.id, { generation: deck.generation, edits: [{ action: 'move', name: 'Mountain', to: 'side' }] }),
    /A Modern sideboard holds up to 15 cards/u);
  assert.equal(deck.checks.ready, false);
  assert.deepEqual(deck.checks.issues, ['A Modern deck needs at least 60 cards in the maindeck.']);
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Mountain' }] });
  assert.equal(deck.checks.ready, true);
  assert.equal(deck.checks.side, 15);
  // A draft that somehow holds 16 (an old import) is reported, not silently trimmed.
  assert.match(checkDraft({ format: 'modern', cards: [{ name: 'Mountain', count: 60 }], sideboard: [{ name: 'Rats Example', count: 16 }] }, catalog).issues.join(' '),
    /sideboard holds up to 15/u);
});

test('changing the commander re-checks the pool', t => {
  const { home } = setup(t);
  let deck = commanderDeck(home);
  const blue = () => find(home.pool(deck.id, { q: 'Blue Spell', all: '1' }), 'Blue Spell');
  assert.equal(blue().state, 'ineligible');
  assert.match(blue().reason, /outside Red Boss's color identity/u);
  assert.equal(find(home.pool(deck.id, { q: 'Blue Spell' }), 'Blue Spell'), undefined, 'the default pool is this deck\'s pool');
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'commander', name: 'Blue Boss' }] });
  assert.equal(blue().state, 'addable');
  assert.equal(find(home.pool(deck.id, { q: 'Blue Boss' }), 'Blue Boss'), undefined, 'the commander is not offered as one of the 99');
});

test('research keeps what Steve found; a card that no longer fits is marked, not rewritten', async t => {
  const outputs = [{ reply: 'Looking.', lookup: { kind: 'cards', query: 'damage' } }, { reply: 'Found Bolt and Burn.' }];
  const { home } = setup(t, async () => ({ content: JSON.stringify(outputs.shift()) }));
  let deck = commanderDeck(home);
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Find burn.' });
  const stored = structuredClone(deck.research);
  assert.ok(home.research(deck.id).entries[0].cards.every(c => c.now.state === 'addable'));
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'commander', name: 'Blue Boss' }] });
  const entry = home.research(deck.id).entries[0];
  assert.equal(entry.id, 'r1');
  assert.ok(entry.cards.length >= 2);
  assert.ok(entry.cards.every(c => c.now.state === 'ineligible' && /outside Blue Boss's color identity/u.test(c.now.reason)));
  assert.deepEqual(home.detail(deck.id).research, stored, 'the stored evidence is exactly what he found');
});

test('a swap filed after Brad changed the deck joins the board; accepting it checks the deck as it is then', async t => {
  let finish;
  let calls = 0;
  const { home } = setup(t, async () => {
    calls++;
    if (calls === 1) return { content: JSON.stringify({ reply: 'Looking.', lookup: { kind: 'cards', query: 'damage' } }) };
    return new Promise(resolve => { finish = resolve; });
  });
  let deck = commanderDeck(home);
  const chat = home.chat(deck.id, { generation: deck.generation, message: 'Swap a Mountain for Burn.' });
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'remove', name: 'Mountain', count: 2 }] });
  finish({ content: JSON.stringify({ reply: "I'd swap one.", swaps: [{ out: [{ name: 'Mountain', count: 98 }], in: [{ name: 'Burn Example', from: 'r1' }],
    rationale: 'r', improvement: 'i', tradeoffs: 't' }] }) });
  let after = await chat;
  assert.equal(after.draft.cards.find(c => c.name === 'Mountain').count, 97, "Brad's edit stands");
  assert.equal(after.turns.at(-1).reply, "I'd swap one.");
  assert.equal(after.turns.at(-1).outcome.status, 'filed');
  assert.equal(after.research[0].id, 'r1');
  // It was checked against 99 Mountains; there are 97 now, so accepting it can't apply it.
  after = home.decide(after.id, { generation: after.generation, swap: 'c1', decision: 'accept' });
  assert.equal(after.considering[0].status, 'void');
  assert.match(after.considering[0].reasons[0], /Missing copies to remove: Mountain/u);
  assert.equal(after.draft.cards.find(c => c.name === 'Mountain').count, 97);
  assert.equal(after.cardProvenance?.['o-burn'], undefined);
});

test('opening a saved deck, its pool and its research writes nothing', t => {
  const { home, db } = setup(t);
  let deck = commanderDeck(home);
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'remove', name: 'Mountain' }, { action: 'add', name: 'Bolt Example' }] });
  const row = () => db.prepare('SELECT generation, data, updated FROM workshop_decks WHERE id = ?').get(deck.id);
  const before = row();
  home.detail(deck.id);
  home.list();
  home.pool(deck.id, { q: 'damage', all: '1' });
  home.pool(deck.id, { offset: '20', limit: '60', pick: 'RC', rarity: 'common,rare', mvMin: '1', mvMax: '3' });
  home.research(deck.id);
  assert.deepEqual(row(), before);
});

test('the pool browses with no search, pages in a fixed order without repeats, and filters', t => {
  const { home } = setup(t);
  const deck = modern(home);
  const everything = home.pool(deck.id, { limit: 60 });
  assert.equal(everything.total, everything.cards.length);
  assert.ok(everything.total > 30, 'browseable with no search term');
  assert.equal(everything.cards.some(c => c.name === 'Unbuilt Burn'), false, 'XMage lacks it');
  const pages = [];
  for (let offset = 0; offset < everything.total; offset += 7) pages.push(...home.pool(deck.id, { offset, limit: 7 }).cards.map(c => c.name));
  assert.deepEqual(pages, everything.cards.map(c => c.name), 'pages join up exactly');
  assert.equal(new Set(pages).size, pages.length);
  const names = args => home.pool(deck.id, { limit: 60, ...args }).cards.map(c => c.name);
  assert.deepEqual(names({ pick: 'C' }), ['Rock Example'], 'colorless on its own');
  assert.equal(names({ pick: 'R' }).includes('Rock Example'), false);
  assert.deepEqual(names({ pick: 'UC' }).sort(), ['Blue Spell', 'Gold Example', 'Rock Example']);
  assert.deepEqual(names({ multi: '1' }), ['Gold Example'], 'multicolored on its own');
  assert.deepEqual(names({ multi: '1', pick: 'U' }), ['Gold Example']);
  assert.deepEqual(names({ multi: '1', pick: 'G' }), [], 'multicolored and sharing a picked color');
  assert.deepEqual(names({ rarity: 'rare' }), ['Rock Example']);
  assert.equal(names({ pick: 'R' }).includes('Gold Example'), true);
  assert.deepEqual(names({ mvMin: '2', mvMax: '3', type: 'creature' }).sort(), ['Rats Example', 'Seven Example']);
  const all = home.pool(deck.id, { q: 'Unbuilt Burn', all: '1' });
  assert.deepEqual([find(all, 'Unbuilt Burn').state, find(all, 'Unbuilt Burn').refusedBy], ['ineligible', 'xmage']);
  // Steve's search keeps its old shape: a dozen, best first.
  assert.equal(searchCards(catalog, { query: 'damage' }).cards[0].name, 'Bolt Example');
});
