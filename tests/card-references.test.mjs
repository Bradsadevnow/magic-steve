// Environment 37: card references in criteria keep their identity, and fetchlands read as actions, not mana
// (synthetic copies of Gemma 12B's game 2026-12-18_16-30-00).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, cardReference, createLedger, observeCommander } from '../server/magic/plans.mjs';
import { renderDecision } from '../server/magic/decide.mjs';

const MESA = { id: 'p10', name: 'Arid Mesa', tapped: false, rules: ['{T}, Pay 1 life, Sacrifice {this}: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.'] };
const MIRE = { id: 'p25', name: 'Bloodstained Mire', tapped: false, rules: ['{T}, Pay 1 life, Sacrifice {this}: Search your library for a Swamp or Mountain card, put it onto the battlefield, then shuffle.'] };
const RING = { id: 'p11', name: 'Barbarian Ring', tapped: false, rules: ['{T}: Add {R}. {this} deals 1 damage to you.'] };
const DRC = { id: 'p14', name: "Dragon's Rage Channeler", mana_cost: '{R}', power: '1', toughness: '1' };
const seat = (hand, battlefield) => [{ is_you: true, name: 'Steve', life: 20, hand, battlefield }, { is_you: false, name: 'Mage', life: 20, battlefield: [] }];

test('env 37: an id in a card name becomes an instance reference, and ambiguity is refused', () => {
  const board = seat([MESA, DRC], []);
  assert.deepEqual(cardReference('p10 Arid Mesa', board), { name: 'Arid Mesa', instance: 'p10', ref_from: 'p10 Arid Mesa' });
  assert.deepEqual(cardReference('Arid Mesa (p10)', board), { name: 'Arid Mesa', instance: 'p10', ref_from: 'Arid Mesa (p10)' });
  assert.deepEqual(cardReference('Arid Mesa', board), { name: 'Arid Mesa' }, 'a bare name means any copy');
  assert.match(cardReference('p10 Bloodstained Mire', board).error, /p10 is Arid Mesa, not Bloodstained Mire/);
  assert.match(cardReference('p99 Arid Mesa', board).error, /p99 isn't visible now/);
  assert.match(cardReference('Zzyzx Not A Card', board).error, /No card is named "Zzyzx Not A Card"/);
  assert.deepEqual(cardReference('Elf Warrior Token', board), { name: 'Elf Warrior Token' }, 'tokens are not in the catalog');
});

test('env 37 replay: "Play p10 Arid Mesa" completes when p10 is on the battlefield, so the DRC task is freed', () => {
  const hand = seat([MESA, DRC], []);
  const made = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Aggressive burn' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Early pressure', criteria: [{ kind: 'control', type: 'creature', count: 1 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Land, then a threat' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Play p10 Arid Mesa', criteria: [{ kind: 'control', name: 'p10 Arid Mesa', count: 1 }] },
    { op: 'establish', type: 'task', for: 'plan1', text: "Cast p14 Dragon's Rage Channeler", criteria: [{ kind: 'cast', name: "p14 Dragon's Rage Channeler" }], after: ['task1'] },
  ], { planning: 1, decision: 3, board: hand });
  assert.deepEqual(made.rejected, []);
  const task1 = made.ledger.entries.find(e => e.id === 'task1').versions.at(-1);
  assert.deepEqual(task1.criteria[0], { kind: 'control', name: 'Arid Mesa', count: 1, untapped: false, exclude: '', instance: 'p10', ref_from: 'p10 Arid Mesa' });
  assert.equal(made.ledger.entries.find(e => e.id === 'task2').versions.at(-1).criteria[0].instance, 'p14');
  // Another Arid Mesa does not satisfy the instance; p10 does.
  assert.deepEqual(observeCommander(made.ledger, { board: seat([], [{ ...MESA, id: 'p77' }]), decision: 4 }), []);
  const done = observeCommander(made.ledger, { board: seat([DRC], [MESA]), decision: 5 });
  assert.deepEqual(done.map(x => x.id), ['task1']);
});

test('env 37 replay: two uncracked fetchlands read as no direct mana and two available fetches', () => {
  const p = { action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T2 Precombat Main (Steve)', board: seat([DRC], [MESA, MIRE]), choices: [] };
  const text = renderDecision(p);
  assert.match(text, /Untapped lands \(2\): p10 Arid Mesa, p25 Bloodstained Mire/);
  assert.match(text, /Mana your untapped lands make now: 0/);
  assert.match(text, /Available fetch activations \(2\):/);
  assert.match(text, /p10 Arid Mesa: direct mana none\. Available action: tap, pay 1 life, sacrifice to search for a Mountain or Plains card\. Potential mana: depends on the land fetched and how it enters\./);
  assert.doesNotMatch(text, /enters untapped/, 'what enters untapped is not promised');
  const mixed = renderDecision({ ...p, board: seat([DRC], [MESA, RING]) });
  assert.match(mixed, /Mana your untapped lands make now: 1 \(/);
  const plain = renderDecision({ ...p, board: seat([DRC], [RING]) });
  // Environment 80: the line is there whenever a land is untapped, naming what each one makes; no fetch lines.
  assert.match(plain, /Mana your untapped lands make now: 1 \(/);
  assert.doesNotMatch(plain, /Available fetch activations/, 'no fetch lines when every land taps for mana');
});
