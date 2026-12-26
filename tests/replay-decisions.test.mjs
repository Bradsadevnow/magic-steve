import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  conditionsFor, rerenderDecision, ledgerFromPrompt, openingConditions, parseArgs, quadrant, rebuildPrompt, replay, scoreMove, summarize, summarizeThinking,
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

  fs.writeFileSync(path.join(games, id, 'calibration.jsonl'), JSON.stringify({ ...row, n: 30, calibration_system: 'Captured system prompt' }) + '\n');
  const [trial] = await replay({ scenarios: [{ id: 'held-move', game: id, n: 30 }],
    conditions: [{ memory: 'recorded', recall: 'situated', prompt: 'recorded' }],
    gamesDir: games, callModel, recall, deckCards: () => [], rerender: false, recallOverride: { weights: { semantic: 2 } } });
  assert.equal(trial.result, 'legal');
  assert.equal(seen.at(-1)[0].content, 'Captured system prompt');
  assert.equal(recallCalls.at(-1).recallConfig.weights.semantic, 2);
  const recordedLessons = ['=== RECALLED LESSONS ===', 'Things you remember:', '- [m9] first', '- [m11] second'].join('\n');
  fs.writeFileSync(path.join(games, id, 'calibration.jsonl'), JSON.stringify({ ...row, n: 30, calibration_system: 'Exact system',
    prompt: `=== DECISION ===\nChoose an Elf\n\n${recordedLessons}` }) + '\n');
  const [capped] = await replay({ scenarios: [{ id: 'held-move', game: id, n: 30 }],
    conditions: [{ memory: 'shown', recall: '-', prompt: 'recorded', shown: 1 }],
    gamesDir: games, callModel, recall, deckCards: () => [], rerender: false });
  assert.deepEqual(capped.recalled, [9]);
  assert.equal(capped.recall_info.source, 'live injection order');
  assert.doesNotMatch(capped.user_prompt, /second/);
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

test('tactical replays can compare independent valuation and sequence arms against an exact control', async (t) => {
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-tactics-replay-'));
  t.after(() => fs.rmSync(games, { recursive: true, force: true }));
  const id = 'fixture';
  const dir = path.join(games, id);
  fs.mkdirSync(dir);
  const blocker = { id: 'p1', name: 'Blocker', power: 2, toughness: 2, choice_type: 'blocker' };
  const attacker = { id: 'p2', name: 'Attacker', power: 5, toughness: 5 };
  const prompt = '=== DECISION ===\nDecision: Select blockers\n';
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, mode: 'planning' }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), JSON.stringify({ n: 1, action_type: 'GAME_SELECT', message: 'Select blockers',
    initial_system_prompt: 'Recorded system', prompt, choices: [blocker], incoming_attackers: [attacker],
    visible_state: { board: [{ is_you: true, name: 'Steve', life: 4, battlefield: [blocker] },
      { is_you: false, name: 'Mage', life: 20, battlefield: [attacker] }] } }) + '\n');
  const results = await replay({ scenarios: [{ id: 'combat', game: id, n: 1, correct: [{ blockers: 'p1:p2' }] }],
    conditions: ['off', 'sequence', 'valuation', 'both'].map(tactical => ({ memory: 'recorded', recall: 'situated', prompt: 'recorded', exact: true, tactical })),
    gamesDir: games, callModel: async () => ({ content: '{"blockers":"p1:p2"}' }), deckCards: () => [] });
  assert.equal(results[0].user_prompt, prompt);
  // Environment 80: the sequencing how-to shows only while a line is set; this decision has none.
  assert.doesNotMatch(results[1].user_prompt, /=== SEQUENCING ===/);
  assert.doesNotMatch(results[1].user_prompt, /=== RESOURCE TRADEOFFS ===/);
  assert.match(results[2].user_prompt, /=== RESOURCE TRADEOFFS ===[\s\S]*0?4 life/);
  assert.doesNotMatch(results[2].user_prompt, /=== SEQUENCING ===/);
  assert.match(results[3].user_prompt, /=== RESOURCE TRADEOFFS ===/);
  assert.doesNotMatch(results[3].user_prompt, /=== SEQUENCING ===/);
  assert.ok(results.every(result => result.score === 'right'));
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


test('the opening matrix isolates its settings and walks intervening observations for the planner', async (t) => {
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-opening-replay-'));
  t.after(() => fs.rmSync(games, { recursive: true, force: true }));
  const id = 'opening';
  const folder = path.join(games, id);
  fs.mkdirSync(folder);
  const writeRows = (name, rows) => fs.writeFileSync(path.join(folder, name), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const meta = { deck: 'Test Elves', mode: 'knowledge', max_tokens: 300, recall_config: {
    context: { decisionMemories: 4, planningMemories: 6, knowledgeNodes: 6 },
  }, workshop: { deck_id: 'fixture', deck_memory: { revision: 129, branch: 'main' } } };
  writeRows('meta.json', [meta]);
  const hand = [{ name: 'Swamp', type: 'Land' }, { name: 'Test Elf', mana_cost: '{G}', type: 'Creature' }];
  const board = [{ name: 'Steve', is_you: true, hand, battlefield: [] }];
  const prompt = '=== GOALS & PLANS ===\n  goal1: Win\n\n=== DECISION ===\nKeep?\n\n=== YOUR HAND (2) ===\nSwamp, Test Elf';
  const rows = [
    { n: 1, observation: 'O1', prompt_revision: 1, message: 'Select a starting player', visible_state: { board } },
    { n: 3, observation: 'O2', prompt_revision: 2, message: 'Mulligan down to 6 cards?', response_type: 'boolean', visible_state: { board }, prompt },
    { n: 4, observation: 'O4', prompt_revision: 4, message: 'Play spells and abilities', response_type: 'boolean',
      action_type: 'GAME_SELECT', context: 'T1 Precombat Main/Precombat Main (Steve) YOUR_MAIN', turn: 1, visible_state: { board }, prompt },
  ];
  writeRows('decisions.jsonl', rows);
  writeRows('observations.jsonl', [1, 2, 3, 4].map(revision => ({ observation: `O${revision}`, revision, board, left_battlefield: [], turn: revision >= 3 ? 1 : 0 })));
  const bytes = fs.readdirSync(folder).map(file => fs.readFileSync(path.join(folder, file), 'utf8'));
  const recallArgs = [];
  const trials = await replay({ gamesDir: games, scenarios: [{ id: 'keep', game: id, n: 3 }, { id: 'first-main', game: id, n: 4, planningCheckpoint: true }],
    conditions: openingConditions(), repeats: 2, recall: async (_, args) => { recallArgs.push(args); return { memories: [], details: [] }; },
    deckCards: () => [], callModel: async ({ messages, maxTokens }) => ({
      content: maxTokens === 600 ? '{"ops":[]}' : '{"choice":"no","why":"test"}', usage: { prompt_tokens: messages[1].content.length },
    }) });
  const arm = name => trials.find(row => row.n === 3 && row.intervention === name);
  assert.equal(trials.length, 16);
  assert.equal(arm('baseline').messages[1].content, prompt);
  assert.equal(arm('baseline').prompt_diff.system_reference, 'reconstructed');
  assert.deepEqual(arm('cap').config_diff, [{ key: 'decisionMemories', before: 4, after: 20 }]);
  assert.deepEqual(arm('recall').config_diff.map(d => d.key), ['procedureLanes']);
  assert.deepEqual(arm('all').config_diff.map(d => d.key), ['decisionMemories', 'procedureLanes', 'keptHandTrigger', 'feasibility']);
  assert.deepEqual(arm('feasibility').prompt_diff.user.map(d => d.section), ['OPENING HAND MANA']);
  assert.ok(recallArgs.some(args => args.topicLimit === 4 && args.situated.procedureLanes && !args.situated.applicability));
  const planning = trials.find(row => row.n === 4 && row.intervention === 'planning');
  assert.deepEqual(planning.planning_trace.at(-1).observations.map(o => o.id), ['O3', 'O4']);
  assert.equal(planning.planning_trace.at(-1).messages[0].role, 'system');
  assert.equal(planning.planning_trace.at(-1).hand_size, 2);
  assert.deepEqual(fs.readdirSync(folder).map(file => fs.readFileSync(path.join(folder, file), 'utf8')), bytes);
});


test('executor-only replay uses a disposable database and leaves all source records byte-identical', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-replay-isolation-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const games = path.join(tmp, 'games');
  const folder = path.join(games, 'fixture');
  fs.mkdirSync(folder, { recursive: true });
  const source = path.join(tmp, 'source.db');
  const db = new DatabaseSync(source);
  db.exec("CREATE TABLE fixture(a TEXT); INSERT INTO fixture VALUES ('live state');");
  db.close();
  const files = [source, path.join(tmp, 'scores.jsonl'), path.join(tmp, 'lessons.jsonl'), path.join(folder, 'meta.json'), path.join(folder, 'decisions.jsonl')];
  fs.writeFileSync(files[1], '');
  fs.writeFileSync(files[2], '');
  fs.writeFileSync(files[3], JSON.stringify({ mode: 'knowledge', max_tokens: 300 }));
  fs.writeFileSync(files[4], JSON.stringify({ n: 1, message: 'Mulligan down to 6 cards?', response_type: 'boolean',
    prompt: 'Recorded user message', initial_system_prompt: 'Recorded system message' }) + '\n');
  const before = files.map(file => fs.readFileSync(file));
  const patch = path.join(tmp, 'prompt.json');
  fs.writeFileSync(patch, JSON.stringify({ user: 'Changed user message' }));
  const preload = path.join(tmp, 'model.mjs');
  fs.writeFileSync(preload, `
    globalThis.fetch = async (_, request) => {
      const { messages } = JSON.parse(request.body);
      if (messages[0].content !== 'Recorded system message' || messages[1].content !== 'Changed user message') throw new Error('Unexpected prompt');
      return Response.json({ choices: [{ message: { content: '{"choice":"no","why":"fixture"}' } }], usage: { prompt_tokens: 4 } });
    };
  `);
  const out = path.join(tmp, 'results');
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'tools/replay-decisions.mjs', '--games', games,
    '--game', 'fixture', '--decisions', '1', '--decision-prompt', patch, '--repeats', '2', '--brain', 'openai',
    '--out', out], { encoding: 'utf8', env: { ...process.env, STEVE_DB_FILE: source, STEVE_OPENAI_API_KEY: 'fixture' } });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(files.map(file => fs.readFileSync(file)), before);
  assert.deepEqual(fs.readdirSync(out).sort(), ['results.jsonl', 'summary.md']);
  const rows = fs.readFileSync(path.join(out, 'results.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.replay_mode === 'decision' && row.result === 'legal'));
  assert.equal(rows[0].prompt_diff.user[0].after, 'Changed user message');
  fs.writeFileSync(preload, fs.readFileSync(preload, 'utf8').replace('Changed user message', 'Recorded user message'));
  const exactOut = path.join(tmp, 'exact');
  const exact = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'tools/replay-decisions.mjs',
    '--games', games, '--game', 'fixture', '--decisions', '1', '--recorded-decision', '--repeats', '2',
    '--brain', 'openai', '--out', exactOut], { encoding: 'utf8', env: { ...process.env, STEVE_DB_FILE: source, STEVE_OPENAI_API_KEY: 'fixture' } });
  assert.equal(exact.status, 0, exact.stderr);
  const trial = JSON.parse(fs.readFileSync(path.join(exactOut, 'results.jsonl'), 'utf8').split('\n')[0]);
  assert.equal(trial.result, 'legal');
  assert.deepEqual(trial.prompt_diff, { system_reference: 'recorded', system: null, user: [] });
  assert.deepEqual(files.map(file => fs.readFileSync(file)), before);
});

test('"avoid" marks known-wrong moves, and an unusable answer is wrong too', () => {
  const avoid = [{ choice: 'p55' }];
  assert.equal(scoreMove({ args: { choice: 'p55' } }, undefined, avoid), 'wrong');
  assert.equal(scoreMove({ args: { choice: 'no' } }, undefined, avoid), 'right');
  assert.equal(scoreMove(null, undefined, avoid), 'wrong');
  assert.equal(scoreMove({ args: { choice: 'p1' } }, [{ choice: 'p2' }], avoid), 'wrong', 'with both, it still has to be a right move');
});

test('the thinking summary keeps each kind apart, with thinking spent and answers that never came', () => {
  const row = (kind, score, result, thinking_tokens) => ({ kind, score, result, executor_ms: 2000, observed: { thinking_tokens } });
  const text = summarizeThinking([row('misread', 'right', 'legal', 100), row('misread', 'wrong', 'model_error', 900), row('control', 'right', 'legal', 50)]);
  assert.match(text, /\| misread \| 2 \| 1 \| 1 \| 0 \| 900 \/ 900 \/ 900 \| 2 \/ 2 \|/u);
  assert.match(text, /\| control \| 1 \| 1 \| 0 \| 0 \|/u);
  assert.equal(summarizeThinking([{ score: 'right' }]), '');
});
