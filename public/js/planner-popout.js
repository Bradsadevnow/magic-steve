import { plannerModel } from './planner-feed.js';
import { outcomeText, renderWireSteve } from './task-scheduler.js';
import { TABLE_CHANNEL, findOpenGameTable, plannerBoardPacket } from './table-replay.js';

const root = document.getElementById('planner-app');
const params = new URLSearchParams(location.search);
// Steve vs. Steven (2026-12-18): ?seat=steven follows Steven's game; ?split=1 shows both seats side by side.
const seat = params.get('seat') === 'steven' ? 'steven' : 'steve';
const split = params.get('split') === '1';
const embedded = params.get('embed') === '1';
const seatName = seat === 'steven' ? 'Steven' : 'Steve';
document.body?.classList.add('pp-seat-' + seat);
if (embedded) document.body?.classList.add('pp-embedded');
const unavailable = 'Unavailable in this recording.';
const labels = { goal: 'Goal', strategy: 'Strategy', objective: 'Objective', plan: 'Plan', task: 'Task', sequence: 'Sequence', policy: 'Policy' };
const state = {
  games: [], live: null, game: params.get('game'), pinned: Number(params.get('decision')) || null,
  timeline: [], frame: null, loading: false, error: null, reconnecting: false, tactical: params.get('tactical') ?? 'both',
};
let requestVersion = 0;
let refreshTimer;
let liveStamp = '';
let overviewStamp = '';
let livePacketVersion = 0;
const openPasses = new Set();
let boardChannel;
let boardTarget;

function followOnTable() {
  if (seat === 'steven') return;   // the Game Table shows Steve's seat
  const packet = plannerBoardPacket(state.loadedGame, state.frame);
  if (boardTarget && packet) boardChannel.postMessage({ type: 'planner-board', target: boardTarget, ...packet });
}

async function sendToOpenTable() {
  if (state.sendingBoard || !plannerBoardPacket(state.loadedGame, state.frame)) return;
  if (typeof BroadcastChannel !== 'function') {
    state.boardNotice = 'This browser cannot share a board between tabs.';
    return render();
  }
  boardChannel ??= new BroadcastChannel(TABLE_CHANNEL);
  boardChannel.unref?.();
  state.sendingBoard = true;
  state.boardNotice = 'Looking for an idle Game Table…';
  render();
  const request = crypto.randomUUID();
  boardTarget = await findOpenGameTable(boardChannel, request);
  const packet = plannerBoardPacket(state.loadedGame, state.frame);
  if (boardTarget && packet) {
    const confirmed = await new Promise(resolve => {
      const timer = setTimeout(() => finish(false), 800);
      const ack = ({ data }) => {
        if (data?.type === 'planner-board-ack' && data.request === request && data.target === boardTarget) finish(true);
      };
      function finish(ok) {
        clearTimeout(timer);
        boardChannel.removeEventListener('message', ack);
        resolve(ok);
      }
      boardChannel.addEventListener('message', ack);
      boardChannel.postMessage({ type: 'planner-board', target: boardTarget, request, activate: true, ...packet });
    });
    if (!confirmed) boardTarget = null;
    else if (state.frame?.n !== packet.frame.n || state.loadedGame !== packet.game) followOnTable();
    state.boardNotice = confirmed ? 'Sent to your open Game Table.' : 'The Game Table is no longer available.';
  } else {
    boardTarget = null;
    state.boardNotice = 'Open Game Table in an idle cockpit tab, then try again.';
  }
  state.sendingBoard = false;
  render();
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

const overviewHost = el('div', 'pp-overview-host');
const sub = text => el('p', 'subtext', text);
const tag = text => el('span', 'pp-pill', text);
const human = text => String(text ?? '').replaceAll('_', ' ');
const gameName = game => [game.deck, game.opponent_deck && 'vs ' + game.opponent_deck, game.winner === 'steve' ? 'Won' : game.winner === 'opponent' ? 'Lost' : null].filter(Boolean).join(' ') || game.id;
const btn = (text, run, disabled = false) => {
  const button = el('button', 'btn sm quiet', text);
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', run);
  return button;
};

async function getJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || 'Planner data is unavailable.');
  return data;
}

const pauseControls = el('div', 'pp-pause-controls');
const pauseButton = btn('⏸ Pause', () => changePause('pause'));
const resumeButton = btn('▶ Resume', () => changePause('resume'));
const pauseStatus = el('span', 'pp-pause-status');
pauseStatus.setAttribute('role', 'status');
pauseButton.title = 'Pause at Steve’s next decision';
pauseControls.append(pauseButton, resumeButton, pauseStatus);

function renderPauseControls() {
  const live = state.live;
  const belongsToLive = !state.game || state.game === live?.id;
  const controls = state.liveControls;
  pauseControls.hidden = seat !== 'steve' || !belongsToLive || !live?.active || !controls?.can_pause;
  const paused = Boolean(controls?.paused);
  pauseButton.hidden = paused;
  resumeButton.hidden = !paused;
  pauseButton.disabled = resumeButton.disabled = Boolean(state.changingPause || state.reconnecting);
  const at = controls?.paused_at;
  pauseStatus.textContent = state.pauseError || (paused ? (at != null ? `Paused at #${at}` : 'Pausing at next decision…') : '');
}

async function changePause(action) {
  if (pauseControls.hidden || state.changingPause || state.reconnecting) return;
  const game = state.live?.id;
  const version = livePacketVersion;
  state.changingPause = true;
  state.pauseError = null;
  renderPauseControls();
  try {
    const data = await getJson('/api/magic/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: game }),
    });
    if (version === livePacketVersion) take(data);
  } catch (error) {
    if (state.live?.id === game) state.pauseError = error.message;
  } finally {
    state.changingPause = false;
    renderPauseControls();
  }
}

function deepLink(game, n = null) {
  const query = new URLSearchParams({ game });
  if (n != null) query.set('decision', n);
  if (seat === 'steven') query.set('seat', 'steven');
  if (embedded) query.set('embed', '1');
  if (state.tactical !== 'both') query.set('tactical', state.tactical);
  return '/planner.html?' + query;
}

function select(game, n = null) {
  if (game && game !== state.loadedGame) state.timeline = [];
  state.game = game;
  state.pinned = n;
  state.frame = null;
  state.announceBoard = Boolean(game) && seat === 'steve';
  if (!game && boardTarget) {
    boardChannel.postMessage({ type: 'planner-board-live', target: boardTarget });
    boardTarget = null;
    state.boardNotice = '';
  }
  history.replaceState(null, '', game ? deepLink(game, n) : '/planner.html' + seatQuery());
  load();
}

async function load() {
  const game = state.game ?? state.live?.id ?? state.games[0]?.id;
  if (!game) return render();
  const version = ++requestVersion;
  const pinned = state.pinned;
  const query = new URLSearchParams({ id: game });
  if (pinned != null) query.set('n', pinned);
  query.set('tactical', state.game || pinned != null || !state.live?.id ? state.tactical : 'off');
  state.loading = state.frame == null;
  state.error = null;
  if (state.loading) render();
  try {
    const data = await getJson('/api/magic/planner?' + query);
    if (version !== requestVersion) return;
    state.timeline = data.timeline;
    state.frame = data.frame;
    state.overview = data.overview;
    state.tasks = data.tasks ?? null;
    state.loadedGame = game;
    if (state.announceBoard && data.frame) {
      state.announceBoard = false;
      followOnTable();
    }
  } catch (error) {
    if (version !== requestVersion) return;
    state.error = error.message;
  }
  if (version === requestVersion) {
    state.loading = false;
    render();
  }
}

const seatQuery = () => { const q = new URLSearchParams(); if (seat === 'steven') q.set('seat', 'steven'); if (embedded) q.set('embed', '1'); return q.size ? '?' + q : ''; };

/** Steven's half reads the same live packet through his own seat: his game id, ledger and decisions. */
function seatView(table) {
  state.hasSteven = Boolean(table?.steven);
  if (seat === 'steve' || !table) return table;
  const s = table.steven;
  if (!s) return { ...table, game: null, ledger: null, decisions: [] };
  return {
    active: s.status === 'running' || s.status === 'starting', ledger: s.ledger, decisions: s.decisions,
    game: { id: s.id, status: s.status, deck: table.game?.opponent_deck, opponent_deck: table.game?.deck,
      winner: s.result?.winner ?? null },
  };
}

function take(packet) {
  const table = seatView(packet);
  if (!table) return;
  livePacketVersion++;
  state.reconnecting = false;
  if (state.live?.id !== table.game?.id) state.pauseError = null;
  state.live = table.game ? { ...table.game, active: table.active } : null;
  state.liveControls = table.controls ?? null;
  renderPauseControls();
  state.liveLedger = table.ledger ?? null;
  const nextOverview = [state.live?.id, state.live?.active, state.liveLedger?.revision].join(':');
  if (nextOverview !== overviewStamp) {
    overviewStamp = nextOverview;
    renderOverview();
  }
  const stamp = [table.game?.id, table.game?.status, table.decisions?.at(-1)?.n].join(':');
  if (stamp === liveStamp) return;
  liveStamp = stamp;
  if (!state.game || state.game === state.live?.id) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(load, 180);
  }
}

function panel(title, more = '') {
  const box = el('section', 'pp-tree' + (more ? ' ' + more : ''));
  box.append(el('h2', null, title));
  return box;
}

function fold(title, open = false) {
  const box = el('details', 'pp-fold');
  box.open = open;
  box.append(el('summary', null, title));
  return box;
}

function header() {
  const top = el('header', 'pp-head');
  const title = el('div', 'pp-title');
  title.append(el('h1', null, `${seatName}’s Planner`), sub(seat === 'steven' ? 'Game timeline · the opponent seat' : 'Game timeline'));
  const nav = el('div', 'pp-nav');
  const selected = state.game ?? state.live?.id ?? state.games[0]?.id;
  const live = !state.game && state.live?.active;
  const liveButton = btn('● Live', () => select(null));
  liveButton.setAttribute('aria-pressed', String(Boolean(live)));
  const selectGame = el('select', 'pp-game-select');
  selectGame.setAttribute('aria-label', 'Recorded game');
  const games = new Map(state.games.map(game => [game.id, game]));
  if (state.live?.id) games.set(state.live.id, state.live);
  if (selected && !games.has(selected)) games.set(selected, { id: selected });
  for (const game of games.values()) {
    const option = el('option', null, gameName(game));
    option.value = game.id;
    option.selected = game.id === selected;
    selectGame.append(option);
  }
  selectGame.addEventListener('change', () => select(selectGame.value));
  nav.append(el('span', 'pp-badge ' + (live ? 'live' : 'last'), state.reconnecting && live ? 'Reconnecting' : live ? 'Live' : 'Replay'),
    liveButton, pauseControls, selectGame);
  renderPauseControls();
  if (!embedded && state.hasSteven) {
    const both = el('a', 'btn sm quiet glitter-btn pp-split-link', '⇆ Steve | Steven');
    both.href = '/planner.html?split=1';
    both.title = 'Both seats side by side. Each agent only ever sees its own.';
    nav.append(both);
  }
  top.append(title, nav);
  return top;
}

function renderOverview() {
  const selected = state.game ?? state.live?.id ?? state.games[0]?.id;
  const live = state.live?.active;
  const observed = state.loadedGame === selected ? state.overview : null;
  const useLive = live || (state.live?.id === selected && state.liveLedger && observed?.source !== 'final');
  const ledger = useLive ? state.liveLedger : observed?.ledger;
  const scope = live ? (state.reconnecting ? 'Last live update' : 'Live game') : useLive || observed?.source === 'final' ? 'End of game'
    : observed?.source === 'decision' ? `Recorded at decision #${observed.at}`
      : observed?.source === 'planning' ? `Last planning call P${observed.at}` : '';
  const game = useLive ? state.live : state.games.find(item => item.id === selected);
  const overview = panel('Active plan', 'pp-overview');
  overview.append(sub([scope, game && gameName(game), ledger?.revision != null ? `Ledger r${ledger.revision}` : null].filter(Boolean).join(' · ')));
  const entries = plannerModel(ledger).tree.filter(entry => entry.status === 'active' || entry.status === 'proposed');
  const strategies = entries.filter(entry => entry.type === 'strategy' && entry.status === 'active');
  const other = entries.filter(entry => !strategies.includes(entry));
  const grid = el('div', 'pp-overview-grid');
  if (strategies.length) {
    const spotlight = el('div', 'pp-strategy');
    for (const strategy of strategies) {
      spotlight.append(el('span', 'pp-strategy-label', `Strategy · ${strategy.id}`), el('strong', null, strategy.text));
      const age = el('div', 'pp-age');
      if (strategy.since != null) age.append(el('span', 'pp-age-pill', `Since T${strategy.since}`));
      if (strategy.done_under) age.append(el('span', 'pp-age-pill done', `${strategy.done_under} completed`));
      if (age.childElementCount) spotlight.append(age);
    }
    grid.append(spotlight);
  }
  if (other.length) {
    const list = el('div', 'pp-overview-entries');
    for (const item of other) {
      const row = el('div', `pp-entry type-${item.type} status-${item.status}`);
      row.style.setProperty('--depth', Math.min(item.depth, 4));
      row.append(el('span', 'pp-id', `${labels[item.type] ?? item.type} · ${item.id}`), el('span', 'pp-text', item.text));
      if (item.status === 'proposed') row.append(tag('Proposed'));
      if (item.steps?.length) row.append(stepTrail(item.steps));
      list.append(row);
    }
    grid.append(list);
  }
  if (entries.length) overview.append(grid);
  else overview.append(sub(ledger ? 'No active or proposed entries.' : live ? 'Waiting for the first plan.' : 'No recorded plan to summarize.'));
  if (state.tasks && state.loadedGame === selected) overview.append(taskStrip(state.tasks));
  const read = observed?.table_read;
  overviewHost.replaceChildren(overview, ...(read ? [tableReadView(read, { scope: `Latest snapshot, frozen before decision #${read.at}`, history: observed.table_history })] : []));
}

/**
 * The Table read (Brad, 2026-12-21): pressure, then each opponent's facts, his belief and his intent, then the checks.
 * In a decision frame it is the snapshot frozen before that decision; in the overview, the latest one plus every read
 * he wrote. Checks are kinds to look into, not errors.
 */
const THREAT_ICON = { high: '🔥', medium: '⚡', low: '🌙' };
const INTENT_ICON = { attack: '⚔️', disrupt: '🛡️', avoid: '🕊️', ignore: '💤' };
function tableReadView(model, { scope, history = null } = {}) {
  const pr = model.pressure;
  const box = panel('Table read', 'pp-table-read' + (pr?.danger ? ' is-danger' : ''));
  if (scope) box.append(sub(scope));
  if (pr) {
    const strip = el('div', 'pp-pressure' + (pr.danger ? ' is-danger' : ''));
    const gauge = el('div', 'pp-pressure-gauge');
    const ratio = pr.life > 0 ? Math.min(pr.incoming / pr.life, 1) : 1;
    const meter = el('div', 'pp-pressure-meter' + (pr.immediate ? ' is-lethal' : ''));
    const fill = el('span', 'pp-pressure-fill');
    fill.style.setProperty('--fill', `${Math.round(ratio * 100)}%`);
    meter.append(fill);
    gauge.append(el('span', 'pp-pressure-label', 'Could reach you before your next turn'), meter,
      el('span', 'pp-pressure-value', `${pr.incoming} of ${pr.life} life${pr.immediate ? ' · lethal possible' : ''}`));
    const pills = el('div', 'pp-pressure-pills');
    pills.append(el('span', 'pp-pressure-pill' + (pr.sustained ? ' is-hot' : ''), pr.rounds != null ? `≈${pr.rounds} round${pr.rounds === 1 ? '' : 's'} left at ${pr.rate}/round` : 'No combat damage to you lately'));
    pills.append(el('span', 'pp-pressure-pill' + (pr.blockers?.length ? '' : ' is-hot'), pr.blockers?.length
      ? `🛡️ ${pr.blockers.length} untapped: ${pr.blockers.map(b => `${b.id} ${b.name}`).join(', ')}` : '🛡️ No untapped blockers'));
    if (pr.danger) pills.append(el('span', 'pp-pressure-pill is-danger', '⚠ In danger'));
    strip.append(gauge, pills, el('span', 'pp-pressure-note', 'Estimates from the board and the turn history, not certainties.'));
    box.append(strip);
  }
  if (model.checks.length) {
    const checks = el('div', 'pp-checks');
    for (const c of model.checks) {
      const row = el('div', `pp-check tone-${c.tone}`);
      row.append(el('span', 'pp-check-kind', c.label), el('span', 'pp-check-text', c.text));
      checks.append(row);
    }
    box.append(checks);
  }
  const grid = el('div', 'pp-opps');
  for (const o of model.opponents) {
    const card = el('article', 'pp-opp' + (o.out ? ' is-out' : '') + (o.assessment?.threat ? ` threat-${o.assessment.threat}` : ''));
    const head = el('header', 'pp-opp-head');
    head.append(el('strong', null, o.name));
    if (o.out) head.append(el('span', 'pp-opp-chip is-out', 'Out'));
    else if (o.unread) head.append(el('span', 'pp-opp-chip is-unread', 'Not read yet'));
    card.append(head);
    if (!o.out) {
      const f = o.facts;
      const facts = el('div', 'pp-opp-col');
      facts.append(el('span', 'pp-opp-label', 'Facts'),
        el('span', null, `❤️ ${f.life} · ${f.creatures} creature${f.creatures === 1 ? '' : 's'}, ${f.power} power (${f.ready_power} untapped) · ✋ ${f.hand}`),
        el('span', 'pp-opp-sub', `Hit you for ${f.dealt_you_game} this game · ${f.dealt_you_last_round} last round`));
      const belief = el('div', 'pp-opp-col');
      belief.append(el('span', 'pp-opp-label', 'Belief'));
      if (o.assessment) belief.append(el('span', `pp-opp-chip threat-${o.assessment.threat}`, `${THREAT_ICON[o.assessment.threat] ?? ''} ${o.assessment.threat} threat`),
        el('span', 'pp-opp-sub', `T${o.assessment.turn ?? '?'} · ${o.assessment.why}`));
      else belief.append(el('span', 'pp-opp-sub', 'No assessment'));
      const intent = el('div', 'pp-opp-col');
      intent.append(el('span', 'pp-opp-label', 'Intent'));
      if (o.intent) intent.append(el('span', `pp-opp-chip intent-${o.intent.intent}`, `${INTENT_ICON[o.intent.intent] ?? ''} ${o.intent.intent}`),
        el('span', 'pp-opp-sub', `T${o.intent.turn ?? '?'} · ${o.intent.why}`));
      else intent.append(el('span', 'pp-opp-sub', 'No intent'));
      card.append(facts, belief, intent);
    }
    grid.append(card);
  }
  box.append(grid);
  if (history?.length) {
    const past = fold(`Every read he wrote (${history.length})`);
    for (const h of [...history].sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || (a.planning ?? 0) - (b.planning ?? 0))) {
      const what = h.op === 'assess' ? `${THREAT_ICON[h.threat] ?? ''} ${h.threat} threat` : `${INTENT_ICON[h.intent] ?? ''} ${h.intent}`;
      past.append(sub(`T${h.turn ?? '?'}${h.planning != null ? ` · P${h.planning}` : ''} · ${h.player} · ${what} — ${h.why}`));
    }
    box.append(past);
  }
  return box;
}

const STEP_ICON = { play: '🏔️', cast: '✨', activate: '🌀', fetch: '🔍', attack: '⚔️', block: '🛡️' };
const STEP_MARK = { done: '✓', next: '▶', running: '⏳', failed: '✗', unclear: '?', changed: '↷', waiting: '' };
const STEP_WORD = { done: 'the game showed it', next: 'next', running: 'under way', failed: 'failed', unclear: 'unclear, so it stopped', changed: 'he chose something else', waiting: 'waiting' };

/** A sequence as a trail of beads: what is done, what is next, and what the game said. */
function stepTrail(steps) {
  const trail = el('ol', 'pp-steps');
  for (const s of steps) {
    const li = el('li', `pp-step is-${s.status}`);
    li.title = `Step ${s.n}: ${STEP_WORD[s.status] ?? s.status}${s.receipt ? `. ${s.receipt}` : ''}`;
    li.append(el('span', 'pp-step-icon', STEP_ICON[s.verb] ?? '•'), el('span', 'pp-step-text', s.text));
    if (s.when) li.append(el('span', 'pp-step-when', s.when));
    if (STEP_MARK[s.status]) li.append(el('span', 'pp-step-mark', STEP_MARK[s.status]));
    trail.append(li);
  }
  return trail;
}

function ledgerView(frame) {
  const box = panel('Intent at this decision');
  const model = plannerModel(frame.ledger, [{ n: frame.n, schedule: frame.schedule, policy_trace: frame.trace, plan_check: frame.planCheck }], frame.n);
  const health = frame.trace?.plan_health ?? null;
  const healthById = new Map((health?.evaluations ?? []).map(h => [h.plan_id, h]));
  if (health?.pending_review) {
    const pr = health.pending_review;
    const banner = el('div', 'pp-health-banner');
    banner.append(
      el('span', 'pp-health-chip is-invalidated', '⏳ Review latched'),
      el('span', 'pp-health-reason', `${pr.plan_id}: ${pr.reason}`),
    );
    box.append(banner);
  }
  const opps = frame.trace?.reactive_opportunities ?? [];
  if (opps.length) {
    const strip = el('div', 'pp-reactive-strip');
    strip.append(el('span', 'pp-reactive-title', '⚡ Reactive opportunities'));
    for (const o of opps) {
      const card = el('div', 'pp-reactive-item');
      const meta = [o.stack_object?.type, o.stack_object?.mv != null ? `MV ${o.stack_object.mv}` : null].filter(Boolean).join(', ');
      const top = el('div', 'pp-reactive-top');
      top.append(
        el('strong', null, `${o.stack_object?.name ?? 'Spell'}${meta ? ` (${meta})` : ''}`),
        tag(`Hold ${o.policy_id}`),
        tag(`${o.card?.name ?? o.card?.id} · ${o.offered_action}`),
        el('span', `pp-compat is-${o.compatibility ?? 'unknown'}`, o.compatibility === 'compatible' ? 'compat: verified' : `compat: ${o.compatibility ?? 'unknown'}`),
        ...(o.executor_response ? [tag(`executor: ${o.executor_response}`)] : []),
      );
      card.append(top, sub(`${o.compatibility_reason ?? ''} · Informational only (hold not overridden).`));
      strip.append(card);
    }
    box.append(strip);
  }
  if (frame.ledger) {
    box.append(sub('Recorded ledger' + (frame.ledger.revision != null ? ' · r' + frame.ledger.revision : '')));
    if (!model.tree.length) box.append(sub('No active or proposed entries were recorded.'));
    for (const item of model.tree) {
      const row = el('div', 'pp-entry type-' + item.type + ' status-' + item.status);
      row.style.setProperty('--depth', Math.max(0, item.depth - 1));
      const line = el('div', 'pp-entry-top');
      line.append(el('span', 'pp-id', item.id), el('span', 'pp-text', item.text));
      const meta = el('div', 'pp-meta');
      meta.append(tag(labels[item.type] ?? item.type), tag(item.status));
      const ph = item.type === 'plan' ? healthById.get(item.id) : null;
      if (ph) {
        const chip = el('span', `pp-health-chip is-${ph.health}`, `health: ${ph.health}`);
        chip.title = ph.reason || '';
        meta.append(chip);
        if (ph.health === 'invalidated' || ph.health === 'blocked') meta.append(sub(ph.reason));
      }
      if (item.schedule?.status) meta.append(tag(item.schedule.status));
      if (item.schedule?.reason) meta.append(sub(item.schedule.reason));
      if (item.after.length) meta.append(tag('After ' + item.after.join(', ')));
      const rawWindow = frame.ledger?.entries?.find(e => e.id === item.id)?.versions?.at(-1)?.window;
      if (rawWindow) meta.append(tag('Window: ' + rawWindow));
      row.append(line, meta);
      if (item.steps?.length) row.append(stepTrail(item.steps));
      box.append(row);
    }
    if (health?.transitions?.length) {
      const tr = fold(`Plan-health transitions · ${health.transitions.length}`);
      for (const t of health.transitions) {
        tr.append(sub(`${t.plan_id}: ${t.from ?? 'new'} → ${t.to} · ${t.reason}`));
      }
      box.append(tr);
    }
    for (const [label, entries] of [['Completed', model.done], ['Dropped', model.dropped]]) {
      if (!entries.length) continue;
      const shelf = fold(label + ' · ' + entries.length);
      for (const item of entries) {
        shelf.append(sub([item.id, item.text, item.why].filter(Boolean).join(' · ')));
        if (item.steps?.length) shelf.append(stepTrail(item.steps));
      }
      box.append(shelf);
    }
  } else {
    box.append(sub('Structured ledger: ' + unavailable));
  }
  if (frame.ledgerText) {
    const prompt = fold('Ledger shown in the recorded prompt', !frame.ledger);
    prompt.append(el('pre', 'pp-record-text', frame.ledgerText));
    box.append(prompt);
  }
  if (frame.schedule) box.append(sub('Task scheduler · ' + outcomeText(frame.schedule.outcome)));
  return box;
}

function boardView(board) {
  const area = el('div', 'pp-seats');
  if (!Array.isArray(board)) {
    area.append(sub('Board: ' + unavailable));
    return area;
  }
  for (const seat of board) {
    const side = el('section', 'pp-seat');
    side.append(el('h3', null, [seat.name ?? (seat.is_you ? 'Steve' : 'Seat'), seat.life != null ? seat.life + ' life' : 'life unavailable'].join(' · ')));
    const cards = el('div', 'pp-card-tags');
    if (!Array.isArray(seat.battlefield)) cards.append(sub('Battlefield unavailable.'));
    else if (!seat.battlefield.length) cards.append(sub('Empty battlefield.'));
    for (const card of seat.battlefield ?? []) {
      const chip = tag([card.name, card.power != null && card.toughness != null ? card.power + '/' + card.toughness : null,
        card.tapped ? 'tapped' : null, card.attachments?.length ? 'attached: ' + card.attachments.map(item => item.name ?? item).join(', ') : null].filter(Boolean).join(' · '));
      chip.title = [card.id, ...(card.rules ?? [])].filter(Boolean).join('\n');
      cards.append(chip);
    }
    side.append(cards);
    if (seat.is_you && Array.isArray(seat.hand)) side.append(sub('Hand · ' + (seat.hand.map(card => card.name).join(', ') || 'empty')));
    const zones = fold('Public zones');
    for (const [field, label] of [['command_zone', 'Command zone'], ['graveyard', 'Graveyard'], ['exile', 'Exile']]) {
      const zone = seat[field];
      zones.append(sub(label + ' · ' + (Array.isArray(zone)
        ? zone.map(card => card.name ?? card).join(', ') || 'empty' : 'unavailable')));
    }
    side.append(zones);
    area.append(side);
  }
  return area;
}

function positionDetails(container, position) {
  container.append(boardView(position.board));
  const stack = position.stack;
  container.append(sub('Stack · ' + (stack == null ? 'unavailable' : stack.length ? stack.map(item => item.name ?? item.description ?? 'Unknown item').join(' → ') : 'empty')));
  if (position.combat?.length) {
    for (const group of position.combat) {
      const attack = (group.attackers ?? []).map(card => card.name ?? card.id).join(', ');
      const blockers = (group.blockers ?? []).map(card => card.name ?? card.id).join(', ');
      container.append(sub([attack, group.defending && 'attacking ' + group.defending,
        blockers ? 'blocked by ' + blockers : group.blocked ? 'blocked' : null].filter(Boolean).join(' · ')));
    }
  } else container.append(sub('Combat · ' + (position.combat == null ? 'unavailable' : 'none recorded')));
}

function observations(frame) {
  const pair = el('div', 'pp-observation-grid');
  const before = panel('Before Steve decided');
  const send = btn('Send to open Game Table', sendToOpenTable,
    state.sendingBoard || Boolean(state.live?.active) || !Array.isArray(frame.before.board));
  before.append(send);
  if (state.boardNotice) before.append(el('p', 'subtext', state.boardNotice));
  before.append(sub([frame.before.observation, frame.before.revision != null ? 'seat r' + frame.before.revision : null, frame.context].filter(Boolean).join(' · ') || unavailable));
  if (frame.before.changes?.length) before.append(sub('Changed since the prior observation · ' + frame.before.changes.join(', ')));
  if (frame.before.changedCards?.length) {
    const names = new Map((frame.before.board ?? []).flatMap(seat => [seat.battlefield ?? [], seat.graveyard ?? [], seat.exile ?? [], seat.hand ?? []]
      .flat().map(card => [card.id, card.name])));
    before.append(sub('Changed cards · ' + frame.before.changedCards.map(id => names.get(id) ?? id).join(', ')));
  }
  if (frame.before.gap) before.append(el('p', 'pp-alert', 'XMage reported a gap before this observation.'));
  positionDetails(before, frame.before);
  const after = panel('After the move');
  const accepted = frame.execution.findLast(step => step.bridge?.status === 'accepted')?.bridge;
  if (accepted?.board) positionDetails(after, accepted);
  else after.append(sub('Post-move board: ' + unavailable));
  if (accepted?.gameSeq != null) after.append(sub('XMage sequence ' + accepted.gameSeq));
  if (accepted?.message) after.append(sub(accepted.message));
  if (accepted?.gameOver) after.append(sub('XMage reported game over.'));
  if (frame.events.length) {
    after.append(el('h3', null, 'XMage events recorded at this decision'));
    for (const event of frame.events) after.append(el('pre', 'pp-record-text', event.history));
  } else after.append(sub('No XMage events recorded at this decision.'));
  if (frame.following?.events.length) {
    const following = fold('Events captured at #' + frame.following.n, !frame.events.length);
    for (const event of frame.following.events) following.append(el('pre', 'pp-record-text', event.history));
    after.append(following);
  }
  pair.append(before, after);
  return pair;
}

const payload = data => data == null ? unavailable : typeof data === 'string' ? data : JSON.stringify(data, null, 2);

function executionView(frame) {
  const box = panel('Execution');
  if (!frame.attempts.length && !frame.execution.length && !frame.coaching.length) {
    box.append(sub('Execution provenance: ' + unavailable));
    return box;
  }
  for (const attempt of frame.attempts) {
    const step = frame.execution.find(row => row.actor === 'steve' && row.attempt === attempt.n);
    const details = fold('Steve’s attempt ' + attempt.n + ' · ' + human(attempt.result), true);
    if (attempt.observation || attempt.revision != null) details.append(sub([attempt.observation, attempt.revision != null ? 'seat r' + attempt.revision : null].filter(Boolean).join(' · ')));
    details.append(el('h3', null, 'Requested'), el('pre', 'pp-record-text', payload(attempt.request)));
    if (attempt.error) details.append(el('p', 'pp-alert', attempt.error));
    executionStages(details, step);
    box.append(details);
  }
  for (const step of frame.execution.filter(row => row.actor !== 'steve')) {
    const detail = fold(step.actor === 'brad' ? 'Brad’s override' : 'Runtime action', true);
    const choice = frame.coaching.findLast(item => item.kind === 'override');
    if (step.actor === 'brad' && choice) detail.append(el('h3', null, 'Requested'), el('pre', 'pp-record-text', payload(choice.chosen)));
    executionStages(detail, step);
    box.append(detail);
  }
  if (frame.planCheck?.length) {
    const checks = fold('Plan and move checks', frame.planCheck.some(check => check.verdict === 'contradicts'));
    for (const check of frame.planCheck) checks.append(sub([check.plan, human(check.verdict), check.reason].filter(Boolean).join(' · ')));
    box.append(checks);
  }
  return box;
}

function executionStages(container, step) {
  container.append(el('h3', null, 'Warden'), sub(step
    ? `${step.warden} · ${step.receipt ? 'receipt ' + step.receipt : 'receipt link unavailable'}` : unavailable));
  if (step?.authorized) container.append(el('pre', 'pp-record-text', payload(step.authorized)));
  container.append(el('h3', null, 'XMage response'));
  if (step?.bridge?.status === 'accepted') container.append(sub('Bridge accepted the action. See After the move for recorded effects.'));
  else container.append(sub(step?.bridge?.error ?? unavailable));
}

function recallBlock(container, label, recall, countKey) {
  container.append(el('h3', null, label));
  if (!recall) container.append(sub(unavailable));
  else if (recall.error) container.append(sub(recall.error));
  else if (recall.injected_text) container.append(el('pre', 'pp-record-text', recall.injected_text));
  else if (Array.isArray(recall[countKey]) && recall[countKey].length === 0) container.append(sub('None supplied.'));
  else if (countKey === 'nodes' && Array.isArray(recall.nodes)) {
    for (const node of recall.nodes) container.append(sub([node.title ?? node.id, node.revision != null ? 'r' + node.revision : null, node.principle].filter(Boolean).join(' · ')));
  } else if (recall.absorbed?.length) container.append(sub('Shown as examples under shared principles.'));
  else container.append(sub('Injected text: ' + unavailable));
}

function recallView(frame) {
  const box = panel('Recall provenance');
  recallBlock(box, 'Decision · deck memory', frame.recall, 'shown');
  recallBlock(box, 'Decision · shared knowledge', frame.knowledge, 'nodes');
  for (const plan of frame.planning) {
    const detail = fold('Planning call P' + plan.n);
    recallBlock(detail, 'Planner · shared knowledge', plan.knowledge, 'nodes');
    if (plan.recall) recallBlock(detail, 'Planner · recall', plan.recall, 'shown');
    box.append(detail);
  }
  return box;
}

function changesView(frame) {
  const box = panel('Planning changes');
  if (!frame.planning.length && !frame.changes.length) box.append(sub('No changes recorded at this decision.'));
  for (const plan of frame.planning) {
    const section = fold('Planning call P' + plan.n + ' · ' + human(plan.outcome), true);
    // Environment 68: where each committed op came from, and the refused originals with their reasons.
    if (plan.repair) {
      const rep = plan.repair;
      const strip = el('div', 'pp-repair');
      strip.append(el('span', 'pp-repair-chip', rep.escalated ? '↻ Repair escalated to a whole retry' : `🩹 Kept ${rep.first_pass.valid} of ${rep.first_pass.ops} · replaced ${rep.replaced}${rep.unreplaced ? ` · ${rep.unreplaced} dropped` : ''}${rep.echoes ? ` · ${rep.echoes} resent, ignored` : ''}`));
      for (const c of (rep.committed ?? []).filter(c => c.source !== 'engine')) strip.append(el('span', `pp-repair-op is-${c.source}`, `${human(c.source)} · ${[c.op, c.id ?? c.player].filter(Boolean).join(' ')}`));
      section.append(strip);
      for (const r of rep.refused_first ?? []) section.append(el('pre', 'pp-record-text pp-alert', `Refused first: ${JSON.stringify(r.op)}\n${r.error}`));
    }
    for (const change of plan.applied ?? []) section.append(sub([change.id, human(change.op), change.text, change.why].filter(Boolean).join(' · ')));
    for (const rejected of plan.rejected ?? []) section.append(el('pre', 'pp-record-text pp-alert', payload(rejected)));
    for (const attempt of plan.attempts ?? []) {
      if (attempt.error) section.append(el('p', 'pp-alert', attempt.error));
      for (const rejected of attempt.rejected ?? []) {
        if (!(plan.rejected ?? []).some(item => JSON.stringify(item) === JSON.stringify(rejected))) {
          section.append(el('pre', 'pp-record-text pp-alert', payload(rejected)));
        }
      }
    }
    box.append(section);
  }
  for (const change of frame.changes) box.append(sub([change.id, change.status, change.text, change.why, change.verification].filter(Boolean).join(' · ')));
  return box;
}

// Environment 33: the TASK TRACKER exactly as his prompt showed it, one styled row per line, then what his move did.
const TRACK_KINDS = [['▶', 'ready', 'Ready'], ['⏳', 'progress', 'In progress'], ['⚠', 'warn', 'Policy'], ['⏰', 'missed', 'Missed window'], ['⏸', 'blocked', 'Blocked'],
  ['…', 'pursuing', 'Pursuing'], ['✓', 'done', 'Done'], ['·', 'attempt', 'Attempt']];
function trackerView(frame) {
  if (!frame.schedule && !frame.tracker && !frame.attempt && !frame.attemptsClosed?.length) return null;
  const box = panel('Task tracker', 'pp-tracker');
  if (!frame.tracker) {
    box.append(sub('Not shown to Steve: this decision was recorded before environment 33.'));
  } else if (!frame.tracker.length) {
    box.append(sub('Nothing to track at this decision, so his prompt had no TASK TRACKER block.'));
  } else {
    const list = el('div', 'pp-track-list');
    for (const line of frame.tracker) {
      const text = line.trim();
      let [glyph, kind, label] = TRACK_KINDS.find(([g]) => text.startsWith(g)) ?? ['', 'note', ''];
      if (kind === 'warn' && /diverged/u.test(text)) [kind, label] = ['diverged', 'Diverged'];
      const row = el('div', `pp-track-line kind-${kind}`);
      if (glyph) row.append(el('span', 'pp-track-glyph', glyph), el('span', 'pp-track-label', label));
      row.append(el('span', 'pp-track-text', glyph ? text.slice(glyph.length).replace(/^\s*(ready|blocked|pursuing|done|in progress|missed window):\s*/u, '') : text));
      list.append(row);
    }
    box.append(list);
    const exact = fold('Exact text in his prompt');
    exact.append(el('pre', 'pp-record-text', frame.tracker.join('\n')));
    box.append(exact);
  }
  const x = frame.attempt;
  if (x) {
    const card = el('div', `pp-attempt${x.divergence ? ' is-diverged' : ''}`);
    card.append(el('strong', null, `⏳ Attempt ${x.id} · ${x.task} · ${x.step}`),
      sub(`Intended: ${[x.intended?.card, x.intended?.id, x.intended?.ability ?? x.intended?.action].filter(Boolean).join(' · ')}`
        + ` · ${x.credited ? 'credited to ' + x.task : 'not credited'}${x.ambiguous ? ' · ambiguous on the stack' : ''}${x.parent_closed ? ` · task ${x.parent_closed.status} at #${x.parent_closed.at}` : ''}`));
    if (x.divergence) card.append(el('p', 'pp-attempt-div', `⚠ Diverged at #${x.divergence.at}: intended ${x.divergence.intended}, chose ${x.divergence.chose}`));
    box.append(card);
  }
  for (const a of frame.attemptsClosed ?? []) box.append(el('p', `pp-attempt-closed result-${a.result}`, `Attempt ${a.id} (${a.task}) closed here: ${String(a.result).replace('_', ' ')}`));
  const outcome = frame.schedule?.outcome;
  if (outcome) box.append(el('p', `pp-track-outcome sched-${outcome.kind}${outcome.dependency_violation ? ' is-early' : ''}`, '🗓️ ' + outcomeText(outcome)));
  return box;
}

const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '–');
function taskStrip(t) {
  const strip = el('div', 'pp-task-strip');
  const chip = (label, value, hint, cls = '') => {
    const c = el('span', 'pp-task-chip ' + cls);
    c.title = hint;
    c.append(el('strong', null, value), el('span', null, label));
    strip.append(c);
  };
  const reasons = Object.entries(t.defer_reasons ?? {}).map(([k, v]) => `${k} ${v}`).join(', ');
  chip('ready taken', `${t.took_ready}/${t.ready_decisions}`, `Uptake ${pct(t.took_ready, t.ready_decisions)}. A baseline, not a target: a justified deferral is good play.`, 'is-ready');
  chip('deferred', `${t.deferred}`, `${t.deferred_with_reason} with a stated reason${reasons ? ` (${reasons})` : ''}.`, 'is-defer');
  chip('done, verified', `${t.completed_verified}`, `Completed by the game's own evidence. ${t.completed_with_plan} more closed when their plan completed.`, 'is-done');
  chip('dropped by Steve', `${t.abandoned_by_steve}`, `Tasks he abandoned or invalidated himself. ${t.closed_otherwise} more were closed by the engine or a cascade.`, 'is-drop');
  chip('ahead of plan', `${t.dependency_violations}`, 'Moves that cast a task still waiting on another task.', t.dependency_violations ? 'is-early' : '');
  chip('name a task', `${t.serves_a_task}/${t.decisions_with_tasks}`, 'Decisions whose "serves" names a specific task.', 'is-serves');
  return strip;
}

function reasoningView(frame) {
  const box = panel('Decision & Recorded rationale', 'pp-reasoning');
  const moveRow = el('div', 'pp-reason-move');
  moveRow.append(el('strong', null, frame.move || 'Not recorded'));
  if (frame.reasoning?.is_automatic) {
    moveRow.append(el('span', 'pp-pill pp-pill-auto', 'Automatic runtime pass'));
  }
  box.append(moveRow);

  const choices = Array.isArray(frame.choices) ? frame.choices : [];
  if (choices.length) {
    const avail = el('div', 'pp-reason-choices');
    avail.append(el('span', 'pp-reason-label', 'Available: '));
    for (const ch of choices.slice(0, 10)) {
      const label = [ch.name || ch.id || 'choice', ch.action].filter(Boolean).join(' · ');
      avail.append(el('span', 'pp-pill pp-pill-choice', label));
    }
    if (choices.length > 10) avail.append(el('span', 'pp-reason-more', `+${choices.length - 10} more`));
    box.append(avail);
  }

  const execBlock = el('div', 'pp-reason-section');
  execBlock.append(el('h3', null, 'Executor · Recorded rationale'));
  if (frame.reasoning?.is_automatic) {
    execBlock.append(sub('Automatic runtime pass — Steve was not consulted at this decision.'));
  } else if (frame.reasoning?.rationale) {
    execBlock.append(el('p', 'pp-rationale-text', frame.reasoning.rationale));
    const meta = [
      frame.reasoning.serves && frame.reasoning.serves !== 'none' ? `serves ${frame.reasoning.serves}` : null,
      frame.reasoning.defer ? `deferred (${frame.reasoning.defer})` : null,
      frame.reasoning.lessons_cited?.length ? `lessons ${frame.reasoning.lessons_cited.join(', ')}` : null,
      frame.reasoning.depends_on?.length ? `depends on ${frame.reasoning.depends_on.join(', ')}` : null,
    ].filter(Boolean);
    if (meta.length) execBlock.append(sub(meta.join(' · ')));
  } else {
    execBlock.append(sub('Not recorded'));
  }
  box.append(execBlock);

  const planBlock = el('div', 'pp-reason-section');
  planBlock.append(el('h3', null, 'Planner reasoning & provenance'));
  const prov = frame.planner_provenance;
  if (!prov) {
    planBlock.append(sub('Not recorded'));
  } else {
    const where = prov.ran_here
      ? `Planner ran at this decision (P${prov.n}${prov.ledger_revision != null ? ` · ledger r${prov.ledger_revision}` : ''}${prov.trigger ? ` · ${prov.trigger}` : ''})`
      : `Active intent from P${prov.n} at #${prov.at_decision}${prov.turn != null ? ` (Turn ${prov.turn})` : ''}${prov.ledger_revision != null ? ` · ledger r${prov.ledger_revision}` : ''}`;
    planBlock.append(sub(where));
    for (const op of (prov.ops || []).slice(0, 6)) {
      const line = [
        `${op.op} ${op.id || op.type || ''}`.trim(),
        op.text || null,
        op.why ? `— "${op.why}"` : null,
        op.premise_assessment?.status ? `[premise: ${op.premise_assessment.status}]` : null,
      ].filter(Boolean).join(' ');
      planBlock.append(el('p', 'pp-planner-op-line', line));
    }
    if (prov.rolled_back) {
      planBlock.append(el('p', 'pp-alert', 'Planner transaction rolled back (no partial entries admitted).'));
    }
    for (const rej of prov.rejected || []) {
      const msg = rej.premise_assessment?.status === 'contradicted'
        ? `Contradicted premise: ${rej.error} (${rej.premise_assessment.rule_ref || 'rules'})`
        : `Rejected ${rej.op?.op || 'op'}: ${rej.error}`;
      planBlock.append(el('p', 'pp-alert', msg));
    }
  }
  box.append(planBlock);

  if (frame.premise_contradictions?.length || frame.outcome_assessments?.length) {
    const checksBlock = el('div', 'pp-reason-section');
    checksBlock.append(el('h3', null, 'Premise & outcome checks'));
    for (const pc of frame.premise_contradictions || []) {
      checksBlock.append(el('p', 'pp-alert', `⚠ ${pc.entry || ''}: ${pc.reason} (${pc.board_evidence || ''}${pc.rule_ref ? ` · ${pc.rule_ref}` : ''})`));
    }
    for (const oa of frame.outcome_assessments || []) {
      checksBlock.append(el('p', 'pp-alert', `Outcome mismatch (${oa.execution_result}): expected "${oa.expected_effect}", observed "${oa.observed_state}" · premise ${oa.premise_assessment} · review ${oa.planner_review}`));
    }
    box.append(checksBlock);
  }
  return box;
}

function frameView(frame) {
  const body = el('div', 'pp-col pp-audit-frame');
  if (!frame) {
    body.append(panel(state.loading ? 'Loading decision…' : 'No recorded decision selected'));
    return body;
  }
  const flags = state.timeline.find(row => row.n === frame.n)?.flags ?? [];
  const intro = panel('#' + frame.n + ' · ' + (frame.message ?? 'Decision'), 'pp-frame-intro');
  intro.append(sub([frame.turn != null ? 'Turn ' + frame.turn : null, human(frame.outcome), frame.actor].filter(Boolean).join(' · ')));
  flags.forEach(flag => intro.append(el('span', 'pp-pill pp-alert', flag)));
  const permalink = el('a', 'pp-decision-link', 'Link to #' + frame.n);
  permalink.href = deepLink(state.loadedGame, frame.n);
  intro.append(permalink);
  if (state.game || state.pinned != null || !state.live?.id) {
    const label = el('label', 'pp-tactical-selector', 'Tactical replay');
    const select = el('select');
    for (const [value, name] of [['both', 'Sequencing and valuation'], ['sequence', 'Sequencing'], ['valuation', 'Resource valuation'], ['off', 'Off']]) {
      const option = el('option', null, name);
      option.value = value;
      select.append(option);
    }
    select.value = state.tactical;
    select.addEventListener('change', () => {
      state.tactical = select.value;
      history.replaceState(null, '', deepLink(state.loadedGame, state.pinned));
      void load();
    });
    label.append(select);
    intro.append(label);
  }
  body.append(intro);
  for (const [heading, notes] of [['Tactical review Steve saw', frame.tactical],
    ['Tactical review of the recorded position', frame.tactical_preview]]) {
    if (!notes) continue;
    const review = panel(heading);
    for (const [name, lines] of [['Sequence', notes.sequence], ['Resource tradeoffs', notes.valuation]]) {
      if (!lines?.length) continue;
      review.append(el('h3', null, name), ...lines.map(line => sub(line)));
    }
    body.append(review);
  }
  if (frame.sequence_update || frame.sequence_transition) {
    const update = frame.sequence_update;
    const box = panel('Sequence update');
    if (frame.sequence_transition) {
      const { event, reason, checkpoint } = frame.sequence_transition;
      box.append(sub([human(event), reason ?? checkpoint?.do].filter(Boolean).join(' · ')));
    }
    if (update) box.append(sub(update.error ?? update.line?.goal ?? 'Steve abandoned the line.'));
    body.append(box);
  }
  body.append(reasoningView(frame), ...[frame.tableRead && tableReadView(frame.tableRead, { scope: `Frozen before decision #${frame.n}: what he knew, believed and intended then` })].filter(Boolean),
    ...[trackerView(frame)].filter(Boolean), ledgerView(frame), observations(frame), executionView(frame), changesView(frame));
  if (frame.trace || frame.payments.length || frame.activations?.length) {
    const policies = renderWireSteve(document, { ...frame.trace, delegated_payments: frame.payments, activation_transactions: frame.activations },
      { decisionN: frame.n, turn: frame.turn });
    if (frame.trace) policies.prepend(sub('Match means applicable. Skip means out of scope or its conditions failed. Unknown means applicability was unverified.'));
    body.append(policies);
  }
  else {
    const policy = panel('Policy applicability');
    policy.append(sub(unavailable));
    body.append(policy);
  }
  body.append(recallView(frame));
  return body;
}

function timelineView() {
  const box = panel('Timeline', 'pp-audit-timeline');
  if (!state.timeline.length) box.append(sub('No decisions recorded yet.'));
  const groups = new Map();
  for (const row of state.timeline.toReversed()) {
    if (!groups.has(row.turn)) groups.set(row.turn, []);
    groups.get(row.turn).push(row);
  }
  const buttonFor = row => {
    const button = btn('', () => select(state.loadedGame, row.n), state.loading);
    button.className = 'pp-timeline-choice' + (row.flags.length ? ' has-flags' : '');
    button.dataset.decision = row.n;
    if (state.frame?.n === row.n) button.setAttribute('aria-current', 'step');
    button.append(el('strong', 'pp-id', '#' + row.n), el('span', null, row.move && row.move !== row.message ? row.move : row.message));
    if (row.task) {
      const took = row.task.kind === 'took_ready';
      button.append(el('span', `pp-timeline-task ${took ? 'is-took' : 'is-defer'}`, took ? `▶ ${row.task.task}` : `⏭ deferred${row.task.defer ? ': ' + row.task.defer : ''}`));
    }
    if (row.execution) button.append(el('span', `pp-timeline-task is-attempt${row.execution.credited ? '' : ' is-off'}`, `⏳ ${row.execution.id} · ${row.execution.step}${row.execution.credited ? '' : ' · not credited'}`));
    for (const a of row.closed ?? []) button.append(el('span', `pp-timeline-task is-closed`, `◆ ${a.id} ${String(a.result).replace('_', ' ')}`));
    if (row.flags.length) button.append(el('span', 'pp-timeline-flags', row.flags.join(' · ')));
    for (const c of row.table_checks ?? []) button.append(el('span', `pp-timeline-check tone-${c.tone}`, c.label));
    return button;
  };
  for (const [turn, rows] of groups) {
    box.append(el('h3', 'pp-feed-turn', turn == null ? 'Turn unavailable' : 'Turn ' + turn));
    let passes = [];
    const flush = () => {
      if (!passes.length) return;
      const key = state.loadedGame + ':' + passes.at(-1).n;
      const details = fold(passes.length + (passes.length === 1 ? ' routine pass' : ' routine passes'),
        openPasses.has(key) || passes.some(row => row.n === state.frame?.n));
      details.addEventListener('toggle', () => { if (details.open) openPasses.add(key); else openPasses.delete(key); });
      for (const row of passes) details.append(buttonFor(row));
      box.append(details);
      passes = [];
    };
    for (const row of rows) {
      if (row.routine) passes.push(row);
      else { flush(); box.append(buttonFor(row)); }
    }
    flush();
  }
  return box;
}

function render() {
  const last = root.querySelector('.pp-audit-timeline')?.scrollTop ?? 0;
  const focus = document.activeElement?.dataset?.decision;
  const top = header();
  const grid = el('div', 'pp-grid pp-audit-grid');
  const timeline = timelineView();
  grid.append(frameView(state.frame), timeline);
  const message = state.error ? el('p', 'pp-alert', state.error) : null;
  renderOverview();
  root.replaceChildren(top, overviewHost, ...(message ? [message] : []), grid);
  timeline.scrollTop = last;
  if (focus) root.querySelector('[data-decision="' + focus + '"]')?.focus({ preventScroll: true });
}

function connect() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
  ws.addEventListener('message', event => {
    try {
      const packet = JSON.parse(event.data);
      if (packet.type === 'magic_update') take(packet.table);
      else if (packet.type === 'init') take(packet.magic);
    } catch { /* The next valid update can still be read. */ }
  });
  ws.addEventListener('close', () => {
    state.reconnecting = true;
    liveStamp = '';
    render();
    setTimeout(connect, 2000);
  });
}

function renderSplit() {
  document.title = 'Steve | Steven · Planner';
  document.body?.classList.add('pp-split-page');
  const SPLIT_KEY = 'steve.planner.hideSplit';
  let single = false;
  try { single = localStorage.getItem(SPLIT_KEY) === '1'; } catch {}
  const halves = el('div', 'pp-split');
  for (const who of ['steve', 'steven']) {
    const frame = el('iframe', 'pp-split-half is-' + who);
    frame.src = '/planner.html?' + new URLSearchParams({ seat: who, embed: '1' });
    frame.title = who === 'steven' ? 'Steven’s Planner' : 'Steve’s Planner';
    halves.append(frame);
  }
  const toggle = el('button', 'btn sm quiet glitter-btn pp-split-toggle');
  toggle.type = 'button';
  const apply = () => {
    halves.classList.toggle('is-single', single);
    toggle.textContent = single ? '⇆ Show Steven' : '◧ Hide Steven';
    toggle.title = single ? 'Show Steven’s Planner beside Steve’s.' : 'Hide Steven’s Planner for a full-width 1P view.';
    toggle.setAttribute('aria-pressed', String(single));
  };
  toggle.addEventListener('click', () => {
    single = !single;
    try { localStorage.setItem(SPLIT_KEY, single ? '1' : '0'); } catch {}
    apply();
  });
  apply();
  root.replaceChildren(halves, toggle);
}

if (split) renderSplit();
else startPlanner();

function startPlanner() {
render();
Promise.allSettled([getJson('/api/magic/recent'), getJson('/api/magic/state')]).then(([recent, table]) => {
  if (recent.status === 'fulfilled') state.games = recent.value.games ?? [];
  if (table.status === 'fulfilled' && !liveStamp) take(table.value);
  load();
});
connect();
}
