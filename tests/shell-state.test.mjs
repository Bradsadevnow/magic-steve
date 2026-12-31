import assert from 'node:assert/strict';
import test from 'node:test';
import { createCockpitState, WORKSPACE_BY_VIEW, WORKSPACES } from '../public/js/cockpit-state.js';
import { byPlayer } from '../public/js/cognition.js';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

function fakeChannelPair() {
  const aListeners = new Set();
  const bListeners = new Set();
  const make = (mine, other) => ({
    addEventListener: (type, fn) => { if (type === 'message') mine.add(fn); },
    postMessage: (data) => { for (const fn of other) fn({ data }); },
    close: () => { mine.clear(); },
  });
  return [make(aListeners, bListeners), make(bListeners, aListeners)];
}

test('the cockpit has six places, and the Table opens in its own tab', () => {
  assert.deepEqual(WORKSPACES.map((w) => w.id), ['table', 'cognition', 'memory', 'workshop', 'laboratory', 'settings']);
  assert.equal(WORKSPACES[0].href, '/stream.html');
  for (const w of WORKSPACES.slice(1)) assert.equal(WORKSPACE_BY_VIEW[w.view], w.id);
  assert.equal(WORKSPACE_BY_VIEW.table, 'cognition', 'the Bench’s live page belongs to Cognition');
});

test('the open page and the folded rail follow between tabs', () => {
  const [chanA, chanB] = fakeChannelPair();
  const main = createCockpitState({ storage: fakeStorage(), channel: chanA });
  const other = createCockpitState({ storage: fakeStorage(), channel: chanB });
  let seen = null;
  other.subscribe((s) => { seen = s; });
  main.update({ activeWorkspace: 'workshop', navCollapsed: true, nonsense: 1 });
  assert.deepEqual(seen, { activeWorkspace: 'workshop', navCollapsed: true });
  main.close();
  other.close();
});

test('Cognition groups a table’s games by who planned them, and keeps the Bench apart', () => {
  const players = byPlayer({
    seats: [{ id: 'a~GPT~1', player: 'GPT', against: ['Craig'], won: true, live: false, started_at: '2026-12-31T16:00:00Z' }, { id: 'a~Craig~1', player: 'Craig', against: ['GPT'], won: false, live: true }],
    games: [{ id: '2026-12-20_02-05-40_knowledge', deck: 'Elves', winner: 'steve' }],
  });
  assert.deepEqual([...players.keys()], ['GPT', 'Craig', 'Bench']);
  assert.match(players.get('GPT')[0].label, /vs Craig · 🏆 won/u);
  assert.match(players.get('Craig')[0].label, /live now/u);
  assert.equal(players.get('Bench')[0].id, '2026-12-20_02-05-40_knowledge');
});
