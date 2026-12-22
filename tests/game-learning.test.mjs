// One lifecycle for every finished game (Brad, 2026-12-22): the commit gate, the runner, the admission boundary for
// domain knowledge, sleep's rules for reviewed lessons, and the whole path on a synthetic game. Sandboxes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { commitOnce, planAndCommit } from '../server/commit-gate.mjs';
import { STAGES, createLearner, readLearning } from '../server/magic/learn.mjs';
import { lessonWording } from '../server/magic/lesson-grounding.mjs';
import { checkSleepPlan } from '../server/memory-sleep.mjs';
import { splitKnowledgeOps } from '../server/knowledge-proposals.mjs';

test('a commit applies once per job key, and a stale plan rolls back and is planned again', async () => {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)');
  const add = text => tx => Number(tx.prepare('INSERT INTO notes (text) VALUES (?)').run(text).lastInsertRowid);
  assert.deepEqual(commitOnce(d, { jobKey: 'j1', kind: 't', apply: add('a') }), { replayed: false, result: 1 });
  assert.deepEqual(commitOnce(d, { jobKey: 'j1', kind: 't', apply: add('a') }), { replayed: true, result: 1 }, 'a retried job commits once');
  assert.throws(() => commitOnce(d, { jobKey: 'j2', kind: 't', apply: tx => { add('b')(tx); throw new Error('crash mid-apply'); } }), /crash/u);
  assert.equal(d.prepare('SELECT count(*) AS n FROM notes').get().n, 1, 'a crash leaves neither the write nor the job record');
  assert.equal(d.prepare("SELECT count(*) AS n FROM committed_jobs WHERE job_key = 'j2'").get().n, 0);
  let plans = 0;
  const out = await planAndCommit(d, { jobKey: 'j3', kind: 't', plan: async () => {
    plans += 1;
    const seen = d.prepare('SELECT count(*) AS n FROM notes').get().n;
    if (plans === 1) d.prepare("INSERT INTO notes (text) VALUES ('someone else')").run();
    return { check: tx => (tx.prepare('SELECT count(*) AS n FROM notes').get().n === seen ? null : 'notes changed'), apply: add('c') };
  } });
  assert.equal(plans, 2, 'the first plan went stale and was made again');
  assert.equal(out.replayed, false);
  assert.deepEqual(d.prepare('SELECT text FROM notes ORDER BY id').all().map(r => r.text), ['a', 'someone else', 'c']);
});

test('the runner skips what is done, stops at a failure and resumes there, waits at review, and reprocesses on purpose', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = '2026-12-22_09-00-00_knowledge';
  fs.mkdirSync(path.join(root, id));
  fs.writeFileSync(path.join(root, id, 'meta.json'), '{}');
  const calls = [];
  let failReflection = true;
  let pending = 2;
  const stages = Object.fromEntries(STAGES.map(stage => [stage, async ({ state }) => {
    calls.push(stage);
    if (stage === 'filed') return { exchangeId: 40 + state.revision };
    if (stage === 'reflected' && failReflection) throw new Error('2 of 8 reflections failed');
    if (stage === 'reviewed' && pending) return { waiting: `${pending} lessons to review` };
    return {};
  }]));
  const learner = createLearner({ gamesDir: () => root, stages, versions: { moments: 2 } });
  let status = await learner.learn(id);
  assert.equal(status.status, 'failed');
  assert.deepEqual(status.failed, { stage: 'reflected', error: '2 of 8 reflections failed', at: status.failed.at });
  failReflection = false;
  status = await learner.learn(id);
  assert.deepEqual(calls, ['filed', 'moments', 'reflected', 'reflected', 'extracted', 'reviewed'], 'it resumed at the failed stage');
  assert.equal(status.status, 'waiting');
  assert.equal(status.label, '2 lessons to review');
  pending = 0;
  status = await learner.learn(id);
  assert.equal(status.status, 'done');
  calls.length = 0;
  assert.equal((await learner.learn(id)).status, 'done');
  assert.deepEqual(calls, [], 'Learn twice does nothing new');
  const [a, b] = [learner.learn(id), learner.learn(id)];
  assert.equal(a, b, 'a second Learn while one runs joins it');
  await a;
  status = await learner.reprocess(id, 'reflected');
  assert.deepEqual(calls, ['filed', 'reflected', 'extracted', 'reviewed', 'integrated', 'generalized'], 'a refiling stage files a new revision');
  const state = readLearning(path.join(root, id));
  assert.equal(state.revision, 2);
  assert.equal(state.stages.filed.exchangeId, 42);
  assert.equal(state.history.length, 1);
  assert.equal(state.stages.moments.version, 2);
});

test('a lesson is a plain rule: no speaker, no Steve, no turn or decision numbers', () => {
  assert.equal(lessonWording('When a seat is at or below the damage on board and has no untapped blockers, attack that seat.'), null);
  assert.match(lessonWording('I should attack when my board is bigger.'), /plain rule/u);
  assert.match(lessonWording('Steve believes Slaughter the Strong is a wipe.'), /without naming Steve/u);
  assert.match(lessonWording('Attack on turn 7.'), /citation/u);
  assert.match(lessonWording('At #232 cast Ballista for 6.'), /citation/u);
  assert.equal(lessonWording('Read "my best blocker" on the card.'), null, 'quoted text is the card speaking');
});

test('evidence attaches on its own; every change to what Steve believes is proposed instead', () => {
  const hypothesis = { id: 'k1', standing: 'hypothesis', title: 'Race when ahead' };
  const supported = { id: 'k2', standing: 'supported', title: 'Hold removal' };
  const byId = new Map([[hypothesis.id, hypothesis], [supported.id, supported]]);
  const refs = [{ ref: 'memory:3', authority: 'steve_interpretation' }];
  const { attach, propose } = splitKnowledgeOps([
    { op: 'reinforce', node_id: 'k1', reason: 'again', evidence_refs: refs },
    { op: 'reinforce', node_id: 'k2', reason: 'again', evidence_refs: refs },
    { op: 'add_exception', node_id: 'k2', exception: 'not against a wipe', reason: 'r', evidence_refs: refs },
    { op: 'contest', node_id: 'k2', reason: 'r', evidence_refs: refs },
    { op: 'establish', topic: 't', title: 'New', principle: 'p', standing: 'supported', reason: 'r', evidence_refs: refs },
    { op: 'refine', node_id: 'k1', principle: 'p2', reason: 'r', evidence_refs: refs },
  ], byId);
  assert.deepEqual(attach.map(op => [op.op, op.node_id, op.stance]), [['attach', 'k1', 'supporting'], ['attach', 'k2', 'supporting'],
    ['attach', 'k2', 'contradictory'], ['attach', 'k2', 'contradictory']]);
  assert.deepEqual(propose.map(op => op.op), ['promote', 'add_exception', 'contest', 'establish', 'refine'], 'a held promotion is not proposed; a supported one needs none');
  assert.equal(propose.find(op => op.op === 'establish').standing, 'hypothesis', 'a new principle is born a hypothesis');
});

test('sleep never rewords, corrects or rests a reviewed lesson, and merges lessons only within one deck and evidence status', () => {
  const lesson = (id, extra = {}) => ({ id, about: 'steve', fact: `lesson ${id}`, quotes: [], links: 0, mood: null, lesson: true, deck: 'workshop:abzan', branch: 'main', status: 'untested_hypothesis', ...extra });
  const library = { memories: [lesson(1), lesson(2), lesson(3, { deck: 'workshop:tron' }), lesson(4, { status: 'supported_by_play' }), lesson(5),
    { id: 6, about: 'steve', fact: 'a chat memory', quotes: [], links: 0, mood: null, lesson: false }], links: [], turns: [], recentIds: new Set(), originalIds: new Map(),
  dismissedPairs: new Set(), pendingPairs: new Map() };
  const { accepted, refused } = checkSleepPlan({
    merges: [{ ids: [1, 2], fact: 'one lesson', reason: 'same' }, { ids: [1, 3], fact: 'x', reason: 'r' }, { ids: [5, 4], fact: 'x', reason: 'r' }, { ids: [5, 6], fact: 'x', reason: 'r' }],
    rewords: [{ id: 5, fact: 'short', reason: 'r' }], retires: [{ id: 5, reason: 'r' }], corrections: [{ id: 5, fact: 'other', reason: 'r', turnId: 1, quote: 'q' }],
    links: [{ from: 4, to: 5, relation: 'contradicts', reason: 'they disagree' }],
  }, library);
  const why = refused.map(r => r.why).join('\n');
  assert.match(why, /different decks stay apart/u);
  assert.match(why, /different evidence status stay apart/u);
  assert.match(why, /merges only with other lessons/u);
  assert.equal((why.match(/changes only through review/gu) ?? []).length, 3);
  assert.deepEqual(accepted.links.map(l => l.relation), ['contradicts']);
});

// A small finished Workshop game: Steve passes his attack with EzuriMage1 at 3 and no blockers, then loses 10.
function writeGame(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const felothar = { id: 'p8', name: 'Felothar the Steadfast', power: '0', toughness: '5', rules: ['Each creature you control assigns combat damage equal to its toughness rather than its power.'] };
  const board = me => [{ name: 'Steve', is_you: true, life: me, hand_size: 1, battlefield: [felothar] }, { name: 'EzuriMage1', life: 3, hand_size: 2, battlefield: [] }];
  const rows = [
    { n: 1, turn: 12, context: 'T12 Combat/Declare Attackers (Steve)', message: 'Select attackers', decided_by: 'steve', choices: [{ id: 'p8', name: felothar.name, choice_type: 'attacker' }],
      visible_state: { board: board(20) }, attempts: [{ result: 'ok', parsed: { choice: 'no', why: 'I keep Felothar back to block.' }, move: { args: { choice: 'no' } } }] },
    { n: 2, turn: 13, context: 'T13 Precombat Main (Steve) YOUR_MAIN', message: 'Play spells and abilities', decided_by: 'steve', choices: [],
      visible_state: { board: board(10) }, attempts: [{ result: 'ok', parsed: { choice: 'no', why: 'nothing to do' }, move: { args: { choice: 'no' } } }] },
  ];
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ id: path.basename(folder), env_version: 75, deck: 'Abzan Armor (WBG)', opponent: 'cpu', opponent_deck: 'Swell the Host (GU)',
    mode: 'knowledge', workshop: { id: 'abzan', version: 1, deck_memory: { deck_id: 'workshop:abzan', branch: 'main' } } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'player_dead', winner: 'opponent',
    terminal: { final_life: { life: [{ seat: 'Steve', life: -2 }] }, ending: { events: ['Steve lost the game due life is 0 or less'] } } }));
}

test('a game goes through the whole lifecycle once: reflect, persona-free lessons, review, deck memory, knowledge proposals', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-learn-db-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  for (const f of ['sse.js', 'card-mentions.js']) fs.copyFileSync(path.resolve('public/js', f), path.join(root, 'public/js', f));
  fs.mkdirSync(path.join(root, 'data', 'cards'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'cards', 'catalog.json'), JSON.stringify({ cards: [{ name: 'Felothar the Steadfast', identity: 'WBG' }] }));
  const load = rel => import(pathToFileURL(path.join(root, 'server', rel)).href);
  const memory = await load('memory.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { createGameLearning } = await load('game-learning.mjs');
  const { listKnowledgeProposals, reviewKnowledgeProposal } = await load('knowledge-proposals.mjs');
  const { listKnowledge } = await load('knowledge.mjs');
  const { getMemoryExchange } = await load('memory-extraction.mjs');
  const { gamesDir } = await load('magic/record.mjs');
  const env = { STEVE_JOBS_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  memory.initMemoryStore();
  ensureMtgDomain();
  t.after(() => {
    memory.closeMemoryStore();
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const game = '2026-12-22_09-00-00_knowledge';
  writeGame(path.join(gamesDir(), game));
  // A brew belief the lesson writer will try to "correct": a game lesson must become its own memory instead.
  const brewBelief = memory.admitFact({ key: 'attack_the_open_seat', fact: 'Steve believes Felothar attacks a seat at or below the damage on board.', category: 'tactics',
    provenance: 'steve_self', deckId: 'workshop:abzan', memoryBranch: 'main' });
  const quote = 'Ezuri was at 3 and Felothar deals 5.';
  let steveCalls = 0;
  const callModel = async ({ messages }) => {
    steveCalls += 1;
    if (/postgame note/u.test(messages[0].content)) return { content: '{"recap":"I held back with lethal on board. Next game: count damage first."}' };
    return { content: `{"reflection":"${quote} I held back and took 10.","stance":"change","applies_when":"a seat is at or below my damage"}` };
  };
  const jobs = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { messages } = JSON.parse(options.body);
    const system = messages[0].content;
    const reply = content => Response.json({ model: 'fixture', choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }] });
    if (/You turn a Magic player/u.test(system)) {
      jobs.push('lessons');
      assert.doesNotMatch(system, /You are Steve/u, 'the lesson writer is an analyst, not Steve');
      const { turns } = JSON.parse(messages[1].content);
      const refl = turns.find(turn => turn.kind === 'reflection');
      const lesson = (key, fact) => ({ about: 'steve', key, category: 'tactics', action: 'new', reason: 'It cost the game.', fact,
        evidence: [{ turnId: refl.id, quote }], learning: { moment: refl.moments[0], when: 'a seat is at or below the damage on board', decisionEffect: 'attack that seat', reviseIf: 'a fog stops it' },
        applies: { all: ['opponent_low_life', 'feeling_lucky'], decision_types: ['declare_attackers'] } });
      return reply({ proposals: [
        { ...lesson('take_the_kill', 'When a seat is at or below the damage on board and has no untapped blockers, attack that seat.'), action: 'correction', targetId: brewBelief.id },
        lesson('first_person', 'I should attack when my board is bigger.'),
      ] });
    }
    if (/maintain Steve's domain knowledge/u.test(system)) {
      jobs.push('knowledge');
      const ref = /ref="(memory:\d+)"/u.exec(messages[1].content)[1];
      return reply({ ops: [{ op: 'establish', buckets: ['tempo'], topic: 'lethal_checks', title: 'Count lethal', principle: 'Check every seat for lethal before blocking.',
        standing: 'supported', reason: 'the game shows it', evidence_refs: [ref] }] });
    }
    jobs.push('sleep');
    return reply(/"memories"/u.test(system) ? { memories: [] } : { merges: [], rewords: [], corrections: [], retires: [], links: [], unlinks: [] });
  });

  const learning = createGameLearning({ callModel });
  let status = await learning.learn(game);
  assert.equal(status.status, 'waiting', status.failed?.error);
  assert.equal(status.label, '1 lesson to review');
  assert.deepEqual(jobs, ['lessons']);
  const state = readLearning(path.join(gamesDir(), game));
  const exchange = getMemoryExchange(state.stages.filed.exchangeId);
  assert.deepEqual(exchange.proposals.map(p => p.fact), ['When a seat is at or below the damage on board and has no untapped blockers, attack that seat.']);
  assert.match(JSON.stringify(exchange.extractionDiagnostics), /without \\"I\\", \\"my\\" or \\"we\\"/u, 'the first-person candidate was refused, with its reason');
  assert.ok(fs.existsSync(path.join(gamesDir(), game, 'workshop-recap.json')), 'his note is written from his reflections');
  const asked = steveCalls;
  assert.equal((await learning.learn(game)).status, 'waiting');
  assert.equal(steveCalls, asked, 'Learn again while waiting asks nothing');

  assert.equal(exchange.proposals[0].action, 'new', 'a game lesson offered as a correction is saved as its own memory');
  assert.match(exchange.proposals[0].rationale, new RegExp(`Offered as a correction of memory #${brewBelief.id}`, 'u'));
  assert.deepEqual(exchange.proposals[0].applicability, { all: ['opponent_low_life'], none: [], decision_types: ['declare_attackers'] }, 'unknown condition words are dropped');
  assert.equal(exchange.proposals[0].appliesText, 'when opponent low life · at declare attackers', 'review shows when it comes up');
  assert.equal(memory.reviewProposal(exchange.proposals[0].id, 'approved').ok, true);
  const admitted = memory.getDb().prepare("SELECT applicability_json FROM ltm_facts WHERE status = 'active' AND deck_id = 'workshop:abzan' AND id != ?").get(brewBelief.id);
  assert.equal(memory.getDb().prepare('SELECT status FROM ltm_facts WHERE id = ?').get(brewBelief.id).status, 'active', 'the brew belief is untouched');
  assert.deepEqual(JSON.parse(admitted.applicability_json).all, ['opponent_low_life'], 'approval keeps the conditions');
  status = await learning.learn(game);
  assert.equal(status.status, 'done', status.failed?.error);
  assert.ok(jobs.includes('sleep') && jobs.includes('knowledge'));
  assert.equal(listKnowledge({ domain: 'mtg' }).length, 0, 'no belief changed without Brad');
  const [proposal] = listKnowledgeProposals();
  assert.equal(proposal.op, 'establish');
  assert.equal(proposal.game, game);
  assert.equal(reviewKnowledgeProposal(proposal.id, 'approved').status, 'approved');
  const [node] = listKnowledge({ domain: 'mtg' });
  assert.equal(node.standing, 'hypothesis', 'approved as proposed, and still born a hypothesis');
  assert.throws(() => reviewKnowledgeProposal(proposal.id, 'rejected'), /already approved/u);

  jobs.length = 0;
  assert.equal((await learning.learn(game)).status, 'done');
  assert.deepEqual(jobs, [], 'a finished game learns nothing twice');

  status = await learning.reprocess(game, 'extracted');
  assert.equal(status.status, 'waiting', status.failed?.error);
  assert.deepEqual(jobs, ['lessons']);
  const again = getMemoryExchange(state.stages.filed.exchangeId);
  assert.deepEqual(again.proposals.map(p => p.status).sort(), ['approved', 'pending'].sort(), 'the approved lesson stays; the new run proposes again');
});
