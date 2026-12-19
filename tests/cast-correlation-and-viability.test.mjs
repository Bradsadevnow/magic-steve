import test from 'node:test';
import assert from 'node:assert/strict';
import { observeCommander } from '../server/magic/plans.mjs';
import { clearViabilityReview, createViabilityLatch, evaluatePlanHealth, updatePlanHealth } from '../server/magic/scheduler.mjs';
import { commanderPlanningTrigger } from '../server/magic/play.mjs';

function makeLedger(taskCriteria, extraEntries = []) {
  return {
    commander: true,
    revision: 1,
    entries: [
      { id: 'strategy1', type: 'strategy', status: 'active', history: [], versions: [{ v: 1, text: 'Win with evasive Spirits.' }] },
      {
        id: 'objective5', type: 'objective', parent: 'strategy1', status: 'active', history: [],
        versions: [{ v: 1, text: 'Keep Ajani off the board.', criteria: [{ kind: 'control', player: 'opponent', name: 'Ajani, Nacatl Avenger', max: 0 }] }],
      },
      { id: 'plan6', type: 'plan', parent: 'objective5', status: 'active', history: [], versions: [{ v: 1, text: 'Bounce Ajani with Petty Theft.' }] },
      {
        id: 'task9', type: 'task', parent: 'plan6', status: 'active', history: [],
        versions: [{ v: 1, text: 'Cast Brazen Borrower\'s Petty Theft targeting Ajani.', criteria: taskCriteria }],
      },
      ...extraEntries,
    ],
  };
}

test('replay of 2026-12-19_00-31-14: #112 Brazen Borrower does NOT complete Petty Theft; #122-123 correlated cast DOES; #130 Ajani returning does not erase history', () => {
  const criteria = [{ kind: 'cast', name: 'Brazen Borrower', spell: 'Petty Theft', target: { id: 'p113', name: 'Ajani, Nacatl Avenger' } }];
  const ledger = makeLedger(criteria);
  const ajaniOnBoard = [{ name: 'Steve', is_you: true, life: 5, hand: [], battlefield: [] },
    { name: 'Mage', is_you: false, life: 15, battlefield: [{ id: 'p113', name: 'Ajani, Nacatl Avenger' }] }];

  // #112: Cast creature half (Brazen Borrower) — must NOT complete Petty Theft task.
  const at112 = observeCommander(ledger, {
    board: ajaniOnBoard,
    history: '- Steve cast Brazen Borrower',
    turn: 7, decision: 112,
    castEvents: [{ action_id: 'cast_111', decision: 111, card_id: 'p11', card_name: 'Brazen Borrower', spell_name: 'Brazen Borrower', targets: [] }],
  });
  assert.equal(at112.length, 0);
  assert.equal(ledger.entries.find(e => e.id === 'task9').status, 'active');

  // Unrelated cross-event trap: Petty Theft targeting SOMETHING ELSE + another event naming Ajani must NOT complete.
  const wrongTarget = observeCommander(ledger, {
    board: ajaniOnBoard,
    history: '- Steve cast Petty Theft',
    turn: 7, decision: 120,
    castEvents: [
      { action_id: 'cast_a', decision: 119, card_id: 'p30', card_name: 'Brazen Borrower', spell_name: 'Petty Theft', targets: [{ id: 'p99', name: 'Ocelot Pride' }] },
      { action_id: 'cast_b', decision: 120, card_id: 'p40', card_name: 'Other Spell', spell_name: 'Other Spell', targets: [{ id: 'p113', name: 'Ajani, Nacatl Avenger' }] },
    ],
  });
  assert.equal(wrongTarget.length, 0);
  assert.equal(ledger.entries.find(e => e.id === 'task9').status, 'active');

  // Mid-cast before target arrives: must wait (NOT complete prematurely).
  const beforeTarget = observeCommander(ledger, {
    board: ajaniOnBoard,
    history: '- Steve cast Petty Theft',
    turn: 7, decision: 122,
    castEvents: [{ action_id: 'cast_121', decision: 121, card_id: 'p30', card_name: 'Brazen Borrower', spell_name: 'Petty Theft', targets: [] }],
  });
  assert.equal(beforeTarget.length, 0);
  assert.equal(ledger.entries.find(e => e.id === 'task9').status, 'active');

  // #123: Target arrives on the exact same cast event (cast_121) -> task9 completes with correlated evidence.
  const at123 = observeCommander(ledger, {
    board: [{ name: 'Steve', is_you: true, life: 5, hand: [], battlefield: [{ id: 'p11', name: 'Brazen Borrower' }] },
      { name: 'Mage', is_you: false, life: 15, battlefield: [] }],
    history: '- Steve cast Petty Theft',
    turn: 7, decision: 123,
    castEvents: [{ action_id: 'cast_121', decision: 121, card_id: 'p30', card_name: 'Brazen Borrower', spell_name: 'Petty Theft', targets: [{ id: 'p113', name: 'Ajani, Nacatl Avenger' }] }],
  });
  assert.ok(at123.some(e => e.id === 'task9' && e.status === 'completed'));
  assert.ok(at123.some(e => e.id === 'objective5' && e.status === 'completed'));
  const task9 = ledger.entries.find(e => e.id === 'task9');
  assert.equal(task9.ending.evidence[0].source, 'correlated_cast');
  assert.equal(task9.ending.evidence[0].action_id, 'cast_121');

  // #130: Ajani is recast -> historical task9 completion is NOT erased or reopened.
  observeCommander(ledger, {
    board: ajaniOnBoard,
    history: '- Mage cast Ajani, Nacatl Pariah',
    turn: 7, decision: 130,
  });
  assert.equal(ledger.entries.find(e => e.id === 'task9').status, 'completed');
});

test('plan health distinguishes viable, blocked, unverified, invalidated, and respects alt-cast graveyard paths', () => {
  const criteria = [{ kind: 'cast', name: 'Brazen Borrower', instance: 'p11', spell: 'Petty Theft' }];
  const ledger = makeLedger(criteria);

  // In hand, not offered -> blocked (temporarily unusable), NOT invalidated.
  const inHand = {
    choices: [],
    board: [{ name: 'Steve', is_you: true, hand: [{ id: 'p11', name: 'Brazen Borrower' }], battlefield: [], graveyard: [] }],
  };
  assert.equal(evaluatePlanHealth(ledger, inHand)[0].health, 'blocked');

  // Offered as a cast choice -> viable.
  const offered = {
    choices: [{ id: 'p11', name: 'Brazen Borrower', action: 'cast' }],
    board: inHand.board,
  };
  assert.equal(evaluatePlanHealth(ledger, offered)[0].health, 'viable');

  // Already on the battlefield with no cast path -> invalidated (and strategy stays active!).
  const onBoard = {
    choices: [],
    board: [{ name: 'Steve', is_you: true, hand: [], battlefield: [{ id: 'p11', name: 'Brazen Borrower' }], graveyard: [] }],
  };
  const inv = evaluatePlanHealth(ledger, onBoard);
  assert.equal(inv[0].health, 'invalidated');
  assert.equal(ledger.entries.find(e => e.id === 'strategy1').status, 'active');

  // Graveyard card WITH flashback -> blocked (still has an execution path!), NOT invalidated.
  const fbLedger = makeLedger([{ kind: 'cast', name: 'Lava Dart' }]);
  const inGyWithFb = {
    choices: [],
    board: [{ name: 'Steve', is_you: true, hand: [], battlefield: [], graveyard: [{ id: 'p9', name: 'Lava Dart' }] }],
  };
  assert.equal(evaluatePlanHealth(fbLedger, inGyWithFb)[0].health, 'blocked');
});

test('viability review latch persists across deferrals, deduplicates repeats, clears on review, and re-latches on new invalidation', () => {
  const latch = createViabilityLatch();
  const inv = [{ plan_id: 'plan6', health: 'invalidated', reason_key: 'on_battlefield:p11', reason: 'Already on battlefield', evidence: [] }];

  const first = updatePlanHealth(latch, inv, { decision: 125 });
  assert.equal(first.transitions.length, 1);
  assert.equal(first.pending_review.plan_id, 'plan6');

  // Repeated observation of same invalidation does NOT duplicate or add a transition.
  const repeat = updatePlanHealth(latch, inv, { decision: 126 });
  assert.equal(repeat.transitions.length, 0);
  assert.equal(repeat.pending_review.latched_at_decision, 125);

  // Trigger sees the latched review once eligible.
  const trig = commanderPlanningTrigger(
    { context: 'T7 Precombat Main (Steve)', message: 'Play spells and abilities', action_type: 'GAME_SELECT', board: [{ is_you: true, hand: [] }] },
    { ready: true, lastReview: 7, viabilityReview: latch.pending },
  );
  assert.equal(trig.status, 'triggered');
  assert.equal(trig.reason, 'plan_invalidated');

  // Clearing after review clears pending; same old invalidation stays deduplicated.
  clearViabilityReview(latch);
  assert.equal(latch.pending, null);
  assert.equal(updatePlanHealth(latch, inv, { decision: 128 }).pending_review, null);

  // Genuinely new invalidation (new reason_key) latches a fresh review.
  const inv2 = [{ plan_id: 'plan6', health: 'invalidated', reason_key: 'hand_empty_no_path:p30', reason: 'Hand empty', evidence: [] }];
  assert.equal(updatePlanHealth(latch, inv2, { decision: 130 }).pending_review.reason_key, 'hand_empty_no_path:p30');
});
