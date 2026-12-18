import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOps, createLedger, renderLedger } from '../server/magic/plans.mjs';
import { abilityMatches, scheduleTasks, trackerLines } from '../server/magic/scheduler.mjs';
import {
  attemptLines, attemptMetrics, createAttempts, followUp, inProgress, observeAttempts, startAttempt, usedThisTurn,
} from '../server/magic/attempts.mjs';

// Environment 34, Brad's acceptance criteria (2026-12-18): exact ability, the exact copy, multi-step execution, grounded
// reasons, live readiness, attempt identity, concurrency, verified outcomes, divergence, lifecycle, authority.
const GRIST = 'Grist, the Hunger Tide';
const grist = (id = 'p23') => ({ id, name: GRIST, loyalty: 4 });
const board = (battlefield) => [{ is_you: true, name: 'Steve', hand: [], battlefield }, { name: 'Mage', battlefield: [{ id: 'p70', name: 'Tamiyo, Seasoned Scholar' }] }];
const gristChoice = (id, abilities) => ({ id, name: GRIST, action: 'activate', playable_abilities: abilities });
const PLUS = '+1: Create a 1/1 black and green Insect creature token, then mill a card. If an Insect card was mill...';
const MINUS = '-2: You may sacrifice a creature. When you do, destroy target creature or planeswalker.';

function ledgerWith(ops, battlefield = [grist()]) {
  const r = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Grind' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'No Tamiyo', criteria: [{ kind: 'control', player: 'opponent', name: 'Tamiyo, Seasoned Scholar', max: 0 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Grist answers Tamiyo' },
    ...ops,
  ], { turn: 8, board: board(battlefield) });
  return r;
}
const minusTask = { op: 'establish', type: 'task', for: 'plan1', text: 'Grist -2 on Tamiyo', uses: { card: GRIST, id: 'p23', ability: '-2' },
  criteria: [{ kind: 'control', player: 'opponent', name: 'Tamiyo, Seasoned Scholar', max: 0 }] };

test('env 34 contract: a task names the exact ability it uses, pinned to a copy he controls', () => {
  const ok = ledgerWith([minusTask, { ...minusTask, text: 'Grist +1 for a blocker', uses: { card: GRIST, id: 'p23', ability: '+1' } }]);
  assert.deepEqual(ok.rejected, []);
  const tasks = ok.ledger.entries.filter(e => e.type === 'task');
  assert.equal(tasks.length, 2, '+1 and -2 toward one outcome are different tasks, not duplicates');
  assert.deepEqual(tasks[0].versions[0].uses, { card: GRIST, id: 'p23', ability: '-2' });
  assert.match(renderLedger(ok.ledger), /task1 for plan1: Grist -2 on Tamiyo .*\| uses Grist, the Hunger Tide \(p23\): -2/u);
  const bad = ledgerWith([{ ...minusTask, uses: { card: GRIST, id: 'p99', ability: '-2' } }, { ...minusTask, text: 'x', uses: { card: 'Wrenn and Six', id: 'p23', ability: '-1' } },
    { ...minusTask, text: 'y', uses: { card: GRIST } }]);
  assert.equal(bad.rejected.length, 3);
  assert.match(bad.rejected.map(r => r.error).join('\n'), /p99 is not a permanent you control[\s\S]*p23 is Grist, the Hunger Tide, not Wrenn and Six[\s\S]*Task "uses" is/u);
});

test('env 34 readiness: the exact ability on the exact copy, re-read at every decision, with grounded reasons', () => {
  assert.equal(abilityMatches('-1: Wrenn deals 1 damage', '-1'), true);
  assert.equal(abilityMatches('-10: something', '-1'), false, '-1 is not -10');
  assert.equal(abilityMatches('Equip {2}', 'Equip'), true);
  assert.equal(abilityMatches('{1}: Permanents your opponents control lose hexpr...', '{1}: Permanents your opponents control lose hexproof'), true);
  const { ledger } = ledgerWith([minusTask]);
  const at = (choices, battlefield = [grist()], opts) => scheduleTasks(ledger, { choices, board: board(battlefield) }, opts).tasks[0];
  // Grist being activatable is not Grist's -2 being available.
  assert.deepEqual([at([gristChoice('p23', [PLUS])]).status, at([gristChoice('p23', [PLUS])]).reason], ['blocked', "Grist, the Hunger Tide (p23)'s -2 isn't offered now"]);
  assert.deepEqual(at([gristChoice('p23', [PLUS, MINUS])]).choices, ['p23']);
  // Live: the next decision offers it again, or not at all.
  assert.equal(at([]).status, 'blocked');
  assert.equal(at([], []).reason, 'Grist, the Hunger Tide (p23) is not on your battlefield now');
  assert.match(at([gristChoice('p23', [])]).reason, /didn't say which abilities/u);
  // Grounded: "you used it" only when the record shows it.
  assert.equal(at([], [grist()], { usedAt: () => 140 }).reason, "Grist, the Hunger Tide (p23)'s -2 isn't offered now (you used it at #140 this turn)");
  // The exact copy: pinned to p23, a second Grist is never offered for it; unpinned, both are named and marked unbound.
  const two = [grist('p23'), grist('p60')];
  assert.deepEqual(at([gristChoice('p23', [PLUS]), gristChoice('p60', [PLUS, MINUS])], two).status, 'blocked');
  const loose = ledgerWith([{ ...minusTask, uses: { card: GRIST, ability: '-2' } }], two).ledger;
  const t = scheduleTasks(loose, { choices: [gristChoice('p23', [MINUS]), gristChoice('p60', [MINUS])], board: board(two) }).tasks[0];
  assert.deepEqual([t.choices, t.unbound], [['p23', 'p60'], true]);
  assert.match(trackerLines({ tasks: [t] }, loose).join('\n'), /▶ ready: task1 Grist -2 on Tamiyo \[Grist, the Hunger Tide: -2\] → "p23" or "p60" \(no ID given, so either copy\)/u);
});

test('env 34 attempts: identity, follow-ups, divergence, results that are never inferred, concurrency, lifecycle', () => {
  const { ledger } = ledgerWith([minusTask]);
  const task = ledger.entries.find(e => e.id === 'task1');
  const s = createAttempts();
  const priority = (stack = [], choices = [gristChoice('p23', [PLUS, MINUS])]) => ({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', choices, stack, board: board([grist()]) });
  let log = 'Steve played Swamp';

  // Start, then the ability question picks +1 although the task intended -2: a divergence, not credited.
  const a = startAttempt(s, { task, choice: 'p23', p: priority(), n: 139, turn: 8, by: 'steve', logOffset: log.length });
  assert.equal(a.id, 'x1');
  assert.deepEqual(inProgress(s).get('task1').id, 'x1');
  followUp(s, { n: 140, p: { action_type: 'GAME_CHOOSE_ABILITY', message: `Choose spell or ability to play: ${GRIST}`,
    choices: [{ index: 0, description: PLUS }, { index: 1, description: MINUS }] }, choice: '0' });
  assert.deepEqual(a.divergence, { at: 140, kind: 'ability', intended: '-2', chose: PLUS.slice(0, 80) });
  assert.equal(a.credited, false);
  assert.equal(inProgress(s).has('task1'), false, 'a diverged chain no longer counts as progress on the task');
  assert.match(attemptLines(s).join('\n'), /⚠ attempt x1 diverged at #140: task1 intended -2, you chose \+1/u);

  // Back at priority: logged and on the stack. Then it leaves the stack while a counter is logged: still unknown.
  log += `Steve activated ${GRIST}'s ability`;
  assert.deepEqual(observeAttempts(s, { p: priority([{ owner: 'Steve', name: GRIST }]), logText: log, ledger, n: 141, priority: true }), []);
  assert.equal(a.phase, 'on_stack');
  log += 'Mage cast CounterspellA spell was countered';
  const [closed] = observeAttempts(s, { p: priority([]), logText: log, ledger, n: 143, priority: true });
  assert.deepEqual([closed.id, closed.result], ['x1', 'unknown']);
  assert.match(closed.notes.at(-1), /"A spell was countered" was logged meanwhile, but the log does not say which/u);
  assert.equal(usedThisTurn(s, 8)({ card: GRIST, id: 'p23', ability: '+1' }), 139, 'the ability he actually used, from the record');
  assert.equal(usedThisTurn(s, 8)({ card: GRIST, id: 'p23', ability: '-2' }), null, 'never a guess about -2');

  // A retry is a new attempt. A cancel: nothing logged, nothing stacked.
  const b = startAttempt(s, { task, choice: 'p23', p: priority(), n: 150, turn: 8, by: 'steve', logOffset: log.length });
  assert.equal(b.id, 'x2');
  followUp(s, { n: 151, p: { action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose', choices: [{ index: 0, description: MINUS }, { index: 1, description: 'Cancel' }] }, choice: '1' });
  observeAttempts(s, { p: priority(), logText: log, ledger, n: 152, priority: true });
  assert.equal(b.result, 'canceled');

  // Two at once with identical stack entries: neither is known gone until both are; a newer never overwrites the older.
  const c = startAttempt(s, { task, choice: 'p23', p: priority(), n: 160, turn: 9, by: 'steve', logOffset: log.length });
  log += `Steve activated ${GRIST}'s ability`;
  observeAttempts(s, { p: priority([{ owner: 'Steve', name: GRIST }]), logText: log, ledger, n: 161, priority: true });
  const d = startAttempt(s, { task, choice: 'p23', p: priority([{ owner: 'Steve', name: GRIST }]), n: 162, turn: 9, by: 'steve', logOffset: log.length });
  log += `Steve activated ${GRIST}'s ability`;
  observeAttempts(s, { p: priority([{ owner: 'Steve', name: GRIST }, { owner: 'Steve', name: GRIST }]), logText: log, ledger, n: 163, priority: true });
  assert.deepEqual([c.phase, d.phase, c.ambiguous, d.ambiguous], ['on_stack', 'on_stack', true, true]);
  observeAttempts(s, { p: priority([{ owner: 'Steve', name: GRIST }]), logText: log, ledger, n: 164, priority: true });
  assert.deepEqual([c.result, d.result], [null, null], 'one left, but which one is not known');

  // Lifecycle: the task is abandoned while they are open; their history stays and is still followed.
  const abandoned = applyOps(ledger, [{ op: 'abandon', id: 'task1', why: 'Tamiyo left' }], { turn: 9, board: board([grist()]) }).ledger;
  observeAttempts(s, { p: priority([{ owner: 'Steve', name: GRIST }]), logText: log, ledger: abandoned, n: 165, priority: true });
  assert.deepEqual(c.parent_closed, { status: 'abandoned', at: 165 });
  // The effect is observed only through the task's own evidence.
  const done = structuredClone(ledger);
  Object.assign(done.entries.find(e => e.id === 'task1'), { status: 'completed', ending: { verification: 'confirmed', decision: 166 } });
  const last = observeAttempts(s, { p: priority([]), logText: log, ledger: done, n: 166, priority: true });
  assert.deepEqual(last.map(x => [x.id, x.result]), [['x3', 'effect_observed'], ['x4', 'effect_observed']]);
  assert.deepEqual(attemptMetrics(s), { attempts: 4, attempt_results: { unknown: 1, canceled: 1, effect_observed: 2 }, divergences: 1, ambiguous: 2, parent_closed_while_open: 2 });
});

test('env 34 authority: an attempt in progress grants nothing; the task stops offering an option while it runs', () => {
  const { ledger } = ledgerWith([minusTask]);
  const s = createAttempts();
  startAttempt(s, { task: ledger.entries.find(e => e.id === 'task1'), choice: 'p23', p: { choices: [gristChoice('p23', [MINUS])], board: board([grist()]) }, n: 10, turn: 8, by: 'steve', logOffset: 0 });
  const t = scheduleTasks(ledger, { choices: [gristChoice('p23', [MINUS])], board: board([grist()]) }, { inProgress: inProgress(s) }).tasks[0];
  assert.deepEqual([t.status, t.attempt, t.choices], ['in_progress', 'x1', undefined]);
  assert.match(trackerLines({ tasks: [t] }, ledger).join('\n'), /⏳ in progress: task1 Grist -2 on Tamiyo — attempt x1 started at #10: finish its choices/u);
  for (const a of s.list) assert.equal(['authorized', 'allow', 'permission', 'move'].some(k => k in a), false, 'bookkeeping only');
});
