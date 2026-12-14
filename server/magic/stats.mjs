// Steve's record for the Stats tab (2026-12-13, D-021): wins and how cleanly he plays, by deck, rung, colour and run
// mode, and Brad's scores over time. Everything is counted fresh from the filed games and scores.jsonl; nothing is stored.
import { readGames } from './record.mjs';
import { readScores } from './scores.mjs';
import { listDecks } from './decks.mjs';

const RECOVERED = new Set(['chose_after_retry', 'passed_after_retry']);
const FAILED = new Set(['invalid_fallback', 'runtime_forced']);
const COLORS = ['W', 'U', 'B', 'R', 'G', 'C'];

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const avg = xs => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

/** One finished game, boiled down to what Stats shows. */
function gameLine(g, scoresByGame, deckInfo) {
  // His own decisions: not auto-passes, not Brad's picks. A 'runtime' one is his too: both his answers failed.
  const asked = g.decisions.filter(d => d.decided_by !== 'auto' && d.decided_by !== 'brad' && !String(d.outcome).startsWith('brad_') && d.outcome !== 'auto_passed');
  const firstTry = asked.filter(d => d.first_attempt_valid).length;
  const missed = asked.length - firstTry;
  const recovered = asked.filter(d => RECOVERED.has(d.outcome)).length;
  const failed = asked.filter(d => FAILED.has(d.outcome)).length;
  const scores = Object.values(scoresByGame.get(g.id) || {}).map(r => r.score);
  const info = deckInfo(g.meta.deck);
  return {
    id: g.id,
    at: g.meta.started_at || g.id,
    deck: g.meta.deck ?? '?',
    colors: info?.colors ?? null,
    cover: info?.cover ?? null,
    opponent_deck: g.meta.opponent_deck ?? '?',
    rung: `${g.meta.mode ?? '?'}${g.meta.rules?.on ? ' + rules' : ''}`,   // D-023: the RULES block is an agent change
    run: g.meta.run_mode || 'benchmark',
    model: g.meta.model ?? null,
    winner: g.result.winner ?? null,
    turns: g.result.totals?.turns ?? null,
    asked: asked.length, first_try: firstTry, missed, recovered, failed,
    scores, score_avg: avg(scores),
  };
}

/** Totals for a group of games. */
function tally(lines) {
  const wins = lines.filter(l => l.winner === 'steve').length;
  const losses = lines.filter(l => l.winner === 'opponent').length;
  const sum = k => lines.reduce((s, l) => s + l[k], 0);
  const scores = lines.flatMap(l => l.scores);
  return {
    games: lines.length, wins, losses, win_rate: pct(wins, wins + losses),
    asked: sum('asked'),
    first_try_pct: pct(sum('first_try'), sum('asked')),
    // Of the answers that failed first time, how many his retry saved.
    recovery_pct: pct(sum('recovered'), sum('missed')),
    failed: sum('failed'),
    scored: scores.length, score_avg: avg(scores),
  };
}

function groupBy(lines, keysOf) {
  const groups = new Map();
  for (const l of lines) for (const k of keysOf(l)) {
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  return [...groups].map(([key, ls]) => ({ key, ...tally(ls) })).sort((a, b) => b.games - a.games || a.key.localeCompare(b.key));
}

/** Everything the Stats tab draws. `games`, `scores` and `decks` default to Steve's real files, read-only. */
export function magicStats({ games = readGames(), scores = readScores(), decks = null } = {}) {
  let shelf = decks;
  const deckInfo = name => {
    if (!name) return null;
    shelf ??= (() => { try { return listDecks(); } catch { return []; } })();
    const lower = String(name).toLowerCase();
    return shelf.find(d => d.name.toLowerCase() === lower || d.path.toLowerCase() === lower) ?? null;
  };
  const scoresByGame = new Map();
  for (const r of scores) {
    if (!scoresByGame.has(r.game)) scoresByGame.set(r.game, {});
    scoresByGame.get(r.game)[r.n] = r;             // latest score per decision wins
  }
  const lines = games.filter(g => g.result).map(g => gameLine(g, scoresByGame, deckInfo)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const byDeck = groupBy(lines, l => [l.deck]).map(row => {
    const sample = lines.find(l => l.deck === row.key);
    return { ...row, colors: sample?.colors ?? null, cover: sample?.cover ?? null };
  });
  return {
    overall: tally(lines),
    by_deck: byDeck,
    by_rung: groupBy(lines, l => [l.rung]),
    by_run: groupBy(lines, l => [l.run]),
    by_color: groupBy(lines, l => (l.colors ? [...new Set(l.colors.split(''))] : ['?'])).sort((a, b) => COLORS.indexOf(a.key) - COLORS.indexOf(b.key)),
    // Brad's scores, game by game, oldest first: the line on the chart.
    scores_over_time: lines.filter(l => l.scores.length).map(l => ({ id: l.id, at: l.at, deck: l.deck, avg: l.score_avg, n: l.scores.length })),
    recent: lines.slice(-12).reverse(),
    unfinished: games.filter(g => !g.result).length,
  };
}
