import test from 'node:test';
import { cumulativeCurve, roleNetwork, roleOverlaps, structureNodes } from '../public/js/workshop-analytics.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { analyzeDeck, createWorkshop, workshopDeckFile, workshopRef, COMMANDER_GAME, COMMANDER_DECK } from '../server/magic/workshop.mjs';
import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { createGameRecord, readGames } from '../server/magic/record.mjs';

const cards = [
  { name: 'Token Boss', commander: true, identity: 'R', type: 'Legendary Creature', text: 'Create a token.' },
  { name: 'Mountain', identity: 'R', type: 'Basic Land', text: '' },
  { name: 'Red Spell', identity: 'R', type: 'Instant', text: 'Destroy target artifact.' },
  { name: 'Blue Spell', identity: 'U', type: 'Instant', text: 'Draw a card.' },
].map(card => ({ legal: ['commander'], xmage: true, cost: '', mv: 0, keywords: [], tags: [], ...card }));
const catalog = { cards, byName: new Map(cards.map(card => [card.name.toLowerCase(), card])) };
const printings = new Map(cards.map((card, index) => [card.name.toLowerCase(), { name: card.name, set: 'FIX', number: index + 1 }]));
const make = (t, callModel = async () => ({ content: '{"playbook":"Make tokens and pressure the Mage."}' })) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-workshop-'));
  let db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const create = extra => createWorkshop({ db: () => db, callModel, load: () => catalog, directory: () => dir, ...extra });
  return { dir, home: create(), reopen(extra) { db.close(); db = new DatabaseSync(path.join(dir, 'deck.sqlite')); return create(extra); } };
};

function brew(home, name) {
  const deck = home.create(name);
  return home.change(deck.id, { generation: deck.generation, edits: [
    { action: 'commander', name: 'Token Boss' }, { action: 'add', name: 'Mountain', count: 99 },
  ] });
}

test('Printed deck breakdown counts copies, excludes the commander and tracks missing catalog coverage', () => {
  const fixture = { byName: new Map([
    ['mountain', { type: 'Basic Land — Mountain', mv: 0 }],
    ['hybrid spell', { type: 'Artifact Creature — Construct', mv: 2, cost: '{R/G}{G}', tags: ['ramp'] }],
    ['split spell', { type: 'Instant // Sorcery', mv: 9, cost: '{R} // {U}' }],
    ['leader', { type: 'Legendary Creature', mv: 4, cost: '{R}', art: 'https://example.test/leader' }],
  ]) };
  const stats = analyzeDeck({ commander: 'Leader', cards: [
    { name: 'Mountain', count: 98 }, { name: 'Hybrid Spell', count: 2 },
    { name: 'Split Spell', count: 1 }, { name: 'Uncatalogued', count: 1 },
  ] }, fixture);
  assert.equal(stats.mainCount, 102);
  assert.equal(stats.covered, 101);
  assert.deepEqual(stats.composition.map(bucket => bucket.count), [98, 3]);
  assert.deepEqual(stats.curve.map(bucket => bucket.count), [0, 0, 2, 0, 0, 0, 0, 1]);
  assert.deepEqual(stats.colors.map(bucket => bucket.count), [0, 0, 0, 3, 4]);
  assert.deepEqual(stats.roles.map(bucket => [bucket.label, bucket.count]), [['Ramp', 2]]);
  assert.deepEqual(stats.types.map(bucket => [bucket.label, bucket.count]), [['Land', 98], ['Creature', 2], ['Instant', 1]]);
  assert.equal(stats.commanderArt, 'https://example.test/leader');
  assert.equal(stats.cards['Hybrid Spell'].manaValue, 2);
  assert.equal(stats.cards.Mountain.isLand, true);
  assert.equal(Object.hasOwn(stats.cards, 'Uncatalogued'), false);
});

test('Deck explorer preserves bucket mass and counts shared role tags by copies', () => {
  const forest = { name: 'Forest', count: 10 };
  const elf = { name: 'Test Elf', count: 2 };
  const artifact = { name: 'Test Artifact', count: 1 };
  const analysis = {
    covered: 13,
    composition: [{ label: 'Lands', count: 10, cards: [forest] }, { label: 'Nonlands', count: 3, cards: [elf, artifact] }],
    types: [{ label: 'Land', count: 10, cards: [forest] }, { label: 'Creature', count: 2, cards: [elf] },
      { label: 'Artifact', count: 1, cards: [artifact] }],
    roles: [{ label: 'Ramp', count: 3, cards: [elf, artifact] }, { label: 'Draw', count: 2, cards: [elf] }],
  };
  const nodes = structureNodes(analysis);
  for (const parent of nodes.filter(node => !node.id.startsWith('card:'))) {
    assert.equal(nodes.filter(node => node.parent === parent.id).reduce((sum, child) => sum + child.count, 0), parent.count);
  }
  const graph = roleNetwork(analysis);
  assert.equal(graph.links.length, 3);
  assert.equal(graph.cards.length, 2);
  assert.deepEqual(roleOverlaps(graph).map(({ count, cards }) => ({ count, cards })), [{ count: 2, cards: [elf] }]);
  assert.deepEqual(cumulativeCurve([{ count: 0 }, { count: 1 }, { count: 3 }]), [0, 25, 100]);
  assert.deepEqual(cumulativeCurve([{ count: 0 }]), [null]);
});

test('Workshop chat edits the live draft, then save pins the list while brewing continues after a reopen', async t => {
  const outputs = [
    { reply: 'Swap a Mountain for Red Spell.', lookup: { kind: 'cards', query: 'artifact' } },
    { reply: "I'd swap for artifact removal.", swaps: [{ out: [{ name: 'Mountain' }], in: [{ name: 'Red Spell', from: 'r1' }],
      rationale: 'answers artifacts', improvement: 'wins artifact matchups', tradeoffs: 'one fewer land' }] },
    'A prose-only draft response.',
  ];
  const messages = [];
  const { home, reopen } = make(t, async request => {
    messages.push(request.messages);
    return { content: typeof outputs[0] === 'string' ? outputs.shift() : JSON.stringify(outputs.shift()) };
  });
  let deck = brew(home, 'Red tokens');
  const id = deck.id;
  deck = await home.chat(id, { generation: deck.generation, message: 'Find artifact removal and make the swap.' });
  deck = home.decide(id, { generation: deck.generation, swap: 'c1', decision: 'accept' });
  assert.deepEqual(deck.considering[0].changes, ['−1 Mountain', '+1 Red Spell (from r1)']);
  assert.match(messages[1].at(-1).content, /^Research r1\. /u);
  assert.equal(deck.turns[0].lookup.cards[0].name, 'Red Spell');
  assert.match(messages[1].at(-1).content, /Red Spell/);
  deck = await home.save(id, { generation: deck.generation });
  assert.equal(deck.versions[0].sourceTurns[0], deck.turns[0].id);
  assert.deepEqual(deck.versions[0].swaps, ['c1'], 'the version records the swap it was saved with');
  assert.equal(deck.considering[0].version, 1);
  const resumed = reopen();
  deck = resumed.detail(id);
  assert.equal(deck.turns.length, 1);
  assert.equal(deck.versions[0].draft.cards[1].name, 'Red Spell');
  deck = await resumed.chat(id, { generation: deck.generation, message: 'What was Red Spell for?' });
  assert.ok(messages[2].some(item => item.content === 'Find artifact removal and make the swap.'));
  assert.equal(deck.turns[1].reply, 'A prose-only draft response.', 'prose is the reply, without a retry');
  assert.equal(messages.length, 3);
  deck = await resumed.save(id, { generation: deck.generation });
  assert.deepEqual(deck.versions[1].sourceTurns, [deck.turns[1].id]);
  assert.equal(resumed.analysis(id, 1).composition[0].count, 98);
  assert.throws(() => resumed.analysis(id, 99), /Saved version not found/);
  assert.match(messages[0][0].content, /printedNonlandManaCurve/);
  const first = resumed.resolve(workshopRef(id, 1));
  assert.equal(first.version, 1);
  assert.equal(first.deckId, `workshop:${id}`);
  assert.ok(first.currentDeckCards.includes('Red Spell'));
  const other = resumed.create('Other deck');
  assert.equal(other.turns.length, 0);
  assert.throws(() => resumed.resolve(workshopRef(other.id, 1)), /not found/);
});

test('Workshop validates Commander rules, rejects whole edit batches, refuses stale writes and restores drafts', async t => {
  const { home } = make(t);
  let deck = brew(home, 'Validate');
  const { id, generation } = deck;
  assert.deepEqual(deck.checks.issues, []);
  assert.throws(() => home.change(id, { generation, edits: [
    { action: 'remove', name: 'Mountain' }, { action: 'add', name: 'Invented Card' },
  ] }), /No playable/);
  assert.equal(home.detail(id).draft.cards[0].count, 99);
  deck = home.change(id, { generation, edits: [{ action: 'remove', name: 'Mountain' }, { action: 'add', name: 'Blue Spell' }] });
  await assert.rejects(home.save(id, { generation: deck.generation }), /color identity/);
  assert.throws(() => home.change(id, { generation, undo: true }), /draft changed/i);
  deck = home.change(id, { generation: deck.generation, undo: true });
  assert.deepEqual(deck.checks.issues, []);
  deck = await home.save(id, { generation: deck.generation });
  deck = home.change(id, { generation: deck.generation, name: 'New name' });
  deck = home.change(id, { generation: deck.generation, version: 1 });
  assert.equal(deck.draft.name, 'Validate');
});

test('A Workshop game pins deck memory and shared revisions, deals exported Commander lists, and reopens under its own deck', async t => {
  const { home, dir, reopen } = make(t);
  const draft = brew(home, 'Red Workshop');
  const saved = await home.save(draft.id, { generation: draft.generation });
  const deck = home.resolve(workshopRef(saved.id, 1));
  const seen = [];
  const recallScopes = [];
  const shared = [{ id: 'k_a', revision: 3 }];
  const filed = [];
  let moves = 0;
  const state = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
    context: 'T1 Precombat Main (Steve)', choices: [{ id: 'p8', name: 'Mountain', action: 'land' }], board: [] };
  const runtime = createMagicRuntime({
    dir, snapshotKnowledge: () => structuredClone(shared), prepareWorkshopDeck: (item, folder) => workshopDeckFile(item, folder, printings),
    openTable: async options => {
      assert.equal(options.gameType, COMMANDER_GAME);
      assert.equal(options.deckType, COMMANDER_DECK);
      assert.match(fs.readFileSync(options.deckFile, 'utf8'), /^NAME:Red Workshop\n99 \[FIX:2\] Mountain\nSB: 1 \[FIX:1\] Token Boss\n$/u);
      shared[0].revision = 4;
      return { url: 'local-probe', close: async () => {} };
    },
    recall: async (_text, scope) => {
      recallScopes.push(scope);
      return { memories: [], branch: scope?.memoryBranch || 'main', revision: scope?.pinnedRevision ?? 0 };
    },
    recallKnowledge: async ({ library }) => { assert.equal(library[0].revision, 3); return { nodes: [] }; },
    bridgeFactory: () => ({ async call(name) {
      if (name === 'pass_priority') return moves ? { game_over: true } : state;
      if (name === 'choose_action') { moves++; return { game_over: true }; }
      if (name === 'get_game_history') return { history: 'Steve played Mountain', event_count: 1, cursor: 1 };
      if (name === 'get_game_log') return { log: 'Steve won', cursor: 1 };
      return {};
    } }),
    callModel: async ({ messages }) => {
      seen.push(messages);
      return { content: messages[0].content.includes('goals and plans') ? '{"ops":[]}' : '{"choice":"p8","why":"Make the land drop"}' };
    },
    fileGame: async id => {
      filed.push(id);
      fs.writeFileSync(path.join(dir, id, 'workshop-recap.json'), '{"recap":"The Mountain came down first."}');
      return { ok: true, workshop: true };
    },
  });
  await runtime.start({ mode: 'knowledge', run_mode: 'coaching', launch: true, file: true }, { deck, opponent: deck });
  await runtime.current().done;
  const [game] = readGames(dir);
  assert.equal(runtime.current().status, 'finished', runtime.current().error);
  assert.equal(game.meta.workshop.id, saved.id);
  assert.equal(game.meta.workshop.deck_memory.mode, 'pinned');
  assert.deepEqual(game.meta.knowledge_revisions, [{ id: 'k_a', revision: 3 }]);
  assert.equal(seen.some(messages => /THIS DECK’S PLAYBOOK/.test(messages.at(-1).content)), false);
  assert.ok(recallScopes.some(s => s?.deckId === deck.deckId && s?.memoryBranch === 'main'));
  assert.deepEqual(filed, [game.id]);
  const [recorded] = game.decisions;
  const [execution] = recorded.audit.execution;
  const receipts = fs.readFileSync(path.join(dir, game.id, 'receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(recorded.audit.before.board, state.board);
  assert.ok(recorded.audit.before.ledger.entries.length);
  assert.equal(execution.receipt, receipts.find(receipt => receipt.claim?.args?.choice === 'p8').id);
  assert.deepEqual(execution.authorized.args, { choice: 'p8' });
  assert.equal(execution.bridge.status, 'accepted');
  assert.equal(execution.bridge.gameOver, true);

  const unrelated = createGameRecord({ mode: 'planning', deck: 'Red Workshop' }, { dir });
  unrelated.finish({ end_reason: 'game_over', winner: 'opponent' });
  const back = reopen();
  assert.deepEqual(back.detail(saved.id).games.map(entry => entry.id), [game.id]);
  // Each game carries its learning lifecycle, as the server reports it (2026-12-22).
  assert.equal(back.detail(saved.id).games[0].learning, null, 'no lifecycle wired in: nothing to show');
  const learning = reopen({ learning: id => ({ status: 'new', game: id }) });
  assert.deepEqual(learning.detail(saved.id).games[0].learning, { status: 'new', game: game.id });

  moves = 0;
  seen.length = 0;
  state.board = [{ name: 'Steve', is_you: true, life: 40, commanders: ['Token Boss'], hand: [] }];
  await runtime.start({ mode: 'planning', run_mode: 'benchmark', file: true }, { deck, opponent: deck });
  await runtime.current().done;
  const benchmark = readGames(dir).find(entry => entry.meta.run_mode === 'benchmark');
  assert.equal(benchmark.meta.workshop.deck_memory.mode, 'empty');
  assert.deepEqual(benchmark.meta.workshop.commanders, { steve: 'Token Boss', opponent: 'Token Boss' });
  assert.equal(Object.hasOwn(benchmark.meta.workshop, 'memory'), false);
  assert.ok(seen.every(messages => !messages.at(-1).content.includes('THIS DECK')));
  assert.deepEqual(benchmark.decisions[0].visible_state.board, state.board);
  assert.deepEqual(benchmark.decisions[0].choices, state.choices);
  assert.deepEqual(filed, [game.id]);
});

test('A slow model reply cannot overwrite a newer draft edit', async t => {
  let finish;
  const { home } = make(t, async () => new Promise(resolve => { finish = resolve; }));
  const deck = brew(home, 'Race');
  const chat = home.chat(deck.id, { generation: deck.generation, message: 'Add Red Spell.' });
  home.change(deck.id, { generation: deck.generation, name: 'Renamed in another window' });
  while (!finish) await Promise.resolve();
  finish({ content: '{"reply":"Added.","edits":[{"action":"add","name":"Red Spell"}]}' });
  // Since 2026-12-19 his reply is kept and only his edit is refused; Brad's newer draft stands.
  const after = await chat;
  assert.equal(after.draft.name, 'Renamed in another window');
  assert.equal(after.draft.cards.some(entry => entry.name === 'Red Spell'), false);
  assert.equal(after.turns.length, 1);
  assert.equal(after.turns[0].outcome.status, 'refused');
});

test('Workshop imports 100+0, incomplete 96-99+0, and sideboard-commander Commander decks and deduplicates saved precons', async t => {
  const { home, dir } = make(t);
  const launchers = path.join(dir, 'launchers');
  const cmdDir = path.join(launchers, 'mage-bench', 'Mage.Client', 'release', 'sample-decks', 'Commander', 'Set');
  fs.mkdirSync(cmdDir, { recursive: true });
  const prevLaunchers = process.env.MAGIC_LAUNCHERS;
  process.env.MAGIC_LAUNCHERS = launchers;
  t.after(() => {
    if (prevLaunchers === undefined) delete process.env.MAGIC_LAUNCHERS;
    else process.env.MAGIC_LAUNCHERS = prevLaunchers;
  });

  const preconPath = path.join(cmdDir, 'Precon99.dck');
  fs.writeFileSync(preconPath, '99 Mountain\nSB: 1 Token Boss\n');
  const main100Path = path.join(cmdDir, 'Main100.dck');
  fs.writeFileSync(main100Path, '1 Token Boss\n99 Mountain\n');
  const short98Path = path.join(cmdDir, 'Short98.dck');
  fs.writeFileSync(short98Path, '1 Token Boss\n97 Mountain\n');
  const partnerPath = path.join(cmdDir, 'Partners.dck');
  fs.writeFileSync(partnerPath, '98 Mountain\nSB: 1 Token Boss\nSB: 1 Red Spell\n');

  const d100 = home.importDeck(main100Path);
  assert.equal(d100.draft.commander, 'Token Boss');
  assert.equal(d100.draft.cards.reduce((s, c) => s + c.count, 0), 99);

  const d98 = home.importDeck(short98Path);
  assert.equal(d98.draft.commander, 'Token Boss');
  assert.equal(d98.draft.cards.reduce((s, c) => s + c.count, 0), 97);

  const dPartner = home.importDeck(partnerPath);
  assert.equal(dPartner.draft.commander, 'Token Boss');
  assert.equal(dPartner.draft.cards.reduce((s, c) => s + c.count, 0), 98);

  const pre = home.importDeck(preconPath);
  await home.save(pre.id, { generation: pre.generation });
  const choices = home.commanderChoices();
  const matching = choices.filter(c => c.name === 'Precon99');
  assert.equal(matching.length, 1);
  assert.equal(matching[0].source, 'workshop');
});

test('Workshop Brew chat recalls deck memories and archiveBrew extracts incrementally', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-workshop-mem-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.exec(`
    CREATE TABLE stm_turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, created_at TEXT, consolidated INTEGER, clear_disposition TEXT, activity_id TEXT, activity_run_id TEXT, activity_context_id TEXT, mode TEXT, conversation_title TEXT);
    CREATE TABLE training_exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, source_turn_ids TEXT, activity_refs_json TEXT, turns_json TEXT, created_at TEXT, deck_id TEXT, memory_branch TEXT, deck_version INTEGER, source_key TEXT UNIQUE);
  `);

  const recallCalls = [];
  const prompts = [];
  const home = createWorkshop({
    db: () => db,
    load: () => catalog,
    directory: () => dir,
    callModel: async ({ messages }) => {
      prompts.push(messages[0].content);
      return { content: '{"reply":"Keep Mountain count steady."}' };
    },
    recall: async (query, scope) => {
      recallCalls.push({ query, scope });
      return { memories: [{ fact: 'Token Boss loves haste enablers.', category: 'strategy', cardRelevance: 'current' }] };
    },
  });

  const deck = brew(home, 'Brew Memory Link');
  const afterChat = await home.chat(deck.id, { generation: deck.generation, message: 'Should we cut Mountains?', branch: 'aggro-test' });
  assert.equal(recallCalls.length, 1);
  assert.equal(recallCalls[0].scope.deckId, 'workshop:' + deck.id);
  assert.equal(recallCalls[0].scope.memoryBranch, 'aggro-test');
  assert.ok(recallCalls[0].scope.currentDeckCards.includes('Token Boss'));
  assert.match(prompts[0], /Token Boss loves haste enablers\./);
  assert.equal(afterChat.turns.length, 1);

  const firstArchive = home.archiveBrew(deck.id, { branch: 'aggro-test' });
  assert.ok(firstArchive.exchangeId);
  const secondArchive = home.archiveBrew(deck.id, { branch: 'aggro-test' });
  assert.equal(secondArchive.upToDate, true);

  const afterSecondChat = await home.chat(deck.id, { generation: afterChat.generation + 1, message: 'What about Red Spell?', branch: 'aggro-test' });
  assert.equal(afterSecondChat.brewArchived['aggro-test'], 1);
  const thirdArchive = home.archiveBrew(deck.id, { branch: 'aggro-test' });
  assert.ok(thirdArchive.exchangeId && thirdArchive.exchangeId !== firstArchive.exchangeId);
  const exchangeRow = db.prepare('SELECT turns_json FROM training_exchanges WHERE id = ?').get(thirdArchive.exchangeId);
  const parsedTurns = JSON.parse(exchangeRow.turns_json);
  assert.equal(parsedTurns.length, 2);
  assert.equal(parsedTurns[0].content, 'What about Red Spell?');
});

test('a Brew answer in plain prose is the reply, with no retry; past replies go back as JSON', async t => {
  const seen = [];
  const answers = ['### Attacking\n* Swing when Lathril\'s trigger wins the race.\n* Keep her home when a wipe is likely.', 'Second answer, also prose.'];
  const { home } = make(t, async ({ messages }) => { seen.push(messages); return { content: answers[seen.length - 1] }; });
  let deck = brew(home, 'Prose Brew');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'When should we attack?' });
  assert.equal(seen.length, 1, 'one call: prose is not retried');
  assert.equal(deck.turns.at(-1).reply, answers[0], 'the reply keeps his headings and bullets');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'And when do we hold back?' });
  assert.equal(seen.length, 2);
  const history = seen[1].filter(m => m.role === 'assistant');
  assert.deepEqual(history.map(m => JSON.parse(m.content)), [{ reply: answers[0] }], 'his earlier reply, in the shape he is asked for');
});

test('JSON without a reply still gets one retry, and two such answers still say so', async t => {
  let calls = 0;
  const { home } = make(t, async () => { calls += 1; return { content: '{"mood": "happy"}' }; });
  const deck = brew(home, 'Broken Brew');
  await assert.rejects(home.chat(deck.id, { generation: deck.generation, message: 'Hi' }), /could not return a readable Workshop reply/);
  assert.equal(calls, 2);
});

test('a Brew answer that labels its reply "response" is read as the reply', async t => {
  let calls = 0;
  const { home } = make(t, async () => { calls += 1; return { content: '{"response": "Keep Lathril home until the wipe is gone."}' }; });
  let deck = brew(home, 'Response Brew');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'When do we attack?' });
  assert.equal(calls, 1);
  assert.equal(deck.turns.at(-1).reply, 'Keep Lathril home until the wipe is gone.');
});

test('a long Brew answer, like a pilot\'s guide, is kept whole', async t => {
  const guide = '## Pilot guide\n' + 'Hold removal for the real threat. '.repeat(400);
  const { home } = make(t, async () => ({ content: JSON.stringify({ reply: guide }) }));
  let deck = brew(home, 'Long Brew');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Write a pilot guide.' });
  assert.ok(guide.length > 13000);
  assert.equal(deck.turns.at(-1).reply, guide.trim());
});

test('a structured answer with no reply string becomes readable markdown instead of a retry', async t => {
  let calls = 0;
  const guide = { pilot_guide: { overview: 'Go wide with Elves, then swing.', mulligan_rules: ['Keep two lands plus a mana Elf.', 'Ship hands with no green source.'], key_turns: { turn_one: 'Mana Elf.' } } };
  const { home } = make(t, async () => { calls += 1; return { content: '```json\n' + JSON.stringify(guide) + '\n```' }; });
  let deck = brew(home, 'Guide Brew');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Write a pilot guide.' });
  assert.equal(calls, 1);
  assert.equal(deck.turns.at(-1).reply, [
    '## Pilot guide',
    '**Overview:** Go wide with Elves, then swing.',
    '',
    '### Mulligan rules',
    '- Keep two lands plus a mana Elf.',
    '- Ship hands with no green source.',
    '',
    '### Key turns',
    '**Turn one:** Mana Elf.',
  ].join('\n'));
});

test('the starter interview fills in the deck, deals real hands, and never edits the deck', async t => {
  const { home } = make(t, async () => ({ content: JSON.stringify({ reply: 'Keep it.', edits: [{ action: 'remove', name: 'Mountain' }] }) }));
  let deck = brew(home, 'Interview Brew');
  deck = home.change(deck.id, { generation: deck.generation, edits: [{ action: 'remove', name: 'Mountain', count: 1 }, { action: 'add', name: 'Red Spell', count: 1 }] });
  const steps = home.interview(deck.id);
  assert.ok(steps.length >= 5);
  const all = steps.map(step => step.message).join('\n');
  assert.match(all, /Token Boss/u);
  assert.match(all, /Interview Brew/u);
  assert.doesNotMatch(all, /\{(?:commander|deck|hand)\}|Lathril|Elves?\b/u);
  const hands = steps.filter(step => /seven-card|hand from|practice hand/u.test(step.message));
  assert.equal(hands.length, 3);
  for (const hand of hands) {
    const lines = hand.message.split('\n').filter(line => line.startsWith('- '));
    assert.equal(lines.length, 7);
    for (const line of lines) assert.match(line, /^- (Mountain \(Basic Land\)|Red Spell \(Instant\))$/u);
    const lands = lines.filter(line => line.startsWith('- Mountain')).length;
    assert.match(hand.message, new RegExp(`\\nLands: ${lands} of 7\\.\\n`, 'u'));
  }
  deck = await home.chat(deck.id, { generation: deck.generation, message: hands[0].message, interview: true });
  assert.equal(deck.turns.length, 1);
  assert.equal(deck.draft.cards.find(card => card.name === 'Mountain').count, 98);
  assert.equal(deck.turns[0].changes, undefined);
});

test('the dealer shuffles single copies and deals seven', async () => {
  const { dealHand } = await import('../server/magic/starter-interview.mjs');
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const hand = dealHand([{ name: 'A', count: 3 }, { name: 'B', count: 4 }, { name: 'C', count: 1 }], random);
  assert.equal(hand.length, 7);
  assert.ok(hand.filter(name => name === 'A').length <= 3 && hand.filter(name => name === 'C').length <= 1);
});

test('Start fresh clears the Brew conversation and its extraction marks, and refuses a stale draft', async t => {
  const { home } = make(t, async () => ({ content: JSON.stringify({ reply: 'Sure.' }) }));
  let deck = brew(home, 'Fresh Brew');
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Hello?' });
  deck = await home.chat(deck.id, { generation: deck.generation, message: 'Still there?' });
  assert.equal(deck.turns.length, 2);
  assert.throws(() => home.clearBrew(deck.id, { generation: deck.generation - 1 }), /draft changed/u);
  deck = home.clearBrew(deck.id, { generation: deck.generation });
  assert.equal(deck.turns.length, 0);
  assert.deepEqual(deck.brewArchived, {});
});

test('Modern Workshop validates 60-card 4-of limits, card-specific exceptions, and generates commander-free .dck files', async t => {
  const { checkDraft, MODERN_GAME, MODERN_DECK } = await import('../server/magic/workshop.mjs');
  const { modernDecks } = await import('../server/magic/decks.mjs');
  assert.equal(MODERN_GAME, 'Two Player Duel');
  assert.equal(MODERN_DECK, 'Constructed - Modern');
  assert.ok(Array.isArray(modernDecks()));

  const modCards = [
    { name: 'Mountain', identity: 'R', type: 'Basic Land', text: '', legal: ['commander', 'modern'], xmage: true },
    { name: 'Lightning Bolt', identity: 'R', type: 'Instant', text: 'Lightning Bolt deals 3 damage to any target.', legal: ['commander', 'modern'], xmage: true },
    { name: 'Relentless Rats', identity: 'B', type: 'Creature', text: 'A deck can have any number of cards named Relentless Rats.', legal: ['commander', 'modern'], xmage: true },
    { name: 'Sol Ring', identity: '', type: 'Artifact', text: '{T}: Add {C}{C}.', legal: ['commander'], xmage: true },
  ];
  const modCat = { cards: modCards, byName: new Map(modCards.map(c => [c.name.toLowerCase(), c])) };
  const modPrintings = new Map(modCards.map((c, i) => [c.name.toLowerCase(), { name: c.name, set: 'MOD', number: i + 1 }]));

  const badCount = checkDraft({ format: 'modern', commander: '', cards: [{ name: 'Lightning Bolt', count: 5 }, { name: 'Mountain', count: 55 }] }, modCat);
  assert.ok(badCount.issues.some(i => /copy limit/i.test(i)), 'nonbasic > 4 copies rejected in Modern');

  const badLegal = checkDraft({ format: 'modern', commander: '', cards: [{ name: 'Sol Ring', count: 1 }, { name: 'Mountain', count: 59 }] }, modCat);
  assert.ok(badLegal.issues.includes('Sol Ring: it is not legal in Modern.'), 'non-Modern-legal card rejected, naming the format layer');

  const valid = checkDraft({ format: 'modern', commander: '', cards: [{ name: 'Lightning Bolt', count: 4 }, { name: 'Relentless Rats', count: 36 }, { name: 'Mountain', count: 20 }] }, modCat);
  assert.deepEqual(valid.issues, [], 'Relentless Rats exception + 4-of Bolt + 20 Mountain passes Modern validation');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-modern-ws-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const ws = createWorkshop({ db: () => db, load: () => modCat, directory: () => dir });
  let deck = ws.create('Modern Burn', { format: 'modern' });
  assert.equal(deck.draft.format, 'modern');
  deck = ws.change(deck.id, { generation: deck.generation, edits: [{ action: 'add', name: 'Lightning Bolt', count: 4 }, { action: 'add', name: 'Mountain', count: 56 }] });
  const saved = await ws.save(deck.id, { generation: deck.generation });
  const resolved = ws.resolve(workshopRef(deck.id, saved.versions[0].version));
  const dckPath = workshopDeckFile(resolved, dir, modPrintings);
  const dckText = fs.readFileSync(dckPath, 'utf8');
  assert.ok(!dckText.includes('SB:'), 'Modern .dck has no commander sideboard entry when sideboard is empty');
  assert.match(dckText, /4 \[MOD:2\] Lightning Bolt/);

  const sbDck = workshopDeckFile({
    id: 'wish-test',
    version: 1,
    name: 'Tron Wishboard',
    draft: { format: 'modern', commander: '', cards: [{ name: 'Mountain', count: 60 }], sideboard: [{ name: 'Relentless Rats', count: 1 }] },
  }, dir, modPrintings);
  assert.match(fs.readFileSync(sbDck, 'utf8'), /^SB: 1 \[MOD:3\] Relentless Rats$/mu, 'Modern .dck preserves sideboard/wishboard entries');

  const sbAnalysis = analyzeDeck({ format: 'modern', commander: '', cards: [{ name: 'Mountain', count: 60 }], sideboard: [{ name: 'Relentless Rats', count: 2 }] }, modCat);
  assert.equal(sbAnalysis.sideboardCount, 2);
  assert.ok(sbAnalysis.cards['Relentless Rats'], 'analyzeDeck populates sideboard card metadata for Workshop UI');
});

test('Brew shows each game\'s result but not its recap while game lessons are held back (2026-12-20)', async () => {
  const { BREW_GAME_RECAPS, gameLine } = await import('../server/magic/workshop.mjs');
  const game = { version: 1, opponent: 'World Shaper', winner: 'steve', id: 'g1', recap: 'Kozilek carried it.' };
  assert.equal(BREW_GAME_RECAPS, false);
  assert.equal(gameLine(game), 'v1 vs World Shaper (steve, g1)');
  assert.match(gameLine(game, { recaps: true }), /postgame read: Kozilek carried it\./u, 'the switch brings them back');
});
