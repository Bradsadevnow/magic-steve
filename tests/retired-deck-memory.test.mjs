// Deck memory is retired (D-058, 2026-12-31). The code is gone; whatever it wrote stays in the database, untouched and
// never read into anything Steve sees. Runs on a throwaway copy of the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

test('an old database still opens, and its deck memories are neither changed nor recalled', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-retired-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  for (const f of ['sse.js', 'card-mentions.js']) fs.copyFileSync(path.resolve('public/js', f), path.join(root, 'public/js', f));
  fs.mkdirSync(path.join(root, 'data'));
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  const load = rel => import(pathToFileURL(path.join(root, 'server', rel)).href);
  const memory = await load('memory.mjs');
  t.after(() => {
    try { memory.closeMemoryStore(); } catch { /* already closed */ }
    fs.unlinkSync(path.join(root, 'node_modules'));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  memory.initMemoryStore();
  const mine = memory.admitFact({ key: 'chat_fact', fact: 'Brad likes walls in chess and in Magic.' }).id;
  const parked = memory.admitFact({ key: 'deck_fact', fact: 'Walls hold the ground for the Abzan deck.' }).id;
  memory.closeMemoryStore();

  // What an older version left behind: a deck's own memory, and tables nothing declares any more.
  const file = path.join(root, 'data', 'steve.db');
  const old = new DatabaseSync(file);
  old.prepare("UPDATE ltm_facts SET deck_id = 'workshop:abzan', memory_branch = 'main' WHERE id = ?").run(parked);
  old.exec("CREATE TABLE IF NOT EXISTS knowledge_nodes (id TEXT, title TEXT); INSERT INTO knowledge_nodes (id, title) VALUES ('k_pressure', 'Pressure')");
  const before = JSON.stringify(old.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(parked));
  old.close();

  memory.initMemoryStore();
  const { searchMemories, listMemoryLibrary } = await load('memory-recall.mjs');
  const found = searchMemories('walls', { keywords: ['walls', 'ground'] });
  assert.deepEqual(found.memories.map(m => m.id), [mine], 'chat recalls its own memory and never the deck\'s');
  assert.ok(!listMemoryLibrary().some(m => m.id === parked && m.recallEligible));
  const consolidation = await load('consolidation.mjs');
  assert.equal(consolidation.getConsolidation().waiting.memories, 1, 'his nights leave it out too');
  memory.closeMemoryStore();

  const after = new DatabaseSync(file);
  assert.equal(JSON.stringify(after.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(parked)), before, 'the row is exactly as it was');
  assert.equal(after.prepare("SELECT title FROM knowledge_nodes WHERE id = 'k_pressure'").get().title, 'Pressure');
  after.close();
});
