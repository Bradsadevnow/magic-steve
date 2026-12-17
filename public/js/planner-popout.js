// The Planner pop-out (Brad, 2026-12-15): Steve's ledger as its own live window. It follows the running game over the
// cockpit's WebSocket and animates each change: new entries sparkle in, completions burst and move to Done, abandoned
// or invalidated ones slide to Dropped with his reason, revisions flash. With no game running it shows the latest
// game's ledger as of its last planning call.
import { initSparkle, burstFrom } from './sparkle.js';
import { ledgerDiff, plannerModel } from './planner-feed.js';
import { outcomeText } from './task-scheduler.js';

const root = document.getElementById('planner-app');
const ICON = { goal: '🏆', strategy: '🧭', objective: '🎯', plan: '🗺️', task: '✦', policy: '📜' };
const OP_ICON = { established: '✨', revised: '✏️', kept: '🤝', promoted: '⬆️', demoted: '⬇️', completed: '✅', abandoned: '🪦', invalidated: '💥', failed: '💔' };
let state = { ledger: null, decisions: [], plans: [], recalls: [], knowledgeRecalls: [], game: null, source: 'none', pinnedDecisionN: null, fx: { added: [], completed: [], dropped: [], revised: [] } };
let updateVersion = 0;
let reconnecting = false;

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

async function getJson(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!data?.ok) throw new Error(data?.error || 'No answer.');
  return data;
}

/** Keep the current ledger at match end and replace it when the next game starts. */
function take(table) {
  updateVersion++;
  const wasReconnecting = reconnecting;
  reconnecting = false;
  if (!table?.game) {
    if (wasReconnecting) render();
    return loadLast();
  }
  setState({
    ledger: table.ledger ? { entries: table.ledger.entries } : null,
    decisions: table.decisions ?? [],
    plans: table.plans ?? [],
    recalls: table.recalls ?? [],
    knowledgeRecalls: table.knowledge_recalls ?? [],
    game: { ...table.game, winner: table.game.result?.winner },
    source: table.active ? 'live' : 'last',
  });
}

function setState(next) {
  const sameGame = next.game?.id && next.game.id === state.game?.id;
  const fx = sameGame ? ledgerDiff(state.ledger, next.ledger) : { added: [], completed: [], dropped: [], revised: [] };
  const pinnedDecisionN = sameGame ? state.pinnedDecisionN : null;
  state = { ...next, pinnedDecisionN, fx };
  render(Boolean(sameGame));
}

async function loadLast() {
  if (state.source === 'last') return;
  const version = updateVersion;
  try {
    const { games } = await getJson('/api/magic/recent');
    const g = games.find(x => x.deck) ?? games[0];
    if (!g) return render();
    const h = await getJson(`/api/magic/history?id=${encodeURIComponent(g.id)}`);
    if (version !== updateVersion) return;
    const last = [...(h.plans ?? [])].reverse().find(p => p.ledger_after);
    state = { ledger: last?.ledger_after ?? null, decisions: h.decisions ?? [], plans: h.plans ?? [], recalls: h.recalls ?? [],
      knowledgeRecalls: h.knowledge_recalls ?? [],
      game: { id: g.id, status: 'finished', winner: g.winner, turns: g.turns, deck: g.deck },
      source: 'last', pinnedDecisionN: null, fx: { added: [], completed: [], dropped: [], revised: [] } };
  } catch (error) {
    if (version !== updateVersion) return;
    state.error = error.message;
  }
  render();
}

function header() {
  const head = el('header', 'pp-head');
  const title = el('div', 'pp-title');
  title.append(el('h1', null, '🗺️ Steve\'s planner'));
  const g = state.game;
  const live = state.source === 'live';
  const badge = el('span', `pp-badge ${live ? 'live' : 'last'}`, live ? '● Live' : '⏸ Last game');
  const sub = g ? [g.deck, g.id?.replace(/_knowledge$/u, '').replace('_', ' '), live ? g.status : g.winner ? (g.winner === 'steve' ? `won${g.turns ? ` T${g.turns}` : ''}` : `lost${g.turns ? ` T${g.turns}` : ''}`) : null]
    .filter(Boolean).join(' · ') : 'No game yet';
  title.append(el('p', 'subtext', sub));
  if (reconnecting) {
    badge.className = 'pp-badge last';
    badge.textContent = 'Reconnecting';
  }
  head.append(title, badge);
  return head;
}

function strategyRibbon(model) {
  const s = model.tree.find(e => e.type === 'strategy' && e.status === 'active');
  if (!s) return null;
  const box = el('section', `pp-strategy${state.fx.added.includes(s.id) ? ' fx-new' : ''}${state.fx.revised.includes(s.id) ? ' fx-revised' : ''}`);
  box.dataset.id = s.id;
  box.append(el('span', 'pp-strategy-label', `🧭 ${s.id}`), el('strong', null, s.text));
  const age = el('p', 'pp-age');
  age.append(el('span', 'pp-age-pill', s.since ? `since T${s.since}` : 'new'), el('span', 'pp-age-pill done', `${s.done_under} done under it`));
  if (s.revisions) age.append(el('span', 'pp-age-pill', `revised ${s.revisions}×`));
  box.append(age);
  return box;
}

function btn(cls, text, onClick) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener?.('click', onClick);
  return b;
}

function tree(model) {
  const box = el('section', 'pp-tree');
  box.append(el('h2', null, 'Active plan'));
  const rows = model.tree.filter(e => e.type !== 'policy' && (e.type !== 'strategy' || e.status !== 'active'));
  if (!rows.length) box.append(el('p', 'subtext', state.ledger ? 'Nothing active right now.' : 'He sets his plan at the start of his first turn.'));
  for (const e of rows) {
    const cls = ['pp-entry', `type-${e.type}`, `status-${e.status}`];
    if (state.fx.added.includes(e.id)) cls.push('fx-new');
    if (state.fx.revised.includes(e.id)) cls.push('fx-revised');
    if (e.schedule?.status) cls.push(`sched-${e.schedule.status}`);
    const row = el('div', cls.join(' '));
    row.dataset.id = e.id;
    row.style.setProperty('--depth', Math.max(0, e.depth - 1));
    const top = el('div', 'pp-entry-top');
    top.append(el('span', 'pp-icon', ICON[e.type] ?? '•'), el('span', 'pp-id', e.id), el('span', 'pp-text', e.text));
    row.append(top);
    const meta = el('div', 'pp-meta');
    if (e.status === 'proposed') meta.append(el('span', 'pp-pill after', 'proposed · needs plan'));
    else if (e.status !== 'active') meta.append(el('span', 'pp-pill closed', e.status));
    if (e.schedule) meta.append(el('span', `pp-pill ${e.schedule.status}`, e.schedule.status === 'ready' ? `ready · ${e.schedule.choices.join(', ')}` : e.schedule.status));
    if (e.schedule?.reason) meta.append(el('span', 'pp-reason', e.schedule.reason));
    if (e.after.length) meta.append(el('span', 'pp-pill after', `after ${e.after.join(', ')}`));
    if (e.since && e.type !== 'goal') meta.append(el('span', 'pp-since', `T${e.since}`));
    if (meta.childElementCount) row.append(meta);
    if (e.previous && state.fx.revised.includes(e.id)) row.append(el('p', 'pp-was', `was: ${e.previous}`));
    box.append(row);
  }
  return box;
}

const VERDICT_LABEL = {
  consistent: '✓ consistent',
  exception_verified: '⚡ exception verified',
  exception_unverified: '⚠ exception unverified',
  exception_denied: '✗ exception denied',
  contradicts: '✗ contradicts',
};

function policiesInline(model) {
  const box = el('section', 'pp-tree pp-policies');
  const activePolicies = model.tree.filter(e => e.type === 'policy');
  const activeTrace = model.activeTrace;
  const trace = activeTrace?.trace ?? null;
  const tracedList = model.tracedDecisions ?? [];

  const head = el('div', 'pp-pol-head');
  head.append(el('h2', null, `📜 Policies · 📡 WireSteve${activePolicies.length ? ` (${activePolicies.length})` : ''}`));
  if (trace) {
    head.append(
      el('span', `ws-mode ws-mode-${trace.policy_mode || 'shadow'}`, trace.policy_mode || 'shadow'),
      el('span', 'ws-mode', `knowledge: ${trace.knowledge_routing || 'both'}`),
    );
  }
  box.append(head);

  if (tracedList.length && activeTrace) {
    const idx = tracedList.findIndex(d => d.n === activeTrace.n);
    const isLive = state.pinnedDecisionN == null;
    const nav = el('div', 'pp-ws-nav');
    const prevBtn = btn('btn sm quiet', '◀', () => {
      if (idx > 0) { state.pinnedDecisionN = tracedList[idx - 1].n; render(); }
    });
    const nextBtn = btn('btn sm quiet', '▶', () => {
      if (idx >= 0 && idx < tracedList.length - 1) { state.pinnedDecisionN = tracedList[idx + 1].n; render(); }
      else { state.pinnedDecisionN = null; render(); }
    });
    const liveBtn = btn(`btn sm quiet${isLive ? ' active' : ''}`, isLive ? '● Live' : '↩ Live', () => {
      state.pinnedDecisionN = null;
      render();
    });
    const labelText = `#${activeTrace.n}${activeTrace.turn ? ` · T${activeTrace.turn}` : ''}${activeTrace.message ? ` · ${activeTrace.message}` : ''}${activeTrace.move ? ` → ${activeTrace.move}` : ''}`;
    nav.append(prevBtn, el('span', 'pp-ws-decision', labelText), nextBtn, liveBtn);
    box.append(nav);
  }

  if (trace) {
    const v = trace.versions || {};
    const verBar = el('div', 'ws-versions');
    for (const pin of [
      trace.resolver_version || 'wiresteve-v1',
      v.state_revision != null ? `state r${v.state_revision}` : null,
      v.observation || null,
      v.ledger_revision != null ? `ledger r${v.ledger_revision}` : (state.ledger?.revision ? `ledger r${state.ledger.revision}` : null),
      v.deck_memory_revision != null ? `mem r${v.deck_memory_revision}` : null,
      Array.isArray(v.knowledge_revisions) ? `knowledge ${v.knowledge_revisions.length} pinned` : null,
    ].filter(Boolean)) {
      verBar.append(el('span', 'ws-pin', pin));
    }
    box.append(verBar);
  } else if (activeTrace) {
    box.append(el('p', 'subtext', 'Recorded before WireSteve — deal a fresh game to stream live MATCH / SKIP / UNKNOWN policy packets.'));
  }

  // Merge active policies with any historical policies recorded on a scrubbed decision's trace.
  const activeIds = new Set(activePolicies.map(p => p.id));
  const historicalFromTrace = (trace?.entries ?? [])
    .filter(te => !activeIds.has(te.id))
    .map(te => ({
      id: te.id, type: 'policy', text: te.text, status: 'closed_since',
      version: te.policy_version, cards: te.cards ?? [],
      authority: te.authority, authority_tier: te.authority_tier,
      priority: te.priority, strength: te.strength, kind: te.kind,
      overridable: te.overridable, bind: te.bind, sources: te.sources ?? [],
      wiresteve: te,
      verdict: (activeTrace?.planCheck ?? []).find(v => v.plan === te.id) ?? null,
    }));
  const rows = [...activePolicies, ...historicalFromTrace];

  if (!rows.length) {
    box.append(el('p', 'subtext', 'No active policies yet — Steve compiles domain principles and tactical constraints here during planning.'));
    return box;
  }

  for (const e of rows) {
    const ws = e.wiresteve;
    const outcomeKey = ws?.outcome ? ws.outcome.toLowerCase() : null;
    const cls = ['pp-entry', 'type-policy', `status-${e.status}`];
    if (outcomeKey) cls.push(`ws-inline-${outcomeKey}`);
    if (state.fx.added.includes(e.id)) cls.push('fx-new');
    if (state.fx.revised.includes(e.id)) cls.push('fx-revised');

    const row = el('div', cls.join(' '));
    row.dataset.id = e.id;
    row.style.setProperty('--depth', 0);

    const top = el('div', 'pp-entry-top pp-pol-top');
    const idRef = ws?.ref || (e.version ? `${e.id}@v${e.version}` : e.id);
    top.append(el('span', 'pp-icon', '📜'), el('span', 'pp-id', idRef), el('span', 'pp-text', e.text));
    if (ws?.outcome) {
      top.append(el('span', `ws-outcome ws-out-${outcomeKey}`, ws.outcome));
    }
    row.append(top);

    const meta = el('div', 'pp-meta');
    if (e.status === 'closed_since') meta.append(el('span', 'pp-pill closed', 'closed later'));
    if (e.authority_tier != null || e.priority != null) {
      const tierLabel = e.authority === 'operator' ? 'T1 OP' : e.authority_tier === 2 ? 'T2 PLAN' : 'T3 PREF';
      meta.append(el('span', `pp-pill ws-tier-${e.authority_tier ?? 2}`, `${tierLabel} · P${e.priority ?? 3}`));
    }
    if (e.strength) meta.append(el('span', `pp-pill ws-str-${e.strength}`, e.strength.toUpperCase()));
    if (e.overridable === false) meta.append(el('span', 'pp-pill ws-lock', '🔒 locked'));
    if (e.kind && e.kind !== 'open') {
      const cardNames = (e.cards ?? []).map(c => c.name || c.id).join(', ');
      meta.append(el('span', 'pp-pill', cardNames ? `${e.kind}: ${cardNames}` : e.kind));
    }
    if (e.bind && e.bind !== 'game') meta.append(el('span', 'pp-pill ws-bind', `bind ${e.bind}`));
    const polScope = ws?.scope ?? e.scope;
    const polWhen = ws?.when ?? e.when ?? [];
    const polUnless = ws?.unless_tags ?? e.unless_tags ?? [];
    if (polScope?.decisions?.length) meta.append(el('span', 'pp-pill', `on ${polScope.decisions.join('/')}`));
    if (polScope?.phases?.length) meta.append(el('span', 'pp-pill', `in ${polScope.phases.join('/')}`));
    if (polWhen.length) meta.append(el('span', 'pp-pill', `when ${polWhen.join(', ')}`));
    if (polUnless.length) meta.append(el('span', 'pp-pill', `unless ${polUnless.join(', ')}`));
    for (const src of e.sources ?? []) meta.append(el('span', 'pp-pill ws-src', src));
    if (e.verdict && e.verdict.verdict !== 'unrelated') {
      meta.append(el('span', `pp-pill verdict-${e.verdict.verdict}`, VERDICT_LABEL[e.verdict.verdict] || e.verdict.verdict));
    }
    if (e.since) meta.append(el('span', 'pp-since', `T${e.since}`));
    if (meta.childElementCount) row.append(meta);

    if (ws?.checks?.length) {
      const checks = el('div', 'ws-checks pp-ws-checks');
      for (const chk of ws.checks) {
        const mark = chk.outcome === 'MATCH' ? '✓' : chk.outcome === 'SKIP' ? '✗' : '·';
        checks.append(el('span', `ws-check ws-chk-${String(chk.outcome || '').toLowerCase()}`, `${mark} ${chk.reason}`));
      }
      row.append(checks);
    }

    if (e.previous && state.fx.revised.includes(e.id)) row.append(el('p', 'pp-was', `was: ${e.previous}`));
    box.append(row);
  }

  if (trace?.exception_audit) {
    const ex = trace.exception_audit;
    const statusKey = String(ex.status || 'unverified').toLowerCase();
    const exBox = el('div', `ws-exception ws-exc-${statusKey}`);
    const exHead = el('div', 'ws-exc-head');
    exHead.append(
      el('strong', null, `⚡ Exception request: ${ex.target_policy}${ex.citing_policy ? ` ← ${ex.citing_policy}` : ''}`),
      el('span', `ws-exc-badge ws-exc-${statusKey}`, (ex.status || 'unverified').toUpperCase()),
    );
    exBox.append(exHead);
    if (ex.why) exBox.append(el('p', 'ws-exc-why', `Claimed: “${ex.why}”`));
    exBox.append(el('p', 'ws-exc-reason', ex.reason || ''));
    const steps = el('div', 'ws-checks');
    for (const c of ex.checks || []) {
      const mark = c.ok === true ? '✓' : c.ok === false ? '✗' : '·';
      const tone = c.ok === true ? 'match' : c.ok === false ? 'skip' : 'unknown';
      steps.append(el('span', `ws-check ws-chk-${tone}`, `${mark} ${c.detail}`));
    }
    exBox.append(steps);
    box.append(exBox);
  }

  if (trace?.compliance?.entries?.length) {
    const comp = trace.compliance;
    const disp = String(comp.overall_disposition || 'ALLOW').toLowerCase();
    const label = comp.overall_disposition === 'HOLD' && !comp.enforced ? 'WOULD HOLD (UNENFORCED)' : comp.overall_disposition;
    const cBox = el('div', `ws-exception ws-comp-${disp}`);
    const cHead = el('div', 'ws-exc-head');
    cHead.append(
      el('strong', null, '🛡️ Pre-execution Compliance'),
      el('span', `ws-exc-badge ws-comp-badge-${disp}`, label),
    );
    cBox.append(cHead);
    const steps = el('div', 'ws-checks');
    for (const item of comp.entries) {
      const tone = item.status?.startsWith('compliant') ? 'match' : item.status === 'unknown' ? 'unknown' : 'skip';
      steps.append(el('span', `ws-check ws-chk-${tone}`, `${item.policy} [${item.disposition}]: ${item.reason}`));
    }
    cBox.append(steps);
    box.append(cBox);
  }

  return box;
}

function shelf(title, items, kind) {
  const box = el('section', `pp-shelf pp-${kind}`);
  box.append(el('h2', null, `${title} · ${items.length}`));
  for (const it of items.slice(0, 12)) {
    const fresh = state.fx[kind === 'done' ? 'completed' : 'dropped'].includes(it.id);
    const row = el('div', `pp-shelf-item${fresh ? ` fx-${kind}` : ''}`);
    row.dataset.id = it.id;
    const top = el('div', 'pp-entry-top');
    top.append(el('span', 'pp-icon', kind === 'done' ? '✅' : it.status === 'invalidated' ? '💥' : '🪦'), el('span', 'pp-id', it.id), el('span', 'pp-text', it.text));
    row.append(top);
    const by = kind === 'done' ? (it.verification === 'confirmed' ? 'engine confirmed' : it.by === 'engine' ? 'engine' : 'his call') : it.by === 'steve' ? 'his call' : it.by ?? '';
    row.append(el('p', 'pp-reason', [it.turn ? `T${it.turn}` : null, by, it.why].filter(Boolean).join(' · ')));
    box.append(row);
  }
  if (items.length > 12) box.append(el('p', 'subtext', `+${items.length - 12} earlier`));
  return box;
}

function feed(model) {
  const box = el('section', 'pp-feed');
  box.append(el('h2', null, 'What changed'));
  let turn;
  for (const f of model.feed.slice(0, 40)) {
    if (f.turn !== turn) { turn = f.turn; box.append(el('h3', 'pp-feed-turn', `Turn ${turn ?? '?'}`)); }
    const row = el('div', `pp-feed-row op-${f.op}`);
    row.append(el('span', 'pp-icon', OP_ICON[f.op] ?? '•'), el('span', 'pp-id', f.id), el('span', 'pp-feed-op', f.op),
      el('span', 'pp-feed-by', f.by === 'steve' ? '' : `(${f.by})`));
    row.append(el('p', 'pp-reason', f.why || f.text));
    box.append(row);
  }
  return box;
}

function recallProvenance() {
  const box = el('section', 'pp-tree pp-provenance');
  box.append(el('h2', null, '🔍 Cognitive Boundary & Recall Provenance'));
  const lastPlan = [...(state.plans ?? [])].reverse().find(p => p.knowledge_recall || p.recall);
  const kr = lastPlan?.knowledge_recall ?? [...(state.knowledgeRecalls ?? [])].reverse().find(k => k.kind === 'planning') ?? null;
  box.append(el('p', 'subtext', `🧭 Planner inputs${lastPlan ? ` (#${lastPlan.n ?? '?'})` : ''}: Board · Rules · Scope-aware Knowledge · Intent Ledger (deck memories excluded)`));
  if (kr?.details?.length) {
    const nodes = new Map((kr.nodes ?? []).map(n => [n.id, n]));
    for (const d of kr.details) {
      const node = nodes.get(d.id);
      const row = el('div', 'pp-entry');
      const top = el('div', 'pp-entry-top');
      top.append(el('span', 'pp-id', d.id), el('span', 'pp-text', node?.title ?? d.id));
      row.append(top);
      const meta = el('div', 'pp-meta');
      if (d.lane) meta.append(el('span', 'pp-pill', `lane: ${d.lane}`));
      if (d.matched_scope) meta.append(el('span', 'pp-pill', `scope: ${d.matched_scope}${d.scope_contribution != null ? ` (${Number(d.scope_contribution).toFixed(2)})` : ''}`));
      if (d.revision != null) meta.append(el('span', 'pp-pill', `r${d.revision}`));
      if (d.conditions_hold?.length) meta.append(el('span', 'pp-pill', `✓ ${d.conditions_hold.join(', ')}`));
      if (meta.childElementCount) row.append(meta);
      box.append(row);
    }
  } else {
    box.append(el('p', 'subtext', 'No scoped knowledge recorded for the latest planning call.'));
  }

  const decRecall = [...(state.recalls ?? [])].reverse().find(r => r.kind === 'decision' && (r.shown?.length || r.selected?.length));
  const lastDec = [...(state.decisions ?? [])].reverse().find(d => d.n === decRecall?.n) ?? state.decisions?.at(-1);
  box.append(el('p', 'subtext', `⚡ Decision Engine inputs${decRecall ? ` (#${decRecall.n})` : ''}: Board · Rules · Knowledge · Applicable Ledger · Situated Deck Memories`));
  if (decRecall?.selected?.length) {
    const cited = new Set(lastDec?.lessons_cited ?? []);
    for (const m of decRecall.selected.slice(0, 6)) {
      const row = el('div', 'pp-entry');
      const top = el('div', 'pp-entry-top');
      top.append(el('span', 'pp-id', `m${m.id}`), el('span', 'pp-text', m.fact || m.reason || `Memory #${m.id}`));
      row.append(top);
      const meta = el('div', 'pp-meta');
      if (m.reason) meta.append(el('span', 'pp-pill', m.reason));
      if (cited.has(`m${m.id}`) || cited.has(String(m.id))) meta.append(el('span', 'pp-pill ready', '✦ cited'));
      if (meta.childElementCount) row.append(meta);
      box.append(row);
    }
  } else {
    box.append(el('p', 'subtext', 'No deck memories supplied at the latest decision.'));
  }
  return box;
}

function lastMove() {
  const d = [...state.decisions].reverse().find(x => x.schedule?.outcome);
  if (!d) return null;
  return el('p', 'pp-lastmove', `🗓️ #${d.n}${d.turn ? ` T${d.turn}` : ''}: ${outcomeText(d.schedule.outcome)}`);
}

function render(keepScroll = true) {
  const model = plannerModel(state.ledger, state.decisions, state.pinnedDecisionN);
  const parts = [header()];
  if (state.error) parts.push(el('p', 'mi-error', state.error));
  const s = strategyRibbon(model);
  if (s) parts.push(s);
  const move = lastMove();
  if (move) parts.push(move);
  const grid = el('div', 'pp-grid');
  const left = el('div', 'pp-col');
  left.append(tree(model), policiesInline(model), recallProvenance());
  const right = el('div', 'pp-col');
  const changes = feed(model);
  right.append(changes, shelf('Done this game', model.done, 'done'), shelf('Dropped', model.dropped, 'dropped'));
  grid.append(left, right);
  const scroll = keepScroll ? root.querySelector('.pp-feed')?.scrollTop ?? 0 : 0;
  parts.push(grid);
  root.replaceChildren(...parts);
  changes.scrollTop = scroll;
  // Celebrate after layout: a burst on each fresh completion, a smaller one on new entries.
  requestAnimationFrame(() => {
    for (const id of state.fx.completed) { const n = root.querySelector(`.pp-done [data-id="${id}"]`); if (n) burstFrom(n, { count: 26 }); }
    for (const id of state.fx.added) { const n = root.querySelector(`[data-id="${id}"]`); if (n) burstFrom(n, { count: 10 }); }
  });
}

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  ws.addEventListener('message', event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.type === 'magic_update') take(msg.table);
    else if (msg.type === 'init' && msg.magic) take(msg.magic);
  });
  ws.addEventListener('close', () => {
    reconnecting = true;
    render();
    setTimeout(connect, 2000);
  });
}

initSparkle();
render();
getJson('/api/magic/state')
  .then(table => { if (updateVersion === 0) take(table); })
  .catch(() => { if (updateVersion === 0) void loadLast(); });
connect();
