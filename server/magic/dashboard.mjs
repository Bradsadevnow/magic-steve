// The deck dashboard (Workshop 12, 2026-12-20): one view of what a deck's list says, what its games show, and where its
// hypotheses stand. Everything here is read from the list, the mana odds and the game records; nothing is written.
//
// Expected versus actual (Brad, 2026-12-20): the two sides must measure the same thing, and say how they differ.
//   expected - the land-drop odds: the chance that the cards seen by his turn t include at least t lands (opening hand
//              of 7, no mulligans), averaged over the seats these games were actually played from;
//   actual   - the share of games where, at the end of his turn t, he had at least t lands in hand or on the battlefield.
// The actual side includes what the odds leave out: mulligans, lands fetched or put onto the battlefield by other cards,
// and lands sacrificed or discarded. So the gap reads as "the deck's games versus a fresh 7", not as luck alone.
import { winRange } from './experiments.mjs';

export const LAND_TURNS = 6;

/** Land access by his turn, beside the odds for the same seats. */
export function landAccess(records, odds, isLandName = () => false) {
  const seats = { first: 0, second: 0, unknown: 0 };
  for (const r of records) seats[r.seat ?? 'unknown']++;
  const rows = [];
  for (let t = 1; t <= LAND_TURNS; t++) {
    const reached = records.filter(r => r.turns >= t && r.perTurn[t]?.lands != null);
    const inHand = r => (r.perTurn[t].handNow ?? []).filter(isLandName).length;
    const hit = reached.filter(r => r.perTurn[t].lands + inHand(r) >= t).length;
    const onCurve = reached.filter(r => r.perTurn[t].lands >= t).length;
    const known = reached.filter(r => r.seat && odds?.landDrops?.[r.seat]);
    const expected = known.length ? known.reduce((sum, r) => sum + odds.landDrops[r.seat][t - 1].p, 0) / known.length : null;
    rows.push({ turn: t, games: reached.length, actual: reached.length ? hit / reached.length : null, hit, onCurve,
      expected: expected == null ? null : Math.round(expected * 1000) / 1000 });
  }
  return {
    rows, seats,
    expectedMeans: 'Chance the cards seen by his turn t include at least t lands: opening hand of 7, no mulligans, averaged over the seats these games were played from.',
    actualMeans: 'Share of games where he had at least t lands in hand or on the battlefield at the end of his turn t.',
    differs: 'Actual also reflects mulligans, lands fetched or put onto the battlefield by other cards, and lands sacrificed or discarded. "On curve" (lands on the battlefield alone) is shown apart: it depends on his plays too, so the odds don\'t predict it.',
  };
}

const field = (every, probe, name) => every?.probes?.find(p => p.probe === probe)?.summary?.[name] ?? null;

/** The dashboard for one deck: KPIs, land access versus odds, hypotheses by state, experiments, and the games. */
export function deckDashboard({ games, read, every, tests, experiments, odds, isLandName }) {
  const loaded = games.map(game => ({ game, record: read(game.folder) })).filter(x => x.record?.events);
  const finished = games.filter(g => g.winner);
  const wins = finished.filter(g => g.winner === 'steve').length;
  const mull = loaded.map(x => x.record.mulligans);
  const hypotheses = { proposed: 0, tracking: 0, paused: 0, dismissed: 0, supported: 0, refuted: 0, testing: 0 };
  for (const t of tests ?? []) {
    hypotheses[t.status] = (hypotheses[t.status] ?? 0) + 1;
    if (t.verdict && t.status !== 'dismissed') hypotheses[t.verdict.verdict]++;
  }
  const six = field(every, 'mana_curve', 'six_mana_turn');
  const commander = field(every, 'commander_cast', 'first_cast');
  const length = field(every, 'game_length', 'turns');
  return {
    kpis: {
      games: { value: finished.length, wins, losses: finished.length - wins, range: winRange(wins, finished.length), enough: finished.length >= 5, q: 'observed' },
      sixMana: six ? { value: six.median, n: six.n, of: six.games, q: 'estimated' } : null,
      commander: commander ? { value: commander.median, n: commander.n, of: commander.games, q: 'observed' } : null,
      mulligans: { value: mull.length ? Math.round((mull.reduce((a, b) => a + b, 0) / mull.length) * 10) / 10 : null, games: mull.filter(n => n > 0).length, of: mull.length, q: 'observed' },
      length: length ? { value: length.median, min: length.min, max: length.max, q: 'observed' } : null,
      hypotheses,
      experiments: (experiments?.list ?? []).reduce((acc, x) => ({ ...acc, [x.status]: (acc[x.status] ?? 0) + 1 }), {}),
    },
    lands: landAccess(loaded.map(x => x.record), odds, isLandName),
    games: loaded.map(({ game, record }) => ({ id: game.id, opponent: game.opponent, winner: game.winner ?? null, turns: record.turns,
      mulligans: record.mulligans, seat: record.seat, version: game.version })),
    unread: games.length - loaded.length,
  };
}
