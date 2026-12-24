// Environment 46 (2026-12-18), from game 2026-12-18_19-40-40 (Jund over Dredge): zone_count criteria, the
// alternative-cost question's payable note and its telemetry, removal guidance, and the zone-word advisory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, observeCommander, zoneCount, criteriaAdvisories } from '../server/magic/plans.mjs';
import { altCostCheck, renderDecision } from '../server/magic/decide.mjs';
import { altCostPick, altCostResult } from '../server/magic/play.mjs';

const card = (id, name, extra = {}) => ({ id, name, ...extra });
const goyf = card('p12', 'Nethergoyf', { power: 4, toughness: 5 });
function board({ theirGrave = [], myGrave = [], theirExile = [], omitTheirGrave = false, myBattlefield = [goyf] } = {}) {
  return [
    { name: 'Steve', is_you: true, life: 15, hand: [], battlefield: myBattlefield, graveyard: myGrave, exile: [] },
    { name: 'Mage', life: 9, hand_size: 5, battlefield: [card('m3', 'Exhibition Tidecaller', { power: 0, toughness: 2 })],
      ...(omitTheirGrave ? {} : { graveyard: theirGrave }), exile: theirExile },
  ];
}
const withStrategy = (b) => applyOps(createLedger({ commander: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Starve Dredge of its graveyard', why: 'Their engine is the graveyard.' }], { turn: 1, board: b }).ledger;
const objective = (criteria, text = 'Their graveyard stays empty') => ({ op: 'establish', type: 'objective', id: 'yard', for: 'strategy1', text, criteria });
const plan = { op: 'establish', type: 'plan', for: 'yard', text: 'Crack Nihil Spellbomb on their graveyard' };
// An objective that is already true is refused (environment 52), so these start with cards in their graveyard.
const stocked = () => board({ theirGrave: [card('m8', 'Stinkweed Imp')] });

test('a zone_count criterion is accepted with player, zone and one threshold', () => {
  const b = stocked();
  let ledger = withStrategy(b);
  const r = applyOps(ledger, [objective([{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0 }]), plan], { turn: 2, board: b });
  ledger = r.ledger;
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  const obj = ledger.entries.find(e => e.type === 'objective');
  assert.deepEqual(obj.versions[0].criteria, [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0 }]);
});

test('zone_count refuses a missing player, hidden or unknown zones, both bounds, no bound and bad ranges', () => {
  const b = board();
  const cases = [
    [{ kind: 'zone_count', zone: 'graveyard', max: 0 }, /"player" is required/u],
    // Environment 89: a hand is counted by size; its cards stay hidden.
    [{ kind: 'zone_count', player: 'opponent', zone: 'hand', name: 'Path to Exile', max: 0 }, /counted by size only: its cards are hidden/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'library', min: 1 }, /its cards are hidden/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'battlefield', max: 0 }, /not a zone the board shows/u],
    [{ kind: 'zone_count', player: 'opponent', max: 0 }, /"zone" is required/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 2, min: 1 }, /not both/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard' }, /needs "max" or "min"/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', min: 0 }, /out of range/u],
    [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0, type: 'creature' }, /"type" is not read on a zone_count criterion/u],
  ];
  for (const [criterion, error] of cases) {
    let ledger = withStrategy(b);
    const r = applyOps(ledger, [objective([criterion])], { turn: 2, board: b });
  ledger = r.ledger;
    assert.match(r.rejected[0]?.error ?? '', error, JSON.stringify(criterion));
  }
});

test('zone counts are checked on the visible board, with name filters and threshold edges', () => {
  const grave = [card('m1', 'Arclight Phoenix'), card('m2', 'Life from the Loam'), card('m4', 'Arclight Phoenix')];
  assert.deepEqual(zoneCount({ player: 'opponent', zone: 'graveyard' }, board({ theirGrave: grave })).count, 3);
  assert.deepEqual(zoneCount({ player: 'opponent', zone: 'graveyard', name: 'Arclight Phoenix' }, board({ theirGrave: grave })).count, 2);
  assert.equal(zoneCount({ player: 'opponent', zone: 'graveyard' }, board({ omitTheirGrave: true })), null);

  let ledger = withStrategy(board());
  ledger = applyOps(ledger, [objective([{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 1 }]), plan], { turn: 2, board: board({ theirGrave: grave }) }).ledger;
  const obj = () => ledger.entries.find(e => e.type === 'objective');
  observeCommander(ledger, { board: board({ theirGrave: grave }), turn: 2, decision: 10 });
  assert.equal(obj().status, 'active', 'three cards is over max 1');
  observeCommander(ledger, { board: board({ theirGrave: grave.slice(0, 1) }), turn: 3, decision: 20 });
  assert.equal(obj().status, 'completed', 'one card meets max 1 exactly');
  const ev = obj().ending.evidence[0];
  assert.equal(ev.source, 'visible_board');
  assert.equal(ev.count, 1);
  assert.equal(ev.zone, 'graveyard');
  assert.equal(ev.player, 'opponent');
});

test('a zone missing from the observation never completes a criterion', () => {
  let ledger = withStrategy(stocked());
  ledger = applyOps(ledger, [objective([{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0 }]), plan], { turn: 2, board: stocked() }).ledger;
  assert.equal(ledger.entries.find(e => e.type === 'objective')?.status, 'active');
  observeCommander(ledger, { board: board({ omitTheirGrave: true }), turn: 2, decision: 5 });
  assert.equal(ledger.entries.find(e => e.type === 'objective').status, 'active');
});

test('completion is kept: a graveyard that refills does not reopen a completed objective', () => {
  let ledger = withStrategy(stocked());
  ledger = applyOps(ledger, [objective([{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0 }]), plan], { turn: 2, board: stocked() }).ledger;
  observeCommander(ledger, { board: board(), turn: 4, decision: 30 });
  const obj = ledger.entries.find(e => e.type === 'objective');
  assert.equal(obj.status, 'completed');
  observeCommander(ledger, { board: board({ theirGrave: [card('m9', 'Creeping Chill')] }), turn: 5, decision: 40 });
  assert.equal(obj.status, 'completed');
  assert.equal(obj.ending.evidence[0].count, 0);
});

// Environment 89: only the opponent has it and "max" is 0, so it can only mean theirs; before, it was refused.
test('removal written without "player" is read as the opponent\'s, and says so', () => {
  const b = board();
  let ledger = withStrategy(b);
  const r = applyOps(ledger, [objective([{ kind: 'control', name: 'Exhibition Tidecaller', max: 0 }], 'Remove their early threats')], { turn: 2, board: b });
  ledger = r.ledger;
  assert.deepEqual(r.rejected, []);
  const rule = ledger.entries.find(e => e.type === 'objective').versions[0].criteria[0];
  assert.deepEqual([rule.player, rule.max], ['opponent', 0]);
  assert.match(rule.normalized, /player read as opponent/u);
  let ok = withStrategy(b);
  const r2 = applyOps(ok, [objective([{ kind: 'control', name: 'Exhibition Tidecaller', max: 0, player: 'opponent' }], 'Remove their early threats'), plan], { turn: 2, board: b });
  ok = r2.ledger;
  assert.equal(r2.rejected.length, 0, JSON.stringify(r2.rejected));
});

test('an objective naming a zone with no zone criterion gets an advisory, and nothing else changes', () => {
  assert.deepEqual(criteriaAdvisories('objective', 'Limit opponent\'s graveyard access', [{ kind: 'control', name: 'Nethergoyf', count: 1 }]),
    ['the text names a graveyard, but no criterion counts a zone: completion will be judged on control only']);
  assert.deepEqual(criteriaAdvisories('objective', 'Empty their yard', [{ kind: 'zone_count', player: 'opponent', zone: 'graveyard', max: 0 }]), []);
  assert.deepEqual(criteriaAdvisories('plan', 'Exile their graveyard', []), []);
  // Established before Nethergoyf lands, since an objective already true is refused (environment 52).
  const before = board({ myBattlefield: [] });
  const b = board();
  let ledger = withStrategy(before);
  const r = applyOps(ledger, [objective([{ kind: 'control', name: 'Nethergoyf', count: 1 }], 'Limit opponent\'s graveyard access'), plan], { turn: 3, board: before });
  ledger = r.ledger;
  assert.equal(r.rejected.length, 0);
  const obj = ledger.entries.find(e => e.type === 'objective');
  assert.equal(obj.versions[0].advisories.length, 1);
  observeCommander(ledger, { board: b, turn: 3, decision: 9 });
  assert.equal(obj.status, 'completed', 'the advisory never overrides verification');
});

// As XMage sent it at decision 23 of 2026-12-18_19-40-40.
const crypt = { tapped: false, name: 'Blood Crypt', rules: ['As {this} enters, you may pay 2 life. If you don\'t, it enters tapped.', '{T}: Add {B}.', '{T}: Add {R}.'], id: 'p23', card_types: ['Land'] };
function altQuestion(lands = [crypt]) {
  return {
    action_type: 'GAME_CHOOSE_CHOICE', message: 'You may choose an alternative cost', response_type: 'choice',
    choices: [{ index: 0, description: 'Cast with Dash alternative cost: {1}{R} (source: Ragavan, Nimble Pilferer)' }, { index: 1, description: 'Cast with no alternative cost: {R}' }],
    board: [{ name: 'Steve', is_you: true, life: 20, hand: [], battlefield: lands, graveyard: [], exile: [] }, { name: 'Mage', life: 20, battlefield: [] }],
  };
}

test('the alternative-cost question says which cost his lands pay', () => {
  const text = renderDecision(altQuestion(), { feasibility: true });
  assert.match(text, /Cast with Dash alternative cost: \{1\}\{R\} — not payable from your untapped lands \(they make 1; missing more mana\) \(source: Ragavan, Nimble Pilferer\) -> "0"/u);
  assert.match(text, /Cast with no alternative cost: \{R\} — payable from your untapped lands -> "1"/u);
  assert.equal(altCostCheck({ description: 'Cast with Overload alternative cost: {X}{R}{R}' }, [crypt]).state, 'unchecked');
});

test('the pick and what XMage did with it are recorded, with what a cancel cost', () => {
  const p = altQuestion();
  const pick = altCostPick(p, '0', { n: 23, spell: 'Ragavan, Nimble Pilferer', logOffset: 5 });
  assert.equal(pick.label, 'not_payable');
  assert.equal(pick.spell, 'Ragavan, Nimble Pilferer');
  const back = { ...p, action_type: 'GAME_SELECT', board: [{ ...p.board[0], hand: [card('p9', 'Ragavan, Nimble Pilferer')] }, p.board[1]] };
  const cancelled = altCostResult(pick, back, 'xxxxx[System] Spell cancelled — not enough mana to complete payment.');
  assert.equal(cancelled.outcome, 'cancelled');
  assert.equal(cancelled.discrepancy, false);
  assert.deepEqual(cancelled.cost_of_cancel, { lands_tapped: [], back_in_hand: true });
  const accepted = altCostResult(pick, back, 'xxxxxSteve cast Ragavan, Nimble Pilferer');
  assert.equal(accepted.outcome, 'accepted');
  assert.equal(accepted.discrepancy, true, 'labelled not payable, yet XMage accepted it');
  assert.equal(altCostResult(pick, back, 'xxxxx').outcome, 'unknown');
  assert.equal(altCostPick(p, 'no', { n: 1 }), null);
});
