// Environment 104: a mana plan strict payment can't carry no longer costs him a spell he can pay for.
// From GPT's set d96cc3d4 on environment 103: Persist (2026-12-26_22-07-47 #87), Krang and Emry (21-52-45 #186).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReply } from '../server/magic/decide.mjs';
import { checkPayment } from '../server/magic/mana-payment.mjs';
import { asidePlanLine } from '../server/magic/play.mjs';
import { benchArm, benchMarkdown } from '../server/magic/model-bench.mjs';

const land = (id, name, ...rules) => ({ id, name, tapped: false, card_types: ['Land'], is_land: true, rules });
const dual = (id, name, a, b, extra = {}) => ({ ...land(id, name, `{T}: Add {${a}}.`, `{T}: Add {${b}}.`), ...extra });
const district = dual('p15', 'Commercial District', 'R', 'G');
const theater = dual('p65', 'Raucous Theater', 'B', 'R');
const rock = id => ({ id, name: `Relic ${id}`, tapped: false, card_types: ['Artifact'], rules: [] });
const cast = (id, name, mana_cost, extra = {}) => ({ id, name, action: 'cast', mana_cost, ...extra });
const at = (battlefield, choices, hand = choices) => ({ action_type: 'GAME_SELECT', response_type: 'select', choices,
  board: [{ name: 'Steve', is_you: true, life: 20, hand, graveyard: [], battlefield, mana_pool: {} }, { name: 'Mage', life: 20, battlefield: [], graveyard: [] }] });
const plan = (choice, mana_plan) => ({ choice, mana_plan, auto_tap: false, why: 'cast it' });

test('Persist: a two-color land pays the generic mana in either order', () => {
  const p = at([district, theater], [cast('p63', 'Persist', '{1}{B}')]);
  for (const [text, wire] of [['p15,p65', 'p15:0,p65:0'], ['p65,p15', 'p65:0,p15:0'], ['p15:G,p65:B', 'p15:1,p65:0']]) {
    const move = validateReply(plan('p63', text), p);
    assert.equal(move.ok, true, move.error);
    assert.equal(move.plan_set_aside, undefined);
    assert.equal(checkPayment(plan('p63', text), p).wire, wire);
  }
});

test('a second ability that costs life never pays generic in a plan', () => {
  const pain = land('p20', 'Pain Land', '{T}: Add {C}.', '{T}: Add {B}. {this} deals 1 damage to you.');
  assert.equal(checkPayment(plan('p63', 'p20,p65'), at([pain, theater], [cast('p63', 'Persist', '{1}{B}')])).ok, false);
});

test('a two-color land still cannot stand in for a color it does not make', () => {
  const p = at([district, dual('p16', 'Stomping Ground', 'R', 'G')], [cast('p63', 'Persist', '{1}{B}')]);
  assert.match(validateReply(plan('p63', 'p15,p16'), p).error, /missing \{B\}/u);
});

test('Emry at her affinity cost: the plan is set aside, the cast goes to auto-tap, and he is told', () => {
  const emry = cast('p58', 'Emry, Lurker of the Loch', '{2}{U}', { rules: ['Affinity for artifacts (This spell costs {1} less to cast for each artifact you control.)'] });
  const pool = dual('p10', 'Breeding Pool', 'G', 'U');
  const move = validateReply(plan('p58', 'p10:U'), at([pool, rock('a1'), rock('a2')], [emry]));
  assert.equal(move.ok, true, move.error);
  assert.deepEqual(move.args, { choice: 'p58' }, 'nothing of the plan reaches the bridge');
  assert.equal(move.plan_set_aside.plan, 'p10:U');
  assert.match(asidePlanLine(move.plan_set_aside), /^Your mana plan "p10:U" for Emry, Lurker of the Loch couldn't be used \(it was checked against the printed cost, \{2\}\{U\}, .*the game picked which sources to tap/u);
  // One artifact fewer and she really can't be paid: the refusal stands.
  assert.equal(validateReply(plan('p58', 'p10:U'), at([pool, rock('a1')], [emry])).ok, false);
});

test('his own mistakes stay refused: a tapped source, a missing one, a spell he cannot pay', () => {
  const persist = cast('p63', 'Persist', '{1}{B}');
  assert.match(validateReply(plan('p63', 'p15,p65'), at([{ ...district, tapped: true }, theater, land('s1', 'Swamp', '{T}: Add {B}.')], [persist])).error, /p15 Commercial District is tapped/u);
  assert.match(validateReply(plan('p63', 'p99,p65'), at([district, theater], [persist])).error, /p99 is not a permanent you control/u);
  assert.equal(validateReply(plan('p70', 'p15'), at([district], [cast('p70', 'Big Spell', '{X}{B}{B}'), persist])).plan_set_aside?.name, 'Big Spell', 'a cost that is not checked goes to the game, as it does with no plan');
});

test('with a working plan in reach he is handed that plan, never a silent auto-tap', () => {
  const tower = land('p1', 'Odd Tower', '{T}: Add one mana of any color.');
  const swamps = ['p2', 'p3'].map(id => land(id, 'Swamp', '{T}: Add {B}.'));
  const move = validateReply(plan('p63', 'p1,p2'), at([tower, ...swamps], [cast('p63', 'Persist', '{1}{B}')]));
  assert.equal(move.ok, false);
  assert.match(move.error, /A plan that pays Persist: "mana_plan": "p2,p3"/u);
});

test('the bench counts plans set aside apart from repairs and failures', () => {
  const row = { n: 1, action_type: 'GAME_SELECT', outcome: 'chose', calls: [], attempts: [{ n: 1, result: 'ok', plan_set_aside: { plan: 'p10:U' } }] };
  const bench = benchArm([{ id: 'g', meta: {}, result: { winner: 'steve' }, plans: [], decisions: [row] }]);
  assert.equal(bench.executor.plans_set_aside, 1);
  assert.equal(bench.executor.repaired, 0);
  assert.equal(bench.executor.first_try, 1);
  assert.match(benchMarkdown([{ name: 'A', bench }]), /Mana plans we couldn't use, so the game picked the lands: 1/u);
});
