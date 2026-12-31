// Environment 58 (Brad, 2026-12-20): a strategy names the assumptions it relies on, and a broken one asks for a rethink.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { applyOps, assessStrategyAssumptions, createLedger, openFlags, renderLedger } from '../server/magic/plans.mjs';
import { commanderPlanningTrigger } from '../server/magic/play.mjs';

const strategyOp = extra => ({ op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide with Elves and alpha strike', ...extra });
const assumeElves = { text: 'Our Elves stay on the battlefield', criteria: [{ kind: 'control', name: 'Lathril, Blade of the Elves', count: 1 }] };

test('the interview asks what the deck leaves out and when to switch routes', () => {
  const steps = JSON.parse(fs.readFileSync(new URL('../server/magic/starter-interview.json', import.meta.url), 'utf8')).steps;
  const design = steps.find(s => s.title === 'Design choices and exclusions');
  assert.ok(design);
  assert.match(design.text, /deliberately leave out/u);
  assert.match(design.text, /alternative route/u);
  assert.match(steps.at(-1).text, /deliberately leaves out, and why/u);
});

const board = ({ oppLife = 40, myLife = 40, mine = [{ id: 'p4', name: 'Lathril, Blade of the Elves', power: 2, toughness: 3, tapped: false, card_types: ['Creature'] }], theirs = [] } = {}) => [
  { is_you: true, name: 'Steve', life: myLife, hand: [{ id: 'p25', name: 'Poison the Cup', mana_cost: '{1}{B}{B}' }], battlefield: mine, graveyard: [], exile: [] },
  { is_you: false, name: 'Mage', life: oppLife, hand_size: 4, battlefield: theirs, graveyard: [], exile: [] },
];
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

  const kept = applyOps(ledger, [{ op: 'keep', id: 'strategy1', why: 'Korvold still closes it' }], { planning: 2, board: board({ mine: [] }) }).ledger;
  assert.equal(openFlags(kept).length, 0);
});

test('a revise inherits assumptions, and new ones replace them', () => {
  const ledger = applyOps(createLedger({ commander: true }), [strategyOp({ assumptions: [assumeElves] })], { planning: 1, board: board() }).ledger;
  const same = applyOps(ledger, [{ op: 'revise', id: 'strategy1', text: 'Go wide, then Craterhoof', why: 'drew it' }], { planning: 2, board: board() });
  assert.deepEqual(same.rejected, []);
  assert.equal(same.ledger.entries[1].versions.at(-1).assumptions[0].text, 'Our Elves stay on the battlefield');
  const swapped = applyOps(same.ledger, [{ op: 'revise', id: 'strategy1', assumptions: ['Mage stays below 20'], why: 'new read' }], { planning: 3, board: board() });
  assert.deepEqual(swapped.ledger.entries[1].versions.at(-1).assumptions, [{ text: 'Mage stays below 20' }]);
});
