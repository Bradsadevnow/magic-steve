// Environment 108: what Claude (Steve's seat) and Codex (the other chair) found in match 5b9bb043, 2026-12-29.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { landwalkLine } from '../server/magic/static-facts.mjs';
import { createTableWarden } from '../server/magic/table-boundary.mjs';
import { ENV_VERSION, fallbackMove, renderDecision, renderTurnFeasibility, validateReply } from '../server/magic/decide.mjs';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { seatBoard } from '../server/magic/situation.mjs';
import { createAttackList } from '../server/magic/split-attack.mjs';
import { createGameRecord } from '../server/magic/record.mjs';
import { playGame } from '../server/magic/play.mjs';
import { createCallWatch, DEAD_CALLS } from '../server/magic/model-evidence.mjs';
import { plain } from '../public/js/play-prompt.js';
import { ending, guestText } from '../tools/seat.mjs';

test('environment 108', () => assert.ok(ENV_VERSION >= 108));

const creature = (id, name, more = {}) => ({ id, name, card_types: ['Creature'], power: '5', toughness: '5', rules: [], ...more });
const oculus = creature('p10', 'Abhorrent Oculus'), archon = creature('p12', 'Archon of Cruelty'), frog = creature('p14', 'Psychic Frog');
const board = (mine = {}, theirs = {}) => [
  { name: 'Steve', is_you: true, is_active: true, life: 7, hand: [], battlefield: [oculus, archon, frog], graveyard: [], exile: [], library_size: 35, hand_size: 3, ...mine },
  { name: 'Codex', life: 9, battlefield: [{ id: 'p141', name: 'Ajani, Nacatl Avenger', card_types: ['Planeswalker'], rules: [] }], graveyard: [], exile: [], library_size: 47, hand_size: 0, ...theirs }];
const select = (...who) => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Select attackers', context: 'T7 Combat/Declare Attackers (Steve)', board: board(),
  choices: who.map(c => ({ id: c.id, name: c.name, choice_type: 'attacker', power: '5', toughness: '5' })) });
const whom = { action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', required: true, message: 'Select a player, planeswalker, or battle to attack', context: 'T7 Combat/Declare Attackers (Steve)', board: board(),
  choices: [{ id: 'p141', name: 'Ajani, Nacatl Avenger', target_type: 'permanent' }, { id: 'p1', name: 'Codex', target_type: 'player' }] };

test('attackers named together all attack, one "whom?" at a time', () => {
  const list = createAttackList();
  list.answered(select(oculus, archon, frog), { attackers: 'p10,p12' });
  assert.deepEqual(list.now(), { asking: 'p10', then: ['p12'] });
  assert.equal(list.next(whom), null, 'whom it attacks stays his choice');
  list.answered(whom, { choice: 'p1' });
  assert.deepEqual(list.next(select(archon, frog)), { attackers: 'p12' }, 'and Frog, which he did not name, stays home');
  list.answered(select(archon, frog), { attackers: 'p12' });
  list.answered(whom, { choice: 'p141' });
  assert.equal(list.next(select(frog)), null, 'the list is done: the attack is his again, so Frog can still join');
});

test('one attacker, "all" and "no" leave nothing to follow, and an old list never reaches another combat', () => {
  for (const args of [{ attackers: 'p10' }, { choice: 'p10' }, { attackers: 'all' }, { choice: 'no' }]) {
    const list = createAttackList();
    list.answered(select(oculus, archon), args);
    list.answered(whom, { choice: 'p1' });
    assert.equal(list.next(select(archon)), null, JSON.stringify(args));
  }
  const list = createAttackList();
  list.answered(select(oculus, archon), { attackers: 'p10,p12' });
  list.answered(whom, { choice: 'p1' });
  assert.equal(list.next({ action_type: 'GAME_SELECT', message: 'Play instants and activated abilities', choices: [] }), null);
  assert.equal(list.next(select(archon)), null);
  const again = createAttackList();
  again.answered(select(oculus, archon), { attackers: 'p10,p12' });
  assert.equal(again.next(select(archon)), null, 'with no "whom?" in between the bridge finished the list itself');
});

test('the other chair gets the same: the rest of the attack goes in without asking again', async () => {
  const prompts = [select(oculus, archon), whom, select(archon), whom, select(frog)].map(p => ({ ...p, context: 'T7 Combat/Declare Attackers (Codex)' }));
  const sent = []; let i = 0;
  const seat = createHumanSeat({ name: 'Codex', pollMs: 1, beatMs: 1, bridge: { call: async (tool, args) => {
    if (tool === 'choose_action') { sent.push(args); i++; return prompts[i] ?? { game_over: true }; }
    return tool === 'get_action_choices' ? prompts[i] : {};
  } } });
  const done = seat.run();
  const ask = async () => { for (let n = 0; n < 500; n++) { const q = seat.view().prompt; if (q) return q; await new Promise(r => setTimeout(r, 2)); } assert.fail('never asked'); };
  for (const reply of [{ attackers: 'p10,p12' }, { choice: 'p1' }, { choice: 'p1' }, { choice: 'no' }]) seat.act((await ask()).id, reply);
  await done;
  assert.deepEqual(sent.map(a => a.attackers ?? a.choice), ['p10,p12', 'p1', 'p12', 'p1', 'no']);
});

test('"whom?" says which attacker it is about and which follow', () => {
  const text = renderDecision(whom, { attackNow: { asking: 'p10', then: ['p12'] }, declaredAttackers: [oculus, archon] });
  assert.match(text, /This asks whom p10 Abhorrent Oculus attacks\. p12 Archon of Cruelty follows next, and you choose for each/u);
  assert.doesNotMatch(text, /are attacking/u);
  assert.match(renderDecision(whom, { declaredAttackers: [oculus] }), /already declared: p10 Abhorrent Oculus is attacking/u);
});

test('energy is kept in the record and shown for both seats, and in the other chair', () => {
  const seats = seatBoard(board({ counters: { poison: 2 } }, { counters: { energy: 4 } }));
  const text = renderDecision({ ...select(oculus), board: seats });
  assert.match(text, /life 9, energy 4, library 47/u);
  assert.match(text, /life 7, poison 2, library 35/u);
  assert.doesNotMatch(renderDecision(select(oculus)), /energy/u);
  assert.match(guestText({ name: 'Codex', board: seats, prompt: null }, {}), /Codex\): 9 life, 4 energy, 0 in hand/u);
});

test('a condition on a card says whether it is true now', () => {
  const push = icon => ({ id: 'p24', name: 'Fatal Push', mana_cost: '{B}', card_types: ['Instant'], rules: ['Destroy target creature.', `${icon}A permanent left the battlefield under your control this turn`] });
  const read = icon => renderDecision({ ...select(oculus), board: board({ hand: [push(icon)] }), your_hand: [push(icon)] });
  assert.match(read('ICON_BAD'), /\[no\] A permanent left the battlefield/u);
  assert.match(read('ICON_GOOD'), /\[yes\] A permanent left the battlefield/u);
  assert.equal(plain('ICON_BADA permanent left'), '❌ A permanent left');
});

test('only a creature that has haste is said to have it', () => {
  const read = rules => renderDecision({ ...select(oculus), board: board({}, { battlefield: [creature('p27', 'Someone', { summoning_sick: true, rules })] }) });
  const dash = "Dash {1}{R} (You may cast this spell for its dash cost. If you do, it gains haste, and it's returned.)";
  assert.doesNotMatch(read([dash]), /has haste/u);
  assert.doesNotMatch(read(['Put a creature card onto the battlefield. It gains haste. Sacrifice it.']), /has haste/u);
  assert.match(read([dash, 'Haste']), /has haste/u);
  assert.match(read(['Flying, haste']), /has haste/u);
});

test('two triggers to order are told apart by their source', () => {
  const trigger = (id, source_card, ability_text) => ({ id, name: 'Ability', target_type: 'card', source_card, ability_text });
  const text = guestText({ name: 'Codex', board: [], prompt: { id: 82, message: 'Pick triggered ability (goes to the stack first)', choices: [
    trigger('p87', 'Guide of Souls', 'Whenever you attack, you may pay {E}{E}{E}.'), trigger('p88', 'Voice of Victory', 'Mobilize 2')] } }, {});
  assert.match(text, /\[p87\] Guide of Souls: Whenever you attack/u);
  assert.match(text, /\[p88\] Voice of Victory: Mobilize 2/u);
});

test('Steve’s own game sends the rest of the attack himself, and records it as the runtime’s move', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-attack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const free = p => ({ ...p, required: false, can_cancel: true, pass_legal: true });
  const script = [free(select(oculus, archon, frog)), whom, free(select(archon, frog)), whom, free(select(frog)), { game_over: true }];
  const sent = [], asked = [];
  let i = 0;
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { sent.push(args.attackers ?? args.choice); return script[++i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  await playGame({ bridge, record, commander: true, callModel: async ({ messages }) => {
    if (/"ops"/u.test(messages.map(m => m.content).join('\n'))) return { content: '{"ops": []}' };
    const last = messages.at(-1).content;
    asked.push(/Decision: (.*)/u.exec(last)?.[1]);
    if (/to attack$/u.test(asked.at(-1))) return { content: '{"choice": "p1", "why": "the player"}' };
    return { content: asked.length === 1 ? '{"attackers": "p10,p12", "why": "both"}' : '{"choice": "no", "why": "that is the attack"}' };
  } });
  record.finish({ winner: null });
  assert.deepEqual(sent, ['p10,p12', 'p1', 'p12', 'p1', 'no']);
  assert.equal(asked.length, 4, 'he was not asked for Archon again');
  const file = fs.readdirSync(dir, { recursive: true }).find(f => String(f).endsWith('decisions.jsonl'));
  const rows = fs.readFileSync(path.join(dir, String(file)), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r => r.outcome === 'attack_continues' ? r.decided_by : null).filter(Boolean), ['runtime']);
});

test('an attack in between does not use up the reminder to drop a paid-out mana plan', async () => {
  const forest = { id: 'p39', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] };
  const elf = { id: 'p64', index: 0, name: 'Llanowar Elves', mana_cost: '{G}', action: 'cast', playable_abilities: ['Cast Llanowar Elves'] };
  const main = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', game_seq: 1, choices: [elf] };
  const attack = { action_pending: true, action_type: 'GAME_SELECT', message: 'Select attackers', game_seq: 1, choices: [{ id: 'p15', name: 'Svyelun', choice_type: 'attacker' }] };
  let live = main;
  const sent = [];
  const warden = createTableWarden({ bridge: {
    async readChoice() { return live; },
    async readObservation() { return { available: true, snapshot_id: 1, game_seq: 1, players: [{ name: 'Steve', is_you: true, battlefield: [forest], hand: [{ ...elf }] }] }; },
    async call(name, args) { sent.push(args); return { success: true, ...(args.mana_plan && { mana_plan_set: true }) }; },
  } });
  await warden.act('steve', 'mtg_choose', { choice: 'p64', mana_plan: 'p39', auto_tap: false }, 'Pay exactly.');
  live = attack;
  await warden.act('steve', 'mtg_choose', { attackers: 'p15' }, 'Attack.');
  await warden.act('steve', 'mtg_choose', { choice: 'p15' }, 'Attack.');
  live = main;
  await warden.act('steve', 'mtg_choose', { choice: 'p64' }, 'Cast it normally.');
  assert.deepEqual(sent.map(a => [a.choice ?? a.attackers, a.auto_tap ?? null]), [['p64', false], ['p15', null], ['p15', null], ['p64', true]]);
});

const cavern = (id = 'p17') => ({ id, name: 'Cavern of Souls', is_land: true, card_types: ['Land'], tapped: false, rules: ['As {this} enters, choose a creature type.', '{T}: Add {C}.',
  "{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type, and that spell can't be countered.", 'Chosen type: Merfolk'] });

test('one Cavern of Souls is short of mana for a Merfolk, not of blue', () => {
  const harbinger = { id: 'p19', name: 'Harbinger of the Seas', mana_cost: '{1}{U}{U}', card_types: ['Creature'], subtypes: ['Merfolk', 'Wizard'], rules: [] };
  const bolt = { id: 'p20', name: 'Lightning Bolt', mana_cost: '{R}', card_types: ['Instant'], rules: [] };
  const text = renderTurnFeasibility({ action_pending: true, response_type: 'select', message: 'Play spells and abilities', context: 'T2 Precombat Main (Steve)', choices: [],
    board: [{ name: 'Steve', is_you: true, is_active: true, life: 18, battlefield: [cavern()], hand: [harbinger, bolt] }, { name: 'Antigravity', life: 20, battlefield: [] }] });
  assert.match(text, /p19 Harbinger of the Seas \{1\}\{U\}\{U\}: not payable from your lands — they make 1 mana\./u);
  assert.match(text, /p20 Lightning Bolt \{R\}: not payable from your lands — none of them make R\./u);
});

test('Leyline of the Guildpact is not listed as an Island', () => {
  const leyline = { id: 'p5', name: 'Leyline of the Guildpact', card_types: ['Enchantment'], rules: ['Lands you control are every basic land type in addition to their other types.'] };
  const pool = { id: 'p3', name: 'Breeding Pool', is_land: true, card_types: ['Land'], subtypes: ['Island'], rules: [] };
  const them = { name: 'Antigravity', battlefield: [leyline, pool] }, me = { name: 'Steve', is_you: true, battlefield: [] };
  assert.equal(landwalkLine({ name: 'Merfolk Trickster', rules: ['Islandwalk'] }, [me, them], me), "can't be blocked by Antigravity: islandwalk, and Antigravity controls Islands (Breeding Pool)");
});

test('the end of a game says how it ended, because the last blow comes after the last question', () => {
  const game = { id: 'g1', status: 'finished', result: { winner: 'steve', end_reason: 'game_over', terminal: { ending: { events: ['Antigravity loses 4 life at combat from Nethergoyf [0a1]',
    'Antigravity loses 5 life at combat from Orc Army Token [432]', 'Antigravity lost the game due life is 0 or less', 'Antigravity has lost the game.', 'Steve has won the game'] } } } };
  assert.equal(ending(game, 'guest'), 'GAME OVER: Steve won (game_over). Game g1.\nHow it ended: Antigravity loses 4 life at combat from Nethergoyf; Antigravity loses 5 life at combat from Orc Army Token; Antigravity lost the game due life is 0 or less.');
  assert.equal(ending({ id: 'g2', status: 'finished', result: { winner: 'steve', end_reason: 'game_over' } }, 'guest'), 'GAME OVER: Steve won (game_over). Game g2.');
});

test('a payment no mana choice can finish still takes an answer, so XMage can cancel the spell', () => {
  const foundry = { id: 'p59', name: 'Sacred Foundry', is_land: true, card_types: ['Land'], tapped: false, rules: ['{T}: Add {R}.', '{T}: Add {W}.'] };
  const ask = cost => ({ action_pending: true, action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Choose which mana to produce from Sacred Foundry (tapping to pay for a spell)',
    choices: [{ index: 0, description: '{T}: Add {R}.' }, { index: 1, description: '{T}: Add {W}.' }], board: [{ name: 'Steve', is_you: true, life: 15, battlefield: [foundry] }],
    casting: { id: 'p35', name: 'Force of Negation', cost } });
  assert.equal(validateReply({ choice: '0' }, ask('{U}{U}')).ok, true);
  assert.equal(validateReply({ choice: '1' }, ask('{U}{U}')).ok, true);
  assert.ok(fallbackMove(ask('{U}{U}')), 'and the runtime has a move, so the game goes on');
  assert.match(validateReply({ choice: '0' }, ask('{W}')).error, /cannot finish paying/u, 'a choice that spoils a payable spell is still refused');
  assert.equal(validateReply({ choice: '1' }, ask('{W}')).ok, true);
});

test('a game that was called off is not told as a win', () => {
  assert.equal(ending({ id: 'g3', status: 'finished', result: { winner: 'opponent', end_reason: 'stopped' } }, 'guest'), 'GAME STOPPED: it was called off and counts for nobody. Game g3.');
});

test('six dead calls in a row mean the model is gone; thinking, an answer or a refusal starts the count over', () => {
  const watch = createCallWatch({ baseMs: 1000 }), expired = new Error('Your API key has expired.');
  assert.deepEqual(Array.from({ length: DEAD_CALLS }, () => watch.failed(expired)), [1000, 2000, 4000, 8000, 16000, 0]);
  assert.equal(watch.gone, true);
  assert.equal(watch.error, 'Your API key has expired.');
  for (const alive of [Object.assign(new Error('timed out'), { partial: { content: '', reasoning: 'If I attack' } }), new Error('OpenAI declined to generate this reply.'), null]) {
    const w = createCallWatch();
    for (let i = 0; i < DEAD_CALLS - 1; i++) w.failed(expired);
    alive ? w.failed(alive) : w.answered();
    w.failed(expired);
    assert.equal(w.gone, false);
  }
});

const deadGame = async (t, callModel) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dead-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const ask = n => ({ action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', message: `Question ${n}?`, context: 'T1 Precombat Main/Precombat Main (Steve)', game_seq: n, required: false, can_cancel: true, choices: [], board: [] });
  let n = 1;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return ask(n);
    if (name === 'choose_action') return n < 12 ? ask(++n) : { game_over: true };
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  return playGame({ bridge, record, commander: true, callRetryMs: 0, callModel });
};

test('a game whose model stops answering ends with no winner instead of being passed away', async t => {
  let asked = 0;
  const gone = await deadGame(t, async () => { asked++; throw new Error('Your API key has expired.'); });
  assert.equal(gone.endReason, 'model_unreachable');
  assert.equal(gone.winner, null);
  assert.equal(gone.modelError, 'Your API key has expired.');
  assert.ok(asked <= DEAD_CALLS + 3, `${asked} calls`);
  assert.match(ending({ id: 'g4', status: 'finished', result: { winner: null, end_reason: 'model_unreachable', model_error: gone.modelError } }, 'guest'), /^GAME VOID: the model playing Steve stopped answering \(Your API key has expired\.\)/u);
});

test('a model that only plays badly, or fails now and then, still plays its game to the end', async t => {
  assert.equal((await deadGame(t, async () => ({ content: 'no idea' }))).endReason, 'game_over');
  let n = 0;
  assert.equal((await deadGame(t, async () => { if (++n % 4) throw new Error('fetch failed'); return { content: '{"choice":"no"}' }; })).endReason, 'game_over');
});

test('a creature that can\'t block is not offered or counted as a blocker (Carrion Feeder, 2026-12-29_22-29-13 #70)', async () => {
  const { blockError, blockOptions } = await import('../server/magic/block-assignment.mjs');
  const { pressure } = await import('../server/magic/table-view.mjs');
  const feeder = { id: 'p33', name: 'Carrion Feeder', power: '4', toughness: '4', tapped: false, card_types: ['Creature'], rules: ["{this} can't block.", 'Sacrifice a creature: Put a +1/+1 counter on {this}.'] };
  const bear = { id: 'p34', name: 'Bear', power: '2', toughness: '2', tapped: false, card_types: ['Creature'], rules: [] };
  const monk = { id: 'p159', name: 'Monk Token', power: '4', toughness: '4', card_types: ['Creature'], rules: ['Trample'] };
  const p = { choices: [feeder, bear].map(c => ({ id: c.id, name: c.name, choice_type: 'blocker' })), incoming_attackers: [monk],
    board: [{ name: 'Steve', is_you: true, life: 14, battlefield: [feeder, bear] }, { name: 'Claude', life: 16, battlefield: [monk] }] };
  assert.equal(blockOptions(p, p.choices[0]), " — can't block");
  assert.equal(blockOptions(p, p.choices[1]), '');
  assert.match(blockError(p, ['p33:p159']), /Carrion Feeder can't block/u);
  assert.equal(blockError(p, ['p34:p159']), null);
  assert.deepEqual(pressure(p.board).blockers.map(c => c.id), ['p34']);
});
