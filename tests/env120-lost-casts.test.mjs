// Environment 120: a cast that was lost is said out loud, and one that worked isn't called lost. From the best of three between
// Claude Code and Claude on the web (2026-12-31_21-09-15).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ENV_VERSION } from '../server/magic/decide.mjs';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { playGame } from '../server/magic/play.mjs';

test('environment 120', () => assert.ok(ENV_VERSION >= 120));

const bolt = { id: 'p8', name: 'Rift Bolt', action: 'cast', index: 0 }, other = { id: 'p9', name: 'Lava Spike', action: 'cast', index: 1 };
/** One answer in a direct seat, and what the seat is told next. `after` is where its cards are then. */
async function told(t, after, history) {
  const prompt = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T1 Precombat Main/Precombat Main (Web) YOUR_MAIN', stack: [], choices: [bolt, other] };
  let at = 0, snap = 0;
  const zones = [{ hand: [bolt, other], exile: [] }, after];
  const chair = createHumanSeat({ name: 'Web', pollMs: 2, beatMs: 1, bridge: { call: async tool => {
    if (tool === 'get_action_choices') return prompt;
    if (tool === 'choose_action') { at = 1; return prompt; }
    if (tool === 'get_game_state') return { available: true, snapshot_id: ++snap, turn: 1, players: [{ name: 'Web', is_you: true, life: 20, battlefield: [], graveyard: [], ...zones[at] }, { name: 'Steve', life: 20, battlefield: [] }] };
    if (tool === 'get_game_history') return { cursor: at, history: at ? history : '' };
    return {};
  } } });
  t.after(() => chair.finish());
  void chair.run().catch(() => {});
  const asked = async before => { for (let i = 0; i < 500; i++) { const v = chair.view(); if (v.prompt && v.prompt.id !== before) return v; await new Promise(r => setTimeout(r, 4)); } throw new Error('never asked'); };
  const first = await asked();
  chair.act(first.prompt.id, { choice: 'p8' });
  return (await asked(first.prompt.id)).error;
}

test('a suspended card is in exile, and nobody says it was cancelled', async t => {
  assert.equal(await told(t, { hand: [other], exile: [bolt] }, 'Web suspended Rift Bolt'), null);
});
test('a card back in the hand still says so', async t => {
  assert.match(await told(t, { hand: [bolt, other], exile: [] }, '[System] Spell cancelled — not enough mana to complete payment.'), /casting p8 Rift Bolt and the game cancelled it/u);
});

test('a cancel found in a window nobody was asked about is told with the next question, once', async () => {
  const leak = { id: 'p13', name: 'Mana Leak', mana_cost: '{1}{U}', index: 0, action: 'cast', card_types: ['Instant'] };
  const land = { id: 'p78', name: 'Forest', index: 0, action: 'land', card_types: ['Land'] };
  const board = [{ name: 'Steve', is_you: true, life: 13, hand: [leak, land], mana_pool: {}, battlefield: [
    { id: 'p97', name: 'Island', tapped: false, is_land: true, card_types: ['Land'], rules: ['{T}: Add {U}.'] },
    { id: 'p134', name: 'Eldrazi Spawn Token', tapped: false, token: true, card_types: ['Creature'], rules: ['Sacrifice this creature: Add {C}.'] }] }, { name: 'Web', life: 18, battlefield: [] }];
  const ask = (turn, who, choices) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play instants and activated abilities', response_type: choices.length ? 'select' : 'boolean', pass_legal: true, choices, board,
    context: `T${turn} Precombat Main/Precombat Main (${who})${who === 'Steve' ? ' YOUR_MAIN' : ''}` });
  // He casts it; the next window has nothing to offer and is passed for him; then it is his turn, twice.
  const script = [ask(2, 'Web', [leak]), ask(2, 'Web', []), ask(3, 'Steve', [land]), ask(3, 'Steve', [land])];
  let at = 0, sentLog = false;
  const prompts = [], rows = [];
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[at] ?? { game_over: true };
    if (name === 'choose_action') { at++; return script[at] ?? { game_over: true }; }
    if (name === 'get_game_history') { const history = at && !sentLog ? '[System] Spell cancelled — not enough mana to complete payment.' : ''; sentLog ||= Boolean(at); return { history, cursor: at + 1, event_count: 0 }; }
    return name === 'get_game_log' ? { log: '', cursor: 1 } : {};
  } };
  await playGame({ bridge, mode: 'planning', callModel: async ({ messages, maxTokens }) => {
    const planning = maxTokens === 600;
    prompts.push({ planning, text: messages.at(-1).content });
    return { content: JSON.stringify(planning ? { ops: [] } : { why: 'x', choice: prompts.filter(p => !p.planning).length === 1 ? 'p13' : 'no' }) };
  }, record: { decision: row => rows.push(row), receipt() {}, events() {}, appendLog() {}, plan() {} } });
  assert.ok(rows.some(r => r.outcome === 'auto_passed' && r.cancelled_cast?.name === 'Mana Leak'), 'found in the window passed for him');
  const asked = prompts.filter(p => !p.planning).map(p => /=== LAST ATTEMPT ===\nYou started casting p13 Mana Leak and the game cancelled it/u.test(p.text));
  assert.deepEqual(asked.slice(0, 3), [false, true, false]);
  assert.ok(prompts.some(p => p.planning && /=== LAST ATTEMPT ===/u.test(p.text)), 'planning hears it too');
});
