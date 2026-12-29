// The Planning rung (ROADMAP M-07): the goal and plan ledger, flags, adherence, the planning call in
// the play loop, its records and stats, and a guard that Baseline didn't move.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { systemPrompt, renderDecision, openingHandFeasibility, primer } from '../server/magic/decide.mjs';
import {
  createLedger, applyOps, raiseFlags, renderLedger, renderPlanning, openFlags, checkAdherence, checkServes,
  observeCommander, finishCommanderGoal,
} from '../server/magic/plans.mjs';
import { createGameRecord, readGames } from '../server/magic/record.mjs';
import { commanderPlanningTrigger, playGame } from '../server/magic/play.mjs';
import { summarize } from '../server/magic/summarize.mjs';
import { gameConversation } from '../server/magic/file-game.mjs';

// ---- fixtures -------------------------------------------------------------------------------

const me = (over = {}) => ({
  name: 'Steve', is_you: true, is_active: true, life: 20, library_size: 50, hand_size: 2,
  hand: [{ id: 'p3', name: 'Burst Lightning', mana_cost: '{R}' }, { id: 'p8', name: 'Mountain', is_land: true }],
  battlefield: [{ id: 'p10', name: 'Emberheart Challenger', power: 2, toughness: 2 }, { id: 'p20', name: 'Sacred Foundry', is_land: true }],
  graveyard: [], exile: [], ...over,
});
const them = { name: 'Mage', is_you: false, life: 20, library_size: 50, hand_size: 6, battlefield: [] };
const board = (over) => [me(over), them];

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

test('Commander defers through seat selection and mulligans, then plans against the kept hand', () => {
  const opening = { board: board({ hand: [] }), action_type: 'GAME_TARGET', context: 'T1 ()', message: 'Select a starting player' };
  assert.equal(commanderPlanningTrigger(opening).status, 'deferred');
  assert.equal(commanderPlanningTrigger({ ...opening, board: board(), action_type: 'GAME_ASK', message: 'Mulligan down to 6 cards?' }).status, 'deferred');
  const main = { ...opening, board: board(), action_type: 'GAME_SELECT', context: 'T1 Precombat Main (Steve) YOUR_MAIN', message: 'Play spells and abilities' };
  assert.equal(commanderPlanningTrigger(main).reason, 'required_context_available');
  assert.equal(commanderPlanningTrigger(main, { ready: true, lastReview: 1 }).status, 'current');
  assert.equal(commanderPlanningTrigger(main, { ready: true, lastReview: 1, changed: [{ status: 'invalidated' }] }).reason, 'material_state_change');
});

test('opening mana reports known payment, color and total shortages, and uncertain sources', () => {
  const hand = [{ name: 'Swamp' }, { name: 'Farhaven Elf', mana_cost: '{2}{G}' },
    { name: 'Miara, Thorn of the Glade', mana_cost: '{1}{B}' }, { name: 'One-drop', mana_cost: '{B}' }];
  const result = openingHandFeasibility(hand);
  assert.deepEqual(result.knownMana, ['B']);
  assert.deepEqual(result.cards.map(card => card.status), ['unpayable', 'unpayable', 'payable']);
  assert.match(result.cards[0].reason, /missing mana G/u);
  assert.equal(result.cards[1].reason, 'insufficient total mana');
  const unknown = openingHandFeasibility([...hand, { name: 'Unknown nonbasic', is_land: true }]);
  assert.deepEqual(unknown.cards.map(card => card.status), ['unknown', 'unknown', 'payable']);
  assert.equal(openingHandFeasibility(null), null);
});

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-plan-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- the primer didn't move; Baseline is gone ------------------------------------------------

test('Planning builds on the versioned decision primer and Baseline stays retired', () => {
  // Environment 53 distinguishes starting a cast from paying the selected mana cost.
  // Environment 80: the reply writes "why" before "choice".
  assert.equal(sha(primer()), '3a0810a09c97');
  const planning = systemPrompt('planning');
  assert.ok(planning.startsWith(primer()));
  assert.match(planning, /"serves"/);
  assert.throws(() => systemPrompt('baseline'), /unknown mode/);
  assert.throws(() => systemPrompt('affect'), /unknown mode 'affect'/);

  const land = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
    context: 'T1 Precombat Main (Steve) YOUR_MAIN', board: [
      { name: 'Steve', is_you: true, life: 20, library_size: 53, hand_size: 2, hand: [
        { id: 'p3', name: 'Burst Lightning', mana_cost: '{R}', rules: ['{this} deals 2 damage to any target.'], playable: true },
        { id: 'p8', name: 'Rockface Village', is_land: true, rules: ['{T}: Add {C}.', ': ', 'ICON_BADnope'] }], battlefield: [] },
      { name: 'Mage', is_you: false, life: 20, library_size: 53, hand_size: 7, battlefield: [] }],
    choices: [{ id: 'p8', index: 0, name: 'Rockface Village', action: 'land' }] };
  // Check the current renderer separately from the original primer hash.
  // Environment 80: the decision sits right above its legal choices, without the "Life:" line the board repeats.
  assert.equal(renderDecision(land), '=== BOARD ===\n══ YOUR SIDE: Steve (you) ══ life 20, library 53, hand 2\n══ OPPONENT: Mage ══ life 20, library 53, hand 7\n\n=== MANA AVAILABLE ===\nUntapped lands (0): none\n\n=== YOUR HAND (2) ===\n  [playable] p3 Burst Lightning {R} — {this} deals 2 damage to any target.\n  p8 Rockface Village land — {T}: Add {C}. / [no] nope\n\n=== DECISION ===\nDecision: Play spells and abilities\nWhen: Round 1 Precombat Main (Steve) YOUR_MAIN\n\n=== LEGAL CHOICES (answer with the quoted id after the arrow) ===\n  Rockface Village (play land) -> "p8"\nLand drop: unused this turn. Playing p8 Rockface Village costs no mana.\nChoose only a key printed in LEGAL CHOICES for this exact step. Hand and battlefield IDs identify visible objects; they do not offer actions. To activate a permanent, choose its offered activation first, then select its target when the game asks. An effect may target only what its text permits.\nYou may pass with choice "no".');
});

// ---- the ledger -----------------------------------------------------------------------------

test('a goal and its plan can be set in one answer, using the ids the prompt announced', () => {
  const ledger = createLedger();
  assert.match(renderPlanning({ ledger, boardText: 'Board: x', recent: '', turn: 2 }), /New ids, in order: goal1, goal2\.\.\.; plan1, plan2\.\.\./);
  const r = applyOps(ledger, [
    { op: 'establish', goal: 'Race them before their landfall gets going', why: 'I have the faster deck' },
    { op: 'establish', plan: 'Hold Burst Lightning for their first flier', for: 'goal1', kind: 'hold', cards: ['p3'], why: 'fliers beat my ground team' },
  ], { turn: 2, board: board(), planning: 1 });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.applied.map((a) => a.id), ['goal1', 'plan1']);
  assert.deepEqual(r.ledger.entries[1].versions[0].cards, [{ id: 'p3', name: 'Burst Lightning' }]);
  assert.equal(ledger.entries.length, 0, 'the original is never mutated');
  assert.equal(renderLedger(r.ledger), 'Your goals and plans:\n  goal1: Race them before their landfall gets going\n    plan1 [hold p3 Burst Lightning]: Hold Burst Lightning for their first flier');
});

test('ops are checked one by one: cards, kinds, limits, closed and unknown ids', () => {
  let { ledger } = applyOps(createLedger(), [{ op: 'establish', goal: 'Win', why: '' }], { turn: 1, board: board() });
  const r = applyOps(ledger, [
    { op: 'establish', plan: 'Hold the land', for: 'goal1', kind: 'hold', cards: ['p20'] },        // on the battlefield
    { op: 'establish', plan: 'Keep it safe', for: 'goal1', kind: 'protect', cards: ['p3'] },       // not a creature in play
    { op: 'establish', plan: 'Use the bolt', for: 'goal1', kind: 'use', cards: ['p99'] },          // not his
    { op: 'establish', plan: 'Be clever', for: 'goal1', kind: 'open', cards: ['p3'] },             // open names no cards
    { op: 'establish', plan: 'Burn face', for: 'goal7', kind: 'open' },                             // no such goal
    { op: 'establish', plan: 'x'.repeat(200), for: 'goal1' },
    { op: 'dance', id: 'goal1' },
    { op: 'keep', id: 'p3' },
    { op: 'establish', plan: 'Attack with the Challenger', for: 'goal1', kind: 'use', cards: 'p10' },
  ], { turn: 2, board: board() });
  assert.equal(r.rejected.length, 8);
  assert.match(r.rejected[0].error, /hold plan keeps cards in hand/);
  assert.match(r.rejected[1].error, /not a creature you control/);
  assert.match(r.rejected[2].error, /not in your hand or on your battlefield/);
  assert.match(r.rejected[3].error, /open plan names no cards/);
  assert.match(r.rejected[4].error, /goal7 isn't one/);
  assert.match(r.rejected[6].error, /not an op/);
  assert.match(r.rejected[7].error, /not one of your goals or plans/);
  assert.deepEqual(r.applied.map((a) => a.id), ['plan1']);

  ledger = r.ledger;
  const more = applyOps(ledger, [
    { op: 'establish', goal: 'Two' }, { op: 'establish', goal: 'Three' }, { op: 'establish', goal: 'Four' },
  ], { turn: 3, board: board() });
  assert.deepEqual(more.applied.map((a) => a.id), ['goal2', 'goal3']);
  assert.match(more.rejected[0].error, /already have 3 active goals/);
});

test('a revision keeps the id and the history; a closed goal closes its plans; ids are never reused', () => {
  let { ledger } = applyOps(createLedger(), [
    { op: 'establish', goal: 'Race them' },
    { op: 'establish', plan: 'Attack every turn', for: 'goal1', kind: 'use', cards: ['p10'] },
  ], { turn: 2, board: board(), planning: 1 });
  // A revision that changes nothing is a keep, marked as such.
  let r = applyOps(ledger, [{ op: 'revise', id: 'plan1', text: 'Attack every turn' }], { turn: 3, board: board() });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.applied, [{ op: 'keep', id: 'plan1', why: '', as: 'unchanged_revise', at: 0 }]);
  r = applyOps(ledger, [
    { op: 'revise', id: 'plan1', text: 'Attack unless they have a bigger blocker', why: 'they played a 3/3' },
    { op: 'keep', id: 'plan1' },
  ], { turn: 3, board: board(), planning: 2 });
  // Environment 82: a keep after a revise in the same answer is a no-op, not a refusal.
  assert.deepEqual(r.rejected, []);
  assert.equal(r.applied.at(-1).noop, 'already changed by an earlier op in this answer');
  assert.match(applyOps(ledger, [
    { op: 'revise', id: 'plan1', text: 'Attack unless they have a bigger blocker' },
    { op: 'revise', id: 'plan1', text: 'Attack only with evasion' },
  ], { turn: 3, board: board(), planning: 2 }).rejected[0].error, /already has an op in this answer/);
  ledger = r.ledger;
  const plan = ledger.entries.find((e) => e.id === 'plan1');
  assert.deepEqual(plan.versions.map((v) => [v.v, v.text]), [[1, 'Attack every turn'], [2, 'Attack unless they have a bigger blocker']]);
  assert.deepEqual(plan.history.map((h) => h.op), ['establish', 'revise']);

  r = applyOps(ledger, [{ op: 'abandon', id: 'goal1', why: 'they stabilized' }, { op: 'establish', goal: 'Grind them out' }], { turn: 5, board: board(), planning: 3 });
  ledger = r.ledger;
  assert.deepEqual(ledger.entries.map((e) => [e.id, e.status]), [['goal1', 'abandoned'], ['plan1', 'abandoned'], ['goal2', 'active']]);
  assert.equal(ledger.entries[1].history.at(-1).by, 'cascade');
  assert.ok(r.applied.some((a) => a.cascade));
  r = applyOps(ledger, [{ op: 'keep', id: 'plan1' }], { turn: 6, board: board() });
  assert.match(r.rejected[0].error, /already abandoned/);
  assert.equal(applyOps(ledger, [{ op: 'establish', plan: 'New', for: 'goal2' }], { turn: 6, board: board() }).applied[0].id, 'plan2');
});

test('a plan whose card leaves is flagged once, shown, and answered by any op on that plan', () => {
  let { ledger } = applyOps(createLedger(), [
    { op: 'establish', goal: 'Race' },
    { op: 'establish', plan: 'Hold the bolt for a flier', for: 'goal1', kind: 'hold', cards: ['p3'] },
  ], { turn: 2, board: board() });
  assert.deepEqual(raiseFlags(ledger, board(), { turn: 2 }), []);
  const gone = board({ hand: [{ id: 'p8', name: 'Mountain' }], graveyard: [{ name: 'Burst Lightning' }] });
  const [flag] = raiseFlags(ledger, gone, { turn: 3, decision: 9 });
  assert.equal(flag.where, 'is in your graveyard');
  assert.deepEqual(raiseFlags(ledger, gone, { turn: 3 }), [], 'not raised twice');
  assert.match(renderLedger(ledger), /Flags:\n {2}plan1: p3 Burst Lightning is in your graveyard\./);
  assert.match(renderPlanning({ ledger, boardText: '', turn: 4 }), /Answer each flagged plan with any op/);

  ({ ledger } = applyOps(ledger, [{ op: 'keep', id: 'plan1', why: 'another one may come' }], { turn: 4, board: gone, planning: 2 }));
  assert.deepEqual(openFlags(ledger), []);
  assert.equal(ledger.flags[0].resolved_by, 'keep');
  assert.equal(ledger.flags[0].resolved_at, 2);
  assert.deepEqual(raiseFlags(ledger, gone, { turn: 5 }), [], 'a kept plan is not flagged again for the same card');
});

// ---- adherence ------------------------------------------------------------------------------

test('adherence: hold, use and protect judged from the move, apart from his own claim', () => {
  const { ledger } = applyOps(createLedger(), [
    { op: 'establish', goal: 'Race' },
    { op: 'establish', plan: 'Hold the bolt', for: 'goal1', kind: 'hold', cards: ['p3'] },
    { op: 'establish', plan: 'Keep the Challenger home', for: 'goal1', kind: 'protect', cards: ['p10'] },
  ], { turn: 2, board: board() });
  const priority = { choices: [{ id: 'p3', action: 'cast' }, { id: 'p8', action: 'land' }] };
  const verdict = (p, move) => Object.fromEntries(checkAdherence(ledger, p, move).map((v) => [v.plan, v.verdict]));

  assert.deepEqual(verdict(priority, { verb: 'mtg_choose', args: { choice: 'p3' } }), { plan1: 'contradicts', plan2: 'unrelated' });
  assert.deepEqual(verdict(priority, { verb: 'mtg_choose', args: { choice: 'p8' } }), { plan1: 'consistent', plan2: 'unrelated' });
  // Targeting a card is not casting it.
  assert.deepEqual(verdict({ choices: [{ id: 'p3' }, { id: 'p1' }] }, { verb: 'mtg_choose', args: { choice: 'p3' } }), { plan1: 'unrelated', plan2: 'unrelated' });

  const attack = { choices: [{ id: 'p10', choice_type: 'attacker' }, { id: 'all', choice_type: 'special' }] };
  assert.equal(verdict(attack, { verb: 'mtg_choose', args: { attackers: 'all' } }).plan2, 'contradicts');
  assert.equal(verdict(attack, { verb: 'mtg_pass', args: {} }).plan2, 'consistent');
  const block = { choices: [{ id: 'p10', choice_type: 'blocker' }] };
  assert.equal(verdict(block, { verb: 'mtg_choose', args: { blockers: 'p10:p50' } }).plan2, 'contradicts');

  const use = applyOps(ledger, [{ op: 'establish', plan: 'Bolt something', for: 'goal1', kind: 'use', cards: ['p3'] }], { turn: 3, board: board() }).ledger;
  const useVerdict = (move) => checkAdherence(use, priority, move).find((v) => v.plan === 'plan3').verdict;
  assert.equal(useVerdict({ verb: 'mtg_choose', args: { choice: 'p3' } }), 'consistent');
  assert.equal(useVerdict({ verb: 'mtg_pass', args: {} }), 'contradicts');
  assert.equal(useVerdict({ verb: 'mtg_choose', args: { choice: 'p8' } }), 'unrelated', 'a land first is not passing it up');

  const cast = checkAdherence(ledger, priority, { verb: 'mtg_choose', args: { choice: 'p3' } });
  assert.deepEqual(checkServes(ledger, 'plan2', cast), { serves: 'plan2', serves_valid: true, claim_mismatch: true });
  assert.deepEqual(checkServes(ledger, 'none', cast), { serves: 'none', serves_valid: true, claim_mismatch: false });
  assert.deepEqual(checkServes(ledger, 'plan9', cast), { serves: 'plan9', serves_valid: false, claim_mismatch: false });
  assert.deepEqual(checkServes(ledger, undefined, cast), { serves: null, serves_valid: null, claim_mismatch: false });
});

// ---- a planning game ------------------------------------------------------------------------

function decision(context, choices, over = {}) {
  return { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context, board: board(), choices, ...over };
}

function scriptedBridge(script) {
  let i = 0;
  return {
    bridge: {
      async call(name) {
        if (name === 'pass_priority') return script[i];
        if (name === 'choose_action') { i++; return script[i]; }
        if (name === 'get_game_history') return { history: i === 0 ? 'Turn 1 (Mage):\n  - Mage played Forest' : '', cursor: 1, event_count: i === 0 ? 1 : 0 };
        if (name === 'get_game_log') return { log: '', cursor: 1 };
        return {};
      },
    },
  };
}

test('Commander keeps its game goal across a pivot and records observed accomplishment separately from Steve’s claims', () => {
  const ledger = createLedger({ commander: true });
  const first = applyOps(ledger, [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Win with Lathril drain' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Establish two untapped Elves', criteria: [{ kind: 'control', count: 2, untapped: true, subtype: 'Elf' }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Develop mana, then deploy Elves' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Elvish Mystic', criteria: [{ kind: 'cast', name: 'Elvish Mystic' }] },
    { op: 'establish', type: 'policy', text: 'Reserve removal for threats to the setup', kind: 'open', scope: { decisions: ['target'] }, when: ['behind_on_board'] },
  ], { planning: 1, decision: 1 });
  assert.deepEqual(first.rejected, []);
  const premature = applyOps(first.ledger, [
    { op: 'complete', id: 'objective1', why: 'The creatures on the stack will resolve.' },
    { op: 'complete', id: 'task1', why: 'The opponent cast it.' },
  ], { planning: 2, decision: 2 });
  assert.equal(premature.rejected.length, 2);
  const attribution = checkServes(first.ledger, 'task1', [], { verb: 'mtg_choose', args: { blockers: 'p1:p2' } });
  assert.equal(attribution.claim_mismatch, true);
  const visible = board({ battlefield: [
    { id: 'p1', name: 'Elf Warrior Token', type_line: 'Creature — Elf Warrior', tapped: false },
    { id: 'p2', name: 'Elvish Mystic', tapped: false },
  ] });
  assert.deepEqual(observeCommander(first.ledger, { board: visible, history: '- Mage cast Elvish Mystic', decision: 2 }), []);
  const cast = observeCommander(first.ledger, { board: visible, history: '- Steve cast Elvish Mystic', decision: 3 });
  assert.deepEqual(cast.map(item => [item.id, item.verification]), [['task1', 'confirmed']]);
  visible[0].battlefield[1].type_line = 'Creature — Elf Druid';
  const met = observeCommander(first.ledger, { board: visible, decision: 4 });
  assert.equal(met[0].evidence[0].source, 'visible_board');
  // The objective was met, so its plan ended with it: completed, by cascade, with no evidence of its own.
  const plan1 = first.ledger.entries.find(entry => entry.id === 'plan1');
  assert.deepEqual([plan1.status, plan1.ending.by, plan1.ending.verification], ['completed', 'cascade', 'unverified']);
  const second = applyOps(first.ledger, [
    { op: 'fail', id: 'goal1', why: 'The drain line stalled' },
    { op: 'abandon', id: 'plan1', why: 'My pressure is better spent attacking' },
    { op: 'abandon', id: 'strategy1', why: 'Pivot to combat' },
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Win through combat', why: 'Lathril was removed; the Elves can still attack' },
  ], { planning: 2, decision: 5 });
  assert.equal(second.rejected.length, 2, 'goal1 cannot fail mid-game, and plan1 already completed with its objective');
  assert.equal(second.ledger.entries.find(entry => entry.id === 'goal1').status, 'active');
  assert.equal(second.ledger.entries.find(entry => entry.id === 'policy1').status, 'active');
  assert.equal(second.ledger.entries.find(entry => entry.id === 'plan1').ending.status, 'completed');
  assert.equal(second.ledger.entries.find(entry => entry.id === 'objective1').status, 'completed');
  assert.match(renderLedger(second.ledger), /strategy2 for goal1: Win through combat/);
  finishCommanderGoal(second.ledger, { winner: 'opponent', turn: 5, decision: 9, endReason: 'player_dead' });
  assert.equal(second.ledger.entries[0].ending.evidence[0].winner, 'opponent');
});

test('Commander loop records the pivot with the next decision and a cast as evidence', async t => {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const script = [
    decision('T1 Precombat Main (Steve)', [{ id: 'p3', name: 'Elvish Mystic', action: 'cast' }]),
    decision('T2 Precombat Main (Steve)', [{ id: 'p8', name: 'Forest', action: 'land' }]),
    { player_dead: true },
  ];
  let step = 0;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[step];
    if (name === 'choose_action') return script[++step];
    if (name === 'get_game_history') return { history: step === 1 ? '- Steve cast Elvish Mystic\n' : '', cursor: step };
    return {};
  } };
  const replies = [
    { ops: [
      { op: 'establish', type: 'strategy', for: 'goal1', text: 'Drain with Lathril' },
      { op: 'establish', type: 'objective', for: 'strategy1', text: 'Control Mystic', criteria: [{ kind: 'control', name: 'Elvish Mystic', count: 1 }] },
      { op: 'establish', type: 'plan', for: 'objective1', text: 'Develop mana and deploy Mystic' },
      { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Mystic', criteria: [{ kind: 'cast', name: 'Elvish Mystic' }] },
    ] },
    { choice: 'p3', serves: 'task1' },
    { ops: [{ op: 'abandon', id: 'strategy1', why: 'Combat gives us a better line' },
      { op: 'establish', type: 'strategy', for: 'goal1', text: 'Win through combat', why: 'Lathril is gone; the Elves can attack' }] },
    { choice: 'p8', serves: 'none' },
  ];
  const result = await playGame({ bridge, record, commander: true, captureVisibleState: true, callModel: async () => ({ content: JSON.stringify(replies.shift()) }) });
  assert.equal(replies.length, 0);
  record.finish({ winner: result.winner, totals: result.totals, ledger: result.ledger });
  const [game] = readGames(dir);
  assert.equal(game.decisions[0].planning_evidence[0].evidence[0].line, 'Steve cast Elvish Mystic');
  assert.equal(game.decisions[1].planning_evidence[0].status, 'abandoned');
  assert.equal(game.decisions[1].planning_evidence[0].decision, 2);
  assert.ok(!Object.hasOwn(game.decisions[1], 'score'));
});

test('a planning game plans once per turn, retries bad ops, checks moves, and records it all', async (t) => {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning', temperature: 0.2, opponent: 'cpu', model: 'fake' }, { dir });
  const gone = board({ hand: [{ id: 'p8', name: 'Mountain' }], graveyard: [{ name: 'Burst Lightning' }] });
  const script = [
    decision('T2 Precombat Main (Steve)', [{ id: 'p3', name: 'Burst Lightning', action: 'cast' }, { id: 'p8', name: 'Mountain', action: 'land' }]),
    decision('T2 Precombat Main (Steve)', [{ id: 'p3', name: 'Burst Lightning', action: 'cast' }]),
    decision('T3 Combat (Mage)', [{ id: 'p10', name: 'Emberheart Challenger', choice_type: 'blocker' }], { message: 'Select blockers', board: board({ is_active: false }) }),
    decision('T4 Precombat Main (Steve)', [{ id: 'p8', name: 'Mountain', action: 'land' }], { board: gone }),
    { game_over: true },
  ];
  const { bridge } = scriptedBridge(script);
  const replies = [
    // Planning, turn 2: one bad op, then fixed.
    '{"ops": [{"op": "establish", "goal": "Race them"}, {"op": "establish", "plan": "Hold the bolt", "for": "goal1", "kind": "hold", "cards": ["p20"]}]}',
    '{"ops": [{"op": "establish", "goal": "Race them", "why": "fast deck"}, {"op": "establish", "plan": "Hold the bolt for a flier", "for": "goal1", "kind": "hold", "cards": ["p3"], "why": "fliers"}]}',
    '{"choice": "p8", "why": "land first", "serves": "plan1"}',
    '{"choice": "p3", "why": "burn face", "serves": "plan1"}',
    // Planning, turn 3 (their turn): he keeps the plan; then declines to block.
    '{"ops": [{"op": "keep", "id": "plan1", "why": "still holding"}]}',
    '{"choice": "no", "why": "take it", "serves": "none"}',
    // Planning, turn 4: the bolt is gone (flagged); he gives up on the plan.
    '{"ops": [{"op": "invalidate", "id": "plan1", "why": "I already used it"}]}',
    '{"choice": "p8", "why": "land", "serves": "none"}',
  ];
  const seen = [];
  const res = await playGame({ bridge, record, mode: 'planning', startRetryMs: 1,
    callModel: async ({ messages, maxTokens }) => { seen.push({ messages, maxTokens }); return { content: replies.shift(), usage: { prompt_tokens: 100, completion_tokens: 20 } }; } });
  assert.equal(replies.length, 0);
  record.finish({ end_reason: res.endReason, winner: res.winner, totals: res.totals, ledger: res.ledger });

  // The planning call has its own primer and token budget, and was told what went wrong.
  assert.match(seen[0].messages[0].content, /this is your moment to plan/);
  assert.equal(seen[0].maxTokens, 600);
  assert.match(seen[0].messages[1].content, /=== RECENT TURNS ===\n\(Here each player.s turn counts: round N is turns 2N-1 and 2N\.\)\nTurn 1 \(Mage\):/);
  assert.match(seen[1].messages.at(-1).content, /a hold plan keeps cards in hand/);
  // Decisions carry the active ledger first; the full history never goes in.
  assert.match(seen[2].messages[1].content, /^=== GOALS & PLANS ===\nYour goals and plans:\n {2}goal1: Race them\n {4}plan1 \[hold p3 Burst Lightning\]/);
  assert.match(seen[6].messages[1].content, /Flags:\n {2}plan1: p3 Burst Lightning is in your graveyard/);
  assert.match(seen[7].messages[1].content, /^=== GOALS & PLANS ===\nYour goals and plans:\n {2}goal1: Race them\n\n=== TABLE AT A GLANCE ===[\s\S]*\n\n=== DECISION ===\n[\s\S]*\n\n=== LEGAL CHOICES/);

  const [game] = readGames(dir);
  assert.deepEqual(game.plans.map((r) => [r.turn, r.outcome]), [[2, 'planned_after_retry'], [3, 'planned'], [4, 'planned']]);
  assert.deepEqual(game.plans[2].open_flags_before, ['flag1']);
  const d = game.decisions;
  assert.deepEqual(d.map((x) => x.plan_check?.map((v) => v.verdict)), [['consistent'], ['contradicts'], ['unrelated'], []]);
  assert.deepEqual(d.map((x) => x.serves), ['plan1', 'plan1', 'none', 'none']);
  assert.equal(d[1].claim_mismatch, true);
  assert.ok(d.every((x) => x.ledger_tokens > 0));
  assert.equal(res.totals.planning.calls, 3);
  assert.equal(res.totals.planning.model_calls, 4);
  assert.equal(res.totals.model_calls, 4, 'decision calls are counted apart from planning calls');
  assert.equal(res.ledger.flags[0].resolved_by, 'invalidate');

  const [row] = summarize(readGames(dir));
  assert.equal(row.planning.calls_per_game, 3);
  assert.equal(row.planning.first_try_pct, 66.7);
  assert.equal(row.planning.tokens_per_game, 480);
  assert.deepEqual(row.planning.plan_status, { active: 0, achieved: 0, abandoned: 0, invalidated: 1 });
  assert.equal(row.planning.adherence.adherence_pct, 50);
  assert.equal(row.planning.claims.claim_mismatches, 1);
  assert.equal(row.planning.flags.answered_pct, 100);
  assert.equal(row.planning.drift_plans_per_game, 0);
  assert.deepEqual(row.planning.closures, { self: {}, after_flag: { invalidate: 1 }, cascade: 0 }, 'he closed plan1 answering its flag');
  assert.ok(Number.isFinite(row.planning.latency_ms.median));

  // The filed postgame carries his plans as his own words, before his moves.
  const convo = gameConversation(path.join(dir, game.id));
  const t2 = convo.turns.find((x) => x.kind === 'in_game' && x.game_turn === 2).content;
  assert.match(t2, /^My plans this turn:\n- set goal1: Race them, because fast deck\n- set plan1: Hold the bolt for a flier \(hold Burst Lightning\), because fliers\n\nMy moves:\n1\. \(#\d+\) land first/);
  assert.match(convo.turns.find((x) => x.kind === 'in_game' && x.game_turn === 4).content, /- gave up on plan1, because I already used it/);
});

test('recent turns: no empty notices, one line per turn, whole lines, and rounds named as rounds (2026-12-13)', async () => {
  const { historyChunk, recentWindow } = await import('../server/magic/play.mjs');
  const { whenLine } = await import('../server/magic/decide.mjs');
  // In one real game, 61 of 102 history pulls were this notice, and each one landed in his prompt.
  assert.equal(historyChunk('No game events recorded yet.'), '');
  assert.equal(historyChunk('  '), '');
  // The same turn arriving in two pulls keeps one "Turn 9 (Steve):" line.
  let text = historyChunk('Turn 9 (Steve):\n  Declare Blockers:\n    - Mage blocked Civic Wayfinder with Squelching Leeches');
  text += historyChunk('Turn 9 (Steve):\n  Combat Damage:\n    - Mage lost 2 life', text);
  text += historyChunk('Turn 10 (Mage):\n  Draw:\n    - Mage drew a card', text);
  assert.equal(text, 'Turn 9 (Steve):\n  Declare Blockers:\n    - Mage blocked Civic Wayfinder with Squelching Leeches\n  Combat Damage:\n    - Mage lost 2 life\nTurn 10 (Mage):\n  Draw:\n    - Mage drew a card\n');
  // A cut starts at a turn's own line when one fits, else at a whole line; never mid-word ("bat Main:").
  assert.equal(recentWindow(text, 60), 'Turn 10 (Mage):\n  Draw:\n    - Mage drew a card');
  assert.equal(recentWindow('Turn 3 (Steve):\n  Precombat Main:\n    - Steve played Forest\n    - Steve cast Llanowar Elves', 50), '    - Steve cast Llanowar Elves');
  assert.equal(recentWindow(text, 1000), text.trim());
  // XMage's context counts rounds; its history counts each player's turn.
  assert.equal(whenLine('T6 Precombat Main/Precombat Main (Steve) YOUR_MAIN'), 'Round 6 Precombat Main/Precombat Main (Steve) YOUR_MAIN');
  assert.equal(whenLine(''), '?');
});

test('Commander admission contract acceptance suite: policy grounding, uniqueness, proposed lifecycle, and observability', async () => {
  const { scheduleTasks } = await import('../server/magic/scheduler.mjs');
  const cmdBoard = [
    {
      is_you: true,
      name: 'Steve',
      life: 40,
      hand: [{ id: 'p3', name: 'Burst Lightning', mana_cost: '{R}' }, { id: 'p7', name: 'Llanowar Tribe', mana_cost: '{G}{G}{G}' }],
      battlefield: [
        { id: 'p10', name: 'Elvish Mystic', power: 1, toughness: 1, tapped: false },
        { id: 'p20', name: 'Forest', is_land: true, tapped: false },
      ],
      commanders: [{ id: 'p1', name: 'Ezuri, Renegade Leader' }],
    },
    {
      is_you: false,
      name: 'Mage',
      life: 40,
      hand_size: 4,
      battlefield: [{ id: 'p50', name: 'Lathril, Blade of the Elves', power: 2, toughness: 3, tapped: false }],
      commanders: [{ id: 'p50', name: 'Lathril, Blade of the Elves' }],
    },
  ];

  let ledger = createLedger({ commander: true });

  // 1 & 2. Reject "None" policy, unscoped policy, missing condition.when, and unrestricted priority open policy.
  const badPolicies = applyOps(ledger, [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide with Elves' },
    { op: 'establish', type: 'policy', text: 'None', kind: 'open', scope: { decisions: ['declare_blockers'] }, when: ['early_game'] },
    { op: 'establish', type: 'policy', text: 'Hold Burst Lightning', kind: 'hold', release: { mana: 20 }, cards: ['p3'], when: ['early_game'] },
    { op: 'establish', type: 'policy', text: 'Hold Burst Lightning', kind: 'hold', release: { mana: 20 }, cards: ['p3'], scope: { decisions: ['priority'] } },
    { op: 'establish', type: 'policy', text: 'Play smart', kind: 'open', scope: { decisions: ['priority'] }, when: ['early_game'] },
  ], { turn: 1, board: cmdBoard, planning: 1 });
  assert.equal(badPolicies.rejected.length, 4);
  assert.deepEqual(badPolicies.rejected[0].fields, ['text']);
  assert.deepEqual(badPolicies.rejected[1].fields, ['scope.decisions']);
  assert.deepEqual(badPolicies.rejected[2].fields, ['condition.when']);
  assert.deepEqual(badPolicies.rejected[3].fields, ['kind', 'scope.cards', 'scope.decisions']);
  assert.equal(badPolicies.applied.length, 1);
  assert.equal(badPolicies.applied[0].admission, 'accepted');
  assert.ok(badPolicies.applied[0].grounding);
  ledger = badPolicies.ledger;

  // 5. Reject protecting opposing commander or controlling opposing commander without gain-control intent;
  // allow gain-control intent; emit non-blocking grounding_warnings for text-only opposing card mention.
  const badGrounding = applyOps(ledger, [
    { op: 'establish', type: 'policy', text: 'Protect Lathril', kind: 'protect', cards: ['p50'], scope: { decisions: ['declare_attackers'] }, when: ['early_game'] },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Enable Lathril', criteria: [{ kind: 'control', name: 'Lathril, Blade of the Elves', count: 1 }] },
    { op: 'establish', type: 'objective', id: 'steal', for: 'strategy1', text: 'Steal Lathril with Control Magic', criteria: [{ kind: 'control', name: 'Lathril, Blade of the Elves', count: 1 }] },
    // Environment 41: after the refused objective above, "objective1" would be a guess at the numbering; a label isn't.
    { op: 'establish', type: 'plan', for: 'steal', text: 'Ramp while watching Lathril, Blade of the Elves' },
  ], { turn: 1, board: cmdBoard, planning: 2 });
  assert.equal(badGrounding.rejected.length, 2);
  assert.deepEqual(badGrounding.rejected[1].fields, ['criteria']);
  assert.equal(badGrounding.applied.some(a => a.id === 'plan1' && a.grounding_warnings?.length > 0), true);
  ledger = badGrounding.ledger;

  // 6. Objective without a plan stays proposed (bounded by proposed cap 3); attaching a plan promotes it.
  const propRes = applyOps(ledger, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Two creatures', criteria: [{ kind: 'control', type: 'creature', count: 2 }] },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Three creatures', criteria: [{ kind: 'control', type: 'creature', count: 3 }] },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Four creatures', criteria: [{ kind: 'control', type: 'creature', count: 4 }] },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Five creatures', criteria: [{ kind: 'control', type: 'creature', count: 5 }] },
  ], { turn: 2, board: cmdBoard, planning: 3 });
  assert.equal(propRes.rejected.length, 1, '4th proposed objective exceeds proposed cap of 3');
  assert.equal(propRes.applied[0].admission, 'proposed');
  assert.deepEqual(propRes.applied[0].missing_requirements, ['active_plan']);
  ledger = propRes.ledger;

  // 3. Duplicate objective reuses existing entry before capacity checks; attaching a plan promotes objective2.
  const promoAndDup = applyOps(ledger, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Two creatures again', criteria: [{ kind: 'control', type: 'creature', count: 2 }] },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Deploy Elf bodies', requires: ['p10'] },
  ], { turn: 2, board: cmdBoard, planning: 4 });
  assert.deepEqual(promoAndDup.rejected, []);
  assert.equal(promoAndDup.applied[0].admission, 'deduplicated');
  assert.equal(promoAndDup.applied[0].id, 'objective2');
  assert.equal(promoAndDup.applied.some(a => a.op === 'promote' && a.id === 'objective2' && a.admission === 'promoted'), true);
  ledger = promoAndDup.ledger;

  // 4. Policy deduplication (exact match reuses; differing lifetime/exception is distinct) & conflict detection.
  const polRes = applyOps(ledger, [
    { op: 'establish', type: 'policy', text: 'Hold Burst Lightning', kind: 'hold', release: { mana: 20 }, cards: ['p3'], scope: { decisions: ['priority'] }, when: ['early_game'], bind: 'game' },
    { op: 'establish', type: 'policy', text: 'Hold Burst Lightning', kind: 'hold', release: { mana: 20 }, cards: ['p3'], scope: { decisions: ['priority'] }, when: ['early_game'], bind: 'game' },
    { op: 'establish', type: 'policy', text: 'Hold Burst Lightning this turn', kind: 'hold', release: { mana: 20 }, cards: ['p3'], scope: { decisions: ['priority'] }, when: ['early_game'], bind: 'turn' },
    { op: 'establish', type: 'policy', text: 'Cast Burst Lightning now', kind: 'use', cards: ['p3'], scope: { decisions: ['priority'] }, when: ['early_game'], bind: 'game' },
  ], { turn: 2, board: cmdBoard, planning: 5 });
  // Environment 66: a second hold on a card already held is refused (revise the first); an exact repeat still dedupes.
  assert.equal(polRes.rejected.length, 2);
  assert.match(polRes.rejected[0].error, /p3 Burst Lightning is already held by policy1/u);
  const conflict = polRes.rejected.find(r => r.admission === 'conflicted');
  assert.deepEqual(conflict.conflicts_with, ['policy1']);
  assert.deepEqual(conflict.conflicting_scopes, ['priority']);
  assert.equal(polRes.applied[1].admission, 'deduplicated');
  assert.equal(polRes.applied[1].id, 'policy1');
  ledger = polRes.ledger;

  // 7 & 8. Future task lacking current mana is blocked (not rejected); valid-but-poor plan is admitted.
  const futureAndPoor = applyOps(ledger, [
    { op: 'establish', type: 'task', for: 'plan2', text: 'Cast Llanowar Tribe', criteria: [{ kind: 'cast', name: 'Llanowar Tribe' }] },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Skip land drops and pass forever' },
  ], { turn: 2, board: cmdBoard, planning: 6 });
  assert.deepEqual(futureAndPoor.rejected, []);
  assert.equal(futureAndPoor.applied[1].admission, 'accepted');
  const sched = scheduleTasks(futureAndPoor.ledger, { board: cmdBoard, choices: [{ id: 'p20', action: 'land' }] });
  assert.equal(sched.tasks[0].status, 'blocked');
  assert.match(sched.tasks[0].reason, /needs 3 mana/);
  ledger = futureAndPoor.ledger;

  // 9. Losing supporting plans demotes active objective back to proposed; parent invalidation cascades.
  const demoteRes = applyOps(ledger, [
    { op: 'abandon', id: 'plan2', why: 'Changed approach' },
    { op: 'abandon', id: 'plan3', why: 'Changed approach' },
  ], { turn: 3, board: cmdBoard, planning: 7 });
  assert.equal(demoteRes.applied.some(a => a.op === 'demote' && a.id === 'objective2' && a.admission === 'demoted'), true);
  assert.equal(demoteRes.ledger.entries.find(e => e.id === 'objective2').status, 'proposed');

  // 10. Policy subject leaving applicable zone flags the policy.
  const leftBoard = structuredClone(cmdBoard);
  leftBoard[0].hand = [];
  const flags = raiseFlags(ledger, leftBoard, { turn: 3, decision: 10 });
  assert.equal(flags.some(f => f.plan === 'policy1'), true);
});

test('an objective the engine completes takes its plan and tasks with it, and a leftover orphan cannot jam planning', () => {
  // Game 2026-12-17_15-26-42 (Urza Tron): the engine completed objective2 when Urza's Mine landed, plan3 stayed open
  // under it, and every later planning answer (51 of them) was rolled back for plan3's sake.
  const tron = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Assemble Tron, then deploy threats' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Control three lands', criteria: [{ kind: 'control', type: 'land', count: 3 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Play the missing Urza land' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Sowing Mycospawn', criteria: [{ kind: 'cast', name: 'Sowing Mycospawn' }] },
  ], { turn: 3, planning: 1 });
  assert.deepEqual(tron.rejected, []);
  const lands = board({ battlefield: ['Urza\'s Tower', 'Urza\'s Power Plant', 'Urza\'s Mine']
    .map((name, i) => ({ id: `p${i + 1}`, name, type_line: 'Land — Urza\'s', tapped: false })) });
  const done = observeCommander(tron.ledger, { board: lands, turn: 4, decision: 50 });
  const status = id => tron.ledger.entries.find(entry => entry.id === id);
  assert.deepEqual(done.map(item => [item.id, item.status, item.by]),
    [['objective1', 'completed', 'engine'], ['plan1', 'completed', 'cascade'], ['task1', 'completed', 'cascade']]);
  assert.equal(status('task1').ending.verification, 'unverified', 'the task has no evidence of its own');
  assert.equal(status('strategy1').status, 'active');

  const next = applyOps(tron.ledger, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Control five lands', criteria: [{ kind: 'control', type: 'land', count: 5 }] },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Cast Mycospawn for a land' },
  ], { turn: 4, planning: 2 });
  assert.deepEqual(next.rejected, []);

  // A ledger from before the fix: the plan is still open under a completed objective. The answer is still taken.
  const jammed = structuredClone(tron.ledger);
  for (const id of ['plan1', 'task1']) Object.assign(jammed.entries.find(entry => entry.id === id), { status: 'active', ending: undefined });
  const repaired = applyOps(jammed, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Control five lands', criteria: [{ kind: 'control', type: 'land', count: 5 }] },
    { op: 'establish', type: 'plan', for: 'objective2', text: 'Cast Mycospawn for a land' },
  ], { turn: 4, planning: 2 });
  assert.deepEqual(repaired.rejected, []);
  assert.deepEqual(repaired.applied.filter(item => item.repair).map(item => [item.id, item.op]),
    [['plan1', 'completed'], ['task1', 'completed']]);

  // Abandoning is a different ending from completing, and it passes down as abandoned.
  const pivot = applyOps(next.ledger, [{ op: 'abandon', id: 'strategy1', why: 'They have a counterspell up' }], { turn: 5, planning: 3 });
  assert.deepEqual(['objective2', 'plan2'].map(id => pivot.ledger.entries.find(entry => entry.id === id).status), ['abandoned', 'abandoned']);
  assert.equal(pivot.ledger.entries.find(entry => entry.id === 'plan1').status, 'completed', 'earlier endings stay as they were');
});

test('a failed planning call waits for a new turn or a new planning change instead of re-running every decision', async t => {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const mystic = board({ battlefield: [{ id: 'p5', name: 'Elvish Mystic', power: 1, toughness: 1 }] });
  const choose = [{ id: 'p8', name: 'Mountain', action: 'land' }];
  const { bridge } = scriptedBridge([
    decision('T1 Precombat Main (Steve)', choose),
    decision('T1 Precombat Main (Steve)', choose, { board: mystic }),   // objective met: planning is due
    decision('T1 Combat (Steve)', choose, { board: mystic }),           // same turn, nothing new: no retry
    decision('T1 End (Steve)', choose, { board: mystic }),
    decision('T2 Precombat Main (Steve)', choose, { board: mystic }),   // a new turn: one more try
    { game_over: true },
  ]);
  const planningCalls = [];
  const callModel = async ({ messages }) => {
    const text = messages.map(m => m.content).join('\n');
    if (/"ops"/u.test(text)) {
      planningCalls.push(planningCalls.length);
      return { content: JSON.stringify(planningCalls.length === 1 ? { ops: [
        { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide' },
        { op: 'establish', type: 'objective', for: 'strategy1', text: 'Get Mystic out', criteria: [{ kind: 'control', name: 'Elvish Mystic', count: 1 }] },
        { op: 'establish', type: 'plan', for: 'objective1', text: 'Cast Mystic' },
      ] } : { ops: [{ op: 'establish', type: 'objective', for: 'nowhere', text: 'Broken' }] }) };
    }
    return { content: JSON.stringify({ choice: 'p8' }) };
  };
  await playGame({ bridge, record, commander: true, callModel });
  record.finish({ winner: null });
  const [game] = readGames(dir);
  assert.deepEqual(game.plans.map(row => [row.turn, row.trigger.reason, row.outcome]), [
    [1, 'required_context_available', 'planned'],
    [1, 'objective_changed', 'plan_failed'],
    [2, 'objective_changed', 'plan_failed'],
  ]);
});

test('feasibility counts what each land taps for from its own text, Tron and colors included', async () => {
  const { landMana, landPaymentGap, renderTurnFeasibility } = await import('../server/magic/decide.mjs');
  const land = (id, name, rules) => ({ id, name, rules, card_types: ['Land'], tapped: false });
  const tower = land('p23', 'Urza\'s Tower', ['{T}: Add {C}. If you control an Urza\'s Mine and an Urza\'s Power-Plant, add {C}{C}{C} instead.']);
  const plant = land('p22', 'Urza\'s Power Plant', ['{T}: Add {C}. If you control an Urza\'s Mine and an Urza\'s Tower, add {C}{C} instead.']);
  const mine = land('p16', 'Urza\'s Mine', ['{T}: Add {C}. If you control an Urza\'s Power-Plant and an Urza\'s Tower, add {C}{C} instead.']);
  const labyrinth = land('p21', 'Ugin\'s Labyrinth', ['{T}: Add {C}. If a card is exiled with {this}, add {C}{C} instead.']);
  assert.equal(landMana(tower, [tower, plant]).amount, 1, 'no Tron without the Mine');
  assert.equal(landMana(tower, [tower, plant, mine]).amount, 3, 'Power-Plant matches XMage\'s "Power Plant"');
  assert.match(landMana(labyrinth, [labyrinth]).condition, /not visible/u);
  assert.deepEqual(landMana(land('p1', 'Llanowar Wastes', ['{T}: Add {C}.', '{T}: Add {B} or {G}. {this} deals 1 damage to you.']), []).colors, ['C', 'B', 'G']);
  assert.deepEqual(landMana(land('p2', 'Command Tower', ['{T}: Add one mana of any color in your commander\'s color identity.']), []), null,
    'a phrase it cannot read is left uncounted, not guessed');
  assert.deepEqual(landMana({ id: 'p3', name: 'Forest' }, []), { id: 'p3', name: 'Forest', amount: 1, colors: ['G'] });
  const temple = landMana(land('p11', 'Eldrazi Temple', ['{T}: Add {C}.', '{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.']), []);
  assert.equal(temple.amount, 1, 'restricted mana is not counted for anything');
  assert.match(temple.condition, /\{C\}\{C\} only to cast colorless Eldrazi spells/u);
  assert.deepEqual(landPaymentGap('{3}{G}', [landMana(tower, [tower, plant, mine])]), ['G']);
  assert.deepEqual(landPaymentGap('{3}{G}', [landMana(tower, [tower, plant, mine]), { amount: 1, colors: ['G'] }]), []);

  // The Urza Tron board from game 2026-12-17_15-26-42, decision 50.
  const text = renderTurnFeasibility({
    action_pending: true, response_type: 'select', message: 'Play spells and abilities', context: 'T4 Precombat Main (Steve)',
    choices: [{ id: 'p16', name: 'Urza\'s Mine', action: 'land' }],
    board: [{ name: 'Steve', is_you: true, is_active: true, life: 20, battlefield: [labyrinth, plant, tower],
      hand: [{ ...mine, is_land: true }, { id: 'p41', name: 'Sowing Mycospawn', mana_cost: '{3}{G}' }] },
    { name: 'Mage', life: 20, battlefield: [] }],
  });
  assert.match(text, /untapped lands make up to 3 mana now/u);
  assert.match(text, /after playing p16 Urza's Mine: up to 8 \(makes C; no W\/U\/B\/R\/G\)/u);
  assert.match(text, /p41 Sowing Mycospawn \{3\}\{G\}: not payable from your lands — none of them make G\./u);
});

// ---- environment 29: the planner contract, from 70 planning calls in four Jund games (2026-12-17) ----------------

test('a kind put in strength is named as a kind, and defend keeps a creature home to block', async () => {
  const { evaluateMechanicalConstraint } = await import('../server/magic/plans.mjs');
  const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize, then win' };
  const scope = { decisions: ['priority', 'declare_attackers', 'declare_blockers'] };
  const copied = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'policy', text: 'Keep Challenger home', strength: 'protect', kind: 'protect', cards: ['p10'], scope, when: ['behind_on_board'] },
  ], { turn: 1, board: board(), planning: 1 });
  assert.match(copied.rejected[0].error, /"strength" is how firmly the policy binds: forbid, require, or prefer\. "protect" is a kind; it belongs in "kind"\./u);

  const held = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'policy', text: 'Keep Challenger to block', strength: 'prefer', kind: 'hold', release: { mana: 20 }, cards: ['p10'], scope, when: ['behind_on_board'] },
  ], { turn: 1, board: board(), planning: 1 });
  assert.match(held.rejected[0].error, /is on the battlefield \(protect keeps a creature out of combat; defend keeps it home to block\)/u);

  const defend = applyOps(createLedger({ commander: true }), [strategy,
    { op: 'establish', type: 'policy', text: 'Keep Challenger home to block', kind: 'defend', cards: ['p10'], scope, when: ['behind_on_board'] },
    { op: 'establish', type: 'policy', text: 'Keep Burst Lightning home', kind: 'defend', cards: ['p3'], scope, when: ['behind_on_board'] },
  ], { turn: 1, board: board(), planning: 1 });
  assert.equal(defend.rejected.length, 1, 'a hand card cannot defend');
  assert.match(defend.rejected[0].error, /a defend plan keeps creatures home to block; p3 Burst Lightning is not a creature you control/u);
  const policy = defend.ledger.entries.find(e => e.type === 'policy' && e.status === 'active');
  const v = policy.versions.at(-1);
  assert.equal(v.constraint?.strength ?? v.strength, 'forbid', 'defend forbids, like protect');

  const attack = { choices: [{ id: 'p10', choice_type: 'attacker' }] };
  const block = { choices: [{ id: 'p10', choice_type: 'blocker' }] };
  assert.equal(evaluateMechanicalConstraint(v, attack, { verb: 'mtg_choose', args: { attackers: 'p10' } }).verdict, 'contradicts');
  assert.equal(evaluateMechanicalConstraint(v, attack, { verb: 'mtg_pass', args: {} }).verdict, 'consistent', 'staying home carries it out');
  assert.equal(evaluateMechanicalConstraint(v, block, { verb: 'mtg_choose', args: { blockers: 'p10:p50' } }).verdict, 'consistent', 'blocking carries it out');
  assert.equal(evaluateMechanicalConstraint({ kind: 'protect', cards: [{ id: 'p10' }] }, block, { verb: 'mtg_choose', args: { blockers: 'p10:p50' } }).verdict,
    'contradicts', 'protect still keeps it out of blocks');
});

test('control counts by name over type, says "at most" with max, and can count the opponent', async () => {
  const { scheduleTasks } = await import('../server/magic/scheduler.mjs');
  const voice = { id: 'p50', name: 'Voice of Victory', power: 1, toughness: 3, type_line: 'Creature — Mouse Bard' };
  const withVoice = [me(), { ...them, battlefield: [voice] }];
  const objective = (criteria) => ({ op: 'establish', type: 'objective', for: 'strategy1', text: 'Shape the board', criteria });
  const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize, then win' };
  const check = (criteria) => applyOps(createLedger({ commander: true }), [strategy, objective(criteria)], { turn: 1, board: withVoice, planning: 1 });

  const both = check([{ kind: 'control', name: 'Emberheart Challenger', type: 'creature', count: 2 }]);
  assert.deepEqual(both.rejected, []);
  assert.deepEqual(both.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria,
    [{ kind: 'control', name: 'Emberheart Challenger', count: 2, untapped: false, exclude: '', normalized: 'type "creature" not counted: name is narrower' }], 'the name counts; the type is dropped');
  // Environment 38: "count": 0 is read as "max": 0 and says so; the opposing-card guard still applies.
  const none = check([{ kind: 'control', player: 'opponent', name: 'Voice of Victory', count: 0 }]);
  assert.deepEqual(none.rejected, []);
  assert.deepEqual(none.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria,
    [{ kind: 'control', player: 'opponent', name: 'Voice of Victory', max: 0, untapped: false, exclude: '', normalized: 'count 0 read as max 0' }]);
  const noneStr = check([{ kind: 'control', player: 'opponent', name: 'Voice of Victory', count: '0' }]);
  assert.deepEqual(noneStr.rejected, []);
  assert.deepEqual(noneStr.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria,
    [{ kind: 'control', player: 'opponent', name: 'Voice of Victory', max: 0, untapped: false, exclude: '', normalized: 'count 0 read as max 0' }]);
  // Environment 46: that is removal missing "player". Environment 89: only they have it, so it is read as theirs.
  const noPlayer = check([{ kind: 'control', name: 'Voice of Victory', count: 0 }]);
  assert.deepEqual(noPlayer.rejected, []);
  assert.equal(noPlayer.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria[0].player, 'opponent');
  assert.match(check([{ kind: 'control', type: 'creature', count: 1, max: 2 }]).rejected[0].error, /"count" \(at least, 1 to 100\) or "max" \(at most, 0 to 100\)/u);
  // Four-player Commander (2026-12-21): an opponent's name is an opponent; anyone else is refused by naming who is there.
  assert.match(check([{ kind: 'control', type: 'creature', count: 1, player: 'Nobody' }]).rejected[0].error, /"Nobody" is not an opponent at this table/u);

  const removal = applyOps(createLedger({ commander: true }), [strategy,
    objective([{ kind: 'control', player: 'opponent', name: 'Voice of Victory', max: 0 }]),
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Remove Voice before it shuts off my instants' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Kill Voice of Victory', criteria: [{ kind: 'control', player: 'opponent', name: 'Voice of Victory', max: 0 }] },
  ], { turn: 1, board: withVoice, planning: 1 });
  assert.deepEqual(removal.rejected, [], 'naming their card is fine when the criterion counts their side');
  const task = scheduleTasks(removal.ledger, { board: withVoice, choices: [{ id: 'p3', name: 'Burst Lightning', action: 'cast' }] }).tasks[0];
  assert.deepEqual([task.status, task.reason], ['pursuing', 'the board has not reached it yet']);
  assert.deepEqual(observeCommander(removal.ledger, { board: withVoice, decision: 5 }), [], 'not met while Voice is there');
  const gone = observeCommander(removal.ledger, { board: [me(), { ...them, battlefield: [] }], decision: 6 });
  assert.deepEqual(gone.map(x => x.id).sort(), ['objective1', 'plan1', 'task1'], 'its plan closes with it');
  assert.deepEqual(gone.find(x => x.id === 'objective1').evidence[0].cards, []);
});

test('a type with a subtype counts by the subtype', () => {
  const r = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Make an Insect', criteria: [{ kind: 'control', type: 'creature', subtype: 'Insect', count: 1 }] },
  ], { turn: 1, board: board(), planning: 1 });
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.ledger.entries.find(e => e.id === 'objective1').versions.at(-1).criteria,
    [{ kind: 'control', subtype: 'Insect', count: 1, untapped: false, exclude: '', normalized: 'type "creature" not counted: subtype is narrower' }]);
});

test('env 34 end to end: a uses task is ready, his attempt diverges at the ability question, and the stack never proves it resolved', async (t) => {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning', temperature: 0.2, opponent: 'cpu', model: 'fake' }, { dir });
  const GRIST = 'Grist, the Hunger Tide';
  const withGrist = board({ battlefield: [{ id: 'p23', name: GRIST, loyalty: 4 }, { id: 'p20', name: 'Sacred Foundry', is_land: true }] });
  const PLUS = '+1: Create a 1/1 black and green Insect creature token, then mill a card.';
  const MINUS = '-2: You may sacrifice a creature. When you do, destroy target creature or planeswalker.';
  const main = (over = {}) => decision('T5 Precombat Main (Steve)', [{ id: 'p23', name: GRIST, action: 'activate', playable_abilities: [PLUS, MINUS] }], { board: withGrist, ...over });
  const script = [
    main(),
    { action_pending: true, action_type: 'GAME_CHOOSE_ABILITY', response_type: 'select', message: `Choose spell or ability to play: ${GRIST}`, context: 'T5 Precombat Main (Steve)',
      board: withGrist, choices: [{ index: 0, description: PLUS }, { index: 1, description: MINUS }] },
    main({ stack: [{ owner: 'Steve', name: GRIST }], choices: [] }),
    main({ stack: [], choices: [] }),
    { game_over: true },
  ];
  let i = 0;
  const logs = { 2: `Steve activated ${GRIST}'s ability`, 3: 'A spell was countered' };
  const sent = new Set();
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { i++; return script[i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') { const log = !sent.has(i) && logs[i] ? logs[i] : ''; sent.add(i); return { log, cursor: i }; }
    return {};
  } };
  const replies = [
    { ops: [
      { op: 'establish', type: 'strategy', for: 'goal1', text: 'Grind with Grist' },
      { op: 'establish', type: 'objective', for: 'strategy1', text: 'Board of Insects', criteria: [{ kind: 'control', subtype: 'Insect', count: 3 }] },
      { op: 'establish', type: 'plan', for: 'objective1', text: 'Grist answers threats' },
      { op: 'establish', type: 'task', for: 'plan1', text: 'Grist -2 on their best creature', uses: { card: GRIST, id: 'p23', ability: '-2' },
        criteria: [{ kind: 'control', subtype: 'Insect', count: 3 }] },
    ] },
    { choice: 'p23', serves: 'task1', why: 'Use Grist' },
    { choice: '0', serves: 'task1', why: 'Make an Insect instead' },
  ];
  const result = await playGame({ bridge, record, commander: true, captureVisibleState: true, callModel: async () => ({ content: JSON.stringify(replies.shift() ?? { choice: 'no' }) }) });
  record.finish({ winner: result.winner, totals: result.totals, ledger: result.ledger, attempts: result.attempts });
  const [game] = readGames(dir);
  const [first, second, third, fourth] = game.decisions;
  assert.match(first.schedule.tracker.join('\n'), /▶ ready: task1 Grist -2 on their best creature \[Grist, the Hunger Tide p23: -2\] → "p23"/u);
  assert.deepEqual([first.execution.id, first.execution.step, first.execution.credited], ['x1', 'start', true]);
  assert.deepEqual([second.execution.step, second.execution.credited, second.execution.divergence.intended], ['ability', false, '-2']);
  assert.match(second.execution.divergence.chose, /^\+1:/u);
  assert.equal(third.execution_closed, undefined, 'on the stack is not closed');
  assert.deepEqual(fourth.execution_closed.map(a => [a.id, a.result]), [['x1', 'unknown']]);
  assert.deepEqual([result.totals.tasks.attempts, result.totals.tasks.divergences, result.totals.tasks.attempt_results], [1, 1, { unknown: 1 }]);
  assert.match(result.attempts[0].notes.at(-1), /A spell was countered/u);
});

test('env 35: a new strategy after the first needs a why saying what changed', () => {
  const first = applyOps(createLedger({ commander: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Race them' }], { planning: 1, decision: 1 });
  assert.deepEqual(first.rejected, []);
  const close = { op: 'abandon', id: 'strategy1', why: 'Racing loses to two Lords' };
  const bare = applyOps(first.ledger, [close, { op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize instead' }], { planning: 2, decision: 5 });
  assert.equal(bare.rejected.length, 1);
  assert.match(JSON.stringify(bare.rejected), /give \\"why\\" saying what changed/);
  const reasoned = applyOps(first.ledger, [close, { op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize instead', why: 'They cast two Lords and I am at 5' }], { planning: 2, decision: 5 });
  assert.deepEqual(reasoned.rejected, []);
});

test('env 38 end to end: a broken op is quoted in the retry, good ops are kept, and an identical resubmission is named', async (t) => {
  const dir = tempDir(t);
  const record = createGameRecord({ mode: 'planning', temperature: 0.2, opponent: 'cpu', model: 'fake' }, { dir });
  const script = [
    decision('T2 Precombat Main (Steve)', [{ id: 'p8', name: 'Mountain', action: 'land' }]),
    { game_over: true },
  ];
  const { bridge } = scriptedBridge(script);
  const broken = '{"ops": [{"op": "establish", "goal": "Race them", "why": "fast deck"}, {"op": "establish", "plan": "Burn", "for": "goal1", "criteria": [{"kind": "control", "life_total", "max": 0}]}]}';
  const replies = [broken, broken, '{"choice": "p8", "why": "land", "serves": "none"}'];
  const seen = [];
  const res = await playGame({ bridge, record, mode: 'planning', startRetryMs: 1,
    callModel: async ({ messages }) => { seen.push(messages); return { content: replies.shift(), usage: { prompt_tokens: 100, completion_tokens: 20 } }; } });
  record.finish({ end_reason: res.endReason, winner: res.winner, totals: res.totals, ledger: res.ledger });
  assert.equal(replies.length, 0);
  const retry = seen[1].at(-1).content;
  assert.match(retry, /^Op 2 isn't valid JSON: \{"op": "establish", "plan": "Burn"/);
  assert.match(retry, /"life_total" has no value: every key needs one/);
  assert.match(retry, /a life total is its own criterion: \{"kind": "life", "player": "opponent", "max": 0\}/);
  const [game] = readGames(dir);
  const [first, second] = game.plans[0].attempts;
  assert.deepEqual([first.salvaged?.kept, first.salvaged?.broken.length, first.repeat ?? false], [1, 1, false]);
  assert.equal(second.repeat, true, 'the same reply twice is named');
  assert.equal(game.plans[0].outcome, 'partial', 'the goal that parsed is kept');
  assert.deepEqual(game.plans[0].applied.map(x => x.text), ['Race them']);
});

test('already-met criteria are rejected on establish, and counters tracks Station thresholds', () => {
  const hearthhull = (charge = 0) => ({
    id: 'p4', name: 'Hearthhull, the Worldseed',
    counters: charge ? [{ name: 'charge', count: charge }] : [],
    rules: ['Station', 'STATION 2+: {1}, {T}, Sacrifice a land: Draw two cards.', 'Commander'],
  });
  const board0 = [{ ...me(), battlefield: [hearthhull(0)] }, them];
  const board2 = [{ ...me(), battlefield: [hearthhull(2)] }, them];

  // Missing parent error uses "strategies", not "strategys".
  const badParent = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Station Hearthhull' },
    { op: 'establish', type: 'objective', for: 'p4', text: 'Reach Station 2+', criteria: [{ kind: 'counters', name: 'Hearthhull, the Worldseed', counter: 'charge', min: 2 }] },
  ], { turn: 3, board: board0, planning: 1 });
  assert.match(badParent.rejected[0].error, /Open strategies:/u);
  // Environment 82: the type word itself, with exactly one strategy open, is that strategy.
  const typeWord = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Station Hearthhull' },
    { op: 'establish', type: 'objective', for: 'strategy', text: 'Reach Station 2+', criteria: [{ kind: 'counters', name: 'Hearthhull, the Worldseed', counter: 'charge', min: 2 }] },
  ], { turn: 3, board: board0, planning: 1 });
  assert.deepEqual(typeWord.rejected, []);
  assert.equal(typeWord.ledger.entries.find(e => e.type === 'objective').parent, 'strategy1');

  // Already-satisfied control criterion is rejected instead of silently auto-closing.
  const alreadyMet = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Station Hearthhull' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Reach Station 2+', criteria: [{ kind: 'control', name: 'Hearthhull, the Worldseed', count: 1 }] },
  ], { turn: 3, board: board0, planning: 1 });
  assert.equal(alreadyMet.rejected.length, 1);
  assert.match(alreadyMet.rejected[0].error, /already met right now.*you already control 1 Hearthhull, the Worldseed/u);

  // counters criterion is accepted while at 0, stays open on observeCommander, and completes at 2.
  const ok = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Station Hearthhull' },
    { op: 'establish', type: 'objective', id: 'obj_st2', for: 'strategy1', text: 'Reach Station 2+', criteria: [{ kind: 'counters', name: 'Hearthhull, the Worldseed', counter: 'charge', min: 2 }] },
    { op: 'establish', type: 'plan', for: 'obj_st2', text: 'Tap creatures to Station Hearthhull' },
  ], { turn: 3, board: board0, planning: 1 });
  assert.deepEqual(ok.rejected, []);
  assert.equal(observeCommander(ok.ledger, { board: board0, turn: 3, decision: 30 }).length, 0);
  const done = observeCommander(ok.ledger, { board: board2, turn: 4, decision: 40 });
  assert.equal(done.some(e => e.id === 'objective1'), true);
});

test('coaching trigger fires only for actionable directives, and landLabel surfaces zero storage counters', async () => {
  const { commanderPlanningTrigger, isActionableCoaching } = await import('../server/magic/play.mjs');
  const { landLabel } = await import('../server/magic/static-facts.mjs');

  // Ordinary questions do NOT invoke planning.
  assert.equal(isActionableCoaching('why did you do that?'), false);
  assert.equal(isActionableCoaching('whats p46?'), false);
  // Actionable coaching directives DO invoke planning.
  assert.equal(isActionableCoaching('you have no storage counters, cast Zhulodok instead'), true);
  assert.equal(isActionableCoaching('use your ornithopter next time when you pay for the spell'), true);

  const p = {
    action_pending: true,
    action_type: 'GAME_SELECT',
    message: 'Play spells and abilities',
    context: 'T7 Precombat Main (Steve)',
    board: [{ is_you: true, name: 'Steve', hand: [] }],
  };
  assert.equal(commanderPlanningTrigger(p, { ready: true, lastReview: 7, coachMessages: [] }).status, 'current');
  const trig = commanderPlanningTrigger(p, { ready: true, lastReview: 7, coachMessages: ['cast Zhulodok instead'] });
  assert.equal(trig.status, 'triggered');
  assert.equal(trig.reason, 'coach_chat');
  assert.deepEqual(trig.coach_messages, ['cast Zhulodok instead']);

  // Zero storage counters are shown explicitly on counter-dependent lands; plain lands stay clean.
  const mring = {
    id: 'p15',
    name: 'Mage-Ring Network',
    rules: ['{T}: Add {C}.', '{1}, {T}: Put a storage counter on {this}.', '{T}, Remove any number of storage counters from {this}: Add {C} for each storage counter removed this way.'],
  };
  assert.equal(landLabel(mring), 'p15 Mage-Ring Network [counters {"storage":0}]');
  assert.equal(landLabel({ id: 'p18', name: 'Wastes', rules: ['{T}: Add {C}.'] }), 'p18 Wastes');
});
