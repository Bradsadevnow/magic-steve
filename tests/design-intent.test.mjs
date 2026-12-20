// Environment 58 (Brad, 2026-12-20): deck design intent reaches the Commander planner when he forms or reconsiders a
// strategy, beliefs from play still never do, and a strategy names the assumptions it relies on.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { designIntentFrom, renderDesignIntent, strategicPlanningReason } from '../server/magic/design-intent.mjs';
import { applyOps, assessStrategyAssumptions, createLedger, openFlags, renderLedger } from '../server/magic/plans.mjs';
import { commanderPlanningTrigger, playGame } from '../server/magic/play.mjs';
import { sourceOf } from '../server/magic/lessons.mjs';
import { DECK_CATEGORIES } from '../server/memory-extraction.mjs';

const brewRefs = '[{"activity_id":"magic_workshop"}]';
const playRefs = '[{"activity_id":"magic_play"}]';
const items = [
  { fact_id: 4, fact: 'Steve believes the deck wins through landfall damage, with Korvold as the backup route.', category: 'game_plan', activity_refs_json: brewRefs },
  { fact_id: 2, fact: 'Steve believes the deck leaves out counterspells on purpose: it answers threats on the board.', category: 'design', activity_refs_json: brewRefs },
  { fact_id: 7, fact: 'Steve believes Lotus Cobra and Tireless Tracker pull ahead together.', category: 'synergy', activity_refs_json: brewRefs },
  { fact_id: 9, fact: 'From play: Steve lost when he raced a flyer deck.', category: 'game_plan', activity_refs_json: playRefs },
  { fact_id: 11, fact: 'Steve believes Avenger of Zendikar must be protected first.', category: 'threats', activity_refs_json: brewRefs },
];

test('design intent is Brew beliefs in the strategic categories, never beliefs from play', () => {
  const intent = designIntentFrom(items);
  assert.deepEqual(intent.map(m => m.id), [2, 4, 11], 'design, game_plan, threats; synergy is tactical and the play belief is excluded');
  assert.equal(designIntentFrom([]).length, 0);
  assert.equal(sourceOf({ category: 'design' }), 'brew');
  assert.equal(sourceOf({ category: 'design', from_play: true }), 'play');
  assert.ok(DECK_CATEGORIES.includes('design'), 'Brew extraction can file a design belief');
});

test('the interview asks what the deck leaves out and when to switch routes', () => {
  const steps = JSON.parse(fs.readFileSync(new URL('../server/magic/starter-interview.json', import.meta.url), 'utf8')).steps;
  const design = steps.find(s => s.title === 'Design choices and exclusions');
  assert.ok(design);
  assert.match(design.text, /deliberately leave out/u);
  assert.match(design.text, /alternative route/u);
  assert.match(steps.at(-1).text, /deliberately leaves out, and why/u);
});

test('strategic calls only: forming, reconsidering, or replacing an abandoned strategy', () => {
  const empty = createLedger({ commander: true });
  assert.equal(strategicPlanningReason(empty), 'formulation');
  const made = applyOps(empty, [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Landfall damage' }], { planning: 1, board: board() }).ledger;
  assert.equal(strategicPlanningReason(made, { reason: 'scheduled_review' }), null, 'a routine review gets none');
  assert.equal(strategicPlanningReason(made, { reason: 'strategy_reconsideration' }), 'reconsideration');
  const gone = applyOps(made, [{ op: 'abandon', id: 'strategy1', why: 'the route is dead' }], { planning: 2, board: board() }).ledger;
  assert.equal(strategicPlanningReason(gone, { reason: 'objective_changed' }), 'formulation', 'choosing the next route');
  assert.equal(renderDesignIntent(designIntentFrom(items), null), '');
  assert.match(renderDesignIntent(designIntentFrom(items), 'formulation'), /=== DECK DESIGN INTENT ===[\s\S]*direction, not proof[\s\S]*\[m2\] \(design\)/u);
});

const board = ({ oppLife = 40, myLife = 40, mine = [{ id: 'p4', name: 'Lathril, Blade of the Elves', power: 2, toughness: 3, tapped: false, card_types: ['Creature'] }], theirs = [] } = {}) => [
  { is_you: true, name: 'Steve', life: myLife, hand: [{ id: 'p25', name: 'Poison the Cup', mana_cost: '{1}{B}{B}' }], battlefield: mine, graveyard: [], exile: [] },
  { is_you: false, name: 'Mage', life: oppLife, hand_size: 4, battlefield: theirs, graveyard: [], exile: [] },
];

test('boundary: the planner sees design intent on its first call, never deck-memory recall; decisions see neither block', async () => {
  const rows = { observations: [], decisions: [], plans: [] };
  const record = { observation: r => rows.observations.push(r), decision: r => rows.decisions.push(r), plan: r => rows.plans.push(r), receipt() {}, events() {}, appendLog() {} };
  const step = { action_pending: true, game_seq: 1, action_type: 'GAME_SELECT', context: 'T2 Precombat Main (Steve) YOUR_MAIN', response_type: 'select',
    message: 'Play spells and abilities', board: board(), choices: [{ id: 'p25', name: 'Poison the Cup', action: 'cast' }] };
  let moves = 0;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return moves ? { game_over: true } : step;
    if (name === 'choose_action') { moves += 1; return { game_over: true }; }
    if (name === 'get_game_history') return { history: '', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: 'Steve won', cursor: 1 };
    return {};
  } };
  const prompts = [];
  const recallCalls = [];
  const replies = [JSON.stringify({ ops: [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Landfall damage' }] }),
    JSON.stringify({ choice: 'no', why: 'hold it', serves: 'none' })];
  await playGame({ bridge, record, mode: 'knowledge', commander: true, deckMemoryRevision: 3, designIntent: designIntentFrom(items),
    callModel: async ({ messages }) => { prompts.push(messages.at(-1).content); return { content: replies.shift() }; },
    recall: async (_q, opts) => { recallCalls.push(opts?.situated?.decisionType ?? 'unknown'); return { memories: [], details: [] }; } });
  const [planner, decision] = prompts;
  assert.deepEqual(recallCalls, ['priority'], 'the planner still never calls deck-memory recall');
  assert.equal(rows.plans[0].recall, undefined);
  assert.match(planner, /=== DECK DESIGN INTENT ===/u);
  assert.match(planner, /leaves out counterspells on purpose/u);
  assert.doesNotMatch(planner, /From play: Steve lost/u, 'a belief from play never reaches the planner');
  assert.doesNotMatch(planner, /Lotus Cobra and Tireless Tracker/u, 'tactical Brew beliefs stay with decisions');
  assert.deepEqual(rows.plans[0].design_intent, { reason: 'formulation', shown: [2, 4, 11], revision: 3 });
  assert.ok(!decision.includes('=== DECK DESIGN INTENT ==='), 'the decision engine does not get the block');
});

const strategyOp = extra => ({ op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide with Elves and alpha strike', ...extra });
const assumeElves = { text: 'Our Elves stay on the battlefield', criteria: [{ kind: 'control', name: 'Lathril, Blade of the Elves', count: 1 }] };
const assumeNoFlyers = 'Mage has no flyers to race us';

test('assumptions: accepted when they hold, and refused when the board already contradicts them', () => {
  const ok = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: [assumeElves, assumeNoFlyers] })], { planning: 1, board: board() });
  assert.deepEqual(ok.rejected, []);
  assert.deepEqual(ok.ledger.entries.find(e => e.id === 'strategy1').versions.at(-1).assumptions.map(a => a.text), ['Our Elves stay on the battlefield', assumeNoFlyers]);
  const broken = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: [assumeElves] })], { planning: 1, board: board({ mine: [] }) });
  assert.match(broken.rejected[0].error, /already contradicted by the board/u);
  const onObjective = applyOps(ok.ledger, [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'x', criteria: [{ kind: 'life', player: 'opponent', max: 0 }], assumptions: [assumeNoFlyers] }], { planning: 2, board: board() });
  assert.match(onObjective.rejected[0].error, /"assumptions" belong to a strategy/u);
  const tooMany = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: ['a', 'b', 'c', 'd'] })], { planning: 1, board: board() });
  assert.match(tooMany.rejected[0].error, /list of 1 to 3/u);
});

test('a broken assumption flags a reconsideration, leaves the strategy active, and keep answers it once', () => {
  const ledger = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: [assumeElves, assumeNoFlyers] })], { planning: 1, board: board() }).ledger;
  assert.deepEqual(assessStrategyAssumptions(ledger, { board: board(), turn: 3 }), []);
  assert.match(renderLedger(ledger), /assumes "Our Elves stay on the battlefield" \(holds so far\); "Mage has no flyers to race us" \(unverified\)/u,
    'holding is "so far", and a claim the board cannot show stays unverified');
  const noLife = board(); delete noLife[0].life;
  assert.deepEqual(assessStrategyAssumptions(ledger, { board: noLife, turn: 3 }), [], 'an unrelated unreadable field changes nothing');

  const raised = assessStrategyAssumptions(ledger, { board: board({ mine: [] }), turn: 5, decision: 40 });
  assert.equal(raised.length, 1);
  assert.equal(raised[0].scope, 'strategy');
  assert.deepEqual(raised[0].evidence[0].observed, { count: 0 });
  assert.equal(ledger.entries.find(e => e.id === 'strategy1').status, 'active', 'never closed for him');
  assert.match(renderLedger(ledger), /Strategy assumption "Our Elves stay on the battlefield" no longer holds: the board no longer shows it \(count 0\)\. Reconsider/u);
  assert.equal(assessStrategyAssumptions(ledger, { board: board({ mine: [] }), turn: 6 }).length, 0, 'one flag per assumption per version');

  const p = { board: board({ mine: [] }), context: 'T5 Precombat Main (Steve) YOUR_MAIN', choices: [], action_type: 'GAME_SELECT', message: 'Play spells' };
  assert.equal(commanderPlanningTrigger(p, { ready: true, lastReview: 5, flags: openFlags(ledger) }).reason, 'strategy_reconsideration');
  assert.equal(strategicPlanningReason(ledger), 'reconsideration', 'an open strategy flag shows design intent');

  const kept = applyOps(ledger, [{ op: 'keep', id: 'strategy1', why: 'Korvold still closes it' }], { planning: 2, board: board({ mine: [] }) }).ledger;
  assert.equal(openFlags(kept).length, 0);
  assert.equal(strategicPlanningReason(kept), null);
});

test('a revise inherits assumptions, and new ones replace them', () => {
  const ledger = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: [assumeElves] })], { planning: 1, board: board() }).ledger;
  const same = applyOps(ledger, [{ op: 'revise', id: 'strategy1', text: 'Go wide, then Craterhoof', why: 'drew it' }], { planning: 2, board: board() });
  assert.deepEqual(same.rejected, []);
  assert.equal(same.ledger.entries[1].versions.at(-1).assumptions[0].text, 'Our Elves stay on the battlefield');
  const swapped = applyOps(same.ledger, [{ op: 'revise', id: 'strategy1', assumptions: ['Mage stays below 20'], why: 'new read' }], { planning: 3, board: board() });
  assert.deepEqual(swapped.ledger.entries[1].versions.at(-1).assumptions, [{ text: 'Mage stays below 20' }]);
});
