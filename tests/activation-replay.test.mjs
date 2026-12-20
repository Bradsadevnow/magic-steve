import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActivationTransactions } from '../server/magic/activation-transactions.mjs';

// A recorded turn: Steve activated Groundskeeper four times at the same Swamp (p39) while the first was still on the stack.
// The replay feeds XMage's recorded positions and Steve's recorded picks to the journal. No model runs, so the verdicts
// cannot depend on which model made the picks; only on the positions and the move each pick names.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'groundskeeper-duplicate-turn.json'), 'utf8'));
const at = n => {
  const position = fixture.positions.find(p => p.n === n);
  assert.ok(position, `decision ${n} is in the fixture`);
  return structuredClone(position);
};
const move = choice => ({ verb: 'mtg_choose', args: { choice } });
const swamp = 'p39';

// Models name a choice differently: Gemma here sent the card id; others send the list index.
function spell(p, id, style) {
  if (style === 'id') return id;
  const choice = p.choices.find(c => c.id === id);
  assert.ok(choice, `decision ${p.n} offers ${id}`);
  return String(choice.index);
}

// Mirrors play.mjs: while a transaction waits at a priority stop with no stack, it reads the observation's stack.
function seen(journal, p) {
  if (journal.awaiting() && p.action_type === 'GAME_SELECT' && !Array.isArray(p.stack) && Array.isArray(p.observed_stack)) {
    return { ...p, stack: p.observed_stack };
  }
  return p;
}

// Decisions 148 to 153 as recorded. When the journal holds a pick, Steve cancels the activation instead, so the
// positions that exist only because the repeats went through (154 to 163) never happen; the game picks up at 164,
// where the one real return has resolved and Steve plays the Swamp.
function replay(style) {
  const journal = createActivationTransactions();
  const held = [];
  const offered = [];
  const transitions = [];
  for (const n of [148, 149, 150, 151, 152, 153, 164]) {
    const p = seen(journal, at(n));
    transitions.push(...journal.reconcile(p, n).map(r => ({ n, status: r.status, closed: r.closed, zone: r.actual.zone })));
    if (!p.recorded) continue;
    const choice = spell(p, p.recorded.choice, style);
    const reason = journal.guard(p, move(choice), n);
    if (reason) { held.push({ n, reason }); continue; }
    offered.push(n);
    journal.accepted(p, move(choice), { decision: p.recorded.warden, receipt: { id: `replay-${n}` }, fetched: { success: true } }, n);
  }
  const receipts = journal.takeReceipts().map(({ event, status, target, source, game_seq }) => ({ event, status, target, source, game_seq }));
  return { journal, held, offered, transitions, receipts };
}

test('the recorded Groundskeeper turn holds the repeat at the same Swamp and still lets Steve act', () => {
  const { held, offered, transitions } = replay('id');
  // 152: the second activation itself goes through, because the Mountain (p42) is still a fair target.
  assert.deepEqual(offered, [148, 150, 151, 152, 164]);
  assert.equal(held.length, 1);
  assert.equal(held[0].n, 153);
  assert.match(held[0].reason, /already has an activation pending for Swamp \(p39\)/);
  assert.match(held[0].reason, /Choose another target or cancel/);
  assert.deepEqual(transitions, [
    { n: 152, status: 'PENDING', closed: false, zone: 'graveyard' },
    { n: 164, status: 'SATISFIED', closed: true, zone: 'hand' },
  ]);
});

test('at the held stop the other land and cancelling stay open', () => {
  const journal = createActivationTransactions();
  for (const n of [148, 149, 150, 151, 152]) {
    const p = seen(journal, at(n));
    journal.reconcile(p, n);
    if (p.recorded) journal.accepted(p, move(p.recorded.choice), { decision: 'ACCEPT', receipt: { id: `r${n}` }, fetched: { success: true } }, n);
  }
  const target = at(153);
  journal.reconcile(target, 153);
  assert.match(journal.guard(target, move(swamp), 153), /already/);
  assert.equal(journal.guard(target, move('p42'), 153), null, 'the Mountain is a different card');
  assert.equal(journal.guard(target, move('no'), 153), null, 'cancelling is never held');
  assert.match(journal.guidance(at(152)), /already returning Swamp \(p39\)/, 'the next prompt says what is pending');
});

test('the same trace gives the same receipts whether a model names choices by id or by index', () => {
  const byId = replay('id');
  const byIndex = replay('index');
  assert.deepEqual(byIndex.held.map(h => h.n), byId.held.map(h => h.n));
  assert.deepEqual(byIndex.transitions, byId.transitions);
  assert.deepEqual(byIndex.receipts, byId.receipts);
  assert.deepEqual(byId.receipts.map(r => [r.event, r.status ?? null]), [
    ['activation_accepted', 'PENDING'],
    ['target_accepted', 'PENDING'],
    ['consequence', 'PENDING'],
    ['activation_accepted', 'PENDING'],
    ['duplicate_held', 'PENDING'],
    ['consequence', 'SATISFIED'],
  ]);
  assert.ok(byId.receipts.filter(r => r.target).every(r => r.target === swamp && r.source === 'p74'));
});

test('replaying the same observations again changes nothing', () => {
  const { journal } = replay('id');
  for (const n of [152, 153, 164]) assert.deepEqual(journal.reconcile(seen(journal, at(n)), n), [], `decision ${n} again`);
  assert.equal(journal.awaiting(), false);
  assert.deepEqual(journal.takeReceipts(), []);
});
