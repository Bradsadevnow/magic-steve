// Environment 102: a Pact cast on an opponent's turn is judged on what he can still do before his upkeep, and another
// permanent's own keyword doesn't make his X unverified. From 2026-12-26_18-37-48 #23 and 2026-12-26_18-29-36 #75.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReply } from '../server/magic/decide.mjs';
import { obligationRefusal } from '../server/magic/obligations.mjs';
import { startedCasting } from '../server/magic/play.mjs';

const land = (id, name, color, extra = {}) => ({ id, name, card_types: ['Land'], rules: [`{T}: Add {${color}}.`], tapped: false, ...extra });
const spell = (id, name, mana_cost, types, rules = []) => ({ id, name, mana_cost, card_types: types, rules });
const PACT = spell('p15', "Summoner's Pact", '{0}', ['Instant'], ['Search your library for a green creature card, reveal it, put it into your hand, then shuffle.', "At the beginning of your next upkeep, pay {2}{G}{G}. If you don't, you lose the game."]);
const DECK = ["Summoner's Pact", 'Dryad Arbor', 'Arboreal Grazer', 'Dryad of the Ilysian Grove', 'Primeval Titan', 'Forest', 'Hanweir Battlements'];
const pact = (who, field, hand = [], extra = {}) => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', can_cancel: true, message: 'Play instants and activated abilities',
  context: `T3 Precombat Main/Precombat Main (${who})${who === 'Steve' ? ' YOUR_MAIN' : ''}`, obligations: [], deck_names: DECK, stack: [],
  choices: [{ id: 'p15', name: PACT.name, action: 'cast', mana_cost: '{0}', playable_abilities: ["Cast Summoner's Pact"] }, ...(who === 'Steve' ? hand.filter(c => c.card_types.includes('Land')).map(c => ({ id: c.id, name: c.name, action: 'land' })) : [])],
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [PACT, ...hand], graveyard: [], battlefield: field }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }], ...extra });
const arbor = land('p32', 'Dryad Arbor', 'G', { card_types: ['Land', 'Creature'], power: '1', toughness: '1' });
const two = [land('p12', 'Hanweir Battlements', 'C'), arbor];
const rest = [spell('p10', 'Arboreal Grazer', '{G}', ['Creature'], ['When {this} enters, you may put a land card from your hand onto the battlefield tapped.']), land('p24', 'Forest', 'G')];

test("the Pact that lost the game is refused on the opponent's turn", () => {
  assert.match(obligationRefusal(pact('Mage', two, rest), 'p15') ?? '', /would lose you the game/u);
  assert.equal(validateReply({ choice: 'p15', why: 'free play' }, pact('Mage', two, rest)).ok, false);
});

test('the same lands and hand are not refused on his own turn, when he can still play them', () => {
  const three = [...two, land('p13', 'Forest', 'G')];
  assert.equal(obligationRefusal(pact('Steve', three, rest), 'p15'), null);
  assert.match(obligationRefusal(pact('Mage', three, rest), 'p15') ?? '', /would lose you/u, 'no land drop is left before his upkeep');
});

test('what he can really use on that turn still counts', () => {
  const four = [...two, land('p13', 'Forest', 'G'), land('p14', 'Forest', 'G')];
  assert.equal(obligationRefusal(pact('Mage', four), 'p15'), null, 'his lands untap and pay');
  const three = four.slice(0, 3);
  const ritual = spell('p16', 'Treasure Trick', '{1}', ['Instant'], ['Create a Treasure token.']);
  assert.equal(obligationRefusal(pact('Mage', three, [ritual]), 'p15'), null, 'an instant');
  assert.match(obligationRefusal(pact('Mage', three, [{ ...ritual, card_types: ['Sorcery'] }]), 'p15') ?? '', /would lose you/u, 'a sorcery');
  const orrery = { id: 'p17', name: 'Vedalken Orrery', card_types: ['Artifact'], rules: ['You may cast spells as though they had flash.'], tapped: false };
  assert.equal(obligationRefusal(pact('Mage', [...three, orrery], [{ ...ritual, card_types: ['Sorcery'] }]), 'p15'), null, 'everything has flash');
});

const creativity = spell('p27', 'Indomitable Creativity', '{X}{R}{R}{R}', ['Sorcery'], ['Destroy X target artifacts and/or creatures.']);
const announce = theirs => {
  const field = ['a', 'b', 'c'].map(id => land(id, 'Mountain', 'R'));
  const p = { action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN', stack: [],
    choices: [{ id: 'p27', name: creativity.name, action: 'cast', mana_cost: creativity.mana_cost }],
    board: [{ name: 'Steve', is_you: true, life: 8, hand: [creativity], graveyard: [], battlefield: field }, { name: 'Mage', life: 19, graveyard: [], battlefield: theirs }] };
  const casting = startedCasting(p, { args: { choice: 'p27' } }, 'x', 'steve', 74);
  return { ...p, action_type: 'GAME_GET_AMOUNT', response_type: 'amount', message: 'Announce the value for {X} (source: Indomitable Creativity)', choices: [], min: 0, max: 99, casting };
};

test("the opponent's affinity and improvise don't touch his X", () => {
  const theirs = [{ id: 'e', name: 'Emry, Lurker of the Loch', card_types: ['Creature'], rules: ['Affinity for artifacts (This spell costs {1} less to cast for each artifact you control.)'] },
    { id: 'k', name: 'Kappa Cannoneer', card_types: ['Artifact', 'Creature'], rules: ['Improvise (Your artifacts can help cast this spell.)'] }];
  const p = announce(theirs);
  assert.ok(!p.casting.costUncertain);
  assert.equal(validateReply({ amount: 3 }, p).ok, false);
  assert.equal(validateReply({ amount: 0 }, p).ok, true);
});

test('a permanent that really changes spell costs still leaves it unverified', () => {
  assert.equal(announce([{ id: 't', name: 'Thalia', card_types: ['Creature'], rules: ['Noncreature spells cost {1} more to cast.'] }]).casting.costUncertain, true);
  assert.equal(announce([{ id: 'g', name: 'Granter', card_types: ['Enchantment'], rules: ['Spells you cast have affinity for artifacts.'] }]).casting.costUncertain, true);
});
