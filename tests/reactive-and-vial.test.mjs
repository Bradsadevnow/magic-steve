import test from 'node:test';
import assert from 'node:assert/strict';
import { aetherVialStatus } from '../server/magic/static-facts.mjs';
import { detectReactiveOpportunities, reactiveOpportunityLines, recordReactiveResponse, scheduleTasks, stackTargetCompatibility } from '../server/magic/scheduler.mjs';

const vial = (over = {}) => ({
  id: 'p25',
  name: 'Aether Vial',
  tapped: false,
  rules: ['At the beginning of your upkeep, you may put a charge counter on {this}.',
    '{T}: You may put a creature card with mana value equal to the number of charge counters on {this} from your hand onto the battlefield.'],
  ...over,
});

test('aetherVialStatus reads no counters as 0, an unreadable count as unknown, and separates tap availability', () => {
  const me = {
    is_you: true, name: 'Steve',
    hand: [{ id: 'p16', name: 'Spell Queller', mana_cost: '{1}{W}{U}', power: 2, toughness: 3 }],
  };
  const verifiedZero = aetherVialStatus(vial({ counters: { charge: 0 }, tapped: false }), me);
  assert.equal(verifiedZero.known, true);
  assert.equal(verifiedZero.charge, 0);
  assert.equal(verifiedZero.available, true);
  assert.deepEqual(verifiedZero.matches, []);
  assert.match(verifiedZero.text, /charge 0, untapped \(available\); no MV 0 creature in hand/u);

  // Environment 110: the bridge sends counters only when a permanent has some.
  assert.equal(aetherVialStatus(vial({ counters: undefined, tapped: false }), me).charge, 0);
  const missing = aetherVialStatus(vial({ counters: { charge: 'x' }, tapped: false }), me);
  assert.equal(missing.known, false);
  assert.equal(missing.charge, null);
  assert.match(missing.text, /charge counters unknown, untapped \(available\)/u);

  const tappedMatch = aetherVialStatus(vial({ counters: { charge: 3 }, tapped: true }), me);
  assert.equal(tappedMatch.known, true);
  assert.equal(tappedMatch.available, false);
  assert.equal(tappedMatch.matches.length, 1);
  assert.equal(tappedMatch.matches[0].name, 'Spell Queller');
  assert.match(tappedMatch.text, /charge 3, tapped \(unavailable now\); matching creatures in hand \(MV 3\): p16 Spell Queller/u);

  // Opponent's Vial never inspects hidden hand.
  const opp = { is_you: false, name: 'Mage', hand: me.hand };
  const oppVial = aetherVialStatus(vial({ counters: { charge: 3 }, tapped: false }), opp);
  assert.equal(oppVial.matches, null);
  assert.doesNotMatch(oppVial.text, /Spell Queller/u);
});

test('scheduler blocks infeasible Aether Vial task using structured criteria, not task prose', () => {
  const me = {
    is_you: true, name: 'Steve',
    battlefield: [vial({ counters: { charge: 1 }, tapped: false })],
    hand: [{ id: 'p16', name: 'Spell Queller', mana_cost: '{1}{W}{U}', power: 2, toughness: 3 }],
  };
  const choices = [{ id: 'p25', name: 'Aether Vial', action: 'activate', playable_abilities: ['{T}: You may put a creature card...'] }];
  const p = { board: [me], choices, response_type: 'select', message: 'Play spells and abilities', action_type: 'GAME_SELECT' };

  const structuredMismatch = {
    commander: true,
    entries: [{
      id: 'task5', type: 'task', status: 'active',
      versions: [{
        v: 1, text: 'Tap Vial',
        uses: { card: 'Aether Vial', id: 'p25', ability: '{T}' },
        criteria: [{ kind: 'control', name: 'Spell Queller', count: 1 }],
      }],
    }],
  };
  const sched1 = scheduleTasks(structuredMismatch, p);
  assert.equal(sched1.ready, 0);
  assert.equal(sched1.blocked, 1);
  assert.match(sched1.tasks[0].reason, /1 charge counter.*MV 3/u);

  // Spell Queller already on stack (not in hand) -> blocked with "not in your hand".
  const pNotInHand = { ...p, board: [{ ...me, hand: [] }] };
  const sched2 = scheduleTasks(structuredMismatch, pNotInHand);
  assert.equal(sched2.blocked, 1);
  assert.match(sched2.tasks[0].reason, /not in your hand/u);

  // Unreadable counter data -> never blocks as infeasible.
  const pUnknown = { ...p, board: [{ ...me, battlefield: [vial({ counters: { charge: 'x' } })] }] };
  const sched3 = scheduleTasks(structuredMismatch, pUnknown);
  assert.equal(sched3.ready, 1);

  // Prose-only task naming Spell Queller without structured criteria -> NOT parsed; checked only against hand MV 1.
  const proseOnly = {
    commander: true,
    entries: [{
      id: 'task6', type: 'task', status: 'active',
      versions: [{ v: 1, text: 'Tap Vial to put Spell Queller onto the battlefield.', uses: { card: 'Aether Vial', id: 'p25', ability: '{T}' }, criteria: [] }],
    }],
  };
  const pWithOneDrop = {
    ...p,
    board: [{ ...me, hand: [{ id: 'p12', name: 'Mausoleum Wanderer', mana_cost: '{U}', power: 1, toughness: 1 }] }],
  };
  assert.equal(scheduleTasks(proseOnly, pWithOneDrop).ready, 1);
});

test('reactive opportunity detection links holds to live opponent spells with explicit compatibility', () => {
  const ledger = {
    entries: [
      {
        id: 'policy2', type: 'policy', status: 'active',
        versions: [{ v: 1, kind: 'hold', text: 'Hold Spell Pierce for an impactful noncreature spell.', cards: [{ id: 'p67', name: 'Spell Pierce' }] }],
      },
      {
        id: 'policy3', type: 'policy', status: 'active',
        versions: [{ v: 1, kind: 'hold', text: 'Keep Mystery Trick held.', cards: [{ id: 'p99', name: 'Nonexistent Mystery Card' }] }],
      },
    ],
  };
  const me = { is_you: true, name: 'Steve' };
  const choices = [
    { id: 'p67', name: 'Spell Pierce', action: 'cast' },
    { id: 'p99', name: 'Nonexistent Mystery Card', action: 'cast' },
  ];

  // Opponent noncreature spell -> compatible opportunity detected.
  const opps = detectReactiveOpportunities({
    ledger,
    choices,
    p: { board: [me], stack: [{ name: 'Thraben Charm', owner: 'Mage' }] },
  });
  const pierceOpp = opps.find(o => o.policy_id === 'policy2');
  assert.ok(pierceOpp);
  assert.equal(pierceOpp.compatibility, 'compatible');
  assert.equal(pierceOpp.authority, 'informational_only');
  assert.equal(pierceOpp.status, 'opportunity_detected');

  // Unknown card -> compatibility is 'unknown', never guessed 'compatible'.
  const unkOpp = opps.find(o => o.policy_id === 'policy3');
  assert.ok(unkOpp);
  assert.equal(unkOpp.compatibility, 'unknown');

  const lines = reactiveOpportunityLines(opps);
  assert.match(lines[0], /does not override your hold/u);

  recordReactiveResponse(opps, { verb: 'mtg_choose', args: { choice: 'p67' } });
  assert.equal(pierceOpp.executor_response, 'cast');
  assert.equal(unkOpp.executor_response, 'other');
  recordReactiveResponse(opps, { verb: 'mtg_pass', args: {} });
  assert.equal(pierceOpp.executor_response, 'passed');

  // Opponent creature spell -> incompatible with Spell Pierce (excluded).
  const creatureOpps = detectReactiveOpportunities({
    ledger,
    choices: [{ id: 'p67', name: 'Spell Pierce', action: 'cast' }],
    p: { board: [me], stack: [{ name: 'Ragavan, Nimble Pilferer', owner: 'Mage' }] },
  });
  assert.equal(creatureOpps.length, 0);

  // Ability triggers and Steve's own spells are ignored.
  assert.equal(detectReactiveOpportunities({
    ledger,
    choices,
    p: { board: [me], stack: [{ name: 'Aether Vial', owner: 'Mage', ability_text: 'Put a charge counter on it.' }] },
  }).length, 0);
  assert.equal(detectReactiveOpportunities({
    ledger,
    choices,
    p: { board: [me], stack: [{ name: 'Thraben Charm', owner: 'Steve' }] },
  }).length, 0);

  assert.equal(stackTargetCompatibility({ name: 'Spell Queller' }, { name: 'Thraben Charm' }).status, 'compatible');
});
