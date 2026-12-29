// Environment 66 (Brad, 2026-12-21): the planner anchored to the table, to the danger it is in, and to discipline.
// From 2026-12-21_22-33-51: a survival objective failed and was never replaced, and a task tapped his only creature
// for Hearthhull's Station at 16 life while Saskia hit him for about 10 a round.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, tableReadText, tableReadOut, renderPlanning, blockerSpendingWork } from '../server/magic/plans.mjs';
import { resolvePolicies, deferReason } from '../server/magic/scheduler.mjs';
import { pressure, pressureLines, combatHits } from '../server/magic/table-view.mjs';
import { renderDecision } from '../server/magic/decide.mjs';

const land = (id, tapped = false) => ({ id, name: 'Forest', is_land: true, tapped });
const board = ({ life = 16, mine = [] } = {}) => [
  { name: 'Steve', is_you: true, life, library_size: 80, hand_size: 2,
    hand: [{ id: 'p68', name: 'Sylvan Messenger', mana_cost: '{3}{G}' }, { id: 'p50', name: 'Putrefy', mana_cost: '{1}{B}{G}' }],
    battlefield: [land('p1'), land('p2'), land('p3', true), ...mine] },
  { name: 'SaskiaMage2', life: 48, library_size: 80, hand_size: 5, battlefield: [
    { id: 'p40', name: 'Goblin Token', power: 6, toughness: 6 }, { id: 'p41', name: 'Elf Token', power: 5, toughness: 5 }] },
  { name: 'RikuMage3', life: 40, library_size: 80, hand_size: 5, battlefield: [{ id: 'p60', name: 'Fierce Empath', power: 1, toughness: 1 }] },
  { name: 'OsgirMage1', life: -2, has_left: true, library_size: 80, hand_size: 0, battlefield: [] },
];
const vinecrasher = { id: 'p138', name: 'Centaur Vinecrasher', power: 1, toughness: 1 };
const start = (b = board()) => applyOps(createLedger({ commander: true }), [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Survive Saskia and build lands' },
], { turn: 5, board: b }).ledger;

test('assess and intend keep a belief and an intent per opponent, threat and target apart', () => {
  const b = board();
  const r = applyOps(start(b), [
    { op: 'assess', player: 'SaskiaMage2', threat: 'high', why: 'her attacks dealt me 20 in two rounds' },
    { op: 'intend', player: 'SaskiaMage2', intent: 'disrupt', why: 'remove the tokens that hit me' },
    { op: 'intend', player: 'RikuMage3', intent: 'attack', why: 'he has one 1/1 to block' },
    { op: 'assess', player: 'OsgirMage1', threat: 'low', why: 'gone' },
    { op: 'assess', player: 'Nobody', threat: 'low', why: 'x' },
    { op: 'assess', player: 'RikuMage3', threat: 'huge', why: 'x' },
    { op: 'intend', player: 'RikuMage3', intent: 'attack' },
  ], { turn: 5, board: b });
  assert.equal(r.applied.length, 3);
  assert.match(r.rejected[0].error, /OsgirMage1 is out of the game/u);
  assert.match(r.rejected[1].error, /"Nobody" is not an opponent at this table\. Name one of "SaskiaMage2", "RikuMage3", "OsgirMage1"/u);
  assert.match(r.rejected[2].error, /"threat" is one of high, medium, low/u);
  assert.match(r.rejected[3].error, /needs "why"/u);
  const text = tableReadText(r.ledger, b);
  assert.match(text, /SaskiaMage2: threat high \(round 5: her attacks dealt me 20 in two rounds\); intent disrupt/u);
  assert.match(text, /RikuMage3: threat not assessed yet; intent attack/u);
  // Gemma's op-as-key shape reads too.
  assert.equal(applyOps(r.ledger, [{ assess: { player: 'RikuMage3', threat: 'low', why: 'one 1/1' } }], { turn: 6, board: b }).applied.length, 1);
  tableReadOut(r.ledger, 'SaskiaMage2');
  assert.doesNotMatch(tableReadText(r.ledger, null), /SaskiaMage2/u);
});

test('keep only answers a flag; anything else is a recorded no-op, never a refusal', () => {
  const r = applyOps(start(), [{ op: 'keep', id: 'strategy1', why: 'still fine' }], { turn: 5, board: board() });
  assert.deepEqual(r.rejected, []);
  assert.match(r.applied[0].noop, /not flagged/u);
});

test('a hold needs a release, a second hold on a held card is refused, and a release lets the hold go', () => {
  const b = board();
  const base = start(b);
  const hold = { op: 'establish', type: 'policy', text: 'Hold Sylvan Messenger', kind: 'hold', cards: ['p68'], scope: { decisions: ['priority'] }, when: ['mid_game'] };
  assert.match(applyOps(base, [hold], { turn: 5, board: b }).rejected[0].error, /A hold needs "release"/u);
  const held = applyOps(base, [{ ...hold, release: { mana: 4 } }], { turn: 5, board: b });
  assert.deepEqual(held.rejected, []);
  const again = applyOps(held.ledger, [{ ...hold, text: 'Hold Messenger for later', release: { tags: ['low_life'] } }], { turn: 5, board: b });
  assert.match(again.rejected[0].error, /p68 Sylvan Messenger is already held by policy1/u);
  assert.match(applyOps(base, [{ ...hold, release: { mana: 0 } }], { turn: 5, board: b }).rejected[0].error, /whole number of untapped lands/u);
  const position = { action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T5 Precombat Main (Steve)', board: b, choices: [] };
  const two = resolvePolicies(held.ledger, position).entries[0];
  assert.notEqual(two.outcome, 'SKIP');
  const four = resolvePolicies(held.ledger, { ...position, board: board({ mine: [land('p4'), land('p5')] }) }).entries[0];
  assert.equal(four.outcome, 'SKIP');
  assert.match(four.checks.find(c => c.dimension === 'release').reason, /4 lands untapped \(release at 4\)/u);
});

test('a maintained life threshold must hold now; a recovery target may be above it', () => {
  const b = board({ life: 20 });
  const base = start(b);
  const maintain = applyOps(base, [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Stay above 35', criteria: [{ kind: 'life', player: 'you', min: 35 }], mode: 'maintain' }], { turn: 5, board: b });
  assert.match(maintain.rejected[0].error, /mode "maintain" keeps something that is already true/u);
  const recover = applyOps(base, [{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Recover to 35', criteria: [{ kind: 'life', player: 'you', min: 35 }] }], { turn: 5, board: b });
  assert.deepEqual(recover.rejected, []);
});

const history = [
  'Turn 13 (SaskiaMage2):', '  Combat Damage:', '    - Steve lost 10 life',
  'Turn 17 (SaskiaMage2):', '  Combat Damage:', '    - Steve lost 4 life', '    - Steve lost 6 life',
  'Turn 19 (Steve):', '  Precombat Main:', '    - Steve played Forest',
].join('\n');

test('pressure keeps immediate danger and sustained pressure apart, as estimates', () => {
  const pr = pressure(board({ mine: [vinecrasher] }), combatHits(history), { players: 4 });
  assert.equal(pr.incoming, 12);
  assert.equal(pr.immediate, false);
  assert.equal(pr.rate, 10);
  assert.equal(pr.rounds, 2);
  assert.equal(pr.sustained, true);
  assert.equal(pr.danger, true);
  const text = pressureLines(pr).join('\n');
  assert.match(text, /estimates from the board and the turn history, not certainties/u);
  assert.match(text, /that is 12 damage against your 16 life\. You have 1 untapped creature to block \(p138 Centaur Vinecrasher\)/u);
  assert.match(text, /At that pace you have about 2 rounds/u);
  assert.match(text, /You are in danger/u);
  assert.equal(pressure(board({ life: 12 }), [], { players: 4 }).immediate, true);
});

test('in danger, work that taps his blockers is named to the planner and to the executor, who may defer it', () => {
  const b = board({ mine: [vinecrasher] });
  const pr = pressure(b, combatHits(history), { players: 4 });
  let { ledger } = applyOps(start(b), [
    { op: 'establish', type: 'objective', id: 'o', for: 'strategy1', text: 'Station Hearthhull', criteria: [{ kind: 'life', player: 'you', min: 30 }] },
    { op: 'establish', type: 'plan', id: 'pl', for: 'o', text: 'Tap creatures for Station' },
    { op: 'establish', type: 'task', for: 'pl', text: "Activate Hearthhull's Station (Tap p138)", criteria: [{ kind: 'life', player: 'you', min: 30 }] },
  ], { turn: 6, board: b });
  assert.deepEqual(blockerSpendingWork(ledger, pr), ['task1 "Activate Hearthhull\'s Station (Tap p138)" spends p138 Centaur Vinecrasher']);
  const prompt = renderPlanning({ ledger, boardText: 'Board: x', recent: '', turn: 6, players: 4, pressure: pr, board: b });
  assert.match(prompt, /Active work that spends the creatures you need to block: task1/u);
  assert.match(prompt, /No full read yet for: SaskiaMage2, RikuMage3/u);
  const decision = renderDecision({ action_type: 'GAME_TARGET', message: 'Select an untapped creature you control', context: 'T6 Main', board: b,
    choices: [{ id: 'p138', name: 'Centaur Vinecrasher', target_type: 'permanent' }] }, { pressure: pr, hits: combatHits(history) });
  assert.match(decision, /=== PRESSURE/u);
  assert.match(decision, /p138 Centaur Vinecrasher is one of your 1 untapped creature\. .*"defer": "survival"/u);
  assert.equal(deferReason('survival'), 'survival');
});

test('an ability whose cost taps his creatures is named while he is in danger (Hearthhull, #137 and #138)', () => {
  const b = board({ mine: [vinecrasher] });
  const pr = pressure(b, combatHits(history), { players: 4 });
  const pick = renderDecision({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T6 Precombat Main (Steve)', board: b,
    choices: [{ id: 'p8', name: 'Hearthhull, the Worldseed', action: 'activate', playable_abilities: ['Station <i>(Tap another creature you control: Put...'] }] }, { pressure: pr, hits: combatHits(history) });
  assert.match(pick, /p8 Hearthhull, the Worldseed costs tapping or sacrificing your creatures, and you have 1 untapped to block \(p138 Centaur Vinecrasher\)/u);
  const safe = pressure(board({ life: 40, mine: [vinecrasher] }), [], { players: 4 });
  const calm = renderDecision({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T6 Precombat Main (Steve)', board: b,
    choices: [{ id: 'p8', name: 'Hearthhull, the Worldseed', action: 'activate', playable_abilities: ['Station <i>(Tap another creature you control: Put...'] }] }, { pressure: safe, hits: [] });
  assert.doesNotMatch(calm, /You are in danger/u);
});

// 2026-12-21_23-34-54: Binding the Old Gods was cast at #136; the planner kept its hold through the flag, and policy4
// stayed active on a saga. Its "release" also named its own "when" tag, so it could never bind anyway.
import { closeSpentHolds } from '../server/magic/plans.mjs';

test('a hold made on a card in hand is closed by the engine once the card leaves hand', () => {
  const b = board();
  const ledger = applyOps(start(b), [{ op: 'establish', type: 'policy', text: 'Hold Putrefy for removal', kind: 'hold', cards: ['p50'],
    scope: { decisions: ['priority'] }, when: ['mid_game'], release: { tags: ['low_life'] } }], { turn: 5, board: b }).ledger;
  assert.equal(ledger.entries.find(e => e.id === 'policy1').versions.at(-1).held_from, 'hand');
  assert.deepEqual(closeSpentHolds(ledger, b, { turn: 5 }), [], 'still in hand');
  const cast = board({ mine: [{ id: 'p50', name: 'Putrefy' }] });
  cast[0].hand = cast[0].hand.filter(c => c.id !== 'p50');
  const [closed] = closeSpentHolds(ledger, cast, { turn: 6, decision: 137 });
  assert.equal(closed.id, 'policy1');
  assert.equal(closed.by, 'engine');
  assert.match(closed.why, /Nothing left to hold: p50 Putrefy is on the battlefield/u);
  assert.equal(ledger.entries.find(e => e.id === 'policy1').status, 'completed');
  assert.ok(applyOps(ledger, [{ op: 'keep', id: 'policy1', why: 'still useful' }], { turn: 6, board: cast }).rejected.length, 'a closed hold cannot be kept');
});

test('a hold on a battlefield card (a fetchland crack) is not closed for being out of hand', () => {
  const b = board({ mine: [{ id: 'p8', name: 'Verdant Catacombs', is_land: true }] });
  const ledger = applyOps(start(b), [{ op: 'establish', type: 'policy', text: 'Hold the crack', kind: 'hold', cards: ['p8'], actions: ['activate'],
    scope: { decisions: ['priority'] }, when: ['mid_game'], release: { mana: 6 } }], { turn: 5, board: b }).ledger;
  assert.equal(ledger.entries.find(e => e.id === 'policy1').versions.at(-1).held_from, undefined);
  assert.deepEqual(closeSpentHolds(ledger, b, { turn: 6 }), []);
});

test('a release that names its own "when" tag is refused: the hold would never bind', () => {
  const b = board();
  const r = applyOps(start(b), [{ op: 'establish', type: 'policy', text: 'Hold Binding for removal', kind: 'hold', cards: ['p50'],
    scope: { decisions: ['priority'] }, when: ['opponent_raw_lethal_pressure'], release: { tags: ['opponent_raw_lethal_pressure'] } }], { turn: 6, board: b });
  assert.match(r.rejected[0].error, /"release" and "when" both name opponent_raw_lethal_pressure: the hold would let go the moment it applies/u);
});

// 2026-12-21_23-34-54 #345-#352: paying for Farhaven Elf through Jaspera Sentinel's tap-a-creature cost read as a
// target for Farhaven; he passed eight times and the game stalled.
import { costBeingPaid } from '../server/magic/decide.mjs';
import { createGameRecord, readGames } from '../server/magic/record.mjs';
import { playGame } from '../server/magic/play.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const jaspera = { id: 'p175', name: 'Jaspera Sentinel', tapped: true, power: '1', toughness: '2', card_types: ['Creature'], rules: ['Reach', '{T}, Tap an untapped creature you control: Add one mana of any color.'] };
const costPrompt = () => ({
  action_pending: true, action_type: 'GAME_TARGET', response_type: 'select', message: 'Select an untapped creature you control', context: 'T11 Precombat Main (Steve)',
  required: false, can_cancel: true, pass_legal: true, stack: [{ owner: 'Steve', name: 'Farhaven Elf' }],
  board: [{ name: 'Steve', is_you: true, is_active: true, life: 30, hand: [], battlefield: [jaspera, { id: 'p38', name: 'Cultivator of Blades', power: '3', toughness: '3' }] },
    { name: 'GaleaMage2', life: 17, battlefield: [] }],
  choices: [{ id: 'p38', name: 'Cultivator of Blades', target_type: 'permanent', index: 0 }],
});

test('a creature tapped for a mana ability\'s cost reads as a cost, not a target of the spell', () => {
  const p = costPrompt();
  assert.equal(costBeingPaid(p).source.id, 'p175');
  const text = renderDecision(p, {});
  assert.match(text, /You are paying a cost, not choosing a target: p175 Jaspera Sentinel \(now tapped\) is activating "\{T\}, Tap an untapped creature you control: Add one mana of any color\." to pay for Farhaven Elf/u);
  assert.doesNotMatch(text, /choosing the target for your own Farhaven Elf|This target is required/u);
  assert.match(renderDecision(p, { repeatPasses: 3 }), /passed this exact prompt 3 times in a row/u);
  assert.equal(costBeingPaid({ ...p, board: [{ ...p.board[0], battlefield: [{ ...jaspera, tapped: false }, p.board[0].battlefield[1]] }, p.board[1]] }), null, 'no source mid-activation');
});

test('the game loop counts consecutive passes of the same prompt and tells him on the next copy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repeat-pass-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const script = [costPrompt(), costPrompt(), costPrompt(), { game_over: true }];
  let i = 0;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { i++; return script[i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  const prompts = [];
  await playGame({ bridge, record, commander: true, callModel: async ({ messages }) => {
    const last = messages.at(-1).content;
    if (/Select an untapped creature you control/u.test(last)) prompts.push(last);
    return { content: /"ops"/u.test(messages.map(m => m.content).join('\n')) ? '{"ops": []}' : '{"choice": "no", "why": "not a target"}' };
  } });
  record.finish({ winner: null });
  assert.match(prompts[2], /passed this exact prompt 2 times in a row/u);
  assert.doesNotMatch(prompts[1], /passed this exact prompt/u);
});

// 2026-12-22_00-06-58 #48-#49: "All attack", then asked whom, he wrote "choosing not to attack anyone yet".
test('whom to attack names the declared attackers, and combat prompts carry his intents', async (t) => {
  const p = { action_pending: true, action_type: 'GAME_TARGET', response_type: 'select', message: 'Select a player, planeswalker, or battle to attack',
    context: 'T3 Combat/Declare Attackers (Steve)', required: true, can_cancel: false, pass_legal: false,
    board: [{ name: 'Steve', is_you: true, is_active: true, life: 40, hand: [], battlefield: [{ id: 'p34', name: 'Stonecoil Serpent', power: '2', toughness: '2' }] },
      { name: 'IxhelMage3', life: 40, battlefield: [] }, { name: 'LeinoreMage1', life: 40, battlefield: [] }],
    choices: [{ id: 'p2', name: 'IxhelMage3', target_type: 'player' }, { id: 'p3', name: 'LeinoreMage1', target_type: 'player' }] };
  const text = renderDecision(p, { declaredAttackers: [{ id: 'p34', name: 'Stonecoil Serpent' }], intents: { IxhelMage3: 'disrupt', LeinoreMage1: 'ignore' } });
  assert.match(text, /Your attack is already declared: p34 Stonecoil Serpent is attacking\. This only picks which player it attacks; not attacking is no longer an option here\./u);
  assert.match(text, /Your intents from your table read: IxhelMage3 disrupt · LeinoreMage1 ignore\./u);

  // The loop remembers what he declared this turn and hands it to the target pick.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const select = { ...p, action_type: 'GAME_SELECT', message: 'Select attackers', required: false, can_cancel: true, pass_legal: true,
    choices: [{ id: 'p34', name: 'Stonecoil Serpent', choice_type: 'attacker', index: 0 }, { id: 'all', name: 'All attack', choice_type: 'special', index: 1 }] };
  const script = [select, p, { game_over: true }];
  let i = 0;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { i++; return script[i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  let targetPrompt = null;
  await playGame({ bridge, record, commander: true, callModel: async ({ messages }) => {
    const all = messages.map(m => m.content).join('\n');
    if (/"ops"/u.test(all)) return { content: '{"ops": []}' };
    const last = messages.at(-1).content;
    if (/to attack/u.test(last)) { targetPrompt = last; return { content: '{"choice": "p2", "why": "disrupt Ixhel"}' }; }
    return { content: '{"choice": "all", "why": "pressure"}' };
  } });
  record.finish({ winner: null });
  assert.match(targetPrompt, /Your attack is already declared: p34 Stonecoil Serpent is attacking/u);
});

// 2026-12-22_00-20-39 #162-#196: Mirage Mirror read as making a second artifact; three activations stacked on one land.
test('a "becomes a copy" ability says it changes the permanent itself, and names copies already on the stack', async () => {
  const { copyAbilityLines } = await import('../server/magic/decide.mjs');
  const mirror = { id: 'p66', name: 'Mirage Mirror', card_types: ['Artifact'], rules: ['{2}: {this} becomes a copy of target artifact, creature, enchantment, or land until end of turn.'] };
  const ability = { owner: 'Steve', source_id: 'p66', source_card: 'Mirage Mirror', name: 'Mirage Mirror', ability_text: '{2}: Mirage Mirror becomes a copy of target artifact, creature, enchantment, or land until end of turn.' };
  const board = [{ name: 'Steve', is_you: true, battlefield: [mirror, { id: 'p76', name: 'Forge of Heroes', is_land: true }] }];
  const activate = { board, choices: [{ id: 'p66', name: 'Mirage Mirror', action: 'activate' }],
    stack: [1, 2].map(() => ({ ...ability, targets: [{ id: 'p76', name: 'Forge of Heroes [tapped] (yours)' }] })) };
  assert.deepEqual(copyAbilityLines(activate), [
    'p66 Mirage Mirror: activating turns Mirage Mirror itself into a copy of the target until end of turn. It makes no new permanent, and while it copies a non-artifact it is not an artifact.',
    'Already on the stack: 2 activations of p66 Mirage Mirror targeting p76 Forge of Heroes. Each one only turns it into a copy again; the last to resolve decides what it is until end of turn.',
  ]);
  const picking = { board, choices: [{ id: 'p76', name: 'Forge of Heroes', target_type: 'permanent' }], stack: [ability] };
  assert.deepEqual(copyAbilityLines(picking), ['You are picking what p66 Mirage Mirror becomes a copy of until end of turn. It changes into that permanent; no new permanent is made.']);
  const pump = { board: [{ name: 'Steve', is_you: true, battlefield: [{ id: 'p9', name: 'Shade', rules: ['{B}: {this} gets +1/+1 until end of turn.'] }] }],
    choices: [{ id: 'p9', action: 'activate' }], stack: [{ owner: 'Steve', source_id: 'p9', source_card: 'Shade', ability_text: '{B}: Shade gets +1/+1 until end of turn.', targets: [] }] };
  assert.deepEqual(copyAbilityLines(pump), [], 'stacking a pump adds up; no note');
});

// 2026-12-22_00-37-24 #375: Perilous Vault exiled his 11 with her 14; his reasoning named only hers.
test('a sweep counts both sides; effects limited to opponents stay quiet', async () => {
  const { sweepLines } = await import('../server/magic/decide.mjs');
  const vault = { id: 'p250', name: 'Perilous Vault', card_types: ['Artifact'], rules: ['{5}, {T}, Exile {this}: Exile all nonland permanents.'] };
  const board = [
    { name: 'Steve', is_you: true, life: 38, hand: [], battlefield: [vault, { id: 'p7', name: 'Zhulodok, Void Gorger', power: '9', toughness: '6' }, { id: 'p220', name: 'Kaldra Compleat', card_types: ['Artifact'] }, { id: 'p1', name: 'Wastes', is_land: true }] },
    { name: 'YshtolaMage1', life: 50, battlefield: [{ id: 'p156', name: 'Propaganda', card_types: ['Enchantment'] }, { id: 'p2', name: 'Island', is_land: true }] },
    { name: 'SliverMage3', life: -8, battlefield: [] },
  ];
  assert.deepEqual(sweepLines({ board, choices: [{ id: 'p250', name: 'Perilous Vault', action: 'activate' }] }),
    ['p250 Perilous Vault exiles yours too: 2 of yours (p7 Zhulodok, Void Gorger 9/6, p220 Kaldra Compleat) and 1 of YshtolaMage1\'s.']);
  const theirsOnly = { ...board[0], battlefield: [...board[0].battlefield, { id: 'p9', name: 'Rod', rules: ['{T}: Destroy all creatures you don\'t control.'] }] };
  assert.deepEqual(sweepLines({ board: [theirsOnly, board[1]], choices: [{ id: 'p9', name: 'Rod', action: 'activate' }] }), []);
  const calamity = { id: 'p52', name: 'Calamity of the Titans', rules: ['Exile each creature and planeswalker with mana value less than the revealed card\'s mana value.'] };
  const lines = sweepLines({ board: [{ ...board[0], hand: [calamity] }, board[1]], choices: [{ id: 'p52', name: 'Calamity of the Titans', action: 'cast' }] });
  assert.match(lines[0], /^p52 Calamity of the Titans exiles yours too: 1 of yours \(p7 Zhulodok, Void Gorger 9\/6\) and 0 of YshtolaMage1's\. Only those with mana value less than/u);
});

// Environment 74 (2026-12-22_00-37-24): priority windows never count as a repeat, and {"attackers": "a,b"} is tracked.
test('a priority window is never a repeated prompt; a target prompt in the same step with the same stack is', async () => {
  const { repeatKey } = await import('../server/magic/play.mjs');
  const priority = { action_type: 'GAME_SELECT', message: 'Play instants and activated abilities', context: 'T8 Combat (YshtolaMage1)', choices: [{ id: 'p257' }] };
  assert.equal(repeatKey(priority), null);
  const target = costPrompt();
  assert.equal(repeatKey(target), repeatKey(costPrompt()));
  assert.notEqual(repeatKey(target), repeatKey({ ...costPrompt(), context: 'T12 Precombat Main (Steve)' }), 'another step is another prompt');
});

test('attackers declared as a list reach the whom-to-attack prompt', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-list-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const board = [{ name: 'Steve', is_you: true, is_active: true, life: 40, hand: [], battlefield: [{ id: 'p6', name: 'Sliver Gravemother', power: '10', toughness: '10' }, { id: 'p156', name: 'Sliver Gravemother', power: '6', toughness: '6' }] },
    { name: 'SliverMage3', life: 29, battlefield: [] }, { name: 'YshtolaMage1', life: 49, battlefield: [] }];
  const base = { action_pending: true, board, context: 'T9 Combat/Declare Attackers (Steve)' };
  const select = { ...base, action_type: 'GAME_SELECT', response_type: 'select', message: 'Select attackers', required: false, can_cancel: true, pass_legal: true,
    choices: [{ id: 'p6', name: 'Sliver Gravemother', choice_type: 'attacker', index: 0 }, { id: 'p156', name: 'Sliver Gravemother', choice_type: 'attacker', index: 1 }, { id: 'all', name: 'All attack', choice_type: 'special', index: 2 }] };
  const whom = { ...base, action_type: 'GAME_TARGET', response_type: 'select', message: 'Select a player, planeswalker, or battle to attack', required: true, can_cancel: false, pass_legal: false,
    choices: [{ id: 'p2', name: 'SliverMage3', target_type: 'player' }, { id: 'p3', name: 'YshtolaMage1', target_type: 'player' }] };
  const script = [select, whom, { game_over: true }];
  let i = 0;
  const bridge = { async call(name) {
    if (name === 'pass_priority') return script[i];
    if (name === 'choose_action') { i++; return script[i]; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  let targetPrompt = null;
  await playGame({ bridge, record, commander: true, callModel: async ({ messages }) => {
    if (/"ops"/u.test(messages.map(m => m.content).join('\n'))) return { content: '{"ops": []}' };
    const last = messages.at(-1).content;
    if (/to attack/u.test(last)) { targetPrompt = last; return { content: '{"choice": "p2", "why": "pressure"}' }; }
    return { content: '{"attackers": "p6,p156", "why": "both"}' };
  } });
  record.finish({ winner: null });
  // Environment 108: XMage has only the first one here, and asks again for the second.
  assert.match(targetPrompt, /This asks whom p6 Sliver Gravemother attacks\. p156 Sliver Gravemother follows next/u);
});

// Environment 75 (Brad, 2026-12-22, from the overnight Abzan Armor batch): what each answer does, never which to give.
const PRESCRIBES = /\b(should|best|recommend|you must|choose "?\d|pick "?p\d)/iu;

test('the command-zone question says what yes and no each do', () => {
  const seat = { name: 'Steve', is_you: true, life: 34, commander_tax: 1, battlefield: [], graveyard: [{ id: 'p8', name: 'Felothar the Steadfast' }] };
  const p = { action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', pass_legal: true, choices: [], context: 'T7 Combat/Combat Damage (KalamaxMage3)',
    message: 'Move Felothar the Steadfast to the command zone or leave it in current zone (GRAVEYARD)?', board: [seat, { name: 'KalamaxMage3', life: 34, battlefield: [] }] };
  const text = renderDecision(p);
  assert.match(text, /"yes" = Felothar the Steadfast goes to the command zone, where you can cast it again for \{1\}\{W\}\{B\}\{G\} plus \{2\} commander tax \(cast 1 time/u);
  assert.match(text, /"no" = it stays in your graveyard, where it can't be cast\./u);
  assert.doesNotMatch(text, /"no" = don't\./u);
  const line = text.split('\n').find(l => /command zone, where/u.test(l));
  assert.doesNotMatch(line, PRESCRIBES);
});

test('a keep-total-power sweep counts every player, and its keep-pick says unpicked creatures are sacrificed', () => {
  const mine = [{ id: 'p8', name: 'Felothar the Steadfast', power: '0', toughness: '5' }, { id: 'p120', name: 'Rhox Faithmender', power: '1', toughness: '5' },
    { id: 'p128', name: 'Sidar Kondo of Jamuraa', power: '2', toughness: '5' }, { id: 'p151', name: 'Wall of Limbs', power: '1', toughness: '4' }];
  const board = [{ name: 'Steve', is_you: true, life: 74, battlefield: mine, hand: [{ id: 'p134', name: 'Slaughter the Strong', rules: ['Each player chooses any number of creatures they control with total power 4 or less, then sacrifices all other creatures they control.'] }] },
    { name: 'EzuriMage1', life: 36, battlefield: [{ id: 'p40', name: 'Experiment One', power: '2', toughness: '2' }, { id: 'p41', name: 'Snake Token', power: '2', toughness: '2' }, { id: 'p42', name: 'Snake Token', power: '1', toughness: '1' }, { id: 'p43', name: 'Snake Token', power: '1', toughness: '1' }] },
    { name: 'AnjeMage2', life: -10, battlefield: [{ id: 'p50', name: 'Gone', power: '9', toughness: '9' }] }];
  const cast = renderDecision({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context: 'T10 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN', pass_legal: true,
    choices: [{ id: 'p134', name: 'Slaughter the Strong', action: 'cast', mana_cost: '{1}{R}{W}' }], board });
  assert.match(cast, /p134 Slaughter the Strong hits every player, you too: each keeps creatures with total power 4 or less and sacrifices the rest\. You: 4 creatures, total power 4, all can stay; EzuriMage1: 4 creatures, total power 6, at least 1 sacrificed\./u);
  assert.doesNotMatch(cast, /AnjeMage2: /u);
  const pick = renderDecision({ action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', pass_legal: true, context: 'T10 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN',
    message: 'Select up to one any number of creatures you control with total power 4 or less (already selected total power 0)',
    choices: mine.map((c, index) => ({ ...c, index, target_type: 'permanent' })), board });
  // Environment 79: the facts and the one-shot keep list replace "Answering no finishes picking now".
  assert.match(pick, /every creature you control that you don't keep is sacrificed\./u);
  assert.match(pick, /Your creatures: p8 Felothar the Steadfast power 0;[^\n]*Together: total power 4, within 4: you can keep all 4\./u);
  assert.match(pick, /Nothing is kept yet: "no" now sacrifices all 4 of your creatures\./u);
  const later = renderDecision({ action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', pass_legal: true, context: 'T10 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN',
    message: 'Select up to one any number of creatures you control with total power 4 or less (already selected total power 3)', choices: [{ ...mine[3], index: 0, target_type: 'permanent' }], board });
  assert.doesNotMatch(later, /Nothing is kept yet/u);
  for (const line of [...cast.split('\n'), ...pick.split('\n')].filter(l => /hits every player|choosing which|Your creatures|Nothing is kept/u.test(l))) assert.doesNotMatch(line, PRESCRIBES);
});

test('a choose-a-number sweep lists what each range destroys on every side', () => {
  const board = [{ name: 'Steve', is_you: true, life: 144, battlefield: [{ id: 'p1', name: 'Canopy Gargantuan', power: '7', toughness: '7' }, { id: 'p2', name: 'Indulging Patrician', power: '5', toughness: '8' }, { id: 'p3', name: 'Tree of Redemption', power: '733', toughness: '804' }] },
    { name: 'KalamaxMage3', life: 21, battlefield: [{ id: 'p10', name: 'Goblin Dark-Dwellers', power: '4', toughness: '4' }, { id: 'p11', name: 'Glademuse', power: '2', toughness: '4' }] },
    { name: 'EzuriMage1', life: -3, battlefield: [] }];
  const text = renderDecision({ action_pending: true, action_type: 'GAME_GET_AMOUNT', response_type: 'amount', pass_legal: false, choices: [], min: 0, max: 10,
    context: 'T14 Precombat Main/Precombat Main (Steve) YOUR_MAIN', message: 'Choose a number between 0 and 10 (source: Expel the Interlopers)', board, stack: [{ owner: 'Steve', name: 'Expel the Interlopers' }] });
  assert.match(text, /Expel the Interlopers destroys every creature with power at or above the number you choose, yours included:/u);
  assert.match(text, /  0–2 → 3 of yours .*, 2 of KalamaxMage3's/u);
  assert.match(text, /  8–10 → 1 of yours \(Tree of Redemption 733\/804\), 0 of KalamaxMage3's/u);
  assert.doesNotMatch(text, /EzuriMage1's/u);
  for (const line of text.split('\n').filter(l => /→|destroys every creature/u.test(l))) assert.doesNotMatch(line, PRESCRIBES);
  // An amount prompt from another source says nothing.
  assert.doesNotMatch(renderDecision({ action_pending: true, action_type: 'GAME_GET_AMOUNT', response_type: 'amount', choices: [], min: 0, max: 5, context: 'T3 Precombat Main', message: 'Choose a number between 0 and 5 (source: Lightning Bolt)', board }), /destroys every creature/u);
});

test('a spell payable only through a filter land says the harness cannot pay that way yet', () => {
  const lands = [{ id: 'p30', name: 'Access Tunnel', card_types: ['Land'], rules: ['{T}: Add {C}.'] }, { id: 'p112', name: 'Forest', card_types: ['Land'], rules: ['{T}: Add {G}.'] },
    { id: 'p81', name: 'Sungrass Prairie', card_types: ['Land'], rules: ['{1}, {T}: Add {G}{W}.'] }, { id: 'p79', name: 'Temple of Silence', card_types: ['Land'], rules: ['{T}: Add {W}.', '{T}: Add {B}.'] },
    { id: 'p78', name: 'Woodland Cemetery', card_types: ['Land'], rules: ['{T}: Add {B}.', '{T}: Add {G}.'] }];
  const board = [{ name: 'Steve', is_you: true, life: 30, battlefield: lands, hand: [] }, { name: 'EzuriMage1', life: 34, battlefield: [] }];
  const base = { action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', pass_legal: true, message: 'Play spells and abilities', context: 'T6 Precombat Main/Precombat Main (Steve) YOUR_MAIN', board };
  const text = renderDecision({ ...base, choices: [{ id: 'p33', name: 'Indomitable Ancients', action: 'cast', mana_cost: '{2}{W}{W}' }, { id: 'p34', name: 'Indulging Patrician', action: 'cast', mana_cost: '{1}{W}{B}' }] });
  assert.match(text, /p33 Indomitable Ancients \(\{2\}\{W\}\{W\}\) can only be paid with Sungrass Prairie's "\{1\}, \{T\}: Add \{G\}\{W\}"; the harness can't pay through that ability yet/u);
  assert.doesNotMatch(text, /p34 Indulging Patrician \(/u);
  // A second plain {W} source makes it payable directly, and the line goes away.
  const plains = { id: 'p90', name: 'Plains', card_types: ['Land'], rules: ['{T}: Add {W}.'] };
  assert.doesNotMatch(renderDecision({ ...base, board: [{ ...board[0], battlefield: [...lands, plains] }, board[1]], choices: [{ id: 'p33', name: 'Indomitable Ancients', action: 'cast', mana_cost: '{2}{W}{W}' }] }), /can only be paid with/u);
  // Another mana source (a dork or rock) means payment can't be judged here: no line.
  const dork = { id: 'p91', name: 'Sylvan Caryatid', power: '0', toughness: '3', rules: ['{T}: Add one mana of any color.'] };
  assert.doesNotMatch(renderDecision({ ...base, board: [{ ...board[0], battlefield: [...lands, dork] }, board[1]], choices: [{ id: 'p33', name: 'Indomitable Ancients', action: 'cast', mana_cost: '{2}{W}{W}' }] }), /can only be paid with/u);
});
