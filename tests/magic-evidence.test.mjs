// "Unify the evidence, not the interpretation" (Brad, 2026-12-13): the decision record is the evidence, memories are
// its index, bedtime reads the records, and a rating enriches its decision's record instead of making a memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { gameConversation, RATING_PREFIX } from '../server/magic/file-game.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GAME = '2026-12-13_23-39-42_knowledge';
const line = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** A finished game on disk: two decisions on turn 5 (one rated), Brad's word at #57, the board in the prompt. */
function writeGame(games, { scores = [] } = {}) {
  const folder = path.join(games, GAME);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ deck: 'green-stompy', opponent_deck: 'mono-black', opponent: 'XMage AI', mode: 'knowledge' }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ winner: 'opponent', end_reason: 'player_dead' }));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), line([{ history: 'Turn 5 (Steve):\n - Steve attacks with Scythe Leopard and Civic Wayfinder' }]));
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), line([
    { n: 54, turn: 5, decided_by: 'steve', message: 'Play spells and abilities', choices: [{ id: 'p9', name: 'Forest' }],
      attempts: [{ result: 'ok', move: { args: { choice: 'p9' } }, parsed: { why: 'Land first.' } }] },
    { n: 57, turn: 5, decided_by: 'steve', message: 'Select attackers', prompt: '=== DECISION ===\nSelect attackers\n\n=== BOARD ===\nMage: Squelching Leeches 4/4\nSteve: Scythe Leopard 2/2, Civic Wayfinder 2/2\n\n=== LEGAL CHOICES ===\n...',
      choices: [{ id: 'a1', name: 'Scythe Leopard' }, { id: 'a2', name: 'Civic Wayfinder' }],
      attempts: [{ result: 'ok', move: { args: { attackers: 'a1,a2' } }, parsed: { why: 'Both attack; it trades up.' } }] },
  ]));
  fs.writeFileSync(path.join(folder, 'coach.jsonl'), line([{ turn: 5, decision_n: 57, who: 'brad', text: 'he has a 4/4. you have two 2/2s' }]));
  fs.writeFileSync(path.join(path.dirname(games), 'scores.jsonl'), scores.length ? line(scores) : '');
  return folder;
}

const blunder = { id: 'aaaaaaaa-1111', at: '2026-12-13T23:47:34Z', game: GAME, n: 57, score: 0, label: 'Blunder', tags: ['bad_attack'], better_play: 'hold back and block' };

test('a filed game numbers every decision, says which decisions each turn covers, and carries Brad\'s ratings as coaching', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-evidence-games-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = writeGame(path.join(root, 'games'), { scores: [blunder] });
  const { turns } = gameConversation(folder);
  const table = turns.find((x) => x.kind === 'table');
  assert.match(table.content, /1\. #54 Play spells and abilities -> chose Forest\n2\. #57 Select attackers -> attacked with Scythe Leopard, Civic Wayfinder/u);
  assert.deepEqual(table.decisions, [54, 57]);
  const mine = turns.find((x) => x.kind === 'in_game');
  assert.match(mine.content, /^1\. \(#54\) Land first\.\n2\. \(#57\) Both attack; it trades up\.$/u);
  assert.deepEqual(mine.decisions, [54, 57]);
  const said = turns.find((x) => x.kind === 'coach' && x.content.includes('4/4'));
  assert.deepEqual(said.decisions, [57], 'table talk keeps the decision it was said at');
  const rating = turns.find((x) => x.content.startsWith(RATING_PREFIX));
  assert.equal(rating.kind, 'coach', 'a rating is Brad\'s coaching');
  assert.deepEqual(rating.decisions, [57]);
  assert.equal(rating.content, `${RATING_PREFIX} move #57 (Select attackers -> attacked with Scythe Leopard, Civic Wayfinder): 0/4, Blunder. Tags: bad_attack. Better play: hold back and block.`);
  assert.ok(turns.indexOf(rating) > turns.indexOf(said), 'after the turn it rates');
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-magic-evidence-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

test('a kept hand is grounded in the seat view, not the mulligan offer', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-keep-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = writeGame(path.join(root, 'games'));
  fs.appendFileSync(path.join(folder, 'decisions.jsonl'), line([{
    n: 12, turn: 1, decided_by: 'steve', message: 'Mulligan down to 3 cards?',
    visible_state: { board: [{ name: 'Steve', is_you: true, hand_size: 4 }] },
    attempts: [{ result: 'ok', move: { args: { choice: 'no' } } }],
  }]));
  const ending = gameConversation(folder).turns.find(turn => turn.kind === 'result');
  assert.match(ending.content, /Recorded opening keep: 4 cards \(decision #12\)/u);
});

test('memories index decision records; bedtime reads the records with Brad\'s ratings, and a later rating enriches the record', async (t) => {
  const root = workspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  t.after(() => { memory.getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
  memory.initMemoryStore();
  const evidence = await load('magic/evidence');
  const consolidation = await load('consolidation');
  const debrief = await load('magic/debrief');
  const games = path.join(root, 'data', 'magic', 'games');
  const folder = writeGame(games);   // no ratings yet: the game is filed first

  // File the game the way the server does; the postgame turn is faked.
  const runTurn = async ({ message, sessionId }) => {
    const userTurn = memory.appendStmTurn({ sessionId, role: 'user', content: message });
    const assistantTurn = memory.appendStmTurn({ sessionId, role: 'assistant', content: 'I pushed too hard on turn 5.' });
    return { ok: true, userTurn, assistantTurn, response: 'I pushed too hard on turn 5.' };
  };
  const filed = await debrief.debriefGame(folder, { runTurn });
  const turns = JSON.parse(memory.getDb().prepare('SELECT turns_json FROM training_exchanges WHERE id = ?').get(filed.archiveId).turns_json);
  const inGame = turns.find((x) => x.kind === 'in_game');
  assert.deepEqual(inGame.decisions, [54, 57], 'the saved turns keep their decisions');

  // A memory quoting his reason at #57 indexes #57 only; one citing the whole turn indexes both.
  const reflection = memory.admitFact({ key: 'steve_trades_up', fact: 'Steve thinks attacking two 2/2s into a 4/4 trades up.', category: 'reflection', sourceTurnIds: [inGame.id] });
  const proposal = memory.getDb().prepare(`INSERT INTO memory_proposals (proposed_key, fact, created_at) VALUES ('steve_trades_up', 'x', '2026-12-13')`).run();
  memory.getDb().prepare(`INSERT INTO memory_evidence (proposal_id, memory_id, turn_id, quote, quote_start, turn_at, activity_id)
    VALUES (?, ?, ?, 'Both attack; it trades up.', 0, '2026-12-13', 'magic_match')`).run(proposal.lastInsertRowid, reflection.id, inGame.id);
  const broad = memory.admitFact({ key: 'steve_turn_five', fact: 'Steve played a land and attacked on turn 5.', category: 'experience', sourceTurnIds: [inGame.id] });
  assert.deepEqual(evidence.decisionRefsForMemory(reflection.id), [{ game: GAME, n: 57 }]);
  assert.deepEqual(evidence.decisionRefsForMemory(broad.id), [{ game: GAME, n: 54 }, { game: GAME, n: 57 }]);
  // A lesson from talking a decision through indexes that decision.
  const review = memory.appendStmTurn({ sessionId: `magic-review:${GAME}:57`, role: 'user', content: 'why attack?' });
  const taught = memory.admitFact({ key: 'brad_blocks', fact: 'Brad advised Steve to keep blockers home against a bigger creature.', category: 'instruction', sourceTurnIds: [review.id] });
  assert.deepEqual(evidence.decisionRefsForMemory(taught.id), [{ game: GAME, n: 57 }]);

  // Bedtime: each memory brings its decision record, read from the game folder.
  const d = memory.getDb();
  const night = consolidation.gatherKnowledgeEvidence(d, { exchanges: [], memories: [reflection.id] });
  const mem = night.find((e) => e.ref === `memory:${reflection.id}`);
  assert.match(mem.summary, /\(indexes decision #57 of 2026-12-13_23-39-42_knowledge\)$/u);
  const rec = night.find((e) => e.ref === `decision:${GAME}:57`);
  assert.equal(rec.authority, 'authoritative_record');
  assert.match(rec.summary, /^Decision #57 of game .*; green-stompy vs mono-black; Steve lost the game\)\.\nAsked: Select attackers\nLegal choices: Scythe Leopard; Civic Wayfinder\nMove: attacked with Scythe Leopard, Civic Wayfinder \(Steve chose it\)\.\nHis reason then: "Both attack; it trades up\."/u);
  assert.match(rec.summary, /Indexed by memory (#\d+, ){2}#\d+\.\nBoard then:\nMage: Squelching Leeches 4\/4/u, 'the record shows the board, whatever the memory says');

  // Brad rates #57 after extraction: no new memory; the record comes back, enriched, beside the rating.
  const before = d.prepare('SELECT count(*) AS n FROM ltm_facts').get().n;
  fs.writeFileSync(path.join(root, 'data', 'magic', 'scores.jsonl'), line([blunder]));
  const later = consolidation.gatherKnowledgeEvidence(d, { exchanges: [], memories: [] });
  assert.equal(d.prepare('SELECT count(*) AS n FROM ltm_facts').get().n, before, 'a rating makes no memory');
  const enriched = later.find((e) => e.ref === `decision:${GAME}:57@aaaaaaaa`);
  assert.ok(enriched, 'a new rating brings the record back under a new ref');
  assert.match(enriched.summary, /Brad rated it 0\/4 \(Blunder\) \[bad_attack\]; better: hold back and block\./u);
  const score = later.find((e) => e.ref === 'score:aaaaaaaa-1111');
  assert.equal(score.stance, 'contradictory');
  assert.match(score.summary, /^Brad rated decision #57 of game .* \(attacked with Scythe Leopard, Civic Wayfinder\) 0\/4, Blunder \[bad_attack\]\. Better: hold back and block$/u);

  // Recall shows the rating on the memory it reaches.
  const lessons = await load('magic/lessons');
  assert.equal(lessons.lessonLine({ fact: 'Steve thinks attacking two 2/2s into a 4/4 trades up.', category: 'reflection', ratings: [blunder] }),
    '- You thought after a game: Steve thinks attacking two 2/2s into a 4/4 trades up. (Brad rated the move it came from 0/4, Blunder)');
});

test('a quote on a numbered line names its decision; otherwise the turn\'s decisions stand', async () => {
  const { refsInTurn } = await import('../server/magic/evidence.mjs');
  const turn = { content: 'My moves:\n1. (#54) Land first.\n2. (#57) Both attack; it trades up.', decisions: [54, 57] };
  assert.deepEqual(refsInTurn(turn, 'both attack;  it trades UP'), [57]);
  assert.deepEqual(refsInTurn(turn, 'My moves'), [54, 57]);
  assert.deepEqual(refsInTurn(turn), [54, 57]);
});
