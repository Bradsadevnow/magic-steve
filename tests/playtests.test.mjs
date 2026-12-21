// Workshop 10 (2026-12-20): playtests. Deck-agnostic probes read a game's records, every value names its evidence
// quality, opportunity says how often a card was drawn and affordable, and questions keep their original criteria.
// Synthetic records, catalog and game folders, throwaway SQLite only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { manaFrom, measure, parseGame, phrase, summarize } from '../server/magic/probes.mjs';
import { checkPlaytest, filePlaytest, original, current, playtestResults } from '../server/magic/playtests.mjs';
import { createWorkshop } from '../server/magic/workshop.mjs';

const land = name => ({ name, card_types: ['Land'], rules: ['{T}: Add {C}.'] });
const rock = name => ({ name, card_types: ['Artifact'], rules: ['{T}: Add {C}{C}.'] });
const begin = (turn, who) => ({ type: 'BEGIN_TURN', turn, active_player: who, player: who });
const ev = (type, turn, card, player = 'Steve') => ({ type, turn, card, player });
const snap = (round, { hand = [], field, command = [], life = 40, events = [], theirs = [] } = {}) => ({
  turn: round, events, stack: [],
  board: [
    { name: 'Steve', is_you: true, life, hand_size: hand.length, hand: hand.map(name => ({ name })), ...(field && { battlefield: field }), command_zone: command.map(name => ({ name })) },
    { name: 'Mage', is_you: false, life: 40, battlefield: theirs },
  ],
});

// Snapshots count rounds; events count turns (Mage takes turn 1, Steve turn 2, and so on), as XMage records them.
function oneGame() {
  return parseGame([
    snap(1, { hand: ['Wastes', 'Big Engine', 'Sol Example'], events: [begin(1, 'Mage')] }),
    snap(1, { hand: ['Wastes', 'Big Engine', 'Sol Example'], events: [begin(2, 'Steve')] }),
    snap(1, { hand: ['Big Engine', 'Sol Example', 'Ponder Example'], field: [land('Wastes')], events: [ev('DREW_CARD', 2, 'Ponder Example'), ev('LAND_PLAYED', 2, 'Wastes')] }),
    snap(2, { hand: ['Big Engine', 'Sol Example', 'Ponder Example'], field: [land('Wastes')], events: [begin(3, 'Mage')] }),
    snap(2, { hand: ['Big Engine', 'Ponder Example'], field: [land('Wastes'), rock('Sol Example')], events: [begin(4, 'Steve'), ev('SPELL_CAST', 4, 'Sol Example')] }),
    snap(3, { hand: ['Big Engine', 'Ponder Example'], field: [land('Wastes'), rock('Sol Example')], events: [begin(5, 'Mage')], life: 37 }),
    snap(3, { hand: ['Ponder Example'], field: [land('Wastes'), rock('Sol Example'), land('Wastes')], events: [begin(6, 'Steve'), ev('LAND_PLAYED', 6, 'Wastes'), ev('SPELL_CAST', 6, 'Mystery Spell')] }),
    snap(3, { hand: ['Ponder Example'], field: [land('Wastes'), rock('Sol Example'), land('Wastes'), { name: 'Big Engine', card_types: ['Artifact'] }], events: [ev('SPELL_CAST', 6, 'Big Engine'), ev('DREW_CARD', 6, null), ev('DREW_CARD', 6, null)] }),
    snap(4, { hand: ['Ponder Example', 'A', 'B'], command: ['Leader Example'], events: [begin(7, 'Mage')] }),
    snap(4, { hand: ['Ponder Example', 'A', 'B'], field: [land('Wastes'), rock('Sol Example'), land('Wastes')], events: [begin(8, 'Steve'), ev('SPELL_CAST', 8, 'Leader Example'), ev('DESTROYED_PERMANENT', 8, 'Big Engine')] }),
  ], [
    JSON.stringify({ n: 1, turn: 1, message: 'Mulligan for free, draw another 7 cards?', attempts: [{ raw: '{"choice":"yes"}' }] }),
    JSON.stringify({ n: 2, turn: 1, message: 'Mulligan down to 6 cards?', attempts: [{ raw: '{"choice":"no"}' }] }),
    JSON.stringify({ n: 3, turn: 4, message: 'Choose a spell to cast', choices: [{ name: 'Big Engine' }, { name: 'Sol Example' }] }),
  ], { winner: 'steve' });
}
const mv = name => ({ 'big engine': 3, 'sol example': 1, 'ponder example': 1, 'leader example': 4 })[name] ?? null;

test('his turns come from BEGIN_TURN, not the snapshot\'s round number', () => {
  const g = oneGame();
  assert.equal(g.turns, 4);
  assert.deepEqual([1, 2, 3, 4].map(k => g.perTurn[k].lands), [1, 1, 2, 2]);
  assert.deepEqual([1, 2, 3, 4].map(k => g.perTurn[k].mana), [1, 3, 4, 4], 'Sol Example makes two: an estimate from its text');
  assert.equal(manaFrom({ name: 'Bear', card_types: ['Creature'], rules: ['Trample'] }), 0);
});

test('a card timeline: opening hand, cast turn, how it left; each field names its evidence', () => {
  const t = measure(oneGame(), 'card_timeline', 'Big Engine', { mv });
  assert.deepEqual(t.drawn, { v: 0, q: 'last_seen' }, 'in the opening hand');
  assert.deepEqual(t.cast, { v: 3, q: 'observed' });
  assert.deepEqual([t.left.v, t.how_left.v, t.left.q], [4, 'destroyed', 'observed']);
  const drawn = measure(oneGame(), 'card_timeline', 'Ponder Example', { mv });
  assert.deepEqual(drawn.drawn, { v: 1, q: 'observed' }, 'a draw-step draw is a recorded event');
});

test('opportunity: drawn, affordable as an estimate, and what was cast instead on the turns it waited', () => {
  const o = measure(oneGame(), 'opportunity', 'Big Engine', { mv });
  assert.deepEqual(o.affordable, { v: true, q: 'estimated' });
  assert.deepEqual(o.waited, { v: 1, q: 'estimated' }, 'turn 2 had three mana and he cast Sol Example instead');
  assert.deepEqual(o.instead.v, ['Sol Example']);
  assert.deepEqual(measure(oneGame(), 'opportunity', 'Big Engine').affordable, { v: null, q: 'unresolved' }, 'no mana value, no affordability');
});

test('at cast and cast from: hand size last seen, draws after it, and a cast the record can\'t place', () => {
  const g = oneGame();
  const at = measure(g, 'at_cast', 'Big Engine', { mv });
  assert.deepEqual(at.hand_before, { v: 2, q: 'last_seen' }, 'his hand size when it was last seen there, itself included');
  assert.deepEqual(at.drawn_after, { v: 2, q: 'observed' });
  assert.equal(at.mana.q, 'estimated');
  assert.deepEqual(measure(g, 'cast_from', 'Leader Example').from_command.v, 1);
  assert.deepEqual(measure(g, 'cast_from', 'Mystery Spell').not_seen, { v: 1, q: 'unresolved' }, 'never seen in hand: library top, exile or graveyard');
});

test('every-game probes: mulligans from the decisions, land drops, cards stuck in hand, decisions to read', () => {
  const g = oneGame();
  assert.deepEqual(measure(g, 'mulligans').taken, { v: 1, q: 'observed' });
  assert.equal(measure(g, 'mana_curve').no_land_drop.v, 2, 'his turns 2 and 4 had no land drop');
  assert.deepEqual(measure(g, 'dead_cards').cards.v, ['Ponder Example', 'A', 'B']);
  assert.deepEqual(measure(g, 'game_length').won, { v: true, q: 'observed' });
  assert.deepEqual(measure(g, 'decisions_with', 'Big Engine').decisions.v.map(d => d.n), [3]);
});

test('summaries keep the weakest evidence and say so; an estimate is never shown bare', () => {
  const rows = [{ game: 'a', values: { mana: { v: 4, q: 'estimated' }, cast: { v: true, q: 'observed' } } },
    { game: 'b', values: { mana: { v: 6, q: 'estimated' }, cast: { v: false, q: 'observed' } } }];
  const s = summarize(rows);
  assert.equal(phrase('mana', s.mana), 'mana: median 5 (4–6) in 2 of 2 games [estimate]');
  assert.equal(phrase('cast', s.cast), 'cast: 1 of 2 games');
});

const draft = { format: 'commander', commander: 'Leader Example', cards: [{ name: 'Big Engine', count: 1 }, { name: 'Wastes', count: 30 }] };

test('a question is checked: deck cards, real probes, criteria both ways; judgment gets decisions to read', () => {
  const bad = checkPlaytest({ question: 'Is Lotus good?', cards: ['Lotus Example'], probes: [{ probe: 'vibes' }], supports_if: 'yes' }, { draft });
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some(r => /Lotus Example is not in this deck/u.test(r)));
  assert.ok(bad.reasons.some(r => /no probe called "vibes"/u.test(r)));
  assert.ok(bad.reasons.some(r => /supports_if and weakens_if/u.test(r)));
  const judged = checkPlaytest({ question: 'Is Big Engine worth it?', cards: ['big engine'], supports_if: 'a', weakens_if: 'b' }, { draft });
  assert.equal(judged.ok, true);
  assert.deepEqual(judged.question.probes, [{ probe: 'decisions_with', card: 'Big Engine' }]);
});

test('a revision keeps the original and records how many games were counted when it was made', () => {
  const deck = { draft, playtests: [] };
  const first = checkPlaytest({ question: 'Does Big Engine land by turn 4?', probes: [{ probe: 'card_timeline', card: 'Big Engine' }], supports_if: 'cast by turn 4', weakens_if: 'later' }, { draft });
  const entry = filePlaytest(deck, first, { at: '2026-12-20T00:00:00Z', by: 'steve', version: 'draft', generation: 3 });
  assert.equal(entry.id, 'p1');
  const again = checkPlaytest({ question: 'Does Big Engine land by turn 6?', revises: 'p1', probes: [{ probe: 'card_timeline', card: 'Big Engine' }], supports_if: 'cast by turn 6', weakens_if: 'later' }, { draft, board: deck.playtests });
  filePlaytest(deck, again, { at: '2026-12-21T00:00:00Z', by: 'steve', gamesSoFar: 4 });
  assert.equal(original(entry).supports_if, 'cast by turn 4');
  assert.deepEqual(original(entry).asked_on, { version: 'draft', generation: 3 });
  assert.deepEqual([current(entry).revision, current(entry).games_so_far, current(entry).supports_if], [2, 4, 'cast by turn 6']);
  const dup = checkPlaytest({ question: 'does big engine land by turn 6?', cards: ['Big Engine'], supports_if: 'a', weakens_if: 'b' }, { draft, board: deck.playtests });
  assert.ok(dup.reasons.some(r => /already on the deck/u.test(r)));
});

test('results count only games whose list held the cards; unknown lists are reported; a card that left pauses it', () => {
  const deck = { draft, playtests: [] };
  filePlaytest(deck, checkPlaytest({ question: 'Big Engine?', probes: [{ probe: 'card_timeline', card: 'Big Engine' }], supports_if: 'a', weakens_if: 'b' }, { draft }),
    { at: '2026-12-20T12:00:00Z', by: 'steve' });
  deck.playtests[0].status = 'tracking';
  const g = oneGame();
  const games = [
    { id: 'g1', folder: 'g1', finishedAt: '2026-12-20T10:00:00Z', list: { commander: 'Leader Example', cards: [{ name: 'Big Engine' }] } },
    { id: 'g2', folder: 'g2', finishedAt: '2026-12-20T13:00:00Z', list: null },
    { id: 'g3', folder: 'g3', finishedAt: '2026-12-20T14:00:00Z', list: { commander: 'Leader Example', cards: [{ name: 'Wastes' }] } },
  ];
  const [r] = playtestResults(deck, games, { read: () => g, mv });
  assert.deepEqual([r.games, r.before, r.unknown, r.without, r.enough], [1, 1, 1, 1, false]);
  assert.equal(r.probes[0].summary.cast.median, 3);
  const later = { ...deck, draft: { ...draft, cards: [{ name: 'Wastes', count: 31 }] } };
  const [paused] = playtestResults(later, games, { read: () => g, mv });
  assert.equal(paused.status, 'paused');
  assert.match(paused.paused, /Big Engine left the deck/u);
});

test('Brew: Steve proposes playtests and reads them; Brad tracks one; games record the list they played', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-playtests-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const games = path.join(dir, 'games');
  fs.mkdirSync(games);
  const card = fields => ({ cost: '{3}', mv: 3, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common', legal: ['commander', 'modern'], identity: '', type: 'Artifact', text: '', ...fields });
  const cards = [card({ name: 'Wastes', type: 'Basic Land', cost: '', mv: 0, oracle_id: 'w', text: '{T}: Add {C}.' }), card({ name: 'Big Engine', oracle_id: 'e', text: 'Engines.' })];
  const catalog = { built_at: '2026-12-20', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };
  const outputs = [
    { reply: 'Two things to test.', playtests: [
      { question: 'Does Big Engine arrive early enough to matter?', probes: [{ probe: 'opportunity', card: 'Big Engine' }], supports_if: 'cast by turn 5', weakens_if: 'waits on affordable turns' },
      { question: 'Is Lotus Example good?', cards: ['Lotus Example'], supports_if: 'a', weakens_if: 'b' },
    ] },
    { reply: 'Too early to say.', playtestReads: [{ playtest: 'p1', read: 'inconclusive', why: 'one game' }] },
  ];
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => games, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify(outputs.shift() ?? { reply: 'ok' }) }; } });
  let deck = home.create('Engines', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Wastes', count: 56 }, { action: 'add', name: 'Big Engine', count: 4 }] });
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'What should we test?' });
  assert.deepEqual(deck.turns.at(-1).playtests.map(p => p.status), ['filed', 'refused']);
  assert.equal(deck.playtests.list[0].status, 'proposed');
  assert.match(prompts[0][0].content, /opportunity\(card\)/u, 'Steve sees the probe menu');
  deck = home.playtest(deck.id, { generation: deck.generation, playtest: 'p1', decision: 'track' });
  assert.equal(deck.playtests.list[0].status, 'tracking');
  // A draft game that recorded its list counts; Steve sees the counts with their evidence named.
  const folder = path.join(games, '2026-12-20_20-00-00_a');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ opponent: 'cpu', opponent_deck: 'X', workshop: { id: deck.id, version: 'draft', list: { commander: null, cards: [{ name: 'Big Engine', count: 4 }] } } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'game_over', winner: 'steve', finished_at: '2026-12-20T20:30:00Z' }));
  fs.writeFileSync(path.join(folder, 'observations.jsonl'), [
    snap(1, { hand: ['Big Engine'], events: [begin(1, 'Steve')] }),
    snap(1, { field: [land('Wastes'), land('Wastes'), land('Wastes'), { name: 'Big Engine', card_types: ['Artifact'] }], events: [ev('SPELL_CAST', 1, 'Big Engine')] }),
  ].map(row => JSON.stringify(row)).join('\n'));
  deck = home.detail(deck.id);
  assert.equal(deck.playtests.list[0].games, 1);
  assert.equal(deck.playtests.every.games, 1);
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'How is p1 doing?' });
  const sent = prompts[1][0].content;
  assert.match(sent, /p1 \[tracking\] Does Big Engine arrive early enough/u);
  assert.match(sent, /affordable: 1 of 1 games \[estimate\]/u);
  assert.deepEqual(home.detail(deck.id).playtests.list[0].reads.map(r => r.read), ['inconclusive']);
});

test('Brad links a belief by hand and gives a verdict: recorded with its revision and games, applied to the linked belief', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-hypotheses-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const games = path.join(dir, 'games');
  fs.mkdirSync(games);
  const card = fields => ({ cost: '{3}', mv: 3, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common', legal: ['commander', 'modern'], identity: '', type: 'Artifact', text: '', ...fields });
  const cards = [card({ name: 'Wastes', type: 'Basic Land', cost: '', mv: 0, oracle_id: 'w', text: '{T}: Add {C}.' }), card({ name: 'Big Engine', oracle_id: 'e', text: 'Engines.' })];
  const catalog = { built_at: '2026-12-20', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };
  // A fake Deck Memory: two beliefs about the same card, one already tied to another hypothesis by extraction.
  const store = [
    { id: 11, fact: 'Steve believes Big Engine arrives too late.', cards: ['Big Engine'], evidenceStatus: 'untested_hypothesis', hypothesis: null, hypothesisNote: 'Steve tied this to p1, but 2 beliefs claimed p1.' },
    { id: 12, fact: 'Steve believes Big Engine is huge after an untap.', cards: ['Big Engine'], evidenceStatus: 'untested_hypothesis', hypothesis: { id: 'p9' } },
  ];
  const calls = [];
  const beliefs = { list: () => store.map(b => ({ ...b })), set: args => { calls.push(args); const b = store.find(x => x.id === args.factId);
    if (args.hypothesis !== undefined) b.hypothesis = args.hypothesis; if (args.evidenceStatus) b.evidenceStatus = args.evidenceStatus; } };
  const outputs = [{ reply: 'Test it.', playtests: [{ question: 'Does Big Engine arrive too late?', probes: [{ probe: 'card_timeline', card: 'Big Engine' }], supports_if: 'cast after turn 6', weakens_if: 'cast by turn 4' }] }];
  const prompts = [];
  const home = createWorkshop({ db: () => db, beliefs, load: () => catalog, directory: () => games, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify(outputs.shift() ?? { reply: 'ok' }) }; } });
  let deck = home.create('Engines', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Wastes', count: 56 }, { action: 'add', name: 'Big Engine', count: 4 }] });
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'What should we test?' });
  deck = home.playtest(deck.id, { generation: deck.generation, playtest: 'p1', decision: 'track' });
  let p1 = deck.playtests.list[0];
  assert.deepEqual(p1.candidates.map(c => c.id), [11], 'an unlinked belief sharing a card is offered; one tied to another hypothesis is not');
  assert.match(p1.candidates[0].note, /2 beliefs claimed p1/u);
  deck = home.linkBelief(deck.id, { generation: deck.generation, playtest: 'p1', fact: 11 });
  p1 = deck.playtests.list[0];
  assert.deepEqual(p1.beliefs.map(b => b.id), [11]);
  assert.deepEqual([calls[0].hypothesis.id, calls[0].hypothesis.revision, calls[0].hypothesis.by, calls[0].evidenceStatus], ['p1', 1, 'brad', null]);
  // A game, then the verdict.
  const folder = path.join(games, '2026-12-20_21-00-00_a');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ opponent: 'cpu', opponent_deck: 'Goblins', workshop: { id: deck.id, version: 'draft', list: { commander: null, cards: [{ name: 'Big Engine', count: 4 }] } } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'game_over', winner: 'mage', finished_at: '2026-12-20T21:30:00Z' }));
  fs.writeFileSync(path.join(folder, 'observations.jsonl'), [
    snap(1, { hand: ['Big Engine'], events: [begin(1, 'Steve')] }),
    snap(1, { field: [land('Wastes'), { name: 'Big Engine', card_types: ['Artifact'] }], events: [ev('SPELL_CAST', 1, 'Big Engine')] }),
  ].map(row => JSON.stringify(row)).join('\n'));
  deck = home.judge(deck.id, { generation: home.detail(deck.id).generation, playtest: 'p1', verdict: 'refuted', note: 'it came down turn 1' });
  p1 = deck.playtests.list[0];
  assert.equal(p1.verdict.verdict, 'refuted');
  assert.deepEqual([p1.verdict.revision, p1.verdict.conditions.games, p1.verdict.conditions.opponents], [1, 1, { 'Goblins': 1 }]);
  assert.ok(p1.verdict.evidence.some(line => /Card timeline: .*cast: median 1/u.test(line)), 'the evidence as it stood is kept with the verdict');
  assert.equal(p1.verdict.stale, false);
  const applied = calls.at(-1);
  assert.deepEqual([applied.factId, applied.evidenceStatus, applied.hypothesis.verdict.verdict, applied.hypothesis.verdict.games], [11, 'refuted_in_play', 'refuted', 1]);
  // Steve sees the verdict, scoped to what it judged.
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Where do we stand?' });
  assert.match(prompts.at(-1)[0].content, /Brad's verdict: refuted on revision 1, after 1 games \(holds under those conditions\)/u);
});

test('the primer\'s pilot\'s guide asks for its assumptions as playtests, one per distinct claim', async () => {
  const { loadInterview } = await import('../server/magic/starter-interview.mjs');
  const last = loadInterview().at(-1);
  assert.equal(last.title, 'Pilot\'s guide');
  assert.match(last.text, /"playtests": one entry per distinct claim/u);
});
