// Mind & Scoring's top half (2026-12-15): one decision's pipeline in the order the runtime ran it, the ledger as that
// decision's prompt showed it, and an explicit Live / Replay switch. Live follows each new decision; Replay holds the
// decision you picked and only counts what arrives. Every panel reads that decision's own records (mind-snapshot.js).
import { decisionSnapshot, followState, inspectable } from './mind-snapshot.js';
import { outcomeText } from './task-scheduler.js';

const MAIN = ['observe', 'plan', 'recall', 'decide', 'checks'];
const ICON = { observe: '👁️', plan: '🗺️', schedule: '🗓️', recall: '🔮', decide: '💭', checks: '✅' };
const FEEDS = { observe: 'board → planner, recall, prompt', plan: 'ledger → recall and prompt', recall: 'memories → prompt',
  decide: 'move → XMage', checks: 'after the move', schedule: 'reads ledger + legal choices; recorded only' };
const ORD = n => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
const num = v => (Number.isFinite(v) ? Number(v.toFixed(2)) : '—');

export class MindView {
  constructor(document, refs, request, hooks = {}) {
    Object.assign(this, { document, refs, request, hooks });
    this.mode = 'live';
    this.selected = null;
    this.pinnedAt = null;
    this.stage = 'decide';
    this.gameId = null;
    this.history = null;
    this.list = [];
    this.fetching = null;
    this.timer = null;
    this.openMemory = null;
  }

  el(tag, cls, text) {
    const n = this.document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  button(cls, text, onClick, title) {
    const b = this.el('button', cls, text);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  /** Every table update: the game's decision list. Live mode moves on; replay stays put. */
  update(gameId, decisions = []) {
    if (gameId !== this.gameId) {
      Object.assign(this, { gameId, history: null, mode: 'live', selected: null, pinnedAt: null });
    }
    this.list = inspectable(decisions).map(d => d.n);
    const state = followState({ mode: this.mode, selected: this.selected, list: this.list, pinnedAt: this.pinnedAt });
    this.selected = state.selected;
    this.waiting = state.waiting;
    if (this.selected != null && !this.history?.decisions?.some(d => d.n === this.selected)) this.load();
    else this.render();
  }

  /** Pick a decision: that is replay, until Back to live. */
  select(n) {
    if (!this.list.includes(n)) return;
    if (this.mode !== 'replay') this.pinnedAt = this.list.at(-1);
    this.mode = 'replay';
    this.selected = n;
    this.update(this.gameId, this.list.map(x => ({ n: x })));
    this.hooks.onSelect?.(n);
  }

  live() {
    this.mode = 'live';
    this.pinnedAt = null;
    this.update(this.gameId, this.list.map(x => ({ n: x })));
    this.hooks.onSelect?.(this.selected);
  }

  step(dir) {
    const i = this.list.indexOf(this.selected);
    const n = this.list[Math.min(this.list.length - 1, Math.max(0, i + dir))];
    if (n != null) this.select(n);
  }

  /** The game's records, fetched at most every 2.5 seconds while a game runs. */
  load() {
    if (!this.gameId || this.timer) return;
    const since = Date.now() - (this.fetchedAt ?? 0);
    this.timer = setTimeout(async () => {
      this.timer = null;
      const id = this.gameId;
      try {
        const data = await this.request(`/api/magic/history?id=${encodeURIComponent(id)}`);
        if (id !== this.gameId) return;
        this.history = data;
        this.fetchedAt = Date.now();
        this.error = null;
      } catch (error) { this.error = error.message; }
      this.render();
    }, Math.max(0, 2500 - since));
  }

  modeBar() {
    const bar = this.el('div', `mind-mode mind-${this.mode}`);
    const live = this.button(`btn sm mind-live-btn${this.mode === 'live' ? ' active' : ''}`, '● Live', () => this.live(), 'Follow each new decision');
    live.setAttribute('aria-pressed', String(this.mode === 'live'));
    const replay = this.el('span', `mind-replay-tag${this.mode === 'replay' ? ' on' : ''}`, this.mode === 'replay' ? `⏸ Replay · #${this.selected}` : 'Replay: pick a decision');
    const prev = this.button('btn sm quiet', '◀', () => this.step(-1), 'Previous decision');
    const next = this.button('btn sm quiet', '▶', () => this.step(1), 'Next decision');
    bar.append(live, replay, prev, next);
    if (this.mode === 'replay' && this.waiting) {
      bar.append(this.button('mind-waiting', `✨ ${this.waiting} new decision${this.waiting === 1 ? '' : 's'} · back to live`, () => this.live()));
    }
    return bar;
  }

  node(s, snap) {
    const n = this.button(`mind-stage stage-${s.key}${s.ran ? '' : ' skipped'}${s.shadow ? ' shadow' : ''}${this.stage === s.key ? ' open' : ''}`, '', () => {
      this.stage = s.key;
      this.render();
    });
    n.setAttribute('aria-expanded', String(this.stage === s.key));
    n.append(this.el('span', 'mind-stage-icon', ICON[s.key]), this.el('strong', null, s.label), this.el('span', 'mind-stage-sum', s.summary),
      this.el('span', 'mind-stage-feeds', s.shadow ? 'shadow · observes only' : FEEDS[s.key]));
    if (s.key === 'decide' && snap.move) n.classList.add('has-move');
    return n;
  }

  ribbon(snap) {
    const wrap = this.el('div', 'mind-ribbon');
    const main = this.el('div', 'mind-main');
    const byKey = Object.fromEntries(snap.stages.map(s => [s.key, s]));
    MAIN.forEach((key, i) => {
      if (i) main.append(this.el('span', 'mind-arrow', '→'));
      main.append(this.node(byKey[key], snap));
    });
    const side = this.el('div', 'mind-side');
    side.append(this.el('span', 'mind-branch in', '┊ reads the ledger'), this.node(byKey.schedule, snap), this.el('span', 'mind-branch out', 'compared after the move ┊'));
    wrap.append(main, side);
    return wrap;
  }

  kv(box, label, value) {
    if (value == null || value === '') return;
    const p = this.el('p', 'mind-kv');
    p.append(this.el('span', null, label), this.el('strong', null, String(value)));
    box.append(p);
  }

  memoryChips(recall, cited) {
    const box = this.el('div', 'mi-chips');
    const citedSet = new Set(cited.map(Number));
    const shown = new Map((recall?.memories ?? []).map(m => [m.id, m]));
    for (const d of [...(recall?.selected ?? [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))) {
      const referenced = citedSet.has(Number(d.id));
      const chip = this.button(`mi-chip ${d.injected ? 'is-injected' : 'is-cut'}${referenced ? ' is-referenced' : ''}`,
        `${referenced ? '✦ ' : ''}#${d.id} · ${d.rank ? ORD(d.rank) : '?'} · ${num(d.score)}`, () => {
          this.openMemory = this.openMemory === d.id ? null : d.id;
          this.render();
        }, d.fact ?? shown.get(d.id)?.fact ?? '');
      box.append(chip);
    }
    const open = recall?.selected?.find(d => d.id === this.openMemory);
    if (!open) return [box];
    const detail = this.el('div', 'mi-detail');
    detail.append(this.el('p', 'mi-detail-fact', open.fact ?? shown.get(open.id)?.fact ?? ''),
      this.el('p', 'subtext', open.injected ? `injected at ${ORD(open.rank)}` : `ranked ${ORD(open.rank)}, ${open.reason ?? 'not shown'}`));
    const bars = this.el('div', 'mi-factors');
    for (const [k, f] of Object.entries(open.situatedFactors ?? {})) {
      const row = this.el('div', 'mi-factor');
      const track = this.el('span', 'mi-factor-track');
      const fill = this.el('span', 'mi-factor-fill');
      fill.style.width = `${Math.round(100 * Math.min(1, f.raw ?? 0))}%`;
      track.append(fill);
      row.append(this.el('span', 'mi-factor-label', k), track, this.el('span', 'mi-factor-num', `${num(f.raw)} ×${num(f.weight)}`));
      bars.append(row);
    }
    detail.append(bars);
    return [box, detail];
  }

  detail(snap) {
    const box = this.el('div', `mind-detail detail-${this.stage}`);
    const s = snap.stages.find(x => x.key === this.stage);
    box.append(this.el('h4', null, `${ICON[s.key]} ${s.label} · #${snap.n}`));
    if (this.stage === 'observe') {
      this.kv(box, 'When', snap.context);
      this.kv(box, 'Asked', snap.message);
      this.kv(box, 'Seat revision', snap.state_revision);
      if (snap.mana) box.append(this.el('pre', 'mind-pre', snap.mana));
      const legal = this.el('div', 'mind-legal');
      for (const c of snap.choices) legal.append(this.el('span', 'table-chip', `${c.name}${c.action ? ` · ${c.action}` : ''}`));
      if (snap.choices.length) box.append(this.el('p', 'subtext', `${snap.choices.length} legal choices`), legal);
    } else if (this.stage === 'plan') {
      if (snap.planning) {
        box.append(this.el('p', 'subtext', `Planning call ${snap.planning.n} ran right before this decision.`));
        for (const a of snap.planning.applied) box.append(this.el('p', 'mind-op', `✓ ${a.op} ${a.id ?? ''}${a.text ? `: ${a.text}` : ''}${a.why ? ` — ${a.why}` : ''}`));
        for (const r of snap.planning.rejected) box.append(this.el('p', 'mind-op refused', `✗ ${r.error}`));
        if (snap.planning.recall) box.append(this.el('p', 'subtext', 'Memories in the planning prompt:'), ...this.memoryChips(snap.planning.recall, snap.planning.cited));
      } else {
        box.append(this.el('p', 'subtext', snap.lastPlanning ? `No planning here: the ledger is the one planning call ${snap.lastPlanning.n} left at decision #${snap.lastPlanning.at}, plus engine updates since.` : 'No ledger yet.'));
      }
      if (snap.ledger.text) box.append(this.el('p', 'subtext', `Exactly as decision #${snap.ledger.seen_at}'s prompt showed it:`), this.el('pre', 'mind-pre', snap.ledger.text));
    } else if (this.stage === 'schedule') {
      box.append(this.el('p', 'subtext', 'Shadow mode: computed from the ledger and XMage\'s legal choices before he answered, recorded on the decision, never put in his prompt.'));
      if (!snap.schedule) box.append(this.el('p', 'subtext', 'Not recorded for this decision (older game, pass-only stop, or no tasks).'));
      const lanes = this.el('div', 'ts-lanes');
      for (const [status, label] of [['ready', 'Ready'], ['blocked', 'Blocked'], ['pursuing', 'Pursuing']]) {
        const lane = this.el('section', `ts-lane ts-${status}`);
        const tasks = (snap.schedule?.tasks ?? []).filter(t => t.status === status);
        lane.append(this.el('h4', null, `${label} · ${tasks.length}`));
        for (const t of tasks) {
          const card = this.el('div', `ts-task${snap.schedule.outcome?.task === t.id ? ' ts-selected' : ''}`);
          card.append(this.el('strong', null, t.id), this.el('span', null, ` ${t.text}`));
          if (t.choices?.length) card.append(this.el('p', 'ts-reason', `legal now: ${t.choices.join(', ')}`));
          if (t.reason) card.append(this.el('p', 'ts-reason', t.reason));
          lane.append(card);
        }
        lanes.append(lane);
      }
      if (snap.schedule) box.append(lanes, this.el('p', 'mind-kv', `His move: ${outcomeText(snap.schedule.outcome)}`));
    } else if (this.stage === 'recall') {
      if (!snap.recall) box.append(this.el('p', 'subtext', 'No memory recall for this decision.'));
      else {
        this.kv(box, 'Query', snap.recall.query);
        box.append(...this.memoryChips(snap.recall, snap.cited));
        if (snap.citedUnknown.length) box.append(this.el('p', 'mi-error', `Cited ids not in this prompt: ${snap.citedUnknown.join(', ')}`));
        if (snap.recall.filtered_out?.length) box.append(this.el('p', 'subtext', `${snap.recall.filtered_out.length} filtered out before ranking`));
      }
    } else if (this.stage === 'decide') {
      this.kv(box, 'Decided by', snap.decided_by);
      this.kv(box, 'Outcome', snap.outcome?.replace(/_/gu, ' '));
      if (snap.why) box.append(this.el('p', 'mi-why', `“${snap.why}”`));
      for (const [i, a] of snap.attempts.entries()) if (a.result !== 'ok') box.append(this.el('p', 'mind-op refused', `Attempt ${i + 1}: ${a.result}${a.error ? ` — ${a.error}` : ''}`));
      if (snap.prompt) {
        const more = this.el('details', 'mind-prompt');
        more.append(this.el('summary', null, 'The prompt he saw'), this.el('pre', 'mind-pre', snap.prompt));
        box.append(more);
      }
    } else {
      for (const v of snap.checks.plan_check) box.append(this.el('p', `mind-op verdict-${v.verdict}`, `${v.plan}: ${v.verdict}${v.why ? ` — ${v.why}` : ''}`));
      this.kv(box, 'Serves', snap.checks.serves ? `${snap.checks.serves}${snap.checks.serves_valid === false ? ' (not an active task)' : ''}` : null);
      if (snap.schedule?.outcome) this.kv(box, 'Scheduler', outcomeText(snap.schedule.outcome));
      this.kv(box, 'Cited memories', snap.cited.length ? snap.cited.map(id => `#${id}`).join(', ') : null);
      for (const c of snap.checks.ledger_changes) box.append(this.el('p', 'mind-op', `${c.id} ${c.status ?? ''}: ${c.text ?? ''} (${c.by ?? 'engine'})`));
    }
    return box;
  }

  planner(snap) {
    const card = this.refs.planner;
    if (!card) return;
    card.hidden = false;
    const head = this.el('div', 'mind-planner-head');
    head.append(this.el('h3', null, '🗺️ Planner'), this.el('span', 'subtext', snap ? `as decision #${snap.n} saw it${snap.ledger.carried ? ` (carried from #${snap.ledger.seen_at})` : ''}` : ''));
    const parts = [head];
    if (!snap?.ledger.tree.length) parts.push(this.el('p', 'subtext', 'No ledger at this decision.'));
    for (const e of snap?.ledger.tree ?? []) {
      const row = this.el('div', `mind-entry type-${e.type} status-${e.status}${snap.schedule?.outcome?.task === e.id ? ' took' : ''}`);
      row.style.setProperty('--depth', e.depth);
      row.append(this.el('span', 'mind-entry-id', e.id), this.el('span', 'mind-entry-text', e.text));
      if (e.status !== 'active') row.append(this.el('span', 'mind-pill done', e.status));
      if (e.schedule) row.append(this.el('span', `mind-pill ${e.schedule.status}`, e.schedule.status));
      if (e.after.length) row.append(this.el('span', 'mind-pill after', `after ${e.after.join(', ')}`));
      if (e.schedule?.reason) row.title = e.schedule.reason;
      parts.push(row);
    }
    for (const f of snap?.ledger.flags ?? []) parts.push(this.el('p', 'mind-flag', `⚑ ${f}`));
    const upTo = (this.history?.decisions ?? []).filter(d => d.n <= (snap?.n ?? 0) && d.schedule?.outcome);
    if (upTo.length) {
      const t = { took_ready: 0, passed: 0, other_move: 0 };
      for (const d of upTo) if (d.schedule.outcome.kind in t) t[d.schedule.outcome.kind] += 1;
      parts.push(this.el('p', 'subtext mind-tally', `Through #${snap.n}: took a ready task ${t.took_ready} · passed with one ready ${t.passed} · other move ${t.other_move}`));
    }
    card.replaceChildren(...parts);
  }

  render() {
    const root = this.refs.root;
    if (!root) return;
    root.hidden = !this.gameId;
    if (!this.gameId) return;
    const snap = this.selected != null && this.history ? decisionSnapshot(this.history, this.selected) : null;
    const parts = [this.modeBar()];
    if (this.error) parts.push(this.el('p', 'mi-error', this.error));
    if (!snap) parts.push(this.el('p', 'subtext mind-empty', this.selected == null ? 'Waiting for his first decision.' : 'Loading the decision…'));
    else {
      const title = this.el('p', 'mind-title');
      title.append(this.el('span', 'mind-n', `#${snap.n}${snap.turn ? ` · T${snap.turn}` : ''}`), ` ${snap.message}`);
      parts.push(title, this.ribbon(snap), this.detail(snap));
    }
    root.replaceChildren(...parts);
    this.planner(snap);
  }
}
