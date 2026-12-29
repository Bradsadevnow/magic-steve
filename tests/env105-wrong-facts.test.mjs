// Environment 105: wrong facts found by Claude in Steve's seat (2026-12-27_16-00-05), and what Codex found in the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV_VERSION, sweepLines, turnFeasibility } from '../server/magic/decide.mjs';
import { openingManaLines, openingManaPlan } from '../server/magic/opening-mana.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { createSequenceRunner, sequenceLines } from '../server/magic/sequences.mjs';
import { commanderPlanningTrigger } from '../server/magic/play.mjs';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { guestText, newRules, stackLine } from '../tools/seat.mjs';

test('environment 105', () => assert.ok(ENV_VERSION >= 105));

const island = { id: 'p12', name: 'Island', is_land: true, card_types: ['Land'], rules: ['{T}: Add {U}.'] };
const swamp = { id: 'p13', name: 'Swamp', is_land: true, card_types: ['Land'], rules: ['{T}: Add {B}.'] };
const emry = { id: 'p10', name: 'Emry, Lurker of the Loch', mana_cost: '{2}{U}', card_types: ['Creature'], power: '1', toughness: '2', rules: ['Affinity for artifacts'] };
const crypt = n => ({ id: `p7${n}`, name: "Tormod's Crypt", card_types: ['Artifact'], tapped: true, rules: ['{T}, Sacrifice {this}: Exile target player\'s graveyard.'] });
const planner = (battlefield, choices = [], hand = [emry]) => turnFeasibility({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices,
  board: [{ name: 'Steve', is_you: true, is_active: true, life: 20, hand, battlefield, graveyard: [], mana_pool: {} }, { name: 'Codex', life: 20, battlefield: [] }] }).spellChecks[0];

test('the planner takes affinity off before saying what can be paid', () => {
  const one = planner([island, crypt(1), crypt(2)]);
  assert.equal(one.status, 'available_now');
  assert.match(one.text, /costs \{U\} now, with \{2\} off for your artifacts — payable.*Leave mana_plan out/u);
  const wrong = planner([swamp, crypt(1), crypt(2)]);
  assert.equal(wrong.status, 'unpayable_now');
  assert.match(wrong.text, /costs \{U\} now.*missing \{U\}/u);
  assert.match(planner([swamp, crypt(1), crypt(2)], [{ id: 'p12', name: 'Island', action: 'land' }], [emry, island]).text, /payable from lands after playing p12 Island/u);
  assert.doesNotMatch(planner([island]).text, /off for your artifacts/u, 'no artifacts: the printed cost, as before');
});

const explosives = (counters) => ({ id: 'p11', name: 'Engineered Explosives', card_types: ['Artifact'], ...(counters && { counters }), rules: ['{2}, Sacrifice {this}: Destroy each nonland permanent with mana value equal to the number of charge counters on {this}.'] });
const sweep = (card, mine, theirs, action = 'activate') => sweepLines({ choices: [{ id: card.id, name: card.name, action }],
  board: [{ name: 'Steve', is_you: true, life: 20, hand: action === 'cast' ? [card] : [], battlefield: [...(action === 'cast' ? [] : [card]), ...mine] }, { name: 'Codex', life: 18, battlefield: theirs }] });
const cannoneer = { id: 'p13', name: 'Kappa Cannoneer', card_types: ['Artifact', 'Creature'], power: '6', toughness: '6' };
const munitions = { id: 'p87', name: 'Munitions', card_types: ['Artifact'], token: true };
const army = { id: 'p83', name: 'Orc Army Token', card_types: ['Creature'], power: '1', toughness: '1', token: true };
const bowmasters = { id: 'p6', name: 'Orcish Bowmasters', card_types: ['Creature'], power: '1', toughness: '1' };

test('Explosives lists what its counters really hit; no counters sent means zero', () => {
  assert.deepEqual(sweep(explosives(), [cannoneer, munitions, island], [army, bowmasters, swamp]),
    ["p11 Engineered Explosives has 0 charge counters, so now it destroys only what has mana value 0: 1 of yours (p87 Munitions) and 1 of Codex's (p83 Orc Army Token 1/1)."]);
  assert.match(sweep(explosives({ charge: 2 }), [cannoneer, munitions], [army, bowmasters])[0], /mana value 2: none of yours and 1 of Codex's \(p6 Orcish Bowmasters/u);
});

test('a mana value that is not known keeps the old warning', () => {
  const mystery = { id: 'p99', name: 'No Such Card Anywhere', card_types: ['Creature'], power: '3', toughness: '3' };
  assert.match(sweep(explosives(), [cannoneer, mystery], [army])[0], /destroys yours too: 2 of yours.*Only those with mana value equal/u);
  assert.doesNotMatch(sweep({ ...explosives(), id: 'p40' }, [cannoneer], [army], 'cast')[0], /has 0 charge/u, 'not on the table yet: its counters are not known');
});

const land = (name, rules) => ({ name, is_land: true, rules });
const isle = land('Island', ['{T}: Add {U}.']);
const tarn = land('Scalding Tarn', ['{T}, Pay 1 life, Sacrifice {this}: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.']);
const saga = land("Urza's Saga", ['(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.) ', 'I - {this} gains "{T}: Add {C}."', 'II - {this} gains "{2}, {T}: Create a 0/0 colorless Construct artifact creature token."', 'III - Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.']);

test('a fetchland and Urza\'s Saga are mana in an opening hand', () => {
  assert.deepEqual(openingManaPlan([isle, tarn, saga]).manaByTurn, [1, 2, 3, 3]);
  assert.deepEqual(openingManaPlan([saga]).manaByTurn, [1, 1, 0, 0], 'it is sacrificed on its third turn');
  const spells = [{ name: 'Lightning Bolt', mana_cost: '{R}', rules: [] }, { name: 'Two Pips', mana_cost: '{U}{R}', rules: [] }];
  const plan = openingManaPlan([tarn, ...spells]);
  assert.equal(plan.spells[0].turn, 1);
  assert.equal(plan.spells[1].turn, null, 'one fetchland finds one land, not both colors');
  const text = openingManaLines([isle, tarn, saga, { ...emry }]).join('\n');
  assert.match(text, /Scalding Tarn: untapped, counted as the basic it finds/u);
  assert.match(text, /Urza's Saga: untapped, makes mana for 2 turns/u);
});

const at = (phase, extra = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: `T4 ${phase} (Steve)`, stack: [], choices: [],
  board: [{ name: 'Steve', is_you: true, is_active: true, life: 16, hand: [], battlefield: [cannoneer], graveyard: [], exile: [], mana_pool: {} }, { name: 'Codex', life: 12, hand_size: 1, battlefield: [], graveyard: [], exile: [] }], ...extra });
const whom = at('Combat/Declare Attackers', { action_type: 'GAME_TARGET', message: 'Select a player, planeswalker, or battle to attack', required: true,
  choices: [{ id: 'p1', name: 'Codex', target_type: 'player' }, { id: 'p4', name: 'Grist, the Hunger Tide', target_type: 'permanent' }] });

test('an attack is done after whom it attacks is answered, not before', () => {
  const main = at('Precombat Main/Precombat Main');
  const { ledger } = applyOps(createLedger({ commander: true, sequences: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Race' },
    { op: 'establish', type: 'sequence', text: 'Swing', steps: [{ do: 'attack', card: 'Kappa Cannoneer', target: 'Codex' }] }], { turn: 4, planning: 1, decision: 1, board: main.board });
  const run = createSequenceRunner();
  run.planned(ledger, main);
  run.moved(ledger, at('Combat/Declare Attackers', { message: 'Select attackers', choices: [{ id: 'p13', name: 'Kappa Cannoneer', choice_type: 'attacker' }] }), { attackers: 'p13' }, { n: 2, by: 'steve' });
  assert.deepEqual(run.observe(ledger, whom, { n: 3 }), []);
  assert.match(sequenceLines(ledger, whom)[1], /▶ next: 1\. attack Kappa Cannoneer → Codex → "p1"/u);
  assert.equal(run.answer(ledger, whom), null, 'whom to attack stays his to answer');
  const after = run.observe(ledger, at('Combat/Declare Attackers'), { n: 4 });
  assert.equal(after.at(-1).event, 'completed');
});

test('no planning call in the middle of declaring an attack', () => {
  const flags = [{ id: 'f', scope: 'strategy' }];
  assert.equal(commanderPlanningTrigger(whom, { ready: true, lastReview: 4, flags }).reason, 'attack_in_progress');
  assert.equal(commanderPlanningTrigger(at('Combat/Declare Attackers'), { ready: true, lastReview: 4, flags }).status, 'triggered', 'it only waited');
});

const until = async check => { for (let i = 0; i < 400; i++) { const v = check(); if (v) return v; await new Promise(r => setTimeout(r, 5)); } assert.fail('never happened'); };

test('the other chair drops a used mana plan before the next pick, and hears about a refused block', async () => {
  const grist = { id: 'p4', index: 0, name: 'Grist', action: 'activate', playable_abilities: ['+1', '-2'] };
  const main = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play', context: 'T4 Precombat Main/Precombat Main (Codex)', choices: [grist] };
  const block = { action_pending: true, action_type: 'GAME_SELECT', message: 'Select blockers', context: 'T5 Combat/Declare Blockers (Steve)', choices: [{ id: 'p177', choice_type: 'blocker' }], incoming_attackers: [{ id: 'p13' }] };
  const empty = { action_pending: true, action_type: 'GAME_SELECT', message: 'Play', context: 'T5 Combat/Declare Blockers (Steve)', choices: [] };
  const steps = [main, main, block, empty];
  let i = 0;
  const calls = [];
  const bridge = { async call(name, args) {
    if (name === 'get_action_choices') return steps[i];
    if (name !== 'choose_action') return {};
    calls.push(args);
    i++;
    if (args.blockers) return { success: false, error: 'p177: attacker p13 is not a valid block target' };
    return steps[i] ?? { success: true, game_over: true };
  } };
  const seat = createHumanSeat({ bridge, name: 'Codex', pollMs: 2, beatMs: 1 });
  const done = seat.run();
  let last = 0;
  for (const reply of [{ choice: 'p4', mana_plan: 'p1' }, { choice: 'p4' }, { blockers: 'p177:p13' }]) {
    const prompt = await until(() => { const p = seat.view().prompt; return p?.id > last && p; });
    last = prompt.id;
    seat.act(prompt.id, reply);
  }
  await done;
  assert.deepEqual(calls, [{ choice: 'p4', mana_plan: 'p1' }, { choice: 'p4', auto_tap: true }, { blockers: 'p177:p13' }, { choice: 'no' }]);
  assert.match(seat.view().error, /not a valid block target/u, 'still up after the window passed for it');
});

test('two looks at once read the history once', async () => {
  let reads = 0;
  const state = { available: true, snapshot_id: 1, turn: 4, active_player: 'Codex', players: [] };
  const prompt = { action_pending: true, action_type: 'GAME_ASK', message: 'Keep?', context: 'T1', choices: [] };
  const bridge = { async call(name, args) {
    await new Promise(r => setTimeout(r, 5));
    if (name === 'get_action_choices') return prompt;
    if (name === 'get_game_state') return args.snapshot_id ? { available: true, unchanged: true } : state;
    if (name === 'get_game_history') { reads++; return args.cursor ? { history: '', cursor: 1 } : { history: "Turn 7 (Codex):\n    - Codex activated Grist's ability", cursor: 1 }; }
    return { success: true, game_over: true };
  } };
  const seat = createHumanSeat({ bridge, name: 'Codex', pollMs: 1, beatMs: 1 });
  const done = seat.run();
  const p = await until(() => seat.view().prompt);
  assert.equal(seat.view().log.match(/activated Grist/gu).length, 1);
  assert.equal(reads, 1);
  seat.act(p.id, { choice: 'yes' });
  await done;
});

test('the script shows what is on the stack and where it is aimed, and reads the icons out', () => {
  assert.equal(stackLine({ id: 'p167', name: 'Munitions', source_card: 'Munitions', owner: 'Steve', ability_text: 'It deals 2 damage to any target.', targets: [{ id: 'p6', name: "Orcish Bowmasters (1/1) (Codex's)" }] }),
    "  p167 Munitions (Steve's ability) → Orcish Bowmasters (1/1) (Codex's): It deals 2 damage to any target.");
  assert.equal(stackLine({ id: 'p4', name: 'Grist, the Hunger Tide', owner: 'Codex', rules: ['x'] }), "  p4 Grist, the Hunger Tide (Codex's spell)");
  assert.deepEqual(newRules([{ name: 'Six', rules: ['Reach', "ICON_GOODIt's your turn", ': '] }], []), ["  Six: Reach / [yes] It's your turn"]);
  assert.match(guestText({ name: 'Codex', turn: 5, step: 'Main', active: 'Codex', log: 'Turn 10 (Steve):', board: [] }, {}), /^ROUND 5[\s\S]*round N is turns 2N-1 and 2N/u);
});
