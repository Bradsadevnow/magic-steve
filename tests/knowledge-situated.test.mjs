// M-17 (Brad, 2026-12-15): domain knowledge is global and contextual. Recall is situated like memory's; reviewed
// Commander practice games teach it, with each decision's situation and deck on the evidence; one deck's lesson stays a
// hypothesis; a deck memory recalled with its principle is shown as the principle's example; benchmarks never teach.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { boardFacts, knowledgeSituation, recordedSituation, situationTags, strategyArchetype, textTags, topicFit } from '../server/knowledge-context.mjs';
import { principleDecks, principleInstances, recallKnowledge } from '../server/knowledge-recall.mjs';
import { holdOneDeckLessons } from '../server/knowledge-admission.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const line = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

// XMage's shape: battlefield lands carry no is_land and no tapped:false.
const forest = (id, tapped) => ({ id, name: 'Forest', ...(tapped && { tapped: true }) });
const elf = (id, power = '1') => ({ id, name: `Elf ${id}`, power, toughness: '1' });
const attackBoard = {
  action_type: 'GAME_SELECT', message: 'Select attackers', context: 'T7 Declare Attackers (Steve)',
  board: [
    { is_you: true, name: 'Steve', life: 31, hand_size: 2, battlefield: [forest('l1'), forest('l2'), forest('l3', true), forest('l4'), forest('l5'), forest('l6'), elf('e1', '2'), elf('e2'), elf('e3'), elf('e4'), elf('e5', '3')] },
    { is_you: false, name: 'Mage', life: 11, hand_size: 4, battlefield: [forest('m1')] },
  ],
};

const node = (id, over = {}) => ({
  id, domain: 'mtg', buckets: ['fundamentals'], topic: 'tempo', title: id, principle: '', conditions: '', exceptions: [],
  standing: 'hypothesis', revision: 1, evidence_refs: [], tension: { supporting: 1, contradicting: 0 }, ...over,
});
const library = [
  node('k_pressure', { buckets: ['aggro'], topic: 'racing', title: 'Convert a wide board into pressure',
    principle: 'Attack with the swarm when the opponent has few blockers.', conditions: 'Applies when you are ahead on board and the opponent has no blockers or limited defenses.',
    exceptions: ['Hold back when you are at low life and facing a counterattack.'], standing: 'supported',
    evidence_refs: [
      { ref: 'memory:7', authority: 'steve_interpretation', deck: 'workshop:elves' },
      { ref: 'decision:g1:40', authority: 'authoritative_record', deck: 'workshop:elves', situation: { decision_type: 'declare_attackers', turn: 6, tags: ['ahead_on_board', 'wide_board'] } },
      { ref: 'decision:g2:12', authority: 'authoritative_record', deck: 'stock:boros-aggro', situation: { decision_type: 'declare_attackers', turn: 5, tags: ['ahead_on_board'] } },
    ] }),
  node('k_mulligan', { buckets: ['aggro'], topic: 'opening_hand', title: 'Keep hands that cast spells early', principle: 'Keep a hand with lands and early plays.' }),
  node('k_control', { buckets: ['control'], topic: 'resource_conservation', title: 'Save answers for real threats', principle: 'Hold removal for the creature that would win the game.' }),
];
const strategyLedger = { entries: [{ id: 'strategy2', type: 'strategy', status: 'active', versions: [{ text: 'Build an Elf board and win through combat pressure' }] }] };

test('board facts read XMage seats, and situation tags name what principles talk about', () => {
  const facts = boardFacts(attackBoard);
  assert.deepEqual(facts, { turn: 7, my_life: 31, opp_life: 11, my_creatures: 5, opp_creatures: 0, my_power: 8, opp_power: 0,
    hand: 2, lands: 6, untapped_lands: 5, stack: 0, attackers: 0 });
  assert.deepEqual(situationTags(facts).sort(), ['ahead_on_board', 'mid_game', 'opponent_low_life', 'opponent_open', 'wide_board']);
  assert.equal(boardFacts({ board: [] }), null, 'no seat of his, no facts');
  assert.equal(strategyArchetype('Build an Elf board and win through combat'), 'aggro');
  assert.equal(strategyArchetype('Assemble the infinite mana loop'), 'combo');
  assert.equal(strategyArchetype('Win the current game'), null, 'the bare win goal names no archetype');
  // From the first live environment 14 game: "control" as a verb is not a control deck.
  assert.equal(strategyArchetype('Control ten creatures'), null);
  assert.equal(strategyArchetype('Play the control role: counter their threats'), 'control');
  assert.equal(knowledgeSituation(attackBoard, { activeStrategy: 'Build an Elf board, then win through combat or Lathril drain',
    activeObjectives: ['Control ten creatures', 'Build an Elf board, then win through combat or Lathril drain'] }).archetype, 'aggro');
  assert.deepEqual(textTags('make land drops and use mana acceleration when it helps reach those spells on schedule'), [], 'reaching a spell is not reach');
  assert.ok(!textTags('when the opponent cannot profitably block all attackers').includes('facing_attack'), 'their blocks are not an attack on him');
  assert.ok(textTags('unless blocking is necessary to survive').includes('facing_attack'));
});

test('the decision gate keeps opening-hand principles to mulligans, and only mulligan topics reach a mulligan', () => {
  assert.deepEqual(topicFit('opening_hand', 'declare_attackers'), { ok: false, fit: 0, reason: 'opening_hand_only_at_mulligan' });
  assert.equal(topicFit('opening_hand', 'mulligan').fit, 1);
  assert.equal(topicFit('racing', 'mulligan').ok, false);
  assert.equal(topicFit('racing', 'declare_attackers').fit, 1);
  assert.equal(topicFit('mana_curve', 'mulligan').ok, true);
});

test('situated knowledge recall ranks by the moment, explains each factor, and records what it kept out', () => {
  const situated = knowledgeSituation(attackBoard, { decisionType: 'declare_attackers', activeStrategy: strategyLedger.entries[0].versions[0].text,
    activeObjectives: ['Build an Elf board and win through combat pressure'] });
  assert.equal(situated.archetype, 'aggro');
  const found = recallKnowledge({ domain: 'mtg', situation: 'Select attackers', cards: [], limit: 4, situated }, { library });
  assert.equal(found.algorithm, 'situated');
  assert.deepEqual(found.nodes.map((n) => n.id), ['k_pressure'], 'only the principle this moment speaks to');
  assert.deepEqual(found.filtered_out.map((f) => [f.id, f.reason]), [['k_mulligan', 'opening_hand_only_at_mulligan'], ['k_control', 'nothing_in_this_situation']]);
  const d = found.details[0];
  assert.deepEqual(Object.keys(d.factors), ['semantic', 'decision', 'objective', 'conditions', 'archetype', 'standing', 'evidence']);
  assert.equal(d.factors.decision.raw, 1, 'racing is made for declaring attackers');
  assert.equal(d.factors.archetype.raw, 1, 'his strategy is aggro and so is the principle');
  assert.deepEqual(d.conditions_hold.sort(), ['ahead_on_board', 'opponent_open', 'wide_board'], '"swarm" names a wide board, and the board is wide');
  assert.ok(d.conditions_want.includes('wide_board'));
  assert.equal(d.learned_from, 2);
  assert.deepEqual(found.query.tags.sort(), ['ahead_on_board', 'mid_game', 'opponent_low_life', 'opponent_open', 'wide_board']);
  assert.deepEqual(found.nodes[0].instances, [{ id: 7, deck: 'workshop:elves' }], 'the deck memory it was learned from is its example');
  assert.deepEqual(found.nodes[0].decks.sort(), ['stock:boros-aggro', 'workshop:elves'], 'and it has been seen with two decks');

  // The same principle when an exception holds: low on life and facing attackers.
  const danger = structuredClone(attackBoard);
  danger.board[0].life = 9;
  danger.incoming_attackers = [{ name: 'Troll' }];
  const risky = recallKnowledge({ domain: 'mtg', situation: 'Select attackers', limit: 4,
    situated: knowledgeSituation(danger, { decisionType: 'declare_attackers' }) }, { library });
  assert.deepEqual(risky.details[0].exception_hits.sort(), ['facing_attack', 'low_life']);
  assert.ok(risky.details[0].factors.conditions.raw < d.factors.conditions.raw);

  // Weights come from the recall config.
  const loud = recallKnowledge({ domain: 'mtg', situation: 'Select attackers', limit: 4, situated, weights: { standing: 3 } }, { library });
  assert.equal(loud.details[0].factors.standing.weight, 3);
  assert.ok(loud.details[0].score > d.score);

  // Without a situation (an investigation's free-text search) the older match still answers.
  const legacy = recallKnowledge({ domain: 'mtg', buckets: ['fundamentals'], topics: ['racing'], situation: 'attack' }, { library });
  assert.notEqual(legacy.algorithm, 'situated');
  assert.ok(legacy.nodes.some((n) => n.id === 'k_pressure'));
});

test('a principle knows its examples and decks; contradicting evidence is no example', () => {
  const n = node('k', { evidence_refs: [{ ref: 'memory:3', deck: 'workshop:a' }, { ref: 'memory:4', stance: 'contradictory', deck: 'workshop:b' }, 'memory:5', { ref: 'exchange:1:record:2' }] });
  assert.deepEqual(principleInstances(n), [{ id: 3, deck: 'workshop:a' }, { id: 5, deck: null }]);
  assert.deepEqual(principleDecks(n).sort(), ['workshop:a', 'workshop:b']);
});

test('one deck\'s lesson stays a hypothesis until a second deck or Brad backs it', () => {
  const one = [{ ref: 'decision:g1:4', authority: 'authoritative_record', deck: 'workshop:elves' }, { ref: 'decision:g1:9', authority: 'authoritative_record', deck: 'workshop:elves' }];
  const held = holdOneDeckLessons({ op: 'establish', standing: 'supported', reason: 'twice' }, one);
  assert.equal(held.op.standing, 'hypothesis');
  assert.match(held.held, /one deck \(workshop:elves\)/u);
  assert.match(held.op.reason, /^twice \(held as a hypothesis/u);
  const two = [...one, { ref: 'decision:g7:3', authority: 'authoritative_record', deck: 'stock:boros-aggro' }];
  assert.equal(holdOneDeckLessons({ op: 'establish', standing: 'supported', reason: 'r' }, two).op.standing, 'supported');
  const rated = [...one, { ref: 'score:abc', authority: 'human_rating', deck: 'workshop:elves' }];
  assert.equal(holdOneDeckLessons({ op: 'establish', standing: 'supported', reason: 'r' }, rated).op.standing, 'supported');
  // Reinforcing a hypothesis from the same deck doesn't promote it; from a second deck it may.
  const target = { standing: 'hypothesis', evidence_refs: one };
  assert.equal(holdOneDeckLessons({ op: 'reinforce', reason: 'r' }, [{ ref: 'decision:g3:1', authority: 'authoritative_record', deck: 'workshop:elves' }], target).op.promote, false);
  assert.equal(holdOneDeckLessons({ op: 'reinforce', reason: 'r' }, [{ ref: 'decision:g3:1', authority: 'authoritative_record', deck: 'stock:mono-red' }], target).op.promote, undefined);
  // Evidence without decks (games from before M-17) keeps the old rule.
  assert.equal(holdOneDeckLessons({ op: 'establish', standing: 'supported', reason: 'r' }, [{ ref: 'exchange:1:record:2', authority: 'authoritative_record' }]).op.standing, 'supported');
});

test('a recorded decision keeps the situation it was made in', () => {
  const row = { n: 40, turn: 7, action_type: 'GAME_SELECT', message: 'Select attackers', context: attackBoard.context, visible_state: { board: attackBoard.board, stack: [] } };
  assert.deepEqual(recordedSituation(row), { decision_type: 'declare_attackers', turn: 7, tags: ['mid_game', 'opponent_low_life', 'ahead_on_board', 'wide_board', 'opponent_open'] });
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-knowledge-situated-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

/** A finished Commander game on disk. */
function writeWorkshopGame(games, id, { runMode = 'autonomous', deckId = 'workshop:elves' } = {}) {
  const folder = path.join(games, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ deck: 'Elven Empire (BG)', opponent_deck: 'Elven Empire (BG)', opponent: 'cpu', mode: 'knowledge', run_mode: runMode,
    workshop: { id: deckId.replace('workshop:', ''), deck_id: deckId, version: 'stock' } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ winner: 'steve', end_reason: 'player_dead' }));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), line([{ history: 'Turn 7 (Steve):\n - Steve attacks with five elves' }]));
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), line([
    { n: 40, turn: 7, decided_by: 'steve', action_type: 'GAME_SELECT', message: 'Select attackers', context: attackBoard.context,
      visible_state: { board: attackBoard.board, stack: [] }, choices: [{ id: 'a1', name: 'Elf e1' }],
      attempts: [{ result: 'ok', move: { args: { attackers: 'a1' } }, parsed: { why: 'They have no blockers; swing.' } }] },
  ]));
  return folder;
}

test('reviewed Commander memories teach shared knowledge with deck and situation; transcripts, brews and benchmarks never do', async (t) => {
  const root = workspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  t.after(() => { memory.getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
  memory.initMemoryStore();
  const consolidation = await load('consolidation');
  const deckMemory = await load('deck-memory');
  const { gameConversation } = await load('magic/file-game');
  const games = path.join(root, 'data', 'magic', 'games');
  const practice = '2026-12-15_03-33-17_knowledge';
  const bench = '2026-12-15_05-00-00_knowledge';
  const folder = writeWorkshopGame(games, practice);
  writeWorkshopGame(games, bench, { runMode: 'benchmark' });

  // Verify new archives, then emulate an old row to exercise decision recovery as well.
  const filed = deckMemory.fileGameExchange({ gameId: practice, deckId: 'workshop:elves', deckName: 'Elven Empire (BG)', turns: gameConversation(folder).turns });
  const brew = deckMemory.fileWorkshopBrewExchange
    ? null
    : memory.getDb().prepare(`INSERT INTO training_exchanges (session_id, source_turn_ids, activity_refs_json, turns_json, created_at, deck_id, memory_branch, source_key)
        VALUES ('workshop_brew:x', '[]', '[]', ?, '2026-12-15', 'workshop:elves', 'main', 'workshop_brew:workshop:elves:main:abc')`).run(JSON.stringify([{ role: 'user', content: 'Lathril wants elves; keep the curve low.' }]));
  const d = memory.getDb();
  const archived = JSON.parse(d.prepare('SELECT turns_json FROM training_exchanges WHERE id = ?').get(filed.exchangeId).turns_json);
  const mine = archived.find((x) => x.role === 'assistant' && x.content.includes('swing'));
  assert.deepEqual(mine.decisions, [40], 'new game archives retain decision provenance');
  assert.equal(mine.kind, 'in_game');
  delete mine.decisions;
  delete mine.kind;
  d.prepare('UPDATE training_exchanges SET turns_json = ? WHERE id = ?').run(JSON.stringify(archived), filed.exchangeId);
  // Its name says how it went: filed before names did ("Match · …"), the list reads the result from the game folder.
  assert.equal(gameConversation(folder).title, '🏆 Won vs Elven Empire (BG) · autonomous');
  const { listMemoryExchanges } = await load('memory-extraction');
  assert.equal(listMemoryExchanges({ deckId: 'workshop:elves' }).exchanges.find((x) => x.id === filed.exchangeId).name, '🏆 Won vs Elven Empire (BG) · autonomous');
  const fact = memory.admitFact({ key: 'elves_swing_open', fact: 'With Elven Empire, swing with the swarm when the Mage has no blockers.', category: 'tactics',
    sourceTurnIds: [mine.id], deckId: 'workshop:elves', memoryBranch: 'main' });

  const evidence = await load('magic/evidence');
  assert.deepEqual(evidence.decisionRefsForMemory(fact.id), [{ game: practice, n: 40 }], 'a Commander game\'s memory traces to its decision');

  const exchanges = [filed.exchangeId, ...(brew ? [Number(brew.lastInsertRowid)] : [])];
  const items = consolidation.gatherKnowledgeEvidence(d, { exchanges, memories: [fact.id] });
  const rec = items.find((e) => e.ref === `decision:${practice}:40`);
  assert.equal(rec.deck, 'workshop:elves');
  assert.deepEqual(rec.situation, { decision_type: 'declare_attackers', turn: 7, tags: ['mid_game', 'opponent_low_life', 'ahead_on_board', 'wide_board', 'opponent_open'] });
  assert.equal(items.find((e) => e.ref === `memory:${fact.id}`).deck, 'workshop:elves');
  // Transcripts were read once, to make memories; learning never reads them again (Brad, 2026-12-15).
  assert.ok(!items.some((e) => e.ref.startsWith('exchange:')), 'no transcript turns');
  assert.ok(!items.some((e) => e.summary.includes('keep the curve low')), 'a brew conversation stays deck memory');

  // A benchmark game's decision, even rated by Brad, never teaches.
  fs.writeFileSync(path.join(root, 'data', 'magic', 'scores.jsonl'), line([{ id: 'bbbbbbbb-2222', game: bench, n: 40, score: 4, label: 'Best' }]));
  const later = consolidation.gatherKnowledgeEvidence(d, { exchanges: [], memories: [] });
  assert.ok(!later.some((e) => e.ref.includes(bench)), 'benchmark arms stay frozen');
});

test('a principle\'s evidence keeps its deck and situation, and one deck\'s "supported" lands as a hypothesis', async (t) => {
  const root = workspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  t.after(() => { memory.getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
  const db = memory.initMemoryStore();
  (await load('knowledge-domains/mtg')).ensureMtgDomain({ db });
  const { proposeKnowledgeOps } = await load('knowledge-admission');
  const { splitKnowledgeOps } = await load('knowledge-proposals');
  const situation = { decision_type: 'declare_attackers', turn: 7, tags: ['ahead_on_board'] };
  const evidence = [
    { ref: 'decision:g1:40', authority: 'authoritative_record', summary: 'Swung into an open board and won.', deck: 'workshop:elves', situation },
    { ref: 'memory:9', authority: 'steve_interpretation', summary: 'With Elven Empire, swing when they have no blockers.', deck: 'workshop:elves' },
  ];
  let seenPrompt = '';
  const callModel = async ({ messages }) => {
    seenPrompt = messages.map((m) => m.content).join('\n');
    return { content: JSON.stringify({ ops: [{ op: 'establish', buckets: ['aggro'], topic: 'racing', title: 'Press an open board',
      principle: 'Attack when the opponent has no blockers.', conditions: 'when you are ahead on board', standing: 'supported',
      reason: 'won by it', evidence_refs: ['decision:g1:40', 'memory:9'] }] }) };
  };
  const out = await proposeKnowledgeOps({ domain: 'mtg', evidence, callModel, db });
  assert.match(seenPrompt, /deck=workshop:elves \[at declare_attackers, turn 7: ahead_on_board\]/u, 'the model sees deck and situation');
  assert.match(seenPrompt, /Three layers stay separate/u);
  assert.match(seenPrompt, /Casualties of War/u);
  const { attach, propose: [made] } = splitKnowledgeOps(out.ops, new Map());
  assert.deepEqual(attach, []);
  assert.equal(made.op, 'establish', 'a new principle waits for Brad');
  assert.equal(made.standing, 'hypothesis', 'one deck alone can\'t make it supported');
  assert.equal(out.held.length, 1);
  assert.deepEqual(made.evidence_refs.map((r) => [r.ref, r.deck, r.situation?.decision_type ?? null]),
    [['decision:g1:40', 'workshop:elves', 'declare_attackers'], ['memory:9', 'workshop:elves', null]]);
});

test('a recalled deck memory that is an example of a recalled principle is shown under it, keeping its id', async (t) => {
  const root = workspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { createGameRecord } = await load('magic/record');
  const { playGame } = await load('magic/play');
  const dataDir = path.join(root, 'data');
  let moves = 0;
  const prompts = [];
  const situatedSeen = [];
  const state = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
    context: 'T1 Precombat Main (Steve)', choices: [{ id: 'p1', name: 'Forest', action: 'land' }], board: [] };
  const record = createGameRecord({ mode: 'knowledge', deck: 'Elven Empire' }, { dir: dataDir });
  const res = await playGame({
    bridge: { async call(name) {
      if (name === 'pass_priority') return moves ? { game_over: true } : state;
      if (name === 'choose_action') { moves++; return { game_over: true }; }
      if (name === 'get_game_history') return { history: 'Steve played Forest', event_count: 1, cursor: 1 };
      if (name === 'get_game_log') return { log: 'Steve won', cursor: 1 };
      return {};
    } },
    callModel: async ({ messages }) => { prompts.push(messages.at(-1).content); return { content: '{"choice":"p1","why":"land drop"}' }; },
    record, mode: 'knowledge', context: { decisionMemories: 4 },
    recall: async () => ({ memories: [{ id: 7, key: 'lands', fact: 'Elven Empire wants a land every turn.', category: 'tactics' }, { id: 8, key: 'other', fact: 'Keep Lathril safe.', category: 'tactics' }],
      details: [{ id: 7, bucket: 'topic', score: 3 }, { id: 8, bucket: 'topic', score: 2 }] }),
    recallKnowledge: async ({ situated }) => {
      situatedSeen.push(situated);
      const n = { id: 'k_lands', revision: 2, title: 'Make every land drop', principle: 'Play a land each turn early.', standing: 'hypothesis', conditions: '', exceptions: [], evidence_refs: [],
        instances: [{ id: 7, deck: 'workshop:elves' }], decks: ['workshop:elves'] };
      return { nodes: [n], rendered: 'Domain knowledge you have learned:\n- [HYPOTHESIS · r2] Make every land drop: Play a land each turn early.', details: [{ id: 'k_lands', rank: 1 }] };
    },
  });
  assert.equal(res.winner, 'steve');
  assert.ok(situatedSeen.length && situatedSeen.every((s) => s?.decisionType), 'knowledge recall gets the situated context');
  const decision = prompts.find((p) => p.includes('=== LEGAL CHOICES'));
  assert.match(decision, /Make every land drop: Play a land each turn early\.\n {2}Your example with this deck: \[m7\] /u);
  const lessons = /=== RECALLED LESSONS ===\n([\s\S]*?)\n\n/u.exec(decision)?.[1] ?? '';
  assert.ok(!lessons.includes('[m7]'), 'not repeated as separate advice');
  assert.ok(lessons.includes('[m8]'), 'unrelated memories stay where they were');
  const rows = fs.readFileSync(path.join(record.folder, 'decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const row = rows.find((r) => r.knowledge_recall);
  assert.deepEqual(row.knowledge_recall.absorbed, [{ memory: 7, node: 'k_lands' }]);
  assert.deepEqual(row.recall.shown, [7, 8], 'both still count as shown, so citing m7 is valid');
  assert.match(row.recall.selected.find((s) => s.id === 7).reason, /example under principle k_lands/u);
});

test('scoped three-lane knowledge recall preserves board reality, weights planner scopes, and activates revision lane', async () => {
  const { buildSituatedContext } = await import('../server/magic/play.mjs');
  const { applyOps, createLedger } = await import('../server/magic/plans.mjs');

  const board = [
    {
      is_you: true, name: 'Steve', life: 12,
      hand: [{ id: 'p3', name: 'Tower Defense', mana_cost: '{1}{G}' }],
      battlefield: [{ id: 'p10', name: 'Elvish Mystic', power: 1, toughness: 1, tapped: false }],
    },
    {
      is_you: false, name: 'Mage', life: 35,
      battlefield: [{ id: 'p50', name: 'Dragon', power: 14, toughness: 6, tapped: false }],
    },
  ];
  let ledger = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Aggressive elf swarm racing' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Deploy four creatures', criteria: [{ kind: 'control', type: 'creature', count: 4 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Ramp and deploy bodies' },
    { op: 'establish', type: 'policy', text: 'Reserve Tower Defense for blockers', kind: 'hold', release: { mana: 20 }, cards: ['p3'], scope: { decisions: ['declare_blockers'] }, when: ['behind_on_board'] },
  ], { turn: 5, board }).ledger;

  const p = { action_type: 'GAME_SELECT', context: 'T5 Declare Blockers (Steve)', message: 'Select blockers', board, choices: [{ id: 'p10', name: 'Elvish Mystic', choice_type: 'blocker' }] };
  const ctx = buildSituatedContext(p, { ledger, kind: 'decision', triggerReason: 'material_state_change' });
  assert.ok(ctx.plannerScopes.strategy.length === 1);
  assert.ok(ctx.plannerScopes.policy.length === 1);
  assert.equal(ctx.triggerReason, 'material_state_change');

  const scopedLib = [
    node('k_board', { buckets: ['fundamentals'], topic: 'blocking', title: 'Chump block lethal attackers',
      principle: 'Assign blockers when opposing power threatens lethal damage.', conditions: 'Applies when behind on board.', standing: 'supported', revision: 4 }),
    node('k_intent_policy', { buckets: ['fundamentals'], topic: 'resource_conservation', title: 'Hold combat tricks for blocker math',
      principle: 'Reserve Tower Defense and combat tricks until blockers are declared.', conditions: '', standing: 'supported', revision: 3 }),
    node('k_revision', { buckets: ['control'], topic: 'tempo', title: 'Pivot to stabilization under lethal threat',
      principle: 'Abandon pure racing when opposing lethal threat requires defense.', conditions: 'Applies when behind on board.', standing: 'contested', revision: 2 }),
    node('k_swarm', { buckets: ['aggro'], topic: 'racing', title: 'Swarm racing pressure',
      principle: 'Push aggressive elf swarm damage.', conditions: 'Applies when ahead on board.', standing: 'supported', revision: 1 }),
  ];

  const situated = {
    ...knowledgeSituation(p, ctx),
  };
  assert.ok(situated.plannerScopes?.policy?.length === 1, 'knowledgeSituation preserves plannerScopes');
  assert.equal(situated.triggerReason, 'material_state_change', 'knowledgeSituation preserves triggerReason');
  const found = recallKnowledge({ domain: 'mtg', situation: 'Select blockers against Dragon', cards: [], limit: 4, situated }, { library: scopedLib });

  assert.ok(found.lanes.board.includes('k_board'), 'board lane reserves slot for board reality despite aggro strategy');
  assert.ok(found.lanes.revision.includes('k_revision'), 'revision lane activates on material_state_change');
  const policyDetail = found.details.find((d) => d.id === 'k_intent_policy');
  assert.ok(policyDetail, 'policy-scoped knowledge retrieved');
  assert.equal(policyDetail.matched_scope, 'policy');
  assert.ok(policyDetail.scope_contribution > 0);
  assert.equal(policyDetail.revision, 3);
});

test('Modern format gates out Commander-only principles while preserving universal MTG principles', () => {
  const modLib = [
    node('k_cmd_tax', { buckets: ['fundamentals'], topic: 'mana_curve', title: 'Account for commander tax',
      principle: 'Plan mana for commander tax on recast from the command zone.', conditions: 'Applies when ahead on board.', standing: 'supported', revision: 1 }),
    node('k_burn', { buckets: ['aggro'], topic: 'racing', title: 'Count lethal burn',
      principle: 'Point burn spells at the opponent when ahead on board.', conditions: 'Applies when ahead on board.', standing: 'supported', revision: 1 }),
  ];
  const situated = {
    ...knowledgeSituation(attackBoard, { decisionType: 'declare_attackers', activeStrategy: 'Burn them out fast', format: 'modern' }),
  };
  const found = recallKnowledge({ domain: 'mtg', situation: 'Attack for lethal', cards: [], limit: 4, situated }, { library: modLib });
  assert.deepEqual(found.nodes.map(n => n.id), ['k_burn']);
  assert.equal(found.filtered_out.find(f => f.id === 'k_cmd_tax')?.reason, 'commander_only_principle');
});
