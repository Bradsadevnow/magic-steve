// Environment 49 (Brad, 2026-12-19): strict payment judges sources by their mana abilities, not by being basic lands.
// Acceptance criteria from Brad's review; decision #24 of 2026-12-19_17-14-13 is the regression fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReply } from '../server/magic/decide.mjs';
import { checkPayment, planFromSources, ABILITY_ORDER_VERIFIED } from '../server/magic/mana-payment.mjs';
import { auditPolicyCompliance } from '../server/magic/scheduler.mjs';

// Decision #24's board, as recorded.
const chalice = { tapped: false, name: 'Everflowing Chalice', id: 'p34', card_types: ['Artifact'],
  rules: ['Multikicker {2} (You may pay an additional {2} any number of times as you cast this spell.)',
    '{this} enters with a charge counter on it for each time it was kicked.', '{T}: Add {C} for each charge counter on {this}.'] };
const wreckage = { tapped: false, name: 'Sea Gate Wreckage', id: 'p37', card_types: ['Land'],
  rules: ['{T}: Add {C}.', '{2}{C}, {T}: Draw a card. Activate only if you have no cards in hand.'] };
const wastes = { tapped: false, name: 'Wastes', rules: ['{T}: Add {C}.'], id: 'p38', card_types: ['Land'] };
const powerstone = { tapped: false, name: 'Worn Powerstone', id: 'p50', card_types: ['Artifact'], rules: ['{this} enters tapped.', '{T}: Add {C}{C}.'] };
const crypt = { tapped: false, name: 'Blood Crypt', id: 'p12', card_types: ['Land'],
  rules: ["As {this} enters, you may pay 2 life. If you don't, it enters tapped.", '{T}: Add {B}.', '{T}: Add {R}.'] };
const elf = { tapped: false, name: 'Llanowar Elves', id: 'p60', card_types: ['Creature'], power: '1', toughness: '1', rules: ['{T}: Add {G}.'] };

const seat = (battlefield, extra = {}) => [{ name: 'Steve', is_you: true, battlefield, hand: [], ...extra }];
const priority = (battlefield, choices, extra) => ({ action_type: 'GAME_SELECT', board: seat(battlefield, extra), choices });
const mindStone = { id: 'p35', name: 'Mind Stone', action: 'cast', mana_cost: '{2}' };
const oneDrop = { id: 'p70', name: 'Ornithopter of Paradise', action: 'cast', mana_cost: '{1}' };

test('#24 replayed: Sea Gate Wreckage + Wastes pay Mind Stone', () => {
  const p = priority([chalice, wreckage, wastes], [{ id: 'p21', name: 'Crashing Drawbridge', action: 'cast', mana_cost: '{2}' }, mindStone]);
  const v = validateReply({ choice: 'p35', mana_plan: 'p37,p38', auto_tap: false }, p);
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(v.args, { choice: 'p35', mana_plan: 'p37,p38', auto_tap: false });
  const c = checkPayment(v.args, p);
  assert.equal(c.wire, 'p37,p38');
  assert.deepEqual(c.excess, []);
});

test('Worn Powerstone pays two generic, or one with {C} left in the pool', () => {
  const two = checkPayment({ choice: 'p35', mana_plan: 'p50', auto_tap: false }, priority([powerstone], [mindStone]));
  assert.equal(two.ok, true, two.message);
  assert.deepEqual(two.excess, []);
  const one = checkPayment({ choice: 'p70', mana_plan: 'p50', auto_tap: false }, priority([powerstone], [oneDrop]));
  assert.equal(one.ok, true, one.message);
  assert.deepEqual(one.excess, ['C'], 'the extra mana is accounted for, not refused');
});

test('a source with several mana abilities stays unsupported until the ability order is verified live', () => {
  assert.equal(ABILITY_ORDER_VERIFIED, false);
  const terminate = { id: 'p80', name: 'Bloodghast Bolt', action: 'cast', mana_cost: '{B}' };
  const v = validateReply({ choice: 'p80', mana_plan: 'p12:B', auto_tap: false }, priority([crypt], [terminate]));
  assert.equal(v.ok, false);
  assert.match(v.error, /^Legal, but not supported by strict payment yet: p12 Blood Crypt has 2 mana abilities/u);
});

test('a summoning-sick mana creature is refused as not legal; one that can tap pays', () => {
  const sick = validateReply({ choice: 'p70', mana_plan: 'p60', auto_tap: false }, priority([{ ...elf, summoning_sick: true }], [oneDrop]));
  assert.equal(sick.ok, false);
  assert.match(sick.error, /^Not legal: p60 Llanowar Elves is a creature .*summoning sick/u);
  const hasty = { ...elf, summoning_sick: true, rules: ['Haste', '{T}: Add {G}.'] };
  assert.equal(validateReply({ choice: 'p70', mana_plan: 'p60', auto_tap: false }, priority([hasty], [oneDrop])).ok, true);
  assert.equal(validateReply({ choice: 'p70', mana_plan: 'p60', auto_tap: false }, priority([elf], [oneDrop])).ok, true);
});

test('variable output is legal Magic but explicitly unsupported, and the refusal says so', () => {
  const v = validateReply({ choice: 'p70', mana_plan: 'p34', auto_tap: false }, priority([chalice, wastes], [oneDrop]));
  assert.equal(v.ok, false);
  assert.match(v.error, /^Legal, but not supported by strict payment yet: p34 Everflowing Chalice's mana ability is legal, but strict payment can't use it yet: how much it makes varies/u);
  assert.match(v.error, /Sources strict payment can use now: p38 Wastes \{C\}\./u);
});

test('stale, tapped or unknown sources are refused before execution', () => {
  const p = priority([wreckage, { ...wastes, tapped: true }], [mindStone]);
  assert.match(validateReply({ choice: 'p35', mana_plan: 'p37,p38', auto_tap: false }, p).error, /^Not legal: p38 Wastes is tapped\./u);
  assert.match(validateReply({ choice: 'p35', mana_plan: 'p37,p99', auto_tap: false }, p).error, /^Not legal: p99 is not a permanent you control right now\./u);
  assert.match(validateReply({ choice: 'p35', mana_plan: 'p37', auto_tap: false }, priority([wreckage], [mindStone])).error,
    /^Not legal: p37 makes \{C\}, which doesn't pay Mind Stone \{2\}: missing 1 more mana\./u);
});

test('a source after the cost is already paid would never be tapped, so the plan is refused as unsupported', () => {
  const v = validateReply({ choice: 'p70', mana_plan: 'p50,p38', auto_tap: false }, priority([powerstone, wastes], [oneDrop]));
  assert.match(v.error, /^Legal, but not supported by strict payment yet: p50 already pays \{1\}, so p38 would never be tapped/u);
});

test('hints and protected-mana plans use any source strict payment can use', () => {
  assert.deepEqual(planFromSources('{2}', seat([chalice, wreckage, wastes])), { plan: ['p37', 'p38'], excess: [] });
  assert.deepEqual(planFromSources('{1}', seat([powerstone])), { plan: ['p50'], excess: ['C'] });
  assert.deepEqual(planFromSources('{2}', seat([powerstone, wreckage]), { exclude: ['p50'] }), null);
});

test('a protect policy still holds when the explicit plan taps the protected rock', () => {
  const p = priority([powerstone, wreckage, wastes], [mindStone]);
  const ledger = { commander: true, entries: [{ id: 'policy1', type: 'policy', status: 'active',
    versions: [{ text: 'Keep Worn Powerstone untapped', constraint: { strength: 'must', kind: 'protect', cards: [{ id: 'p50', name: 'Worn Powerstone' }] } }] }] };
  const policyTrace = { entries: [{ id: 'policy1', ref: 'policy1', kind: 'protect', outcome: 'MATCH', authority_tier: 1, mandatory: true, cards: [{ id: 'p50', name: 'Worn Powerstone' }] }] };
  const taps = auditPolicyCompliance({ ledger, policyTrace, p, reply: { choice: 'p35', mana_plan: 'p50', auto_tap: false }, move: { verb: 'mtg_choose', args: { choice: 'p35' } } });
  const tapAudit = taps?.entries?.find(a => a.category === 'cast_payment_preservation');
  assert.equal(tapAudit?.status, 'noncompliant', JSON.stringify(taps));
  assert.match(tapAudit.reason, /taps protected mana permanent p50 Worn Powerstone; p37,p38 would pay Mind Stone \{2\} without it/u);
  const keeps = auditPolicyCompliance({ ledger, policyTrace, p, reply: { choice: 'p35', mana_plan: 'p37,p38', auto_tap: false }, move: { verb: 'mtg_choose', args: { choice: 'p35' } } });
  assert.equal(keeps?.entries?.find(a => a.category === 'cast_payment_preservation')?.status, 'compliant');
});
