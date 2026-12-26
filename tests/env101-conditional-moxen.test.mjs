// Environment 101: Mox Amber and Mox Opal are read from his board, so one mana short says "not payable". From
// 2026-12-26_18-11-19 #132 and #148 (Kappa Cannoneer) and 2026-12-26_18-04-37 #77 (Urza's Saga).
import test from 'node:test';
import assert from 'node:assert/strict';
import { deadActivation, noteManaChoice, paymentCheck, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { liveManaAbilities } from '../server/magic/mana-payment.mjs';
import { spellFacts } from '../server/magic/payment-context.mjs';
import { startedCasting } from '../server/magic/play.mjs';

const thing = (id, name, types, extra = {}) => ({ id, name, card_types: types, rules: [], tapped: false, summoning_sick: false, ...extra });
const vents = id => thing(id, 'Steam Vents', ['Land'], { rules: ['{T}: Add {U}.', '{T}: Add {R}.'] });
const amber = thing('p43', 'Mox Amber', ['Artifact'], { rules: ['{T}: Add one mana of any color among legendary creatures and planeswalkers you control.'] });
const opal = thing('p75', 'Mox Opal', ['Artifact'], { rules: ['Metalcraft &mdash; {T}: Add one mana of any color. Activate only if you control three or more artifacts.'] });
const construct = id => thing(id, 'Construct Token', ['Artifact', 'Creature'], { token: true, power: '3', toughness: '3', colors: '' });
const tamiyo = thing('p125', 'Tamiyo, Inquisitive Student', ['Creature'], { power: '0', toughness: '3', colors: 'U' });
const makes = (card, field) => (liveManaAbilities(card, field)[0].options ?? ['unread']).flat().join('');
const cannoneer = field => paymentCheck(field)('{5}{U}', spellFacts('Kappa Cannoneer'));

test('the Cannoneer one mana short says so, and with a third land it is payable', () => {
  const short = [construct('a'), construct('b'), amber, vents('l1'), vents('l2'), tamiyo];
  const r = cannoneer(short);
  assert.equal(r.state, 'not_payable');
  assert.doesNotMatch(r.note, /maybe payable/u);
  const full = cannoneer([...short, vents('l3')]);
  assert.equal(full.state, 'payable');
  assert.match(full.note, /taps your creatures Construct Token, Construct Token\)/u);
});

test('Mox Amber makes the colors of his legendary creatures and planeswalkers', () => {
  assert.equal(makes(amber, [amber, tamiyo]), 'U');
  assert.equal(makes(amber, [amber, construct('a'), thing('g', 'Goblin Guide', ['Creature'], { colors: 'R' })]), '', 'nothing legendary, no mana');
  assert.equal(makes(amber, [amber, thing('e', 'Emry, Lurker of the Loch', ['Creature'])]), 'U', 'the catalog fills in a color the bridge leaves out');
  assert.equal(makes(amber, [amber, { ...tamiyo, colors: undefined }]), 'unread', 'two faces, two colors: not guessed');
  assert.equal(makes(amber, [amber, thing('w', 'Tamiyo, Seasoned Scholar', ['Planeswalker'])]), 'unread');
  assert.equal(makes(amber, []), 'unread', 'no board to read');
});

test('a Mox with no mana still counts as an artifact for improvise', () => {
  const field = [amber, construct('a'), construct('b'), vents('l1'), vents('l2')];
  assert.equal(cannoneer([...field, vents('l3')]).state, 'payable');
  assert.equal(cannoneer(field).state, 'not_payable');
});

test('Mox Opal needs three artifacts, tapped ones included', () => {
  assert.equal(makes(opal, [opal, amber]), '');
  assert.equal(makes(opal, [opal, amber, { ...construct('a'), tapped: true }]), 'WUBRG');
});

test("Urza's Saga can't pay for its own token", () => {
  const token = '{2}, {T}: Create a 0/0 colorless Construct artifact creature token with "This token gets +1/+1 for each artifact you control."';
  const saga = thing('p47', "Urza's Saga", ['Land', 'Enchantment'], { rules: ['{T}: Add {C}.', token] });
  const p = field => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', stack: [],
    choices: [{ id: 'p47', name: "Urza's Saga", action: 'activate', playable_abilities: [token] }],
    board: [{ name: 'Steve', is_you: true, life: 20, hand: [], graveyard: [], battlefield: field }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }] });
  const field = [saga, amber, opal, tamiyo];
  assert.match(deadActivation(p(field), p(field).choices[0]) ?? '', /can't pay for its own ability/u);
  const paid = [...field, vents('l1')];
  assert.equal(deadActivation(p(paid), p(paid).choices[0]), null);
});

test('affinity comes off before the cost is checked', () => {
  const emry = field => paymentCheck(field)('{2}{U}', spellFacts('Emry, Lurker of the Loch'));
  const r = emry([amber, { ...construct('a'), tapped: true }, vents('l1')]);
  assert.equal(r.state, 'payable', '2026-12-26_18-04-37 #35 was cast like this');
  assert.match(r.note, /costs \{U\} now, with \{2\} off for your artifacts/u);
  assert.equal(emry([amber, vents('l1')]).state, 'not_payable');
  assert.doesNotMatch(emry([vents('l1'), vents('l2'), vents('l3')]).note, /off for/u);
});

test("an artifact that sacrifices itself still counts toward Mox Opal's three", () => {
  const rule = '{G}, Sacrifice {this}: Exile target noncreature artifact or noncreature enchantment.';
  const mite = thing('p9', 'Haywire Mite', ['Artifact', 'Creature'], { rules: [rule], power: '1', toughness: '1' });
  const p = { action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', stack: [],
    choices: [{ id: 'p9', name: 'Haywire Mite', action: 'activate', playable_abilities: [rule] }],
    board: [{ name: 'Steve', is_you: true, life: 20, hand: [], graveyard: [], battlefield: [mite, opal, amber] }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }] };
  assert.equal(deadActivation(p, p.choices[0]), null);
});

const warpRules = ['Warp {U/R}'];
const emissary = { id: 'p13', name: 'Pinnacle Emissary', mana_cost: '{1}{U}{R}', card_types: ['Artifact', 'Creature'], rules: warpRules, power: '3', toughness: '3' };
const warpAt = (field, abilities) => ({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', stack: [],
  context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  choices: [{ id: 'p13', name: 'Pinnacle Emissary', action: 'cast', mana_cost: '{1}{U}{R}', playable_abilities: abilities }],
  board: [{ name: 'Steve', is_you: true, life: 20, hand: [emissary], graveyard: [], battlefield: field }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }] });
const line = p => renderDecision(p).split('\n').find(l => l.includes('-> "p13"'));
const WARP = 'Cast Pinnacle Emissary with Warp';

test('a cast offered only for warp shows the warp cost, not the full one', () => {
  const p = warpAt([vents('p61')], [WARP]);
  assert.match(line(p), /warp for \{U\/R\} — payable from your untapped lands: exiled at the end step/u);
  assert.doesNotMatch(line(p), /not payable/u);
  const casting = startedCasting(p, { args: { choice: 'p13' } }, 'x', 'steve', 1);
  assert.equal(casting.alt.cost, '{U/R}', 'the payment steps count what he really owes');
  // Environment 104: the plan is set aside for auto-tap instead of costing him the cast.
  const move = validateReply({ choice: 'p13', mana_plan: 'p61', auto_tap: false, why: 'x' }, p);
  assert.deepEqual(move.args, { choice: 'p13' });
  assert.match(move.plan_set_aside.reason, /warp cost only/u);
});

test('with both casts offered each cost is checked, and the pick decides what is owed', () => {
  const p = warpAt([vents('l1'), vents('l2'), vents('l3')], ['Cast Pinnacle Emissary', WARP]);
  assert.match(line(p), /cast, \{1\}\{U\}\{R\} — payable.*or warp for \{U\/R\} — payable/u);
  const casting = startedCasting(p, { args: { choice: 'p13' } }, 'x', 'steve', 1);
  assert.equal(casting.alt, undefined);
  noteManaChoice(casting, { choices: [{ index: 0, description: 'Cast Pinnacle Emissary' }, { index: 1, description: `${WARP}: Warp {U/R}` }] }, { choice: '1' });
  assert.equal(casting.alt.cost, '{U/R}');
});
