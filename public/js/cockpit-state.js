/** The cockpit's pages, and which one is open. Tabs of the same cockpit stay in step through a BroadcastChannel. */

const STORAGE_KEY = 'magic-steve-cockpit-state-v1';
const CHANNEL_NAME = 'magic-steve-cockpit';

export const WORKSPACES = Object.freeze([
  { id: 'table', label: 'Table', icon: '🎴', question: 'Play and watch, in its own tab.', href: '/stream.html', target: 'steve-stream' },
  { id: 'cognition', label: 'Cognition', icon: '✦', question: 'What is this player planning, and why?', view: 'cognition' },
  { id: 'review', label: 'Review', icon: '🔍', question: 'Why did something happen, and what actually happened?', view: 'memory-dreams' },
  { id: 'workshop', label: 'Workshop', icon: '🛠', question: 'How can this deck be improved?', view: 'workshop' },
  { id: 'laboratory', label: 'Laboratory', icon: '📊', question: 'Is the architecture improving performance?', view: 'nerdstats' },
  { id: 'settings', label: 'Settings', icon: '⚙', question: 'How is the system configured?', view: 'settings' },
]);

/** The Bench's live page is a second screen of Cognition. */
export const WORKSPACE_BY_VIEW = Object.freeze({
  table: 'cognition',
  cognition: 'cognition',
  'memory-dreams': 'review',
  workshop: 'workshop',
  nerdstats: 'laboratory',
  settings: 'settings',
});

const DEFAULT_STATE = Object.freeze({
  activeWorkspace: 'cognition',
  navCollapsed: false,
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
