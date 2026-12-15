// Track records for Commander games (M-14, 2026-12-15): recall's track-record score reads ratings and the record check
// (never a model's "did he follow it?"), game beliefs read as play, and the Stats view counts recall use from records.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { appliedPairs, lessonFor, lessonLine, sourceOf, trackRecordScore } from '../server/magic/lessons.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-track-records-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data/magic/games'), { recursive: true });
  return root;
}

const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

/** A finished Commander game that showed memory 7 at every decision and memory 8 at one. */
function writeGame(games, id, { runMode = 'autonomous', winner = 'steve', revision = 84 } = {}) {
  const folder = path.join(games, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ id, started_at: '2026-12-15T21:10:48.275Z', deck: 'Elven Empire (BG)', opponent_deck: 'Elven Empire (BG)',
    run_mode: runMode, workshop: { id: 'elves', deck_id: 'workshop:elves', name: 'Elven Empire (BG)', deck_memory: { mode: 'pinned', deck_id: 'workshop:elves', revision } } }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'game_over', winner, totals: { turns: 9 } }));
  const decisions = [];
  const recalls = [];
  for (let n = 1; n <= 10; n += 1) {
    decisions.push({ n, message: `Decision ${n}`, decided_by: 'steve', attempts: [{ result: 'ok', move: { args: { choice: 'a' } }, parsed: { why: 'because' } }],
      ...(n === 9 && { lessons_cited: [7] }), knowledge_recall: n <= 2 ? { nodes: [{ id: 'k_lands', title: 'Make every land drop' }] } : undefined });
    const memories = [{ id: 7, fact: 'Swing when they have no blockers.' }, ...(n === 4 ? [{ id: 8, fact: 'Keep Sol Ring hands.' }] : [])];
    recalls.push({ kind: 'decision', n, shown: memories.map(m => m.id), memories });
  }
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), jsonl(decisions));
  fs.writeFileSync(path.join(folder, 'recall.jsonl'), jsonl(recalls));
  return folder;
}

test('the track-record score reads ratings and the record check, never judged play; 0.5 when nothing is known', () => {
  assert.equal(trackRecordScore(null, []), 0.5);
  assert.equal(trackRecordScore({ status: 'unchecked' }, [4, 4]), 1, 'ratings are 0–4 scores (they were read as "rating" before)');
  assert.equal(trackRecordScore({ status: 'grounded' }, []), 0.8, 'the ledger says "grounded" (recall looked for "supported")');
  assert.equal(trackRecordScore({ status: 'contradicted' }, []), 0.15);
  assert.equal(trackRecordScore({ status: 'unchecked', followed: 3, won_when_followed: 3, lost_when_followed: 0 }, []), 0.5, 'a model\'s "followed" verdicts don\'t count (Brad: "that\'s theater")');
  assert.ok(Math.abs(trackRecordScore({ status: 'grounded' }, [0]) - 0.4) < 1e-9, 'signals mix by how much of each there is');
});

test('a belief drawn from a game reads as play, not brew', () => {
  const play = { id: 1, fact: 'Keep Sol Ring hands.', category: 'mulligan', from_play: true };
  assert.equal(sourceOf(play), 'play');
  assert.equal(sourceOf({ ...play, from_play: false }), 'brew');
  assert.equal(lessonLine({ ...play, lesson: lessonFor(play, []) }), '- From your games with this deck: Keep Sol Ring hands.');
  assert.match(lessonLine({ ...play, from_play: false }), /While brewing this deck you worked out: .*\(untested in play\)/u);
  // Old judged-play rows in the ledger never reach his prompt.
  const judged = [{ type: 'applied', memory_id: 1, game: 'g', n: 3, followed: 'yes', result: 'won' }];
  assert.equal(lessonLine({ ...play, lesson: lessonFor(play, judged) }), '- From your games with this deck: Keep Sol Ring hands.');
});

test('a long game\'s pairs are spread per memory, cited decisions first', () => {
  const recalls = []; const decisions = [];
  for (let n = 1; n <= 60; n += 1) {
    decisions.push({ n, decided_by: 'steve', message: `#${n}`, attempts: [{ result: 'ok', move: { args: {} } }], ...(n === 50 && { lessons_cited: [7] }) });
    recalls.push({ kind: 'decision', n, memories: [{ id: 7, fact: 'x' }, ...(n === 30 ? [{ id: 8, fact: 'y' }] : [])] });
  }
  const old = appliedPairs({ recalls, decisions });
  assert.equal(old.length, 30);
  assert.ok(old.every(p => p.n <= 30), 'without perMemory, the first thirty pairs are the opening');
  const spread = appliedPairs({ recalls, decisions, perMemory: 3, cap: 75 });
  const seven = spread.filter(p => p.memory_id === 7).map(p => p.n);
  assert.equal(seven.length, 3);
  assert.ok(seven.includes(50), 'the decision he cited it at is checked');
  assert.ok(Math.max(...seven) - Math.min(...seven) > 20, 'the rest are spread over the game');
  assert.deepEqual(spread.filter(p => p.memory_id === 8).map(p => p.n), [30]);
});

test('Stats counts recall use per deck from the records; benchmarks show but nothing is judged', async (t) => {
  const root = workspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  t.after(() => { memory.getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
  memory.initMemoryStore();
  const games = path.join(root, 'data/magic/games');
  const practice = '2026-12-15_21-10-48_knowledge';
  const bench = '2026-12-15_22-00-00_knowledge';
  writeGame(games, practice);
  writeGame(games, bench, { runMode: 'benchmark', winner: 'opponent' });
  const tr = await load('magic/track-records');
  assert.equal(tr.checkGame, undefined, 'there is no follow check to run');
  const memories = [{ id: 7, fact: 'Swing when they have no blockers.', category: 'tactics', from_play: true }, { id: 8, fact: 'Keep Sol Ring hands.', category: 'mulligan', from_play: true }];
  const ledger = [{ type: 'applied', memory_id: 7, game: practice, n: 3, followed: 'yes', result: 'won' }];
  const view = tr.trackRecords({ dir: games, deckId: 'workshop:elves', memories, ledger, knowledge: [{ id: 'k_lands', title: 'Make every land drop', standing: 'hypothesis' }] });
  assert.deepEqual(view.games.map(g => [g.id, g.recalls, g.cited]), [[bench, 10, 1], [practice, 10, 1]]);
  const seven = view.memories.find(m => m.id === 7);
  assert.equal(seven.injected, 20, 'ten decisions in each of two games');
  assert.equal(seven.cited, 2);
  assert.equal(seven.crowded_games, 2, 'in his prompt at every decision: crowding');
  assert.equal(seven.source, 'play');
  assert.equal(seven.followed_games, undefined);
  assert.equal(seven.score, 0.5, 'a judged "followed" in the ledger changes nothing');
  assert.equal(view.memories.find(m => m.id === 8).crowded_games, 0);
  assert.deepEqual(view.principles, [{ id: 'k_lands', title: 'Make every land drop', standing: 'hypothesis', shown: 4, games: 2 }]);
});
