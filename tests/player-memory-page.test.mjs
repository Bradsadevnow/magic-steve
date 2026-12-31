import assert from 'node:assert/strict';
import test from 'node:test';
import { memoriesHtml, memoryAction } from '../public/js/player-memory-view.js';

const memory = (id, more = {}) => ({ id, kind: 'said', text: `Note ${id} <b>`, about: [{ id: 'gpt', name: 'GPT' }], at: '2026-12-31T10:00:00Z', game: { id: 'g1', label: 'Pod' }, evidence: [{ who: 'GPT', text: 'I will not attack you' }], ...more });

test('a player’s page counts what they hold, keeps resting notes apart, and never runs what a note says', () => {
  const html = memoriesHtml({ name: 'Craig', holds: 100, memories: [memory('a'), memory('b', { retired: { at: 'x' } })] });
  assert.match(html, /1 of 100/u);
  assert.match(html, /Resting \(1\)/u);
  assert.match(html, /data-revive="b"/u);
  assert.match(html, /Note a &lt;b&gt;/u);
  assert.match(memoriesHtml({ name: 'Craig', memories: [] }), /Nothing yet/u);
});

test('deleting everything asks first, and only a memory’s own buttons do anything', async () => {
  const calls = [], api = async (url, body) => calls.push([url, body]), who = { id: 'gemma', name: 'Craig', api };
  assert.equal(await memoryAction({}, who), null);
  assert.equal(await memoryAction({ unlearn: 'all' }, { ...who, sure: () => false }), null);
  assert.equal(calls.length, 0);
  await memoryAction({ unlearn: 'a' }, who);
  assert.equal(await memoryAction({ revive: 'b' }, who), 'It comes to mind again.');
  assert.deepEqual(calls, [['/api/players/gemma', { forget: 'a' }], ['/api/players/gemma', { revive: 'b' }]]);
});
