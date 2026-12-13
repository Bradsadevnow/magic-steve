import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { memoryFeelings } from '../public/js/memory-graph.js';

function makeTempWorkspace() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-merge-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

// A game-mind stamp from how up and how down it was: up lifts momentum, down drops it (posture and confidence rest).
const mood = (up, down, confidence = 0.5) => ({ posture: 0.5, momentum: Math.round((0.5 + (up - down) / 2) * 100) / 100, confidence });

test('the link finder suggests merges; approving one keeps every mood, link and tag in one memory', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const links = await load('memory-links');
  const recall = await load('memory-recall');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const happy = mood(0.8, 0.05);
  const wistful = mood(0.3, 0.7);
  const add = (key, fact, affect, extra = {}) => memory.admitFact({ key, fact, affect, sourceScope: 'seed', provenance: 'seeded', ...extra }).id;
  const buddy = add('guitar_hero_buddy', 'The user played Guitar Hero on Expert with a Navy friend.', happy);
  const antics = add('guitar_hero_antics', 'The user did rock-star stage antics while playing Guitar Hero.', happy);
  const lost = add('guitar_hero_lost', 'The user misses playing Guitar Hero the way he used to.', wistful);
  const metal = add('likes_metal', 'The user loves metal.', mood(0.6, 0.05, 0.6));
  const self = add('steve_likes_rhythm_games', 'Steve likes rhythm games.', happy, { provenance: 'steve_self' });
  const goodwill = add('goodwill_quests', 'The user turns Goodwill trips into fantasy quests.', happy);
  const approvedLink = links.addMemoryLink({ from: metal, to: lost, relation: 'related', reason: 'Music.' });

  let reply = {};
  let sent;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    sent = body.messages;
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] });
  });

  reply = {
    links: [
      { from: buddy, to: antics, relation: 'related', strength: 3, reason: 'Same story; merged instead.' },
      { from: metal, to: goodwill, relation: 'context_for', strength: 2, reason: 'Metal is the quest soundtrack.' },
    ],
    merges: [
      { ids: [buddy, antics, lost], fact: '  The user and a Navy friend played Guitar Hero on Expert with rock-star antics, and he misses it.  ', reason: 'One story told three ways.' },
      { ids: [metal, self], fact: 'Mixed subjects.', reason: 'User and Steve cannot merge.' },
      { ids: [goodwill], fact: 'Only one.', reason: 'Too few.' },
      { ids: [metal, 999], fact: 'Unknown memory.', reason: 'Not supplied.' },
      { ids: [metal, goodwill], fact: '', reason: 'No wording.' },
    ],
  };
  assert.deepEqual(await links.suggestMemoryLinks(), { added: 1, merges: 1 });
  assert.match(sent[0].content, /merge/i, 'GPT is asked for merges in the same call as links');
  const [pending] = links.listMemoryMerges();
  assert.deepEqual(pending.ids, [buddy, antics, lost].sort((a, b) => a - b));
  assert.equal(pending.fact, 'The user and a Navy friend played Guitar Hero on Expert with rock-star antics, and he misses it.');
  assert.equal(links.listMemoryMerges().length, 1, 'mixed subjects, single memories, unknown ids and blank wording are dropped');
  assert.ok(!links.listMemoryLinks().some(link => [link.from, link.to].includes(buddy) && [link.from, link.to].includes(antics)),
    'memories suggested for a merge are not also linked');

  // The same group again is not suggested twice.
  reply = { links: [], merges: [{ ids: [lost, antics, buddy], fact: 'Again.', reason: 'Repeat.' }] };
  assert.deepEqual(await links.suggestMemoryLinks(), { added: 0 });

  const result = links.reviewMemoryMerge(pending.id, 'approved');
  assert.equal(result.status, 'approved');
  const merged = memory.getDb().prepare('SELECT * FROM ltm_facts WHERE id = ?').get(result.merged.id);
  assert.equal(merged.status, 'active');
  assert.equal(merged.key, 'guitar_hero_buddy', 'the merged memory keeps the earliest key');
  assert.equal(merged.fact, pending.fact);
  assert.equal(merged.provenance, 'seeded');
  const stamps = memory.memoryMoods(merged);
  assert.equal(stamps.length, 2, 'both distinct mood stamps are kept');
  assert.deepEqual(stamps.map(stamp => stamp.momentum).sort(), [happy.momentum, wistful.momentum].sort());
  for (const id of [buddy, antics, lost]) {
    const old = memory.getDb().prepare('SELECT status, superseded_by FROM ltm_facts WHERE id = ?').get(id);
    if (id === merged.id) continue;
    assert.deepEqual([old.status, old.superseded_by], ['superseded', merged.id], 'the originals stay as replaced memories');
  }
  assert.ok(links.listMemoryLinks().some(link => link.id === approvedLink.id && [link.from, link.to].includes(merged.id)),
    'links of the originals follow the merged memory');
  assert.deepEqual(links.listReplacedMemories().filter(item => item.replacedBy === merged.id).map(item => item.id).sort(), [buddy, antics, lost].sort());
  assert.throws(() => links.reviewMemoryMerge(pending.id, 'dismissed'), /already reviewed/);

  // Recall and the map read every stamp.
  const library = recall.listMemoryLibrary();
  const card = library.find(item => item.id === merged.id);
  assert.equal(card.moods.length, 2);
  const sadNow = recall.moodTint(mood(0.2, 0.75)).lean;
  assert.ok(recall.bestMoodMatch(sadNow, card) > recall.moodMatch(sadNow, card.affect) - 1e-9);
  assert.ok(recall.bestMoodMatch(sadNow, card) > 0.5, 'a sad mood finds the wistful stamp');
  assert.deepEqual(new Set(memoryFeelings(card).feelings), new Set(['surging', 'slipping']), 'the map shows feelings from every stamp');

  assert.throws(() => memory.mergeMemories([metal, self], 'x'), /about Steve/);
  assert.throws(() => memory.mergeMemories([metal], 'x'), /two to four/);
  assert.throws(() => memory.mergeMemories([metal, buddy], 'x'), /changed since/);
});

test('a merged chat memory keeps every reaction tag and adds the feelings of the other stamps', () => {
  const card = {
    reactions: ['assured.read_them_right', 'surging'],
    affect_json: JSON.stringify(mood(0.75, 0.05)),
    moods_json: JSON.stringify([mood(0.3, 0.6)]),
  };
  assert.deepEqual(memoryFeelings(card), { feelings: ['assured.read_them_right', 'surging', 'slipping'], fromMood: false });
  assert.deepEqual(memoryFeelings({ reactions: ['doubting'], affect_json: JSON.stringify(mood(0.8, 0.05)) }).feelings, ['doubting'],
    'an unmerged chat memory still shows only its reactions');
});

test('Find links & merges looks at every unlinked memory in batches, then across the whole library', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const links = await load('memory-links');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const ids = Array.from({ length: 45 }, (_, i) => memory.admitFact({ key: `thing_${i}`, fact: `The user collects thing number ${i}.` }).id);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const sent = JSON.parse(JSON.parse(options.body).messages[1].content);
    calls.push(sent.focus || null);
    const reply = calls.length === 1 ? { links: [{ from: sent.focus[0], to: sent.focus[1], relation: 'related', strength: 3, reason: 'Collections.' }],
      merges: [{ ids: [sent.focus[2], sent.focus[3]], fact: 'The user collects things.', reason: 'Same.' }] } : { links: [], merges: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] });
  });
  const waitDone = async () => { while (links.linkPassStatus()?.running) await new Promise(resolve => setTimeout(resolve, 5)); return links.linkPassStatus(); };

  let finished = null;
  const started = links.startLinkPass({ onDone: status => { finished = status; } });
  assert.deepEqual([started.running, started.total, started.whole], [true, 45, false]);
  assert.equal(links.startLinkPass().busy, true, 'a second press while it runs does not start another');
  const done = await waitDone();
  assert.deepEqual([done.done, done.added, done.merges, done.error], [45, 1, 1, undefined]);
  assert.deepEqual(calls.map(focus => focus.length), [40, 5], 'unlinked memories go 40 at a time');
  assert.equal(new Set(calls.flat()).size, 45);
  assert.equal(finished.running, false);
  assert.equal(links.unlinkedMemoryIds().length, 0);

  const again = links.startLinkPass();
  assert.equal(again.whole, true, 'with nothing unlinked, it looks across the whole library');
  await waitDone();
  assert.equal(calls.at(-1), null);
  assert.ok(ids.length);
});
