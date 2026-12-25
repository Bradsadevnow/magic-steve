// Environment 92: land-sacrifice warnings, fetch colors and divided-damage picks (six lost Dredge games, env-90 batch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { dividedLines, dividedPick, sacrificesLand } from '../server/magic/land-facts.mjs';
import { playGame } from '../server/magic/play.mjs';

const land = (id, name, rules) => ({ id, name, tapped: false, is_land: true, card_types: ['Land'], rules });
const mountain = id => land(id, 'Mountain', ['{T}: Add {R}.']);
const board = (battlefield, { hand = [], graveyard = [] } = {}) => [{ name: 'Steve', is_you: true, is_active: true, life: 20, hand, battlefield, graveyard, exile: [], mana_pool: {} },
  { name: 'Mage', is_you: false, life: 20, hand_size: 4, battlefield: [], graveyard: [], exile: [] }];
const priority = (choices, b) => ({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices, stack: [], board: b });
const dart = { id: 'p5', index: 0, name: 'Lava Dart', action: 'activate', playable_abilities: ['Flashback&mdash;Sacrifice a Mountain'] };
const dartCard = { id: 'p5', name: 'Lava Dart', mana_cost: '{R}', card_types: ['Instant'], rules: ['{this} deals 1 damage to any target.', 'Flashback&mdash;Sacrifice a Mountain.'] };

test('a cost that sacrifices a land is told apart from a fetchland sacrificing itself', () => {
  assert.deepEqual(sacrificesLand('Sacrifice a Mountain'), { count: 1, kind: 'Mountain' });
  assert.equal(sacrificesLand('Sacrifice two lands').count, 2);
  assert.equal(sacrificesLand('{T}, Pay 1 life, Sacrifice {this}'), null);
  assert.equal(sacrificesLand('Sacrifice a creature'), null);
});

test('Lava Dart\'s flashback warns that his only land goes, and is still his to choose', () => {
  const p = priority([dart], board([mountain('p11')], { graveyard: [dartCard] }));
  assert.match(renderDecision(p), /⚠ Lava Dart \(p5\) sacrifices one of your lands for good\. That is your only land/u);
  assert.equal(validateReply({ choice: 'p5', why: 'x' }, p).ok, true);
  const two = priority([dart], board([mountain('p11'), mountain('p12')], { graveyard: [dartCard] }));
  assert.match(renderDecision(two), /You have 2 lands on the battlefield; this leaves 1\./u);
  const pick = { action_type: 'GAME_TARGET', message: 'Select a Mountain (to sacrifice)', response_type: 'select', choices: [{ id: 'p11', name: 'Mountain', target_type: 'permanent' }], stack: [], board: board([mountain('p11')]) };
  assert.match(renderDecision(pick), /This sacrifices one of your lands for good/u);
});

test('a land search says what each land makes and what his hand still needs', () => {
  const p = { action_type: 'GAME_TARGET', message: 'Select an Island or Mountain card', response_type: 'select', stack: [],
    context: 'T1 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
    choices: [{ id: 'p30', name: 'Mountain', target_type: 'card' }, { id: 'p31', name: 'Steam Vents', target_type: 'card' }],
    board: board([mountain('p11')], { hand: [{ id: 'p40', name: 'Opt', mana_cost: '{U}', card_types: ['Instant'], rules: [] }] }) };
  const text = renderDecision(p);
  assert.match(text, /Steam Vents \(p31\) makes U or R/u);
  assert.match(text, /Colors your hand needs that they don't make: U \(Opt\)/u);
  assert.match(text, /Steam Vents adds U/u);
});

const divide = (selected, amount) => ({ action_pending: true, action_type: 'GAME_TARGET', message: `Select targets (selected ${selected}) to divide ${amount} damage`, response_type: 'select', required: false, can_cancel: true,
  context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices: [{ id: 'p2', name: 'Mage', target_type: 'player' }], stack: [{ name: 'Conflagrate', owner: 'Steve' }], board: board([mountain('p11')]) });

test('a divided pick is finished once every point has a target, and says what stopping early does', () => {
  assert.equal(dividedPick(divide(2, 2)).done, true);
  assert.equal(dividedPick(divide(1, 2)).done, false);
  assert.match(dividedLines(divide(1, 3))[0], /answer "no" to stop picking and give all 3/u);
  assert.deepEqual(dividedLines(divide(0, 3)), []);
});

test('the runtime finishes a full divided pick instead of asking him again', async () => {
  const rows = []; const sent = []; let asked = 0;
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return sent.length ? { game_over: true } : divide(2, 2);
    if (name === 'choose_action') { sent.push(args); return { game_over: true }; }
    if (name === 'get_game_history') return { history: '', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  await playGame({ bridge, commander: true, record: { observation() {}, decision: r => rows.push(r), plan() {}, receipt() {}, events() {}, appendLog() {} },
    callModel: async ({ messages }) => { if (!/"ops"/u.test(messages.map(m => m.content).join('\n'))) asked += 1; return { content: '{"ops": []}' }; } });
  assert.equal(rows[0].outcome, 'divided_targets_done');
  assert.equal(rows[0].decided_by, 'runtime');
  assert.equal(asked, 0);
});
