// Meaning search (2026-12-22): it says when it is off, and when on it finds a memory that shares no words.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function sandbox(t, { model = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-applies-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  for (const f of ['sse.js', 'card-mentions.js']) fs.copyFileSync(path.resolve('public/js', f), path.join(root, 'public/js', f));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  // The sandbox's server resolves packages (sqlite-vec, the embedding library) from the repo's node_modules.
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  if (model) fs.cpSync(model, path.join(root, 'data', 'embedding-model'), { recursive: true });
  let cleanup = null;
  t.after(() => {
    try { cleanup?.(); } catch { /* ignore */ }
    fs.unlinkSync(path.join(root, 'node_modules'));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { root, load: rel => import(pathToFileURL(path.join(root, 'server', rel)).href), onCleanup: fn => { cleanup = fn; } };
}

test('meaning search reports itself: off without the model, then on and finding a memory that shares no words with the question', async t => {
  const off = sandbox(t);
  const offMemory = await off.load('memory.mjs');
  const offRecall = await off.load('memory-recall.mjs');
  offMemory.initMemoryStore();
  off.onCleanup(() => offMemory.closeMemoryStore());
  offMemory.admitFact({ key: 'k', fact: 'Brad has a kitten.' });
  const status = offRecall.memoryIndexStatus();
  assert.equal(status.ready, false);
  assert.match(status.reason ?? '', /embedding model is not in data\/embedding-model|Vector search is not available/u);

  const model = [path.resolve('data/embedding-model'), path.resolve('../../data/embedding-model')].find(dir => fs.existsSync(dir));
  if (!model) { t.skip('NO EMBEDDING MODEL on this machine: semantic recall is unproven here'); return; }
  const on = sandbox(t, { model });
  const memory = await on.load('memory.mjs');
  const recallMod = await on.load('memory-recall.mjs');
  memory.initMemoryStore();
  on.onCleanup(() => memory.closeMemoryStore());
  if (!memory.hasVectorSearch()) { t.skip('NO VECTOR SEARCH in this SQLite build: semantic recall is unproven here'); return; }
  const admit = (key, fact) => memory.admitFact({ key, fact });
  const cat = admit('cat', 'Brad has a pet cat.');
  const boxer = admit('boxer', 'Joe Calzaghe was his favorite boxer.');
  const pizza = admit('pizza', 'He burned a frozen pizza at midnight.');
  await recallMod.refreshMemoryIndex();
  assert.equal(recallMod.memoryIndexStatus().ready, true, 'every memory indexed');
  const question = 'Tell me about my kitty';
  const vector = await recallMod.prepareMemoryQuery(question);
  assert.ok(vector, 'the question was embedded');
  const found = recallMod.searchMemories(question, null, vector, null);
  assert.equal(found.meaning.used, true);
  assert.equal(found.meaning.unindexed, 0);
  assert.deepEqual(found.details.map(d => [d.id, d.matches]), [[cat.id, 0]], 'only the cat comes back, and by meaning alone');
  assert.ok(![boxer.id, pizza.id].some(id => found.memories.some(m => m.id === id)));
});

test('legends are found by the short names they go by', async () => {
  const { cardMatcher } = await import('../public/js/card-mentions.js');
  const m = cardMatcher(['Felothar the Steadfast', 'Baldin, Century Herdmaster', 'Wall of Limbs', 'Kaalia of the Vast', 'Ob Nixilis, the Hate-Twisted', 'Ob Nixilis, Unshackled']);
  assert.deepEqual(m.names("Felothar's sacrifice ability and Baldin's attack"), ['Felothar the Steadfast', 'Baldin, Century Herdmaster']);
  assert.deepEqual(m.names('Kaalia swings'), [], '"X of the Y" is not a title');
  assert.deepEqual(m.names('Ob Nixilis arrives'), [], 'a short name two cards share names neither');
});
