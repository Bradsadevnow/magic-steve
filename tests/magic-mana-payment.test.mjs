import assert from 'node:assert/strict';
import test from 'node:test';
import { playGame } from '../server/magic/play.mjs';
import { validateReply } from '../server/magic/decide.mjs';
import { checkPayment } from '../server/magic/mana-payment.mjs';
import { permanentCounters } from '../server/magic/plans.mjs';
import { createTableWarden } from '../server/magic/table-boundary.mjs';

const forest = id => ({ id, name: 'Forest', tapped: false, rules: ['{T}: Add {G}.'], card_types: ['Land'] });
const swamp = id => ({ id, name: 'Swamp', tapped: false, rules: ['{T}: Add {B}.'], card_types: ['Land'] });
const marwyn = { id: 'p41', name: 'Marwyn', tapped: false, card_types: ['Creature'], rules: ['{T}: Add {G}.'] };
const spell = { id: 'p64', name: 'Wirewood Channeler', action: 'cast', mana_cost: '{3}{G}' };
const payment = { choice: 'p64', mana_plan: 'p39,p40,p49,p31', auto_tap: false };
const ids = payment.mana_plan.split(',');
const base = { available: true, snapshot_id: 650, game_seq: 241 };
const seat = (tap = [], inHand = true) => [
  { name: 'Steve', is_you: true, mana_pool: {}, hand: inHand ? [spell] : [],
    battlefield: [forest('p39'), forest('p40'), forest('p49'), marwyn, swamp('p31'), swamp('p58')]
      .map(card => ({ ...card, tapped: tap.includes(card.id) })) },
];
const pending = (board = seat(), game_seq = base.game_seq) => ({
  game_seq, board, action_pending: true, action_type: 'GAME_SELECT', choices: [spell],
});

function makeBridge({ stale = false, cancel = false } = {}) {
  let board = seat(stale ? ['p31'] : []);
  const transitions = ids.slice(0, cancel ? 2 : 4).map((_, index) => ({
    game_seq: 243 + index, players: seat(ids.slice(0, index + 1)),
  }));
  const last = cancel ? { game_seq: 250, players: seat() } : {
    game_seq: 250, players: seat(ids, false), events: [{ type: 'SPELL_CAST', player: 'Steve', card: spell.name }],
  };
  transitions.push(last);
  const sent = [];
  const bridge = {
    async readObservation(cursor) {
      return cursor == null ? { ...base, players: board } : { ...last, available: true, transitions };
    },
    async readChoice() { return pending(board); },
    async call(name, args) {
      sent.push({ name, args });
      board = last.players;
      return { ...pending(board, last.game_seq), success: true, mana_plan_set: true };
    },
  };
  return { bridge, sent };
}

test('Decision 65 preserves the strict payment through validation, Warden and bridge and observes Marwyn untapped', async () => {
  const { bridge, sent } = makeBridge();
  const v = validateReply(payment, pending());
  assert.equal(v.ok, true);
  assert.deepEqual(v.args, payment);
  const result = await createTableWarden({ bridge }).act('steve', v.verb, v.args, 'Keep Marwyn untapped.');
  assert.equal(result.decision, 'ACCEPT');
  assert.deepEqual(sent, [{ name: 'choose_action', args: payment }]);
  const receipt = result.receipt.delegated_payment;
  assert.deepEqual(receipt.requested, { mana_plan: payment.mana_plan, auto_tap: false });
  assert.deepEqual(receipt.validated, receipt.requested);
  assert.deepEqual(receipt.authorized, receipt.requested);
  assert.deepEqual(receipt.transmitted, receipt.requested);
  assert.equal(receipt.observed.status, 'matched');
  assert.deepEqual(receipt.observed.timeline.flatMap(step => step.sources.map(card => card.id)), ids);
  assert.equal(result.fetched.board[0].battlefield.find(card => card.id === 'p41').tapped, false);
});

test('strict preflight refuses incomplete, duplicate, incapable, foreign, or newly tapped sources', async () => {
  for (const mana_plan of ['p39,p40', 'p39,p40,p49,p49', 'p39,p40,p49,p99']) {
    assert.equal(validateReply({ ...payment, mana_plan }, pending()).ok, false);
  }
  // Environment 49: sources are judged by their mana abilities. Marwyn can tap for {G}, so she pays; summoning-sick,
  // she can't (she was refused before only for not being a basic land).
  assert.equal(validateReply({ ...payment, mana_plan: 'p39,p40,p49,p41' }, pending()).ok, true);
  const sick = seat().map(pl => ({ ...pl, battlefield: pl.battlefield.map(c => c.id === 'p41' ? { ...c, summoning_sick: true } : c) }));
  const refused = validateReply({ ...payment, mana_plan: 'p39,p40,p49,p41' }, pending(sick));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /^Not legal: p41 Marwyn is a creature .*summoning sick/u);
  assert.equal(validateReply({ ...payment, auto_tap: true }, pending()).ok, false);
  assert.equal(validateReply({ choice: 'p64' }, pending()).ok, true);
  const { bridge, sent } = makeBridge({ stale: true });
  const result = await createTableWarden({ bridge }).act('steve', 'mtg_choose', payment, 'Keep Marwyn untapped.');
  assert.equal(sent.length, 0);
  assert.equal(result.payment.transmitted, null);
  assert.match(result.payment.live_validation, /Not legal: p31 Swamp is tapped/u);
});

test('a bridge cancellation after partial payment records the tap sequence and restored resources', async () => {
  const { bridge, sent } = makeBridge({ cancel: true });
  const result = await createTableWarden({ bridge }).act('steve', 'mtg_choose', payment, 'Keep Marwyn untapped.');
  assert.equal(sent.length, 1);
  assert.equal(result.fetched.success, false);
  assert.equal(result.payment.observed.status, 'cancelled');
  assert.equal(result.payment.observed.resources_restored, true);
  assert.deepEqual(result.payment.observed.restored.map(card => card.id), ['p39', 'p40']);
  assert.equal(result.fetched.board[0].battlefield.find(card => card.id === 'p41').tapped, false);
});


test('an incomplete strict request cannot become an automatic cast on retry', async () => {
  const rows = [];
  const sent = [];
  const replies = [{ ...payment, mana_plan: 'p39' }, { choice: payment.choice }];
  const bridge = {
    async call(name, args) {
      if (name === 'pass_priority') return pending();
      if (name === 'choose_action') { sent.push(args); return { game_over: true }; }
      if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
      if (name === 'get_game_log') return { log: '', cursor: 1 };
      return {};
    },
  };
  await playGame({ bridge, mode: 'planning', callModel: async ({ maxTokens }) => ({ content: JSON.stringify(maxTokens === 600 ? { ops: [] } : replies.shift()) }),
    record: { decision: row => rows.push(row), receipt() {}, events() {}, appendLog() {} } });
  assert.deepEqual(sent, [{ choice: 'no' }]);
  assert.match(rows[0].attempts[1].error, /Keep strict mana payment/u);
  assert.deepEqual(rows[0].delegated_payments[0].requested, { mana_plan: 'p39', auto_tap: false });
  assert.equal(rows[0].delegated_payments[0].transmitted, null);
});


test('the play loop supplies Warden with live bridge reads for explicit payment', async () => {
  const { bridge, sent } = makeBridge();
  const call = bridge.call.bind(bridge);
  bridge.call = async (name, args) => {
    if (name === 'pass_priority') return pending();
    if (name === 'choose_action') return { ...(await call(name, args)), game_over: true };
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  };
  const rows = [];
  const receipts = [];
  await playGame({ bridge, commander: true, mode: 'planning',
    callModel: async ({ maxTokens }) => ({ content: JSON.stringify(maxTokens === 600 ? { ops: [] } : payment) }),
    record: { decision: row => rows.push(row), receipt: row => receipts.push(row), events() {}, appendLog() {} } });
  assert.deepEqual(sent, [{ name: 'choose_action', args: payment }]);
  assert.equal(rows[0].delegated_payments[0].observed.status, 'matched');
  assert.equal(receipts[0].delegated_payment.observed.status, 'matched');
});

test('a legal spell paid wrong gets four tries before its turn is passed, and another mistake two', async () => {
  const { bridge, sent } = makeBridge(), call = bridge.call.bind(bridge), asked = [];
  bridge.call = async (name, args) => name === 'pass_priority' ? pending() : name === 'choose_action' ? { ...(await call(name, args)), game_over: true } : name === 'get_game_history' ? { history: '', cursor: 1, event_count: 0 } : name === 'get_game_log' ? { log: '', cursor: 1 } : {};
  const rows = [], tries = [{ ...payment, mana_plan: 'p39' }, { ...payment, mana_plan: 'p40' }, { ...payment, mana_plan: 'p49' }, payment];
  await playGame({ bridge, commander: true, mode: 'planning', callModel: async ({ maxTokens, messages }) => { if (maxTokens === 600) return { content: '{"ops":[]}' }; asked.push(messages.at(-1).content); return { content: JSON.stringify(tries[asked.length - 1] ?? payment) }; },
    record: { decision: row => rows.push(row), receipt() {}, events() {}, appendLog() {} } });
  assert.equal(rows[0].attempts.length, 4); assert.notEqual(rows[0].outcome, 'invalid_fallback'); assert.equal(sent.length, 1);
});

test('a Vivid land spends its counter when he names the color (2027-01-01_02-46-52 #349)', () => {
  const grove = charge => ({ id: 'p370', name: 'Vivid Grove', tapped: false, card_types: ['Land'], counters: charge ? { charge } : {}, rules: ['{T}: Add {G}.', '{T}, Remove a charge counter from {this}: Add one mana of any color.'] });
  const check = (plan, charge = 3) => checkPayment({ choice: 'p1', mana_plan: plan, auto_tap: false }, { action_type: 'GAME_SELECT', choices: [{ id: 'p1', name: 'Test', action: 'cast', mana_cost: '{G}{W}' }], board: [{ is_you: true, mana_pool: {}, battlefield: [forest('p39'), grove(charge)] }] });
  assert.equal(check('p39,p370:W').wire, 'p39,p370:W'); assert.match(check('p39,p370').message, /like "p370:W"/u); assert.equal(check('p39,p370:W', 0).ok, false);
});

test('at a pod, a player without the card says nothing about its counters', () => {
  const s = (name, loyalty) => ({ name, life: 40, battlefield: loyalty ? [{ id: 'p6', name: 'Saheeli', counters: { loyalty } }] : [] }), board = [{ ...s('Me'), is_you: true }, s('A'), s('B', 7), s('C')];
  const rule = { kind: 'counters', player: 'opponent', name: 'Saheeli', counter: 'loyalty', max: 3 };
  assert.deepEqual([permanentCounters(rule, board).count, permanentCounters(rule, board).seat], [7, 'B']); board[2].battlefield = []; assert.equal(permanentCounters(rule, board).count, 0);
});

test('after a strict payment the next ordinary selection tells the bridge to drop the leftover plan, once', async () => {
  const { bridge, sent } = makeBridge();
  const warden = createTableWarden({ bridge });
  await warden.act('steve', 'mtg_choose', payment, 'Keep Marwyn untapped.');
  await warden.act('steve', 'mtg_choose', { choice: 'p64' }, 'Cast it normally.');
  await warden.act('steve', 'mtg_choose', { choice: 'p64' }, 'Again.');
  assert.deepEqual(sent.map(s => s.args), [payment, { choice: 'p64', auto_tap: true }, { choice: 'p64' }]);
});
