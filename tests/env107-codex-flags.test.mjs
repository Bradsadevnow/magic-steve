// What Codex flagged from the other chair in match c7513965 (2026-12-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { cardLine, guestText } from '../tools/seat.mjs';

const bolt = { id: 'p9', name: 'Bolt', action: 'cast' };
const at = (context, extra = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play', context, choices: [bolt], board: [], ...extra });
/** A seat fed these prompts in order; `asked` is what reached the player, `sent` what reached the game. */
function chair(prompts, options = {}) {
  const sent = [];
  let i = 0;
  const seat = createHumanSeat({ name: 'Codex', pollMs: 1, beatMs: 1, ...options, bridge: { call: async (tool, args) => {
    if (tool === 'choose_action') { sent.push(args); i++; return i < prompts.length ? prompts[i] : { game_over: true }; }
    return tool === 'get_action_choices' ? prompts[i] : {};
  } } });
  const done = seat.run();
  return { seat, sent, done, ask: async () => { for (let n = 0; n < 500; n++) { const q = seat.view().prompt; if (q) return q; await new Promise(r => setTimeout(r, 2)); } assert.fail('never asked'); } };
}

test('endturn on the other player’s turn leaves his own next turn alone', async () => {
  const c = chair([at('T3 End/End Turn (Steve)'), at('T3 Precombat Main/Precombat Main (Codex)'), at('T3 Postcombat Main/Postcombat Main (Codex)')]);
  c.seat.act((await c.ask()).id, { choice: 'no', end_turn: true });
  const main = await c.ask();
  assert.equal(main.why, 'main', 'the same round, but his turn');
  c.seat.act(main.id, { choice: 'no', end_turn: true });
  await c.done;
  assert.equal(c.sent.length, 3, 'on his own turn it still skips the rest');
});

test('the winner isn’t asked who starts', async () => {
  const p = { action_pending: true, action_type: 'GAME_TARGET', message: 'Select a starting player', context: 'T1 ()', required: true, choices: [{ id: 'p2', name: 'Steve' }, { id: 'p1', name: 'Codex' }], board: [] };
  const c = chair([p], { first: 'Steve' });
  await c.done;
  assert.deepEqual(c.sent, [{ choice: 'p2' }]);
});

const block = (incoming, active = 'Steve') => ({ name: 'Codex', active, board: [{ name: 'Codex', is_you: true, battlefield: [] }], prompt: { id: 110, why: 'block', action_type: 'GAME_SELECT', message: 'Select blockers', incoming, choices: [{ id: 'p3', name: 'Ragavan', choice_type: 'blocker' }] } });
test('each blocker says what it can block', () => {
  const tamiyo = { id: 'p14', name: 'Tamiyo', rules: ['Flying'] }, bear = { id: 'p20', name: 'Bear', rules: [] };
  assert.match(guestText(block([tamiyo]), {}), /Not choices: p3 Ragavan.*can't block any attacker: p14 Tamiyo \(flying\)[^]*no legal block here/u);
  assert.match(guestText(block([tamiyo, bear]), {}), /can block p20 Bear; can't block p14 Tamiyo/u);
  assert.match(guestText(block([bear]), {}), /— can block p20 Bear/u);
  assert.match(guestText(block([{ id: 'p8', name: 'Ghost', rules: ["{this} can't be blocked."] }]), {}), /can't block any attacker: p8 Ghost \(can't be blocked\)/u);
  const kappa = { id: 'p10', name: 'Kappa Cannoneer', rules: ["Whenever {this} or another artifact you control enters, put a +1/+1 counter on {this}. It can't be blocked this turn."] };
  assert.match(guestText(block([kappa]), {}), /p10 Kappa Cannoneer may be unblockable this turn/u);
});

test('endturn is offered only on his own turn', () => {
  const seat = active => ({ name: 'Codex', active, board: [], prompt: { id: 1, why: 'main', action_type: 'GAME_SELECT', message: 'Play', choices: [bolt] } });
  assert.match(guestText(seat('Codex'), {}), /or   endturn/u);
  assert.doesNotMatch(guestText(seat('Steve'), {}), /endturn/u);
});

test('Pithing Needle shows its named card every time', () => {
  const needle = { id: 'p159', name: 'Pithing Needle', rules: ['As {this} enters, choose a card name.', 'Activated abilities of sources with the chosen name can\'t be activated.', 'Chosen name: Urza\'s Saga'] };
  assert.match(cardLine(needle), /Pithing Needle \(Chosen name: Urza's Saga\)/u);
  assert.equal(cardLine({ ...needle, rules: needle.rules.slice(0, 2) }), 'p159 Pithing Needle');
});
