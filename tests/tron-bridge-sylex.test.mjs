import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planningSystemPrompt, renderBoard } from '../server/magic/decide.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { assessLedgerPremises, assessPremise } from '../server/magic/premise.mjs';
import { playGame } from '../server/magic/play.mjs';
import { createGameRecord } from '../server/magic/record.mjs';

const game = JSON.parse(fs.readFileSync(new URL('./fixtures/tron-bridge-sylex.json', import.meta.url), 'utf8'));
const decision = n => game.decisions[n - 1];
const position = n => structuredClone(game.positions.find(p => p.n === n));
const side = (p, mine) => p.board.find(s => Boolean(s.is_you) === mine);
const permanent = (p, id) => p.board.flatMap(s => s.battlefield ?? []).find(c => c.id === id);

test('the real turn-4 Command loop produces cancellation receipts and feedback through the table', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-tron-replay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const script = game.positions.filter(p => p.n >= 57 && p.n <= 65)
    .map(p => ({ ...structuredClone(p), action_pending: true }));
  // At the next recast, reproduce the guard's response later in this turn. It passed before submitting the cast.
  script.push({ ...script.at(-1), action_taken: 'bridge_intervened_loop' });
  let i = 0;
  const messages = [];
  const sent = [];
  const bridge = {
    async call(name, args) {
      if (name === 'pass_priority') return script[i];
      if (name === 'choose_action') {
        sent.push(args);
        return script[++i] ?? { game_over: true };
      }
      if (name === 'get_game_history') return { history: '', event_count: 0, cursor: 0 };
      if (name === 'get_game_log') return { log: '', cursor: 0 };
      return {};
    },
  };
  await playGame({
    bridge, record, mode: 'planning',
    callModel: async ({ messages: prompt }) => {
      if (prompt[0].content === planningSystemPrompt()) return { content: '{"ops":[]}' };
      messages.push(prompt.at(-1).content);
      return { content: JSON.stringify({ ...(i < 9 ? script[i].move : { choice: 'no' }), why: 'Recorded Command line.' }) };
    },
  });
  assert.deepEqual(sent, [...script.slice(0, 9).map(p => p.move), { choice: 'no' }]);
  const rows = fs.readFileSync(path.join(record.folder, 'decisions.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const cancels = rows.flatMap(row => row.cancelled_cast ? [row.cancelled_cast] : []);
  assert.deepEqual(cancels.map(c => [c.started_at, c.n, c.x, c.times, c.cause]), [
    [1, 5, 1, 1, 'no_legal_target'], [5, 9, 1, 2, 'no_legal_target'],
  ]);
  assert.equal(rows[8].outcome, 'bridge_intervened');
  assert.match(messages[1], /Fear of Missing Out is mana value 2, so it needs X = 2 or more/);
  assert.match(messages[2], /at X = 1 no opposing creature has mana value 1 or less/);
  assert.match(messages[4], /Change X or the modes, or choose another action/);
  assert.match(messages[8], /the game cancelled this 2 times this turn/);
});

test('P41 rejects the recorded Leveler attack while conditional and cast-trigger lines remain available', () => {
  const board = position(367).board;
  const bridge = /Can't attack \(Ensnaring Bridge\)/;
  const rendered = renderBoard(board);
  assert.match(rendered, /Cityscape Leveler.*Can't attack \(Ensnaring Bridge\)/);
  assert.match(rendered, /Dragon's Rage Channeler.*Can't attack \(Ensnaring Bridge\)/);
  assert.doesNotMatch(rendered.split('\n').find(line => line.includes('p122 Detective')), bridge);

  const ledger = applyOps(createLedger({ commander: true }), [
    { op: 'establish', id: 'tron', type: 'strategy', for: 'goal1', text: 'Survive and assemble Tron' },
    { op: 'establish', id: 'survive', type: 'objective', for: 'tron', text: 'Survive the next combat',
      criteria: [{ kind: 'life', player: 'you', min: 7 }] },
    { op: 'establish', id: 'bridge_safe', type: 'plan', for: 'survive', text: 'Keep Bridge in play' },
  ], { board, turn: 14, planning: 40 }).ledger;
  const { blockedAttack } = game.intents;
  const check = applyOps(ledger, [{ ...blockedAttack, for: 'plan1' }], { board, turn: 14, planning: 41 });
  assert.equal(check.rolled_back, true);
  assert.equal(check.rejected[0].admission, 'contradicted');
  assert.match(check.rejected[0].premise_assessment.board_evidence, /Cityscape Leveler: Can't attack \(Ensnaring Bridge\)/);

  const pending = { id: 'task20', type: 'task', status: 'active', versions: [{ ...blockedAttack, v: 1 }] };
  assert.equal(assessLedgerPremises({ entries: [pending] }, board)[0].entry.id, 'task20');
  const afterBridge = structuredClone(board);
  for (const s of afterBridge) s.battlefield = s.battlefield.filter(c => c.id !== 'p47')
    .map(c => ({ ...c, rules: c.rules?.filter(r => !r.startsWith('ICON_RESTRICT')) }));
  assert.deepEqual(assessLedgerPremises({ entries: [pending] }, afterBridge), []);
  assert.equal(assessPremise({ ...blockedAttack, board: afterBridge }).status, 'unverified');
  assert.equal(assessPremise({ ...blockedAttack, text: 'Attack with Cityscape Leveler after removing Ensnaring Bridge.', board }).status, 'unverified');
  const cast = position(293);
  assert.equal(assessPremise({ text: "Cast Cityscape Leveler to destroy Detective's Phoenix.",
    criteria: [{ kind: 'control', name: "Detective's Phoenix", player: 'opponent', max: 0 }], board: position(367).board,
  }).status, 'unverified', 'a destroy trigger is never labelled exile because of unearth');
  assert.deepEqual(cast.move, { choice: 'p31' });
  assert.equal(permanent(position(295), 'p31'), undefined, 'the actual cast trigger removed the Phoenix');
});

test('the full timeline records failed casts, a shrinking Bridge cap, and a noncombat pivot before the opponent self-lethals', () => {
  assert.deepEqual(game.decisions.map(d => d.n), Array.from({ length: 451 }, (_, i) => i + 1));
  assert.equal(game.plans.length, 61);
  const repeated = game.decisions.filter(d => d.turn === 4 && d.casting === 'p13' && d.move?.amount === 1);
  assert.equal(repeated.length, 16);
  for (const d of repeated) {
    assert.match(decision(d.n + 1).picked, /Exile target creature with mana value X or less/);
    assert.equal(decision(d.n + 3).casting, undefined);
    assert.ok(!decision(d.n + 3).stack?.includes("Kozilek's Command"));
  }
  assert.equal(game.interventions.filter(i => i.reason_code === 'loop_cycle').length, 2);
  assert.ok(side(position(130), true).hand.some(c => c.id === 'p13'), 'the X=2 payment failure returned the card');
  assert.ok(side(position(173), false).exile.some(c => c.id === 'p35'), 'turn 6 exiled Fear');
  assert.ok(side(position(202), false).exile.some(c => c.id === 'p19'), 'turn 7 exiled Phoenix');
  assert.deepEqual(decision(137).hand, [2, 3]);
  assert.equal(decision(56).picked, 'Trinisphere');
  assert.deepEqual(decision(375).attackers, [["Detective's Phoenix", '2']]);
  assert.equal(decision(387).life[0], 2);
  assert.equal(decision(396).hand[0], 1);
  assert.equal(decision(408).hand[0], 0);
  assert.ok(decision(408).permanents.some(([name, counters]) => name === 'Chalice of the Void' && counters?.charge === 1));
  assert.equal(decision(234).move.amount, 6, 'Ballista reach');
  assert.deepEqual(decision(265).life, [8, 8]);
  assert.match(game.intents.pivot, /Maintain Bridge lock, charge Sylex to 10/);
  assert.equal(game.plans.find(p => p.n === 54).turn, 18);
  assert.match(game.intents.charge, /sixth oil counter/);
  const sylex = permanent(position(448), 'p51');
  assert.equal(sylex.counters.oil, 6);
  assert.ok(sylex.rules.some(rule => /Remove ten oil counters.*deals 10 damage to any target/.test(rule)));
  assert.equal(decision(451).hand[0], 0);
  assert.deepEqual(game.terminal.life, [{ seat: 'Mage', life: 0 }, { seat: 'Steve', life: 2 }]);
  assert.equal(game.terminal.winner, 'steve');
  assert.equal(game.terminal.turns, 20);
  assert.ok(game.terminal.events.some(e => /loses 2 life from Blood Crypt/.test(e)));
});
