// Workshop Stage 2 (2026-12-19): a card Steve adds in Brew must cite where he found it (a research id whose results
// listed it, or a memory shown to him that names it) and pass the pool against the edited deck. Brad's edits don't.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkshop } from '../server/magic/workshop.mjs';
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
const swap = (name, from) => ({ reply: 'Swapped.', edits: [{ action: 'remove', name: 'Mountain' }, { action: 'add', name, ...(from && { from }) }] });

test('a cited add is admitted, recorded with its provenance and shown with its source', async t => {
  const s = setup(t, [search('damage'), swap('Burn Example', 'r1')]);
  const deck = await s.chat('Find burn and swap one in.');
  assert.equal(deck.turns[0].editError, undefined);
  assert.deepEqual(deck.turns[0].changes, ['−1 Mountain', '+1 Burn Example (from r1)']);
  assert.equal(deck.research[0].id, 'r1');
  assert.deepEqual(deck.research[0].cards.map(c => c.oracle_id).sort(), ['o-burn', 'o-shock']);
  assert.equal(deck.cardProvenance['o-burn'].from, 'r1');
  assert.equal(deck.cardProvenance['o-burn'].workshop, 2);
  assert.match(s.prompts[1].at(-1).content, /^Research r1\. /u);
});

test('an add without "from", or citing research that did not list it, is refused with the ids that did', async t => {
  const s = setup(t, [search('damage'), swap('Burn Example'), swap('Burn Example', 'r9'), { reply: 'ok', lookup: { kind: 'cards', query: 'mountain' } }, swap('Burn Example', 'r2')]);
  let deck = await s.chat('Find burn and add it.');
  assert.match(deck.turns[0].editError, /^Burn Example needs "from": the research or memory id where you found it\. Research that listed it: r1\./u);
  assert.equal(deck.draft.cards.find(c => c.name === 'Burn Example'), undefined, 'nothing was applied');
  deck = await s.chat('Try again.');
  assert.match(deck.turns[1].editError, /^r9 is not in this deck's research\./u);
  deck = await s.chat('Look for lands, then add Burn.');
  assert.match(deck.turns[2].editError, /^r2 didn't list Burn Example\. Research that listed it: r1\./u);
  // The refusal goes back into his history with the reply that carried it.
  const history = s.prompts.at(-1).find(m => m.role === 'assistant' && m.content.includes('edit_refused_by_app'));
  assert.ok(history, 'refusal fed back');
});

test('research survives Clear Brew and stays citable in a later session', async t => {
  const s = setup(t, [search('damage'), { reply: 'Found Shock and Burn.' }, swap('Shock Example', 'r1')]);
  let deck = await s.chat('Find burn.');
  deck = s.home.clearBrew(deck.id, { generation: deck.generation });
  assert.equal(deck.turns.length, 0);
  assert.equal(deck.research.length, 1);
  s.deck = deck;
  deck = await s.chat('Add the Shock you found last time.');
  assert.deepEqual(deck.turns[0].changes, ['−1 Mountain', '+1 Shock Example (from r1)']);
  assert.ok(/"yourResearch":\["r1 \(\d{4}-\d{2}-\d{2}, \\"damage\\"\): Burn Example, Shock Example"\]/u.test(s.prompts.at(-1)[0].content), 'his research is in the prompt');
});

test('a memory can nominate a card it names; one that does not name it, or was not shown, cannot', async t => {
  const memories = [{ id: 40, fact: 'Shock Example killed their mana dork every game.', category: 'card' }, { id: 41, fact: 'Burn wins races.', category: 'plan' }];
  const s = setup(t, [swap('Shock Example', 'm40'), swap('Burn Example', 'm41'), swap('Burn Example', 'm99')], memories);
  let deck = await s.chat('Add the Shock you remember.');
  assert.deepEqual(deck.turns[0].changes, ['−1 Mountain', '+1 Shock Example (from m40)']);
  assert.match(s.prompts[0][0].content, /"id":"m40"/u);
  deck = await s.chat('Add Burn.');
  assert.match(deck.turns[1].editError, /^m41 doesn't name Burn Example\./u);
  deck = await s.chat('Add Burn.');
  assert.match(deck.turns[2].editError, /^m99 isn't one of the memories shown to you here\./u);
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
    { reply: 'Two adds.', edits: [{ action: 'remove', name: 'Mountain', count: 2 }, { action: 'add', name: 'Burn Example', from: 'r1' }, { action: 'add', name: 'Unbuilt Burn', from: 'r1' }] }]);
  const deck = await s.chat('Add burn.');
  assert.match(deck.turns[0].editError, /^r1 didn't list Unbuilt Burn\. None of your research listed it/u, 'the pool never offered it');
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
