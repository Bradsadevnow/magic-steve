import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackMove, noteManaChoice, paymentLines, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { coverManaOptions, liveMana, liveManaAbilities, manaOptions } from '../server/magic/mana-payment.mjs';

const network = counters => ({
  id: 'p15', name: 'Mage-Ring Network', card_types: ['Land'], tapped: false,
  ...(counters == null ? {} : { counters: { storage: counters } }),
  rules: ['{T}: Add {C}.', '{1}, {T}: Put a storage counter on {this}.',
    '{T}, Remove any number of storage counters from {this}: Add {C} for each storage counter removed this way.'],
});
const wastes = count => Array.from({ length: count }, (_, index) => ({
  id: `p${20 + index}`, name: 'Wastes', card_types: ['Land'], tapped: false,
}));
const boardOf = battlefield => [{ is_you: true, name: 'Steve', life: 20, battlefield }];
const modePrompt = (battlefield, cost) => ({
  board: boardOf(battlefield), action_type: 'GAME_CHOOSE_ABILITY',
  message: 'Choose which mana to produce from Mage-Ring Network (tapping to pay for a spell)',
  choices: [{ index: 0, description: network().rules[0] },
    { index: 1, description: network().rules[2].replace('{this}', 'Mage-Ring Network') }],
  casting: { action: 'cast', name: 'Test spell', cost, manaSources: battlefield },
});

test('Mage-Ring Network produces separately per mode at 0, 1, 2, and 5 storage counters', () => {
  for (const count of [0, 1, 2, 5]) {
    const source = network(count);
    const [normal, storage] = liveManaAbilities(source, [source]);
    assert.deepEqual(normal.options, [['C']]);
    assert.equal(storage.storage, count);
    assert.deepEqual(storage.options, [Array(count).fill('C')]);
    const mana = liveMana(boardOf([source])[0]);
    assert.equal(coverManaOptions(`{${Math.max(count, 1) + 1}}`, mana.pool, manaOptions(mana.sources)), false,
      'the two modes cannot share one tap');
    assert.equal(coverManaOptions(`{${Math.max(count, 1)}}`, mana.pool, manaOptions(mana.sources)), true);
  }
  assert.equal(liveManaAbilities(network())[1].storage, 0, 'XMage omits the empty counters object');
  assert.ok(liveManaAbilities({ ...network(5), tapped: true }).every(ability => ability.unavailable));
});

test('the Hellkite and Zhulodok payment modes are rendered and validated from live production', () => {
  const hellkite = modePrompt([network(2), ...wastes(4)], '{6}');
  assert.match(paymentLines(hellkite).join('\n'), /"1".*0–2 \{C\}.*2 storage counters.*Keeps the spell payable/);
  assert.match(validateReply({ choice: '0' }, hellkite).error, /cannot finish paying/);
  assert.equal(validateReply({ choice: '1' }, hellkite).ok, true);

  const shrine = { id: 'p33', name: 'Shrine of the Forsaken Gods', tapped: false, card_types: ['Land'], rules: [
    '{T}: Add {C}.', '{T}: Add {C}{C}. Spend this mana only to cast colorless spells. Activate only if you control seven or more lands.',
  ] };
  const zhulodok = modePrompt([network(), shrine, ...wastes(4)], '{5}{C}');
  assert.match(paymentLines(zhulodok).join('\n'), /"1".*zero mana \(0 storage counters\).*cost unpayable/);
  assert.equal(validateReply({ choice: '0' }, zhulodok).ok, true);
  assert.match(validateReply({ choice: '1' }, zhulodok).error, /zero mana \(0 storage counters\)/);
  assert.equal(fallbackMove({ ...zhulodok, required: true }).args.choice, '0');

  const oneCounter = modePrompt([network(1), ...wastes(5)], '{5}{C}');
  assert.equal(validateReply({ choice: '1' }, oneCounter).ok, true);
});

test('the storage amount is checked as a separate payment step and fallback preserves unused counters', () => {
  const field = [network(5), ...wastes(4)];
  const mode = modePrompt(field, '{6}');
  noteManaChoice(mode.casting, mode, { choice: '1' });
  const amount = { ...mode, choices: [], action_type: 'GAME_GET_AMOUNT', response_type: 'amount', min: 0, max: 5,
    message: 'Announce the value for {X} (storage counters to remove) (source: Mage-Ring Network)' };
  assert.match(paymentLines(amount).join('\n'), /Removing 2 or more counters covers the cost/);
  assert.equal(validateReply({ amount: 1 }, amount).ok, false);
  assert.equal(validateReply({ amount: 2 }, amount).ok, true);
  assert.equal(fallbackMove(amount).args.amount, 2);
  noteManaChoice(mode.casting, amount, { amount: 2 });
  assert.deepEqual(mode.casting.chosen.p15, ['C', 'C']);
});

test('Hangarback is offered at X=0 after storage and positive X requires actual mana', () => {
  const walker = { action: 'cast', id: 'p14', name: 'Hangarback Walker', cost: '{X}{X}', mana_cost: '{X}{X}' };
  const battlefield = [{ ...network(2), tapped: true }, ...wastes(1),
    { id: 'p17', name: 'Steel Hellkite', tapped: false, card_types: ['Creature'],
      rules: ['{X}: Destroy each nonland permanent with mana value X.'] }];
  const priority = { board: boardOf(battlefield), action_type: 'GAME_SELECT', choices: [walker] };
  assert.match(renderDecision(priority), /Hangarback Walker \(cast, \{X\}\{X\}; only X = 0 is affordable/);
  assert.equal(validateReply({ choice: 'p14' }, priority).ok, true);
  const amount = { ...priority, casting: walker, choices: [], action_type: 'GAME_GET_AMOUNT', response_type: 'amount',
    min: 0, max: 9, message: 'Announce the value for {X}{X} (source: Hangarback Walker)' };
  assert.equal(validateReply({ amount: 0 }, amount).ok, true);
  assert.match(validateReply({ choice: '1' }, amount).error, /X = 1 cannot be paid/);
  const ornithopter = { id: 'p22', name: 'Ornithopter of Paradise', rules: ['{T}: Add one mana of any color.'],
    card_types: ['Artifact', 'Creature'], tapped: false };
  battlefield.push(ornithopter);
  assert.equal(validateReply({ amount: 1 }, amount).ok, true);
  ornithopter.summoning_sick = true;
  assert.equal(validateReply({ amount: 1 }, amount).ok, false);
  amount.board[0].mana_pool = { C: 1 };
  assert.equal(validateReply({ amount: 1 }, amount).ok, true);
});

test('unknown mana and ambiguous same-name permanents never turn an estimate into a rejection', () => {
  const restricted = { id: 'p6', name: 'Eldrazi Temple', tapped: false, card_types: ['Land'],
    rules: ['{T}: Add {C}.', '{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells.'] };
  const p = modePrompt([network(), restricted, ...wastes(4)], '{5}{C}');
  assert.match(paymentLines(p).join('\n'), /Spend this mana only to cast colorless Eldrazi spells.*unverified/);
  assert.equal(validateReply({ choice: '1' }, p).ok, true);
  const sameName = modePrompt([network(), { ...network(2), id: 'p16' }, ...wastes(4)], '{5}{C}');
  assert.match(paymentLines(sameName).join('\n'), /"1": production unverified/);
  assert.equal(validateReply({ choice: '1' }, sameName).ok, true);
});
