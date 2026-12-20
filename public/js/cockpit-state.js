/**
 * Shared cockpit selection context across Play, Cognition, Review, Workshop, Laboratory, Settings,
 * and detachable popout windows (e.g. planner.html).
 *
 * Different workspaces, same underlying evidence:
 * selecting a game, turn, decision, planning call, ledger revision, or snapshot in one view
 * updates every listener in this tab and across popouts via BroadcastChannel.
 */

const STORAGE_KEY = 'magic-steve-cockpit-state-v1';
const CHANNEL_NAME = 'magic-steve-cockpit';

export const WORKSPACES = Object.freeze([
  { id: 'play', label: 'Play', icon: '🃏', question: "What's happening in the game?", view: 'table' },
  { id: 'cognition', label: 'Cognition', icon: '✦', question: 'What is Steve thinking and trying to accomplish?', view: 'knowledge' },
  { id: 'review', label: 'Review', icon: '🔍', question: 'Why did something happen, and what actually happened?', view: 'memory-dreams' },
  { id: 'workshop', label: 'Workshop', icon: '🛠', question: 'How can this deck be improved?', view: 'workshop' },
  { id: 'laboratory', label: 'Laboratory', icon: '📊', question: 'Is the architecture improving performance?', view: 'nerdstats' },
  { id: 'settings', label: 'Settings', icon: '⚙', question: 'How is the system configured?', view: 'settings' },
]);

export const WORKSPACE_BY_VIEW = Object.freeze({
  table: 'play',
  knowledge: 'cognition',
  'memory-dreams': 'review',
  workshop: 'workshop',
  nerdstats: 'laboratory',
  settings: 'settings',
});

const DEFAULT_STATE = Object.freeze({
  activeWorkspace: 'play',
  navCollapsed: false,
  mode: 'live',
  gameId: null,
  turn: null,
  decision: null,
  planningCall: null,
  ledgerRevision: null,
  snapshotId: null,
  inspectorTarget: null,
});

function loadInitialState() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_STATE,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function createCockpitState({ storage = globalThis.localStorage, channel = null } = {}) {
  let state = loadInitialState();
  const listeners = new Set();
  const bc = channel ?? (typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null);

  const persist = () => {
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch { /* quota or privacy mode */ }
  };

  const notify = (patch, source = 'local') => {
    for (const fn of listeners) {
      try { fn(state, patch, source); } catch { /* viewer errors never break sync */ }
    }
  };

  if (bc) {
    bc.addEventListener('message', (event) => {
      const msg = event?.data;
      if (!msg || msg.type !== 'cockpit-state-patch' || !msg.patch) return;
      state = { ...state, ...msg.patch };
      persist();
      notify(msg.patch, 'broadcast');
    });
  }

  return {
    get: () => ({ ...state }),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    update(patch = {}, { broadcast = true } = {}) {
      if (!patch || typeof patch !== 'object') return state;
      let changed = false;
      const clean = {};
      for (const [k, v] of Object.entries(patch)) {
        if (Object.hasOwn(DEFAULT_STATE, k) && state[k] !== v) {
          clean[k] = v;
          changed = true;
        }
      }
      if (!changed) return state;
      state = { ...state, ...clean };
      persist();
      if (broadcast && bc) {
        try { bc.postMessage({ type: 'cockpit-state-patch', patch: clean }); } catch { /* closed channel */ }
      }
      notify(clean, 'local');
      return { ...state };
    },
    resetSelection() {
      return this.update({
        mode: 'live',
        gameId: null,
        turn: null,
        decision: null,
        planningCall: null,
        ledgerRevision: null,
        snapshotId: null,
        inspectorTarget: null,
      });
    },
    close() {
      try { bc?.close?.(); } catch { /* ignore */ }
      listeners.clear();
    },
  };
}

let singleton = null;
export function getCockpitState() {
  if (!singleton) singleton = createCockpitState();
  return singleton;
}
