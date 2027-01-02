// Environment 129 (2027-01-01): what the bug reports page held after Brad's first pod from a chair.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blockError, blockOptions } from '../server/magic/block-assignment.mjs';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { answerArgs, createHumanSeat } from '../server/magic/human-seat.mjs';
import { handSources, paymentError } from '../server/magic/mana-payment.mjs';
import { handSources as byHand, tapSource } from '../server/magic/mana-payment.mjs';
import { guestReply, guestText } from '../server/magic/seat-client.mjs';
import { createTableWarden } from '../server/magic/table-boundary.mjs';

const adherent = { id: 'p354', name: 'Arbor Adherent', tapped: false, card_types: ['Creature'], power: '2', toughness: '4', rules: ['{T}: Add one mana of any color.', '{T}: Add X mana of any one color, where X is the greatest toughness among other creatures you control.'] };
const forest = { id: 'p1', name: 'Forest', tapped: false, card_types: ['Land'], rules: ['{T}: Add {G}.'] };
const titan = { id: 'p320', name: 'Towering Titan', mana_cost: '{4}{G}{G}', card_types: ['Creature'] };
const main = (more = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', context: 'T9 Precombat Main/Precombat Main (Gemini) YOUR_MAIN', message: 'Play spells and abilities', stack: [],
  board: [{ name: 'Gemini', is_you: true, life: 20, hand: [titan], battlefield: [forest, adherent, { ...forest, id: 'p2', tapped: true }], mana_pool: {} }, { name: 'Cody', life: 20, battlefield: [] }], choices: [{ ...titan, action: 'cast' }], ...more });

test('a source no plan can carry is made by hand first, and both kinds of agent are told how', async () => {
  const p = main(), no = (choice, q = p) => validateReply({ choice }, q);
  assert.deepEqual(handSources(p.board), ['p354 Arbor Adherent']);
  assert.deepEqual([no('tap:p354').ok, no('tap:p354').args], [true, { choice: 'tap:p354' }]);
  assert.match(no('tap:p2').error, /is tapped/u); assert.match(no('tap:p999').error, /not a permanent you control/u); assert.match(no('tap:p320').error, /not a permanent/u);
  assert.equal(no('tap:p354', { ...p, action_type: 'GAME_TARGET' }).ok, false); assert.match(no('tap:p354', { ...p, choices: [{ id: 'p354', choice_type: 'attacker' }] }).error, /only when you could play/u);
  assert.match(renderDecision(p), /"choice": "tap:p354"/u); assert.doesNotMatch(renderDecision(main({ board: [{ ...p.board[0], battlefield: [forest] }, p.board[1]] })), /tap:p/u, 'not said where it is no help');
  assert.match(paymentError({ choice: 'p320', mana_plan: 'p354', auto_tap: false }, p), /make its mana first: "choice": "tap:p354"/u);
  const sent = [], warden = createTableWarden({ bridge: { async call(name, args) { sent.push(args); return { success: true }; }, async readChoice() { return p; } } }); warden.startDecision();
  assert.equal((await warden.act('steve', 'mtg_choose', { choice: 'tap:p354' }, 'mana first')).decision, 'ACCEPT'); assert.deepEqual(sent, [{ choice: 'tap:p354' }]);
  assert.notEqual((await warden.act('steve', 'mtg_choose', { choice: 'rm:p354' }, 'no')).decision, 'ACCEPT');
  const text = guestText({ name: 'Gemini', active: 'Gemini', turn: 9, step: 'Main', board: p.board, prompt: { ...p, id: 5, why: 'main' } }, {});
  assert.match(text, /make it first: tap p354\./u); assert.deepEqual(answerArgs(guestReply(['tap', 'p354']), p), { choice: 'tap:p354' });
});

test('Selvala’s parley counts as mana, and not while she is summoning sick', () => {
  const selvala = { id: 'p7', name: 'Selvala', tapped: false, card_types: ['Creature'], rules: ['Parley — {T}: Each player reveals the top card of their library. For each nonland card revealed this way, add {G} and you gain 1 life. Then each player draws a card.'] };
  const at = more => [{ is_you: true, battlefield: [{ ...selvala, ...more }] }];
  assert.deepEqual(byHand(at()), ['p7 Selvala']); assert.equal(tapSource(at(), 'p7').error, undefined);
  for (const more of [{ tapped: true }, { summoning_sick: true }]) { assert.deepEqual(byHand(at(more)), []); assert.ok(tapSource(at(more), 'p7').error); }
});

const modes = { action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose mode (selected 1 of 2, min 2): Austere Command', context: 'T7 Precombat Main/Precombat Main (Codex) YOUR_MAIN', choices: [{ index: 0, description: '2. Destroy all enchantments.' }, { index: 1, description: '3. Destroy small creatures.' }, { index: 2, description: '4. Destroy big creatures.' }, { index: 3, description: 'Cancel' }] };

test('a mode menu has one number a row, and Cancel is a word', () => {
  const text = guestText({ name: 'Codex', active: 'Codex', board: [], prompt: { ...modes, id: 8, why: 'question' } }, {});
  assert.match(text, /\[2\] Destroy big creatures/u); assert.match(text, /\[cancel\] Call the spell off/u); assert.doesNotMatch(text, /\[3\]|4\. /u);
  assert.throws(() => answerArgs(guestReply(['play', '3']), modes), /3 is Cancel here/u);
  for (const words of [['cancel'], ['play', 'cancel']]) assert.deepEqual(answerArgs(guestReply(words), modes), { choice: '3' });
  assert.deepEqual(answerArgs(guestReply(['play', '2']), modes), { choice: '2' }); assert.deepEqual(answerArgs({ choice: '3' }, modes), { choice: '3' }, 'a click on the button is not a slip');
  assert.throws(() => answerArgs(guestReply(['cancel']), main()), /isn’t one of the choices/u);
});

test('a spell he called off himself is told as that', async () => {
  const wrath = { id: 'p253', name: 'Austere Command', action: 'cast' }, board = [{ name: 'Codex', is_you: true, hand: [wrath], battlefield: [], mana_pool: {} }];
  const open = { action_pending: true, action_type: 'GAME_SELECT', context: modes.context, board, choices: [wrath] }, steps = [open, { action_pending: true, ...modes }, open], calls = []; let at = 0;
  const seat = createHumanSeat({ name: 'Codex', pollMs: 2, beatMs: 1, bridge: { async call(name, args) {
    if (name === 'get_action_choices') return steps[at];
    if (name === 'get_game_state') return { available: true, snapshot_id: at, turn: 7, active_player: 'Codex', players: board };
    if (name === 'choose_action') { calls.push(args.choice); at++; return steps[at] ?? { success: true, game_over: true }; }
    return {};
  } } });
  const done = seat.run(), next = async id => { for (let i = 0; i < 500; i++) { const p = seat.view().prompt; if (p?.id > id) return p; await new Promise(r => setTimeout(r, 3)); } throw new Error('no question'); };
  const a = await next(0); seat.act(a.id, { choice: 'p253' }); const b = await next(a.id); seat.act(b.id, guestReply(['cancel'])); const c = await next(b.id);
  assert.match(seat.view().error, /^You chose Cancel\. So p253 Austere Command was not cast/u); seat.act(c.id, { choice: 'no' }); await done; assert.deepEqual(calls, ['p253', '3', 'no']);
});

test('decayed tokens and shadow creatures are not offered for blocks they can’t make', () => {
  const at = (blocker, attacker) => ({ incoming_attackers: [{ id: 'p9', name: 'Ape', power: '3', ...attacker }], board: [{ is_you: true, battlefield: [{ id: 'p1', name: 'Mine', ...blocker }] }], choices: [{ id: 'p1', name: 'Mine', choice_type: 'blocker' }] });
  const said = (b, a) => { const p = at(b, a); return [blockOptions(p, p.choices[0]), blockError(p, ['p1:p9'])]; };
  for (const rule of ['Decayed <i>(This creature can\'t block. When it attacks, sacrifice it at end of combat.)</i>', 'Menace, decayed']) { const [line, error] = said({ rules: [rule] }); assert.match(line, /can't block/u); assert.match(error, /can't block/u); }
  assert.match(said({ rules: ['Shadow'] })[0], /no shadow/u); assert.match(said({ rules: ['Shadow'] })[1], /only creatures with shadow/u); assert.equal(said({ rules: ['Shadow'] }, { rules: ['Shadow'] })[1], null);
  const both = at({ rules: ['Decayed'] }); both.action_type = 'GAME_SELECT'; both.message = 'Select blockers'; both.action_pending = true;
  assert.match(renderDecision(both), /Not choices: p1 Mine — can't block[^]*no legal block here/u); assert.doesNotMatch(renderDecision(both), /-> "p1"/u);
  const two = { ...both, board: [{ is_you: true, battlefield: [both.board[0].battlefield[0], { id: 'p2', name: 'Bear' }] }], choices: [both.choices[0], { id: 'p2', name: 'Bear', choice_type: 'blocker' }] };
  assert.match(renderDecision(two), /-> "p2"/u); assert.doesNotMatch(renderDecision(two), /no legal block here|-> "p1"/u);
  assert.equal(said({ rules: ['Create a 2/2 token with decayed.'] })[1], null);
});
