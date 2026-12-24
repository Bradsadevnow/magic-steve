import { compareRuns, resourceStats } from './diagnostics.mjs';
// Steve's record for the Stats tab (2026-12-13, D-021): wins and how cleanly he plays, by deck, rung, colour and run
// mode, and Brad's scores over time. Everything is counted fresh from the filed games and scores.jsonl; nothing is stored.
import { playedByBrad, readGames } from './record.mjs';
import { readScores } from './scores.mjs';
import { listDecks } from './decks.mjs';

const RECOVERED = new Set(['chose_after_retry', 'passed_after_retry']);
const FAILED = new Set(['invalid_fallback', 'runtime_forced']);
const COLORS = ['W', 'U', 'B', 'R', 'G', 'C'];
const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const avg = xs => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

function isAskedDecision(d) {
  // decided_by 'bridge' (environment 51): the bridge's loop guard answered instead of him; never scored as his.
  return d.decided_by !== 'auto' && d.decided_by !== 'brad' && d.decided_by !== 'bridge' && !String(d.outcome).startsWith('brad_') && d.outcome !== 'auto_passed';
}

function decisionCategory(d) {
  const at = String(d.action_type || '').toUpperCase();
  const msg = String(d.message || '').toLowerCase();
  if (msg.includes('mulligan')) return 'Mulligans';
  if (at === 'GAME_DECLARE_ATTACKERS' || msg.includes('select attackers')) return 'Attacks';
  if (at === 'GAME_DECLARE_BLOCKERS' || msg.includes('select blockers')) return 'Combat blocks';
  if (at === 'GAME_CHOOSE_ABILITY' || msg.includes('mana') || msg.includes('pay')) return 'Mana & lands';
  if (at === 'GAME_TARGET' || msg.includes('target')) return 'Targeting';
  if (at === 'GAME_SELECT' || msg.includes('play spells and abilities')) return 'Main phase';
  return 'Other';
}

function playOrDraw(decisions = []) {
  for (const d of decisions) {
    const msg = String(d.message || '').toLowerCase();
    if (msg.includes('starting player')) {
      const ch = String(d.choice || '').toLowerCase();
      if (ch.includes('steve')) return 'On the play';
      if (ch) return 'On the draw';
    }
    const ctx = String(d.context || '');
    const m = /^T1\s+[^(]*\(([^)]+)\)/u.exec(ctx);
    if (m) return m[1] === 'Steve' ? 'On the play' : 'On the draw';
  }
  return 'Unknown';
}

function mulliganCount(decisions = []) {
  let mulls = 0;
  for (const d of decisions) {
    const msg = String(d.message || '').toLowerCase();
    if (!msg.includes('mulligan')) continue;
    const ch = String(d.choice || '').toLowerCase();
    if (ch === 'yes' || (d.outcome === 'chose' && ch !== 'no' && ch !== 'false')) mulls += 1;
  }
  return mulls;
}

function lengthBucket(turns) {
  if (!Number.isFinite(turns)) return 'Unknown length';
  if (turns <= 6) return 'Early (T1–6)';
  if (turns <= 9) return 'Mid (T7–9)';
  return 'Late (T10+)';
}

function cardsPlayedInGame(decisions = []) {
  const seen = new Set();
  for (const d of decisions) {
    const board = d.visible_state?.board;
    if (!Array.isArray(board)) continue;
    const me = board.find(p => p.is_you);
    if (!me) continue;
    for (const c of [...(me.battlefield || []), ...(me.graveyard || [])]) {
      if (c?.name && !BASICS.has(c.name)) seen.add(c.name);
    }
  }
  return seen;
}

/** One finished game, boiled down to what Stats shows. */
function gameLine(g, scoresByGame, deckInfo) {
  // His own decisions: not auto-passes, not Brad's picks. A 'runtime' one is his too: both his answers failed.
  const asked = g.decisions.filter(isAskedDecision);
  const firstTry = asked.filter(d => d.first_attempt_valid).length;
  const missed = asked.length - firstTry;
  const recovered = asked.filter(d => RECOVERED.has(d.outcome)).length;
  const failed = asked.filter(d => FAILED.has(d.outcome)).length;
  const scores = Object.values(scoresByGame.get(g.id) || {}).map(r => r.score);
  const info = deckInfo(g.meta.deck);
  const tokens = g.result?.totals?.tokens ?? asked.reduce((s, d) => s + (d.tokens?.total ?? d.usage?.total_tokens ?? 0), 0);
  const mulls = mulliganCount(g.decisions);
  const turns = g.result.totals?.turns ?? null;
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
    seat_order: playOrDraw(g.decisions),
    mulligans: mulls,
    opening_hand: mulls === 0 ? 'Kept 7' : 'Mulliganed (≤6)',
    length_bucket: lengthBucket(turns),
    winner: g.result.winner ?? null,
    turns,
    tokens: tokens || null,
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
  const turns = lines.map(l => l.turns).filter(t => t != null);
  const mulls = lines.map(l => l.mulligans).filter(m => m != null);
  const tokensPerDecision = lines.filter(l => l.tokens && l.asked).map(l => l.tokens / l.asked);
  return {
    games: lines.length, wins, losses, win_rate: pct(wins, wins + losses),
    avg_turns: avg(turns),
    avg_mulligans: avg(mulls),
    avg_tokens: avg(tokensPerDecision),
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

function summarizeCardImpact(finishedGames, overallWinRate) {
  const byCard = new Map();
  for (const g of finishedGames) {
    if (g.result?.winner !== 'steve' && g.result?.winner !== 'opponent') continue;
    const won = g.result.winner === 'steve';
    for (const name of cardsPlayedInGame(g.decisions)) {
      if (!byCard.has(name)) byCard.set(name, { games: 0, wins: 0 });
      const row = byCard.get(name);
      row.games += 1;
      if (won) row.wins += 1;
    }
  }
  const minGames = finishedGames.length >= 4 ? 2 : 1;
  const base = overallWinRate ?? 0;
  return [...byCard]
    .filter(([, r]) => r.games >= minGames)
    .map(([name, r]) => {
      const wr = pct(r.wins, r.games);
      return { name, games: r.games, wins: r.wins, win_rate: wr, delta: Math.round((wr - base) * 10) / 10 };
    })
    .sort((a, b) => b.delta - a.delta || b.games - a.games || a.name.localeCompare(b.name));
}

function summarizeDecisionTypes(finishedGames, scoresByGame) {
  const buckets = new Map();
  for (const g of finishedGames) {
    const gScores = scoresByGame.get(g.id) || {};
    for (const d of g.decisions || []) {
      if (!isAskedDecision(d)) continue;
      const cat = decisionCategory(d);
      if (!buckets.has(cat)) buckets.set(cat, { asked: 0, first_try: 0, failed: 0, ms: [], scores: [] });
      const b = buckets.get(cat);
      b.asked += 1;
      if (d.first_attempt_valid) b.first_try += 1;
      if (FAILED.has(d.outcome)) b.failed += 1;
      if (Number.isFinite(d.ms)) b.ms.push(d.ms);
      if (gScores[d.n]) b.scores.push(gScores[d.n].score);
    }
  }
  return [...buckets].map(([key, b]) => ({
    key,
    asked: b.asked,
    first_try_pct: pct(b.first_try, b.asked),
    failed: b.failed,
    avg_ms: avg(b.ms),
    scored: b.scores.length,
    score_avg: avg(b.scores),
  })).sort((a, b) => b.asked - a.asked);
}

function summarizePlanOutcomes(finishedGames) {
  const counts = { completed: 0, failed: 0, invalidated: 0, abandoned: 0 };
  for (const g of finishedGames) {
    const last = g.plans?.at(-1);
    const items = [...(last?.ledger?.objectives || []), ...(last?.ledger?.plans || []), ...(last?.ledger?.tasks || [])];
    for (const item of items) {
      if (item?.status && Object.hasOwn(counts, item.status)) counts[item.status] += 1;
    }
  }
  return counts;
}

/** Everything the Stats tab draws. `games`, `scores` and `decks` default to Steve's real files, read-only. */
export function magicStats({ games = readGames().filter(g => !playedByBrad(g.meta)), scores = readScores(), decks = null, deck = null } = {}) {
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
  const allFinished = games.filter(g => g.result);
  const deckNames = [...new Set(allFinished.map(g => g.meta?.deck).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const selectedDeck = deck && deck !== 'all' ? deck : null;
  const finished = selectedDeck ? allFinished.filter(g => g.meta?.deck === selectedDeck) : allFinished;
  const lines = finished.map(g => gameLine(g, scoresByGame, deckInfo)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const overall = tally(lines);
  const byDeck = groupBy(lines, l => [l.deck]).map(row => {
    const sample = lines.find(l => l.deck === row.key);
    return { ...row, colors: sample?.colors ?? null, cover: sample?.cover ?? null };
  });
  const byPlayDraw = groupBy(lines, l => [l.seat_order]).filter(r => r.key !== 'Unknown');
  const byHand = groupBy(lines, l => [l.opening_hand]);
  const byLength = groupBy(lines, l => [l.length_bucket]).filter(r => r.key !== 'Unknown length');
  return {
    deck: selectedDeck,
    diagnostics: { resources: resourceStats(finished), runs: compareRuns(games.filter(g => !selectedDeck || g.meta.deck === selectedDeck)) },
    decks: deckNames,
    overall,
    by_deck: byDeck,
    by_rung: groupBy(lines, l => [l.rung]),
    by_run: groupBy(lines, l => [l.run]),
    by_situational: [...byPlayDraw, ...byHand, ...byLength],
    card_impact: summarizeCardImpact(finished, overall.win_rate),
    by_decision_type: summarizeDecisionTypes(finished, scoresByGame),
    plan_outcomes: summarizePlanOutcomes(finished),
    by_color: groupBy(lines, l => (l.colors ? [...new Set(l.colors.split(''))] : ['?'])).sort((a, b) => COLORS.indexOf(a.key) - COLORS.indexOf(b.key)),
    // Brad's scores, game by game, oldest first: the line on the chart.
    scores_over_time: lines.filter(l => l.scores.length).map(l => ({ id: l.id, at: l.at, deck: l.deck, avg: l.score_avg, n: l.scores.length })),
    recent: lines.slice(-12).reverse(),
    unfinished: games.filter(g => !g.result).length,
  };
}
