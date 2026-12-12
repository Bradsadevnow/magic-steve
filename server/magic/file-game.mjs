// Files a finished game into Steve's memory path, the same way Save for training files a chat:
// as a saved conversation that waits in the cockpit for Brad to extract and review.
//
// Evidence and interpretation stay apart. "Table" turns are XMage's record of what happened,
// written by the runtime. Steve's turns hold his own words: the reason he gave at each decision
// (in_game), numbered to match the table's list of what he was asked, and his postgame recap
// (recap). Extraction may quote Steve's turns only.
import fs from 'node:fs';
import path from 'node:path';
// No import of memory.mjs: the game runner reads this module too and must never open Steve's database.

export const MAGIC_ACTIVITY = 'magic_match';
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
  const ok = [...(row.attempts || [])].reverse().find(attempt => attempt.result === 'ok');
  const args = ok?.move?.args || {};
  const name = id => row.choices?.find(choice => choice.id === id)?.name || id;
  const names = list => String(list).split(',').map(id => name(id.trim())).join(', ');
  if (ok?.move?.verb === 'mtg_pass' || args.passed) return 'passed';
  if (args.attackers) return args.attackers === 'all' ? 'attacked with everything' : `attacked with ${names(args.attackers)}`;
  if (args.blockers) return `blocked: ${args.blockers}`;
  if (args.amounts) return `split ${args.amounts}`;
  if (args.amount !== undefined) return `chose ${args.amount}`;
  if (args.choice === 'all') return 'chose all';
  if (args.choice) return `chose ${name(args.choice)}`;
  return row.outcome || 'no move';
}

const whyOf = row => [...(row.attempts || [])].reverse().find(attempt => attempt.result === 'ok')?.parsed?.why?.trim()
  || row.attempts?.at(-1)?.parsed?.why?.trim() || '';

/** The game as a conversation: table and Steve turns, game turn by game turn, then the result and his recap. */
export function gameConversation(dir) {
  const meta = readJson(path.join(dir, 'meta.json'), null);
  if (!meta) throw new Error('That game has no record.');
  const result = readJson(path.join(dir, 'result.json'), null);
  if (!result) throw new Error('That game has not finished.');
  const history = historyByTurn(readLines(path.join(dir, 'events.jsonl')));
  const asked = readLines(path.join(dir, 'decisions.jsonl')).filter(row => row.decided_by === 'steve');
  const recap = fs.existsSync(path.join(dir, 'recap.md')) ? fs.readFileSync(path.join(dir, 'recap.md'), 'utf8').trim() : '';
  const gameTurns = [...new Set([...history.keys(), ...asked.map(row => row.turn)])].filter(Number.isFinite).sort((a, b) => a - b);
  const turns = [];
  for (const n of gameTurns) {
    const events = history.get(n);
    const mine = asked.filter(row => row.turn === n);
    const table = [`Turn ${n}${events?.player ? ` (${events.player})` : ''}:`, ...(events?.lines || []).map(line => `- ${line}`)];
    if (mine.length) {
      table.push('Steve was asked, in order:');
      mine.forEach((row, i) => table.push(`${i + 1}. ${row.message} -> ${describeMove(row)}`));
    }
    turns.push({ role: 'table', kind: 'table', game_turn: n, content: table.join('\n') });
    const reasons = mine.map((row, i) => (whyOf(row) ? `${i + 1}. ${whyOf(row)}` : '')).filter(Boolean);
    if (reasons.length) turns.push({ role: 'assistant', kind: 'in_game', game_turn: n, content: reasons.join('\n') });
  }
  const won = result.winner === 'steve';
  const outcome = won ? 'Steve won' : result.winner === 'opponent' ? 'Steve lost' : 'The winner is unknown';
  turns.push({ role: 'table', kind: 'result', content: `Game over: ${outcome} (${result.end_reason}) against ${meta.opponent} playing ${meta.opponent_deck}, with ${meta.deck}.` });
  if (recap) turns.push({ role: 'assistant', kind: 'recap', content: recap });
  const title = `🃏 ${won ? 'Won' : result.winner === 'opponent' ? 'Lost' : 'Played'} vs ${meta.opponent_deck}`;
  return { meta, result, turns, title, summary: `Magic match: ${meta.deck} vs ${meta.opponent_deck} (${meta.mode}) — ${outcome.toLowerCase()}` };
}

/** Saves the game as a conversation for training. Filing the same game twice returns the first archive. */
export function fileGame(dir, { db, now = () => new Date() }) {
  const id = path.basename(dir);
  if (!GAME_ID.test(id)) throw new Error('That is not a game record.');
  const sessionId = `magic:${id}`;
  const existing = db.prepare('SELECT id FROM training_exchanges WHERE session_id = ?').get(sessionId);
  if (existing) return { archiveId: existing.id, alreadyFiled: true };
  const game = gameConversation(dir);
  const at = now().toISOString();
  const activity = { activity_id: MAGIC_ACTIVITY, activity_run_id: id, activity_context_id: null };
  const insert = db.prepare(`INSERT INTO stm_turns (session_id, role, content, pose, raw_output, token_est, consolidated,
    created_at, activity_id, activity_run_id, activity_context_id, conversation_title, clear_disposition)
    VALUES (?, ?, ?, 'neutral', '', ?, 1, ?, ?, ?, NULL, ?, 'saved_for_training')`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const archived = game.turns.map(turn => {
      const row = insert.run(sessionId, turn.role, turn.content, Math.ceil(turn.content.length / 4), at,
        MAGIC_ACTIVITY, id, game.title);
      return {
        id: Number(row.lastInsertRowid), session_id: sessionId, role: turn.role, content: turn.content, created_at: at,
        activity_id: MAGIC_ACTIVITY, activity_run_id: id, activity_context_id: null, conversation_title: game.title,
        kind: turn.kind, game_turn: turn.game_turn ?? null,
        activity: { ...activity, context: { summary: game.summary } },
      };
    });
    const saved = db.prepare(`INSERT INTO training_exchanges (session_id, source_turn_ids, activity_refs_json, turns_json, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(sessionId, JSON.stringify(archived.map(turn => turn.id)), JSON.stringify([activity]),
      JSON.stringify(archived), at);
    db.exec('COMMIT');
    return { archiveId: Number(saved.lastInsertRowid), alreadyFiled: false, turns: archived.length, title: game.title };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
