// Mind & Scoring's top half (2026-12-15): one decision's pipeline in the order the runtime ran it (its Plan stage holds
// the ledger as that decision's prompt showed it), and an explicit Live / Replay switch. The live ledger is the
// ↗ Planner pop-out. Live follows each new decision; Replay holds the
// decision you picked and only counts what arrives. Every panel reads that decision's own records (mind-snapshot.js).
import { decisionSnapshot, followState, inspectable } from './mind-snapshot.js';
import { outcomeText, renderWireSteve } from './task-scheduler.js';
import { gateReason, scopeText } from './archetype-chips.js';

const MAIN = ['observe', 'plan', 'recall', 'decide', 'checks'];
const ICON = { observe: '👁️', plan: '🗺️', schedule: '📡', recall: '🔮', decide: '💭', checks: '✅' };
const FEEDS = { observe: 'board → planner, recall, prompt', plan: 'ledger → recall and prompt', recall: 'memories + knowledge → prompt',
  decide: 'move → XMage', checks: 'after the move', schedule: 'filtered · routes applicable policies to prompt' };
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
    this.openPrinciple = null;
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
  update(gameId, decisions = [], liveFrame = gameId === this.gameId ? this.liveFrame : null) {
    this.liveInput = [gameId, decisions, liveFrame];
    if (this.archived) return;
    if (gameId !== this.gameId) {
      Object.assign(this, { gameId, history: null, mode: 'live', selected: null, pinnedAt: null });
    }
    this.liveFrame = liveFrame;
    this.list = inspectable(decisions).map(d => d.n);
    const proposed = liveFrame?.decision.n;
    if (proposed != null && !this.list.includes(proposed)) this.list.push(proposed);
    const state = followState({ mode: this.mode, selected: this.selected, list: this.list, pinnedAt: this.pinnedAt });
    this.selected = state.selected;
    this.waiting = state.waiting;
    if (this.selected != null && this.selected !== proposed && !this.history?.decisions?.some(d => d.n === this.selected)) this.load();
    else this.render();
  }

  async openRecorded(game, decision, memory = null) {
    this.archived = true;
    this.openMemory = memory;
    this.stage = memory ? 'recall' : 'decide';
    const request = this.archiveRequest = {};
    Object.assign(this, { gameId: game, history: null, liveFrame: null, selected: decision, mode: 'replay', list: [], waiting: 0, error: null });
    this.render();
    try {
      const history = await this.request(`/api/magic/history?id=${encodeURIComponent(game)}`);
      if (!this.archived || this.archiveRequest !== request) return;
      this.history = history;
      this.list = history.decisions.map(row => row.n);
      if (!this.list.includes(decision)) this.error = 'This decision is absent from the saved game.';
    } catch (error) {
      if (this.archived && this.archiveRequest === request) this.error = error.message;
    }
    this.render();
  }

  /** Pick a decision: that is replay, until Back to live. */
  select(n) {
    if (!this.list.includes(n)) return;
    if (this.mode !== 'replay') this.pinnedAt = this.list.at(-1);
    this.mode = 'replay';
    this.selected = n;
    if (this.archived) { this.render(); return; }
    this.update(this.gameId, this.list.map(x => ({ n: x })));
    this.hooks.onSelect?.(n);
  }

  live() {
    if (this.archived) {
      this.archived = false;
      this.gameId = null;
      this.error = null;
      this.update(...(this.liveInput ?? [null, []]));
      return;
    }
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
        if (id !== this.gameId || this.archived) return;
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
    if (this.archived) bar.append(this.el('span', 'subtext', this.gameId));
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
    detail.append(this.factorBars(open.situatedFactors ?? {}));
    return [box, detail];
  }

  factorBars(factors = {}) {
    const bars = this.el('div', 'mi-factors');
    for (const [k, f] of Object.entries(factors)) {
      const row = this.el('div', 'mi-factor');
      const track = this.el('span', 'mi-factor-track');
      const fill = this.el('span', 'mi-factor-fill');
      fill.style.width = `${Math.round(100 * Math.min(1, f.raw ?? 0))}%`;
      track.append(fill);
      row.append(this.el('span', 'mi-factor-label', k), track, this.el('span', 'mi-factor-num', `${num(f.raw)} ×${num(f.weight)}`));
      bars.append(row);
    }
    return bars;
  }

  /** Situated knowledge recall (M-17): the situation it was checked against, each principle's factors, and what was gated out. */
  knowledgeChips(kr) {
    const out = [];
    const q = kr.query ?? {};
    if (q.algorithm === 'situated') {
      const sit = this.el('p', 'mk-situation');
      sit.append(this.el('span', 'mk-pill mk-type', String(q.decision_type ?? '?').replace(/_/gu, ' ')),
        this.el('span', `mk-pill mk-arch${q.archetype ? '' : ' is-none'}`, q.archetype ?? 'no archetype'),
        ...(q.tags ?? []).map(t => this.el('span', 'mk-pill', t.replace(/_/gu, ' '))));
      out.push(sit);
    }
    const box = this.el('div', 'mi-chips');
    const nodes = new Map((kr.nodes ?? []).map(n => [n.id, n]));
    const folded = new Map((kr.absorbed ?? []).map(a => [a.node, a.memory]));
    for (const d of kr.details ?? []) {
      const node = nodes.get(d.id);
      const laneTag = d.lane ? ` · ${d.lane}${d.matched_scope && d.matched_scope !== d.lane ? `:${d.matched_scope}` : ''}` : '';
      box.append(this.button(`mi-chip mk-chip is-injected${this.openPrinciple === d.id ? ' is-open' : ''}`,
        `📚 ${node?.title ?? d.id} · ${ORD(d.rank)}${d.score != null ? ` · ${num(d.score)}` : ''}${laneTag}${folded.has(d.id) ? ` · + m${folded.get(d.id)}` : ''}`, () => {
          this.openPrinciple = this.openPrinciple === d.id ? null : d.id;
          this.render();
        }, node?.principle ?? ''));
    }
    if (!(kr.details ?? []).length) box.append(this.el('p', 'subtext', 'No principle spoke to this moment.'));
    out.push(box);
    const open = (kr.details ?? []).find(d => d.id === this.openPrinciple);
    if (open) {
      const node = nodes.get(open.id) ?? {};
      const detail = this.el('div', 'mi-detail mk-detail');
      const laneMeta = open.lane
        ? ` · lane: ${open.lane}${open.matched_scope ? ` (${open.matched_scope}${open.scope_contribution != null ? ` ${num(open.scope_contribution)}` : ''})` : ''}`
        : '';
      detail.append(this.el('p', 'mi-detail-fact', node.principle ?? ''),
        this.el('p', 'subtext', `${node.standing ?? ''} · r${open.revision ?? node.revision ?? '?'}${laneMeta}${node.decks?.length ? ` · seen with ${node.decks.length} deck${node.decks.length === 1 ? '' : 's'}` : ''}${open.learned_from ? ` · learned from ${open.learned_from} situated decision${open.learned_from === 1 ? '' : 's'}` : ''}`));
      if (open.scope) detail.append(this.el('p', 'mk-scope', `Applies: ${scopeText(open.scope)}`));
      if (open.conditions_want?.length) {
        const conds = this.el('p', 'mk-conds');
        for (const t of open.conditions_want) conds.append(this.el('span', `mk-pill ${open.conditions_hold?.includes(t) ? 'is-holding' : 'is-missing'}`, `${open.conditions_hold?.includes(t) ? '✓' : '·'} ${t.replace(/_/gu, ' ')}`));
        detail.append(this.el('p', 'subtext', 'Applies when (✓ holds now):'), conds);
      }
      if (open.exception_hits?.length) detail.append(this.el('p', 'mi-error', `An exception may apply now: ${open.exception_hits.join(', ').replace(/_/gu, ' ')}`));
      if (folded.has(open.id)) detail.append(this.el('p', 'subtext', `Memory #${folded.get(open.id)} was shown under it as his example with this deck, not as separate advice.`));
      if (open.factors) detail.append(this.factorBars(open.factors));
      out.push(detail);
    }
    if (kr.filtered_out?.length) {
      const gated = this.el('details', 'mk-gated');
      gated.append(this.el('summary', null, `${kr.filtered_out.length} principle${kr.filtered_out.length === 1 ? '' : 's'} kept out`),
        ...kr.filtered_out.map(f => this.el('p', 'subtext', `${f.title ?? f.id} — ${gateReason(f.reason)}${f.score != null && f.min_score != null ? ` (${num(f.score)} < ${num(f.min_score)})` : ''}`)));
      out.push(gated);
    }
    return out;
  }

  thoughtRoute(snap) {
    const box = this.el('section', 'trace-route');
    box.append(this.el('h5', null, 'ThoughtRoute'));
    const label = this.el('label', 'field-label', 'Memory or principle ID');
    const input = this.el('input');
    input.placeholder = '136 or k_…';
    if (this.openMemory != null) input.value = String(this.openMemory);
    label.append(input);
    const output = this.el('div');
    const trace = async () => {
      const value = input.value.trim();
      if (value.startsWith('k_')) {
        const node = snap.knowledge?.nodes?.find(item => item.id === value);
        const detail = snap.knowledge?.details?.find(item => item.id === value);
        const gated = snap.knowledge?.filtered_out?.find(item => item.id === value);
        output.replaceChildren();
        this.kv(output, 'Principle', node?.principle ?? gated?.title ?? value);
        this.kv(output, 'Revision', node?.revision ?? 'Unavailable');
        this.kv(output, 'Eligibility', gated?.reason?.replaceAll('_', ' ') ?? (detail ? 'Passed' : 'Unavailable in trace'));
        this.kv(output, 'Rank', detail?.rank ?? 'Unavailable');
        this.kv(output, 'Prompt', node ? 'Delivered' : gated ? 'Excluded by eligibility' : 'No delivery recorded');
        if (node?.evidence_refs?.length) output.append(this.el('pre', 'mind-pre', JSON.stringify(node.evidence_refs, null, 2)));
        return;
      }
      const id = Number(value.replace(/^#/, ''));
      if (!Number.isInteger(id) || id < 1) return;
      const pin = this.history?.memoryPin;
      const recall = snap.recall;
      const skipped = recall?.skipped?.find(row => row.id === id);
      const gated = recall?.filtered_out?.find(row => row.id === id);
      const folded = snap.knowledge?.absorbed?.find(row => row.memory === id);
      const delivered = recall?.shown?.includes(id) || Boolean(folded) || recall?.memories?.some(row => row.id === id && row.injected !== false);
      const ranked = skipped ?? recall?.selected?.find(row => row?.id === id) ?? recall?.memories?.find(row => row.id === id);
      output.replaceChildren();
      this.kv(output, 'Pinned revision', pin?.revision ?? recall?.pinned_revision ?? 'Unavailable');
      this.kv(output, 'Eligibility', gated?.reason?.replaceAll('_', ' ') ?? (ranked || delivered ? 'Passed' : 'Unavailable in trace'));
      this.kv(output, 'Raw relevance rank', ranked?.rawRank ?? 'Unavailable');
      this.kv(output, 'Score rank', ranked?.scoreRank ?? 'Unavailable');
      this.kv(output, 'Prompt', delivered ? (folded ? 'Delivered under shared knowledge' : 'Delivered') :
        skipped ? `Skipped · ${skipped.reason}` : gated ? 'Excluded by eligibility' : 'No delivery recorded');
      this.kv(output, 'Executor citation', snap.cited.includes(id) ? 'Cited' : 'No citation recorded');
      if (!pin?.deck_id || pin.revision == null) return;
      const query = new URLSearchParams({ deck: pin.deck_id, branch: pin.branch, revision: pin.revision, id });
      try {
        const data = await this.request(`/api/magic/memory-source?${query}`);
        if (input.value.trim() !== value) return;
        const memory = data.memory;
        if (!memory) { this.kv(output, 'Revision lookup', 'ID absent'); return; }
        output.insertBefore(this.el('p', 'mi-detail-fact', memory.fact), output.firstChild);
        const games = JSON.parse(memory.activity_refs_json ?? '[]').map(ref => ref.activity_run_id).filter(Boolean);
        const turns = JSON.parse(memory.source_turn_ids ?? '[]');
        this.kv(output, 'Source', [...games, ...turns.map(turn => `turn record ${turn}`)].join(' · '));
      } catch (error) { this.kv(output, 'Revision lookup', error.message); }
    };
    box.append(label, this.button('btn sm quiet', 'Trace item', trace), output);
    if (this.openMemory != null && this.archived) void trace();
    return box;
  }

  /** What the bridge answered for him before this prompt: the environment acting, never his decision. */
  bridgeActed(records) {
    const panel = this.el('section', 'mind-bridge-acted');
    panel.append(this.el('h5', null, `🛠 The bridge acted for him · ${records.length}`),
      this.el('p', 'subtext', 'XMage\'s bridge answered these without asking him. They reached his prompt as changes to his game, not as his choices, and never count toward his decisions.'));
    for (const r of records) {
      const item = this.el('p', `mind-op bridge-${r.reason_code === 'loop_unresolved' ? 'stalled' : 'acted'}`, `🛠 ${r.line}`);
      item.title = `${r.id} · ${r.reason_code}`;
      panel.append(item);
    }
    return panel;
  }

  detail(snap) {
    const box = this.el('div', `mind-detail detail-${this.stage}`);
    const s = snap.stages.find(x => x.key === this.stage);
    box.append(this.el('h4', null, `${ICON[s.key]} ${s.label} · #${snap.n}`));
    if (snap.bridgeActed?.length && (this.stage === 'observe' || this.stage === 'schedule')) box.append(this.bridgeActed(snap.bridgeActed));
    if (this.stage === 'observe') {
      this.kv(box, 'When', snap.context);
      this.kv(box, 'Asked', snap.message);
      this.kv(box, 'Seat revision', snap.state_revision);
      if (snap.mana) box.append(this.el('pre', 'mind-pre', snap.mana));
      const legal = this.el('div', 'mind-legal');
      for (const c of snap.choices) legal.append(this.el('span', 'table-chip', `${c.name}${c.action ? ` · ${c.action}` : ''}`));
      if (snap.choices.length) box.append(this.el('p', 'subtext', `${snap.choices.length} legal choices`), legal);
    } else if (this.stage === 'plan') {
      if (snap.planningTrigger) {
        const { status, reason, state_revision: revision } = snap.planningTrigger;
        this.kv(box, 'Planning status', status.replace(/_/gu, ' '));
        this.kv(box, 'Reason', reason.replace(/_/gu, ' '));
        this.kv(box, 'Planning seat revision', revision);
      }
      if (snap.planning) {
        box.append(this.el('p', 'subtext', `Planning call ${snap.planning.n} ran right before this decision.`));
        for (const a of snap.planning.applied) {
          const adm = a.admission ? ` [${a.admission}]` : '';
          const warn = a.grounding_warnings?.length ? ` ⚠ ${a.grounding_warnings.join('; ')}` : '';
          box.append(this.el('p', 'mind-op', `✓ ${a.op} ${a.id ?? ''}${adm}${a.text ? `: ${a.text}` : ''}${a.why ? ` — ${a.why}` : ''}${warn}`));
        }
        for (const r of snap.planning.rejected) {
          const meta = [r.admission, r.fields?.length ? `fields: ${r.fields.join(', ')}` : null, r.conflicts_with?.length ? `conflicts: ${r.conflicts_with.join(', ')}` : null]
            .filter(Boolean).join(' · ');
          box.append(this.el('p', 'mind-op refused', `✗ ${r.error}${meta ? ` (${meta})` : ''}`));
        }
        if (snap.planning.knowledge_recall) box.append(this.el('p', 'subtext', 'Scope-aware knowledge in the planning prompt (deck memories excluded):'), ...this.knowledgeChips(snap.planning.knowledge_recall));
        if (snap.planning.recall) box.append(this.el('p', 'subtext', 'Memories in the planning prompt (legacy):'), ...this.memoryChips(snap.planning.recall, snap.planning.cited));
      } else {
        box.append(this.el('p', 'subtext', snap.lastPlanning ? `No planning here: the ledger is the one planning call ${snap.lastPlanning.n} left at decision #${snap.lastPlanning.at}, plus engine updates since.` : 'No ledger yet.'));
      }
      if (snap.ledger.text) box.append(this.el('p', 'subtext', `Exactly as decision #${snap.ledger.seen_at}'s prompt showed it:`), this.el('pre', 'mind-pre', snap.ledger.text));
    } else if (this.stage === 'schedule') {
      if (snap.policyTrace) {
        box.append(renderWireSteve(this.document, snap.policyTrace, { decisionN: snap.n, turn: snap.turn }));
      } else {
        box.append(this.el('p', 'subtext', 'Shadow mode: computed from the ledger and XMage\'s legal choices before he answered, recorded on the decision, never put in his prompt.'));
      }
      if (!snap.schedule && !snap.policyTrace) box.append(this.el('p', 'subtext', 'Not recorded for this decision (older game, pass-only stop, or no tasks).'));
      if (snap.schedule) {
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
        box.append(lanes, this.el('p', 'mind-kv', `His move: ${outcomeText(snap.schedule.outcome)}`));
      }
    } else if (this.stage === 'recall') {
      box.append(this.thoughtRoute(snap));
      if (!snap.recall) box.append(this.el('p', 'subtext', 'No memory recall for this decision.'));
      else {
        this.kv(box, 'Query', snap.recall.query);
        box.append(...this.memoryChips(snap.recall, snap.cited));
        if (snap.citedUnknown.length) box.append(this.el('p', 'mi-error', `Cited ids not in this prompt: ${snap.citedUnknown.join(', ')}`));
        if (snap.recall.filtered_out?.length) box.append(this.el('p', 'subtext', `${snap.recall.filtered_out.length} filtered out before ranking`));
      }
      if (snap.knowledge) box.append(this.el('h5', 'mk-head', '📚 Shared Magic knowledge'), ...this.knowledgeChips(snap.knowledge));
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
      for (const v of snap.checks.plan_check) {
        const extra = [v.applicability ? `scope:${v.applicability}` : null, v.justified_by ? `by ${v.justified_by}` : null, v.sources?.length ? `src:${v.sources.join(',')}` : null].filter(Boolean).join(' · ');
        box.append(this.el('p', `mind-op verdict-${v.verdict}`, `${v.plan}: ${v.verdict}${extra ? ` (${extra})` : ''}${v.why ? ` — ${v.why}` : ''}`));
      }
      if (snap.policyTrace?.exception_audit) {
        const ex = snap.policyTrace.exception_audit;
        this.kv(box, 'Exception audit', `${ex.target_policy} → ${ex.status.toUpperCase()} (${ex.reason})`);
      }
      this.kv(box, 'Serves', snap.checks.serves ? `${snap.checks.serves}${snap.checks.serves_valid === false ? ' (not an active task)' : ''}` : null);
      if (snap.schedule?.outcome) this.kv(box, 'Scheduler', outcomeText(snap.schedule.outcome));
      this.kv(box, 'Cited memories', snap.cited.length ? snap.cited.map(id => `#${id}`).join(', ') : null);
      for (const c of snap.checks.ledger_changes) box.append(this.el('p', 'mind-op', `${c.id} ${c.status ?? ''}: ${c.text ?? ''} (${c.by ?? 'engine'})`));
    }
    return box;
  }

  render() {
    const root = this.refs.root;
    if (!root) return;
    if (this.refs.liveGrid) this.refs.liveGrid.hidden = Boolean(this.archived);
    root.hidden = !this.gameId;
    if (!this.gameId) return;
    const frame = this.liveFrame;
    const provisional = frame?.decision.n === this.selected;
    const snap = provisional && frame ? decisionSnapshot({ ...frame, decisions: [frame.decision] }, this.selected)
      : this.selected != null && this.history ? decisionSnapshot(this.history, this.selected) : null;
    const parts = [this.modeBar()];
    if (this.error) parts.push(this.el('p', 'mi-error', this.error));
    if (!snap) parts.push(this.el('p', 'subtext mind-empty', this.selected == null ? 'Waiting for his first decision.' : 'Loading the decision…'));
    else {
      const title = this.el('p', 'mind-title');
      title.append(this.el('span', 'mind-n', `#${snap.n}${snap.turn ? ` · T${snap.turn}` : ''}`), ` ${snap.message}${provisional ? ' · awaiting review' : ''}`);
      parts.push(title, this.ribbon(snap), this.detail(snap));
    }
    root.replaceChildren(...parts);
  }
}
