// The Planner pop-out (Brad, 2026-12-15): Steve's ledger as its own live window. It follows the running game over the
// cockpit's WebSocket and animates each change: new entries sparkle in, completions burst and move to Done, abandoned
// or invalidated ones slide to Dropped with his reason, revisions flash. With no game running it shows the latest
// game's ledger as of its last planning call.
import { initSparkle, burstFrom } from './sparkle.js';
import { ledgerDiff, plannerModel } from './planner-feed.js';
import { outcomeText } from './task-scheduler.js';

const root = document.getElementById('planner-app');
const ICON = { goal: '🏆', strategy: '🧭', objective: '🎯', plan: '🗺️', task: '✦', policy: '📜' };
const OP_ICON = { established: '✨', revised: '✏️', kept: '🤝', completed: '✅', abandoned: '🪦', invalidated: '💥', failed: '💔' };
let state = { ledger: null, decisions: [], game: null, source: 'none', fx: { added: [], completed: [], dropped: [], revised: [] } };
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
    game: { ...table.game, winner: table.game.result?.winner },
    source: table.active ? 'live' : 'last',
  });
}

function setState(next) {
  const sameGame = next.game?.id && next.game.id === state.game?.id;
  const fx = sameGame ? ledgerDiff(state.ledger, next.ledger) : { added: [], completed: [], dropped: [], revised: [] };
  state = { ...next, fx };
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
    state = { ledger: last?.ledger_after ?? null, decisions: h.decisions ?? [], game: { id: g.id, status: 'finished', winner: g.winner, turns: g.turns, deck: g.deck },
      source: 'last', fx: { added: [], completed: [], dropped: [], revised: [] } };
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

function tree(model) {
  const box = el('section', 'pp-tree');
  box.append(el('h2', null, 'Active plan'));
  const rows = model.tree.filter(e => e.type !== 'strategy' || e.status !== 'active');
  if (!rows.length) box.append(el('p', 'subtext', state.ledger ? 'Nothing active right now.' : 'He sets his plan at the start of his first turn.'));
  for (const e of rows) {
    const cls = ['pp-entry', `type-${e.type}`, `status-${e.status}`];
    if (state.fx.added.includes(e.id)) cls.push('fx-new');
    if (state.fx.revised.includes(e.id)) cls.push('fx-revised');
    if (e.schedule?.status) cls.push(`sched-${e.schedule.status}`);
    const row = el('div', cls.join(' '));
    row.dataset.id = e.id;
    row.style.setProperty('--depth', Math.max(0, e.depth - (e.type === 'policy' ? 0 : 1)));
    const top = el('div', 'pp-entry-top');
    top.append(el('span', 'pp-icon', ICON[e.type] ?? '•'), el('span', 'pp-id', e.id), el('span', 'pp-text', e.text));
    row.append(top);
    const meta = el('div', 'pp-meta');
    if (e.status !== 'active') meta.append(el('span', 'pp-pill closed', e.status));
    if (e.schedule) meta.append(el('span', `pp-pill ${e.schedule.status}`, e.schedule.status === 'ready' ? `ready · ${e.schedule.choices.join(', ')}` : e.schedule.status));
    if (e.schedule?.reason) meta.append(el('span', 'pp-reason', e.schedule.reason));
    if (e.after.length) meta.append(el('span', 'pp-pill after', `after ${e.after.join(', ')}`));
    if (e.kind && e.type === 'policy') meta.append(el('span', 'pp-pill', e.kind));
    if (e.since && e.type !== 'goal') meta.append(el('span', 'pp-since', `T${e.since}`));
    if (meta.childElementCount) row.append(meta);
    if (e.previous && state.fx.revised.includes(e.id)) row.append(el('p', 'pp-was', `was: ${e.previous}`));
    box.append(row);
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

function lastMove() {
  const d = [...state.decisions].reverse().find(x => x.schedule?.outcome);
  if (!d) return null;
  return el('p', 'pp-lastmove', `🗓️ #${d.n}${d.turn ? ` T${d.turn}` : ''}: ${outcomeText(d.schedule.outcome)}`);
}

function render(keepScroll = true) {
  const model = plannerModel(state.ledger, state.decisions);
  const parts = [header()];
  if (state.error) parts.push(el('p', 'mi-error', state.error));
  const s = strategyRibbon(model);
  if (s) parts.push(s);
  const move = lastMove();
  if (move) parts.push(move);
  const grid = el('div', 'pp-grid');
  const left = el('div', 'pp-col');
  left.append(tree(model));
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
