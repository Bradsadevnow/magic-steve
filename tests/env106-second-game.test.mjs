// Environment 106: what Claude (Steve's seat) and Codex (the other chair) found in game 2, 2026-12-27_16-30-43.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV_VERSION, landEntryLines, paymentLines, renderDecision, sweepLines, turnFeasibility } from '../server/magic/decide.mjs';
import { createHumanSeat } from '../server/magic/human-seat.mjs';
import { cardLine, guestEnding, guestText } from '../tools/seat.mjs';

test('environment 106', () => assert.ok(ENV_VERSION >= 106));

const island = { id: 'p12', name: 'Island', is_land: true, card_types: ['Land'], rules: ['{T}: Add {U}.'] };
const emissary = { id: 'p30', name: 'Pinnacle Emissary', mana_cost: '{1}{U}{R}', card_types: ['Artifact', 'Creature'], rules: ['Whenever you cast an artifact spell, create a 1/1 Drone.', 'Warp {U/R} (You may cast this card from your hand for its warp cost.)'] };
const table = (mine, theirs = {}) => [{ name: 'Steve', is_you: true, is_active: true, life: 20, hand: [], battlefield: [], graveyard: [], exile: [], mana_pool: {}, ...mine }, { name: 'Codex', life: 20, battlefield: [], ...theirs }];
const main = (board, choices = []) => ({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices, board });

test('the planner prices warp, and a warped card waiting in exile', () => {
  const [inHand] = turnFeasibility(main(table({ hand: [emissary], battlefield: [island] }))).spellChecks;
  assert.match(inHand.text, /unpayable.*or warp for \{U\/R\}.*payable/u);
  const [inExile] = turnFeasibility(main(table({ exile: [emissary], battlefield: [island] }))).spellChecks;
  assert.equal(inExile.zone, 'exile');
  assert.match(inExile.text, /in exile; castable from there if you warped it on an earlier turn/u);
  assert.doesNotMatch(inExile.text, /or warp for/u, 'warp is only from the hand');
  const plain = { ...emissary, id: 'p31', name: 'Plain', rules: [] };
  assert.equal(turnFeasibility(main(table({ exile: [plain] }))).spellChecks.length, 0, 'an ordinary exiled card is gone');
});

test('the pay-life question counts the warped card', () => {
  const ask = mine => landEntryLines({ action_type: 'GAME_CHOOSE_CHOICE', message: 'pay 2 life? (otherwise Steam Vents becomes tapped)', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices: [], board: table(mine) }).join('\n');
  const two = [island, { ...island, id: 'p13' }];
  assert.match(ask({ exile: [emissary], battlefield: two }), /only if it enters untapped, from lands you have now: Pinnacle Emissary \{1\}\{U\}\{R\} \(in exile/u);
  assert.match(ask({ battlefield: two }), /Your hand's spells castable only if it enters untapped, from lands you have now: none/u);
});

const explosives = { id: 'p11', name: 'Engineered Explosives', card_types: ['Artifact'], rules: ['Sunburst', '{2}, Sacrifice {this}: Destroy each nonland permanent with mana value equal to the number of charge counters on {this}.'] };
const mine = { id: 'p87', name: 'Munitions', card_types: ['Artifact'], token: true };
test('casting a card whose ability sweeps destroys nothing; a spell that sweeps still warns', () => {
  const line = (card) => sweepLines({ choices: [{ id: card.id, name: card.name, action: 'cast' }], board: table({ hand: [card], battlefield: [mine] }) })[0];
  assert.match(line(explosives), /casting it destroys nothing\. Its ability does that when you activate it/u);
  assert.match(line({ id: 'p5', name: 'Big Sweep', card_types: ['Sorcery'], rules: ['Destroy all nonland permanents.'] }), /destroys yours too/u);
  assert.match(line({ id: 'p6', name: 'Big Arrival', card_types: ['Creature'], rules: ['When {this} enters, destroy all artifacts.'] }) ?? 'destroys yours too', /yours too/u, 'an enters trigger does happen when it is cast');
});

test('a tapped creature is not said to block, and a Vehicle shows its crewed size', () => {
  const text = renderDecision(main(table({}, { battlefield: [
    { id: 'p1', name: 'Bear', card_types: ['Creature'], power: '2', toughness: '2', summoning_sick: true, tapped: true },
    { id: 'p2', name: 'Wolf', card_types: ['Creature'], power: '2', toughness: '2', summoning_sick: true },
    { id: 'p3', name: 'Airship', card_types: ['Artifact'], crewed_size: '4/4' }] })));
  assert.doesNotMatch(text.split('\n').find(l => l.includes('Bear')), /can still block/u);
  assert.match(text.split('\n').find(l => l.includes('Wolf')), /can still block/u);
  assert.match(text, /Airship.*4\/4 when crewed/u);
  assert.match(cardLine({ id: 'p3', name: 'Airship', crewed_size: '4/4' }), /Airship 4\/4 when crewed/u);
});

test('sunburst says a new color adds one; other spells say nothing', () => {
  const pay = name => paymentLines({ action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose which mana to produce from Mana Confluence (tapping to pay for a spell)', response_type: 'select', stack: [{ name, owner: 'Steve', rules: name === 'Engineered Explosives' ? explosives.rules : [] }],
    choices: [{ index: 0, description: '{T}: Add {U}.' }, { index: 1, description: '{T}: Add {R}.' }], board: table({ battlefield: [{ id: 'p20', name: 'Mana Confluence', is_land: true, card_types: ['Land'], rules: ['{T}: Add {U}.', '{T}: Add {R}.'] }] }) },
  { name, cost: '{2}', spell: { name } }).join('\n');
  assert.match(pay('Engineered Explosives'), /how many different colors of mana you spend/u);
  assert.doesNotMatch(pay('Plain Spell'), /different colors/u);
});

const revealed = [{ from: 'Thoughtseize', cards: ['Island', 'Kappa Cannoneer'] }];
test('a revealed hand is shown whole, lands included, in both seats', async () => {
  const p = { action_type: 'GAME_TARGET', message: 'Select a nonland card', action_pending: true, context: 'T3 Precombat Main/Precombat Main (Codex)', revealed, choices: [{ id: 'p9', name: 'Kappa Cannoneer', target_type: 'card' }], board: table({}) };
  assert.match(renderDecision(p), /Revealed \(Thoughtseize\): Island, Kappa Cannoneer\./u);
  assert.doesNotMatch(renderDecision({ ...p, revealed: undefined }), /Revealed/u);
  const seat = createHumanSeat({ name: 'Codex', pollMs: 1, beatMs: 1, bridge: { call: async tool => tool === 'get_action_choices' ? p : {} } });
  const done = seat.run();
  while (!seat.view().prompt) await new Promise(r => setTimeout(r, 2));
  assert.match(guestText(seat.view(), {}), /Revealed \(Thoughtseize\): Island, Kappa Cannoneer/u);
  seat.finish();
  await done;
});

test('the last turn is told before the result, once', () => {
  const memory = {};
  const seat = { name: 'Codex', board: [], log: 'Codex plays Swamp.\n' };
  guestText(seat, memory);
  const now = { game: { status: 'finished' }, seat: { ...seat, log: `${seat.log}Steve attacks with Cannoneer for 9.\n` } };
  const text = guestEnding(now, memory);
  assert.match(text, /^SINCE YOU LAST LOOKED\nSteve attacks with Cannoneer for 9\./u);
  assert.match(text, /GAME OVER/iu);
  assert.doesNotMatch(guestEnding(now, memory), /SINCE YOU/u);
});
