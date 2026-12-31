// A game's folder read back as a conversation: the Table's record, Steve's reasons, and Brad's words and ratings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gameConversation, RATING_PREFIX } from '../server/magic/file-game.mjs';

const GAME = '2026-12-13_23-39-42_knowledge';
const line = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** A finished game on disk: two decisions on turn 5 (one rated), Brad's word at #57, the board in the prompt. */
function writeGame(games, { scores = [] } = {}) {
  const folder = path.join(games, GAME);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ deck: 'green-stompy', opponent_deck: 'mono-black', opponent: 'XMage AI', mode: 'knowledge' }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ winner: 'opponent', end_reason: 'player_dead' }));
  fs.writeFileSync(path.join(folder, 'events.jsonl'), line([{ history: 'Turn 5 (Steve):\n - Steve attacks with Scythe Leopard and Civic Wayfinder' }]));
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), line([
    { n: 54, turn: 5, decided_by: 'steve', message: 'Play spells and abilities', choices: [{ id: 'p9', name: 'Forest' }],
      attempts: [{ result: 'ok', move: { args: { choice: 'p9' } }, parsed: { why: 'Land first.' } }] },
    { n: 57, turn: 5, decided_by: 'steve', message: 'Select attackers', prompt: '=== DECISION ===\nSelect attackers\n\n=== BOARD ===\nMage: Squelching Leeches 4/4\nSteve: Scythe Leopard 2/2, Civic Wayfinder 2/2\n\n=== LEGAL CHOICES ===\n...',
      choices: [{ id: 'a1', name: 'Scythe Leopard' }, { id: 'a2', name: 'Civic Wayfinder' }],
      attempts: [{ result: 'ok', move: { args: { attackers: 'a1,a2' } }, parsed: { why: 'Both attack; it trades up.' } }] },
  ]));
  fs.writeFileSync(path.join(folder, 'coach.jsonl'), line([{ turn: 5, decision_n: 57, who: 'brad', text: 'he has a 4/4. you have two 2/2s' }]));
  fs.writeFileSync(path.join(path.dirname(games), 'scores.jsonl'), scores.length ? line(scores) : '');
  return folder;
}

const blunder = { id: 'aaaaaaaa-1111', at: '2026-12-13T23:47:34Z', game: GAME, n: 57, score: 0, label: 'Blunder', tags: ['bad_attack'], better_play: 'hold back and block' };

test('a filed game numbers every decision, says which decisions each turn covers, and carries Brad\'s ratings as coaching', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-evidence-games-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = writeGame(path.join(root, 'games'), { scores: [blunder] });
  const { turns } = gameConversation(folder);
  const table = turns.find((x) => x.kind === 'table');
  assert.match(table.content, /1\. #54 Play spells and abilities -> chose Forest\n2\. #57 Select attackers -> attacked with Scythe Leopard, Civic Wayfinder/u);
  assert.deepEqual(table.decisions, [54, 57]);
  const mine = turns.find((x) => x.kind === 'in_game');
  assert.match(mine.content, /^1\. \(#54\) Land first\.\n2\. \(#57\) Both attack; it trades up\.$/u);
  assert.deepEqual(mine.decisions, [54, 57]);
  const said = turns.find((x) => x.kind === 'coach' && x.content.includes('4/4'));
  assert.deepEqual(said.decisions, [57], 'table talk keeps the decision it was said at');
  const rating = turns.find((x) => x.content.startsWith(RATING_PREFIX));
  assert.equal(rating.kind, 'coach', 'a rating is Brad\'s coaching');
  assert.deepEqual(rating.decisions, [57]);
  assert.equal(rating.content, `${RATING_PREFIX} move #57 (Select attackers -> attacked with Scythe Leopard, Civic Wayfinder): 0/4, Blunder. Tags: bad_attack. Better play: hold back and block.`);
  assert.ok(turns.indexOf(rating) > turns.indexOf(said), 'after the turn it rates');
});

test('a kept hand is grounded in the seat view, not the mulligan offer', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-keep-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = writeGame(path.join(root, 'games'));
  fs.appendFileSync(path.join(folder, 'decisions.jsonl'), line([{
    n: 12, turn: 1, decided_by: 'steve', message: 'Mulligan down to 3 cards?',
    visible_state: { board: [{ name: 'Steve', is_you: true, hand_size: 4 }] },
    attempts: [{ result: 'ok', move: { args: { choice: 'no' } } }],
  }]));
  const ending = gameConversation(folder).turns.find(turn => turn.kind === 'result');
  assert.match(ending.content, /Recorded opening keep: 4 cards \(decision #12\)/u);
});
