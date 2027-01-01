// Brad's chair (2026-12-24): a person in Steven's seat, clicking on the Table. What must hold: he is asked exactly when
// there is something to decide, his screen never carries Steve's hand, Freeze holds a move before it goes in, a flag
// lands on the right decision, thinking for a long time is not a stall, and his games stay out of the pooled numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { answerArgs, createHumanSeat, manaStop, momentOf, stopReason } from '../server/magic/human-seat.mjs';
import { createWorkshop, workshopDeckFile, workshopRef } from '../server/magic/workshop.mjs';
import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { pairSeatLaunch, STEVEN_PORT } from '../server/magic/launch.mjs';
import { clickTargets, controlsFor, landPlan, nextTap, offTable, promptKind } from '../public/js/play-prompt.js';
import { isBrads, marksFor, newPicks, podPlay } from '../public/js/table-seat.js';
import { cover, handPattern } from '../public/js/planner-cover.js';

const until = async (check, what) => {
  for (let i = 0; i < 400; i++) { const v = check(); if (v) return v; await new Promise(r => setTimeout(r, 10)); }
  assert.fail(`never happened: ${what}`);
};
const select = (context, extra = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play', context, choices: [], ...extra });
const bolt = { id: 'p9', index: 0, name: 'Lightning Bolt', action: 'cast' };

test('momentOf reads the turn, the step and the place on the strip', () => {
  assert.deepEqual(momentOf('T11 Precombat Main/Precombat Main (Steve) YOUR_MAIN'), { turn: 11, step: 'Precombat Main', active: 'Steve', phase: 'Main' });
  assert.equal(momentOf('T7 Combat/Declare Attackers (Brad)').phase, 'Combat');
  assert.equal(momentOf('T7 End/End Turn (Brad)').phase, 'End');
  assert.equal(momentOf('T1 ()').phase, null);
});

test('stopReason: asked when there is something to decide, and only then', () => {
  const main = select('T3 Precombat Main/Precombat Main (Brad)', { choices: [bolt] });
  assert.equal(stopReason({ action_type: 'GAME_ASK', message: 'Mulligan down to 6 cards?', context: 'T1 ()' }), 'question');
  assert.equal(stopReason(main), 'main');
  assert.equal(stopReason({ ...main, choices: [] }), null, 'nothing to play');
  assert.equal(stopReason(select('T3 Beginning/Upkeep (Brad)', { choices: [bolt] })), null, 'an upkeep nobody asked for');
  assert.equal(stopReason(select('T3 Beginning/Upkeep (Brad)'), { stops: ['Upkeep'] }), 'stop', 'a phase he clicked, even with nothing to play');
  assert.equal(stopReason(select('T4 Beginning/Draw (Steve)'), { every: true }), 'every');
  const theirs = [{ name: 'Tarmogoyf', owner: 'Steve' }];
  assert.equal(stopReason(select('T4 Precombat Main/Precombat Main (Steve)', { stack: theirs, choices: [bolt] })), 'respond');
  assert.equal(stopReason(select('T4 Precombat Main/Precombat Main (Steve)', { stack: theirs })), null, 'no answer in hand');
  assert.equal(stopReason({ ...main, stack: [{ name: 'Kird Ape', owner: 'Brad' }] }), null, 'his own spell just resolves');
  const attack = select('T3 Combat/Declare Attackers (Brad)', { choices: [{ id: 'p1', choice_type: 'attacker' }] });
  assert.equal(stopReason(attack), 'attack');
  assert.equal(stopReason(attack, { skip_turn: 3 }), null, 'End turn skips his attack');
  assert.equal(stopReason(attack, { skip_turn: 1 }), 'attack', 'only on the turn he ended');
  assert.equal(stopReason(select('T4 Combat/Declare Blockers (Steve)', { choices: [{ id: 'p1', choice_type: 'blocker' }] }), { skip_turn: 4 }), 'block');
  assert.equal(stopReason(select('T4 End/End Turn (Steve)', { choices: [bolt] })), 'end');
  assert.equal(stopReason(select('T4 End/End Turn (Steve)', { choices: [{ id: 'p2', action: 'activate' }] })), null);
});

test('answerArgs passes on only what the prompt offers', () => {
  const block = { choices: [{ id: 'p5', choice_type: 'blocker' }], incoming_attackers: [{ id: 'p1' }] };
  assert.deepEqual(answerArgs({ blockers: 'p5:p1' }, block), { blockers: 'p5:p1' });
  assert.throws(() => answerArgs({ blockers: 'p5:p7' }, block));
  assert.throws(() => answerArgs({ attackers: 'p5' }, block));
  assert.deepEqual(answerArgs({ choice: '1' }, { choices: [{ index: 0 }, { index: 1 }] }), { choice: '1' });
  assert.throws(() => answerArgs({ choice: 'p99' }, { choices: [bolt] }));
  assert.deepEqual(answerArgs({ choice: 'p9', mana_plan: 'p1:1,p2' }, { choices: [bolt] }), { choice: 'p9', mana_plan: 'p1:1,p2' });
  assert.throws(() => answerArgs({ choice: 'p9', mana_plan: 'RED; drop' }, { choices: [bolt] }));
  assert.throws(() => answerArgs({ amount: 9 }, { min: 0, max: 3 }));
  assert.deepEqual(answerArgs({ amounts: [2, 1] }, { items: [{}, {}] }), { amounts: [2, 1] });
  assert.deepEqual(answerArgs({ pile: 2 }, {}), { pile: 2 });
});

test('he can make mana by hand, and is asked again with it floating', async () => {
  const main = select('T1 Precombat Main/Precombat Main (Brad)', { choices: [bolt] });
  assert.deepEqual(answerArgs({ tap: 'p12' }, main), { choice: 'tap:p12' });
  assert.throws(() => answerArgs({ tap: 'p12; no' }, main)); assert.throws(() => answerArgs({ tap: 'p12' }, { action_type: 'GAME_TARGET', choices: [] }));
  assert.throws(() => answerArgs({ tap: 'p12' }, { ...main, choices: [{ id: 'p12', choice_type: 'attacker' }] }));
  const pool = [{ is_you: true, mana_pool: { green: 3 } }], dry = { ...main, choices: [] };
  assert.equal(manaStop(dry, { board: pool }), 'main', 'passing would throw it away'); assert.equal(manaStop(dry), null);
  assert.equal(manaStop({ ...dry, context: 'T2 Beginning/Upkeep (Steve)' }, { tapped: true }), 'stop');
  const steps = [main, { action_pending: true, action_type: 'GAME_CHOOSE_CHOICE', message: 'Choose a color', choices: [{ index: 0, description: 'Green' }] }, dry, null], calls = []; let at = 0;
  const bridge = { async call(name, args) {
    if (name === 'get_action_choices') return steps[at];
    if (name === 'get_game_state') return { available: true, snapshot_id: at, turn: 1, active_player: 'Brad', players: [{ name: 'Brad', is_you: true, battlefield: [], mana_pool: { green: at > 1 ? 3 : 0 } }] };
    if (name === 'choose_action') { calls.push(args); at++; return steps[at] ?? { success: true, game_over: true }; }
    return {};
  } };
  const seat = createHumanSeat({ bridge, pollMs: 2, beatMs: 1 }), done = seat.run(), next = async id => until(() => seat.view().prompt?.id > id && seat.view().prompt, 'the next question');
  const a = await next(0); seat.act(a.id, { tap: 'p12' }); const b = await next(a.id); assert.equal(b.why, 'question'); seat.act(b.id, { choice: '0' });
  const c = await next(b.id); assert.equal(c.why, 'main', 'nothing to play, and still his'); assert.equal(seat.view().board[0].mana_pool.green, 3);
  seat.act(c.id, { choice: 'no' }); await done; assert.deepEqual(calls, [{ choice: 'tap:p12' }, { choice: '0' }, { choice: 'no' }]);
});

test('tapping by hand lights what makes mana, and floating mana keeps Space from moving on', () => {
  const land = { id: 'p1', name: 'Forest', card_types: ['Land'] }, druid = { id: 'p2', name: 'Incubation Druid', card_types: ['Creature'], rules: ['{T}: Add one mana of any type.'] }, bear = { id: 'p3', name: 'Bear', card_types: ['Creature'] };
  const play = { pod: true, game: { status: 'running' }, seat: { name: 'Brad', active: 'Brad', board: [{ name: 'Brad', is_you: true, battlefield: [land, { ...druid }, bear, { ...land, id: 'p4', tapped: true }], hand: [{ id: 'p9', name: 'Lightning Bolt' }] }, { name: 'GPT', battlefield: [] }], prompt: { id: 1, action_type: 'GAME_SELECT', why: 'main', choices: [{ ...bolt }, { id: 'p3', action: 'activate' }] } } };
  const lit = more => [...marksFor(play, newPicks(), more)].filter(([, m]) => m.can).map(([id]) => id);
  assert.deepEqual(lit({ tapping: true }), ['p1', 'p2', 'p9']); assert.deepEqual(lit({}), ['p3', 'p9']);
  const go = pool => controlsFor({ action_type: 'GAME_SELECT', why: 'main' }, { yourTurn: true, phase: 'Main', pool }).go; assert.equal(go('').space, true); assert.equal(go('{G}').space, false);
});

test('the seat skips empty windows, re-asks after a refusal, and never calls pass_priority', async () => {
  const steps = [select('T1 Beginning/Upkeep (Brad)'), select('T1 Precombat Main/Precombat Main (Brad)', { choices: [bolt] })];
  const calls = [];
  let at = 0, refuse = true;
  const bridge = { async call(name, args) {
    if (name === 'get_action_choices') return steps[at];
    if (name === 'choose_action') {
      calls.push(args);
      if (args.choice === 'p9' && refuse) { refuse = false; return { success: false, error: 'not now' }; }
      at++;
      return steps[at] ?? { success: true, game_over: true };
    }
    if (name === 'pass_priority') assert.fail('pass_priority answers windows by itself');
    return {};
  } };
  const moves = [];
  const seat = createHumanSeat({ bridge, pollMs: 2, beatMs: 1, onMove: m => moves.push(m) });
  const done = seat.run();
  const first = await until(() => seat.view().prompt, 'the main phase');
  assert.equal(first.why, 'main');
  assert.throws(() => seat.act(first.id + 1, { choice: 'no' }), /passed/);
  seat.act(first.id, { choice: 'p9' });
  const again = await until(() => seat.view().prompt?.id > first.id && seat.view(), 'the same question again');
  assert.equal(again.error, 'not now');
  seat.act(again.prompt.id, { choice: 'no' });
  await done;
  assert.deepEqual(calls, [{ choice: 'no' }, { choice: 'p9', auto_tap: true }, { choice: 'no' }]);
  assert.deepEqual(moves.map(m => m.auto), [true, false, false]);
  assert.equal(seat.view().over, true);
});

test('Brad’s launch seats him by name in the second chair', () => {
  const join = pairSeatLaunch({ seat: 'join', deckFile: 'b.dck', port: STEVEN_PORT, gameType: 'Two Player Duel', terminalFile: '', tableId: 't', script: 's', guest: 'Brad' });
  assert.equal(join.env.MAGIC_BRIDGE_USERNAME, 'Brad');
});

// ---------- a whole game through the runtime ----------
const cards = [
  { name: 'Token Boss', commander: true, identity: 'R', type: 'Legendary Creature', text: 'Create a token.' },
  { name: 'Mountain', identity: 'R', type: 'Basic Land', text: '' },
].map(card => ({ legal: ['commander'], xmage: true, cost: '', mv: 0, keywords: [], tags: [], ...card }));
const catalog = { cards, byName: new Map(cards.map(card => [card.name.toLowerCase(), card])) };
const printings = new Map(cards.map((card, index) => [card.name.toLowerCase(), { name: card.name, set: 'FIX', number: index + 1 }]));

async function table(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-page-'));
  const db = new DatabaseSync(path.join(dir, 'deck.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const home = createWorkshop({ db: () => db, callModel: async () => ({ content: '{}' }), load: () => catalog, directory: () => dir });
  const draft = home.create('Red Workshop');
  const brewed = home.change(draft.id, { generation: draft.generation, edits: [{ action: 'commander', name: 'Token Boss' }, { action: 'add', name: 'Mountain', count: 99 }] });
  const saved = await home.save(brewed.id, { generation: brewed.generation });
  const deck = home.resolve(workshopRef(saved.id, 1));
  // Steve moves, then Brad, then it ends. Each bridge knows only its own hand.
  const board = (me, them, secret) => [
    { name: me, is_you: true, is_active: true, life: 40, library_size: 90, hand_size: 2, hand: [{ id: 'p8', name: 'Mountain', is_land: true }, { id: 'h1', name: secret }], battlefield: [] },
    { name: them, life: 40, library_size: 90, hand_size: 2, battlefield: [] }];
  const window = (me, them, secret) => select(`T1 Precombat Main/Precombat Main (${me})`, { choices: [{ id: 'p8', index: 0, name: 'Mountain', action: 'land' }], board: board(me, them, secret) });
  let steveMoved = false, bradMoved = false, release;
  const bradDone = new Promise(r => { release = r; });
  const steve = { async call(name) {
    if (name === 'pass_priority') { if (steveMoved) { await bradDone; return { game_over: true }; } return window('Steve', 'Brad', 'STEVE SECRET'); }
    if (name === 'choose_action') { steveMoved = true; await bradDone; return { game_over: true }; }
    if (name === 'get_game_history') return { history: 'Turn 1 (Steve):\n    - Steve played Mountain', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: 'Brad has lost the game. Steve has won the game', cursor: 1 };
    return {};
  } };
  const brad = { async call(name, args) {
    if (name === 'get_action_choices') return steveMoved && !bradMoved ? window('Brad', 'Steve', 'BRAD CARD') : { action_pending: false };
    if (name === 'choose_action') { bradMoved = true; release(); return { success: true, game_over: true, got: args }; }
    if (name === 'get_game_state') return { available: true, snapshot_id: 1, turn: 1, phase: 'Precombat Main', step: 'Precombat Main', active_player: 'Brad', players: board('Brad', 'Steve', 'BRAD CARD'), stack: [], combat: [] };
    return {};
  } };
  const opened = [], waits = [];
  const runtime = createMagicRuntime({ dir, prepareWorkshopDeck: (item, folder) => workshopDeckFile(item, folder, printings),
    openPair: async o => { opened.push(o); return { url: 'http://localhost:19000/mcp', stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, terminalFile: null, close: async () => {}, endMatch: async () => release() }; },
    bridgeFactory: (url, opts) => { waits.push(opts?.timeoutMs); return url.includes(String(STEVEN_PORT)) ? brad : steve; },
    callModel: async ({ messages }) => ({ content: messages[0].content.includes('goals and plans') ? '{"ops":[]}' : '{"choice":"p8","why":"Land drop"}' }),
    pairStallMs: 1 });
  const input = { mode: 'knowledge', run_mode: 'coaching', launch: true, opponent: 'brad', rules: false };
  return { dir, home, saved, runtime, opened, waits, start: () => runtime.start(input, { deck, opponent: deck}) };
}

test('a whole game: freeze, peek, flag, a clicked move, a result, and no pooled record', async t => {
  const g = await table(t);
  g.runtime.across.prefs({ every: false, stops: ['End', 'nonsense'] });
  await g.start();
  g.runtime.across.freeze(true);
  const held = await until(() => g.runtime.across.snapshot().steve.held, 'Steve held before his move');
  assert.equal(g.runtime.across.snapshot().seat.prompt, null, 'his move has not gone in');
  const peek = g.runtime.across.peek();
  assert.equal(peek.upcoming.what, 'chose Mountain');
  assert.equal(peek.upcoming.why, 'Land drop');
  assert.ok(peek.hand.includes('STEVE SECRET'));
  assert.ok(!JSON.stringify(g.runtime.across.snapshot()).includes('STEVE SECRET'), 'the page itself never gets his hand');
  g.runtime.across.flag({ n: held, kind: 'Just weird', note: 'why now?' });
  g.runtime.across.freeze(false);
  const prompt = await until(() => g.runtime.across.snapshot().seat.prompt, 'Brad’s turn');
  await new Promise(r => setTimeout(r, 60));   // longer than the pair stall: Brad may think as long as he likes
  g.runtime.across.act(prompt.id, { choice: 'p8' });
  await g.runtime.current().done;
  const end = g.runtime.across.snapshot();
  assert.equal(end.game.status, 'finished', end.game.error);
  assert.equal(end.game.result.winner, 'steve');
  assert.deepEqual(end.prefs.stops, ['End']);
  assert.ok(g.waits.every(ms => ms > 60 * 60 * 1000), 'a slow human never times out Steve’s call');
  assert.equal(g.opened[0].guest, 'Brad');

  const folder = path.join(g.dir, end.game.id);
  const read = name => fs.readFileSync(path.join(folder, name), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const flag = read('flags.jsonl')[0];
  assert.equal(flag.n, held);
  assert.equal(flag.made, false, 'flagged before it went in');
  assert.ok(read('decisions.jsonl').some(d => d.n === flag.n && d.held_ms >= 0 && d.prompt));
  assert.deepEqual(read('brad-moves.jsonl')[0].args, { choice: 'p8' });
  const meta = JSON.parse(fs.readFileSync(path.join(folder, 'meta.json'), 'utf8'));
  assert.equal(meta.opponent, 'brad');
  assert.equal(meta.run_mode, 'benchmark');
  assert.deepEqual(g.home.detail(g.saved.id).games, [], 'the deck’s record ignores it');
});

test('stopping while frozen lets everything go', async t => {
  const g = await table(t);
  await g.start();
  g.runtime.across.freeze(true);
  await until(() => g.runtime.across.snapshot().steve.held, 'held');
  g.runtime.stop();
  await g.runtime.current().done;
  assert.equal(g.runtime.current().busy, false);
});

test('the page: every kind of question gets its own way of asking, and Space never gives something up', () => {
  const kind = (action_type, response_type, extra = {}) => promptKind({ action_type, response_type, message: '', ...extra });
  assert.equal(kind('GAME_SELECT', 'select', { why: 'main' }), 'main');
  assert.equal(kind('GAME_SELECT', 'select', { why: 'block' }), 'block');
  assert.equal(kind('GAME_ASK', 'boolean', { message: 'Mulligan down to 6 cards?' }), 'mulligan');
  assert.equal(kind('GAME_ASK', 'boolean', { message: 'Pay 2 life?' }), 'ask');
  assert.equal(kind('GAME_PLAY_MANA', 'select'), 'mana');
  assert.equal(kind('GAME_GET_MULTI_AMOUNT', 'multi_amount'), 'split');
  assert.equal(kind('GAME_CHOOSE_PILE', 'pile', { pile1: [] }), 'pile');
  assert.equal(kind('GAME_CHOOSE_CHOICE', 'index'), 'pick');
  const people = [{ id: 'p1', target_type: 'player', is_you: true }, { id: 'p2', target_type: 'player' }];
  assert.equal(kind('GAME_TARGET', 'index', { message: 'Select a starting player', choices: people }), 'start', 'two plain buttons, not a target to find');
  assert.equal(kind('GAME_TARGET', 'index', { message: 'Select target player', choices: people }), 'target');
  const search = { action_type: 'GAME_TARGET', response_type: 'index', required: false, message: 'Select up to one card' };
  assert.equal(controlsFor(search).go.label, 'Done');
  assert.ok(!controlsFor(search).go.space, 'Space must not throw away a search');
  assert.ok(controlsFor({ ...search, message: 'Select cards (selected 1 of 2)' }).go.space);
  assert.equal(controlsFor({ ...search, required: true, message: 'Select target creature' }).go.off, true);
  const main = controlsFor({ action_type: 'GAME_SELECT', why: 'main', message: '' }, { yourTurn: true, phase: 'Main' });
  assert.deepEqual([main.go.reply, main.alt.reply], [{ choice: 'no' }, { choice: 'no', end_turn: true }]);
});

test('the page: choices that are not on the table go to the panel, and players are clickable', () => {
  const p = { choices: [{ index: 0, id: 'p5', name: 'Kird Ape', target_type: 'permanent' }, { index: 1, id: 'p9', name: 'Forest', target_type: 'card' }, { index: 2, id: 'p1', target_type: 'player', is_you: true }, { id: 'all', choice_type: 'special' }] };
  assert.deepEqual(offTable(p, new Set(['p5'])).map(c => c.name), ['Forest']);
  assert.deepEqual([...clickTargets(p).keys()], ['p5', 'p9', 'me']);
});

test('the Table lights up what the question offers, and shows what is picked', () => {
  const card = (id, name, more = {}) => ({ id, name, card_types: ['Creature'], rules: [], ...more });
  const mountain = card('l1', 'Mountain', { card_types: ['Land'], rules: ['{T}: Add {R}.'] });
  const play = prompt => ({ game: { id: 'g', status: 'running' }, seat: { name: 'Brad', active: 'Brad', stack: [{ id: 'k1', name: 'Shock' }], prompt: { id: 1, message: '', choices: [], ...prompt },
    board: [{ is_you: true, name: 'Brad', hand: [card('h1', 'Bolt', { mana_cost: '{R}' }), card('h2', 'Wrath of God', { mana_cost: '{2}{W}{W}' })], battlefield: [card('a1', 'Ape'), card('a2', 'Ape'), mountain] }, { name: 'Steve', battlefield: [card('b1', 'Goyf'), card('b2', 'Goyf')] }] } });
  const main = play({ action_type: 'GAME_SELECT', why: 'main', choices: [{ id: 'h1', action: 'cast' }] });
  assert.deepEqual(Object.fromEntries(marksFor(main)), { h1: { can: true }, h2: { why: 'No white mana' } });
  assert.equal(marksFor(main, newPicks(), { busy: true }).size, 0, 'nothing is clickable while an answer is on its way');
  // Paying by hand: only lands light up, and the tapped one says its color.
  const paying = marksFor(main, { ...newPicks(), paying: { key: 'h1', name: 'Bolt' }, lands: [{ id: 'l1', at: 0, label: '{R}' }] });
  assert.deepEqual([paying.get('l1'), paying.get('h1').on, paying.has('a1')], [{ can: true, on: true, own: '{R}' }, true, false]);
  // Blocks name both sides, and an unblocked twin stays apart from the blocked one.
  const block = play({ action_type: 'GAME_SELECT', why: 'block', incoming: [{ id: 'b1' }, { id: 'b2' }], choices: [{ id: 'a1', choice_type: 'blocker' }, { id: 'a2', choice_type: 'blocker' }] });
  const marks = marksFor(block, { ...newPicks(), blocks: new Map([['a1', 'b1']]), pick: 'a2' });
  assert.deepEqual([marks.get('a1').note, marks.get('b1').note, marks.get('b2')], ['🛡 Blocks Goyf', '🛡 Blocked by Ape', { aim: true }]);
  const bolt = play({ action_type: 'GAME_TARGET', message: 'Select any target', choices: [{ id: 'p1', target_type: 'player', is_you: true }, { id: 'p2', target_type: 'player' }, { id: 'b1' }, { id: 'k1' }] });
  assert.deepEqual([...marksFor(bolt).keys()].sort(), ['b1', 'him', 'k1', 'me']);
  assert.ok(isBrads(main) && !isBrads({ game: { opponent_name: 'Codex' } }), 'an agent in the chair gives Brad no buttons');
});

test('the page: clicking a two-color land steps through its colors, then lets it go', () => {
  const dual = { id: 'p3', rules: ['{T}: Add {R}.', '{T}: Add {G}.'] }, basic = { id: 'p4', rules: ['{T}: Add {R}.'] };
  let taps = nextTap(nextTap([], basic), dual);
  assert.equal(landPlan(taps), 'p4,p3:0');
  taps = nextTap(taps, dual);
  assert.equal(landPlan(taps), 'p4,p3:1');
  assert.equal(landPlan(nextTap(taps, dual)), 'p4');
  assert.equal(landPlan(nextTap(taps, basic)), 'p3:1');
});

test('the planner cover hides every card in his hand, short names too, and nothing else', () => {
  const hand = handPattern(['Doran, the Siege Tower', 'Forest']);
  assert.equal(cover('Land Forest, then Doran, the Siege Tower. Doran holds. Reforestation stays.', hand), 'Land 🂠 hidden card, then 🂠 hidden card. 🂠 hidden card holds. Reforestation stays.');
  assert.equal(cover('two Ohran Vipers', handPattern(['Ohran Viper'])), 'two 🂠 hidden card');
  assert.equal(cover('Attack', handPattern([])), 'Attack');
});

test('updates to the page are numbered so a late one can be ignored', () => {
  const rt = fs.readFileSync(new URL('../server/magic/runtime.mjs', import.meta.url), 'utf8');
  assert.match(rt, /seq: playSeq = Math\.max\(playSeq \+ 1, Date\.now\(\)\)/);
});

test('at a table of four every opponent is a target of their own', () => {
  const p = { action_type: 'GAME_TARGET', message: 'Select any target', choices: [{ id: 'p1', name: 'Brad', is_you: true, target_type: 'player' }, { id: 'p2', name: 'GPT', target_type: 'player' }, { id: 'p3', name: 'Codex', target_type: 'player' }] };
  assert.deepEqual([...clickTargets(p, { many: true })].map(([k, t]) => [k, t.key]), [['me', 'p1'], ['p:GPT', 'p2'], ['p:Codex', 'p3']]);
  assert.equal(promptKind({ ...p, message: 'Select a starting player' }), 'start');
  const seat = { name: 'Brad', active: 'Brad', board: [{ name: 'Brad', is_you: true, battlefield: [] }, { name: 'GPT', battlefield: [] }, { name: 'Codex', battlefield: [] }], prompt: p };
  const view = { active: true, table: { id: 't', status: 'playing', chairs: [{ name: 'Brad', status: 'playing' }], result: null }, you: { name: 'Brad', seat, prefs: { every: false, stops: [] } } };
  const play = podPlay(view, 'Brad');
  assert.ok(isBrads(play));
  assert.deepEqual([...marksFor(play).keys()], ['me', 'p:GPT', 'p:Codex']);
  assert.equal(podPlay(view, null), null, 'nobody was dealt in, so nothing can be clicked');
  assert.equal(podPlay({ ...view, table: { ...view.table, chairs: [{ name: 'Brad', status: 'out' }] } }, 'Brad').game.status, 'out');
});
