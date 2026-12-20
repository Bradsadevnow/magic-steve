/**
 * Phase 1 unified application shell controller.
 * Mounts the compact global status bar and collapsible left navigation rail with the six
 * workflow destinations (Play, Cognition, Review, Workshop, Laboratory, Settings) on top of
 * the existing views — zero panel removals and zero server changes.
 */

import { getCockpitState, WORKSPACE_BY_VIEW, WORKSPACES } from './cockpit-state.js';
import { createCognitionWorkspace } from './cognition-workspace.js';

function el(tag, className, text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function initShell({ doc = document, win = window, state = getCockpitState() } = {}) {
  const workspaceEl = doc.getElementById('workspace');
  if (!workspaceEl || doc.querySelector('.shell-rail')) return null;

  doc.body.classList.add('shell-enabled');

  // --- Collapsible left navigation rail (no cluttered top bar!) ---
  const rail = el('nav', 'shell-rail');
  rail.setAttribute('aria-label', 'Primary workspaces');

  const railHead = el('div', 'shell-rail-head');
  const toggleBtn = el('button', 'shell-icon-btn shell-rail-toggle');
  toggleBtn.type = 'button';
  toggleBtn.id = 'shell-rail-toggle';
  toggleBtn.setAttribute('aria-label', 'Toggle navigation rail');
  toggleBtn.title = 'Collapse or expand navigation';
  toggleBtn.textContent = '☰';

  const brand = el('span', 'shell-brand');
  const sparkle = el('span', 'shell-brand-sparkle', '✦');
  sparkle.setAttribute('aria-hidden', 'true');
  brand.append(sparkle, doc.createTextNode('Magic Steve'));
  railHead.append(toggleBtn, brand);
  rail.append(railHead);

  const navButtons = new Map();
  let cognitionMounted = null;
  const ensureCognition = () => {
    if (cognitionMounted) return;
    const host = doc.getElementById('cognition-workspace-host');
    if (host) cognitionMounted = createCognitionWorkspace({ container: host, state });
  };
  for (const ws of WORKSPACES) {
    const btn = el('button', 'shell-nav-btn');
    btn.type = 'button';
    btn.dataset.workspace = ws.id;
    btn.title = `${ws.label} — ${ws.question}`;
    btn.append(el('span', 'shell-nav-icon', ws.icon), el('span', 'shell-nav-label', ws.label));
    btn.addEventListener('click', () => {
      state.update({ activeWorkspace: ws.id });
      const legacyBtn = doc.querySelector(`.view-btn[data-view="${ws.view}"]`);
      if (legacyBtn) legacyBtn.click();
      if (ws.id === 'cognition') ensureCognition();
    });
    navButtons.set(ws.id, btn);
    rail.append(btn);
  }

  const foot = el('div', 'shell-rail-foot');
  foot.id = 'shell-rail-question';
  rail.append(foot);

  doc.body.prepend(rail);

  function render(s) {
    doc.body.classList.toggle('shell-rail-collapsed', Boolean(s.navCollapsed));
    toggleBtn.setAttribute('aria-expanded', String(!s.navCollapsed));

    const active = WORKSPACES.find((w) => w.id === s.activeWorkspace) ?? WORKSPACES[0];
    for (const [id, btn] of navButtons) {
      const on = id === active.id;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-current', on ? 'page' : 'false');
    }
    foot.textContent = active.question;
  }

  toggleBtn.addEventListener('click', () => {
    const cur = state.get();
    state.update({ navCollapsed: !cur.navCollapsed });
  });

  // Keep shell synced if existing view buttons are clicked programmatically or by user.
  for (const legacyBtn of doc.querySelectorAll('.view-btn[data-view]')) {
    legacyBtn.addEventListener('click', () => {
      const mapped = WORKSPACE_BY_VIEW[legacyBtn.dataset.view];
      if (mapped && state.get().activeWorkspace !== mapped) {
        state.update({ activeWorkspace: mapped });
      }
    });
  }

  // Initial sync from current workspace view, then live updates (including BroadcastChannel from popouts).
  const initialView = workspaceEl.dataset?.view;
  if (initialView && WORKSPACE_BY_VIEW[initialView]) {
    state.update({ activeWorkspace: WORKSPACE_BY_VIEW[initialView] }, { broadcast: false });
  }
  if (state.get().activeWorkspace === 'cognition') ensureCognition();
  render(state.get());
  const unsubscribe = state.subscribe((next) => render(next));

  return { state, render, destroy: unsubscribe };
}

if (typeof document !== 'undefined' && document.readyState !== 'loading') {
  initShell();
} else if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => initShell());
}
