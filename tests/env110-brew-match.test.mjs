// Environment 110, from the brew match between Claude and Codex (2026-12-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGameRecord } from '../server/magic/record.mjs';
import { playGame } from '../server/magic/play.mjs';
import { onlyAnswer, pickedAbility, renderBoard, renderDecision } from '../server/magic/decide.mjs';
import { cardLine, stackLine } from '../tools/seat.mjs';

const card = (id, name, rules, more = {}) => ({ id, name, rules, tapped: false, card_types: [], ...more });
const land = (id, name, ...rules) => card(id, name, rules, { card_types: ['Land'] });
const mountain = land('p20', 'Mountain', '{T}: Add {R}.');
const me = more => ({ name: 'Steve', is_you: true, is_active: true, life: 20, battlefield: [], hand: [], graveyard: [], ...more });
const foe = more => ({ name: 'Codex', life: 20, battlefield: [], graveyard: [], ...more });
const priority = (board, choices) => ({ action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context: 'T3 Main (Steve)', board, choices });

const QUARTER = '{T}, Sacrifice {this}: Destroy target land. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.';
const quarter = land('p144', 'Ghost Quarter', '{T}: Add {C}.', QUARTER);
const quarterPick = board => priority(board, [{ id: 'p144', index: 0, name: 'Ghost Quarter', action: 'activate', playable_abilities: ['{T}, Sacrifice {this}: Destroy target land. Its c...'] }]);
const quarterAsk = board => ({ action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Choose spell or ability to play: Ghost Quarter', board,
  choices: [{ index: 0, description: '{T}: Add {C}.' }, { index: 1, description: QUARTER.replace('{this}', 'Ghost Quarter') }] });

test('Ghost Quarter (14-21-04 #90-91): the ability he chose is not asked about again, and nothing else is answered for him', () => {
  const board = [me({ battlefield: [quarter] }), foe()];
  const picked = pickedAbility(quarterPick(board), 'p144', 90);
  assert.equal(onlyAnswer(quarterAsk(board), picked).choice, '1');
  assert.equal(onlyAnswer(quarterAsk(board), null), null, 'nothing chosen before it');
  assert.equal(onlyAnswer(quarterAsk(board), { ...picked, name: 'Wasteland' }), null, 'another card');
  const two = quarterPick(board);
  two.choices[0].playable_abilities.push('{T}: Something else.');
  assert.equal(pickedAbility(two, 'p144', 90), null, 'two abilities offered: his choice');
});

const dash = (battlefield, casting = {}, hand = []) => ({ action_type: 'GAME_CHOOSE_CHOICE', response_type: 'index', message: 'You may choose an alternative cost', board: [me({ battlefield, hand }), foe()],
  casting: { name: 'Ragavan, Nimble Pilferer', cost: '{R}', ...casting },
  choices: [{ index: 0, description: 'Cast with Dash alternative cost: {1}{R} (source: Ragavan, Nimble Pilferer)' }, { index: 1, description: 'Cast with no alternative cost: {R}' }] });

test('dash or not (13-56-24 #43) is asked only when his mana can pay both, or might', () => {
  assert.equal(onlyAnswer(dash([mountain])).choice, '1');
  assert.equal(onlyAnswer(dash([mountain, { ...mountain, id: 'p21' }])), null, 'both payable');
  assert.equal(onlyAnswer(dash([])), null, 'neither payable');
  assert.equal(onlyAnswer(dash([mountain], { costUncertain: true })), null, 'something changes costs');
  assert.equal(onlyAnswer(dash([mountain], {}, [card('p9', 'Simian Spirit Guide', ['Exile {this} from your hand: Add {R}.'])])), null, 'mana from hand');
});

test('Solitude and Force of Negation say how they are cast for no mana, and whether that works now', () => {
  const solitude = id => card(id, 'Solitude', ['Flash', "Evoke—Exile a white card from your hand. (You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters the battlefield.)"], { mana_cost: '{3}{W}{W}' });
  const force = card('p30', 'Force of Negation', ["If it's not your turn, you may exile a blue card from your hand rather than pay this spell's mana cost.", 'Counter target noncreature spell.'], { mana_cost: '{1}{U}{U}' });
  const line = (hand, name, more = {}) => renderDecision(priority([me({ hand, ...more }), foe()], hand.map((c, index) => ({ id: c.id, index, name: c.name, action: 'cast', mana_cost: c.mana_cost }))))
    .split('\n').find(l => l.includes(`${name} (cast`));
  assert.match(line([solitude('p14'), solitude('p15')], 'Solitude'), /or evoke for no mana by exiling a white card from your hand \(you hold p15 Solitude\): sacrificed as it enters/u);
  assert.match(line([solitude('p14'), force], 'Solitude'), /exiling a white card from your hand, but you hold no other one: not now/u);
  const counter = card('p31', 'Counterspell', ['Counter target spell.'], { mana_cost: '{U}{U}' });
  assert.match(line([force, counter], 'Force of Negation'), /only on another player's turn: not now/u);
  assert.match(line([force, counter], 'Force of Negation', { is_active: false }), /exiling a blue card from your hand \(you hold p31 Counterspell\)/u);
});

const VIAL = ['At the beginning of your upkeep, you may put a charge counter on {this}.', '{T}: You may put a creature card with mana value equal to the number of charge counters on {this} from your hand onto the battlefield.'];
const vialAsk = (battlefield, source_id) => ({ action_type: 'GAME_ASK', response_type: 'boolean', message: 'At the beginning of your upkeep, you may put a charge counter on Aether Vial.', choices: [],
  board: [me({ battlefield }), foe()], stack: [{ owner: 'Steve', name: 'Aether Vial', source_card: 'Aether Vial', source_id, ability_text: 'At the beginning of your upkeep, you may put a charge counter on Aether Vial.', targets: [{ id: 'p2', name: 'Steve (you)' }] }] });

test('two Aether Vials (14-15-58 #33-35): the question names one, and a new one has 0 counters', () => {
  const vials = [card('p10', 'Aether Vial', VIAL, { counters: { charge: 1 }, card_types: ['Artifact'] }), card('p80', 'Aether Vial', VIAL, { card_types: ['Artifact'] })];
  const first = renderDecision(vialAsk(vials, 'p10')), second = renderDecision(vialAsk(vials, 'p80'));
  assert.match(first, /This is about p10 Aether Vial \(1 charge on it\)\./u);
  assert.match(first, /Stack: p10 Aether Vial's ability \(yours\)/u);
  assert.match(second, /This is about p80 Aether Vial \(no counters on it\)\./u);
  assert.match(second, /charge 0, untapped/u);
  assert.doesNotMatch(second, /charge counters unknown/u);
  assert.doesNotMatch(renderDecision(vialAsk([vials[0]], 'p10')), /This is about/u);
  assert.match(stackLine(vialAsk(vials, 'p80').stack[0], [me({ battlefield: vials })]), /p80 Aether Vial/u);
});

test('a creature that can\'t block is not called a blocker, and one that can still is', () => {
  const body = (id, name, rules) => card(id, name, rules, { card_types: ['Creature'], power: 1, toughness: 1, summoning_sick: true });
  const text = renderBoard([me(), foe({ battlefield: [body('p1', 'Carrion Feeder', ["{this} can't block."]), body('p2', 'Memnite', [])] })]);
  const row = name => text.split('\n').find(l => l.includes(name));
  assert.doesNotMatch(row('Carrion Feeder'), /can still block/u);
  assert.match(row('Carrion Feeder'), /can't block/u);
  assert.match(row('Memnite'), /can still block/u);
});

test("XMage's text codes are read, for Steve and for a guest; a guest sees what an Aura is on", () => {
  const trigger = { owner: 'Steve', name: 'Bloodghast', source_card: 'Bloodghast', source_id: 'p5', ability_text: 'Landfall &mdash; Whenever a land you control enters, you may return {this}.' };
  const p = { action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Pick the order', board: [me(), foe()], stack: [trigger], choices: [{ index: 0, description: 'Bloodghast - Landfall &mdash; Whenever' }, { index: 1, description: '&bull Draw' }] };
  const text = renderDecision(p);
  assert.doesNotMatch(text, /&mdash|&bull/u);
  assert.match(text, /Landfall — Whenever/u);
  assert.match(stackLine(trigger), /Landfall — Whenever/u);
  const exarch = card('p85', 'Deceiver Exarch', [], { attachments: [{ id: 'p16', name: 'Splinter Twin' }] });
  const twin = card('p16', 'Splinter Twin', [], { attached_to: 'Deceiver Exarch', attached_to_id: 'p85' });
  assert.match(cardLine(twin), /attached to p85 Deceiver Exarch/u);
  assert.match(cardLine(exarch), /p16 Splinter Twin/u);
});

test('played through: he picks Ghost Quarter, and the model is not asked which ability', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quarter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const board = [me({ battlefield: [quarter] }), foe()];
  const common = n => ({ action_pending: true, game_seq: n, required: false, can_cancel: true, context: 'T3 Main (Steve)' });
  const asks = [{ ...quarterPick(board), ...common(1) }, { ...quarterAsk(board), ...common(2) }];
  const sent = [];
  let at = 0, asked = 0;
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return asks[at] ?? { game_over: true };
    if (name === 'choose_action') { sent.push(args.choice); at += 1; return asks[at] ?? { game_over: true }; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  await playGame({ bridge, record, commander: true, callRetryMs: 0, callModel: async ({ messages }) => {
    if (/play: Ghost Quarter/u.test(/Decision: .*/u.exec(messages.at(-1).content)?.[0] ?? '')) asked++;
    return { content: '{"why":"kill the land","choice":"p144"}' };
  } });
  assert.deepEqual(sent, ['p144', '1']);
  assert.equal(asked, 0);
});
