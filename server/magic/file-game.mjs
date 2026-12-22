// A finished game, read back as a conversation: the Table's record of each game turn and Steve's
// reasons at the time. debrief.mjs replays it into a chat session for the postgame.
//
// Evidence and interpretation stay apart. "Table" turns are XMage's record of what happened,
// written by the runtime. Steve's turns hold his own words: the reason he gave at each decision
// (in_game), numbered to match the table's list of what he was asked, and his postgame recap
// (recap). Extraction may quote Steve's turns only.
import fs from 'node:fs';
import path from 'node:path';
import { latestScoresForGame, readScores, scoresFile } from './scores.mjs';
// No import of memory.mjs: the game runner reads this module too and must never open Steve's database.
// The postgame conversation that files a game is debrief.mjs, on the web server.

import { savedReflectionTurns } from './reflection.mjs';

export const MAGIC_ACTIVITY = 'magic_match';
/** How Brad's words during a game open his turn in the postgame, so Steve and extraction can tell them from the Table's. */
export const COACH_PREFIX = 'Brad (your coach, during the game):';
/** How Brad's rating of one of the game's moves opens its turn: his evaluation, kept as his coaching. */
export const RATING_PREFIX = 'Brad (your coach, rating a move):';
export const GAME_ID = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_[a-z]+$/u;

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const readLines = file => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);

/** XMage's history, split by game turn: { 3: { player: 'Steve', lines: [...] } }. */
export function historyByTurn(events) {
  const turns = new Map();
  let current = null;
  for (const event of events) {
    for (const raw of String(event.history || '').split('\n')) {
      const header = raw.match(/^Turn (\d+)(?: \(([^)]*)\))?:/u);
      if (header) {
        const n = Number(header[1]);
        current = turns.get(n) || { player: null, lines: [] };
        if (header[2]) current.player = header[2];
        turns.set(n, current);
        continue;
      }
      const line = raw.replace(/^\s*-\s*/u, '').trim();
      if (line && current && !/^No game events/u.test(line)) current.lines.push(line);
    }
  }
  return turns;
}

/** What Steve's accepted move was, in card names rather than ids. */
export function describeMove(row) {
  // When Brad played the move himself, his move is the one that went in.
  const ok = row.brad_move?.args && !row.brad_move.error ? { move: row.brad_move }
    : [...(row.attempts || [])].reverse().find(attempt => attempt.result === 'ok');
  const args = ok?.move?.args || {};
  const name = id => row.choices?.find(choice => String(choice.id ?? choice.index) === id)?.name ||
    (row.incoming_attackers ?? row.visible_state?.incoming_attackers)?.find(attacker => String(attacker.id) === id)?.name || id;
  const names = list => String(list).split(',').map(id => name(id.trim())).join(', ');
  if (ok?.move?.verb === 'mtg_pass' || args.passed) return 'passed';
  if (args.attackers) return args.attackers === 'all' ? 'attacked with everything' : `attacked with ${names(args.attackers)}`;
  if (args.blockers) return String(args.blockers).split(',').map(pair => {
    const [blocker, attacker] = pair.trim().split(':');
    return `${name(blocker)} blocks ${name(attacker)}`;
  }).join(' · ');
  if (args.amounts) return `split ${args.amounts}`;
  if (args.amount !== undefined) return `chose ${args.amount}`;
  if (args.choice === 'all') return 'chose all';
  if (args.choice) return `chose ${name(args.choice)}`;
  return row.outcome || 'no move';
}

/** His planning for one game turn, in words: the ops that went through, with his reasons. */
export function describePlanning(rows) {
  const lines = [];
  for (const row of rows) {
    for (const a of row.applied || []) {
      // Threat reads and intents name a player, not a ledger entry (2026-12-22: these rendered as "assess undefined").
      const what = a.op === 'assess' ? `read ${a.player} as a ${a.threat} threat`
        : a.op === 'intend' ? `chose to ${a.intent} ${a.player}`
        : a.op === 'promote' ? `promoted ${a.id}`
        : a.op === 'establish' ? `set ${a.id}: ${a.text}${a.kind && a.kind !== 'open' ? ` (${a.kind} ${(a.cards || []).map(c => c.name).join(', ')})` : ''}`
        : a.op === 'revise' ? `revised ${a.id}: ${a.text}`
        : `${{ keep: 'kept', achieve: 'achieved', complete: 'completed', fail: 'failed', abandon: 'abandoned', invalidate: a.ending ? 'invalidated' : 'gave up on' }[a.op] || a.op} ${a.id}`;
      lines.push(`- ${what}${a.why ? `, because ${a.why.replace(/\.$/u, '')}` : ''}`);
    }
  }
  return lines;
}

const whyOf = row => [...(row.attempts || [])].reverse().find(attempt => attempt.result === 'ok')?.parsed?.why?.trim()
  || row.attempts?.at(-1)?.parsed?.why?.trim() || '';

/** The game as a conversation: table and Steve turns, game turn by game turn, then the result and his recap. */
/** One of Brad's ratings as his words: the move (by its decision number), the score, the tags, the better play. */
export function ratingLine(row, decision) {
  const what = decision ? ` (${decision.message} -> ${describeMove(decision)})` : '';
  return [`${RATING_PREFIX} move #${row.n}${what}: ${row.score}/4, ${row.label}.`,
    row.tags?.length ? `Tags: ${row.tags.join(', ')}.` : '', row.better_play ? `Better play: ${row.better_play}.` : '',
    row.note ? `Note: ${row.note}` : ''].filter(Boolean).join(' ');
}

/** Each turn carries the decision numbers (n in decisions.jsonl) it covers, so a memory made from it can be followed back
 * to the decision records (Brad, 2026-12-13: memories are the index; the record is the evidence). */
/**
 * A game conversation's name says how it went (Brad, 2026-12-15: label them won or lost before they reach review):
 * "🏆 Won vs Elven Empire (BG) · autonomous", "🥀 Lost vs …", or "🃏 Played vs …" when there was no winner.
 */
export function matchTitle(meta = {}, result = {}) {
  const head = result?.winner === 'steve' ? '🏆 Won' : result?.winner === 'opponent' ? '🥀 Lost' : '🃏 Played';
  const mode = meta?.run_mode && meta?.workshop ? ` · ${meta.run_mode}` : '';
  return `${head} vs ${opponentsOf(meta)}${mode}`;
}

/** Who he played against: every pod seat's commander or deck (2026-12-22: a pod game named only the first seat's deck). */
export function opponentsOf(meta = {}) {
  const seats = (meta?.pod?.seats ?? []).filter(seat => seat.player && seat.player !== 'Steve');
  if (seats.length > 1) return seats.map(seat => seat.commander || seat.deck || seat.player).join(', ');
  return meta?.opponent_deck || 'the opponent';
}

export function gameConversation(dir, { scores = readScores(scoresFile(path.dirname(dir))) } = {}) {
  const meta = readJson(path.join(dir, 'meta.json'), null);
  if (!meta) throw new Error('That game has no record.');
  const result = readJson(path.join(dir, 'result.json'), null);
  if (!result) throw new Error('That game has not finished.');
  const history = historyByTurn(readLines(path.join(dir, 'events.jsonl')));
  const asked = readLines(path.join(dir, 'decisions.jsonl')).filter(row => row.decided_by === 'steve');
  const plans = readLines(path.join(dir, 'plans.jsonl'));
  // What Brad and Steve said at the table during the game (coaching and autonomous games), at the game turn it was said.
  const talk = readLines(path.join(dir, 'coach.jsonl'));
  const at = line => (line.decision_n ? [line.decision_n] : []);
  const talkTurns = n => talk.filter(line => (line.turn ?? null) === n).map(line => (line.who === 'brad'
    ? { role: 'coach', kind: 'coach', game_turn: n, decisions: at(line), content: `${COACH_PREFIX} ${line.text}` }
    : { role: 'assistant', kind: 'coach_reply', game_turn: n, decisions: at(line), content: line.text }));
  // Brad's ratings (scores.jsonl, the latest per move) join the game as his coaching, after the turn they rate.
  const everyRow = readLines(path.join(dir, 'decisions.jsonl'));
  const ratings = Object.values(latestScoresForGame(scores, path.basename(dir)));
  const ratingTurns = n => ratings.filter(r => everyRow.find(row => row.n === r.n)?.turn === n).sort((a, b) => a.n - b.n)
    .map(r => ({ role: 'coach', kind: 'coach', game_turn: n, decisions: [r.n], content: ratingLine(r, everyRow.find(row => row.n === r.n)) }));
  const recap = fs.existsSync(path.join(dir, 'recap.md')) ? fs.readFileSync(path.join(dir, 'recap.md'), 'utf8').trim() : '';
  const gameTurns = [...new Set([...history.keys(), ...asked.map(row => row.turn), ...plans.map(row => row.turn), ...talk.map(line => line.turn), ...ratings.map(r => everyRow.find(row => row.n === r.n)?.turn)])].filter(Number.isFinite).sort((a, b) => a - b);
  const turns = [...talkTurns(null)];
  for (const n of gameTurns) {
    const events = history.get(n);
    const mine = asked.filter(row => row.turn === n);
    const table = [`Turn ${n}${events?.player ? ` (${events.player})` : ''}:`, ...(events?.lines || []).map(line => `- ${line}`)];
    if (mine.length) {
      table.push('Steve was asked, in order:');
      mine.forEach((row, i) => {
        table.push(`${i + 1}. #${row.n} ${row.message} -> ${describeMove(row)}`);
        for (const entry of row.planning_evidence ?? []) {
          table.push(`- #${row.n} ${entry.id} ${entry.status} (${entry.verification}): ${entry.text}`);
        }
      });
    }
    const decisions = mine.map(row => row.n);
    turns.push({ role: 'table', kind: 'table', game_turn: n, decisions, content: table.join('\n') });
    const reasons = mine.map((row, i) => (whyOf(row) ? `${i + 1}. (#${row.n}) ${whyOf(row)}` : '')).filter(Boolean);
    // On planning rungs his plans for the turn come first, as his own words; Baseline games have none.
    const planned = describePlanning(plans.filter(row => row.turn === n));
    const mineText = planned.length ? [`My plans this turn:`, ...planned, ...(reasons.length ? ['', 'My moves:', ...reasons] : [])] : reasons;
    if (mineText.length) turns.push({ role: 'assistant', kind: 'in_game', game_turn: n, decisions, content: mineText.join('\n') });
    turns.push(...talkTurns(n), ...ratingTurns(n));
  }
  const won = result.winner === 'steve';
  const outcome = won ? 'Steve won' : result.winner === 'opponent' ? 'Steve lost' : 'The winner is unknown';
  const keep = everyRow.find(row => {
    if (!/mulligan/iu.test(row.message)) return false;
    if (row.decided_by === 'brad') return !row.brad_move?.error && row.brad_move?.args?.choice === 'no';
    if (row.decided_by === 'runtime') {
      return row.runtime_move?.warden === 'ACCEPT' && !row.runtime_move.bridge_error && row.runtime_move.args?.choice === 'no';
    }
    return row.attempts?.some(attempt => attempt.result === 'ok' && attempt.move?.args?.choice === 'no');
  });
  const openingHand = keep?.visible_state?.board?.find(player => player.is_you);
  const size = openingHand?.hand_size ?? openingHand?.hand?.length;
  const recorded = [
    meta.run_mode && `Run mode: ${meta.run_mode}.`,
    Number.isInteger(size) && `Recorded opening keep: ${size} card${size === 1 ? '' : 's'} (decision #${keep.n}).`,
  ].filter(Boolean);
  turns.push({ role: 'table', kind: 'result', content: [
    (meta?.pod?.seats ?? []).filter(seat => seat.player && seat.player !== 'Steve').length > 1
      ? `Game over: ${outcome} (${result.end_reason}) in a ${meta.pod.players}-player pod against ${meta.pod.seats.filter(seat => seat.player !== 'Steve').map(seat => `${seat.player} (${seat.commander || seat.deck})`).join(', ')}, with ${meta.deck}.`
      : `Game over: ${outcome} (${result.end_reason}) against ${meta.opponent} playing ${meta.opponent_deck}, with ${meta.deck}.`,
    ...recorded,
  ].join('\n') });
  // The moment-by-moment postgame, once it has run (reflection.mjs): each key moment from the record, then his reflection.
  turns.push(...savedReflectionTurns(dir).map(turn => ({ ...turn, role: turn.role === 'assistant' ? 'assistant' : 'table' })));
  if (recap) turns.push({ role: 'assistant', kind: 'recap', content: recap });
  const title = matchTitle(meta, result);
  return { meta, result, turns, title, summary: `Magic match: ${meta.deck} vs ${meta.opponent_deck} (${meta.mode}) — ${outcome.toLowerCase()}` };
}
