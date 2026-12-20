// Environment 52: commander visibility, the planner digest, the strategy horizon rule and strategic-opportunity reviews.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { commanderLines, renderBoard, isLandCard } from '../server/magic/decide.mjs';
import { createPlannerDigest, relevance } from '../server/magic/planner-digest.mjs';
import { createOpportunityWatch, opportunityText } from '../server/magic/strategic-opportunity.mjs';
import { commanderPlanningTrigger } from '../server/magic/play.mjs';
import { createLedger, renderPlanning } from '../server/magic/plans.mjs';

const HEARTHHULL_RULES = [
  'Station (Tap another creature you control: Put charge counters equal to its power on {this}. Station only as a sorcery.)',
  'STATION 2+:', '{1}, {T}, Sacrifice a land: Draw two cards. You may play an additional land this turn.', 'Commander',
];
const land = (id, name) => ({ id, name, rules: [`{T}: Add {G}.`], types: ['LAND'] });
const me = (extra = {}) => ({ name: 'Steve', is_you: true, life: 40, library_size: 80, hand: [], graveyard: [], battlefield: [], ...extra });
const opp = (extra = {}) => ({ name: 'Mage', life: 40, library_size: 80, hand_size: 7, graveyard: [], battlefield: [], ...extra });

test('his commander shows rules, zone, cost with tax, and whether it can be cast now', () => {
  const p = me({ commander_tax: 1, commanders: ['Hearthhull, the Worldseed'],
    command_zone: [{ id: 'p4', name: 'Hearthhull, the Worldseed', mana_cost: '{1}{B}{R}{G}', rules: HEARTHHULL_RULES }] });
  const lines = commanderLines(p, { choices: [{ id: 'p4', action: 'activate', playable_abilities: ['Cast Hearthhull, the Worldseed'] }] }).join('\n');
  assert.match(lines, /Sacrifice a land: Draw two cards/);
  assert.match(lines, /cast from the command zone 1 time so far/);
  assert.match(lines, /\{1\}\{B\}\{R\}\{G\} plus \{2\} commander tax \(mana value 6\)/);
  assert.match(lines, /can be cast right now/);
  assert.match(commanderLines(p, { choices: [{ id: 'p9', action: 'cast' }] }).join('\n'), /not among the legal choices/);
});

test('a commander on the battlefield is still named, from its Commander rules line', () => {
  const p = me({ commander_tax: 1, battlefield: [{ id: 'p4', name: 'Hearthhull, the Worldseed', rules: HEARTHHULL_RULES }] });
  const text = renderBoard([p]);
  assert.match(text, /Hearthhull, the Worldseed: your commander, on the battlefield; cast from the command zone 1 time so far; if it goes back to the command zone, its next cast costs \{4\} more/);
});

test('the opponent\'s commander is shown too, without a castability claim', () => {
  const text = renderBoard([me(), opp({ commanders: ['The Mimeoplasm'], command_zone: [{ id: 'p3', name: 'The Mimeoplasm', mana_cost: '{2}{B}{G}{U}', rules: ['Commander'] }] })]);
  assert.match(text, /Mage's commander, in the command zone; .* Next cast costs \{2\}\{B\}\{G\}\{U\} \(mana value 5, no commander tax yet\)\./);
});

test('the digest keeps his reasoning apart from what was observed, and leaves out mana payments', () => {
  const d = createPlannerDigest();
  const before = [me({ battlefield: [{ id: 'h', name: 'Hearthhull, the Worldseed', counters: {} }, { id: 's', name: 'Szarel, Genesis Shepherd' }] })];
  const after = [me({ battlefield: [{ id: 'h', name: 'Hearthhull, the Worldseed', counters: { charge: 2 } }, { id: 's', name: 'Szarel, Genesis Shepherd' }] })];
  d.note({ n: 99, turn: 7, p: { message: 'Play spells and abilities', board: before }, choice: { id: 'h', name: 'Hearthhull, the Worldseed', action: 'activate', playable_abilities: ['Station'] }, why: 'Stationing Hearthhull with Szarel advances it toward Station 8.' });
  d.note({ n: 100, turn: 7, p: { message: 'Pay {1}', board: before }, choice: { id: 'f', name: 'Forest' }, why: 'Pay with Forest.' });
  assert.equal(relevance({ message: 'Choose which mana to pay', action: 'activate' }), 0);
  const settled = d.settle({ n: 101, p: { message: 'Play spells and abilities', board: after, stack: [] } });
  assert.deepEqual(settled[0].mentions, ['Szarel, Genesis Shepherd']);
  const text = d.take();
  assert.match(text, /Your reasoning at #99 \(a belief, not checked\): Stationing Hearthhull/);
  assert.match(text, /Observed outcome \(runtime, once the stack was empty at #101\): Hearthhull, the Worldseed counters none → charge 2/);
  assert.doesNotMatch(text, /Forest/);
  assert.equal(d.take(), '');
});

test('the digest waits for the stack to empty and stays inside its budget', () => {
  const d = createPlannerDigest({ maxChars: 400 });
  const board = [me()];
  for (let n = 1; n <= 8; n++) d.note({ n, turn: 3, p: { message: 'Play spells', board }, choice: { id: `c${n}`, name: `Card ${n}`, action: 'cast' }, why: 'x'.repeat(150) });
  assert.deepEqual(d.settle({ n: 9, p: { message: 'Play spells', board, stack: [{ name: 'Card 8' }] } }), []);
  d.settle({ n: 10, p: { message: 'Play spells', board, stack: [] } });
  const text = d.take();
  assert.ok(text.length < 520, text.length);
  assert.match(text, /more of your actions left out for space/);
});

test('a mana rock\'s first activation is not a strategic opportunity; the commander entering and Station 2+ are', () => {
  const w = createOpportunityWatch({ isLand: isLandCard });
  const rock = { id: 'm', name: 'Mind Stone', rules: ['{T}: Add {C}.'], tapped: false };
  w.observe([me({ battlefield: [rock, land('l1', 'Forest')] })]);
  w.observe([me({ battlefield: [{ ...rock, tapped: true }, land('l1', 'Forest')] })]);
  assert.deepEqual(w.pending(), []);
  const hull = { id: 'h', name: 'Hearthhull, the Worldseed', rules: HEARTHHULL_RULES, counters: {} };
  w.observe([me({ battlefield: [rock, land('l1', 'Forest'), hull] })]);
  w.observe([me({ battlefield: [rock, land('l1', 'Forest'), { ...hull, counters: { charge: 2 } }] })]);
  const kinds = w.pending().map(o => o.kind);
  assert.deepEqual(kinds, ['commander', 'threshold']);
  assert.match(w.pending()[1].text, /STATION 2\+ \(charge counters 0 → 2\)/);
});

test('ordinary opportunities call one review a turn; commander and threshold events are not held back', () => {
  const w = createOpportunityWatch({ isLand: isLandCard });
  const outlet = { id: 'o', name: 'Altar Thing', rules: ['Sacrifice a creature: Draw a card.'] };
  const payoff = { id: 'p', name: 'Payoff Thing', rules: ['Whenever you sacrifice a permanent, each opponent loses 1 life.'] };
  w.observe([me({ battlefield: [payoff] })]);
  w.observe([me({ battlefield: [payoff, outlet] })]);
  assert.equal(w.due(5).length, 1);
  assert.match(w.due(5)[0].text, /Altar Thing entered: its sacrifices feed Payoff Thing/);
  w.reviewed(5, { opportunity: true });
  w.discovery({ n: 40, card: 'Altar Thing', mentions: ['Payoff Thing', 'Other Thing'], why: 'with Other Thing', changes: ['your hand 3 → 4'] }, 'drain with Altar Thing and Payoff Thing');
  assert.equal(w.pending().length, 1);
  assert.deepEqual(w.due(5), []);
  assert.equal(w.due(6).length, 1);
  w.reviewed(6);
  w.discovery({ n: 41, card: 'Altar Thing', mentions: ['Payoff Thing'], why: '', changes: ['x'] }, 'drain with Altar Thing and Payoff Thing');
  assert.deepEqual(w.pending(), [], 'a discovery the strategy already names is not one');
});

test('a strategic opportunity triggers a review only where he has priority with an empty stack', () => {
  const board = [me({ hand: [] })];
  const items = [{ kind: 'threshold', text: 'Hearthhull reached STATION 2+' }];
  const base = { action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T7 precombat main (Steve)', board, stack: [] };
  const t = commanderPlanningTrigger(base, { ready: true, lastReview: 7, opportunities: items });
  assert.equal(t.reason, 'strategic_opportunity');
  assert.equal(commanderPlanningTrigger({ ...base, stack: [{ name: 'x' }] }, { ready: true, lastReview: 7, opportunities: items }).reason, 'no_review_due');
  const prompt = renderPlanning({ ledger: createLedger({ commander: true }), boardText: 'Board:', turn: 7, review: opportunityText(t.opportunities), digest: 'Decision #99 ...' });
  assert.match(prompt, /=== WHY THIS REVIEW ===[\s\S]*a review can conclude that it does/);
  assert.match(prompt, /=== WHAT YOUR MOVES DID ===[\s\S]*the reasoning may be wrong/);
});

test('the planner is told a strategy outlives this turn\'s mana', () => {
  const text = fs.readFileSync(new URL('../server/magic/prompts/commander-planning.md', import.meta.url), 'utf8');
  assert.match(text, /Being tapped out, having no land drop or nothing castable this turn is not a reason to revise or abandon a strategy/);
  assert.match(text, /Feasibility: can that action legally happen now\?/);
});
