/**
 * Phase 2: Shared 3-pane Cognition / Planner workspace.
 * - Left:   persistent decision & planning timeline (syncs selection via cockpit-state.js)
 * - Center: glanceable monitoring (Strategy / What Steve is doing / Is it working) + contextual tabs
 * - Right:  on-demand inspector for selected decision, planning call, investigation, or receipt
 */

import { getCockpitState } from './cockpit-state.js';
import { TABLE_CHANNEL, findOpenGameTable, plannerBoardPacket, tableReplayHref } from './table-replay.js';

function h(tag, className = '', text = '') {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null && text !== '') el.textContent = String(text);
  return el;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function activeEntries(ledger, type = null) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  return entries.filter((e) => e.status === 'active' && (!type || e.type === type));
}

function latestText(entry) {
  return entry?.versions?.at(-1)?.text ?? entry?.text ?? '';
}

export function buildTimelineItems(plannerData) {
  const items = [];
  // Real /api/magic/planner response: { timeline: { turns / decisions / plans } }
  if (Array.isArray(plannerData?.timeline)) {
    for (const row of plannerData.timeline) {
      const n = row.n ?? row.decision ?? row.at_decision ?? 0;
      const isPlan = row.kind === 'plan' || row.type === 'plan';
      items.push({
        kind: isPlan ? 'plan' : 'decision',
        key: `${isPlan ? 'plan' : 'dec'}:${n}`,
        turn: row.turn ?? 0,
        decision: n,
        planningCall: isPlan ? (row.planning_call ?? row.n ?? null) : null,
        outcome: row.outcome ?? row.status ?? 'recorded',
        label: row.label ?? row.message ?? (isPlan ? `Plan #${n}` : `#${n} · decision`),
        data: row,
      });
    }
    items.sort((a, b) => (b.turn - a.turn) || (b.decision - a.decision) || (a.kind === 'plan' ? -1 : 1));
    return items;
  }
  if (Array.isArray(plannerData?.timeline?.decisions) || Array.isArray(plannerData?.timeline?.plans)) {
    for (const p of plannerData.timeline.plans ?? []) {
      const n = p.at_decision ?? p.decision ?? p.n ?? 0;
      items.push({
        kind: 'plan',
        key: `plan:${p.n ?? n}`,
        turn: p.turn ?? 0,
        decision: n,
        planningCall: p.n ?? null,
        outcome: p.outcome ?? 'planned',
        label: `Plan #${p.n ?? n} · ${p.trigger?.reason ?? p.reason ?? 'review'}`,
        data: p,
      });
    }
    for (const d of plannerData.timeline.decisions ?? []) {
      items.push({
        kind: 'decision',
        key: `dec:${d.n}`,
        turn: d.turn ?? 0,
        decision: d.n,
        planningCall: null,
        outcome: d.outcome ?? 'unknown',
        label: `#${d.n} · ${d.message ?? d.question ?? 'decision'}`,
        data: d,
      });
    }
    items.sort((a, b) => (b.turn - a.turn) || (b.decision - a.decision) || (a.kind === 'plan' ? -1 : 1));
    return items;
  }
  for (const p of plannerData?.plans ?? []) {
    items.push({
      kind: 'plan',
      key: `plan:${p.n}`,
      turn: p.turn ?? 0,
      decision: p.at_decision ?? 0,
      planningCall: p.n,
      outcome: p.outcome ?? 'planned',
      label: `Plan #${p.n} · ${p.trigger?.reason ?? 'review'}`,
      data: p,
    });
  }
  for (const d of plannerData?.decisions ?? []) {
    items.push({
      kind: 'decision',
      key: `dec:${d.n}`,
      turn: d.turn ?? 0,
      decision: d.n,
      planningCall: null,
      outcome: d.outcome ?? 'unknown',
      label: `#${d.n} · ${d.message ?? d.question ?? 'decision'}`,
      data: d,
    });
  }
  items.sort((a, b) => (b.turn - a.turn) || (b.decision - a.decision) || (a.kind === 'plan' ? -1 : 1));
  return items;
}

export function createCognitionWorkspace({
  container,
  state = getCockpitState(),
  fetcher = fetchJson,
  channel = null,
} = {}) {
  if (!container) return null;

  let games = [];
  let plannerData = null;
  let timeline = [];
  let activeTab = 'overview';
  let selectedKey = null;
  let inspectedLedgerId = null;
  let liveGameId = null;

  const tableChannel = channel ?? (typeof BroadcastChannel === 'function' ? new BroadcastChannel(TABLE_CHANNEL) : null);

  const root = h('div', 'cog-workspace');

  // --- Left pane: Timeline ---
  const leftPane = h('aside', 'cog-pane cog-timeline');
  const leftHead = h('div', 'cog-pane-head');
  leftHead.append(h('h3', 'cog-pane-title', 'Timeline'));
  const leftActions = h('div', 'cog-tabs');
  const demoBtn = h('button', 'cog-tab', '✦ Sample');
  demoBtn.type = 'button';
  demoBtn.title = 'Load read-only Titania / Demonic Tutor sample state for visual inspection';
  const refreshBtn = h('button', 'cog-tab', '↻');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Refresh planner data';
  leftActions.append(demoBtn, refreshBtn);
  leftHead.append(leftActions);

  const leftBody = h('div', 'cog-pane-body');
  const gameSelect = h('select', 'cog-select');
  gameSelect.setAttribute('aria-label', 'Select game');
  const tlList = h('div', 'cog-timeline-list');
  leftBody.append(gameSelect, tlList);
  leftPane.append(leftHead, leftBody);

  // --- Center pane: Monitoring + contextual tabs ---
  const centerPane = h('section', 'cog-pane cog-center');
  const centerHead = h('div', 'cog-pane-head');
  centerHead.append(h('h3', 'cog-pane-title', 'Cognition'));
  const tabsWrap = h('div', 'cog-tabs');
  const tabDefs = [
    ['overview', 'Overview'],
    ['ledger', 'Tasks & Plan'],
    ['investigations', 'Investigations'],
  ];
  const tabBtns = new Map();
  for (const [id, label] of tabDefs) {
    const btn = h('button', `cog-tab${id === activeTab ? ' active' : ''}`, label);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      activeTab = id;
      for (const [k, b] of tabBtns) b.classList.toggle('active', k === activeTab);
      renderCenter();
    });
    tabBtns.set(id, btn);
    tabsWrap.append(btn);
  }
  centerHead.append(tabsWrap);
  const centerBody = h('div', 'cog-pane-body');
  centerPane.append(centerHead, centerBody);

  // --- Right pane: Contextual Inspector ---
  const rightPane = h('aside', 'cog-pane cog-inspector');
  const rightHead = h('div', 'cog-pane-head');
  rightHead.append(h('h3', 'cog-pane-title', 'Inspector'));
  const sendTableBtn = h('button', 'cog-action-btn', 'Send to Table');
  sendTableBtn.type = 'button';
  sendTableBtn.title = 'Send this position to an open idle Game Table';
  sendTableBtn.hidden = true;
  rightHead.append(sendTableBtn);
  const rightBody = h('div', 'cog-pane-body');
  rightPane.append(rightHead, rightBody);

  root.append(leftPane, centerPane, rightPane);
  container.replaceChildren(root);

  function getSelected() {
    return timeline.find((item) => item.key === selectedKey) ?? timeline[0] ?? null;
  }

  function renderTimeline() {
    tlList.replaceChildren();
    if (!timeline.length) {
      tlList.append(h('p', 'cog-muted', 'No recorded decisions or planning calls yet.'));
      return;
    }
    const sel = getSelected();
    for (const item of timeline.slice(0, 120)) {
      const btn = h('button', `cog-tl-row${sel?.key === item.key ? ' active' : ''}`);
      btn.type = 'button';
      const meta = h('div', 'cog-tl-meta');
      const badgeClass = item.kind === 'plan' ? 'cog-badge' : (item.outcome === 'chose' ? 'cog-badge cog-badge--ok' : 'cog-badge');
      meta.append(h('span', badgeClass, item.kind === 'plan' ? `P${item.planningCall}` : `#${item.decision}`));
      meta.append(h('span', '', `T${item.turn}`));
      meta.append(h('span', '', item.outcome));
      btn.append(meta, h('div', 'cog-tl-label', item.label));
      btn.addEventListener('click', () => {
        selectedKey = item.key;
        inspectedLedgerId = null;
        state.update({
          gameId: gameSelect.value || state.get().gameId,
          mode: gameSelect.value && gameSelect.value === liveGameId ? 'live' : 'replay',
          turn: item.turn,
          decision: item.decision,
          planningCall: item.planningCall,
          ledgerRevision: plannerData?.frame?.ledger?.revision ?? plannerData?.overview?.ledger?.revision ?? plannerData?.ledger?.revision ?? state.get().ledgerRevision,
        });
        renderTimeline();
        if (gameSelect.value && gameSelect.value !== '__sample__' && item.decision > 0) {
          loadGame(gameSelect.value, item.decision);
        } else {
          renderInspector();
        }
      });
      tlList.append(btn);
    }
  }

  function renderCenter() {
    centerBody.replaceChildren();
    if (!plannerData) {
      centerBody.append(h('p', 'cog-muted', 'Pick a game on the left to inspect Steve’s strategy, tasks, and investigations.'));
      return;
    }
    const ledger = plannerData.frame?.ledger ?? plannerData.overview?.ledger ?? plannerData.ledger ?? plannerData.plans?.at(-1)?.ledger_after ?? null;
    const strategies = activeEntries(ledger, 'strategy');
    const objectives = activeEntries(ledger, 'objective');
    const plans = activeEntries(ledger, 'plan');
    const tasks = [...activeEntries(ledger, 'task'), ...activeEntries(ledger, 'sequence')];
    const planRows = plannerData.plans ?? [];
    const invCount = planRows.reduce((s, p) => s + (p.investigations ?? []).reduce((a, b) => a + (b.queries?.length ?? 0), 0), 0);
    const partialCount = planRows.filter((p) => p.outcome === 'partial' || (p.rejected?.length ?? 0) > 0).length;

    if (activeTab === 'overview') {
      const strip = h('div', 'cog-kpi-strip');
      for (const [label, val] of [
        ['Strategy', strategies.length ? 'Active' : 'None'],
        [ledger?.sequences ? 'Open sequences' : 'Open tasks', String(tasks.length)],
        ['Deck/Inv queries', String(invCount)],
        ['Plan retries/partial', String(partialCount)],
      ]) {
        const kpi = h('div', 'cog-kpi');
        kpi.append(h('div', 'cog-kpi-label', label), h('div', 'cog-kpi-val', val));
        strip.append(kpi);
      }
      centerBody.append(strip);

      const q1 = h('div', 'cog-q-block');
      q1.append(h('div', 'cog-q-head', 'What is Steve trying to accomplish?'));
      if (strategies.length) {
        for (const s of strategies) q1.append(h('div', 'cog-q-text', latestText(s)));
      } else {
        q1.append(h('div', 'cog-muted', 'No active strategy recorded.'));
      }
      for (const o of objectives) {
        const e = h('div', 'cog-entry cog-clickable');
        e.append(h('span', 'cog-badge', o.id), document.createTextNode(latestText(o)));
        e.addEventListener('click', () => { inspectedLedgerId = o.id; renderInspector(); });
        q1.append(e);
      }
      centerBody.append(q1);

      const q2 = h('div', 'cog-q-block');
      q2.append(h('div', 'cog-q-head', 'What is he doing to accomplish it?'));
      if (!plans.length && !tasks.length) {
        q2.append(h('div', 'cog-muted', ledger?.sequences ? 'No sequence under way.' : 'No open plans or tasks in the active ledger.'));
      }
      for (const p of plans) {
        const e = h('div', 'cog-entry cog-clickable');
        e.append(h('span', 'cog-badge', p.id), document.createTextNode(latestText(p)));
        e.addEventListener('click', () => { inspectedLedgerId = p.id; renderInspector(); });
        q2.append(e);
      }
      for (const t of tasks) {
        const e = h('div', 'cog-entry cog-clickable');
        e.append(h('span', 'cog-badge cog-badge--ok', t.id), document.createTextNode(latestText(t)));
        e.addEventListener('click', () => { inspectedLedgerId = t.id; renderInspector(); });
        q2.append(e);
      }
      centerBody.append(q2);

      const q3 = h('div', 'cog-q-block');
      q3.append(h('div', 'cog-q-head', 'Is it working?'));
      const lastPlan = planRows.at(-1);
      if (lastPlan) {
        const cls = lastPlan.outcome === 'planned' ? 'cog-badge cog-badge--ok'
          : lastPlan.outcome === 'partial' ? 'cog-badge cog-badge--bad'
            : 'cog-badge cog-badge--warn';
        const line = h('div', 'cog-entry');
        line.append(h('span', cls, lastPlan.outcome ?? 'planned'), document.createTextNode(`Latest plan P${lastPlan.n} (T${lastPlan.turn} #${lastPlan.at_decision}) · ${(lastPlan.applied ?? []).length} applied, ${(lastPlan.rejected ?? []).length} rejected`));
        q3.append(line);
      } else {
        q3.append(h('div', 'cog-muted', 'No planning calls recorded yet.'));
      }
      centerBody.append(q3);
      return;
    }

    if (activeTab === 'ledger') {
      const entries = ledger?.entries ?? [];
      if (!entries.length) {
        centerBody.append(h('p', 'cog-muted', 'Ledger is empty.'));
        return;
      }
      for (const entry of entries) {
        const row = h('div', 'cog-entry cog-clickable');
        const cls = entry.status === 'active' ? 'cog-badge cog-badge--ok' : 'cog-badge';
        row.append(h('span', cls, `${entry.id} · ${entry.status}`), document.createTextNode(latestText(entry)));
        const crit = entry.versions?.at(-1)?.criteria;
        if (Array.isArray(crit) && crit.length) {
          row.append(h('pre', 'cog-mono', JSON.stringify(crit)));
        }
        row.addEventListener('click', () => { inspectedLedgerId = entry.id; renderInspector(); });
        centerBody.append(row);
      }
      return;
    }

    if (activeTab === 'investigations') {
      const all = [];
      for (const p of planRows) {
        for (const hop of p.investigations ?? []) {
          for (const q of hop.queries ?? []) all.push({ planN: p.n, turn: p.turn, ...q });
        }
      }
      if (!all.length) {
        centerBody.append(h('p', 'cog-muted', 'No deck or rules investigation queries recorded in this game.'));
        return;
      }
      for (const q of all.reverse()) {
        const row = h('div', 'cog-entry');
        row.append(
          h('span', q.ok === false ? 'cog-badge cog-badge--bad' : 'cog-badge cog-badge--ok', `${q.source}${q.result_id ? ` · ${q.result_id}` : ''}`),
          document.createTextNode(`P${q.planN} T${q.turn} — "${q.query}"`),
        );
        if (q.query_normalization) {
          row.append(h('pre', 'cog-mono', `intent: ${q.query_normalization.intent} | context: ${(q.query_normalization.context_entities ?? []).join(', ') || 'none'}`));
        }
        if (Array.isArray(q.results) && q.results.length) {
          const names = q.results.map((r) => r.authoritative?.name ?? r.name ?? r.id).filter(Boolean);
          row.append(h('pre', 'cog-mono', `candidates: ${names.join(', ')}`));
        }
        centerBody.append(row);
      }
    }
  }

  function appendDrawer(parent, title, text) {
    if (!text) return;
    const details = h('details', 'cog-details');
    details.append(h('summary', '', title), h('pre', 'cog-mono', String(text).slice(0, 6000)));
    parent.append(details);
  }

  function renderLedgerInspector(entry) {
    rightBody.append(h('div', 'cog-q-head', `${entry.id} · ${entry.type} (${entry.status})`));
    rightBody.append(h('div', 'cog-entry', latestText(entry) || '(no text)'));
    const latest = entry.versions?.at(-1) ?? {};
    if (entry.parent) rightBody.append(h('div', 'cog-entry', `Parent: ${entry.parent} · Established T${entry.established_turn ?? '?'}`));
    if (latest.criteria?.length) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Criteria'));
      rightBody.append(h('pre', 'cog-mono', JSON.stringify(latest.criteria, null, 2)));
    }
    if (latest.uses) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Uses ability'));
      rightBody.append(h('pre', 'cog-mono', JSON.stringify(latest.uses, null, 2)));
    }
    if (latest.after?.length) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Depends on (after)'));
      rightBody.append(h('pre', 'cog-mono', latest.after.join(', ')));
    }
    if (entry.ending) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Completion / ending evidence'));
      rightBody.append(h('pre', 'cog-mono', JSON.stringify(entry.ending, null, 2).slice(0, 1200)));
    }
    if (entry.history?.length) {
      appendDrawer(rightBody, `Revision history (${entry.history.length})`, JSON.stringify(entry.history, null, 2));
    }
  }

  function renderInspector() {
    rightBody.replaceChildren();
    if (inspectedLedgerId) {
      const ledger = plannerData?.ledger ?? plannerData?.plans?.at(-1)?.ledger_after ?? null;
      const entry = (ledger?.entries ?? []).find((e) => e.id === inspectedLedgerId);
      if (entry) {
        sendTableBtn.hidden = true;
        renderLedgerInspector(entry);
        return;
      }
      inspectedLedgerId = null;
    }

    const sel = getSelected();
    sendTableBtn.hidden = !sel;
    if (!sel) {
      rightBody.append(h('p', 'cog-muted', 'Click any planning call, decision, or ledger entry to inspect its full rationale, investigations, recall, and receipt.'));
      return;
    }

    if (sel.kind === 'plan') {
      const p = sel.data;
      rightBody.append(h('div', 'cog-q-head', `Plan #${p.n} · T${p.turn} #${p.at_decision}`));
      rightBody.append(h('div', 'cog-entry', `Trigger: ${p.trigger?.reason ?? 'unknown'} · Outcome: ${p.outcome ?? 'unknown'}`));
      if (p.calls?.length) {
        const ms = p.calls.reduce((s, c) => s + (c.latency_ms ?? 0), 0);
        const pt = p.calls.reduce((s, c) => s + (c.prompt_tokens ?? 0), 0);
        const ct = p.calls.reduce((s, c) => s + (c.completion_tokens ?? 0), 0);
        rightBody.append(h('div', 'cog-entry', `Calls: ${p.calls.length} · ${ms}ms · ${pt}+${ct} tok`));
      }
      if (p.digest) {
        rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Observed move digest'));
        rightBody.append(h('pre', 'cog-mono', p.digest));
      }
      if (p.applied?.length) {
        rightBody.append(h('div', 'cog-q-head cog-section-gap', `Applied (${p.applied.length})`));
        rightBody.append(h('pre', 'cog-mono', p.applied.map((a) => `${a.op} ${a.id ?? ''} ${a.text ?? a.why ?? ''}`.trim()).join('\n')));
      }
      if (p.rejected?.length) {
        rightBody.append(h('div', 'cog-q-head cog-section-gap', `Rejected (${p.rejected.length})`));
        rightBody.append(h('pre', 'cog-mono', p.rejected.map((r) => `${r.op?.op ?? 'op'} ${r.op?.id ?? ''}: ${r.error}`).join('\n')));
      }
      const queries = (p.investigations ?? []).flatMap((hop) => hop.queries ?? []);
      if (queries.length) {
        rightBody.append(h('div', 'cog-q-head cog-section-gap', `Investigations (${queries.length})`));
        for (const q of queries) {
          const box = h('div', 'cog-entry');
          box.append(h('span', q.ok === false ? 'cog-badge cog-badge--bad' : 'cog-badge cog-badge--ok', `${q.source}${q.result_id ? ` · ${q.result_id}` : ''}`), document.createTextNode(q.query));
          if (q.query_normalization) {
            box.append(h('pre', 'cog-mono', `intent: ${q.query_normalization.intent} | context: ${(q.query_normalization.context_entities ?? []).join(', ') || 'none'}`));
          }
          if (Array.isArray(q.results) && q.results.length) {
            const lines = q.results.map((r) => {
              const name = r.authoritative?.name ?? r.name ?? r.id ?? '?';
              const rem = r.runtime_grounded?.remaining_in_library;
              const tags = r.derived?.function_tags?.length ? ` [${r.derived.function_tags.join(',')}]` : '';
              return `${name}${rem != null ? ` (lib: ${rem})` : ''}${tags}`;
            });
            box.append(h('pre', 'cog-mono', lines.join('\n')));
          }
          rightBody.append(box);
        }
      }
      appendDrawer(rightBody, 'Raw planning prompt', p.prompt);
      appendDrawer(rightBody, 'Raw latest model reply', p.attempts?.at(-1)?.raw);
      return;
    }

    const d = sel.data;
    const latest = d.attempts?.at(-1) ?? {};
    rightBody.append(h('div', 'cog-q-head', `Decision #${d.n} · T${d.turn}`));
    rightBody.append(h('div', 'cog-entry', d.message ?? d.question ?? 'Decision'));
    rightBody.append(h('div', 'cog-entry', `Outcome: ${d.outcome ?? 'unknown'} · Choice: ${latest.parsed?.choice ?? '—'}`));
    if (latest.parsed?.why) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Recorded rationale'));
      rightBody.append(h('pre', 'cog-mono', latest.parsed.why));
    }
    const receipt = d.receipt ?? (plannerData?.receipts ?? []).find((r) => r.decision === d.n || r.n === d.n) ?? null;
    if (receipt) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Execution receipt'));
      rightBody.append(h('pre', 'cog-mono', JSON.stringify(receipt, null, 2).slice(0, 1200)));
    }
    const recallRow = d.recall ?? (plannerData?.recall ?? []).find((r) => r.decision === d.n || r.at_decision === d.n || r.n === d.n) ?? null;
    if (recallRow) {
      rightBody.append(h('div', 'cog-q-head cog-section-gap', 'Recalled context'));
      rightBody.append(h('pre', 'cog-mono', JSON.stringify(recallRow, null, 2).slice(0, 900)));
    }
    appendDrawer(rightBody, 'Raw decision prompt', d.prompt);
    appendDrawer(rightBody, 'Raw latest model reply', latest.raw);
  }

  sendTableBtn.addEventListener('click', async () => {
    const sel = getSelected();
    if (!sel) return;
    const flash = (msg) => {
      const prev = 'Send to Table';
      sendTableBtn.textContent = msg;
      setTimeout(() => { sendTableBtn.textContent = prev; }, 2200);
    };
    const gameId = gameSelect.value;
    if (gameId === '__sample__') {
      flash('Sample only (no board)');
      return;
    }
    const frameCandidate = plannerData?.frame?.n === sel.decision ? plannerData.frame
      : (sel.kind === 'decision' ? sel.data : (plannerData?.decisions ?? []).find((d) => d.n === sel.decision));
    const packet = frameCandidate ? plannerBoardPacket(gameId, frameCandidate) : null;
    if (packet && tableChannel) {
      const request = `cog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const target = await findOpenGameTable(tableChannel, request);
      if (target) {
        tableChannel.postMessage({ type: 'planner-board', target, request, packet });
        flash(`Sent #${sel.decision}`);
        return;
      }
    }
    // No separate idle Game Table responded: open the replay URL directly in a tab (matches table-replay.js contract).
    const href = tableReplayHref(gameId, sel.decision);
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(href, '_blank', 'noopener');
      flash(`Opened #${sel.decision}`);
    } else {
      flash('No open Table');
    }
  });

  async function loadGame(gameId, pinnedDecision = null) {
    if (!gameId) {
      plannerData = null;
      timeline = [];
      renderTimeline();
      renderCenter();
      renderInspector();
      return;
    }
    try {
      const qs = new URLSearchParams({ id: gameId });
      if (pinnedDecision != null) qs.set('n', String(pinnedDecision));
      plannerData = await fetcher(`/api/magic/planner?${qs}`);
      timeline = buildTimelineItems(plannerData);
      const saved = state.get();
      const targetDecision = pinnedDecision ?? saved.decision;
      const match = timeline.find((item) => targetDecision != null && item.decision === targetDecision && (saved.planningCall == null || item.planningCall === saved.planningCall));
      selectedKey = match?.key ?? timeline[0]?.key ?? null;
      renderTimeline();
      renderCenter();
      renderInspector();
    } catch (e) {
      centerBody.replaceChildren(h('p', 'cog-muted', `Could not load planner data (${e.message}).`));
    }
  }

  async function refresh() {
    try {
      const [recent, live] = await Promise.all([
        fetcher('/api/magic/recent').catch(() => ({ games: [] })),
        fetcher('/api/magic/state').catch(() => null),
      ]);
      liveGameId = live?.game?.id ?? null;
      games = Array.isArray(recent?.games) ? recent.games : (Array.isArray(recent) ? recent : []);
      gameSelect.replaceChildren();
      for (const g of games) {
        const id = g.id ?? g.game_id ?? g;
        const opt = h('option', '', `${id}${id === liveGameId ? ' (LIVE)' : ''}`);
        opt.value = id;
        gameSelect.append(opt);
      }
      const savedId = state.get().gameId;
      const pick = (savedId && games.some((g) => (g.id ?? g.game_id ?? g) === savedId))
        ? savedId
        : (liveGameId ?? (games[0]?.id ?? games[0]?.game_id ?? games[0] ?? ''));
      if (pick) gameSelect.value = pick;
      await loadGame(pick);
    } catch { /* ignore */ }
  }

  function loadSampleState() {
    const sampleId = 'SAMPLE · Titania (T5 #48)';
    plannerData = {
      ledger: {
        revision: 12,
        entries: [
          { id: 'goal1', type: 'goal', status: 'active', established_turn: 1, versions: [{ v: 1, text: 'Win the current game' }] },
          { id: 'strategy1', type: 'strategy', parent: 'goal1', status: 'active', established_turn: 1, versions: [{ v: 1, text: "Establish a land-based engine to fuel Hearthhull's Station abilities and eventually create a lethal board state." }] },
          { id: 'objective1', type: 'objective', parent: 'strategy1', status: 'active', established_turn: 5, versions: [{ v: 1, text: 'Control Titania to recur sacrificed lands and build a board.', criteria: [{ kind: 'control', name: 'Titania, Protector of Argoth', count: 1 }] }], history: [{ op: 'establish', turn: 5, by: 'steve', why: 'Identified via deck-q2 after verifying Demonic Tutor text.' }] },
          { id: 'plan1', type: 'plan', parent: 'objective1', status: 'active', established_turn: 5, versions: [{ v: 1, text: 'Cast Demonic Tutor for Titania, then use future green mana to cast her and recur a graveyard land.' }] },
          { id: 'task1', type: 'task', parent: 'plan1', status: 'active', established_turn: 5, versions: [{ v: 1, text: 'Cast Demonic Tutor and search for Titania, Protector of Argoth.', criteria: [{ kind: 'cast', name: 'Demonic Tutor' }] }], history: [{ op: 'establish', turn: 5, by: 'steve', why: 'Two untapped Swamps available now on main phase.' }] },
        ],
      },
      plans: [
        {
          n: 10,
          turn: 5,
          at_decision: 48,
          outcome: 'planned',
          trigger: { reason: 'scheduled_review' },
          calls: [
            { latency_ms: 4335, prompt_tokens: 4814, completion_tokens: 166 },
            { latency_ms: 6862, prompt_tokens: 4943, completion_tokens: 317 },
            { latency_ms: 7182, prompt_tokens: 5416, completion_tokens: 363 },
          ],
          digest: 'Decision #40 (round 4): cast Harrow\n  Your reasoning at #40: Build land base for Hearthhull.\n  Observed outcome: hand 6 -> 5; battlefield +Swamp, +Swamp, -Swamp; graveyard +Harrow, +Swamp',
          applied: [
            { op: 'keep', id: 'strategy1', why: 'Hearthhull plus land recursion remains the best engine.' },
            { op: 'establish', id: 'objective1', text: 'Control Titania to recur sacrificed lands and build a board.' },
            { op: 'establish', id: 'plan1', text: 'Cast Demonic Tutor for Titania, then use future green mana to cast her.' },
            { op: 'establish', id: 'task1', text: 'Cast Demonic Tutor and search for Titania, Protector of Argoth.' },
          ],
          rejected: [],
          investigations: [
            {
              hop: 1,
              queries: [
                {
                  source: 'deck',
                  result_id: 'deck-q1',
                  ok: true,
                  query: 'Demonic Tutor',
                  query_normalization: { intent: 'exact_card', context_entities: [] },
                  results: [{ authoritative: { name: 'Demonic Tutor' }, runtime_grounded: { remaining_in_library: 0 }, derived: { function_tags: ['tutor'] } }],
                },
                {
                  source: 'deck',
                  result_id: 'deck-q2',
                  ok: true,
                  query: 'cards that return lands from graveyard or create creature tokens',
                  query_normalization: { intent: 'tutor_target', context_entities: [] },
                  results: [
                    { authoritative: { name: 'Titania, Protector of Argoth' }, runtime_grounded: { remaining_in_library: 1 }, derived: { function_tags: ['land_recursion'] } },
                    { authoritative: { name: 'Aftermath Analyst' }, runtime_grounded: { remaining_in_library: 1 }, derived: { function_tags: ['land_recursion'] } },
                    { authoritative: { name: 'Scouring Swarm' }, runtime_grounded: { remaining_in_library: 1 }, derived: { function_tags: ['land_payoff'] } },
                  ],
                },
              ],
            },
          ],
          prompt: '=== SAMPLE PROMPT (READ-ONLY) ===\nRound 5 Precombat Main · Hearthhull, the Worldseed on battlefield (0 charge counters) · Demonic Tutor in hand · 7 untapped lands.',
          attempts: [{ n: 1, raw: '{"ops":[{"op":"keep","id":"strategy1"},{"op":"establish","type":"objective","id":"titania_engine",...}]}' }],
        },
      ],
      decisions: [
        {
          n: 48,
          turn: 5,
          outcome: 'chose',
          message: 'Play spells and abilities',
          attempts: [{ n: 1, parsed: { choice: 'p999', why: 'Cast Demonic Tutor using two untapped Swamps to find Titania, Protector of Argoth (lib: 1/1 confirmed by deck-q2).' }, raw: '{"choice":"p999","why":"Cast Demonic Tutor for Titania, Protector of Argoth."}' }],
          prompt: '=== SAMPLE DECISION PROMPT ===\nDecision: Play spells and abilities\nLEGAL CHOICES:\n  Demonic Tutor (cast, {1}{B}) -> "p999"\n  Tear Asunder (cast, {1}{G}) -> "p17"',
        },
      ],
      receipts: [
        { decision: 48, verdict: 'allowed', action: 'cast Demonic Tutor', payment: 'Swamp, Swamp', auto_tap: false, bridge_status: 'ok' },
      ],
      recall: [
        { decision: 48, deck_memory: 'empty (0 injected)', knowledge: '0 injected (control replay)' },
      ],
    };
    timeline = buildTimelineItems(plannerData);
    selectedKey = timeline[0]?.key ?? null;
    inspectedLedgerId = null;
    if (![...gameSelect.options].some((o) => o.value === '__sample__')) {
      const opt = h('option', '', sampleId);
      opt.value = '__sample__';
      gameSelect.prepend(opt);
    }
    gameSelect.value = '__sample__';
    renderTimeline();
    renderCenter();
    renderInspector();
  }

  gameSelect.addEventListener('change', () => {
    const id = gameSelect.value;
    if (id === '__sample__') {
      loadSampleState();
      return;
    }
    state.update({ gameId: id, mode: id === liveGameId ? 'live' : 'replay' });
    loadGame(id);
  });
  demoBtn.addEventListener('click', () => loadSampleState());
  refreshBtn.addEventListener('click', () => refresh());

  const unsubscribe = state.subscribe((next, _patch, source) => {
    if (source !== 'broadcast') return;
    if (next.gameId && next.gameId !== gameSelect.value && games.some((g) => (g.id ?? g.game_id ?? g) === next.gameId)) {
      gameSelect.value = next.gameId;
      loadGame(next.gameId);
      return;
    }
    const found = timeline.find((item) => next.decision != null && item.decision === next.decision);
    if (found && found.key !== selectedKey) {
      selectedKey = found.key;
      renderTimeline();
      renderInspector();
    }
  });

  refresh();
  return { refresh, loadGame, destroy: () => { unsubscribe(); try { tableChannel?.close?.(); } catch {} } };
}
