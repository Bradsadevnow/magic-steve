import test from 'node:test';
import assert from 'node:assert/strict';
import { landAccess, deckDashboard } from '../server/magic/dashboard.mjs';

// One record per game: his turns, lands on the battlefield and his hand at the end of each, and his seat.
const record = (seat, turns) => ({ seat, turns: turns.length, mulligans: 0, events: 1,
  perTurn: Object.fromEntries(turns.map(([lands, hand], i) => [i + 1, { lands, handNow: hand }])) });
const odds = { landDrops: { first: [1, 2, 3, 4, 5, 6].map(turn => ({ turn, p: 0.9 })), second: [1, 2, 3, 4, 5, 6].map(turn => ({ turn, p: 0.5 })) } };
const isLandName = name => ['wastes', 'cavern'].includes(name);

test('land access compares like with like: lands he had access to, beside the odds for the seats actually played', () => {
  const a = record('first', [[1, []], [1, ['wastes', 'ugin']], [3, []]]);
  const b = record('second', [[1, []], [2, []]]);
  const { rows, seats, expectedMeans, actualMeans, differs } = landAccess([a, b], odds, isLandName);
  assert.deepEqual(seats, { first: 1, second: 1, unknown: 0 });
  // Turn 2: game a has 1 land down plus one in hand (access 2, not on curve); game b has 2 down.
  assert.deepEqual(rows[1], { turn: 2, games: 2, actual: 1, hit: 2, onCurve: 1, expected: 0.7 });
  // Turn 3: only game a lasted; the odds average over that game's seat alone.
  assert.deepEqual(rows[2], { turn: 3, games: 1, actual: 1, hit: 1, onCurve: 1, expected: 0.9 });
  assert.equal(rows[3].games, 0);
  assert.equal(rows[3].actual, null);
  assert.match(expectedMeans, /no mulligans/u);
  assert.match(actualMeans, /in hand or on the battlefield/u);
  assert.match(differs, /mulligans/u);
});

test('land access never counts a non-land in hand, and a game with no known seat has no expected side', () => {
  const { rows } = landAccess([record(null, [[0, ['ugin', 'kozilek']]])], odds, isLandName);
  assert.deepEqual([rows[0].hit, rows[0].expected], [0, null]);
});

test('the dashboard reads the games and tallies hypotheses by status and verdict', () => {
  const games = [{ id: '2026-12-20_a', folder: 'a', winner: 'steve', opponent: 'X' }, { id: '2026-12-20_b', folder: 'b', winner: 'opponent', opponent: 'Y' }, { id: '2026-12-20_c', folder: 'c' }];
  const records = { a: { ...record('first', [[1, []]]), mulligans: 1 }, b: record('second', [[1, []]]), c: null };
  const tests = [{ status: 'proposed' }, { status: 'tracking', verdict: { verdict: 'supported' } }, { status: 'dismissed', verdict: { verdict: 'refuted' } }];
  const every = { probes: [{ probe: 'mana_curve', summary: { six_mana_turn: { median: 7, n: 2, games: 2 } } }] };
  const d = deckDashboard({ games, read: f => records[f], every, tests, experiments: { list: [{ status: 'testing' }] }, odds, isLandName });
  assert.deepEqual([d.kpis.games.value, d.kpis.games.wins, d.kpis.games.losses], [2, 1, 1]);
  assert.equal(d.kpis.mulligans.value, 0.5);
  assert.deepEqual(d.kpis.sixMana, { value: 7, n: 2, of: 2, q: 'estimated' });
  assert.deepEqual([d.kpis.hypotheses.proposed, d.kpis.hypotheses.tracking, d.kpis.hypotheses.supported, d.kpis.hypotheses.refuted], [1, 1, 1, 0], 'a dismissed hypothesis\'s verdict is not counted');
  assert.deepEqual(d.kpis.experiments, { testing: 1 });
  assert.deepEqual([d.games.length, d.unread], [2, 1]);
});
