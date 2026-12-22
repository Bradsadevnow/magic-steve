// Targeted planner repair (environment 68, Brad, 2026-12-21): the first reply's valid ops are staged, only refused
// ops go back, accepted ops are frozen, dependent ops are repaired as a group, and every committed op says where it
// came from.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { refusalGroups, repairPrompt, sortRepairOps, canRepair } from '../server/magic/plan-repair.mjs';
import { createGameRecord, readGames } from '../server/magic/record.mjs';
import { playGame } from '../server/magic/play.mjs';

const me = (over = {}) => ({
  name: 'Steve', is_you: true, is_active: true, life: 20, library_size: 50, hand_size: 2,
  hand: [{ id: 'p3', name: 'Burst Lightning', mana_cost: '{R}' }, { id: 'p8', name: 'Mountain', is_land: true }],
  battlefield: [{ id: 'p10', name: 'Emberheart Challenger', power: 2, toughness: 2 }, { id: 'p20', name: 'Sacred Foundry', is_land: true }],
  graveyard: [], exile: [], ...over,
});
const them = { name: 'Mage', is_you: false, life: 20, library_size: 50, hand_size: 6, battlefield: [] };
const board = (over) => [me(over), them];
const decision = (context, choices, over = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context, board: board(), choices, ...over });
function scriptedBridge(script) {
  let i = 0;
  return { async call(name) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { i++; return script[i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
}
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-repair-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Burn them out' };
const goodObjective = { op: 'establish', type: 'objective', for: 'strategy1', id: 'o', text: 'Land Challenger hits', criteria: [{ kind: 'life', player: 'opponent', max: 15 }] };
const badObjective = { op: 'establish', type: 'objective', for: 'strategy1', id: 'o', text: 'Hold the bolt', criteria: [{ kind: 'control', name: 'Nonexistent Card', count: 1 }], mode: 'sideways' };
const planUnderO = { op: 'establish', type: 'plan', for: 'o', text: 'Attack each turn' };
const badTask = { op: 'establish', type: 'task', for: 'nowhere', text: 'Cast it' };

test('refused ops that hang off a refused establish form one group; the prompt keeps accepted ops and asks only for the rest', () => {
  const r = applyOps(createLedger({ commander: true }), [strategy, badObjective, planUnderO, badTask], { turn: 1, board: board() });
  assert.ok(canRepair(r));
  const groups = refusalGroups(r);
  assert.deepEqual(groups.map(g => g.map(x => x.at)), [[1, 2], [3]]);
  const prompt = repairPrompt(r);
  assert.match(prompt, /^1 of your ops were accepted and are kept as they are:\n- establish strategy1: Burn them out/u);
  assert.match(prompt, /1\. These 2 ops go together: the later ones point at the first, so fix them as one\./u);
  assert.match(prompt, /Reply with replacements for the refused ops only/u);
  assert.equal(canRepair(applyOps(createLedger({ commander: true }), [badTask], { turn: 1, board: board() })), false, 'nothing kept: a whole retry');
});

test('a repair may add, never revise, keep or close what the first pass accepted; resent accepted ops are ignored', () => {
  const r = applyOps(createLedger({ commander: true }), [strategy, goodObjective, badTask], { turn: 1, board: board() });
  const sorted = sortRepairOps([
    strategy,                                                         // an echo: he resent the whole answer
    { op: 'revise', id: 'o', text: 'Something else' },                // touches an accepted entry through its label
    { op: 'abandon', id: 'strategy1', why: 'changed my mind' },       // touches an accepted entry
    { op: 'establish', type: 'plan', for: 'o', text: 'Attack' },      // a replacement that hangs off it: fine
  ], [strategy, goodObjective, badTask], r, r.labels);
  assert.equal(sorted.echoes.length, 1);
  assert.deepEqual(sorted.touches.map(t => t.target), ['objective1', 'strategy1']);
  assert.equal(sorted.replacements.length, 1);
  const repaired = applyOps(r.ledger, sorted.replacements, { turn: 1, board: board(), priorLabels: r.labels });
  assert.deepEqual(repaired.rejected, []);
  assert.equal(repaired.ledger.entries.find(e => e.type === 'plan').parent, 'objective1', 'the label still names the entry the first pass made');
});

async function runPlanning(t, replies) {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const bridge = scriptedBridge([decision('T1 Precombat Main (Steve)', [{ id: 'p8', name: 'Mountain', action: 'land' }]), { game_over: true }]);
  const prompts = [];
  const callModel = async ({ messages }) => {
    const text = messages.map(m => m.content).join('\n');
    if (/"ops"/u.test(text)) { prompts.push(messages.at(-1).content); return { content: JSON.stringify(replies.shift() ?? { ops: [] }) }; }
    return { content: JSON.stringify({ choice: 'p8' }) };
  };
  await playGame({ bridge, record, commander: true, callModel });
  record.finish({ winner: null });
  return { plan: readGames(dir)[0].plans[0], prompts };
}

test('a planning call stages the valid ops, repairs only the refused one, and commits both with their provenance', async (t) => {
  const { plan, prompts } = await runPlanning(t, [
    { ops: [strategy, goodObjective, badTask] },
    { ops: [{ op: 'establish', type: 'plan', for: 'o', text: 'Attack with Challenger' }] },
  ]);
  assert.equal(plan.outcome, 'planned_after_repair');
  assert.match(prompts[1], /2 of your ops were accepted/u);
  assert.doesNotMatch(prompts[1], /Send your whole answer again/u);
  const types = plan.ledger_after.entries.map(e => `${e.type}:${e.status}`);
  assert.ok(types.includes('strategy:active') && types.includes('objective:active') && types.includes('plan:active'), types.join(','));
  assert.deepEqual(plan.repair.committed.filter(c => c.source !== 'engine').map(c => c.source), ['first_pass', 'first_pass', 'targeted_repair']);
  assert.equal(plan.repair.refused_first.length, 1);
  assert.match(plan.repair.refused_first[0].error, /nowhere/u);
  assert.deepEqual(plan.repair.first_pass, { ops: 3, valid: 2 });
  assert.equal(plan.repair.unreplaced, 0);
});

test('an unusable repair reply still commits the staged first pass, and the refusal is recorded as unreplaced', async (t) => {
  const { plan } = await runPlanning(t, [{ ops: [strategy, goodObjective, badTask] }, 'not json at all']);
  assert.equal(plan.outcome, 'partial');
  assert.equal(plan.ledger_after.entries.filter(e => e.type === 'objective').length, 1);
  assert.equal(plan.repair.unreplaced, 1);
});

test('a repair that changes an accepted op escalates to one whole-answer retry from the original ledger', async (t) => {
  const { plan, prompts } = await runPlanning(t, [
    { ops: [strategy, goodObjective, badTask] },
    { ops: [{ op: 'abandon', id: 'strategy1', why: 'rethinking' }] },
    { ops: [strategy, { ...goodObjective, text: 'Burn them to 15' }] },
  ]);
  assert.equal(prompts.length, 3);
  assert.match(prompts[2], /That repair would change ops that were already accepted \(strategy1\)/u);
  assert.equal(plan.repair.escalated, true);
  assert.equal(plan.outcome, 'planned_after_retry');
  assert.equal(plan.ledger_after.entries.filter(e => e.type === 'strategy').length, 1, 'the staged pass did not commit alongside the retry');
});
