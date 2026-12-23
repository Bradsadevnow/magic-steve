// Four-player Commander (2026-12-21): what changes when Steve sits with three opponents instead of one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, createLedger, observeCommander, criterionSeats, lifeSeat, normalizeOp } from '../server/magic/plans.mjs';
import { decideWinner, newlyEliminated, podPlacement, commanderPlanningTrigger } from '../server/magic/play.mjs';
import { renderDecision, recentNote, seatOut } from '../server/magic/decide.mjs';
import { buildMatchup, matchupLine } from '../server/magic/archetypes.mjs';
import { botName } from '../server/magic/commander-runs.mjs';
import { podEnv } from '../server/magic/launch.mjs';

const bear = id => ({ id, name: 'Grizzly Bears', power: 2, toughness: 2, type_line: 'Creature — Bear' });
const seat = (name, over = {}) => ({ name, is_you: false, life: 40, library_size: 80, hand_size: 5, battlefield: [], graveyard: [], ...over });
const pod = (over = {}) => [
  { name: 'Steve', is_you: true, life: 40, library_size: 80, hand: [], hand_size: 0, battlefield: [], graveyard: [] },
  seat('LathrilMage1', over.a), seat('ObMage2', over.b), seat('ProsshMage3', over.c),
];
const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Outlast the table' };
const objective = criteria => ({ op: 'establish', type: 'objective', for: 'strategy1', text: 'Shape the table', criteria });
// An objective is active once it has a plan.
const planFor = n => ({ op: 'establish', type: 'plan', for: `objective${n}`, text: 'Work toward it' });
const met = (ledger, board) => observeCommander(ledger, { board, decision: 9 }).map(x => x.id).filter(id => id.startsWith('objective'));

test('an unnamed opponent is any one opponent meeting the criterion on their own, never a sum across the table', () => {
  // One bear each: "opponent controls at least 2 creatures" holds for nobody, though the table has 3.
  const board = pod({ a: { battlefield: [bear('p1')] }, b: { battlefield: [bear('p2')] }, c: { battlefield: [bear('p3')] } });
  const made = applyOps(createLedger({ commander: true }), [strategy, objective([{ kind: 'control', player: 'opponent', type: 'creature', count: 2 }]), planFor(1)], { turn: 1, board, planning: 1 });
  assert.deepEqual(made.rejected, []);
  assert.deepEqual(met(made.ledger, board), [], 'three creatures spread over three opponents is no one opponent with two');
  const two = pod({ b: { battlefield: [bear('p2'), bear('p4')] } });
  assert.deepEqual(met(made.ledger, two), ['objective1'], 'one opponent with two meets it');
  // "max": an opponent with none satisfies "at most 0", whoever else has creatures.
  assert.deepEqual(lifeSeat({ kind: 'life', player: 'opponent', max: 10 }, pod({ a: { life: 30 }, b: { life: 8 } })).name, 'ObMage2');
});

test('one opponent is named with "opponent" or by name as "player"; a name not at the table is refused', () => {
  const board = pod({ c: { life: 12 } });
  const named = applyOps(createLedger({ commander: true }), [strategy,
    objective([{ kind: 'life', player: 'opponent', opponent: 'prosshmage3', max: 0 }]),
    objective([{ kind: 'life', player: 'ObMage2', max: 5 }]), planFor(1), planFor(2)], { turn: 1, board, planning: 1 });
  assert.deepEqual(named.rejected, []);
  const criteria = id => named.ledger.entries.find(e => e.id === id).versions.at(-1).criteria;
  assert.deepEqual(criteria('objective1'), [{ kind: 'life', player: 'opponent', opponent: 'ProsshMage3', max: 0 }], 'the seat\'s own spelling is kept');
  assert.deepEqual(criteria('objective2'), [{ kind: 'life', player: 'opponent', opponent: 'ObMage2', max: 5 }]);
  assert.deepEqual(criterionSeats(criteria('objective1')[0], board).map(s => s.name), ['ProsshMage3']);
  // Another opponent at 0 doesn't finish a criterion aimed at Prossh's player.
  assert.deepEqual(met(named.ledger, pod({ a: { life: 0 }, c: { life: 12 } })), []);
  assert.deepEqual(met(named.ledger, pod({ c: { life: 0 } })), ['objective1']);
  const bad = applyOps(createLedger({ commander: true }), [strategy, objective([{ kind: 'life', opponent: 'Mage', max: 0 }])], { turn: 1, board, planning: 1 });
  assert.match(bad.rejected[0].error, /"Mage" is not an opponent at this table\. Name one of "LathrilMage1", "ObMage2", "ProsshMage3"/u);
});

test('a player out of the game is not read as an opponent who meets a criterion', () => {
  const board = pod({ a: { has_left: true, life: 22, battlefield: [] }, b: { battlefield: [bear('p2')] }, c: { battlefield: [bear('p3')] } });
  assert.deepEqual(criterionSeats({ kind: 'control', player: 'opponent', type: 'creature', max: 0 }, board).map(s => s.name), ['ObMage2', 'ProsshMage3']);
  assert.equal(seatOut(board[1]), true);
});

test('eliminations are noticed once, call a re-plan, and decide placement; Steve wins only as the last one standing', () => {
  const known = new Set();
  const first = newlyEliminated(pod({ b: { life: 0 } }), known);
  assert.deepEqual(first, [{ player: 'ObMage2', how: 'life', life: 0 }]);
  known.add('ObMage2');
  assert.deepEqual(newlyEliminated(pod({ b: { life: 0 }, c: { has_left: true, life: 7 } }), known), [{ player: 'ProsshMage3', how: 'left', life: 7 }], 'commander damage or poison: out with life left');
  const p = { board: pod(), context: 'T4 Steve PRECOMBAT_MAIN', message: 'Select action', action_type: 'GAME_SELECT', choices: [{ id: 'pass' }] };
  p.board[0].hand = [];
  const trigger = commanderPlanningTrigger(p, { ready: true, lastReview: 4, eliminations: first });
  assert.deepEqual([trigger.status, trigger.reason, trigger.eliminations[0].player], ['triggered', 'pod_changed', 'ObMage2']);

  const one = [{ player: 'ObMage2' }];
  assert.equal(decideWinner({ endReason: null, lastBoard: pod({ b: { life: 0 } }), finalLife: null, eliminated: one }), 'unknown', 'one opponent down is not a win');
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: pod({ b: { life: 0 } }), eliminated: one }), 'unknown');
  const all = pod({ a: { life: 0 }, b: { life: 0 }, c: { has_left: true, life: 3 } });
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: all, eliminated: [] }), 'steve');
  assert.equal(decideWinner({ endReason: 'player_dead', lastBoard: pod(), eliminated: one }), 'opponent');
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: pod(), logText: 'ObMage2 has lost the game. Steve has lost the game.' }), 'opponent');
  assert.equal(podPlacement({ winner: 'opponent', players: 4, eliminated: one }), 3, 'out after one opponent: third');
  assert.equal(podPlacement({ winner: 'opponent', players: 4, eliminated: [] }), 4);
  assert.equal(podPlacement({ winner: 'steve', players: 4, eliminated: one }), 1);
  assert.equal(podPlacement({ winner: 'steve', players: 2 }), null, 'duels have no placement');
});

test('the duel is unchanged: an opponent at 0 is still a win, and the round note still counts two turns', () => {
  const duel = [{ name: 'Steve', is_you: true, life: 20 }, { name: 'Mage', life: 0 }];
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: duel, finalLife: [{ seat: 'Steve', life: 20 }, { seat: 'Mage', life: 0 }] }), 'steve');
  assert.equal(recentNote(2), "(Here each player's turn counts: round N is turns 2N-1 and 2N.)");
  assert.equal(recentNote(4), "(Here each player's turn counts: with 4 players, round N is turns 4N-3 to 4N.)");
  assert.equal(buildMatchup({ format: 'commander', deck: { name: 'Elves' }, opponent: { name: 'Goblins' } }).pod, undefined);
});

test('Steve is told every opponent at the table, and an out seat reads as out', () => {
  const matchup = buildMatchup({ format: 'commander', deck: { name: 'Elven Empire' }, opponent: { name: 'Power Hungry' },
    pod: [{ player: 'ProsshMage1', deck: { name: 'Power Hungry' } }, { player: 'ObMage2', deck: { name: 'Sworn to Darkness' } }, { player: 'Meren3', deck: { name: 'Devour for Power' } }] });
  const line = matchupLine(matchup);
  assert.match(line, /four-player Commander game, free-for-all/u);
  assert.match(line, /ProsshMage1 plays .*Power Hungry.*; ObMage2 plays .*Sworn to Darkness.*; Meren3 plays .*Devour for Power/u);
  const board = pod({ b: { life: 0 } });
  board[0].hand = [];
  const text = renderDecision({ board, context: 'T3 Steve PRECOMBAT_MAIN', message: 'Select action', action_type: 'GAME_SELECT', choices: [] });
  assert.match(text, /══ OPPONENT: ObMage2 ══ OUT OF THE GAME \(lost at 0 life\)/u);
  // Environment 80: the DECISION block's "Life:" line went; each seat's board line says it.
  assert.match(text, /══ OPPONENT: LathrilMage1 ══ life 40[\s\S]*══ OPPONENT: ProsshMage3 ══ life 40/u);
});

test('the launcher passes the other bots to the bridge only for a pod; bot names are XMage-safe and unique by seat', () => {
  assert.equal(botName({ draft: { commander: 'Lathril, Blade of the Elves' } }, 2), 'LathrilMage2');
  assert.equal(botName({ draft: { commander: "Ob Nixilis, Captive Kingpin" } }, 3), 'ObMage3');
  assert.equal(botName({ name: '' }, 4), 'Mage4');
  const env = podEnv({ pod: [{ file: 'C:\\decks\\a.dck', name: 'ObMage2' }, { file: 'C:\\decks\\b.dck', name: 'MerenMage3' }], opponentName: 'ProsshMage1' }, { PATH: 'x' });
  assert.deepEqual(env, { PATH: 'x', MAGIC_BRIDGE_OPPONENT_NAME: 'ProsshMage1', MAGIC_BRIDGE_POD_DECKS: 'C:/decks/a.dck|C:/decks/b.dck', MAGIC_BRIDGE_POD_NAMES: 'ObMage2|MerenMage3' });
  assert.deepEqual(podEnv({}, { PATH: 'x' }), { PATH: 'x' }, 'a duel sets nothing new');
});

test('an op written as a key reads as that op; anything less clear is left for the refusal', () => {
  // Gemma 12B's shapes from the first four-player game (2026-12-21_21-42-38).
  const nested = normalizeOp({ keep: { id: 'strategy1', reason: 'still the plan' } });
  assert.deepEqual([nested.op.op, nested.op.id, nested.op.why], ['keep', 'strategy1', 'still the plan']);
  const flat = normalizeOp({ keep: 'objective1', reason: 'still on track' });
  assert.deepEqual([flat.op.op, flat.op.id, flat.op.why], ['keep', 'objective1', 'still on track']);
  assert.equal(normalizeOp({ update: { id: 'plan1', text: 'x' } }).op.op, 'revise');
  // Not an op: a number, two op keys, or an explicit "op" already there.
  assert.equal(normalizeOp({ establish: 3 }).op.op, undefined);
  assert.equal(normalizeOp({ keep: 'a', abandon: 'b' }).op.op, undefined);
  assert.equal(normalizeOp({ op: 'keep', keep: { id: 'x' } }).op.id, undefined);
});
