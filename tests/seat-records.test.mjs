import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMagicRuntime } from '../server/magic/runtime.mjs';
import { listSeatGames, seatGameFolder, seatGameHidden } from '../server/magic/seat-records.mjs';

const TABLE = '2026-12-31_16-29-14_table_fda8', RECORD = '2026-12-31_16-29-37_knowledge';
function tables(t, { person = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-records-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const chairs = [{ name: 'Gemma', provider: 'local', model: 'g' }, { name: 'Codex', provider: 'agent' }, ...(person ? [{ name: 'Brad', provider: 'person' }] : [])];
  for (const c of chairs) {
    const folder = path.join(root, TABLE, 'seats', c.name, RECORD);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'meta.json'), '{"deck":"Elves"}');
    if (c.provider === 'local') fs.writeFileSync(path.join(folder, 'plans.jsonl'), '{"n":1,"turn":1,"at_decision":1}\n');
  }
  fs.writeFileSync(path.join(root, TABLE, 'table.json'), JSON.stringify({ chairs, format: 'modern', result: { winner: 'Gemma', standings: [{ name: 'Gemma', place: 1 }] } }));
  return root;
}

test('only players who planned are listed, under the name they go by now', t => {
  const root = tables(t), [game, ...more] = listSeatGames(root);
  assert.equal(more.length, 0);
  assert.deepEqual([game.player, game.against, game.won, game.live], ['Craig', ['Codex'], true, false]);
  const history = createMagicRuntime({ dir: root }).history(null, { folder: seatGameFolder(root, game.id) });
  assert.equal(history.plans.length, 1);
  assert.equal(history.table.deck, 'Elves');
});

test('an id can only ever name a real seat’s folder', t => {
  const root = tables(t);
  for (const id of [`${TABLE}~..~${RECORD}`, `..~Gemma~${RECORD}`, `${TABLE}~Gemma~../../x`, `${TABLE}~Nobody~${RECORD}`, `${TABLE}~Gemma`, `${TABLE}~Gemma~${RECORD}~x`]) assert.equal(seatGameFolder(root, id), null, id);
});

test('a live game with a person in it stays covered until it ends', t => {
  const root = tables(t, { person: true }), id = `${TABLE}~Gemma~${RECORD}`;
  assert.equal(seatGameHidden(root, id, TABLE), true);
  assert.equal(seatGameHidden(root, id, null), false);
  assert.equal(listSeatGames(root, { live: TABLE })[0].hidden, true);
});
