// Workshop Stage 2 (2026-12-19): a card Steve adds in Brew must cite where he found it (a research id whose results
// listed it, or a memory shown to him that names it) and pass the pool against the edited deck. Brad's edits don't.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop, WORKSHOP_VERSION } from '../server/magic/workshop.mjs';
import { checkAdmittedInPool, checkProvenance, recordResearch, researchLines, RESEARCH_KEPT } from '../server/magic/brew-admission.mjs';

const card = fields => ({ cost: '', mv: 1, colors: '', keywords: [], tags: [], commander: false, xmage: true,
  legal: ['commander', 'modern'], identity: 'R', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Red Boss', oracle_id: 'o-boss', type: 'Legendary Creature', commander: true, legal: ['commander'] }),
  card({ name: 'Blue Boss', oracle_id: 'o-blue', identity: 'U', type: 'Legendary Creature', commander: true, legal: ['commander'] }),
  card({ name: 'Mountain', oracle_id: 'o-mtn', type: 'Basic Land — Mountain' }),
  card({ name: 'Shock Example', oracle_id: 'o-shock', text: 'Deal 2 damage to any target.' }),
  card({ name: 'Burn Example', oracle_id: 'o-burn', text: 'Deal 3 damage to any target.' }),
  card({ name: 'Unbuilt Burn', oracle_id: 'o-unbuilt', xmage: false, text: 'Deal 4 damage to any target.' }),
];
const catalog = { built_at: '2026-12-14', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };

function setup(t, outputs, memories = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-brew-admit-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir,
    recall: async () => ({ memories }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify(outputs.shift()) }; } });
  let deck = home.create('Burn');
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'commander', name: 'Red Boss' }, { action: 'add', name: 'Mountain', count: 99 }] });
  const chat = async message => (deck = await home.chat(deck.id, { generation: deck.generation, message }));
  return { home, chat, prompts, get deck() { return deck; }, set deck(d) { deck = d; } };
}
const search = query => ({ reply: 'Looking.', lookup: { kind: 'cards', query } });
// Since Workshop version 6 a change is a swap for the Considering board; grounding is checked when he proposes it.
const swap = (name, from) => ({ reply: "I'd swap one.", swaps: [{ out: [{ name: 'Mountain' }], in: [{ name, ...(from && { from }) }],
  rationale: 'reach', improvement: 'wins races a turn sooner', tradeoffs: 'one fewer land' }] });
const reasons = turn => turn.outcome.reasons.join(' ');
const accept = (s, id) => (s.deck = s.home.decide(s.deck.id, { generation: s.deck.generation, swap: id, decision: 'accept' }));

test('a cited add is admitted, recorded with its provenance and shown with its source', async t => {
  const s = setup(t, [search('damage'), swap('Burn Example', 'r1')]);
  let deck = await s.chat('Find burn and swap one in.');
  assert.deepEqual(deck.turns[0].outcome, { status: 'filed', swaps: ['c1'], reasons: [] });
  assert.equal(deck.draft.cards.find(c => c.name === 'Burn Example'), undefined, 'a swap waits for Brad');
  deck = accept(s, 'c1');
  assert.deepEqual(deck.considering[0].changes, ['−1 Mountain', '+1 Burn Example (from r1)']);
  assert.equal(deck.research[0].id, 'r1');
  assert.deepEqual(deck.research[0].cards.map(c => c.oracle_id).sort(), ['o-burn', 'o-shock']);
  assert.equal(deck.cardProvenance['o-burn'].from, 'r1');
  assert.equal(deck.cardProvenance['o-burn'].workshop, WORKSHOP_VERSION);
  assert.equal(deck.cardProvenance['o-burn'].swap, 'c1');
  assert.deepEqual(deck.turns[0].proposal.swaps[0].in[0], { name: 'Burn Example', count: 1, zone: 'main', from: 'r1' });
  assert.match(s.prompts[1].at(-1).content, /^Research r1\. /u);
});

test('an add without "from", or citing research that did not list it, is refused with the ids that did', async t => {
  const s = setup(t, [search('damage'), swap('Burn Example'), swap('Burn Example', 'r9'), { reply: 'ok', lookup: { kind: 'cards', query: 'mountain' } }, swap('Burn Example', 'r2')]);
  let deck = await s.chat('Find burn and add it.');
  assert.match(reasons(deck.turns[0]), /^Burn Example needs "from": the research or memory id where you found it\. Research that listed it: r1\./u);
  assert.equal(deck.considering, undefined, 'a refused swap is never filed');
  assert.equal(deck.draft.cards.find(c => c.name === 'Burn Example'), undefined, 'nothing was applied');
  deck = await s.chat('Try again.');
  assert.match(reasons(deck.turns[1]), /^r9 is not in this deck's research\./u);
  deck = await s.chat('Look for lands, then add Burn.');
  assert.match(reasons(deck.turns[2]), /^r2 didn't list Burn Example\. Research that listed it: r1\./u);
  // The outcome reaches him as the Workshop's note on the next message, never inside his own words.
  const last = s.prompts.at(-1);
  assert.ok(last.every(m => m.role !== 'assistant' || !/NOT filed/u.test(m.content)), 'his replies stay his');
  assert.match(last.find(m => m.role === 'user' && m.content.startsWith('(Workshop: a swap you proposed was NOT filed')).content,
    /NOT filed: Burn Example needs "from"/u);
  assert.deepEqual(deck.turns[2].outcome.status, 'refused');
});

test('research survives Clear Brew and stays citable in a later session', async t => {
  const s = setup(t, [search('damage'), { reply: 'Found Shock and Burn.' }, swap('Shock Example', 'r1')]);
  let deck = await s.chat('Find burn.');
  deck = s.home.clearBrew(deck.id, { generation: deck.generation });
  assert.equal(deck.turns.length, 0);
  assert.equal(deck.research.length, 1);
  s.deck = deck;
  deck = await s.chat('Add the Shock you found last time.');
  assert.equal(deck.turns[0].outcome.status, 'filed');
  deck = accept(s, 'c1');
  assert.deepEqual(deck.considering[0].changes, ['−1 Mountain', '+1 Shock Example (from r1)']);
  assert.ok(/"yourResearch":\["r1 \(\d{4}-\d{2}-\d{2}, \\"damage\\"\): Burn Example, Shock Example"\]/u.test(s.prompts.at(-1)[0].content), 'his research is in the prompt');
});

test('a memory can nominate a card it names; one that does not name it, or was not shown, cannot', async t => {
  const memories = [{ id: 40, fact: 'Shock Example killed their mana dork every game.', category: 'card' }, { id: 41, fact: 'Burn wins races.', category: 'plan' }];
  const s = setup(t, [swap('Shock Example', 'm40'), swap('Burn Example', 'm41'), swap('Burn Example', 'm99')], memories);
  let deck = await s.chat('Add the Shock you remember.');
  assert.equal(deck.turns[0].outcome.status, 'filed');
  assert.equal(accept(s, 'c1').considering[0].changes[1], '+1 Shock Example (from m40)');
  assert.match(s.prompts[0][0].content, /"id":"m40"/u);
  deck = await s.chat('Add Burn.');
  assert.match(reasons(deck.turns[1]), /^m41 doesn't name Burn Example\./u);
  deck = await s.chat('Add Burn.');
  assert.match(reasons(deck.turns[2]), /^m99 isn't one of the memories shown to you here\./u);
});

test('eligibility is checked again against the deck as edited, not as researched', async () => {
  const research = [];
  recordResearch({ research }, { cards: [{ name: 'Burn Example', oracle_id: 'o-burn' }], query: 'damage' }, { turn: 't', at: '2026-12-19', catalog_revision: null, workshop: 2 });
  // Found under the red commander; the deck now has Blue Boss. Provenance holds, the pool says no.
  const sources = checkProvenance([{ action: 'add', name: 'Burn Example', from: 'r1' }], { catalog, research });
  assert.equal(sources.ok, true);
  const next = { format: 'commander', commander: 'Blue Boss', cards: [{ name: 'Burn Example', count: 1 }] };
  assert.deepEqual(checkAdmittedInPool(next, sources.admitted, catalog), ["Burn Example: it is outside Blue Boss's color identity."]);
  assert.deepEqual(checkAdmittedInPool({ ...next, commander: 'Red Boss' }, sources.admitted, catalog), []);
});

test('a card the engine lacks is refused even when cited; a mixed batch applies nothing', async t => {
  const s = setup(t, [search('damage'),
    { reply: 'Two adds.', swaps: [{ out: [{ name: 'Mountain', count: 2 }], in: [{ name: 'Burn Example', from: 'r1' }, { name: 'Unbuilt Burn', from: 'r1' }],
      rationale: 'r', improvement: 'i', tradeoffs: 't' }] }]);
  const deck = await s.chat('Add burn.');
  assert.match(reasons(deck.turns[0]), /^r1 didn't list Unbuilt Burn\. None of your research listed it/u, 'the pool never offered it');
  assert.equal(deck.draft.cards.find(c => c.name === 'Mountain').count, 99);
});

test('Brad\'s own edits need no provenance, and the log keeps its newest entries', () => {
  assert.deepEqual(checkProvenance([{ action: 'remove', name: 'Mountain' }], { catalog }).refusals, []);
  const deck = {};
  for (let i = 0; i < RESEARCH_KEPT + 3; i += 1) recordResearch(deck, { cards: [], query: `q${i}` }, { turn: 't', at: '2026-12-19', workshop: 2 });
  assert.equal(deck.research.length, RESEARCH_KEPT);
  assert.equal(deck.research.at(-1).id, `r${RESEARCH_KEPT + 3}`);
  assert.equal(researchLines(deck.research, 1)[0], `r${RESEARCH_KEPT + 3} (2026-12-19, "q${RESEARCH_KEPT + 2}"): nothing`);
});

test('a card already in the deck is grounded by the draft, and the pool still decides', async t => {
  const s = setup(t, [swap('Mountain', 'deck'), { ...swap('Burn Example', 'deck'), reply: 'Burn.' }]);
  let deck = await s.chat('Add a Mountain.');
  assert.deepEqual(accept(s, 'c1').considering[0].changes, ['−1 Mountain', '+1 Mountain (from deck)']);
  deck = await s.chat('Add Burn Example.');
  assert.match(deck.turns[1].outcome.reasons[0], /^Burn Example is not in the deck yet, so "from": "deck" doesn't fit\./u);
  // Grounded by the deck but over the copy limit: the pool's reason shows, not a citation complaint.
  const extra = checkProvenance([{ action: 'add', name: 'Shock Example', from: 'deck' }], { catalog, draft: { commander: 'Red Boss', cards: [{ name: 'Shock Example', count: 1 }] } });
  assert.equal(extra.ok, true);
  assert.deepEqual(checkAdmittedInPool({ format: 'commander', commander: 'Red Boss', cards: [{ name: 'Shock Example', count: 2 }] }, extra.admitted, catalog),
    ['Shock Example: 2 copies is over its copy limit of 1.']);
  assert.match(checkProvenance([{ action: 'add', name: 'Shock Example', from: 'r4' }], { catalog, draft: { cards: [{ name: 'Shock Example', count: 1 }] } }).refusals[0],
    /It is already in the deck: use "from": "deck"\./u);
});

test('his prompt asks for proposals, and an interview answer that slips in an edit is refused on the record', async t => {
  const s = setup(t, [{ ...swap('Burn Example', 'deck'), reply: 'Here is my read.' }]);
  const deck = await s.home.chat(s.deck.id, { generation: s.deck.generation, message: 'What is this deck about?', interview: true });
  assert.match(s.prompts[0][0].content, /You never change the deck yourself\. Every change you want goes on the Considering board as a swap/u);
  assert.deepEqual(deck.turns[0].outcome, { status: 'refused', reasons: ["Interview answers don't change the deck."] });
  assert.equal(deck.draft.cards[0].count, 99);
});

test('a reply that is only a thinking loop is not prose: it is retried, never shown as his answer', async t => {
  const loop = '<think><|channel>thought\n'.padEnd(2000, '<|channel>thought\n') + '<|channel></think>';
  const outputs = [loop, { reply: 'A real answer.' }];
  const raws = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-brew-loop-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, recall: async () => ({ memories: [] }),
    callModel: async () => { const next = outputs.shift(); raws.push(next); return { content: typeof next === 'string' ? next : JSON.stringify(next) }; } });
  const deck = home.create('Loop');
  const after = await home.chat(deck.id, { generation: deck.generation, message: 'Find a board wipe.' });
  assert.equal(after.turns[0].reply, 'A real answer.');
  assert.equal(raws.length, 2);
});

test('recommended cards are checked: grounded, unverified, or not allowed in this deck, plus bolded cards he did not list', async t => {
  const { checkRecommendations, recommendationNote } = await import('../server/magic/brew-admission.mjs');
  const research = [];
  recordResearch({ research }, { cards: [{ name: 'Burn Example', oracle_id: 'o-burn' }] }, { turn: 't', at: '2026-12-19', workshop: 4 });
  const draft = { format: 'commander', commander: 'Red Boss', cards: [{ name: 'Mountain', count: 99 }] };
  const reply = 'Try **Burn Example** first, or **Shock Example**. **Mountain** stays, and **Blue Boss** is off-color. **Not A Card** is bold too.';
  const verdicts = checkRecommendations([
    { name: 'Burn Example', from: 'r1', why: 'three to the face' },
    { name: 'Unbuilt Burn', from: 'r1' },
    { name: 'Invented Thing', from: 'r1' },
  ], reply, { catalog, research, draft });
  assert.deepEqual(verdicts.map(v => [v.name, v.verdict, v.reason ?? v.from]), [
    ['Burn Example', 'grounded', 'r1'],
    ['Unbuilt Burn', 'ineligible', 'XMage does not implement it'],
    ['Invented Thing', 'unverified', 'not one catalog card; use its exact name'],
    ['Shock Example', 'unverified', 'named in your reply without a source'],
    ['Blue Boss', 'ineligible', "it is outside Red Boss's color identity"],
  ], 'Mountain is in the deck and Not A Card is no card, so neither is flagged');
  assert.equal(verdicts[0].why, 'three to the face');
  assert.equal(verdicts[0].oracle_id, 'o-burn', 'the chip carries the card');
  assert.equal(recommendationNote(verdicts.slice(0, 2)),
    '(Workshop checked the cards you recommended: Burn Example ✓ r1 · Unbuilt Burn ✗ XMage does not implement it.)');
});

test('a Brew turn may search up to three times, files each search, and records what it recommended', async t => {
  const s = setup(t, [search('damage'), { reply: 'One more.', lookup: { kind: 'cards', query: 'mountain' } }, search('damage'),
    { reply: 'Play **Burn Example**.', cards: [{ name: 'Burn Example', from: 'r3', why: 'reach' }] }, { reply: 'Thanks.' }]);
  let deck = await s.chat('What burn should I play?');
  assert.deepEqual(deck.research.map(r => r.id), ['r1', 'r2', 'r3'], 'three searches filed');
  assert.equal(deck.turns[0].lookups.length, 3);
  assert.match(s.prompts[3].at(-1).content, /That was your last lookup this turn/u);
  assert.equal(deck.turns[0].recommendations[0].verdict, 'grounded');
  deck = await s.chat('Cool.');
  assert.match(s.prompts.at(-1).at(-1).content, /^\(Workshop checked the cards you recommended: Burn Example ✓ r3\.\)\nCool\./u);
  assert.match(s.prompts[0][0].content, /Every card you recommend or suggest \(not only edits\) goes in a "cards" list/u);
});

test('a fourth search in one turn is not run; his answer that asked for it stands', async t => {
  const s = setup(t, [search('damage'), search('damage'), search('damage'), { reply: 'Out of looks.', lookup: { kind: 'cards', query: 'more' } }]);
  const deck = await s.chat('Search a lot.');
  assert.equal(deck.research.length, 3);
  assert.equal(deck.turns[0].reply, 'Out of looks.');
  assert.equal(s.prompts.length, 4);
});

test('a card his swap brings in counts as put forward with the edit\'s source', async t => {
  const s = setup(t, [search('damage'), { reply: 'Found burn.' }, { ...swap('Burn Example', 'r1'), reply: "I'd swap in **Burn Example**." }]);
  await s.chat('Find burn.');
  const deck = await s.chat('Swap one in.');
  assert.equal(deck.turns[1].outcome.status, 'filed');
  assert.deepEqual(deck.turns[1].recommendations.map(r => [r.name, r.verdict, r.from]), [['Burn Example', 'grounded', 'r1']]);
});
