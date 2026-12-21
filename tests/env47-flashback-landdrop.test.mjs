// Environment 47 (2026-12-18), from the first Steve vs. Steven match (2026-12-18_20-36-40): flashback offered as a cast
// from the graveyard with the spell's text, the land-drop line, the dredge note, hold policies scoped by "actions"
// with land_drop evidence, and the winner read when both bridges report player_dead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, evaluateMechanicalConstraint, landDropHolds, renderLedger } from '../server/magic/plans.mjs';
import { landDropLine, renderDecision } from '../server/magic/decide.mjs';
import { choiceActionKind, graveyardCast } from '../server/magic/action-kinds.mjs';
import { decideWinner } from '../server/magic/play.mjs';

const lavaDart = { name: 'Lava Dart', id: 'p50', rules: ['{this} deals 1 damage to any target.', 'Flashback&mdash;Sacrifice a Mountain. (You may cast this card from your graveyard for its flashback cost. Then exile it.)'] };
const board = () => [
  { name: 'Steven', is_you: true, life: 15, hand: [{ id: 'p14', name: 'Mountain', is_land: true, card_types: ['Land'] }, { id: 'p57', name: 'Life from the Loam' }],
    battlefield: [{ id: 'p58', name: 'Mountain', card_types: ['Land'], rules: ['{T}: Add {R}.'] }, { id: 'p8', name: 'Verdant Catacombs', card_types: ['Land'], rules: ['{T}, Pay 1 life, Sacrifice {this}: Search your library for a Swamp or Forest card.'] }],
    graveyard: [lavaDart], exile: [] },
  { name: 'Steve', life: 12, hand_size: 4, battlefield: [{ id: 'p139', name: 'Orc Army Token', power: 1, toughness: 1 }], graveyard: [], exile: [] },
];
const priority = (context = 'T7 Precombat Main (Steven)') => ({
  action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context, board: board(),
  choices: [{ name: 'Lava Dart', index: 0, action: 'activate', playable_abilities: ['Flashback sacrifice a Mountain'], id: 'p50' }, { name: 'Mountain', action: 'land', id: 'p14' }],
});

test('a flashback option is a cast from the graveyard with what the spell does', () => {
  const text = renderDecision(priority());
  assert.match(text, /Cast Lava Dart from your graveyard by flashback \(sacrifice a Mountain\) · Lava Dart deals 1 damage to any target\. -> "p50"/u);
  assert.doesNotMatch(text, /activate: Flashback/u);
  assert.deepEqual(graveyardCast(priority().choices[0]), { keyword: 'flashback', cost: 'sacrifice a Mountain' });
  assert.equal(choiceActionKind(priority().choices[0]), 'cast', 'a hold scoped to cast covers it');
  assert.equal(choiceActionKind({ action: 'activate', playable_abilities: ['{T}, Pay 1 life, Sacrifice...'] }), 'activate');
});

test('an offered land play says the drop is unused, and says when it is the last main phase', () => {
  assert.match(renderDecision(priority()), /Land drop: unused this turn\. Playing p14 Mountain costs no mana\.$/mu);
  assert.match(landDropLine(priority('T7 Postcombat Main (Steven)')), /This is your last main phase this turn\./u);
  assert.equal(landDropLine({ choices: [{ id: 'p50', action: 'activate' }] }), null);
  const held = landDropLine(priority(), [{ id: 'policy2', cards: [{ id: 'p14', name: 'Mountain' }] }]);
  assert.match(held, /\(policy2 holds p14 Mountain from play_land\.\)/u);
});

test('the dredge question says the card goes to hand and casting it is a separate play', () => {
  const text = renderDecision({ action_pending: true, message: 'Dredge Life from the Loam? (3 cards are milled)', response_type: 'boolean', context: 'T6 Draw (Steven)', board: board(), choices: [] });
  assert.match(text, /"yes" = mill 3 and return Life from the Loam from your graveyard to your hand instead of drawing; casting it is a separate play\./u);
});

const ledgerWith = (policy) => applyOps(createLedger({ commander: true }), [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Grind with lands', why: 'Loam.' },
  { op: 'establish', type: 'policy', text: 'Hold lands', when: ['mid_game'], scope: { decisions: ['priority'] }, ...(policy.kind === 'hold' && { release: { mana: 20 } }), ...policy },
], { turn: 3, board: board() });

test('a hold without actions on a land defaults to play_land (env 48) and is marked defaulted', () => {
  const r = ledgerWith({ kind: 'hold', cards: ['p14'] });
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  const v = r.ledger.entries.find(e => e.type === 'policy').versions.at(-1);
  assert.deepEqual(v.constraint.actions, ['play_land']);
  assert.equal(v.constraint.actions_source, 'defaulted');
  assert.match(renderLedger(r.ledger), /hold play_land \(default\): p14 Mountain/u);
  assert.equal(evaluateMechanicalConstraint(v, priority(), { verb: 'mtg_choose', args: { choice: 'p14' } }).verdict, 'contradicts');
  assert.deepEqual(landDropHolds(r.ledger, ['p14']).map(h => h.id), [v.id ?? r.ledger.entries.find(e => e.type === 'policy').id]);
});

test('a hold on a fetchland\'s activation lets the land be played, and holds the crack', () => {
  const r = ledgerWith({ kind: 'hold', cards: ['p8'], actions: ['activate'] });
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  const entry = r.ledger.entries.find(e => e.type === 'policy');
  const v = entry.versions.at(-1);
  assert.deepEqual(v.constraint.actions, ['activate']);
  assert.equal(v.constraint.actions_source, 'stated');
  const crack = { ...priority(), choices: [{ id: 'p8', name: 'Verdant Catacombs', action: 'activate', playable_abilities: ['{T}, Pay 1 life, Sacrifice...'] }] };
  assert.equal(evaluateMechanicalConstraint(v, crack, { verb: 'mtg_choose', args: { choice: 'p8' } }).verdict, 'contradicts');
  assert.deepEqual(landDropHolds(r.ledger, ['p8']), [], 'it holds no land drop');
});

test('a hold scoped to cast does not stop the land drop', () => {
  const r = ledgerWith({ kind: 'hold', cards: ['p14', 'p57'], actions: ['cast'] });
  const v = r.ledger.entries.find(e => e.type === 'policy').versions.at(-1);
  assert.notEqual(evaluateMechanicalConstraint(v, priority(), { verb: 'mtg_choose', args: { choice: 'p14' } }).verdict, 'contradicts');
  assert.deepEqual(landDropHolds(r.ledger, ['p14']), []);
});

test('actions are refused off a hold, out of the vocabulary, or on the wrong zone', () => {
  const cases = [
    [{ kind: 'use', cards: ['p14'], actions: ['cast'] }, /belongs to a hold policy/u],
    [{ kind: 'hold', cards: ['p14'], actions: ['discard'] }, /from: play_land, cast, activate, spend_mana \("discard" isn't one\)/u],
    [{ kind: 'hold', cards: ['p14'], actions: ['spend_mana'] }, /p14 Mountain is in your hand/u],
    [{ kind: 'hold', cards: ['p8'], actions: ['play_land'] }, /p8 Verdant Catacombs is on the battlefield/u],
    [{ kind: 'hold', cards: ['p8'] }, /a hold plan keeps cards in hand/u],
  ];
  for (const [policy, re] of cases) {
    const r = ledgerWith(policy);
    assert.equal(r.rejected.length, 1, JSON.stringify(policy));
    assert.match(r.rejected[0].error, re);
  }
});

test('the winner comes from XMage\'s words and final life, since both bridges report player_dead', () => {
  const log = 'Steven lost the game due life is 0 or less\nSteven has lost the game.\nSteve has won the game';
  assert.equal(decideWinner({ endReason: 'player_dead', logText: log, seatName: 'Steve' }), 'steve');
  assert.equal(decideWinner({ endReason: 'player_dead', logText: log, seatName: 'Steven' }), 'opponent');
  const life = [{ seat: 'Steven', life: -1 }, { seat: 'Steve', life: 9 }];
  assert.equal(decideWinner({ endReason: 'player_dead', seatName: 'Steve', finalLife: life }), 'steve');
  assert.equal(decideWinner({ endReason: 'player_dead', seatName: 'Steven', finalLife: life }), 'opponent');
  assert.equal(decideWinner({ endReason: 'player_dead' }), 'opponent', 'against XMage, player_dead alone is still his loss');
});
