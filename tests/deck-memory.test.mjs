import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

function makeTempServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-deck-mem-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  fs.copyFileSync(path.resolve('public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.resolve('public/js/card-mentions.js'), path.join(root, 'public/js/card-mentions.js'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  let onCleanup = null;
  t.after(() => {
    try { onCleanup?.(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const load = (rel) => import(pathToFileURL(path.join(root, 'server', rel)).href);
  return { root, dataDir: path.join(root, 'data'), load, setCleanup: (fn) => { onCleanup = fn; } };
}

test('Workshop game extraction checks quoted opening-hand premises before review and preserves their provenance', async t => {
  const { load, dataDir, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { fileWorkshopGameExchange, getDeckMemoryRevision } = await load('deck-memory.mjs');
  const { extractMemoryExchange, getMemoryExchange } = await load('memory-extraction.mjs');
  const { gamesDir } = await load('magic/record.mjs');
  const env = { STEVE_JOBS_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' };
  const previousEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  memory.initMemoryStore();
  setCleanup(() => {
    memory.closeMemoryStore();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const game = '2026-12-16_18-06-26_knowledge';
  const deckId = 'workshop:elves';
  const folder = path.join(gamesDir(), game);
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'cards'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'cards', 'catalog.json'), JSON.stringify({
    cards: [{ name: 'Lathril, Blade of the Elves', identity: 'BG' }],
  }));
  const hand = [{ name: 'Command Tower', is_land: true }, { name: 'Swamp' }];
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), JSON.stringify({
    n: 2, observation: 'O3', message: 'Mulligan for free, draw another 7 cards?',
    attempts: [{ result: 'ok', move: { args: { choice: 'yes' } } }],
    visible_state: { board: [{ name: 'Steve', is_you: true, hand_size: 2, hand, commanders: ['Lathril, Blade of the Elves'] },
      { name: 'Mage', battlefield: [{ id: 'p17', name: 'Colossus Hammer' }], hand: [{ name: 'Hidden card' }] }] },
  }) + '\n');
  const quote = 'This hand has no early green source.';
  const filed = fileWorkshopGameExchange({ gameId: game, deckId, turns: [
    { role: 'assistant', kind: 'in_game', game_turn: 1, decisions: [2], content: `1. (#2) ${quote}` },
  ] });
  const calls = [];
  let failReview = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    const { messages, response_format } = JSON.parse(options.body);
    assert.deepEqual(response_format, { type: 'json_object' });
    calls.push(messages[0].content);
    if (!messages.some(message => /json/iu.test(message.content))) {
      return Response.json({ error: { message: 'JSON mode requires a message requesting JSON.' } }, { status: 400 });
    }
    if (failReview && messages[0].content.startsWith('Check whether the wording')) {
      return Response.json({ error: { message: 'Fixture grounding review failed.' } }, { status: 400 });
    }
    const answer = (() => {
      if (messages[0].content.startsWith('Check whether the wording')) {
        const candidates = JSON.parse(messages[1].content);
        assert.equal(candidates.length, 2);
        const [decision] = candidates[0].decisions;
        assert.equal(decision.evidence.move, 'chose yes');
        assert.deepEqual(decision.evidence.board[1].battlefield, [{ id: 'p17', name: 'Colossus Hammer' }]);
        assert.equal(decision.evidence.board[1].hand, undefined, 'keep the opponent hand out of the reviewer prompt');
        return { model: 'fixture-auditor', content: JSON.stringify({ verdicts: [
          { index: 0, verdict: 'consistent', reason: 'Green was available from the first land.' },
          { index: 1, verdict: 'contradicted', reason: 'The wording denies a known source.' },
        ] }) };
      }
      const { turns, observedFacts } = JSON.parse(messages[1].content);
      assert.equal(observedFacts[0].facts['first_land.G'], true);
      assert.equal(observedFacts[0].facts.move, 'chose yes');
      assert.equal(observedFacts[0].evidence, undefined, 'send the full board only for reviewed decisions');
      assert.equal(turns[0].kind, 'in_game');
      const proposal = expected => ({
        about: 'steve', key: 'opening_green', category: 'mistake', action: 'new', reason: 'Affects a keep.',
        fact: expected ? 'Steve overlooked green from Command Tower.' : 'Steve had no early green source.',
        evidence: [{ turnId: turns[0].id, quote }],
        learning: { when: 'Command Tower is in the opening hand.', decisionEffect: 'Check the commander’s identity before rejecting for lack of green.',
          reviseIf: 'A restriction stops the land from producing green.', checks: [{ decision: 2, field: 'first_land.G', expected }] },
      });
      return { model: 'fixture', content: JSON.stringify({ proposals: [proposal(false), proposal(true), {
        ...proposal(true), key: 'uncited', fact: 'Steve should check other openings.',
        learning: { ...proposal(true).learning, checks: [{ decision: 3, field: 'first_land.G', expected: true }] },
      }, { ...proposal(true), key: 'false_prose', fact: 'Steve correctly ruled out green on the first land.' }] }) };
    })();
    return Response.json({ model: answer.model, choices: [{ message: { content: answer.content }, finish_reason: 'stop' }] });
  });
  await assert.rejects(extractMemoryExchange(filed.exchangeId), /Fixture grounding review failed/);
  const failed = getMemoryExchange(filed.exchangeId);
  assert.equal(failed.status, 'unprocessed');
  assert.equal(failed.proposals.length, 0);
  assert.deepEqual(failed.extractionDiagnostics.candidates.map(item => item.status), ['rejected', 'uncommitted', 'rejected', 'uncommitted']);
  failReview = false;
  calls.length = 0;
  const { exchange, dropped } = await extractMemoryExchange(filed.exchangeId);
  assert.equal(calls.length, 2, 'both extraction and grounding review must pass the JSON-mode requirement');
  assert.equal(exchange.proposals.length, 1);
  assert.match(dropped[0].why, /recorded true, claimed false/u);
  assert.match(dropped[1].why, /anchored in a cited decision/u);
  assert.match(dropped[2].why, /wording denies/u);
  const { extractionDiagnostics } = getMemoryExchange(filed.exchangeId);
  assert.deepEqual(extractionDiagnostics.candidates.map(item => item.status), ['rejected', 'staged', 'rejected', 'rejected']);
  assert.match(extractionDiagnostics.candidates[0].reasons[0], /recorded true, claimed false/u);
  assert.match(extractionDiagnostics.candidates[3].reasons[0], /wording denies/u);
  assert.deepEqual(extractionDiagnostics.candidates[3].decisions, [2]);
  assert.deepEqual(exchange.proposals[0].grounding.checks, [{ decision: 2, observation: 'O3', field: 'first_land.G', observed: true }]);
  assert.equal(memory.reviewProposal(exchange.proposals[0].id, 'approved').ok, true);
  const { revision, items: [item] } = getDeckMemoryRevision({ deckId });
  assert.equal(item.evidence_status, 'untested_hypothesis');
  assert.deepEqual(JSON.parse(item.catalog_check_json), exchange.proposals[0].grounding);
  const { searchMemories } = await load('memory-recall.mjs');
  const scope = { deckId, pinnedRevision: revision, recallConfig: { algorithm: 'situated' } };
  const wrong = searchMemories('green Command Tower', null, null, null, { ...scope, situated: { decisionType: 'choice' } });
  assert.ok(wrong.filteredOut.some(row => row.id === item.fact_id && row.reason === 'outside_grounded_decision_type'));
  const right = searchMemories('green Command Tower', null, null, null, { ...scope, situated: { decisionType: 'mulligan', applicability: true } });
  assert.ok(right.memories.some(row => row.id === item.fact_id));
  const pending = memory.stageMemoryProposal({ key: 'legacy', fact: 'Steve could not produce green.', category: 'mulligan',
    deckId, extractionId: filed.exchangeId, catalogCheck: { kind: 'catalog' } });
  assert.match(memory.reviewProposal(pending.id, 'approved').error, /Run this game extraction again/u);
});

test('cross-deck isolation across admission, recall, and linked-memory expansion', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { addMemoryLink } = await load('memory-links.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const g = admitFact({ key: 'global_rule', fact: 'Global fact: Elvish Mystic taps for green mana.' });
  const a1 = admitFact({ key: 'elf_ramp', fact: 'Elven Empire ramps with Elvish Mystic.', deckId: 'deck-elves', deckVersion: 1, cardNames: ['Elvish Mystic'] });
  const a2 = admitFact({ key: 'elf_payoff', fact: 'Elven Empire wins with Craterhoof.', deckId: 'deck-elves', deckVersion: 1, cardNames: ['Craterhoof'] });
  const b1 = admitFact({ key: 'goblin_plan', fact: 'Goblin deck sacrifices Elvish Mystic blockers with Krenko.', deckId: 'deck-goblins', deckVersion: 1, cardNames: ['Krenko'] });

  addMemoryLink({ from: a1.id, to: a2.id, relation: 'related', reason: 'same deck' });
  addMemoryLink({ from: a1.id, to: b1.id, relation: 'related', reason: 'cross deck should be blocked' });
  addMemoryLink({ from: a1.id, to: g.id, relation: 'related', reason: 'global should be blocked from deck' });

  const elvesRecall = searchMemories('Elvish Mystic', null, null, null, { deckId: 'deck-elves', memoryBranch: 'main' });
  const idsElves = elvesRecall.memories.map(m => m.id);
  assert.ok(idsElves.includes(a1.id));
  assert.ok(idsElves.includes(a2.id), 'same-deck approved link expands');
  assert.ok(!idsElves.includes(b1.id), 'other deck memory must not leak via link or topic');
  assert.ok(!idsElves.includes(g.id), 'global memory must not leak into deck recall');

  const globalRecall = searchMemories('Elvish Mystic', null, null, null, {});
  const idsGlobal = globalRecall.memories.map(m => m.id);
  assert.ok(idsGlobal.includes(g.id));
  assert.ok(!idsGlobal.includes(a1.id), 'deck memory must not leak into global recall');
  assert.ok(!idsGlobal.includes(b1.id));
});

test('pinned memory revisions resolve to immutable historical content and membership', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact, supersedeFactById } = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const f1 = admitFact({ key: 'mulligan', fact: 'Keep two-land hands with Llanowar Elves.', deckId: 'deck-elves', deckVersion: 1 });
  assert.equal(f1.memoryRevision, 1);

  const f2 = admitFact({ key: 'mulligan', fact: 'Only keep two-land hands if you have ramp AND draw.', deckId: 'deck-elves', deckVersion: 1 });
  assert.equal(f2.memoryRevision, 2);
  const f3 = admitFact({ key: 'wincon', fact: 'Hold Pact of the Serpent until 6+ elves.', deckId: 'deck-elves', deckVersion: 1 });
  assert.equal(f3.memoryRevision, 3);
  supersedeFactById(f3.id);

  const r1 = searchMemories('Keep two-land hands Llanowar Elves Pact', null, null, null, {
    deckId: 'deck-elves', memoryBranch: 'main', pinnedRevision: 1,
  });
  assert.equal(r1.revision, 1);
  assert.equal(r1.memories.length, 1);
  assert.equal(r1.memories[0].fact, 'Keep two-land hands with Llanowar Elves.');

  const r3 = searchMemories('Pact of the Serpent', null, null, null, {
    deckId: 'deck-elves', memoryBranch: 'main', pinnedRevision: 3,
  });
  assert.equal(r3.memories.length, 1);
  assert.equal(r3.memories[0].fact, 'Hold Pact of the Serpent until 6+ elves.');
});

test('branch isolation and explicit ancestry prevent parent mutations from leaking', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { createDeckMemoryBranch, listDeckBranches } = await load('deck-memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  admitFact({ key: 'core', fact: 'Core Elven Empire ramp plan.', deckId: 'deck-elves', deckVersion: 1 });
  const branched = createDeckMemoryBranch({
    deckId: 'deck-elves',
    newBranch: 'combo-line',
    fromBranch: 'main',
    fromRevision: 1,
  });
  assert.equal(branched.parentBranch, 'main');
  assert.equal(branched.parentRevision, 1);
  assert.equal(branched.revision, 1);

  admitFact({ key: 'main_only', fact: 'Main branch aggro beatdown note.', deckId: 'deck-elves', memoryBranch: 'main', deckVersion: 2 });
  admitFact({ key: 'combo_only', fact: 'Combo branch Staff of Domination infinite.', deckId: 'deck-elves', memoryBranch: 'combo-line', deckVersion: 2 });

  const mainRecall = searchMemories('Main branch aggro Staff of Domination', null, null, null, { deckId: 'deck-elves', memoryBranch: 'main' });
  const comboRecall = searchMemories('Main branch aggro Staff of Domination', null, null, null, { deckId: 'deck-elves', memoryBranch: 'combo-line' });

  assert.ok(mainRecall.memories.some(m => m.fact.includes('Main branch aggro')));
  assert.ok(!mainRecall.memories.some(m => m.fact.includes('Staff of Domination')));
  assert.ok(comboRecall.memories.some(m => m.fact.includes('Staff of Domination')));
  assert.ok(!comboRecall.memories.some(m => m.fact.includes('Main branch aggro')));

  const branches = listDeckBranches('deck-elves');
  assert.equal(branches.length, 2);
});

test('reprocessing the same Brew conversation is idempotent and commits atomically', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore } = await load('memory.mjs');
  const { fileWorkshopBrewExchange } = await load('deck-memory.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const turns = [
    { id: 't1', message: 'Hold Pact of the Serpent for 6 elves.', reply: 'Got it, I will save Pact of the Serpent.' },
  ];
  const first = fileWorkshopBrewExchange({ deckId: 'workshop:123', deckName: 'Elves', branch: 'main', deckVersion: 1, turns, db });
  const second = fileWorkshopBrewExchange({ deckId: 'workshop:123', deckName: 'Elves', branch: 'main', deckVersion: 1, turns, db });
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.exchangeId, first.exchangeId);
  const count = db.prepare('SELECT count(*) AS n FROM training_exchanges WHERE source_key = ?').get(first.sourceKey).n;
  assert.equal(count, 1);
});

test('memory continuity across deck composition changes preserves context and weights current cards', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  admitFact({
    key: 'old_card',
    fact: 'Cast Beast Whisperer before chaining one-drop elves.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Beast Whisperer'],
  });
  admitFact({
    key: 'new_card',
    fact: 'Cast Guardian Project before chaining one-drop elves.',
    deckId: 'deck-elves',
    deckVersion: 2,
    cardNames: ['Guardian Project'],
  });

  const found = searchMemories('chaining one-drop elves', null, null, null, {
    deckId: 'deck-elves',
    memoryBranch: 'main',
    currentDeckCards: ['Lathril, Blade of the Elves', 'Guardian Project', 'Forest'],
  });
  assert.equal(found.memories.length, 2, 'historical card memory is retained');
  assert.equal(found.memories[0].key, 'new_card', 'card present in current deck ranks first');
  assert.equal(found.memories[0].cardRelevant, true);
  assert.equal(found.memories[1].key, 'old_card');
  assert.equal(found.memories[1].cardRelevant, false);
});

test('decision receipts record branch, pinned revision, and retrieved memory revisions without legacy playbook', async (t) => {
  const { dataDir, load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  const { createGameRecord } = await load('magic/record.mjs');
  const { playGame } = await load('magic/play.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const admitted = admitFact({ key: 'land_drop', fact: 'Play Forest on turn one.', deckId: 'deck-elves', deckVersion: 1 });
  let moves = 0;
  const seenPrompts = [];
  const state = {
    action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
    context: 'T1 Precombat Main (Steve)', choices: [{ id: 'p1', name: 'Forest', action: 'land' }], board: [],
  };
  const record = createGameRecord({ mode: 'memory', deck: 'Elven Empire' }, { dir: dataDir });
  const res = await playGame({
    bridge: {
      async call(name) {
        if (name === 'pass_priority') return moves ? { game_over: true } : state;
        if (name === 'choose_action') { moves++; return { game_over: true }; }
        if (name === 'get_game_history') return { history: 'Steve played Forest', event_count: 1, cursor: 1 };
        if (name === 'get_game_log') return { log: 'Steve won', cursor: 1 };
        return {};
      },
    },
    callModel: async ({ messages }) => {
      seenPrompts.push(messages.at(-1).content);
      return { content: '{"choice":"p1","why":"Turn 1 land drop"}' };
    },
    record,
    mode: 'memory',
    recall: (text) => searchMemories(text, null, null, null, { deckId: 'deck-elves', memoryBranch: 'main', pinnedRevision: admitted.memoryRevision }),
  });
  assert.equal(res.winner, 'steve');
  assert.equal(seenPrompts.some(p => p.includes('THIS DECK’S PLAYBOOK')), false);
  const decisions = fs.readFileSync(path.join(record.folder, 'decisions.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  assert.equal(decisions[0].recall.branch, 'main');
  assert.equal(decisions[0].recall.pinned_revision, 1);
  assert.equal(decisions[0].recall.retrieved[0].id, admitted.id);
  assert.equal(decisions[0].recall.retrieved[0].revision, 1);
});

test('snapshot and rollback restore deck memory tables and columns cleanly', async (t) => {
  const { dataDir, load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { createDeckMemoryBranch, getDeckMemoryRevision, listDeckBranches } = await load('deck-memory.mjs');
  const { takeSnapshot, restoreSnapshot } = await load('memory-snapshots.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());

  admitFact({ key: 'snap_a', fact: 'Snapshot revision 1 fact.', deckId: 'deck-snap', deckVersion: 1 });
  const snap = takeSnapshot({ dataDir, db, label: 'before-branch-and-r2' });

  createDeckMemoryBranch({ deckId: 'deck-snap', newBranch: 'alt', fromBranch: 'main', fromRevision: 1 });
  admitFact({ key: 'snap_b', fact: 'Post-snapshot revision 2 fact.', deckId: 'deck-snap', deckVersion: 2 });
  assert.equal(listDeckBranches('deck-snap').length, 2);

  closeMemoryStore();
  restoreSnapshot({ dataDir, name: snap.name });
  initMemoryStore();

  const branchesAfter = listDeckBranches('deck-snap');
  assert.equal(branchesAfter.length, 1);
  assert.equal(branchesAfter[0].current_revision, 1);
  const rev1 = getDeckMemoryRevision({ deckId: 'deck-snap', branch: 'main' });
  assert.equal(rev1.items.length, 1);
  assert.equal(rev1.items[0].fact, 'Snapshot revision 1 fact.');
});

test('server-side scope enforcement rejects cross-deck and cross-branch reads and mutations', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact, stageMemoryProposal, listProposals } = await load('memory.mjs');
  const { assertFactScope, assertProposalScope, assertExchangeScope, fileWorkshopBrewExchange } = await load('deck-memory.mjs');
  const { listMemoryExchanges } = await load('memory-extraction.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const gFact = admitFact({ key: 'g_fact', fact: 'Global fact.' });
  const aFact = admitFact({ key: 'a_fact', fact: 'Deck A fact.', deckId: 'deck-a', memoryBranch: 'main' });
  const aProp = stageMemoryProposal({ key: 'a_prop', fact: 'Deck A proposal.', deckId: 'deck-a', memoryBranch: 'main' });
  const gProp = stageMemoryProposal({ key: 'g_prop', fact: 'Global proposal.' });
  const brew = fileWorkshopBrewExchange({
    deckId: 'deck-a', deckName: 'Deck A', branch: 'main', deckVersion: 1,
    turns: [{ id: 't1', message: 'Focus on ramp.', reply: 'Will do.' }], db,
  });

  // Scoped listing never mixes global and deck items.
  assert.deepEqual(listProposals('pending', 20, {}).map(p => p.id), [gProp.id]);
  assert.deepEqual(listProposals('pending', 20, { deckId: 'deck-a' }).map(p => p.id), [aProp.id]);
  assert.equal(listMemoryExchanges({ deckId: 'deck-a' }).exchanges.length, 1);
  assert.equal(listMemoryExchanges({}).exchanges.length, 0);

  // Cross-scope mutation assertions reject with 403.
  assert.throws(() => assertFactScope(db, aFact.id, {}), { status: 403 });
  assert.throws(() => assertFactScope(db, aFact.id, { deckId: 'deck-b' }), { status: 403 });
  assert.throws(() => assertFactScope(db, aFact.id, { deckId: 'deck-a', memoryBranch: 'alt' }), { status: 403 });
  assert.throws(() => assertFactScope(db, gFact.id, { deckId: 'deck-a' }), { status: 403 });

  assert.throws(() => assertProposalScope(db, aProp.id, {}), { status: 403 });
  assert.throws(() => assertProposalScope(db, gProp.id, { deckId: 'deck-a' }), { status: 403 });

  assert.throws(() => assertExchangeScope(db, brew.exchangeId, {}), { status: 403 });
  assert.throws(() => assertExchangeScope(db, brew.exchangeId, { deckId: 'deck-b' }), { status: 403 });

  // Matching scope succeeds.
  assert.equal(assertFactScope(db, aFact.id, { deckId: 'deck-a', memoryBranch: 'main' }).id, aFact.id);
  assert.equal(assertProposalScope(db, aProp.id, { deckId: 'deck-a', memoryBranch: 'main' }).id, aProp.id);
  assert.equal(assertExchangeScope(db, brew.exchangeId, { deckId: 'deck-a', memoryBranch: 'main' }).id, brew.exchangeId);
});

test('deck memory snapshots and restore stay isolated to the deck and branch', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, getDb, admitFact, listActiveFacts } = await load('memory.mjs');
  const { listDeckMemoryRevisions, snapshotDeckMemory, restoreDeckMemoryRevision } = await load('deck-memory.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());
  const db = getDb();

  admitFact({ key: 'a-1', fact: 'Deck A initial fact.', category: 'strategy', deckId: 'deck-a', memoryBranch: 'main' });
  const snap1 = snapshotDeckMemory({ deckId: 'deck-a', branch: 'main', label: 'before change', db });
  admitFact({ key: 'a-2', fact: 'Deck A second fact.', category: 'strategy', deckId: 'deck-a', memoryBranch: 'main' });
  admitFact({ key: 'b-1', fact: 'Deck B fact untouched.', category: 'strategy', deckId: 'deck-b', memoryBranch: 'main' });

  const revs = listDeckMemoryRevisions({ deckId: 'deck-a', branch: 'main', db });
  assert.equal(revs[0].revision, snap1 + 1);
  assert.equal(listActiveFacts(-1, { deckId: 'deck-a', memoryBranch: 'main' }).length, 2);

  const restored = restoreDeckMemoryRevision({ deckId: 'deck-a', branch: 'main', revision: snap1, db });
  assert.equal(restored.restoredFrom, snap1);
  assert.equal(restored.revision, snap1 + 2, 'the restore is a new revision, and the cockpit names it');
  const activeA = listActiveFacts(-1, { deckId: 'deck-a', memoryBranch: 'main' });
  assert.deepEqual(activeA.map(f => f.fact), ['Deck A initial fact.']);
  assert.equal(listActiveFacts(-1, { deckId: 'deck-b', memoryBranch: 'main' }).length, 1);
  // What the restore retired belongs to deck A, never to Steve's shared resting memories.
  const { listRetiredMemories } = await load('memory-sleep.mjs');
  const retired = listRetiredMemories(db);
  assert.ok(retired.length >= 2);
  assert.ok(retired.every(r => r.deck_id === 'deck-a' && r.memory_branch === 'main'));
});

test('Brew conversations get their own lenient, Steve-only extraction; ordinary chats stay strict', async (t) => {
  const { load } = makeTempServer(t);
  const { extractionMode } = await load('memory-extraction.mjs');
  const chat = [{ role: 'user', activityId: 'open_conversation' }];
  assert.deepEqual(extractionMode(chat, 'workshop:f7a77d31'), { game: false, brew: true, selfOnly: true, lenient: true });
  assert.deepEqual(extractionMode(chat, null), { game: false, brew: false, selfOnly: false, lenient: false });
  assert.deepEqual(extractionMode(chat, 'stock:elven-empire'), { game: false, brew: false, selfOnly: false, lenient: false });
  assert.deepEqual(extractionMode([{ role: 'user', activityId: 'magic_match' }], null), { game: true, brew: false, selfOnly: true, lenient: true });
});

test('a Brew extraction keeps Steve’s deck beliefs and Brad’s coaching, tags real deck cards, and stays untested', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const { load, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { fileWorkshopBrewExchange } = await load('deck-memory.mjs');
  const extraction = await load('memory-extraction.mjs');
  const { lessonLine } = await load('magic/lessons.mjs');
  const db = memory.initMemoryStore();
  let reply = () => ({ proposals: [] });
  const seen = [];
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push(body.messages[0].content);
      const { turns } = JSON.parse(body.messages[1].content);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply(turns)) }, finish_reason: 'stop' }], model: 'mock' }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  setCleanup(() => {
    mock.close();
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain === undefined) delete process.env.STEVE_BRAIN; else process.env.STEVE_BRAIN = previousBrain;
    memory.closeMemoryStore();
  });
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock' });
  db.exec('CREATE TABLE IF NOT EXISTS workshop_decks (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL)');
  db.prepare('INSERT INTO workshop_decks VALUES (?, 1, ?, ?)').run('123', JSON.stringify({ draft: { name: 'Elves', commander: 'Lathril, Blade of the Elves',
    cards: [{ name: 'Elvish Archdruid', count: 1 }, { name: 'Forest', count: 30 }] } }), new Date().toISOString());

  const STEVE = 'Elvish Archdruid is our engine: protect it before casting more Elves, and Lathril turns that mana into tokens.';
  const BRAD = 'Mulligan any hand with one land, no matter what.';
  const filed = fileWorkshopBrewExchange({ deckId: 'workshop:123', deckName: 'Elves', branch: 'main', deckVersion: 1, db, turns: [
    { id: 'a', message: 'Which cards are stronger together?', reply: STEVE },
    { id: 'b', message: BRAD, reply: 'Got it, one-landers go back.' },
  ] });
  const base = { about: 'steve', action: 'new', targetId: null, reason: 'Helps him pilot the deck.' };
  reply = turns => {
    const steve = turns.find(turn => turn.text === STEVE).id;
    const brad = turns.find(turn => turn.text === BRAD).id;
    assert.deepEqual([...new Set(turns.map(turn => turn.speaker))].sort(), ['Brad', 'Steve']);
    return { proposals: [
      { ...base, key: 'archdruid_engine', category: 'synergy', fact: 'Steve believes Elvish Archdruid is the engine and Lathril, Blade of the Elves turns its mana into tokens.',
        evidence: [{ turnId: steve, quote: STEVE }] },
      { ...base, key: 'one_land_mulligan', category: 'instruction', fact: 'Brad advised Steve to mulligan one-land hands.', evidence: [{ turnId: brad, quote: BRAD }] },
      // A fresh fact labelled as support for a memory that isn't there becomes new.
      { ...base, key: 'protect_engine', category: 'threats', action: 'support', targetId: 999, fact: 'Steve protects Elvish Archdruid before adding more Elves.',
        evidence: [{ turnId: steve, quote: 'protect it before casting more Elves' }] },
      // Dropped: a fact about Brad, a belief quoted from Brad, and a chat category.
      { ...base, about: 'user', key: 'likes_elves', category: 'synergy', fact: 'The user likes Elves.', evidence: [{ turnId: brad, quote: BRAD }] },
      { ...base, key: 'from_brad', category: 'mulligan', fact: 'Steve mulligans one-landers.', evidence: [{ turnId: brad, quote: BRAD }] },
      { ...base, key: 'chatty', category: 'opinion', fact: 'Steve likes Elves.', evidence: [{ turnId: steve, quote: STEVE }] },
    ] };
  };
  const { exchange, dropped } = await extraction.extractMemoryExchange(filed.exchangeId, { byTurn: false });
  assert.match(seen.at(-1), /Workshop conversation where Brad/u, 'the Brew prompt, not the chat prompt');
  assert.equal(dropped.length, 4, 'the fact about Brad, the belief quoted from Brad (its quote and then the suggestion), the chat category');
  assert.deepEqual(exchange.proposals.map(item => [item.key, item.category, item.action]),
    [['archdruid_engine', 'synergy', 'new'], ['one_land_mulligan', 'instruction', 'new'], ['protect_engine', 'threats', 'new']]);
  const rows = db.prepare('SELECT proposed_key, card_names_json FROM memory_proposals ORDER BY id').all();
  assert.deepEqual(rows.map(row => [row.proposed_key, JSON.parse(row.card_names_json)]), [
    ['archdruid_engine', ['Elvish Archdruid', 'Lathril, Blade of the Elves']],
    ['one_land_mulligan', []],
    ['protect_engine', ['Elvish Archdruid']],
  ]);
  const approved = memory.reviewProposal(exchange.proposals[0].id, 'approved');
  assert.equal(approved.ok, true);
  const fact = db.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(approved.admittedFact.id);
  assert.deepEqual(JSON.parse(fact.card_names_json), ['Elvish Archdruid', 'Lathril, Blade of the Elves']);
  assert.equal(fact.deck_id, 'workshop:123');
  assert.match(lessonLine(fact), /^- While brewing this deck you worked out: Steve believes .* \(untested in play\)$/u);
  // A model's "followed" verdict no longer tests a brew belief (retired 2026-12-15, Brad: "that's theater").
  assert.match(lessonLine({ ...fact, lesson: { source: 'brew', status: 'unchecked', followed: 1, won_when_followed: 1, lost_when_followed: 0 } }), /\(untested in play\)$/u);
});

test('a Brew quote copied without its markdown is found again and stored as the turn really reads', async (t) => {
  const { load } = makeTempServer(t);
  const { findMarkdownQuote } = await load('memory-extraction.mjs');
  const turn = '*   **Primary Strategy:** Rapidly generate Elves.\n\nCast her when:\n1.  **We have** Elvish Archdruid’s mana.';
  const first = findMarkdownQuote(turn, 'Primary Strategy: Rapidly generate Elves.');
  assert.deepEqual(first, { start: 4, quote: '**Primary Strategy:** Rapidly generate Elves.' });
  assert.equal(turn.slice(first.start, first.start + first.quote.length), first.quote);
  assert.equal(findMarkdownQuote(turn, "Cast her when: 1. We have Elvish Archdruid's mana.").quote, 'Cast her when:\n1.  **We have** Elvish Archdruid’s mana.');
  assert.equal(findMarkdownQuote(turn, 'Cast her when: 2. We have nothing.'), null);
  assert.equal(findMarkdownQuote(turn, 'Elves.'), null, 'too short to place safely');
});

test('a Brew reply that runs long or is cut off keeps its finished suggestions instead of failing whole', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const { load, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { fileWorkshopBrewExchange } = await load('deck-memory.mjs');
  const extraction = await load('memory-extraction.mjs');
  const db = memory.initMemoryStore();
  let reply = () => ({ content: '{"proposals":[]}', finish: 'stop' });
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const { turns } = JSON.parse(JSON.parse(raw).messages[1].content);
      const { content, finish } = reply(turns);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], model: 'mock' }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  setCleanup(() => {
    mock.close();
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain === undefined) delete process.env.STEVE_BRAIN; else process.env.STEVE_BRAIN = previousBrain;
    memory.closeMemoryStore();
  });
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock' });
  const STEVE = 'Keep two or three lands, and protect the engines before adding more Elves to the board.';
  const belief = (turns, n) => ({ about: 'steve', action: 'new', targetId: null, key: `belief_${n}`, category: 'tactics',
    fact: `Steve believes plan ${n}.`, reason: 'Pilots the deck.', evidence: [{ turnId: turns.find(turn => turn.text === STEVE).id, quote: STEVE }] });
  const file = deck => fileWorkshopBrewExchange({ deckId: `workshop:${deck}`, deckName: 'Elves', branch: 'main', deckVersion: 1, db,
    turns: [{ id: `${deck}-a`, message: 'How do we play this?', reply: STEVE }] }).exchangeId;

  reply = turns => ({ content: JSON.stringify({ proposals: Array.from({ length: 18 }, (_, n) => belief(turns, n)) }), finish: 'stop' });
  const long = await extraction.extractMemoryExchange(file('long'), { byTurn: false });
  assert.equal(long.exchange.proposals.length, 18, 'Brew has no limit on beliefs (2026-12-15)');
  assert.equal(long.dropped.filter(item => /Past the limit/u.test(item.why)).length, 0);

  // Extract again (2026-12-15): waiting suggestions are replaced, an approved one and its memory stay.
  const kept = long.exchange.proposals[0];
  memory.reviewProposal(kept.id, 'approved');
  assert.equal((await extraction.extractMemoryExchange(long.exchange.id, { byTurn: false })).replayed, true, 'a plain extract still returns the finished run');
  reply = turns => ({ content: JSON.stringify({ proposals: [belief(turns, 40), belief(turns, 41)] }), finish: 'stop' });
  const again = await extraction.extractMemoryExchange(long.exchange.id, { byTurn: false, again: true });
  assert.equal(again.cleared, 17);
  assert.deepEqual(again.exchange.proposals.filter(p => p.status === 'pending').map(p => p.key), ['belief_40', 'belief_41']);
  assert.deepEqual(again.exchange.proposals.filter(p => p.status === 'approved').map(p => p.id), [kept.id]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ltm_facts WHERE status = 'active' AND deck_id = 'workshop:long'").get().n, 1);

  reply = turns => {
    const whole = JSON.stringify({ proposals: [belief(turns, 0), belief(turns, 1), belief(turns, 2)] });
    return { content: whole.slice(0, whole.lastIndexOf('{"about"') + 40), finish: 'length' };
  };
  const cut = await extraction.extractMemoryExchange(file('cut'), { byTurn: false });
  assert.deepEqual(cut.exchange.proposals.map(item => item.key), ['belief_0', 'belief_1'], 'the unfinished third is left out');

  reply = () => ({ content: '{"proposals":[{"about":"steve","fact":"cut', finish: 'length' });
  await assert.rejects(extraction.extractMemoryExchange(file('nothing'), { byTurn: false }), /incomplete proposal list/u, 'nothing whole is still an error');
});

test('a fully reviewed conversation gets a link pass, and memories of two different decks never link', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const { load, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { fileWorkshopBrewExchange } = await load('deck-memory.mjs');
  const extraction = await load('memory-extraction.mjs');
  const links = await load('memory-links.mjs');
  const db = memory.initMemoryStore();
  let reply = () => ({});
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply(body)) }, finish_reason: 'stop' }], model: 'mock' }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  setCleanup(() => {
    mock.close();
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain === undefined) delete process.env.STEVE_BRAIN; else process.env.STEVE_BRAIN = previousBrain;
    memory.closeMemoryStore();
  });
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock' });
  const general = memory.admitFact({ key: 'likes_value', fact: 'Steve prioritizes card advantage.', provenance: 'steve_self', category: 'tactics' }).id;
  const goblins = memory.admitFact({ key: 'goblin_rush', fact: 'Steve rushes with Goblins.', provenance: 'steve_self', category: 'tactics' }).id;
  db.prepare('UPDATE ltm_facts SET deck_id = ? WHERE id = ?').run('deck-goblins', goblins);

  const STEVE = 'Beast Whisperer refuels us, and after a wipe we fall back to cheap Elves first.';
  const filed = fileWorkshopBrewExchange({ deckId: 'workshop:elves', deckName: 'Elves', branch: 'main', deckVersion: 1, db,
    turns: [{ id: 'a', message: 'Tell me the plan.', reply: STEVE }] });
  reply = body => {
    const { turns } = JSON.parse(body.messages[1].content);
    const turnId = turns.find(turn => turn.text === STEVE).id;
    const belief = (key, fact, category) => ({ about: 'steve', action: 'new', targetId: null, key, fact, category, reason: 'Pilots the deck.', evidence: [{ turnId, quote: STEVE }] });
    return { proposals: [belief('whisperer', 'Steve believes Beast Whisperer refuels his hand.', 'synergy'),
      belief('wipe', 'Steve believes he rebuilds with cheap Elves after a wipe.', 'game_plan')] };
  };
  const { exchange } = await extraction.extractMemoryExchange(filed.exchangeId);
  const [first, second] = exchange.proposals.map(item => item.id);
  memory.reviewProposal(first, 'approved');
  assert.equal(await links.linkAfterReview(first), null, 'nothing runs while a suggestion still waits');
  memory.reviewProposal(second, 'approved');
  const [whisperer, wipe] = [first, second].map(id => db.prepare('SELECT id FROM ltm_facts WHERE proposal_id = ?').get(id).id);

  let linkPrompt = '';
  reply = body => {
    linkPrompt = body.messages[0].content;
    const link = (from, to) => ({ from, to, relation: 'related', reason: 'They go together.', strength: 3 });
    return { links: [link(whisperer, wipe), link(whisperer, general), link(wipe, goblins)],
      merges: [{ ids: [whisperer, goblins], fact: 'Steve keeps creatures coming.', reason: 'Same idea.' }] };
  };
  const result = await links.linkAfterReview(second);
  assert.match(linkPrompt, /focus/u, 'a focused pass on the new memories');
  assert.deepEqual({ memories: result.memories, added: result.added, merges: result.merges }, { memories: 2, added: 2, merges: undefined });
  const pairs = db.prepare("SELECT from_id, to_id FROM memory_links WHERE status = 'pending' ORDER BY id").all().map(row => [row.from_id, row.to_id]);
  assert.deepEqual(pairs, [[whisperer, wipe], [whisperer, general]], 'same deck and no-deck links stay; the Goblins one is refused');
  assert.equal(db.prepare('SELECT count(*) n FROM memory_merges').get().n, 0, 'a merge across decks is refused');
  assert.equal(await links.linkAfterReview(second), null, 'a conversation is linked once');
});

test('a memory linked from outside a map view comes along as a marked guest', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { listGuestMemories } = await load('memory-recall.mjs');
  const db = memory.initMemoryStore();
  setCleanup(() => memory.closeMemoryStore());
  const general = memory.admitFact({ key: 'biggest_threat', fact: 'Steve fixates on the biggest threat.', provenance: 'steve_self', category: 'tactics' }).id;
  const deck = memory.admitFact({ key: 'enablers', fact: 'Steve removes enablers first.', provenance: 'steve_self', category: 'tactics' }).id;
  db.prepare("UPDATE ltm_facts SET deck_id = 'workshop:elves', memory_branch = 'main' WHERE id = ?").run(deck);
  const guests = listGuestMemories([deck, general, general, 'nope']);
  assert.deepEqual(guests.map(item => [item.id, item.guest, item.guestDeck]), [[deck, true, 'workshop:elves'], [general, true, null]]);
  assert.ok(guests.every(item => Array.isArray(item.activity_refs) && Array.isArray(item.recallHistory)), 'the shape the map reads');
  db.prepare("UPDATE ltm_facts SET status = 'retired' WHERE id = ?").run(general);
  assert.deepEqual(listGuestMemories([general]), [], 'a retired memory is no guest');
});

test('Brew catalog grounding rejects contradicting card mechanics, flags multi-card interactions, and separates confidence from provenance', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, getDb, saveMagicRecallConfig, getMagicRecallConfig } = await load('memory.mjs');
  const { groundBrewProposals, stageProposals } = await load('memory-extraction.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const catalog = {
    byName: new Map([
      ['prowess of the fair', {
        name: 'Prowess of the Fair',
        type: 'Kindred Enchantment — Elf',
        text: 'Whenever another nontoken Elf is put into your graveyard from the battlefield, you may create a 1/1 green Elf Warrior creature token.',
      }],
      ['elvish archdruid', {
        name: 'Elvish Archdruid',
        type: 'Creature — Elf Druid',
        text: 'Other Elf creatures you control get +1/+1. {T}: Add {G} for each Elf you control.',
      }],
    ]),
  };
  const dropped = [];
  const proposals = [
    {
      about: 'steve',
      kind: 'knowledge',
      key: 'bad_prowess_mana',
      category: 'synergy',
      fact: 'Prowess of the Fair taps for green mana for each Elf.',
      cardNames: ['Prowess of the Fair'],
      quote: 'Prowess of the Fair taps for green mana.',
      provenance: 'steve_self',
      confidence: 0.75,
    },
    {
      about: 'steve',
      kind: 'knowledge',
      key: 'multi_card_elf_engine',
      category: 'synergy',
      fact: 'Elvish Archdruid and Prowess of the Fair create an engine when Elves die.',
      cardNames: ['Elvish Archdruid', 'Prowess of the Fair'],
      quote: 'Elvish Archdruid and Prowess of the Fair create an engine.',
      provenance: 'steve_self',
      confidence: 0.75,
    },
    {
      about: 'steve',
      kind: 'knowledge',
      key: 'brad_mulligan_rule',
      category: 'instruction',
      fact: 'Keep two-land hands with Elvish Archdruid or early Elf ramp.',
      cardNames: ['Elvish Archdruid'],
      quote: 'Keep two-land hands with Elvish Archdruid.',
      provenance: 'instruction',
      confidence: 0.75,
    },
  ];
  const grounded = groundBrewProposals(proposals, { catalog, dropped });
  assert.equal(grounded.length, 2, 'contradicting mana claim is rejected');
  assert.ok(dropped.some(d => d.fact.includes('taps for green mana')));
  assert.equal(grounded[0].catalogCheck?.claim, 'strategic', 'an engine read is a judgment, not a stated mechanic');
  assert.equal(grounded[0].catalogCheck?.status, 'hypothesis');
  assert.match(grounded[0].catalogCheck?.note || '', /hypothesis/i);

  const db = getDb();
  const now = new Date().toISOString();
  const r1 = db.prepare(`INSERT INTO stm_turns (session_id, role, content, activity_id, created_at) VALUES ('s1', 'assistant', 'Prowess of the Fair taps for green mana. Elvish Archdruid and Prowess of the Fair create an engine. Keep two-land hands with Elvish Archdruid.', 'deck_brew', ?)`).run(now);
  const turnRef = { id: Number(r1.lastInsertRowid), timestamp: now, activityId: 'deck_brew', activityRunId: null, activityContextId: null };
  stageProposals(db, null, grounded.map(p => ({ ...p, evidence: [{ turn: turnRef, quote: p.quote, start: 0 }] })), {
    deckId: 'deck-elves',
    deckVersion: 1,
    memoryBranch: 'main',
  });
  const rows = db.prepare(`SELECT provenance, confidence, evidence_status FROM memory_proposals ORDER BY id`).all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].provenance, 'steve_self');
  assert.equal(rows[0].confidence, 0.45);
  assert.equal(rows[0].evidence_status, 'untested_hypothesis');
  assert.equal(rows[1].provenance, 'operator');
  assert.equal(rows[1].confidence, 0.45);
  assert.equal(rows[1].evidence_status, 'untested_instruction');

  const updatedCfg = saveMagicRecallConfig({ algorithm: 'semantic', weights: { card: 0.5 } });
  assert.equal(updatedCfg.algorithm, 'semantic');
  assert.equal(updatedCfg.weights.card, 0.5);
  assert.equal(getMagicRecallConfig().algorithm, 'semantic');
  assert.deepEqual(updatedCfg.context, { decisionMemories: 20, planningMemories: 20, knowledgeNodes: 20, decisionRecentChars: 2500, planningRecentChars: 4000 },
    'the loosened context caps are the default');
  assert.equal(saveMagicRecallConfig({ context: { decisionMemories: 2 } }).context.decisionMemories, 2);
  assert.equal(getMagicRecallConfig().context.planningMemories, 20, 'a partial change keeps the other caps');
  assert.throws(() => saveMagicRecallConfig({ context: { decisionMemories: 21 } }), /Invalid decisionMemories/u);
  assert.throws(() => saveMagicRecallConfig({ context: { decisionRecentChars: 99999 } }), /Invalid decisionRecentChars/u);
  // Situated knowledge recall's weights (M-17) save beside memory's, all 1 until tuned.
  assert.deepEqual(getMagicRecallConfig().knowledgeWeights, { semantic: 1, decision: 1, objective: 1, conditions: 1, archetype: 1, standing: 1, evidence: 1 });
  const tuned = saveMagicRecallConfig({ knowledgeWeights: { conditions: 1.75 } });
  assert.equal(tuned.knowledgeWeights.conditions, 1.75);
  assert.equal(tuned.weights.card, 0.5, 'memory weights untouched');
  assert.throws(() => saveMagicRecallConfig({ knowledgeWeights: { standing: 9 } }), /Invalid knowledge weight for standing/u);
});

test('situated recall filters ineligible categories, ranks with 7 factors, and preserves semantic control', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  const mulliganMem = admitFact({
    key: 'mulligan_two_lands',
    category: 'mulligan',
    fact: 'Mulligan hands without two lands or Elvish Mystic.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Elvish Mystic'],
    provenance: 'operator',
    evidenceStatus: 'untested_instruction',
    confidence: 0.9,
  });
  const tacticsMem = admitFact({
    key: 'combat_block_archdruid',
    category: 'tactics',
    fact: 'Do not block with Elvish Archdruid unless it saves lethal.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Elvish Archdruid'],
    provenance: 'authoritative',
    evidenceStatus: 'verified',
    confidence: 0.9,
  });
  const planMem = admitFact({
    key: 'elf_swarm_plan',
    category: 'game_plan',
    fact: 'Build Elf mana with Elvish Archdruid before casting Craterhoof.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Elvish Archdruid'],
    provenance: 'steve_self',
    evidenceStatus: 'untested_hypothesis',
    confidence: 0.45,
  });

  const blockResult = searchMemories('Elvish Archdruid Elvish Mystic combat block', null, null, null, {
    deckId: 'deck-elves',
    memoryBranch: 'main',
    situated: {
      decisionType: 'declare_blockers',
      phase: 'Combat',
      activeStrategy: 'Elf tribal mana',
      activeObjectives: ['Protect Elvish Archdruid'],
      visibleCards: ['Elvish Archdruid'],
      recentChanges: 'Opponent attacked',
    },
    recallConfig: { algorithm: 'situated' },
    trackRecordFn: m => (m.id === tacticsMem.id ? 0.9 : 0.4),
  });
  assert.equal(blockResult.algorithm, 'situated');
  assert.ok(blockResult.filteredOut.some(f => f.id === mulliganMem.id && f.reason === 'mulligan_only'));
  assert.equal(blockResult.memories[0].id, tacticsMem.id);
  assert.ok(blockResult.details[0].situatedFactors.card);
  assert.ok(blockResult.details[0].situatedFactors.trackRecord);
  assert.ok(blockResult.memories.some(m => m.id === planMem.id), 'multi-phase game_plan remains eligible');

  const mulliganResult = searchMemories('Elvish Archdruid Elvish Mystic mulligan', null, null, null, {
    deckId: 'deck-elves',
    memoryBranch: 'main',
    situated: { decisionType: 'mulligan', visibleCards: ['Elvish Mystic'] },
    recallConfig: { algorithm: 'situated' },
  });
  assert.ok(mulliganResult.filteredOut.some(f => f.id === tacticsMem.id && f.reason === 'non_mulligan_tactics'));
  assert.equal(mulliganResult.memories[0].id, mulliganMem.id);

  const semanticControl = searchMemories('Elvish Archdruid Elvish Mystic combat block', null, null, null, {
    deckId: 'deck-elves',
    memoryBranch: 'main',
    situated: { decisionType: 'declare_blockers', visibleCards: ['Elvish Archdruid'] },
    recallConfig: { algorithm: 'semantic' },
  });
  assert.equal(semanticControl.algorithm, 'semantic');
  assert.equal((semanticControl.filteredOut ?? []).length, 0);
  assert.ok(semanticControl.memories.some(m => m.id === mulliganMem.id), 'semantic control does not apply situated eligibility filter');

  const example = admitFact({ key: 'specific_opening_example', category: 'mulligan',
    fact: 'An opening hand with Forest and Elvish Archdruid is a keep in this situation.',
    deckId: 'deck-elves', cardNames: ['Forest', 'Elvish Archdruid'] });
  for (let i = 0; i < 10; i++) admitFact({ key: `entity_${i}`, category: 'synergy',
    fact: `Elvish Archdruid contributes to mana on development line ${i}.`, deckId: 'deck-elves', cardNames: ['Elvish Archdruid'] });
  const tuning = searchMemories('Elvish Archdruid opening hand', null, null, null, {
    deckId: 'deck-elves', topicLimit: 20,
    situated: { applicability: true, decisionType: 'mulligan', visibleCards: ['Elvish Archdruid'], handCards: ['Elvish Archdruid'] },
  });
  assert.deepEqual(tuning.laneLimits, { procedure: 10, entity: 10 });
  assert.equal(tuning.details[0].id, mulliganMem.id);
  assert.ok(tuning.details.length > 8, 'the chat search cap does not truncate Commander tuning');
  assert.deepEqual(tuning.filteredOut.find(item => item.id === example.id)?.missing, ['Forest']);
  assert.ok(tuning.skipped.some(item => item.reason === 'entity_slots'));
});

test('a hypothesis id is carried from the Brew turn that filed it through extraction and approval, and only when unambiguous', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const { load, setCleanup } = makeTempServer(t);
  const memory = await load('memory.mjs');
  const { fileWorkshopBrewExchange, listDeckBeliefs, setBeliefHypothesis, getDeckMemoryRevision } = await load('deck-memory.mjs');
  const extraction = await load('memory-extraction.mjs');
  const { listMemoryLibrary } = await load('memory-recall.mjs');
  const db = memory.initMemoryStore();
  let reply = () => ({ proposals: [] });
  const seen = [];
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push(body.messages);
      const { turns } = JSON.parse(body.messages[1].content);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply(turns)) }, finish_reason: 'stop' }], model: 'mock' }));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  setCleanup(() => {
    mock.close();
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain === undefined) delete process.env.STEVE_BRAIN; else process.env.STEVE_BRAIN = previousBrain;
    memory.closeMemoryStore();
  });
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock' });
  const T1 = '2026-12-20T10:00:00.000Z';
  const T2 = '2026-12-20T10:05:00.000Z';
  const rev = (question, at) => ({ question, cards: ['Darksteel Monolith'], probes: [], supports_if: 'a', weakens_if: 'b', memories: [], at, by: 'steve', revision: 1 });
  db.exec('CREATE TABLE IF NOT EXISTS workshop_decks (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL)');
  db.prepare('INSERT INTO workshop_decks VALUES (?, 1, ?, ?)').run('456', JSON.stringify({
    draft: { name: 'Eldrazi', commander: 'Kozilek, the Great Distortion', cards: [{ name: 'Darksteel Monolith', count: 1 }, { name: 'Wastes', count: 30 }] },
    // Two hypotheses about the same card: card identity alone can't tell them apart.
    playtests: [{ id: 'p1', status: 'proposed', revisions: [rev('Does Darksteel Monolith arrive too late to matter?', T1)] },
      { id: 'p2', status: 'proposed', revisions: [rev('Is Darksteel Monolith worth it once it survives an untap?', T1)] }],
  }), new Date().toISOString());
  const GUIDE = 'Darksteel Monolith usually arrives too late to influence the game, so treat it as a late bonus.';
  const LATER = 'If Darksteel Monolith survives an untap, it is a huge mana jump for the rest of the game.';
  const filed = fileWorkshopBrewExchange({ deckId: 'workshop:456', deckName: 'Eldrazi', db, turns: [
    { message: 'Write the pilot\'s guide.', reply: GUIDE, at: T1 },
    { message: 'And Monolith?', reply: LATER, at: T2 },
  ] });
  const base = { about: 'steve', action: 'new', targetId: null, reason: 'Pilots the deck.' };
  reply = turns => {
    const guide = turns.find(turn => turn.text === GUIDE).id;
    const later = turns.find(turn => turn.text === LATER).id;
    return { proposals: [
      { ...base, key: 'monolith_late', category: 'tactics', fact: 'Steve believes Darksteel Monolith arrives too late to matter.', hypothesis: 'p1', evidence: [{ turnId: guide, quote: GUIDE }] },
      // p2 was filed in the guide turn, but this belief quotes the later one.
      { ...base, key: 'monolith_untap', category: 'tactics', fact: 'Steve believes Darksteel Monolith is huge once it survives an untap.', hypothesis: 'p2', evidence: [{ turnId: later, quote: LATER }] },
      { ...base, key: 'monolith_bonus', category: 'game_plan', fact: 'Steve treats Darksteel Monolith as a late bonus.', hypothesis: 'p9', evidence: [{ turnId: guide, quote: 'treat it as a late bonus' }] },
    ] };
  };
  const { exchange, dropped } = await extraction.extractMemoryExchange(filed.exchangeId, { byTurn: false });
  const sent = JSON.parse(seen.at(-1)[1].content);
  assert.deepEqual(sent.hypotheses, ['p1: Does Darksteel Monolith arrive too late to matter?', 'p2: Is Darksteel Monolith worth it once it survives an untap?']);
  assert.match(seen.at(-1)[0].content, /the same claim, not just the same card/u);
  const byKey = Object.fromEntries(exchange.proposals.map(p => [p.key, p.grounding]));
  assert.deepEqual(byKey.monolith_late.hypothesis, { deck: 'workshop:456', id: 'p1', revision: 1 });
  assert.match(byKey.monolith_untap.hypothesisNote, /quotes no turn where p2 was filed/u);
  assert.match(byKey.monolith_bonus.hypothesisNote, /p9 was not filed/u);
  assert.ok(dropped.some(d => /Left unlinked from p2/u.test(d.why)), 'unlinked beliefs are noted, not dropped');
  // Approval carries the link onto the belief; Brad's verdict then changes its status, in a new deck-memory revision.
  const approved = memory.reviewProposal(exchange.proposals.find(p => p.key === 'monolith_late').id, 'approved');
  const [belief] = listDeckBeliefs({ deckId: 'workshop:456', db });
  assert.deepEqual([belief.hypothesis.id, belief.evidenceStatus], ['p1', 'untested_hypothesis']);
  assert.equal(listMemoryLibrary({ deckId: 'workshop:456' })[0].hypothesis.id, 'p1');
  const set = setBeliefHypothesis({ deckId: 'workshop:456', factId: approved.admittedFact.id, db, evidenceStatus: 'supported_in_play', reason: 'verdict:p1:supported',
    hypothesis: { ...belief.hypothesis, verdict: { verdict: 'supported', revision: 1, games: 6, at: T2 } } });
  const snap = getDeckMemoryRevision({ deckId: 'workshop:456', revision: set.revision, db });
  assert.equal(snap.items[0].evidence_status, 'supported_in_play');
  assert.equal(JSON.parse(snap.items[0].catalog_check_json).hypothesis.verdict.games, 6);
  const before = getDeckMemoryRevision({ deckId: 'workshop:456', revision: set.revision - 1, db });
  assert.equal(before.items[0].evidence_status, 'untested_hypothesis', 'the earlier revision keeps the belief as it was');
});
