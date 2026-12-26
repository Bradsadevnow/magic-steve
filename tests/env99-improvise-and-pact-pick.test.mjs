// Environment 99: artifacts pay for improvise, and a search made while a Pact is owed says which cards leave him able to
// pay. Both from the six Affinity losses of 2026-12-26.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackMove, paymentCheck, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { assess, landsPlayed, pickOutcomes, underwritingLines } from '../server/magic/obligations.mjs';
import { spellFacts } from '../server/magic/payment-context.mjs';

const land = (id, name, color, extra = {}) => ({ id, name, is_land: true, card_types: ['Land'], rules: [`{T}: Add {${color}}.`], tapped: false, ...extra });
const thing = (id, name, extra = {}) => ({ id, name, card_types: ['Artifact'], rules: [], tapped: false, ...extra });
const cannoneer = spellFacts('Kappa Cannoneer');
const say = (field, cost = '{5}{U}') => paymentCheck(field)(cost, cannoneer);

test('the Cannoneer he was refused reads payable', () => {
  // 2026-12-26_15-02-09 #105
  const board = [thing('p1', 'Clue Token'), thing('p2', 'Engineered Explosives'), thing('p3', 'Engineered Explosives'), land('p60', 'Island', 'U'), land('p61', 'Island', 'U'),
    thing('p14', 'Mox Amber', { rules: ['{T}: Add one mana of any color among legendary creatures and planeswalkers you control.'] })];
  const r = say(board);
  assert.equal(r.state, 'payable');
  assert.match(r.note, /4 of your artifacts tap for \{4\}, your mana pays \{U\}\{1\}/u);
});

test('improvise pays generic only, and creatures are named', () => {
  const four = ['a', 'b', 'c', 'd', 'e'].map(x => thing(x, 'Clue Token'));
  const blue = say(four);
  assert.equal(blue.state, 'not_payable');
  assert.match(blue.note, /missing \{U\}, even tapping 5 artifacts for improvise/u);
  const body = say([...four.slice(0, 4), thing('f', 'Construct Token', { card_types: ['Artifact', 'Creature'] }), land('p60', 'Island', 'U')]);
  assert.match(body.note, /taps your creature Construct Token/u);
  assert.equal(say([...four.slice(0, 2), land('p60', 'Island', 'U')]).state, 'not_payable');
  assert.equal(say(four.map(c => ({ ...c, tapped: true })).concat(land('p60', 'Island', 'U'))).state, 'not_payable');
  assert.equal(paymentCheck([...four, land('p60', 'Island', 'U')])('{5}{U}', spellFacts('Pinnacle Emissary')).state, 'not_payable', 'no improvise, no change');
});

const PACT = "Search your library for a green creature card, reveal it, put it into your hand, then shuffle. / At the beginning of your next upkeep, pay {2}{G}{G}. If you don't, you lose the game.";
const card = (id, name, mana_cost, types = ['Creature']) => ({ id, name, mana_cost, card_types: types });
const pending = { id: 'o1', kind: 'pact', when: 'next upkeep', source: "Summoner's Pact", cost: '{2}{G}{G}', status: 'pending', fatal: true, loss: 'you lose the game' };
const field = [{ ...card('p10', 'Arboreal Grazer', '{G}'), power: '0', toughness: '3' }, land('p12', 'Castle Garenbrig', 'G'), land('p34', 'Hanweir Battlements', 'C'), land('p16', 'Valakut, the Molten Pinnacle', 'R')];
const hand = [card('p11', 'Arboreal Grazer', '{G}'), card('p13', 'Dryad of the Ilysian Grove', '{2}{G}', ['Enchantment', 'Creature']), card('p15', 'Primeval Titan', '{4}{G}{G}')];
const search = (extra = {}, seat = {}) => ({ action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', message: 'Select a green creature card', can_cancel: true, required: false,
  context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN', obligations: [pending], stack: [{ owner: 'Steve', name: "Summoner's Pact", source_id: 's1', ability_text: PACT }],
  choices: [['p46', 'Arboreal Grazer'], ['p55', 'Dryad Arbor'], ['p56', 'Dryad of the Ilysian Grove'], ['p77', 'Primeval Titan'], ['p78', 'Primeval Titan']].map(([id, name], index) => ({ id, name, index, target_type: 'card' })),
  board: [{ name: 'Steve', is_you: true, life: 20, hand, graveyard: [], battlefield: field, ...seat }, { name: 'Mage', life: 18, battlefield: [], graveyard: [] }], ...extra });

test('the Pact he lost to: Dryad Arbor pays, the Titan is refused', () => {
  const p = search();
  const by = Object.fromEntries(pickOutcomes(p).picks.map(x => [x.name, x.verdict]));
  assert.deepEqual(by, { 'Arboreal Grazer': 'UNPAYABLE', 'Dryad Arbor': 'UNCERTAIN', 'Dryad of the Ilysian Grove': 'UNPAYABLE', 'Primeval Titan': 'UNPAYABLE' });
  const bad = validateReply({ choice: 'p78' }, p);
  assert.equal(bad.ok, false);
  assert.equal(bad.obligation, true);
  assert.match(bad.error, /able to pay: p55 Dryad Arbor/u);
  assert.equal(validateReply({ choice: 'no' }, p).ok, false);
  assert.equal(validateReply({ choice: 'p55' }, p).ok, true);
  assert.deepEqual(fallbackMove(p).args, { choice: 'p55' });
  assert.match(renderDecision(p), /p55 Dryad Arbor: you can still pay\. It works only if you play p55 Dryad Arbor first/u);
});

test('the pick is left alone when it decides nothing', () => {
  assert.equal(validateReply({ choice: 'p78' }, search({ obligations: undefined })).ok, true, 'off switch');
  const rich = search({}, { battlefield: [...field, land('p90', 'Forest', 'G')] });
  assert.equal(validateReply({ choice: 'p78' }, rich).ok, true, 'payable anyway');
  const none = search({ choices: [{ id: 'p78', name: 'Primeval Titan', index: 0, target_type: 'card' }] });
  assert.equal(validateReply({ choice: 'p78' }, none).ok, true, 'every card loses: his call');
  const yard = search({ stack: [{ owner: 'Steve', name: 'Regrowth', ability_text: 'Return target card from your graveyard to your hand.' }] });
  assert.equal(pickOutcomes(yard), null);
});

test('Dryad Arbor is no help once his land for the turn is played', () => {
  const log = 'Steve turn 3:Steve played ForestMage turn 4:Mage played IslandSteve turn 4:Steve drew ForestSteve played Castle Garenbrig';
  assert.equal(landsPlayed(search(), log), 1);
  assert.equal(landsPlayed(search(), log.slice(0, log.lastIndexOf('Steve played'))), 0);
  assert.equal(landsPlayed(search({ context: 'T4 Precombat Main (Mage)' }), log), 0);
  assert.equal(pickOutcomes(search({ lands_played: 1 }, { hand: hand.slice(2) })), null, 'nothing offered can save him');
  assert.equal(pickOutcomes(search({ lands_played: 1 })).picks.find(x => x.name === 'Dryad Arbor').verdict, 'UNCERTAIN', 'the Grazer in his hand puts it down');
  const p = search({ action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', stack: [], obligations: [], deck_names: ['Dryad Arbor', 'Primeval Titan'], lands_played: 1,
    choices: [{ id: 'p44', name: "Summoner's Pact", action: 'cast', mana_cost: '{0}' }] }, { hand: [{ ...card('p44', "Summoner's Pact", '{0}', ['Instant']), rules: PACT.split(' / ') }] });
  assert.equal(validateReply({ choice: 'p44' }, p).ok, false);
  assert.equal(validateReply({ choice: 'p44' }, { ...p, lands_played: 0 }).ok, true);
});

test('a land from hand needs a land in hand', () => {
  const owe = [{ ...pending, status: 'owed' }];
  const at = h => assess(owe, search({ stack: [], choices: [] }, { hand: h }));
  assert.equal(at(hand).verdict, 'UNPAYABLE');
  assert.equal(at([...hand, land('p99', 'Forest', 'G')]).verdict, 'UNCERTAIN');
  assert.equal(at([card('p98', 'Spelunking', '{2}{G}', ['Enchantment'])]).verdict, 'UNCERTAIN', 'it draws a card first');
  // Four lands, one green: Dryad of the Ilysian Grove makes every land a Forest.
  const colors = assess(owe, search({ stack: [], choices: [] }, { battlefield: [...field, land('p91', 'Mountain', 'R')] }));
  assert.equal(colors.verdict, 'UNCERTAIN');
  assert.match(colors.why, /Dryad of the Ilysian Grove is in play and your lands make any color/u);
});

test('casting the Pact names the card that would pay for it', () => {
  const p = search({ action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', stack: [], obligations: [], deck_names: ['Dryad Arbor', 'Arboreal Grazer', 'Primeval Titan', "Summoner's Pact"],
    choices: [{ id: 'p44', name: "Summoner's Pact", action: 'cast', mana_cost: '{0}' }] }, { hand: [...hand, { ...card('p44', "Summoner's Pact", '{0}', ['Instant']), rules: PACT.split(' / ') }] });
  assert.match(underwritingLines(p)[0], /only if Dryad Arbor, found with Summoner's Pact and played this turn/u);
  assert.equal(validateReply({ choice: 'p44' }, p).ok, true);
  assert.equal(validateReply({ choice: 'p44' }, { ...p, deck_names: ['Primeval Titan', 'Arboreal Grazer'] }).ok, false);
});
