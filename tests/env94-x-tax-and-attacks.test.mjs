// Environment 94: X as a tax on the other player, one attack declaration for every attack step in a row, a mana plan that
// covers a kicker, and a broken strategy assumption that is raised once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, xCostLines } from '../server/magic/decide.mjs';
import { checkPayment } from '../server/magic/mana-payment.mjs';
import { createTableWarden } from '../server/magic/table-boundary.mjs';
import { applyOps, assessStrategyAssumptions, createLedger, openFlags } from '../server/magic/plans.mjs';
import { activeSequence, createSequenceRunner, precondition } from '../server/magic/sequences.mjs';

const land = (id, name, color, tapped = false) => ({ id, name, tapped, is_land: true, card_types: ['Land'], rules: [`{T}: Add {${color}}.`] });
const ask = (source, theirs, stack = [{ name: source, owner: 'Steve' }, { name: 'Sleight of Hand', owner: 'Mage' }]) => ({
  message: `Announce the value for {X} (source: ${source})`, min: 0, max: 99, stack,
  board: [{ name: 'Steve', is_you: true, battlefield: [land('p1', 'Island', 'U'), land('p2', 'Island', 'U'), land('p3', 'Island', 'U')], mana_pool: {} },
    { name: 'Mage', is_you: false, battlefield: theirs, mana_pool: {} }] });

test('a counterspell with X says 0 does nothing and what the other player can pay', () => {
  const rich = xCostLines(ask('Syncopate', [1, 2, 3].map(i => land(`q${i}`, 'Island', 'U')))).join('\n');
  assert.match(rich, /At X = 0 they pay nothing, so it does nothing/u);
  assert.match(rich, /Mage has 3 mana open, so they can pay any X up to 3\. X = 4 or more is what they can't pay; your most is 2\./u);
  const broke = xCostLines(ask('Syncopate', [land('q1', 'Island', 'U', true)])).join('\n');
  assert.match(broke, /Mage has 0 mana open.*X = 1 or more/u);
  assert.doesNotMatch(broke, /your most/u);
});

test('an X that is not a tax gets no such note', () => {
  assert.doesNotMatch(xCostLines(ask('Fireball', [])).join('\n'), /must pay to stop it/u);
});

const guide = { id: 'p12', name: 'Goblin Guide', card_types: ['Creature'], power: '2', toughness: '2', rules: [] };
const thopter = { id: 'p15', name: 'Ornithopter', card_types: ['Artifact', 'Creature'], power: '0', toughness: '2', rules: [] };
const at = (phase, extra = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
  context: `T2 ${phase} (Steve)${/main/iu.test(phase) ? ' YOUR_MAIN' : ''}`, stack: [], choices: [],
  board: [{ name: 'Steve', is_you: true, is_active: true, life: 20, hand: [], battlefield: [guide, thopter], graveyard: [], exile: [], mana_pool: {} },
    { name: 'Mage', is_you: false, life: 20, hand_size: 5, battlefield: [], graveyard: [], exile: [] }], ...extra });
const attackers = () => at('Combat/Declare Attackers', { message: 'Select attackers', choices: [guide, thopter].map(c => ({ id: c.id, name: c.name, choice_type: 'attacker' })) });
const attack = declared => {
  const { ledger } = applyOps(createLedger({ commander: true, sequences: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Race' },
    { op: 'establish', type: 'sequence', text: 'Attack', steps: [{ do: 'attack', card: 'Goblin Guide' }, { do: 'attack', card: 'Ornithopter' }] }],
  { turn: 2, planning: 1, decision: 1, board: at('Precombat Main/Precombat Main').board });
  assert.ok(activeSequence(ledger));
  const run = createSequenceRunner();
  run.planned(ledger, at('Precombat Main/Precombat Main'));
  run.moved(ledger, attackers(), { attackers: declared }, { n: 2, by: 'steve' });
  return run.observe(ledger, at('Combat/Declare Blockers', { message: 'Play instants and activated abilities' }), { n: 3 });
};

test('one declaration settles every attack step in a row', () => {
  const events = attack('p12,p15');
  assert.equal(events.filter(e => e.status === 'done').length, 2);
  assert.equal(events.at(-1).event, 'completed');
});

test('an attacker he left home is still reported', () => {
  const events = attack('p12');
  assert.equal(events.filter(e => e.status === 'done').length, 1);
  assert.equal(events.at(-1).reason, 'changed');
});

test("a fetchland's ability in his own words is still offered", () => {
  const rule = '{T}, Pay 1 life, Sacrifice {this}: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.';
  const p = at('Precombat Main/Precombat Main', { choices: [{ id: 'p10', name: 'Arid Mesa', action: 'activate', playable_abilities: [rule] }] });
  assert.equal(precondition({ do: 'activate', card: 'Arid Mesa', ability: 'Search for a Mountain or Plains' }, p).status, 'ready');
  assert.equal(precondition({ do: 'activate', card: 'Arid Mesa', ability: 'Draw a card' }, p).status, 'cannot');
});

const whacker = { id: 'p11', name: 'Goblin Bushwhacker', mana_cost: '{R}', card_types: ['Creature'], rules: ['Kicker {R} (You may pay an additional {R} as you cast this spell.)'] };
const bolt = { id: 'p20', name: 'Lightning Bolt', mana_cost: '{R}', card_types: ['Instant'], rules: ['{this} deals 3 damage to any target.'] };
const table = () => ({ game_seq: 9, action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities',
  context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', stack: [],
  choices: [whacker, bolt].map((c, index) => ({ id: c.id, index, name: c.name, action: 'cast', mana_cost: c.mana_cost })),
  board: [{ name: 'Steve', is_you: true, life: 20, mana_pool: {}, hand: [whacker, bolt], graveyard: [], exile: [], battlefield: [land('p13', 'Mountain', 'R'), land('p14', 'Mountain', 'R')] },
    { name: 'Mage', is_you: false, life: 20, hand_size: 5, battlefield: [], graveyard: [], exile: [] }] });

test('a mana plan may cover a kicker; without an extra cost a spare source is still refused', () => {
  const plan = (choice, mana_plan) => checkPayment({ choice, mana_plan, auto_tap: false }, table());
  assert.deepEqual([plan('p11', 'p13,p14').ok, plan('p11', 'p13,p14').wire, plan('p11', 'p13').topUp], [true, 'p13,p14', true]);
  assert.match(plan('p20', 'p13,p14').message, /would never be tapped/u);
  assert.equal(plan('p20', 'p13').topUp, undefined);
  assert.match(renderDecision(table()), /Goblin Bushwhacker: to pay the kicker or other extra cost too/u);
});

test('the bridge gets the whole plan with auto-tap on for a kicked spell, and strict for the rest', async () => {
  const sent = [];
  const bridge = { async readObservation() { return { available: true, snapshot_id: 1, game_seq: 9, players: table().board, transitions: [] }; },
    async readChoice() { return table(); }, async call(name, args) { sent.push(args); return { ...table(), success: true, mana_plan_set: true }; } };
  await createTableWarden({ bridge }).act('steve', 'mtg_choose', { choice: 'p11', mana_plan: 'p13,p14', auto_tap: false }, 'Kick it.');
  await createTableWarden({ bridge }).act('steve', 'mtg_choose', { choice: 'p20', mana_plan: 'p13', auto_tap: false }, 'Bolt.');
  assert.deepEqual(sent.map(a => [a.mana_plan, a.auto_tap]), [['p13,p14', true], ['p13', false]]);
});

test('a broken assumption is raised once across revises, and again only after it has held', () => {
  const seats = n => [{ name: 'Steve', is_you: true, life: 20, hand: [], graveyard: [], exile: [], battlefield: [] },
    { name: 'Mage', is_you: false, life: n, hand_size: 5, battlefield: [], graveyard: [], exile: [] }];
  const slow = { text: 'Mage stays low', criteria: [{ kind: 'life', player: 'opponent', max: 10 }] };
  let { ledger, rejected } = applyOps(createLedger({ commander: true, sequences: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Race', assumptions: [slow] }], { turn: 1, planning: 1, decision: 1, board: seats(8) });
  assert.deepEqual(rejected, []);
  assert.equal(assessStrategyAssumptions(ledger, { board: seats(15), turn: 2 }).length, 1);
  ledger = applyOps(ledger, [{ op: 'revise', id: 'strategy1', text: 'Race wider', why: 'they gained life' }], { turn: 2, planning: 2, decision: 2, board: seats(15) }).ledger;
  assert.equal(openFlags(ledger).length, 0);
  assert.equal(assessStrategyAssumptions(ledger, { board: seats(15), turn: 2 }).length, 0, 'he has been told');
  assert.equal(assessStrategyAssumptions(ledger, { board: seats(9), turn: 3 }).length, 0);
  assert.equal(assessStrategyAssumptions(ledger, { board: seats(15), turn: 4 }).length, 1, 'news again after it held');
});
