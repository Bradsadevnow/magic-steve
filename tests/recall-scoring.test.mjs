// Recall scoring: relevance × emotion (mood now × how this message moves him, capped) × salience × repetition.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function setup(t, tuning = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-recall-scoring-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const previous = process.env.STEVE_RECALL_TUNING;
  if (tuning) {
    fs.writeFileSync(path.join(root, 'tuning.json'), JSON.stringify(tuning));
    process.env.STEVE_RECALL_TUNING = path.join(root, 'tuning.json');
  } else {
    delete process.env.STEVE_RECALL_TUNING;
  }
  const memory = await import(pathToFileURL(path.join(root, 'server/memory.mjs')).href);
  const recall = await import(pathToFileURL(path.join(root, 'server/memory-recall.mjs')).href);
  const affect = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  if (previous === undefined) delete process.env.STEVE_RECALL_TUNING; else process.env.STEVE_RECALL_TUNING = previous;
  memory.initMemoryStore();
  affect.initAffect();
  t.after(() => {
    try { memory.getDb().close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { memory, recall, rest: { ...affect.AFFECT_BASELINE } };
}

// Game-mind moods: getting crushed, and on a heater.
const sad = { posture: 0.3, momentum: 0.08, confidence: 0.2 };
const joyful = { posture: 0.8, momentum: 0.92, confidence: 0.75 };

test('relevance adds up label, fact and saved search-phrase points per word, folding plurals', async (t) => {
  const { memory, recall, rest } = await setup(t);
  const both = memory.admitFact({ key: 'favorite_boxer', fact: 'Joe Calzaghe was his favorite boxer.' });
  const factOnly = memory.admitFact({ key: 'gym_notes', fact: 'He watched a boxer train once.' });
  const found = recall.searchMemories('who were the boxers again', {}, null, rest);
  assert.deepEqual(found.details.map(item => item.id), [both.id, factOnly.id], '"boxers" finds "boxer"');
  const top = found.details[0].breakdown;
  assert.deepEqual(top.words, [{ word: 'boxer', parts: ['label', 'fact'], points: 5 }]);
  assert.equal(top.relevance, 5);
  assert.equal(found.details[1].breakdown.relevance, 2);
  assert.equal(top.score, top.relevance * top.emotion * top.salience * top.repetition, 'the score is the product of its parts');
  assert.equal(found.details[0].rawRank, 1);
  assert.equal(found.details[0].rank, 1);
});

test('how the message moves him leans recall, even when his mood is at rest', async (t) => {
  const { memory, recall, rest } = await setup(t);
  const sadOne = memory.admitFact({ key: 'family_loss', fact: 'Family dinners felt quiet after the loss.', affect: sad });
  const happyOne = memory.admitFact({ key: 'family_party', fact: 'Family dinners got loud and silly at the party.', affect: joyful });
  const missing = recall.searchMemories('family dinners', { reaction: 'slipping', intensity: 5 }, null, rest);
  assert.equal(missing.details[0].id, sadOne.id);
  assert.deepEqual(missing.delta, { feeling: 'slipping', strength: 1 });
  assert.ok(missing.details[0].breakdown.feeling > 1.4, 'a strong sad reaction lifts a sad memory');
  const proud = recall.searchMemories('family dinners', { reaction: 'surging', secondaryReaction: 'pressing', intensity: 4 }, null, rest);
  assert.equal(proud.details[0].id, happyOne.id);
  assert.equal(proud.delta.feeling, 'surging, pressing');
  const plain = recall.searchMemories('family dinners', {}, null, rest);
  assert.equal(plain.delta, undefined, 'no appraisal, no feeling');
  assert.ok(plain.details.every(item => item.breakdown.feeling === 1));
});

test('feelings never make an unrelated memory eligible, and mood with feeling is capped', async (t) => {
  const { memory, recall } = await setup(t);
  const unrelated = memory.admitFact({ key: 'rainy_funeral', fact: 'The funeral was rainy and grey.', affect: sad });
  const onTopic = memory.admitFact({ key: 'guitar_hero', fact: 'Guitar Hero got harder after the surgery.', affect: sad });
  const found = recall.searchMemories('guitar hero tonight', { reaction: 'slipping', intensity: 5 }, null, sad);
  assert.deepEqual(found.details.map(item => item.id), [onTopic.id]);
  assert.ok(!found.details.some(item => item.id === unrelated.id) && !found.skipped.some(item => item.id === unrelated.id));
  const parts = found.details[0].breakdown;
  assert.ok(parts.mood * parts.feeling > 2, 'sad mood and sad feeling would stack past the cap…');
  assert.equal(parts.emotion, 2, '…so together they count at most 2×');
});

test('the record lists memories the modifiers pushed out of the top slots', async (t) => {
  const { memory, recall } = await setup(t);
  // Nine on-topic memories: the best match on words is joyful, the rest sad, and Steve is sad.
  // (A strong topic match holds its place against feelings: this one wins on words, but only narrowly.)
  const best = memory.admitFact({ key: 'audio_check', fact: 'Stream audio check went fine.', affect: joyful });
  for (let i = 0; i < 8; i++) memory.admitFact({ key: `stream_note_${i}`, fact: `Stream ${i} ended badly.`, affect: sad });
  const found = recall.searchMemories('stream audio setup', { reaction: 'slipping', intensity: 5 }, null, sad);
  assert.equal(found.details.length, 8);
  assert.ok(!found.details.some(item => item.id === best.id));
  const pushed = found.displaced.find(item => item.id === best.id);
  assert.equal(pushed.rawRank, 1, 'it was first on relevance alone');
  assert.equal(pushed.reason, 'feelings');
});

test('a probe run can tune every number without touching the scorer', async (t) => {
  const { memory, recall, rest } = await setup(t, { fields: { label: 10 }, repetition: 0.5 });
  assert.equal(recall.RECALL_TUNING.fields.label, 10);
  assert.equal(recall.RECALL_TUNING.fields.fact, 2, 'unnamed numbers keep their defaults');
  assert.equal(recall.RECALL_TUNING.repetition, 0.5);
  memory.admitFact({ key: 'favorite_boxer', fact: 'Joe Calzaghe was his favorite boxer.' });
  assert.equal(recall.searchMemories('boxer', {}, null, rest).details[0].breakdown.relevance, 12);
});

// Environment 24: a deck lesson learned against one opponent archetype reaches only that archetype unless Steve said it
// holds against any; an opponent he wasn't told about is unknown, and unknown never means any.
test('deck memory is gated by the opponent archetype it was learned against', async (t) => {
  const { memory, recall, rest } = await setup(t);
  const deck = 'workshop:tron';
  const grounded = (reach) => ({ kind: 'game_premises', game: '2026-12-17_18-00-00_knowledge', checks: [], principles: [], decisionTypes: ['priority'],
    when: 'w', decisionEffect: 'e', reviseIf: 'r', against: { archetype: 'aggro', themes: ['tokens'], reach } });
  const vsAggro = memory.admitFact({ key: 'tron_vs_aggro', fact: 'Tron should keep a blocker before assembling Tron.', category: 'tactics', deckId: deck, catalogCheck: grounded('matchup') }).id;
  const any = memory.admitFact({ key: 'tron_any', fact: 'Tron should fetch the missing Tron land with Map first.', category: 'tactics', deckId: deck, catalogCheck: grounded('any') }).id;
  const brew = memory.admitFact({ key: 'tron_brew', fact: 'Tron plays four Maps.', category: 'tactics', deckId: deck }).id;
  const facing = (archetype) => ({ decisionType: 'priority', visibleCards: [], matchup: { opponent: { disclosed: { archetype } } } });
  const ids = (arch) => {
    const found = recall.searchMemories('tron', { keywords: ['tron'] }, null, rest, { deckId: deck, situated: facing(arch), recallConfig: { algorithm: 'situated' } });
    return { shown: found.memories.map((m) => m.id).sort(), out: Object.fromEntries((found.filteredOut ?? found.filtered_out ?? []).map((f) => [f.id, f.reason])) };
  };
  const aggro = ids('aggro');
  assert.ok([vsAggro, any, brew].every((id) => aggro.shown.includes(id)), 'against Aggro: all three');
  const control = ids('control');
  assert.ok(!control.shown.includes(vsAggro) && control.shown.includes(any) && control.shown.includes(brew));
  assert.equal(control.out[vsAggro], 'other_opponent_archetype');
  const unknown = ids(null);
  assert.ok(!unknown.shown.includes(vsAggro) && unknown.shown.includes(any));
  assert.equal(unknown.out[vsAggro], 'opponent_archetype_unknown');
});
