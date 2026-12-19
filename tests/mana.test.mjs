// Workshop Stage 5 (2026-12-19): mana analysis. Deck (observable characteristics) and Odds (source availability
// estimates) describe the list and reach Steve; Pilot (harness diagnostics) is Brad's only and can't move the other two.
// Synthetic catalog, throwaway SQLite only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atLeast, manaAnalysis, manaBrief, manaDeck, payProbability, readCost, readSource, MANA_MODEL } from '../server/magic/mana.mjs';
import { pilotDiagnostics, pilotStatus, runtimeRules, PILOT_NOTE } from '../server/magic/mana-pilot.mjs';
import { createWorkshop } from '../server/magic/workshop.mjs';

const card = fields => ({ cost: '', mv: 0, colors: '', keywords: [], tags: [], commander: false, xmage: true, rarity: 'common',
  legal: ['commander', 'modern'], identity: '', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Swamp', type: 'Basic Land — Swamp', text: '({T}: Add {B}.)' }),
  card({ name: 'Mountain', type: 'Basic Land — Mountain', text: '({T}: Add {R}.)' }),
  card({ name: 'Forest', type: 'Basic Land — Forest', text: '({T}: Add {G}.)' }),
  card({ name: 'Wastes', type: 'Basic Land', text: '{T}: Add {C}.' }),
  card({ name: 'Crypt Example', type: 'Land — Swamp Mountain', text: '({T}: Add {B} or {R}.)\nAs this land enters, you may pay 2 life. If you don\'t, it enters tapped.' }),
  card({ name: 'Tomb Example', type: 'Land — Swamp Forest', text: '({T}: Add {B} or {G}.)\nAs this land enters, you may pay 2 life. If you don\'t, it enters tapped.' }),
  card({ name: 'Fetch Example', type: 'Land', text: '{T}, Pay 1 life, Sacrifice this land: Search your library for a Swamp or Forest card, put it onto the battlefield, then shuffle.' }),
  card({ name: 'Gate Example', type: 'Land', text: 'This land enters tapped.\n{T}: Add {G}.' }),
  card({ name: 'Temple Example', type: 'Land', text: '{T}: Add {C}.\n{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells.' }),
  card({ name: 'Den Example', type: 'Land', text: '{T}: Add {C}. Activate only if you control a creature with power 7 or greater.' }),
  card({ name: 'Odd Land', type: 'Land', text: 'Lands you control have every basic land type.' }),
  card({ name: 'Elf Example', type: 'Creature — Elf Druid', cost: '{G}', mv: 1, text: '{T}: Add {G}.' }),
  card({ name: 'Signet Example', type: 'Artifact', cost: '{2}', mv: 2, text: '{T}: Add one mana of any color in your commander\'s color identity.' }),
  card({ name: 'Ghast Example', type: 'Creature — Zombie', cost: '{B}', mv: 1, text: 'When this creature dies, create a Treasure token. (It\'s an artifact with "{T}, Sacrifice this token: Add one mana of any color.")' }),
  card({ name: 'Rakdos Spell', cost: '{B}{R}', mv: 2 }),
  card({ name: 'Double Black', cost: '{2}{B}{B}', mv: 4 }),
  card({ name: 'Hybrid Spell', cost: '{R/G}{R/G}', mv: 2 }),
  card({ name: 'Eldrazi Spell', type: 'Creature — Eldrazi', cost: '{4}{C}{C}', mv: 6 }),
  card({ name: 'Mixed Spell', cost: '{2/W}{G/P}{X}', mv: 3 }),
  card({ name: 'Commander Example', type: 'Legendary Creature — Elf', cost: '{2}{B}{G}', mv: 4, commander: true, identity: 'BG' }),
];
const catalog = { built_at: '2026-12-14', cards, byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };
const C = (n, k) => { let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1); return r; };

test('costs: colored pips, {C}, hybrid, {2/W}, Phyrexian and X are kept apart', () => {
  assert.deepEqual(readCost('{2}{B}{B}').pips, { B: 2 });
  assert.equal(readCost('{4}{C}{C}').colorless, 2, '{C} is required colorless, not generic');
  assert.equal(readCost('{4}{C}{C}').generic, 4);
  assert.deepEqual(readCost('{R/G}{R/G}').hybrid, ['R/G', 'R/G']);
  assert.deepEqual(readCost('{R/G}{R/G}').pips, {}, 'hybrid pips are not mandatory colored pips');
  const mixed = readCost('{2/W}{G/P}{X}');
  assert.deepEqual([mixed.twobrid, mixed.phyrexian, mixed.x], [['W'], ['G'], 1]);
  const deck = manaDeck({ cards: ['Double Black', 'Hybrid Spell', 'Eldrazi Spell', 'Mixed Spell'].map(name => ({ name, count: 3 })) }, catalog);
  const texts = deck.requirements.map(r => r.text);
  assert.ok(texts.includes('3 cards require BB at mana value 4'), 'stated at mana value, not "needed by turn"');
  assert.ok(texts.includes('3 cards require {C}{C} at mana value 6'));
  assert.ok(texts.includes('3 cards require {R/G}{R/G} at mana value 2'));
  assert.ok(texts.includes('3 cards require {G/P} (or 2 life each) at mana value 3'));
  assert.ok(texts.includes('3 cards require {2/W} (or 2 generic each) at mana value 3'));
});

test('sources: direct, fetchable, any-color, conditional, tapped; token reminder text is not a source', () => {
  assert.deepEqual([...readSource(cards[0]).direct], ['B'], 'a basic read through its reminder text');
  const crypt = readSource(cards[4]);
  assert.deepEqual([[...crypt.direct], crypt.entry], [['B', 'R'], 'conditional']);
  assert.equal(readSource(cards[7]).entry, 'tapped');
  const temple = readSource(cards[8]);
  assert.deepEqual([[...temple.direct], [...temple.conditional]], [['C'], ['C']]);
  assert.match(temple.notes.join(), /restricted/u);
  assert.deepEqual([...readSource(cards[9]).conditional], ['C'], 'an "Activate only if" ability is conditional');
  assert.equal(readSource(cards[13]).direct.size, 0, 'a Treasure in quotes is the token\'s ability');
  assert.deepEqual([...readSource(cards[12], { identity: 'BG' }).direct], ['B', 'G'], 'commander identity');
  const deck = manaDeck({ commander: 'Commander Example', cards: [
    { name: 'Fetch Example', count: 4 }, { name: 'Tomb Example', count: 2 }, { name: 'Swamp', count: 5 }, { name: 'Forest', count: 3 },
    { name: 'Gate Example', count: 1 }, { name: 'Elf Example', count: 2 }, { name: 'Signet Example', count: 1 },
  ] }, catalog);
  const fetch = deck.sources.find(s => s.name === 'Fetch Example');
  assert.deepEqual(fetch.fetched, ['B', 'G'], 'a Swamp-or-Forest fetch gives what this deck\'s Swamps and Forests make');
  const g = deck.colors.G;
  assert.deepEqual([g.potential, g.direct, g.fetch, g.unconditional, g.tappedOrConditional, g.dorks, g.rocks], [10, 6, 4, 3, 3, 2, 1]);
});

test('unread and unknown cards are reported, never guessed', () => {
  const deck = manaDeck({ cards: [{ name: 'Odd Land', count: 1 }, { name: 'Missing Card', count: 2 }, { name: 'Swamp', count: 10 }] }, catalog);
  assert.deepEqual(deck.unread, [{ name: 'Odd Land', count: 1, reason: 'no mana ability or land search read' }]);
  assert.deepEqual(deck.unknown, [{ name: 'Missing Card', count: 2 }]);
  assert.equal(deck.colors.B.potential, 10);
  assert.equal(pilotStatus(null).status, 'unknown');
});

test('odds: hypergeometric values, and a dual pays one pip, not two', () => {
  assert.ok(Math.abs(atLeast(4, 2, 2, 2) - 1 / 6) < 1e-12);
  assert.ok(Math.abs(atLeast(60, 24, 7, 1) - (1 - C(36, 7) / C(60, 7))) < 1e-12);
  // 20 dual lands that make B or R. A {B}{R} card needs two of them; counting each dual for both colors would say one.
  const sources = [{ count: 20, symbols: ['B', 'R'] }];
  const joint = payProbability({ size: 60, draws: 8, pips: [['B'], ['R']], sources }).p;
  assert.ok(Math.abs(joint - atLeast(60, 20, 8, 2)) < 1e-12);
  assert.ok(joint < payProbability({ size: 60, draws: 8, pips: [['B']], sources }).p);
  // A hybrid pip accepts either color; {C} needs a source that makes {C}.
  assert.ok(Math.abs(payProbability({ size: 60, draws: 8, pips: [['R', 'G']], sources: [{ count: 10, symbols: ['R'] }, { count: 10, symbols: ['G'] }] }).p - atLeast(60, 20, 8, 1)) < 1e-12);
  assert.equal(payProbability({ size: 60, draws: 8, pips: [['C']], sources: [{ count: 30, symbols: ['B'] }] }).p, 0);
});

test('odds carry their assumptions and mana_model, and the draw rule is a choice', () => {
  const draft = { cards: [{ name: 'Swamp', count: 12 }, { name: 'Mountain', count: 12 }, { name: 'Rakdos Spell', count: 4 }, { name: 'Elf Example', count: 32 }] };
  const modern = manaAnalysis(draft, catalog, { format: 'modern' });
  assert.equal(modern.model, MANA_MODEL);
  assert.equal(modern.odds.label, 'Source availability estimates');
  assert.match(modern.odds.assumptions[0], new RegExp(`^mana_model ${MANA_MODEL}`, 'u'));
  assert.ok(modern.odds.assumptions.some(a => /never both/u.test(a)));
  assert.ok(modern.odds.assumptions.some(a => /upper-bound proxy/u.test(a)));
  assert.deepEqual(modern.odds.modes, { first: 'On the play', second: 'On the draw' });
  const commander = manaAnalysis({ ...draft, commander: 'Commander Example' }, catalog, { format: 'commander' });
  assert.match(commander.odds.modes.first, /Two-player, going first/u);
  assert.match(commander.odds.modes.second, /turn-1 draw/u);
  const rakdos = modern.odds.cards.find(c => c.name === 'Rakdos Spell');
  assert.ok(rakdos.second.lands > rakdos.first.lands, 'one more card seen with a turn-1 draw');
  // 12 Swamps and 12 Mountains, 8 cards seen on the play by turn 2: at least one of each, by inclusion-exclusion.
  const exact = 1 - 2 * C(48, 8) / C(60, 8) + C(36, 8) / C(60, 8);
  assert.equal(rakdos.first.lands, Math.round(exact * 1000) / 1000);
  assert.ok(commander.odds.cards.some(c => c.commander), 'the commander\'s cost is checked too');
  assert.ok(modern.odds.colors.B.first.worst.name, 'the lowest requirement is shown with the average');
  const brief = manaBrief(modern);
  assert.equal(brief.mana_model, MANA_MODEL);
  assert.deepEqual(brief.estimates.assumptions, modern.odds.assumptions);
});

test('pilot: statuses with reasons and evidence; the dual split follows XMage', () => {
  assert.deepEqual(runtimeRules(cards[4]).slice(0, 2), ['{T}: Add {B}.', '{T}: Add {R}.']);
  assert.equal(pilotStatus(cards[0]).status, 'supported');
  assert.equal(pilotStatus(cards[0]).evidence, 'inferred from catalog text');
  assert.equal(pilotStatus(cards[4]).status, 'unsupported');
  assert.match(pilotStatus(cards[4]).reason, /ability order/u);
  assert.equal(pilotStatus(cards[4], { orderVerified: true }).status, 'supported');
  assert.equal(pilotStatus(cards[6]).status, 'none', 'a fetchland is not a mana ability');
  assert.equal(pilotStatus(cards[9]).status, 'conditional');
  assert.equal(pilotStatus(cards[12]).status, 'unsupported', 'a choice of color');
  assert.equal(pilotStatus(cards[0], { observed: ['{T}: Add {B}.'] }).evidence, 'observed in XMage');
  const pilot = pilotDiagnostics({ cards: [{ name: 'Swamp', count: 10 }, { name: 'Crypt Example', count: 4 }, { name: 'Rakdos Spell', count: 4 }] }, catalog);
  assert.equal(pilot.note, PILOT_NOTE);
  assert.deepEqual(pilot.totals, { supported: 10, unsupported: 4, conditional: 0, none: 0, unknown: 0 });
  assert.ok(!pilot.sources.some(s => s.name === 'Rakdos Spell'));
});

test('a harness change cannot move Deck or Odds', () => {
  const draft = { cards: [{ name: 'Crypt Example', count: 8 }, { name: 'Swamp', count: 9 }, { name: 'Temple Example', count: 4 }, { name: 'Rakdos Spell', count: 4 }, { name: 'Eldrazi Spell', count: 4 }] };
  const before = JSON.stringify(manaAnalysis(draft, catalog));
  const a = pilotDiagnostics(draft, catalog, { env: 49, orderVerified: false });
  const b = pilotDiagnostics(draft, catalog, { env: 99, orderVerified: true });
  assert.notDeepEqual(a.totals, b.totals, 'the harness revision does change Pilot');
  assert.equal(JSON.stringify(manaAnalysis(draft, catalog)), before);
  const source = fs.readFileSync(new URL('../server/magic/mana.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from '\.\/(mana-pilot|mana-payment|decide)\.mjs'/u, 'Deck and Odds read nothing from the harness');
});

test('Brew gets Deck and Odds; Pilot stays in Brad\'s view and out of turns', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-mana-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prompts = [];
  const home = createWorkshop({ db: () => db, load: () => catalog, directory: () => dir, recall: async () => ({ memories: [] }),
    callModel: async ({ messages }) => { prompts.push(messages); return { content: JSON.stringify({ reply: 'Mana looks fine.' }) }; } });
  let deck = home.create('Rakdos', { format: 'modern' });
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Crypt Example', count: 4 }, { action: 'add', name: 'Swamp', count: 12 }, { action: 'add', name: 'Rakdos Spell', count: 4 }] });
  assert.equal(deck.analysis.pilot.note, PILOT_NOTE, 'Brad sees Pilot');
  assert.equal(deck.analysis.mana.model, MANA_MODEL);
  assert.ok(home.analysis(deck.id).pilot, 'and in the analysis endpoint');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'How is the mana?' });
  const system = prompts[0].map(m => m.content).join('\n');
  assert.match(system, /"mana":\{"mana_model":1/u);
  assert.match(system, /Source availability estimates/u);
  assert.match(system, /not casting probabilities/u);
  for (const leak of [PILOT_NOTE, 'Strict supported', 'Strict unsupported', 'ability order', 'harness']) assert.ok(!system.includes(leak), `prompt has no "${leak}"`);
  assert.ok(!JSON.stringify(deck.turns).includes('pilot'), 'Brew turns (what extraction reads) carry no Pilot diagnostics');
});
