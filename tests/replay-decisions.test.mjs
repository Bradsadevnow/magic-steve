import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  conditionsFor, rerenderDecision, ledgerFromPrompt, parseArgs, quadrant, rebuildPrompt, replay, scoreMove, summarize,
} from '../tools/replay-decisions.mjs';

const RECORDED = [
  '=== COACHING ===', 'Brad: block with the Mystic.', '',
  '=== GOALS & PLANS ===', 'Goal, strategy, objectives, plans, tasks and policies:', '  goal1: Win the current game',
  '  strategy2: Go wide with elves, then swing', '',
  '=== DOMAIN KNOWLEDGE ===', '- [HYPOTHESIS · r1] Ramp early', '',
  '=== RECALLED LESSONS ===', '- an old lesson from the game', '',
  '=== DECISION ===', 'Decision: Choose one', '',
  '=== BOARD ===', 'Steve (you): life 40', '',
  '=== LEGAL CHOICES (answer with the quoted id after the arrow) ===', '"p46" → Beast Whisperer', '"p48" → Marwyn',
].join('\n');

test('a recorded prompt keeps everything but its recall and coaching, and takes new lessons where a game puts them', () => {
  const empty = rebuildPrompt(RECORDED, '');
  assert.doesNotMatch(empty, /RECALLED LESSONS|an old lesson|COACHING|Brad: block/u);
  assert.match(empty, /^=== GOALS & PLANS ===[\s\S]*=== DOMAIN KNOWLEDGE ===[\s\S]*=== DECISION ===[\s\S]*"p48" → Marwyn$/u);
  const swapped = rebuildPrompt(RECORDED, '- Marwyn turns elves into mana');
  assert.match(swapped, /Ramp early\n\n=== RECALLED LESSONS ===\n- Marwyn turns elves into mana\n\n=== DECISION ===/u);
  assert.deepEqual(ledgerFromPrompt(RECORDED).entries.map(e => [e.kind, e.versions[0].text]),
    [['goal', 'Win the current game'], ['strategy', 'Go wide with elves, then swing']]);
});

test('the condition grid skips recall styles when memory is empty, and moves score against the answer key', () => {
  const grid = conditionsFor(parseArgs([]));
  assert.equal(grid.length, 6, 'empty × 2 prompts + recorded × 2 recall × 2 prompts');
  assert.deepEqual(grid.filter(c => c.memory === 'empty').map(c => c.recall), ['-', '-']);
  const counted = conditionsFor({ memory: ['empty', 'recorded'], recall: ['situated'], prompt: ['modular'], memories: [1, 4] });
  assert.deepEqual(counted.map(c => [c.memory, c.shown ?? null]), [['empty', null], ['recorded', 1], ['recorded', 4]], 'memory counts vary only with memory on');
  assert.equal(scoreMove({ verb: 'mtg_choose', args: { choice: 'p48' } }, [{ choice: 'p48' }]), 'right');
  assert.equal(scoreMove({ verb: 'mtg_choose', args: { blockers: 'p5:p1,p6:p1' } }, [{ blockers: 'p6:p1, p5:p1' }]), 'right', 'blocks are a set');
  assert.equal(scoreMove(null, [{ choice: 'p48' }]), 'wrong', 'an illegal or unreadable reply is a wrong move');
  assert.equal(scoreMove({ args: { choice: 'p46' } }, undefined), 'unscored');
  assert.equal(quadrant(true, 'right'), 'transfer candidate');
  assert.equal(quadrant(false, 'wrong'), 'acquisition or retrieval');
  assert.equal(quadrant(null, 'right'), null);
});

test('a replay asks the recorded question under each condition and records what changed', async (t) => {
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-replay-'));
  t.after(() => fs.rmSync(games, { recursive: true, force: true }));
  const id = '2026-12-15_00-00-00_knowledge';
  fs.mkdirSync(path.join(games, id));
  fs.writeFileSync(path.join(games, id, 'meta.json'), JSON.stringify({ id, mode: 'knowledge', temperature: 0.2, max_tokens: 4096,
    workshop: { id: 'deck1', deck_id: 'workshop:deck1', version: 'stock', deck_memory: { mode: 'pinned', branch: 'main', revision: 7 } } }));
  const row = { n: 29, context: 'Round 3 (MAIN1)', action_type: 'GAME_TARGET', message: 'Select target card', response_type: 'select',
    required: true, choices: [{ id: 'p46', name: 'Beast Whisperer', target_type: 'card' }, { id: 'p48', name: 'Marwyn, the Nurturer', target_type: 'card' }],
    visible_state: { board: [{ name: 'Steve', is_you: true, hand: [{ name: 'Forest' }], battlefield: [] }], stack: [{ name: 'Roots of Wisdom' }] },
    prompt: RECORDED, attempts: [{ n: 1, move: { verb: 'mtg_choose', args: { choice: 'p48' } } }] };
  fs.writeFileSync(path.join(games, id, 'decisions.jsonl'), `${JSON.stringify({ n: 1, message: 'pass' })}\n${JSON.stringify(row)}\n`);

  const recallCalls = [];
  const recall = async (text, opts) => {
    recallCalls.push(opts);
    return { revision: opts.pinnedRevision, algorithm: opts.recallConfig.algorithm, candidates: 2,
      memories: [{ id: 57, key: 'marwyn', fact: 'Marwyn turns elves into mana for Lathril.' }],
      details: [{ id: 57, bucket: 'topic', score: 3 }] };
  };
  const seen = [];
  // The mock picks Marwyn only when the lesson about her is in the prompt, so the conditions differ.
  const callModel = async ({ messages }) => {
    seen.push(messages);
    const pick = messages[1].content.includes('Marwyn turns elves') ? 'p48' : 'p46';
    return { content: JSON.stringify({ choice: pick, why: 'test' }), usage: { prompt_tokens: messages[0].content.length } };
  };
  const scenarios = [{ id: 's01', game: id, n: 29, correct: [{ choice: 'p48' }], relevant_memories: [57] }, { id: 's02', game: id, n: 1 }];
  const results = await replay({ scenarios, conditions: conditionsFor({ memory: ['empty', 'recorded'], recall: ['situated', 'semantic'], prompt: ['modular', 'monolithic'] }),
    gamesDir: games, callModel, recall, deckCards: () => ['Lathril, Blade of the Elves'], recallDefaults: () => ({ weights: { relevance: 1 } }) });

  assert.equal(results.length, 7, '6 conditions for s01, and an error line for the decision with no prompt');
  assert.match(results.at(-1).error, /no recorded prompt/u);
  const empty = results.filter(r => r.memory === 'empty');
  assert.ok(empty.every(r => r.score === 'wrong' && r.quadrant === 'acquisition or retrieval' && r.recalled.length === 0));
  const trained = results.filter(r => r.memory === 'recorded');
  assert.ok(trained.every(r => r.score === 'right' && r.quadrant === 'transfer candidate' && r.result === 'legal'));
  assert.deepEqual(recallCalls.map(c => [c.pinnedRevision, c.recallConfig.algorithm, c.deckId]),
    [[7, 'situated', 'workshop:deck1'], [7, 'semantic', 'workshop:deck1']], 'recall runs once per recall style, at the game’s pinned revision');
  assert.equal(recallCalls[0].situated.activeStrategy, 'Go wide with elves, then swing', 'the strategy, not the bare win goal (M-17)');
  assert.deepEqual(trained[0].recorded_choice, { verb: 'mtg_choose', args: { choice: 'p48' } });
  const systems = new Set(seen.map(m => m[0].content));
  assert.ok(systems.size >= 2, 'modular and monolithic send different system prompts');
  assert.ok(seen.every(m => !m[1].content.includes('Brad: block')), 'coaching from the recorded game never reaches the replay');

  const table = summarize(results);
  assert.match(table, /\| empty · - · modular \| 1 \| 0 \| 1 \| 0 \| 1\/1 \|/u);
  assert.match(table, /\| recorded · semantic · monolithic \| 1 \| 1 \| 0 \| 0 \| 1\/1 \| \d+ \| transfer candidate: 1 \|/u);
  assert.match(table, /- s02: decision 1 of .* has no recorded prompt/u);
});

test('a replay redraws the decision with today\'s renderer and repairs the recorded recent turns', () => {
  const recorded = ['=== GOALS & PLANS ===', '  goal1: Win', '', '=== DECISION ===', 'Decision: old text', '',
    '=== RECENT TURNS ===', '(Here each player\'s turn counts: round N is turns 2N-1 and 2N.)',
    '- Steve cast Reclamation SageTurn 12 (Mage):', '  Draw:', '    - Mage drew a cardTurn 12 (Mage):', '  Precombat Main:', '    - Mage cast a spell',
    '', '=== BOARD ===', 'old board'].join('\n');
  let seen = null;
  const out = rerenderDecision(recorded, { message: 'new' }, (p, { recent }) => { seen = recent; return `=== DECISION ===\nDecision: ${p.message}`; });
  assert.equal(out, '=== GOALS & PLANS ===\n  goal1: Win\n\n=== DECISION ===\nDecision: new');
  assert.equal(seen, '- Steve cast Reclamation Sage\nTurn 12 (Mage):\n  Draw:\n    - Mage drew a card\n  Precombat Main:\n    - Mage cast a spell');
});

test('prompt rewrite: held-out scenarios never reach GPT, and edits keep the answer format', async () => {
  const { collectCases, applyEdits } = await import('../tools/rewrite-prompt.mjs');
  const scenarios = [{ id: 'T', split: 'tune', label: 'keep?', correct: [{ choice: 'no' }], why: 'three lands' }, { id: 'H', split: 'held' }];
  const cases = collectCases([{ scenario: 'T', score: 'wrong', move: { verb: 'mtg_choose', args: { choice: 'yes' } }, why: 'slow' },
    { scenario: 'T', score: 'right', why: 'fine' }], scenarios);
  assert.deepEqual([cases[0].right, cases[0].of, cases[0].why_right], [1, 2, 'three lands']);
  assert.throws(() => collectCases([{ scenario: 'H', score: 'right' }], scenarios), /only "tune"/u);

  const live = { version: 1, modules: {
    declare_attackers: { text: 'Answer with {"attackers": "p1", "why": "..."} or {"choice": "no", "why": "..."}.' },
    commander: { useMagicIdentity: 'gameplay' },
  } };
  const kept = applyEdits(live, { declare_attackers: { text: 'Attack only when it pays. Answer {"attackers": "p1", "why": "..."} or {"choice": "no", "why": "..."}.' } },
    { cardNames: ['llanowar elves', 'forest'] });
  assert.deepEqual(kept.problems, []);
  assert.match(kept.library.modules.declare_attackers.text, /^Attack only/u);
  assert.match(live.modules.declare_attackers.text, /^Answer/u, 'the live library is left alone');
  const broken = applyEdits(live, { declare_attackers: { text: 'Attack with Llanowar Elves on a Forest turn: {"choice": "p1"}' }, commander: { text: 'x' } },
    { cardNames: ['llanowar elves', 'forest'] });
  assert.ok(broken.problems.some(p => /drops the answer key\(s\) attackers, why/u.test(p)), broken.problems.join('; '));
  assert.ok(broken.problems.some(p => /commander: not an editable module/u.test(p)));
  assert.equal(broken.warnings.length, 1, 'naming a card warns; basic land names do not');
});
