import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger, applyOps, raiseContradictionFlag, raiseMissedWindowFlag, openFlags, renderLedger } from '../server/magic/plans.mjs';
import { assessPremise, assessLedgerPremises, assessExecutionOutcome } from '../server/magic/premise.mjs';
import { scheduleTasks, trackerLines, windowStatus } from '../server/magic/scheduler.mjs';

function ketramoseBoard({ hexproofMine = false } = {}) {
  return [
    {
      name: 'Steve',
      is_you: true,
      life: 16,
      hand: [
        {
          id: 'p27',
          name: 'Fatal Push',
          mana_cost: '{B}',
          rules: ['Destroy target creature if it has mana value 2 or less. Revolt — Destroy that creature if it has mana value 4 or less instead if a permanent left the battlefield under your control this turn.'],
        },
        {
          id: 'p99',
          name: 'Path to Exile',
          mana_cost: '{W}',
          rules: ['Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.'],
        },
        {
          id: 'p88',
          name: 'Rancor',
          mana_cost: '{G}',
          rules: ['Enchant target creature. Enchanted creature gets +2/+0 and has trample.'],
        },
      ],
      battlefield: [
        {
          id: 'p47',
          name: 'Six',
          rules: ['Reach'],
        },
        ...(hexproofMine ? [{
          id: 'p77',
          name: 'Slippery Bogle',
          rules: ['Hexproof'],
        }] : []),
      ],
    },
    {
      name: 'Mage',
      is_you: false,
      life: 18,
      hand: [],
      battlefield: [
        {
          id: 'p83',
          name: 'Ketramose, the New Dawn',
          power: '4',
          toughness: '4',
          rules: ['Menace', 'Lifelink', 'Indestructible', "{this} can't attack or block unless there are seven or more cards in exile."],
        },
      ],
    },
  ];
}

function seedBaseLedger(board) {
  const ledger = createLedger({ commander: true });
  const r = applyOps(ledger, [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Pressure with Six and contain Ketramose', why: 'Stabilize board' },
  ], { turn: 4, board, planning: 1 });
  assert.equal(r.rejected.length, 0);
  return r.ledger;
}

test('Ketramose P11 regression: Fatal Push intended to destroy indestructible Ketramose is contradicted and transaction rolls back atomically', () => {
  const board = ketramoseBoard();
  const base = seedBaseLedger(board);
  const countBefore = base.entries.length;

  const r = applyOps(base, [
    { op: 'abandon', id: 'strategy1', why: 'Pivot to removing Ketramose' },
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Remove Ketramose and stabilize', why: 'Remove their threat' },
    { op: 'establish', type: 'objective', for: 'strategy2', text: 'Control the board without Ketramose', criteria: [{ kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }], why: 'Ketramose is a 4/4 lifelink' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Trigger revolt and Fatal Push Ketramose', why: 'Revolt destroys MV 4' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Fatal Push on Ketramose', criteria: [{ kind: 'cast', name: 'Fatal Push' }, { kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }], why: 'Kill Ketramose' },
  ], { turn: 5, board, planning: 2 });

  assert.equal(r.rolled_back, true);
  assert.equal(r.applied.length, 0);
  assert.equal(r.ledger.entries.length, countBefore);
  assert.equal(r.ledger.entries.find(e => e.id === 'strategy1')?.status, 'active');

  const contradiction = r.rejected.find(x => x.admission === 'contradicted');
  assert.ok(contradiction);
  assert.equal(contradiction.premise_assessment.status, 'contradicted');
  assert.match(contradiction.premise_assessment.rule_ref, /702\.12b|indestructible/i);
  assert.match(contradiction.premise_assessment.board_evidence, /Ketramose.*Indestructible/i);
  assert.match(contradiction.premise_assessment.card_text, /Destroy target creature/i);
});

// Criteria here are stand-ins for the premise under test. Each is still in the future on this board, because an
// objective or task that is already true is refused (environment 52). Losing indestructible has no criterion kind,
// so Shadowspear on the battlefield stands in for task 1.
test('Counterexample 1: conditional plan removing indestructible first (Shadowspear) then destroying Ketramose is admitted', () => {
  const board = ketramoseBoard();
  const base = seedBaseLedger(board);
  const r = applyOps(base, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Remove Ketramose after stripping indestructible', criteria: [{ kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }], why: 'Need Shadowspear first' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Activate Shadowspear to make Ketramose lose indestructible, then Fatal Push it', why: 'Two-step removal' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Activate Shadowspear so Ketramose loses indestructible', criteria: [{ kind: 'control', player: 'you', name: 'Shadowspear', count: 1 }], why: 'Strip indestructible' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Fatal Push on Ketramose after it loses indestructible', after: ['task1'], criteria: [{ kind: 'cast', name: 'Fatal Push' }, { kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }], why: 'Now destroyable' },
  ], { turn: 5, board, planning: 2 });

  assert.equal(r.rejected.length, 0);
  assert.equal(r.rolled_back, undefined);
});

test('Counterexample 2: exiling an indestructible creature is not rejected on indestructible grounds', () => {
  const board = ketramoseBoard();
  const assessment = assessPremise({
    text: 'Cast Path to Exile on Ketramose',
    why: 'Exile bypasses indestructible',
    criteria: [{ kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }],
    uses: { action: 'cast', card: { id: 'p99', name: 'Path to Exile' } },
    board,
  });
  assert.equal(assessment.status, 'supported');
});

test('Counterexample 3: targeting your own creature with hexproof is not rejected on hexproof grounds', () => {
  const board = ketramoseBoard({ hexproofMine: true });
  const assessment = assessPremise({
    text: 'Cast Rancor targeting Slippery Bogle',
    why: 'Grow my hexproof attacker',
    uses: { action: 'cast', card: { id: 'p88', name: 'Rancor' } },
    board,
  });
  assert.notEqual(assessment.status, 'contradicted');
});

test('Counterexample 4: speculative strategy involving hidden information is admitted as unverified', () => {
  const board = ketramoseBoard();
  const base = seedBaseLedger(board);
  const r = applyOps(base, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Hold interaction for their unknown counterspell', criteria: [{ kind: 'life', player: 'opponent', max: 0 }], why: 'Speculative play around Force of Negation' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Bait countermagic before committing threats', why: 'Respect hidden hand' },
  ], { turn: 5, board, planning: 2 });

  assert.equal(r.rejected.length, 0);
  const planChange = r.applied.find(a => a.type === 'plan');
  assert.equal(planChange?.premise_assessment?.status, 'unverified');
});

test('Counterexample 5: spell disappears from stack without expected effect separates execution result from outcome discrepancy', () => {
  const board = ketramoseBoard();
  const ledger = {
    commander: true,
    revision: 1,
    nextFlag: 1,
    flags: [],
    entries: [
      { id: 'strategy1', type: 'strategy', status: 'active', versions: [{ v: 1, text: 'Contain board' }] },
      { id: 'objective1', type: 'objective', parent: 'strategy1', status: 'active', versions: [{ v: 1, text: 'Remove Ketramose', criteria: [{ kind: 'control', player: 'opponent', name: 'Ketramose, the New Dawn', max: 0 }] }] },
      { id: 'plan1', type: 'plan', parent: 'objective1', status: 'active', versions: [{ v: 1, text: 'Fatal Push Ketramose' }] },
      { id: 'task1', type: 'task', parent: 'plan1', status: 'active', versions: [{ v: 1, text: 'Cast Fatal Push on Ketramose', uses: { action: 'cast', card: { id: 'p27', name: 'Fatal Push' } } }] },
    ],
  };
  const attempt = {
    id: 'a1',
    task: 'task1',
    outcome: 'unknown',
    reason: 'left the stack; nothing recorded says whether it resolved',
  };

  const oa = assessExecutionOutcome({ attempt, ledger, board });
  assert.ok(oa);
  assert.equal(oa.execution_result, 'unknown');
  assert.equal(oa.expected_effect, 'Ketramose, the New Dawn removed');
  assert.match(oa.observed_state, /Ketramose, the New Dawn remains/);
  assert.equal(oa.premise_assessment, 'contradicted');
  assert.equal(oa.planner_review, 'requested');

  const contradictions = assessLedgerPremises(ledger, board);
  assert.ok(contradictions.some(c => c.entry.id === 'task1' && c.assessment.status === 'contradicted'));
});

test('Counterexample 6: repeated observation of an unchanged contradiction does not cause duplicate replanning flags', () => {
  const ledger = {
    commander: true,
    revision: 1,
    nextFlag: 1,
    flags: [],
    entries: [
      { id: 'plan1', type: 'plan', status: 'active', versions: [{ v: 1, text: 'Fatal Push Ketramose' }] },
    ],
  };

  const first = raiseContradictionFlag(ledger, {
    planId: 'plan1',
    entryId: 'task1',
    premise: 'Use Fatal Push to remove/destroy Ketramose, the New Dawn',
    reason: 'Ketramose has Indestructible',
    evidenceKey: 'p83:indestructible:Fatal Push',
    ruleRef: '702.12b',
    turn: 5,
    decision: 87,
  });
  const second = raiseContradictionFlag(ledger, {
    planId: 'plan1',
    entryId: 'task1',
    premise: 'Use Fatal Push to remove/destroy Ketramose, the New Dawn',
    reason: 'Ketramose has Indestructible',
    evidenceKey: 'p83:indestructible:Fatal Push',
    ruleRef: '702.12b',
    turn: 5,
    decision: 88,
  });

  assert.ok(first);
  assert.equal(second, null);
  assert.equal(openFlags(ledger).length, 1);
  assert.match(renderLedger(ledger), /Premise contradicted/);
});

test('Atomic task ordering: bundled multi-step prose task is rejected while atomic sequenced tasks with after and window are admitted', () => {
  const board = ketramoseBoard();
  const base = seedBaseLedger(board);
  const bundled = applyOps(base, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Win with Psychic Frog', criteria: [{ kind: 'life', player: 'opponent', max: 0 }], why: 'Close game' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Give Psychic Frog flying and attack', why: 'Evasion' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Activate Psychic Frog flying, then attack with it', criteria: [{ kind: 'life', player: 'opponent', max: 15 }], why: 'Bundled' },
  ], { turn: 14, board, planning: 2 });

  assert.ok(bundled.rejected.some(r => /atomic action/i.test(r.error)));

  const atomic = applyOps(base, [
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Win with Psychic Frog', criteria: [{ kind: 'life', player: 'opponent', max: 0 }], why: 'Close game' },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Give Psychic Frog flying before blockers, then attack', why: 'Evasion' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Activate Psychic Frog flying', window: 'before_blockers', criteria: [{ kind: 'life', player: 'opponent', max: 15 }], why: 'Grant evasion first' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Attack with Psychic Frog', after: ['task1'], window: 'combat', criteria: [{ kind: 'life', player: 'opponent', max: 15 }], why: 'Swing in combat' },
  ], { turn: 14, board, planning: 2 });

  assert.equal(atomic.rejected.length, 0);
  assert.equal(atomic.ledger.entries.find(e => e.id === 'task1')?.versions[0].window, 'before_blockers');
});

test('Explicit dependencies & missed-window detection: abandoned prerequisite keeps dependent blocked and closed window flags review', () => {
  const ledger = {
    commander: true,
    revision: 1,
    nextFlag: 1,
    flags: [],
    entries: [
      { id: 'plan1', type: 'plan', status: 'active', versions: [{ v: 1, text: 'Fly then attack' }] },
      { id: 'task1', type: 'task', parent: 'plan1', status: 'abandoned', versions: [{ v: 1, text: 'Give Frog flying', window: 'before_blockers' }] },
      { id: 'task2', type: 'task', parent: 'plan1', status: 'active', versions: [{ v: 1, text: 'Attack with Frog', after: ['task1'], window: 'before_blockers' }] },
    ],
  };

  const precombat = scheduleTasks(ledger, { context: 'T14 Precombat Main (Steve)', board: [{ is_you: true, battlefield: [] }], choices: [] });
  assert.equal(precombat.tasks[0].status, 'blocked');
  assert.match(precombat.tasks[0].reason, /prerequisite task1 did not complete \(abandoned\)/);

  const blockers = scheduleTasks(ledger, { context: 'T14 Combat/Declare Blockers (Steve)', board: [{ is_you: true, battlefield: [] }], choices: [] });
  assert.equal(blockers.tasks[0].status, 'missed_window');
  assert.ok(trackerLines(blockers, ledger).some(l => l.startsWith('⏰ missed window: task2')));

  const win = windowStatus('before_blockers', 'T14 Combat/Combat Damage (Steve)');
  assert.equal(win.closed, true);
  const f1 = raiseMissedWindowFlag(ledger, { planId: 'plan1', entryId: 'task2', window: 'before_blockers', phaseLabel: win.phase, turn: 14, decision: 275 });
  const f2 = raiseMissedWindowFlag(ledger, { planId: 'plan1', entryId: 'task2', window: 'before_blockers', phaseLabel: win.phase, turn: 14, decision: 276 });
  assert.ok(f1);
  assert.equal(f2, null);
  assert.match(renderLedger(ledger), /Missed window \(before_blockers\)/);
});

test('Psychic Frog D275 regression: granting flying post-blockers to bypass a declared blocker is contradicted, while next-combat flying is allowed', () => {
  const board = [
    { name: 'Steve', is_you: true, battlefield: [{ id: 'p22', name: 'Psychic Frog', rules: ['Exile three cards from your graveyard: {this} gains flying until end of turn.'] }] },
    { name: 'Mage', is_you: false, battlefield: [{ id: 'p80', name: 'Tide Shaper' }] },
  ];

  const bad = assessPremise({
    text: 'Activate Psychic Frog flying',
    why: "Granting flying lets the blocked Frog deal lethal damage over Mage's blocker.",
    uses: { card: 'Psychic Frog', ability: 'Exile three cards' },
    board,
    context: 'T14 Combat/Combat Damage (Steve)',
  });
  assert.equal(bad.status, 'contradicted');
  assert.match(bad.rule_ref, /509\.1b/);

  const ok = assessPremise({
    text: 'Activate Psychic Frog flying',
    why: 'Give Psychic Frog flying so it can evade the blocker next combat.',
    uses: { card: 'Psychic Frog', ability: 'Exile three cards' },
    board,
    context: 'T14 Combat/Combat Damage (Steve)',
  });
  assert.notEqual(ok.status, 'contradicted');
});
