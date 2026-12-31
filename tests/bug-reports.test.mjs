import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FILTERS, reportText } from '../public/js/bug-reports.js';
import { createBugReports } from '../server/magic/bug-reports.mjs';
import { winRecord } from '../server/magic/win-record.mjs';

const TABLE = '2026-12-31_16-29-14_table_fda8', RECORD = '2026-12-31_16-29-37_knowledge';
function setup(t, result = { winner: 'GPT', counts: true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugs-')), at = (...p) => path.join(root, ...p), put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put(at('tables', TABLE, 'table.json'), JSON.stringify({ id: TABLE, finished_at: '2026-12-31T17:00:00Z', result, incidents: result.winner ? [] : [{ seat: 'GPT', kind: 'silent', reason: 'never answered' }],
    chairs: [{ name: 'GPT', deck: 'Elves', deck_id: 'workshop:e' }, { name: 'Gemma', deck: 'Burn', deck_id: 'workshop:b' }, { name: 'Bot', deck: 'Rock', bot: true }], seats: [{ name: 'GPT', record: `seats/GPT/${RECORD}`, error: null }] }));
  put(at('tables', TABLE, 'events.jsonl'), `${JSON.stringify({ n: 4, type: 'flag', seat: 'Gemma', text: 'The stack is wrong', turn: 3, at: '2026-12-31T16:50:00Z' })}\n${JSON.stringify({ n: 5, type: 'talk', text: 'about a "type":"flag"' })}\n{"half`);
  put(at('tables', TABLE, 'seats', 'GPT', RECORD, 'plans.jsonl'), '');
  put(at('tables', TABLE, 'seats', 'GPT', RECORD, 'decisions.jsonl'), `${JSON.stringify({ n: 9, turn: 2, message: 'Attack', outcome: 'chose_after_retry', attempts: [{ result: 'illegal', error: 'p470 is not legal', parsed: { choice: 'p470' } }, { result: 'ok' }] })}\n`);
  put(at('games', '2026-12-20_02-05-40_knowledge', 'meta.json'), JSON.stringify({ deck: 'Elves', workshop: { id: 'e', name: 'Elves' }, opponent: 'cpu' }));
  put(at('games', '2026-12-20_02-05-40_knowledge', 'result.json'), JSON.stringify({ winner: 'opponent', finished_at: '2026-12-20T03:00:00Z' }));
  put(at('games', '2026-12-21_02-05-40_knowledge', 'meta.json'), JSON.stringify({ deck: 'Elves', opponent: 'brad' }));
  put(at('games', '2026-12-21_02-05-40_knowledge', 'result.json'), JSON.stringify({ winner: 'steve' }));
  return { root, bugs: createBugReports({ tables: () => at('tables'), games: () => at('games'), file: () => at('bug-reports.json') }) };
}

test('flags, refused moves and broken seats land in one list, each with its place in the game', async t => {
  const { bugs } = setup(t), [flag, refused] = (await bugs.list()).sort((a, b) => a.kind.localeCompare(b.kind));
  assert.deepEqual([flag.kind, flag.who, flag.turn, flag.text], ['flag', 'Craig', 3, 'The stack is wrong']);
  assert.deepEqual([refused.kind, refused.who, refused.n, refused.link, refused.recovered], ['refused', 'GPT', 9, `${TABLE}~GPT~${RECORD}`, true]);
  assert.match(reportText(flag), /data\/magic\/tables\/2026-12-31_16-29-14_table_fda8/u);
  const look = FILTERS[0][2];
  assert.deepEqual([look(flag), look(refused)], [true, false], 'a move put right on the next try is not what the page opens on');
  const broken = (await setup(t, { winner: null, reason: 'nobody was seen to win' }).bugs.list()).filter(r => r.kind === 'broke');
  assert.deepEqual(broken.map(r => r.text).sort(), ['nobody was seen to win', 'silent: never answered']);
});

test('fixed is remembered, can be taken back, and touches no game', async t => {
  const { root, bugs } = setup(t), before = fs.readFileSync(path.join(root, 'tables', TABLE, 'events.jsonl'), 'utf8'), key = `${TABLE}#4`;
  bugs.mark(key, true);
  assert.equal((await bugs.list()).find(r => r.key === key).fixed, true);
  bugs.mark(key, false);
  assert.equal((await bugs.list()).find(r => r.key === key).fixed, false);
  assert.throws(() => bugs.mark('../x', true));
  assert.equal(fs.readFileSync(path.join(root, 'tables', TABLE, 'events.jsonl'), 'utf8'), before);
});

test('wins count the new tables with the old games, bots and games against Brad left out', async t => {
  const { root } = setup(t), w = await winRecord({ tables: path.join(root, 'tables'), games: path.join(root, 'games') });
  assert.deepEqual(w.players.map(p => [p.name, p.pods.won, p.pods.lost]), [['Craig', 0, 1], ['GPT', 1, 0]]);
  const elves = w.decks.find(d => d.id === 'e');
  assert.deepEqual([elves.pods, elves.duels, elves.played], [{ won: 1, lost: 0 }, { won: 0, lost: 1 }, 2]);
  assert.equal(w.games, 2);
  assert.equal((await winRecord({ tables: path.join(setup(t, { winner: 'GPT', counts: false }).root, 'tables'), games: '' })).games, 0, 'a game where something broke doesn’t count');
});
