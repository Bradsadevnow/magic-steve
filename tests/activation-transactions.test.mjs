import test from 'node:test';
import assert from 'node:assert/strict';
import { activationDependencies, activationRegression, createActivationTransactions } from '../server/magic/activation-transactions.mjs';
import { planningSystemPrompt } from '../server/magic/decide.mjs';
import { plannerAudit } from '../server/magic/planner-audit.mjs';
import { playGame } from '../server/magic/play.mjs';
import { acceptSequence, observeSequence } from '../server/magic/tactical-sequence.mjs';

const ability = '{1}{G}: Return target basic land card from your graveyard to your hand.';
const keeper = { id: 'p74', name: 'Groundskeeper', rules: [ability], card_types: ['Creature'] };
const swamp = { id: 'p39', name: 'Swamp', is_land: true };
const otherSwamp = { ...swamp, id: 'p42' };
const threat = { id: 'p65', name: 'Infernal Grasp', mana_cost: '{1}{B}' };
const sameNameSpell = { ...keeper, id: 'p99' };
const move = choice => ({ verb: 'mtg_choose', args: { choice } });
const accepted = id => ({ decision: 'ACCEPT', receipt: { id }, fetched: { success: true } });
const stackItem = (card, source = keeper.id) => ({ owner: 'Steve', source_id: source, ability_text: ability,
  name: 'Groundskeeper', ...(card && { targets: [card] }) });
const activation = (source = keeper) => ({ ...source, action: 'activate', playable_abilities: [ability] });
function position(game_seq, { selecting = false, stack = [], choices, hand = [threat], graveyard = [swamp, otherSwamp],
  exile = [], battlefield = [keeper] } = {}) {
  return { game_seq, action_pending: true, action_type: selecting ? 'GAME_TARGET' : 'GAME_SELECT',
    context: 'T10 Precombat Main (Steve) YOUR_MAIN',
    response_type: selecting ? 'index' : 'select', message: selecting ? 'Select a basic land card' : 'Play spells and abilities',
    ...(selecting && { required: false, can_cancel: true }), stack,
    choices: (choices ?? (selecting ? graveyard : [activation()])).map((card, index) => ({ ...card, index })),
    board: [{ is_you: true, name: 'Steve', life: 16, hand, graveyard, exile, battlefield },
      { name: 'Mage', life: 20, battlefield: [] }] };
}

const targetStop = position(2, { selecting: true, stack: [stackItem()] });
const pending = position(3, { stack: [stackItem(swamp)] });

function start(dependencies = []) {
  const journal = createActivationTransactions();
  journal.accepted(position(1), move(keeper.id), accepted('warden-activate'), 150);
  journal.reconcile(targetStop, 151);
  journal.accepted(targetStop, move(swamp.id), accepted('warden-target'), 151, dependencies);
  return journal;
}

test('scopes duplicate detection by exact source and target, keeping other choices available', () => {
  const journal = start();
  assert.deepEqual(journal.takeReceipts().map(item => [item.event, item.status, item.activation_receipt, item.target_receipt]), [
    ['activation_accepted', 'PENDING', 'warden-activate', undefined],
    ['target_accepted', 'PENDING', 'warden-activate', 'warden-target'],
  ]);
  assert.equal(journal.reconcile(pending, 152)[0].status, 'PENDING');
  assert.match(journal.guidance(pending), /already returning Swamp \(p39\)/, 'the model is told what is pending');
  assert.equal(journal.guidance(position(3)), '', 'no note once the activation is off the stack');
  assert.equal(journal.guard(pending, move(keeper.id), 152), null, 'another basic land can be selected');
  assert.match(journal.guard(position(3, { stack: [stackItem(swamp)], graveyard: [swamp] }), move(keeper.id), 152), /already/);
  assert.equal(journal.guard(pending, move(threat.id), 152), null);
  journal.accepted(pending, move(keeper.id), accepted('again'), 152);
  const secondTarget = position(4, { selecting: true, stack: [stackItem(), stackItem(swamp)] });
  journal.reconcile(secondTarget, 153);
  assert.match(journal.guard(secondTarget, move('0'), 153), /Swamp \(p39\)/);
  assert.match(journal.guard(secondTarget, move(swamp.id), 153), /already/);
  assert.equal(journal.guard(secondTarget, move(otherSwamp.id), 153), null);
  assert.equal(journal.guard(secondTarget, move('no'), 153), null);
  assert.equal(journal.takeReceipts().filter(item => item.event === 'duplicate_held').length, 2, 'one receipt at each guarded stop');
  journal.accepted(secondTarget, move(otherSwamp.id), accepted('different-target'), 153);
  assert.equal(journal.takeReceipts()[0].target, otherSwamp.id);

  const two = start();
  const otherPriority = position(3, { stack: [stackItem(swamp)], battlefield: [keeper, sameNameSpell], choices: [activation(sameNameSpell)] });
  two.reconcile(otherPriority, 152);
  two.accepted(otherPriority, move(sameNameSpell.id), accepted('second-source'), 152);
  assert.equal(two.guard(secondTarget, move(swamp.id), 153), null);
});

test('requires independent evidence and reconciles repeated or out-of-order observations once', () => {
  const journal = start();
  assert.equal(journal.reconcile(pending, 152)[0].status, 'PENDING');
  assert.deepEqual(journal.reconcile(pending, 153), []);
  const missing = position(4);
  delete missing.stack;
  const initialUnknown = journal.reconcile(missing, 154)[0];
  assert.equal(initialUnknown.status, 'UNKNOWN');
  assert.equal(initialUnknown.closed, false);
  assert.deepEqual(journal.reconcile(missing, 154), []);
  const caughtUp = position(4, { stack: [stackItem(swamp)] });
  assert.equal(journal.reconcile(caughtUp, 154)[0].status, 'PENDING');
  assert.deepEqual(journal.reconcile(missing, 154), []);
  const returnSwamp = position(5, { hand: [swamp], graveyard: [otherSwamp] });
  const success = journal.reconcile(returnSwamp, 155)[0];
  assert.equal(success.status, 'SATISFIED');
  assert.equal(success.actual.zone, 'hand');
  assert.deepEqual(journal.reconcile(returnSwamp, 156), []);
  assert.deepEqual(journal.reconcile(pending, 157), []);
  const sameNameDraw = start().reconcile(position(5, { hand: [otherSwamp], graveyard: [swamp] }), 155)[0];
  assert.equal(sameNameDraw.status, 'UNKNOWN');
  assert.equal(sameNameDraw.actual.zone, 'graveyard');
  assert.equal(start().reconcile(position(5, { graveyard: [otherSwamp], exile: [swamp] }), 155)[0].status, 'CONTRADICTED');
  assert.equal(start().reconcile({ game_over: true, game_seq: 2 }, 155, { terminal: true })[0].status, 'EXPIRED');
});

const lineSpec = { goal: 'Use the recovered Swamp', steps: [
  { do: 'Return the Swamp', card: swamp.id, until: 'in_hand' },
  { do: 'Play the Swamp', card: swamp.id, until: 'battlefield' },
] };

test('regresses only still-active explicit dependencies and carries the remaining line', () => {
  const { line } = acceptSequence(lineSpec, position(1), 150);
  assert.equal(observeSequence(line, pending).line.cursor, 0);
  const ledger = { entries: [
    { id: 'task1', type: 'task', status: 'active', versions: [{ v: 1 }] },
    { id: 'policy1', type: 'policy', status: 'active', versions: [{ v: 2 }] },
  ] };
  const dependent = activationDependencies(targetStop, move(swamp.id), { transaction_for: ['task1'] }, line, ledger);
  const failure = position(5, { graveyard: [otherSwamp], exile: [swamp] });
  assert.equal(activationRegression(start().reconcile(failure, 155)[0], line, ledger), null);
  const journal = start(dependent);
  journal.reconcile(pending, 152);
  const result = activationRegression(journal.reconcile(failure, 155)[0], line, ledger);
  assert.deepEqual(result.dependencies.map(item => item.id), [150, 'task1']);
  assert.equal(result.target, swamp.id);
  assert.equal(result.resources.payment, 'activation_on_stack');
  assert.equal(result.remaining_sequence.length, 2);
  assert.deepEqual(journal.reconcile(failure, 155), []);
  assert.equal(activationRegression(result, null, { entries: [] }), null);
});

async function run({ dependent = false, enabled = true } = {}) {
  const again = position(4, { selecting: true, stack: [stackItem(), stackItem(swamp)] });
  const failure = position(5, { graveyard: [otherSwamp], exile: [swamp], choices: [] });
  const script = [position(1), targetStop, pending, again, failure, { game_over: true, game_seq: 6 }];
  const sent = [];
  const rows = [];
  const receipts = [];
  const plans = [];
  const replies = [{ choice: keeper.id, ...(dependent && { line: lineSpec }) }, { choice: swamp.id },
    { choice: keeper.id }, { choice: swamp.id }, ...(enabled ? [{ choice: 'no' }] : [])];
  let i = 0;
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { sent.push(args.choice); return script[++i]; }
    return {};
  } };
  const noop = () => {};
  await playGame({ bridge, commander: true, tactical: 'both', activationTransactions: enabled,
    record: { decision: row => rows.push(row), receipt: row => receipts.push(row), plan: row => plans.push(row),
      events: noop, appendLog: noop, finish: noop },
    callModel: async ({ messages }) => ({ content: messages[0].content === planningSystemPrompt('planning', { commander: true })
      ? '{"ops":[]}' : JSON.stringify(replies.shift()) }),
  });
  return { sent, rows, receipts, plans };
}

test('live loop routes guarded targeting through the Warden and exposes the recorded receipts', async () => {
  const standalone = await run();
  assert.deepEqual(standalone.sent, ['p74', 'p39', 'p74', 'no', 'no']);
  assert.equal(standalone.rows[3].attempts[0].result, 'duplicate_activation');
  assert.equal(standalone.plans.filter(plan => plan.trigger.reason === 'transaction_regression').length, 0);
  assert.equal(plannerAudit({ decisions: standalone.rows }, 4).frame.activations[0].event, 'duplicate_held');
  const dependent = await run({ dependent: true });
  const regressions = dependent.plans.filter(plan => plan.trigger.reason === 'transaction_regression');
  assert.equal(regressions.length, 1);
  assert.match(regressions[0].prompt, /BLOCKED EXECUTION.*CONTRADICTED/s);
  assert.equal(regressions[0].trigger.transaction_regressions[0].remaining_sequence[0].card, swamp.id);
  const bypass = await run({ enabled: false });
  assert.equal(bypass.sent[3], 'p39');
  assert.equal(bypass.receipts.some(item => item.type === 'activation_transaction'), false);
});
