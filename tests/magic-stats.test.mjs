import test from 'node:test';
import assert from 'node:assert/strict';
import { magicStats } from '../server/magic/stats.mjs';

const d = (decided_by, outcome, first_attempt_valid) => ({ decided_by, outcome, first_attempt_valid });
const game = (id, deck, winner, decisions, meta = {}) => ({
  id, meta: { started_at: id, deck, opponent_deck: 'Mage deck', mode: 'knowledge', run_mode: 'coaching', ...meta },
  result: winner === undefined ? null : { winner, totals: { turns: 7 } }, decisions, plans: [],
});
const decks = [{ name: 'Nissa', path: 'x/Nissa.dck', colors: 'G', cover: 'Nissa, Voice of Zendikar' },
  { name: 'Boros', path: 'x/Boros.dck', colors: 'WR', cover: 'Lightning Bolt' }];

test('Stats counts his own decisions, wins, first tries and recoveries per deck, rung, run and colour', () => {
  const games = [
    game('2026-12-13_a', 'Nissa', 'steve', [d('steve', 'chose', true), d('steve', 'chose_after_retry', false), d('auto', 'auto_passed', true), d('brad', 'brad_chose', true)]),
    game('2026-12-13_b', 'Nissa', 'opponent', [d('steve', 'chose', true), d('runtime', 'invalid_fallback', false)], { run_mode: 'autonomous' }),
    game('2026-12-13_c', 'Boros', 'steve', [d('steve', 'passed', true)], { mode: 'planning' }),
    game('2026-12-13_d', 'Boros', undefined, [d('steve', 'chose', true)]),
  ];
  const scores = [{ game: '2026-12-13_a', n: 1, score: 0 }, { game: '2026-12-13_a', n: 1, score: 4 }, { game: '2026-12-13_a', n: 2, score: 2 }];
  const s = magicStats({ games, scores, decks });
  assert.deepEqual({ ...s.overall }, { games: 3, wins: 2, losses: 1, win_rate: 66.7, asked: 5, first_try_pct: 60, recovery_pct: 50, failed: 1, scored: 2, score_avg: 3 },
    'auto-passes and Brad\'s picks are not his; a runtime fallback is his failure; a rescore replaces the old one');
  assert.equal(s.unfinished, 1);
  const nissa = s.by_deck.find(r => r.key === 'Nissa');
  assert.equal(nissa.games, 2);
  assert.equal(nissa.colors, 'G');
  assert.equal(nissa.cover, 'Nissa, Voice of Zendikar');
  assert.deepEqual(s.by_rung.map(r => [r.key, r.games]), [['knowledge', 2], ['planning', 1]]);
  assert.deepEqual(s.by_run.map(r => [r.key, r.games]), [['coaching', 2], ['autonomous', 1]]);
  assert.deepEqual(s.by_color.map(r => [r.key, r.games]), [['W', 1], ['R', 1], ['G', 2]], 'colours in WUBRG order');
  assert.deepEqual(s.scores_over_time.map(p => [p.id, p.avg, p.n]), [['2026-12-13_a', 3, 2]]);
  assert.deepEqual(s.recent.map(g => g.id), ['2026-12-13_c', '2026-12-13_b', '2026-12-13_a'], 'newest first');
});

test('Stats with no games is empty, not broken', () => {
  const s = magicStats({ games: [], scores: [], decks: [] });
  assert.equal(s.overall.games, 0);
  assert.equal(s.overall.win_rate, null);
  assert.equal(s.overall.first_try_pct, null);
  assert.deepEqual(s.by_deck, []);
});
