// Card grounding for Brew (Workshop 9, 2026-12-20): deck sheet, exact Oracle text into a per-deck cache, cards named
// without being read sent back once, and two standards at extraction (mechanical claims checked, judgments kept).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deckSheet, namedDeckCards, readCards, verifiedForPrompt } from '../server/magic/card-grounding.mjs';
import { createWorkshop } from '../server/magic/workshop.mjs';
import { groundBrewProposals, mechanicalClaims } from '../server/memory-extraction.mjs';

const cards = [
  { name: 'Kozilek, the Great Distortion', commander: true, identity: '', cost: '{8}{C}{C}', mv: 10, type: 'Legendary Creature — Eldrazi', pt: '12/12', text: 'When you cast this spell, if you have fewer than seven cards in hand, draw cards equal to the difference.\nMenace' },
  { name: 'Darksteel Monolith', identity: '', cost: '{8}', mv: 8, type: 'Artifact', text: 'Indestructible\nOnce each turn, you may pay {0} rather than pay the mana cost for a colorless spell you cast from your hand.' },
  { name: 'Forsaken Monument', identity: '', cost: '{5}', mv: 5, type: 'Legendary Artifact', text: 'Colorless creatures you control get +2/+2.\nWhenever you tap a permanent for {C}, add an additional {C}.\nWhenever you cast a colorless spell, you gain 2 life.' },
  { name: 'Thran Dynamo', identity: '', cost: '{4}', mv: 4, type: 'Artifact', text: '{T}: Add {C}{C}{C}.' },
  { name: 'Zhulodok, Void Gorger', identity: '', cost: '{5}{C}{C}', mv: 7, type: 'Legendary Creature — Eldrazi', pt: '7/4', text: 'Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade."' },
  { name: 'Wastes', identity: '', cost: '', mv: 0, type: 'Basic Land', text: '{T}: Add {C}.' },
].map(card => ({ legal: ['commander'], xmage: true, keywords: [], tags: [], ...card }));
const catalog = { cards, byName: new Map(cards.map(card => [card.name.toLowerCase(), card])) };
const draft = { name: 'Eldrazi', format: 'commander', commander: 'Kozilek, the Great Distortion', cards: [
  { name: 'Darksteel Monolith', count: 1 }, { name: 'Forsaken Monument', count: 1 }, { name: 'Thran Dynamo', count: 1 },
  { name: 'Zhulodok, Void Gorger', count: 1 }, { name: 'Wastes', count: 95 }] };

test('the deck sheet gives each card its cost and type, never its rules text, and folds basics into one line', () => {
  const sheet = deckSheet(draft, catalog);
  assert.ok(sheet.includes('Darksteel Monolith · {8} · Artifact'));
  assert.ok(sheet.includes('Zhulodok, Void Gorger · {5}{C}{C} · Legendary Creature — Eldrazi · 7/4'));
  assert.equal(sheet.at(-1), 'basic lands: Wastes ×95');
  assert.ok(!sheet.join('\n').includes('rather than pay'), 'no Oracle text on the sheet');
});

test('named deck cards: full names, distinctive short names, and a name inside another card\'s name counted once', () => {
  assert.deepEqual(namedDeckCards('Cast **Zhulodok** off Thran Dynamo, then Darksteel Monolith.', draft).sort(),
    ['Darksteel Monolith', 'Thran Dynamo', 'Zhulodok, Void Gorger']);
  assert.deepEqual(namedDeckCards('Wastes and more Wastes.', draft), [], 'basics are never checked');
  assert.deepEqual(namedDeckCards('Monolith is an engine.', draft), [], 'a fragment that is not a card name is not a card');
});

test('read cards are cached per deck, reused within a catalog revision and read again after it changes', () => {
  const deck = { draft };
  const first = readCards(deck, ['Darksteel Monolith', 'Not A Card'], { catalog, catalogRevision: 'r1', at: 't1' });
  assert.deepEqual(first.read.map(c => c.name), ['Darksteel Monolith']);
  assert.deepEqual(first.missing, ['Not A Card']);
  assert.equal(deck.verified['darksteel monolith'].text, cards[1].text, 'the exact Oracle text');
  const again = readCards(deck, ['darksteel monolith'], { catalog, catalogRevision: 'r1', at: 't2' });
  assert.deepEqual([again.read.length, again.cached.length], [0, 1], 'no second read in the same revision');
  const fresh = readCards(deck, ['Darksteel Monolith'], { catalog, catalogRevision: 'r2', at: 't3' });
  assert.equal(fresh.read.length, 1, 'a new catalog revision reads it again');
  assert.deepEqual(verifiedForPrompt(deck, draft).map(c => c.name), ['Darksteel Monolith']);
});

const workshop = (t, answer, options = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-grounding-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const seen = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, ...options,
    callModel: async ({ messages }) => { seen.push(messages); return { content: answer(seen.length, messages) }; } });
  const deck = home.create('Eldrazi');
  return { home, seen, deck: home.change(deck.id, { generation: deck.generation, edits: [
    { action: 'commander', name: 'Kozilek, the Great Distortion' }, ...draft.cards.map(c => ({ action: 'add', name: c.name, count: c.count }))] }) };
};
const system = messages => JSON.parse(messages[0].content.split('\n').find(line => line.startsWith('{"draft"')));

test('Brew reads the cards Brad names before answering, and carries them into later turns', async t => {
  const { home, seen, deck } = workshop(t, () => JSON.stringify({ reply: 'Kozilek refills the hand.' }));
  let after = await home.chat(deck.id, { generation: deck.generation, message: 'Is Darksteel Monolith ramp?' });
  const first = system(seen[0]);
  assert.ok(first.deckSheet.includes('Darksteel Monolith · {8} · Artifact'));
  assert.ok(first.verifiedCards.some(c => c.name === 'Darksteel Monolith' && /rather than pay/u.test(c.text)), 'read before he answers');
  assert.deepEqual(after.turns.at(-1).grounding.before, ['Darksteel Monolith']);
  after = await home.chat(after.id, { generation: after.generation, message: 'And the commander?' });
  assert.ok(system(seen[1]).verifiedCards.some(c => c.name === 'Darksteel Monolith'), 'still verified next turn, not read again');
  assert.deepEqual(after.turns.at(-1).grounding.before, []);
});

test('a deck lookup returns exact text, and a card already read comes back from the cache', async t => {
  const answers = [
    { reply: 'Reading them.', lookup: { kind: 'deck', names: ['Thran Dynamo', 'Forsaken Monument'] } },
    { reply: 'One more.', lookup: { kind: 'deck', names: ['Thran Dynamo'] } },
    { reply: 'Thran Dynamo makes three; Forsaken Monument doubles it.' },
  ];
  const { home, seen, deck } = workshop(t, n => JSON.stringify(answers[n - 1]));
  const after = await home.chat(deck.id, { generation: deck.generation, message: 'How does our mana work?' });
  assert.match(seen[1].at(-1).content, /Exact Oracle text:\nThran Dynamo · \{4\} · Artifact :: \{T\}: Add \{C\}\{C\}\{C\}\./u);
  assert.match(seen[2].at(-1).content, /Already verified \(unchanged\):\nThran Dynamo/u);
  assert.equal(seen.length, 3, 'both cards were read, so the reply is not sent back');
  assert.equal(after.turns.at(-1).grounding.revised, false);
});

test('a reply naming a deck card he has not read goes back once with its text, and the checked reply stands', async t => {
  const { home, seen, deck } = workshop(t, n => JSON.stringify(n === 1
    ? { reply: 'Darksteel Monolith is our best mana rock.' }
    : { reply: 'Darksteel Monolith makes no mana; it lets us cast one colorless spell a turn for free.' }));
  const after = await home.chat(deck.id, { generation: deck.generation, message: 'What is our best ramp?' });
  assert.equal(seen.length, 2);
  assert.match(seen[1].at(-1).content, /Darksteel Monolith · \{8\} · Artifact :: Indestructible/u);
  assert.match(seen[1].at(-1).content, /Keep your strategic judgments/u);
  const turn = after.turns.at(-1);
  assert.equal(turn.reply, 'Darksteel Monolith makes no mana; it lets us cast one colorless spell a turn for free.');
  assert.deepEqual(turn.grounding.checked, ['Darksteel Monolith']);
  assert.equal(turn.grounding.revised, true);
});

test('extraction drops mechanical claims the Oracle text cannot support and keeps strategic judgments', () => {
  const dropped = [];
  const P = (fact, cardNames) => ({ fact, cardNames });
  const kept = groundBrewProposals([
    P('Darksteel Monolith produces mana for our big Eldrazi.', ['Darksteel Monolith']),
    P("Darksteel Monolith is too expensive for this deck's strategy.", ['Darksteel Monolith']),
    P('Forsaken Monument makes our artifacts cheaper.', ['Forsaken Monument']),
    P('Forsaken Monument doubles colorless mana: tapping for {C} adds an additional {C}.', ['Forsaken Monument']),
    P('Darksteel Monolith and Thran Dynamo are a mana engine.', ['Darksteel Monolith', 'Thran Dynamo']),
    P('Thran Dynamo taps for three colorless and Darksteel Monolith casts Kozilek for free.', ['Thran Dynamo', 'Darksteel Monolith']),
  ], { catalog, dropped });
  assert.deepEqual(dropped.map(d => d.fact), [
    'Darksteel Monolith produces mana for our big Eldrazi.',
    'Forsaken Monument makes our artifacts cheaper.',
    'Darksteel Monolith and Thran Dynamo are a mana engine.',
  ]);
  assert.match(dropped[0].why, /no mana ability/u);
  const by = Object.fromEntries(kept.map(k => [k.fact.split(' ').slice(0, 3).join(' '), k.catalogCheck]));
  assert.equal(by["Darksteel Monolith is"].claim, 'strategic', 'an opinion is kept as his hypothesis');
  assert.equal(by['Forsaken Monument doubles'].status, 'matches_oracle');
  assert.equal(by['Thran Dynamo taps'].claim, 'mechanical', 'each card judged on its own clause');
  assert.deepEqual(mechanicalClaims('Thran Dynamo and Darksteel Monolith both tap for mana.', [cards[3], cards[1]]).map(c => c.cards[0].name).sort(),
    ['Darksteel Monolith', 'Thran Dynamo'], 'a joint subject makes the claim about each card');
});

test('on a large-context brain the whole deck is read up front, so a reply naming its cards is not sent back', async t => {
  const { home, seen, deck } = workshop(t, () => JSON.stringify({ reply: 'Darksteel Monolith, Thran Dynamo and Zhulodok carry the deck.' }),
    { readWholeDeck: () => true });
  const after = await home.chat(deck.id, { generation: deck.generation, message: 'What carries this deck?' });
  assert.equal(seen.length, 1, 'one call: every card he names was already in front of him');
  assert.deepEqual(system(seen[0]).verifiedCards.map(c => c.name).sort(),
    ['Darksteel Monolith', 'Forsaken Monument', 'Kozilek, the Great Distortion', 'Thran Dynamo', 'Zhulodok, Void Gorger']);
  assert.equal(after.turns.at(-1).grounding.wholeDeck, true);
  assert.deepEqual(after.turns.at(-1).grounding.checked, []);
});
