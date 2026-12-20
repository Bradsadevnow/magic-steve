import assert from 'node:assert/strict';
import test from 'node:test';
import { createCockpitState, WORKSPACE_BY_VIEW, WORKSPACES } from '../public/js/cockpit-state.js';
import { buildTimelineItems } from '../public/js/cognition-workspace.js';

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

test('cockpit state defines the six workflow destinations and maps every legacy view', () => {
  assert.deepEqual(WORKSPACES.map((w) => w.id), ['play', 'cognition', 'review', 'workshop', 'laboratory', 'settings']);
  assert.equal(WORKSPACE_BY_VIEW.table, 'play');
  assert.equal(WORKSPACE_BY_VIEW.knowledge, 'cognition');
  assert.equal(WORKSPACE_BY_VIEW['memory-dreams'], 'review');
  assert.equal(WORKSPACE_BY_VIEW.workshop, 'workshop');
  assert.equal(WORKSPACE_BY_VIEW.nerdstats, 'laboratory');
  assert.equal(WORKSPACE_BY_VIEW.settings, 'settings');
});

test('cockpit state syncs selection context across main window and popout via BroadcastChannel', () => {
  const [chanA, chanB] = fakeChannelPair();
  const main = createCockpitState({ storage: fakeStorage(), channel: chanA });
  const popout = createCockpitState({ storage: fakeStorage(), channel: chanB });

  let popoutSeen = null;
  popout.subscribe((s) => { popoutSeen = s; });

  main.update({
    activeWorkspace: 'cognition',
    mode: 'replay',
    gameId: '2026-12-20_02-05-40_knowledge',
    turn: 5,
    decision: 48,
    planningCall: 10,
    ledgerRevision: 12,
  });

  assert.equal(popoutSeen?.activeWorkspace, 'cognition');
  assert.equal(popoutSeen?.mode, 'replay');
  assert.equal(popoutSeen?.decision, 48);
  assert.equal(popoutSeen?.ledgerRevision, 12);

  // Switching workspace preserves selected evidence.
  main.update({ activeWorkspace: 'review' });
  assert.equal(main.get().decision, 48);
  assert.equal(main.get().gameId, '2026-12-20_02-05-40_knowledge');
  assert.equal(popout.get().activeWorkspace, 'review');

  // Rail collapse persists in state without touching selection.
  main.update({ navCollapsed: true });
  assert.equal(main.get().navCollapsed, true);
  assert.equal(main.get().decision, 48);

  main.close();
  popout.close();
});

test('cognition timeline orders newest turn and decision first, with plans before same-decision choices', () => {
  const items = buildTimelineItems({
    plans: [
      { n: 1, turn: 1, at_decision: 2, outcome: 'planned', trigger: { reason: 'required_context_available' } },
      { n: 10, turn: 5, at_decision: 48, outcome: 'partial', trigger: { reason: 'scheduled_review' } },
    ],
    decisions: [
      { n: 2, turn: 1, outcome: 'chose', message: 'Play spells' },
      { n: 48, turn: 5, outcome: 'chose', message: 'Play spells' },
    ],
  });
  assert.deepEqual(items.map((x) => x.key), ['plan:10', 'dec:48', 'plan:1', 'dec:2']);
});
