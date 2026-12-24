import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildReport, cardMechanics, NO_MANA, payabilityShown, reportMarkdown, STRATEGIC } from '../server/magic/harness-report.mjs';

// The harness report (2026-12-23, Brad): opportunities apart from incidents, causal chains deduplicated, symptom apart
// from suspected cause, and an engineering card per recurring problem. Synthetic games only; no real record is read.
const CARDS = {
  'grizzly bears': { name: 'Grizzly Bears', type: 'Creature — Bear', cost: '{1}{G}', text: '', keywords: [] },
  'lightning bolt': { name: 'Lightning Bolt', type: 'Instant', cost: '{R}', text: 'Lightning Bolt deals 3 damage to any target.', keywords: [] },
  'ragavan, nimble pilferer': { name: 'Ragavan, Nimble Pilferer', type: 'Legendary Creature — Monkey Pirate', cost: '{R}', text: 'Dash {1}{R}', keywords: ['Dash'] },
  forest: { name: 'Forest', type: 'Basic Land — Forest', cost: '', text: '({T}: Add {G}.)', keywords: [] },
};
const catalog = { byName: new Map(Object.entries(CARDS)) };

const board = (untapped = 1) => ({ board: [{ is_you: true, name: 'Steve', life: 20, hand: [{ name: 'Grizzly Bears' }],
  battlefield: Array.from({ length: untapped }, (_, i) => ({ id: `p${70 + i}`, name: 'Forest', tapped: false, card_types: ['Land'] })) }] });
const ok = (why, choice = 'pass') => [{ n: 1, result: 'ok', parsed: { why, choice } }];
const bears = { id: 'p1', name: 'Grizzly Bears', action: 'cast', mana_cost: '{1}{G}' };
const bolt = { id: 'p2', name: 'Lightning Bolt', action: 'cast', mana_cost: '{R}' };
const forest = { id: 'p9', name: 'Forest', action: 'land' };
const main = (n, turn, extra) => ({ n, turn, context: `T${turn} Precombat Main/Precombat Main (Steve) YOUR_MAIN`, action_type: 'GAME_SELECT',
  message: 'Play spells and abilities', decided_by: 'steve', visible_state: board(), ...extra });

function writeGame(root, id, { env, rows, end = 'game_over', winner = 'steve', run = 'run-1' }) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, env_version: env, model: 'test-gemma', provider: 'local', batch_id: run,
    bridge_jar: 'bridge-test.jar', prompt_sha256: 'abcdef1234567890', run_mode: 'benchmark' }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ winner, end_reason: end }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return dir;
}

function fixtures(root) {
  const refused = n => ({ n, turn: 4, context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', action_type: 'GAME_CHOOSE_CHOICE',
    message: 'You may choose an alternative cost', decided_by: 'runtime', outcome: 'invalid_fallback', casting: { name: 'Ragavan, Nimble Pilferer' },
    choices: [{ index: 0, name: 'Dash' }, { index: 1, name: 'Normal' }],
    attempts: [1, 2].map(a => ({ n: a, result: 'bridge_rejected', error: "the game refused it: Integer 'index' or string 'text' required for GAME_CHOOSE_CHOICE", parsed: { why: 'Dash it in.', choice: 'dash' } })) });
  const a = writeGame(root, '2026-12-01_10-00-00_knowledge', { env: 79, rows: [
    // Turn 1: no payability note, "no mana" while a Forest is up → suspected, observation; the land was never played.
    main(1, 1, { choices: [bears, bolt, forest], outcome: 'passed', attempts: ok('I have no mana to cast anything.'),
      prompt: 'DECISION\nMana your untapped lands make now: 1 (p70 Forest {G})\n  Grizzly Bears (cast, {1}{G}) -> "p1"\n  Forest (land) -> "p9"' }),
    // Turn 2: the prompt said payable and he still said no mana → suspected, reasoning (misread). He played his land.
    main(2, 2, { choices: [bears, forest], outcome: 'chose', attempts: ok('Land first.', 'p9') }),
    main(3, 2, { choices: [bears], outcome: 'passed', attempts: ok('I lack the mana for Bears.'),
      prompt: 'DECISION\n  Grizzly Bears (cast, {1}{G} — payable from your untapped lands) -> "p1"' }),
    // Turn 3: a strategic reason. Only an instant offered in the postcombat main: not an opportunity.
    main(4, 3, { choices: [bears], outcome: 'passed', attempts: ok('Holding it until their creature shows up.') }),
    { ...main(5, 3, { choices: [bolt], outcome: 'passed', attempts: ok('Nothing.') }), context: 'T3 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN' },
    // Turn 4: he cast Bears → used. Then the dash chain: three refused decisions in a row are one incident.
    main(6, 4, { choices: [bears], outcome: 'chose', attempts: ok('Bears.', 'p1') }),
    refused(7), refused(8), refused(9),
    // A plan task id as an answer.
    main(10, 4, { choices: [bolt], outcome: 'passed_after_retry', attempts: [
      { n: 1, result: 'illegal', error: '"task3" is not one of the legal choices (p2)', parsed: { why: 'Do task3.', choice: 'task3' } },
      { n: 2, result: 'ok', parsed: { why: 'Pass.', choice: 'pass' } }] }),
    main(11, 5, { choices: [], outcome: 'passed', attempts: ok('Done.') }),
  ] });
  const b = writeGame(root, '2026-12-02_10-00-00_knowledge', { env: 80, rows: [
    main(1, 1, { choices: [bears, forest], outcome: 'chose', attempts: ok('Forest.', 'p9') }),
    main(2, 1, { choices: [bears], outcome: 'passed', attempts: ok("I can't afford Bears."),
      prompt: 'DECISION\n  Grizzly Bears (cast, {1}{G} — payable from your untapped lands) -> "p1"' }),
    refused(3),
    main(4, 2, { choices: [bears], outcome: 'chose', attempts: ok('Bears.', 'p1') }),
  ] });
  const c = writeGame(root, '2026-12-03_10-00-00_knowledge', { env: 80, end: 'stalled', winner: 'unknown', rows: [main(1, 1, { choices: [], outcome: 'passed', attempts: ok('Pass.') })] });
  return [a, b, c];
}

test('the reason readers: a claim of no mana, and a reason that names a plan', () => {
  for (const s of ['I have no mana to cast anything.', 'I lack the mana for Bears.', "I can't afford Bears.", 'I have only one untapped land.', 'my mana is all tapped'])
    assert.match(s, NO_MANA, s);
  for (const s of ['Cast the Bears now.', 'Mana is open.']) assert.doesNotMatch(s, NO_MANA, s);
  for (const s of ['Holding it until their creature shows up.', 'No targets for Push.', 'Save it for their turn.']) assert.match(s, STRATEGIC, s);
  assert.deepEqual(payabilityShown({ prompt: '  Bears (cast, {1}{G} — payable from your untapped lands) -> "p1"' }, new Set(['p1'])), { had: 'yes' });
  assert.deepEqual(payabilityShown({ prompt: '  Bears (cast, {1}{G} — not payable from your untapped lands (they make 1; missing {G})) -> "p1"' }, new Set(['p1'])), { had: 'no', harness_said_unpayable: true });
  assert.deepEqual(payabilityShown({ prompt: 'MANA AVAILABLE\n  Bears (cast, {1}{G}) -> "p1"' }, new Set(['p1'])), { had: 'ambiguous' });
  assert.deepEqual(cardMechanics(CARDS['ragavan, nimble pilferer']), ['creature', 'dash']);
});

test('opportunities keep their own statuses, apart from incidents, and the symptom stays apart from the cause', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const report = buildReport(fixtures(root), { catalog });
  // Env 79: turns 1–4 offer a sorcery-speed cast (T3's postcombat only an instant): suspected, suspected, strategic, used.
  // Env 80: turn 1 suspected, turn 2 used. Land drops: env 79 turn 1 missed (turn 5 is the last, no land offered), turn 2 played.
  assert.deepEqual(report.ledger.cast_main, { observed: 6, used: 2, suspected: 3, confirmed: 0, strategic: 1, unclassifiable: 0 });
  assert.deepEqual(report.ledger.land_drop, { observed: 3, used: 2, suspected: 1, confirmed: 0, strategic: 0, unclassifiable: 0 });
  const t1 = report.opportunities.find(o => o.ref === '2026-12-01_10-00-00_knowledge#1' && o.type === 'cast_main');
  assert.equal(t1.bucket, 'observation');
  assert.equal(t1.prompt_had_fact, 'ambiguous');
  assert.equal(t1.symptom.said, 'I have no mana to cast anything.');
  assert.deepEqual(t1.symptom.offered, ['Grizzly Bears'], 'the instant is not a sorcery-speed opportunity');
  assert.deepEqual(t1.causes.map(c => c.cause), ['payability-unstated', 'misread']);
  assert.deepEqual(t1.state.untapped_lands, ['p70 Forest']);
  const t2 = report.opportunities.find(o => o.ref === '2026-12-01_10-00-00_knowledge#3');
  assert.equal(t2.bucket, 'reasoning');
  assert.equal(t2.prompt_had_fact, 'yes');
  assert.deepEqual(t2.causes.map(c => c.cause), ['misread']);
  // Mana left unused is a statistic, not a failure.
  assert.equal(typeof report.stats.mean_untapped_lands_at_turn_end, 'number');
});

test('a retry loop is one incident with its occurrences, and the runtime gets its own bucket', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const report = buildReport(fixtures(root), { catalog });
  const dash = report.incidents.filter(i => i.rule === 'choose-choice-shape');
  assert.equal(dash.length, 2, 'one per game: three refused decisions in game A are one incident');
  const a = dash.find(i => i.game.startsWith('2026-12-01'));
  assert.equal(a.occurrences, 6);
  assert.deepEqual(a.decisions, ['2026-12-01_10-00-00_knowledge#7', '2026-12-01_10-00-00_knowledge#8', '2026-12-01_10-00-00_knowledge#9']);
  assert.equal(a.bucket, 'execution');
  assert.equal(a.status, 'confirmed', 'the game refused it: hard evidence');
  assert.ok(a.mechanics.includes('dash') && a.mechanics.includes('alternative cost'), a.mechanics.join());
  const task = report.incidents.find(i => i.rule === 'plan-id-as-choice');
  assert.equal(task.category, 'expression');
  assert.equal(task.bucket, 'execution');
  assert.equal(report.buckets.runtime.incidents, 1);
  assert.equal(report.incidents.find(i => i.bucket === 'runtime').rule, 'game-stalled');
});

test('each recurring problem has an engineering card with versions, rates against exposure, the previous environment and a replay', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const report = buildReport(fixtures(root), { catalog });
  assert.deepEqual(report.scope.envs, [79, 80]);
  const card = report.problems.find(p => p.title === 'move: choose-choice-shape');
  assert.equal(card.bucket, 'execution');
  assert.deepEqual(card.versions.envs, [79, 80]);
  assert.deepEqual(card.versions.models, ['test-gemma']);
  assert.deepEqual(card.versions.prompts, ['abcdef123456']);
  assert.equal(card.frequency.incidents, 2);
  assert.equal(card.frequency.occurrences, 8);
  assert.equal(card.frequency.latest.env, 80);
  assert.equal(card.frequency.latest.count, 1);
  assert.equal(card.frequency.previous.env, 79);
  assert.equal(card.frequency.previous.count, 1);
  assert.ok(card.frequency.latest.exposures > 0);
  const example = card.examples[0];
  assert.match(example.replay, /tools\/replay-decisions\.mjs --game 2026-12-01_10-00-00_knowledge --decisions 7$/u);
  assert.match(example.symptom.harness, /Integer 'index'/u);
  const md = reportMarkdown(report);
  assert.match(md, /## Buckets/u);
  assert.match(md, /\[execution\] move: choose-choice-shape/u);
  assert.match(md, /replay: `node/u);
});

test('Brad\'s review confirms or overturns a label, and a folder without a record is skipped', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = fixtures(root);
  fs.mkdirSync(path.join(root, '2026-12-04_10-00-00_knowledge'));
  const reviews = {
    '2026-12-01_10-00-00_knowledge#3:cast_main': { verdict: 'confirmed' },
    '2026-12-01_10-00-00_knowledge#10:incident:plan-id-as-choice': { verdict: 'not_a_failure' },
  };
  const report = buildReport([...dirs, path.join(root, '2026-12-04_10-00-00_knowledge')], { catalog, reviews });
  assert.equal(report.ledger.cast_main.confirmed, 1);
  assert.equal(report.ledger.cast_main.suspected, 2);
  assert.equal(report.opportunities.find(o => o.ref === '2026-12-01_10-00-00_knowledge#3').reviewed, true);
  assert.equal(report.problems.some(p => p.title === 'move: plan-id-as-choice'), false, 'an overturned incident leaves the counts');
  assert.equal(report.incidents.find(i => i.rule === 'plan-id-as-choice').status, 'overturned', 'but stays listed');
  assert.deepEqual(report.scope.skipped, ['2026-12-04_10-00-00_knowledge']);
});

test('report excerpts treat JSON payment choices and punctuation as literal text', async () => {
  const { excerpt } = await import('../server/magic/harness-report.mjs');
  const choice = '{"amounts": [0, 2, 0, 0, 0]}';
  assert.deepEqual(excerpt({ prompt: 'DECISION\nPayment "' + choice + '"\nOther' }, new Set([choice])), ['DECISION', 'Payment "' + choice + '"']);
  assert.deepEqual(excerpt({ prompt: 'choice "p.1"\nchoice "px1"' }, new Set(['p.1'])), ['choice "p.1"']);
});
