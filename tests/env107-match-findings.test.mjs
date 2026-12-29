// Environment 107: what Claude found over three games against Codex (match c7513965, 2026-12-29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV_VERSION, passIsLegal, renderDecision, turnFeasibility, validateReply } from '../server/magic/decide.mjs';
import { blockError, blockOptions } from '../server/magic/block-assignment.mjs';
import { interventionLine } from '../server/magic/bridge-interventions.mjs';
import { leastDamage, lethalAttackLines } from '../server/magic/line-facts.mjs';
import { checkPayment } from '../server/magic/mana-payment.mjs';
import { ownTargetsLine } from '../server/magic/mode-choice.mjs';
import { cancelledCastLine, targetCancel } from '../server/magic/play.mjs';
import { readSteps } from '../server/magic/steps.mjs';

test('environment 107', () => assert.ok(ENV_VERSION >= 107));

const table = (mine, theirs = {}) => [{ name: 'Steve', is_you: true, is_active: true, life: 20, hand: [], battlefield: [], graveyard: [], exile: [], mana_pool: {}, ...mine }, { name: 'Codex', life: 20, battlefield: [], ...theirs }];
const main = (board, choices = []) => ({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', choices, board });
const creature = (id, name, power = '3', extra = {}) => ({ id, name, card_types: ['Creature'], power, toughness: '3', rules: [], ...extra });

test('a name with a comma attacks in a sequence, alone or in a list', () => {
  const board = table({ battlefield: [creature('p110', 'Kappa Cannoneer'), creature('p14', 'Tamiyo, Inquisitive Student'), creature('p15', 'Drone')] });
  const cards = card => { const r = readSteps([{ do: 'attack', card }], board); assert.equal(r.error, undefined); return r.steps[0].cards.map(c => c.name); };
  assert.deepEqual(cards('Tamiyo, Inquisitive Student'), ['Tamiyo, Inquisitive Student']);
  assert.deepEqual(cards('Kappa Cannoneer, Tamiyo, Inquisitive Student'), ['Kappa Cannoneer', 'Tamiyo, Inquisitive Student']);
  assert.deepEqual(cards('tamiyo, inquisitive student and Drone'), ['Tamiyo, Inquisitive Student', 'Drone']);
  assert.deepEqual(cards('Kappa Cannoneer & Drone'), ['Kappa Cannoneer', 'Drone']);
  assert.match(readSteps([{ do: 'attack', card: 'Nobody, the Missing' }], board).error, /not on your battlefield/u);
});

const land = (id, name, ...colors) => ({ id, name, is_land: true, tapped: false, card_types: ['Land'], rules: colors.map(c => `{T}: Add {${c}}.`) });
const falls = land('p15', 'Thundering Falls', 'U', 'R');
const opal = { id: 'p12', name: 'Mox Opal', tapped: false, card_types: ['Artifact'], rules: ['Metalcraft &mdash; {T}: Add one mana of any color. Activate only if you control three or more artifacts.'] };
const pay = (mana_plan, cost, battlefield) => checkPayment({ choice: 'p33', mana_plan, auto_tap: false },
  main(table({ hand: [{ id: 'p33', name: 'Spell', mana_cost: cost }], battlefield }), [{ id: 'p33', name: 'Spell', action: 'cast', mana_cost: cost }]));

test('a mana plan names the color of a two-color land when two pips fit', () => {
  const lands = [falls, land('p105', 'Island', 'U'), land('p106', 'Island', 'U')];
  const named = pay('p15:R,p105,p106', '{1}{U}{R}', lands);
  assert.equal(named.ok, true, named.message);
  assert.equal(named.wire, 'p15:R,p105,p106');
  assert.match(pay('p15,p105,p106', '{1}{U}{R}', lands).message, /Name the color it should make, like "p15:U"/u);
  assert.equal(pay('p105,p15:R,p106', '{1}{U}{R}', lands).wire, 'p105,p15:1,p106', 'one fitting pip still goes by index');
});

test('a mana plan uses Mox Opal with three artifacts, and not with two', () => {
  const rock = id => ({ id, name: `Rock ${id}`, card_types: ['Artifact'], rules: [] });
  assert.equal(pay('p12:U', '{U}', [opal, rock('p1'), rock('p2')]).wire, 'p12:U');
  assert.match(pay('p12', '{U}', [opal, rock('p1'), rock('p2')]).message, /name it, like "p12:/u);
  assert.equal(pay('p12', '{U}', [opal, rock('p1'), rock('p2')]).kind, 'unsupported', 'a missing color never costs him the spell (environment 104)');
  assert.equal(pay('p12:U', '{U}', [opal, rock('p1')]).ok, false);
});

test('the planner says when a color is made but needed elsewhere', () => {
  const [check] = turnFeasibility(main(table({ hand: [{ id: 'p33', name: 'Pinnacle Emissary', mana_cost: '{1}{U}{R}', card_types: ['Creature'], rules: [] }], battlefield: [falls] }))).spellChecks;
  assert.doesNotMatch(check.text, /none of them make/u);
  assert.match(check.text, /can't make every color at once/u);
  const [none] = turnFeasibility(main(table({ hand: [{ id: 'p34', name: 'Green Thing', mana_cost: '{1}{G}', card_types: ['Creature'], rules: [] }], battlefield: [falls] }))).spellChecks;
  assert.match(none.text, /none of them make G/u);
});

test('"no" to which mana a land makes is refused; other ability questions still take it', () => {
  const ask = message => ({ action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message, choices: [{ index: 0, description: '{T}: Add {U}.' }, { index: 1, description: '{T}: Add {R}.' }], board: table({}) });
  assert.equal(validateReply({ choice: 'no' }, ask('Choose which mana to produce from Thundering Falls (tapping to pay for a spell)')).ok, false);
  assert.equal(validateReply({ choice: '1' }, ask('Choose which mana to produce from Thundering Falls (tapping to pay for a spell)')).ok, true);
  assert.equal(passIsLegal(ask("Choose spell or ability to play: Urza's Saga")), true);
});

test('"yes" ends an attack once something is declared, and never starts one', () => {
  const p = already => ({ action_type: 'GAME_SELECT', response_type: 'select', message: 'Select attackers', context: 'T4 Combat/Declare Attackers (Steve)', respond_with: 'attackers=p1 or choice=yes (confirm) or choice=no (skip)',
    choices: [{ id: 'p110', name: 'Kappa Cannoneer', choice_type: 'attacker' }], board: table({ battlefield: [creature('p110', 'Kappa Cannoneer')] }), ...(already && { already_attacking: [{ id: 'p147', name: 'Drone' }] }) });
  assert.deepEqual(validateReply({ choice: 'yes' }, p(true)), validateReply({ choice: 'no' }, p(true)), 'the same answer as "no"');
  assert.equal(validateReply({ choice: 'yes' }, p(true)).ok, true);
  assert.equal(validateReply({ choice: 'yes' }, p(false)).ok, false);
  assert.match(renderDecision(p(true)), /"no" when your attack is complete/u);
  assert.doesNotMatch(renderDecision(p(false)), /yes \(confirm\)/u);
});

const drone = creature('p50', 'Drone Token', '1', { rules: ['Flying', 'This token can block only creatures with flying.'] });
test('a Drone blocks only fliers, and does not stop a ground attack in the lethal count', () => {
  const p = rules => ({ choices: [{ id: 'p50', name: 'Drone Token', choice_type: 'blocker' }], incoming_attackers: [{ id: 'p7', name: 'Tarmogoyf', rules }], board: table({ battlefield: [drone] }) });
  assert.match(blockError(p([]), ['p50:p7']), /can block only creatures with flying/u);
  assert.match(blockOptions(p([]), p([]).choices[0]), /can't block any attacker/u);
  assert.equal(blockError(p(['Flying']), ['p50:p7']), null);
  const foe = { name: 'Codex', life: 3, battlefield: [drone] };
  assert.equal(leastDamage([creature('p1', 'Goyf')], foe, table({}, foe)).damage, 3);
  assert.equal(leastDamage([creature('p1', 'Bird', '3', { rules: ['Flying'] })], foe, table({}, foe)).damage, 0);
});

const board = { id: 'p13', name: 'Skateboard', card_types: ['Artifact'], rules: ['Equipped creature gets +1/+0 and has haste.', 'Equip {1}'] };
const turtle = { ...creature('p143', 'Kappa Cannoneer', '4'), mana_cost: '{5}{U}' };
test('the lethal line lets a hasty attacker go first only when one removal spell would stop the win', () => {
  const p = (theirs, choices) => main(table({ hand: [turtle], battlefield: [creature('p119', 'Construct A', '7'), creature('p131', 'Construct B', '7'), board] },
    { life: 7, battlefield: [creature('p3', 'Ragavan', '2'), land('p4', 'Mountain', 'R')], ...theirs }), choices);
  const both = [{ id: 'p143', name: 'Kappa Cannoneer', action: 'cast' }, { id: 'p13', name: 'Skateboard', action: 'activate' }];
  assert.match(lethalAttackLines(p({ hand_size: 1 }, both))[0], /one removal spell could stop this\. If you can pay for p143 Kappa Cannoneer and then p13 Skateboard on it/u);
  for (const [theirs, choices] of [[{ hand_size: 0 }, both], [{ hand_size: 1 }, both.slice(1)], [{ hand_size: 1 }, both.slice(0, 1)], [{ hand_size: 1, life: 1, battlefield: [land('p4', 'Mountain', 'R')] }, both]]) {
    assert.match(lethalAttackLines(p(theirs, choices))[0], /Attack before you play or activate anything else/u);
  }
});

test('the legend rule says the pick stays', () => {
  const p = message => ({ action_type: 'GAME_TARGET', message, required: true, can_cancel: false, choices: [{ id: 'p12', name: 'Mox Opal' }], board: table({ battlefield: [opal] }) });
  assert.match(ownTargetsLine(p('Select a Mox Opal to keep (Legendary Rule)?')) ?? '', /The one you pick stays/u);
  assert.match(ownTargetsLine(p('Select a permanent')) ?? '', /losing this permanent/u);
});

test('only he sees the card he looked at, and a cancelled payment says what is offered next', () => {
  const p = { ...main(table({})), looked_at: [{ from: "Mishra's Bauble", card: 'Orcish Bowmasters' }] };
  assert.match(renderDecision(p), /Only you looked at this card this turn \(Mishra's Bauble\): Orcish Bowmasters\./u);
  const note = targetCancel({ id: 'p1', name: 'Song of Creation', action: 'cast' }, { action_type: 'GAME_PLAY_MANA', message: 'Pay {G}', choices: [{ id: 'p15', name: 'Thundering Falls' }], board: table({}) });
  assert.match(cancelledCastLine({ ...note, times: 1 }), /try it once more this turn/u);
  assert.match(cancelledCastLine({ ...note, times: 2 }), /isn't offered again until the next turn/u);
  const said = interventionLine({ prompt: 'x', message: 'Pay {G}', reason_code: 'mana_no_source', response_sent: 'cancelled the spell: no mana source could pay the rest' });
  assert.equal(said.match(/no mana source/gu).length, 1);
});
