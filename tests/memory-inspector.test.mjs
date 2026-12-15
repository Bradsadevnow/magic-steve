import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { memoryTally, memoryUseFrames } from '../public/js/memory-inspector.js';
import { judgeMemoryUse, listRecentGames } from '../server/magic/memory-use.mjs';

const recall = (kind, n, at, shown, selected) => ({
  kind, n, at_decision: at, turn: 2, message: kind === 'planning' ? null : 'Play spells and abilities', shown,
  memories: shown.map(id => ({ id, fact: `fact ${id}`, category: 'tactics', source: 'brew' })),
  selected: selected.map(([id, rank, score, injected]) => ({ id, rank, score, injected, fact: `fact ${id}`,
    ...(!injected && { reason: 'gameplay prompt limit' }), situatedFactors: { card: { raw: 1, weight: 1, weighted: 1 } } })),
  filtered_out: [{ id: 9, key: 'mull', reason: 'mulligan_only' }],
});

const game = {
  recalls: [
    recall('decision', 4, 4, [96, 88], [[96, 1, 4.1, true], [88, 2, 3.7, true], [70, 3, 3.1, false]]),
    recall('planning', 1, 3, [96], [[96, 1, 4.0, true]]),
  ],
  decisions: [{ n: 4, turn: 2, decided_by: 'steve', lessons_cited: [96], lessons_cited_unknown: [5],
    prompt: 'LEGAL CHOICES:\n  Forest (play land) -> "p7"', attempts: [{ result: 'ok', move: { verb: 'mtg_choose', args: { choice: 'p7' } }, parsed: { why: 'land first' } }] }],
  plans: [{ n: 1, at_decision: 3, turn: 2, applied: [{ op: 'establish', id: 'task1', text: 'cast Mystic' }], lessons_cited: [96] }],
  memory_use: [{ n: 4, memory_id: 96, followed: 'yes', reasoning: 'played the land' }, { n: 4, memory_id: 88, followed: 'no', reasoning: 'held nothing' }],
};

test('memory inspector: each prompt keeps retrieved, injected, cited and judged apart', () => {
  const frames = memoryUseFrames(game);
  assert.deepEqual(frames.map(f => f.key), ['planning:1', 'decision:4'], 'play order: the planning call came before decision 4');
  const d = frames[1];
  assert.equal(d.move, 'Forest (play land)');
  assert.equal(d.why, 'land first');
  assert.deepEqual(d.unknown, [5], 'a cited id that was not in the prompt is kept apart');
  assert.deepEqual(d.memories.map(m => [m.id, m.injected, m.referenced, m.judged?.followed ?? null]),
    [[96, true, true, 'yes'], [88, true, false, 'no'], [70, false, false, null]]);
  assert.equal(d.memories[2].reason, 'gameplay prompt limit', 'the one ranked past the cap stays inspectable');
  assert.equal(frames[0].move, 'establish task1: cast Mystic');
  assert.equal(frames[0].memories[0].judged, null, 'planning calls are not judged');

  const tally = memoryTally(frames);
  assert.deepEqual(tally.map(t => [t.id, t.retrieved, t.injected, t.referenced, t.yes, t.no, t.bestRank]),
    [[96, 2, 2, 2, 1, 0, 1], [88, 1, 1, 0, 0, 1, 2], [70, 1, 0, 0, 0, 0, 3]]);
});

test('memory inspector: the consistency reading goes to the game folder only, in batches', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-mi-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = '2026-12-15_03-10-11_knowledge';
  fs.mkdirSync(path.join(dir, id));
  fs.writeFileSync(path.join(dir, id, 'meta.json'), JSON.stringify({ workshop: { name: 'Elven Empire', deck_memory: { mode: 'pinned', revision: 54 } }, provider: 'openai', env_version: 10 }));
  fs.writeFileSync(path.join(dir, id, 'result.json'), JSON.stringify({ winner: 'opponent', totals: { turns: 10 } }));
  // 30 decisions with two memories each: 60 pairs, so three judge calls of at most 25.
  const recalls = [];
  const decisions = [];
  for (let n = 1; n <= 30; n++) {
    recalls.push({ kind: 'decision', n, memories: [{ id: 1, fact: 'a' }, { id: 2, fact: 'b' }] });
    decisions.push({ n, decided_by: 'steve', message: 'Play', attempts: [{ result: 'ok', move: { args: { choice: 'p1' } } }] });
  }
  fs.writeFileSync(path.join(dir, id, 'recall.jsonl'), recalls.map(r => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(path.join(dir, id, 'decisions.jsonl'), decisions.map(r => JSON.stringify(r)).join('\n'));
  const calls = [];
  const callModel = async ({ messages }) => {
    const count = (messages[1].content.match(/^\d+\. Lesson/gmu) || []).length;
    calls.push(count);
    return { content: JSON.stringify({ pairs: Array.from({ length: count }, (_, i) => ({ i: i + 1, reasoning: 'r', followed: i % 2 ? 'no' : 'yes' })) }) };
  };
  const res = await judgeMemoryUse({ dir, id, callModel, model: 'gpt-test', now: () => 'T' });
  assert.deepEqual(calls, [25, 25, 10]);
  assert.deepEqual(res, { pairs: 60, followed: 31, contrary: 29 }, 'each batch alternates from its own first pair');
  const rows = fs.readFileSync(path.join(dir, id, 'memory-use.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(rows[0], { at: 'T', memory_id: 1, n: 1, followed: 'yes', reasoning: 'r', model: 'gpt-test' });

  const [listed] = listRecentGames(dir);
  assert.deepEqual(listed, { id, deck: 'Elven Empire', provider: 'openai', env: 10, memory: 'rev 54', winner: 'opponent', turns: 10, recalls: true, judged: true });
  await assert.rejects(judgeMemoryUse({ dir, id: '../x', callModel }), /No such game/u);
});
