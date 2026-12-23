import { burstFrom } from './sparkle.js';

/**
 * Run Setup (2026-12-23, Brad): one screen for every run. A run is a list of (Steve deck, opponent deck) pairings;
 * the shape presets only set how many decks each lane holds and whether a pairing is a game count or best of N.
 * Replaces commander-setup.js (seat cards, gallery, gauntlet chips, flat settings).
 */
const SHAPES = [
  { id: 'single', ico: '🃏', name: 'Single game', note: '1 deck vs 1 · one game', steve: 1, opp: 1, per: 'games' },
  { id: 'batch', ico: '🔁', name: 'Batch', note: '1 vs 1 · N games', steve: 1, opp: 1, per: 'games' },
  { id: 'gauntlet', ico: '⚔️', name: 'Gauntlet', note: '1 deck vs many', steve: 1, opp: 30, per: 'bestof' },
  { id: 'roulette', ico: '🎡', name: 'Roulette', note: 'many decks vs 1', steve: 30, opp: 1, per: 'bestof' },
  { id: 'matrix', ico: '🔮', name: 'Matrix', note: 'many vs many', steve: 30, opp: 30, per: 'bestof' },
];
// Rough minutes a game, from the Dec 23 Gemma gauntlet (Modern); Commander and pods run longer, GPT faster.
const MINUTES = { modern: 6, commander: 12 };
const EXPECTED_GAMES = { 1: 1, 3: 2.5, 5: 4, 7: 5.5 };
const STORE = 'magic-run-setup';
const FAVS = 'magic_commander_favs';
const MODE_NOTES = {
  autonomous: 'Plays on his own and files what he learns.',
  coaching: 'You can pause, step and talk to him at the table.',
  benchmark: 'Plays to be measured; files nothing.',
};

export class RunSetup {
  constructor(document, { request, onDeal, onWorkshop, onWatch }) {
    this.document = document;
    this.request = request;
    this.hooks = { onDeal, onWorkshop, onWatch };
    this.decks = { modern: [], commander: [] };
    this.runs = [];
    this.busy = false;
    this.live = false;
    this.visible = false;
    this.pending = false;
    this.picked = null;
    this.target = null;
    this.colors = new Set();
    this.timer = null;
    this.ready = null;
    this.s = {
      format: 'modern', shape: 'gauntlet', lanes: { modern: { steve: [], opp: [] }, commander: { steve: [], opp: [] } },
      bestOf: 3, games: 10, pilot: 'xmage', pod: false, repeat: false, mode: 'benchmark', memory: 'empty', provider: null,
      temperature: 0.2, tactical: 'both', toggles: { rules: true, shared: false, review: true, calibration: false },
      ...this.restore(),
    };
    this.wire();
    this.render();
  }

  get(id) { return this.document.getElementById('run-' + id); }

  el(tag, className, text) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  restore() {
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(STORE) ?? 'null');
      return saved && typeof saved === 'object' ? saved : {};
    } catch { return {}; }
  }

  save() {
    try { globalThis.localStorage?.setItem(STORE, JSON.stringify(this.s)); } catch { /* private mode */ }
  }

  shape() { return SHAPES.find(shape => shape.id === this.s.shape) ?? SHAPES[0]; }
  lane(side) { return this.s.lanes[this.s.format][side]; }
  setLane(side, refs) { this.s.lanes[this.s.format][side] = refs; }
  choices() { return this.decks[this.s.format]; }
  byRef(ref) { return this.choices().find(deck => deck.ref === ref); }
  art(deck) { return deck.art || (deck.commander ? '/api/magic/art?name=' + encodeURIComponent(deck.commander) : ''); }
  favorites() { try { const list = JSON.parse(globalThis.localStorage?.getItem(FAVS) ?? '[]'); return Array.isArray(list) ? list : []; } catch { return []; } }
  podOn() { return this.s.format === 'commander' && this.s.pilot === 'xmage' && this.s.pod && ['single', 'batch'].includes(this.s.shape); }

  pips(colors) {
    const box = this.el('span', 'pips');
    for (const c of [...(colors || 'C')].filter(c => 'WUBRGC'.includes(c))) box.append(this.el('span', 'rs-pip ' + c));
    return box;
  }

  say(text) { this.get('message').textContent = text || ''; }

  async api(action, body) {
    const data = await this.request('/api/commander/' + action, body);
    if (!data.ok) throw new Error(data.error || 'Run Setup did not receive a response.');
    return data;
  }

  // ── wiring ──────────────────────────────────────────────────────────────
  wire() {
    const seg = (id, key, cast = v => v) => this.get(id).addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      this.s[key] = cast(Object.values(button.dataset)[0]);
      this.changed();
    });
    seg('bestof', 'bestOf', Number);
    seg('pilot', 'pilot');
    seg('mode', 'mode');
    this.get('format').addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button && button.dataset.f !== this.s.format) { this.s.format = button.dataset.f; this.target = null; this.changed(); }
    });
    this.get('games').addEventListener('input', event => { this.s.games = Math.max(1, Math.min(100, Math.round(Number(event.target.value)) || 1)); this.save(); this.renderSummary(); });
    this.get('temp').addEventListener('input', event => { this.s.temperature = Number(event.target.value); this.save(); });
    this.get('memory').addEventListener('change', event => { this.s.memory = event.target.value; this.changed(); });
    this.get('provider').addEventListener('change', event => { this.s.provider = event.target.value; this.changed(); void this.loadReadiness().catch(error => this.say(error.message)); });
    this.get('tactical').addEventListener('change', event => { this.s.tactical = event.target.value; this.save(); });
    this.get('pod').addEventListener('click', () => { this.s.pod = !this.s.pod; this.changed(); });
    this.get('repeat').addEventListener('click', () => { this.s.repeat = !this.s.repeat; this.changed(); });
    for (const toggle of this.document.querySelectorAll('.run-setup [data-k]')) {
      toggle.addEventListener('click', () => { this.s.toggles[toggle.dataset.k] = !this.s.toggles[toggle.dataset.k]; this.changed(); });
    }
    this.get('clean').addEventListener('click', event => {
      Object.assign(this.s, { mode: 'benchmark', memory: 'empty' });
      Object.assign(this.s.toggles, { shared: false, calibration: false, rules: true });
      burstFrom(event.currentTarget);
      this.say('Clean benchmark: Benchmark mode, no deck memory, no shared knowledge.');
      this.changed();
    });
    for (const button of this.document.querySelectorAll('.run-setup [data-fill]')) {
      button.addEventListener('click', () => {
        const side = button.dataset.fill;
        const other = new Set(this.lane(side === 'steve' ? 'opp' : 'steve'));
        const pool = this.choices().filter(deck => deck.legal !== false && !other.has(deck.ref)).sort(() => Math.random() - 0.5);
        this.setLane(side, pool.slice(0, Math.min(Number(button.dataset.n), this.shape()[side])).map(deck => deck.ref));
        burstFrom(button);
        this.changed();
      });
    }
    for (const button of this.document.querySelectorAll('.run-setup [data-clear]')) {
      button.addEventListener('click', () => { this.setLane(button.dataset.clear, []); this.changed(); });
    }
    for (const c of 'WUBRGC') {
      const button = this.el('button');
      button.type = 'button';
      button.title = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' }[c];
      button.append(this.el('span', 'rs-pip ' + c));
      button.addEventListener('click', () => {
        if (this.colors.has(c)) this.colors.delete(c); else this.colors.add(c);
        button.classList.toggle('on', this.colors.has(c));
        this.renderDrawer();
      });
      this.get('pipf').append(button);
    }
    this.get('search').addEventListener('input', () => this.renderDrawer());
    this.get('arch').addEventListener('change', () => this.renderDrawer());
    this.get('drawer-close').addEventListener('click', () => { this.target = null; this.render(); });
    this.get('refresh').addEventListener('click', () => void this.refresh());
    this.get('go').addEventListener('click', () => void this.launch());
    this.get('stop').addEventListener('click', () => void this.stop());
    this.get('watch').addEventListener('click', () => this.hooks.onWatch?.());
  }

  changed() { this.save(); this.render(); }

  // ── lifecycle (called by magic-table.js) ────────────────────────────────
  setVisible(visible) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) void this.refresh();
    else clearTimeout(this.timer);
  }

  setLive(live) {
    if (this.live === live) return;
    this.live = live;
    this.renderSummary();
    if (!live && this.visible) void this.loadRuns();
  }

  async refresh() {
    this.get('refresh').disabled = true;
    try { await Promise.all([this.loadChoices(), this.loadReadiness(), this.loadRuns()]); }
    catch (error) { this.say(error.message); }
    finally { this.get('refresh').disabled = false; }
  }

  async loadChoices() {
    const [modern, commander] = await Promise.all(['modern', 'commander'].map(format => this.api('decks?format=' + format)));
    this.decks = { modern: modern.choices, commander: commander.choices };
    for (const format of ['modern', 'commander']) {
      const known = new Set(this.decks[format].map(deck => deck.ref));
      for (const side of ['steve', 'opp']) this.s.lanes[format][side] = this.s.lanes[format][side].filter(ref => known.has(ref));
    }
    const arch = this.get('arch');
    const kinds = [...new Set([...modern.choices, ...commander.choices].map(deck => deck.archetype).filter(Boolean))].sort();
    arch.replaceChildren(new Option('Any archetype', ''), ...kinds.map(kind => new Option(kind, kind)));
    this.render();
  }

  async loadReadiness() {
    const data = await this.request('/api/magic/setup-status?ready=1');
    if (!data.ok) throw new Error(data.error || 'Could not check XMage and the pilot.');
    this.ready = data;
    if (!this.s.provider) this.s.provider = data.brain === 'openai' ? 'openai' : 'local';
    this.renderPilot();
    this.renderSummary();
  }

  async loadRuns() {
    clearTimeout(this.timer);
    try {
      const { runs, busy } = await this.api('runs');
      this.runs = runs;
      this.busy = busy;
      this.renderResults();
      this.renderSummary();
    } catch (error) { this.say(error.message); }
    finally {
      if (this.visible && this.busy) this.timer = setTimeout(() => void this.loadRuns(), 2000);
    }
  }

  // ── rendering ───────────────────────────────────────────────────────────
  render() {
    const shape = this.shape();
    for (const side of ['steve', 'opp']) if (this.lane(side).length > shape[side]) this.setLane(side, this.lane(side).slice(0, shape[side]));
    this.renderShapes();
    this.renderLane('steve');
    this.renderLane('opp');
    this.renderDrawer();
    this.renderPairs();
    const set = (id, attr, value) => { for (const b of this.get(id).children) b.classList.toggle('on', b.dataset[attr] === String(value)); };
    set('format', 'f', this.s.format);
    set('bestof', 'b', this.s.bestOf);
    set('pilot', 'p', this.s.pilot);
    set('mode', 'm', this.s.mode);
    this.get('per-wrap').hidden = shape.per !== 'bestof';
    this.get('games-wrap').hidden = shape.id !== 'batch';
    this.get('games').value = this.s.games;
    this.get('pod-wrap').hidden = !(this.s.format === 'commander' && this.s.pilot === 'xmage' && ['single', 'batch'].includes(shape.id));
    this.get('pod').classList.toggle('on', this.podOn());
    this.get('repeat-wrap').hidden = shape.id === 'single' || this.podOn();
    this.get('repeat').classList.toggle('on', this.s.repeat);
    for (const toggle of this.document.querySelectorAll('.run-setup [data-k]')) toggle.classList.toggle('on', Boolean(this.s.toggles[toggle.dataset.k]));
    this.get('review-wrap').hidden = this.s.mode !== 'coaching';
    this.get('calibration-wrap').hidden = !(this.s.mode === 'coaching' && shape.id === 'single');
    this.get('memory').value = this.s.memory;
    this.get('tactical').value = this.s.tactical;
    this.get('temp').value = this.s.temperature;
    this.get('mode-note').textContent = MODE_NOTES[this.s.mode];
    this.renderPilot();
    this.renderSummary();
  }

  renderShapes() {
    const box = this.get('shapes');
    box.replaceChildren(...SHAPES.map(shape => {
      const button = this.el('button', 'rs-shape' + (shape.id === this.s.shape ? ' on' : ''));
      button.type = 'button';
      button.setAttribute('aria-pressed', String(shape.id === this.s.shape));
      button.append(this.el('span', 'ico', shape.ico), this.el('b', '', shape.name), this.el('small', '', shape.note));
      button.addEventListener('click', () => {
        if (this.s.shape === shape.id) return;
        this.s.shape = shape.id;
        burstFrom(button);
        this.changed();
      });
      return button;
    }));
  }

  renderLane(side) {
    const refs = this.lane(side);
    const max = this.shape()[side];
    const chips = refs.map(ref => this.byRef(ref)).filter(Boolean).map(deck => {
      const chip = this.el('div', 'rs-chip');
      chip.title = [deck.name, deck.commander || deck.subtitle].filter(Boolean).join(' · ');
      chip.style.backgroundImage = `url("${this.art(deck)}")`;
      const acts = this.el('span', 'acts');
      const open = this.el('button', '', '✎');
      open.type = 'button';
      open.title = 'Open in Workshop';
      open.addEventListener('click', () => void this.openWorkshop(deck));
      const remove = this.el('button', '', '✕');
      remove.type = 'button';
      remove.title = 'Remove';
      remove.addEventListener('click', () => { this.setLane(side, this.lane(side).filter(r => r !== deck.ref)); this.changed(); });
      acts.append(open, remove);
      chip.append(this.pips(deck.colors), this.el('span', 'nm', deck.name), acts);
      return chip;
    });
    if (refs.length < max || max === 1) {
      const add = this.el('button', 'rs-add' + (this.target === side ? ' target' : ''), max === 1 && refs.length ? '⇄ Swap deck' : '＋ Add deck');
      add.type = 'button';
      add.addEventListener('click', () => { this.target = this.target === side ? null : side; this.render(); });
      chips.push(add);
    }
    this.get('chips-' + side).replaceChildren(...chips);
    this.get(side + '-count').textContent = max === 1 ? 'one deck' : `${refs.length} picked`;
  }

  renderDrawer() {
    const drawer = this.get('drawer');
    drawer.hidden = !this.target;
    if (!this.target) return;
    const side = this.target;
    const label = this.get('drawer-target');
    label.textContent = side === 'steve' ? '🐾 Adding to Steve plays' : '⚔️ Adding to Against';
    label.style.color = side === 'steve' ? 'var(--lane-steve)' : 'var(--lane-opp)';
    const query = this.get('search').value.trim().toLowerCase();
    const arch = this.get('arch').value;
    const favs = this.favorites();
    const decks = this.choices()
      .filter(deck => (!query || [deck.name, deck.commander, deck.subtitle].join(' ').toLowerCase().includes(query))
        && (!arch || deck.archetype === arch) && [...this.colors].every(c => (deck.colors || 'C').includes(c)))
      .sort((a, b) => Number(favs.includes(b.ref)) - Number(favs.includes(a.ref)));
    const tiles = decks.map(deck => {
      const inLane = this.lane(side).includes(deck.ref);
      const tile = this.el('button', 'rs-tile');
      tile.type = 'button';
      tile.disabled = deck.legal === false;
      tile.title = deck.legal === false ? 'Not legal in this format' : [deck.name, deck.subtitle].filter(Boolean).join(' · ');
      tile.style.backgroundImage = `url("${this.art(deck)}")`;
      if (deck.legal === false) tile.style.opacity = '.4';
      const name = this.el('span', 'nm', deck.name);
      name.append(this.el('small', '', deck.commander || deck.strategy || deck.archetype || (deck.source === 'stock' ? 'Stock' : '')));
      const star = this.el('span', 'star' + (favs.includes(deck.ref) ? ' on' : ''), favs.includes(deck.ref) ? '★' : '☆');
      star.title = 'Star this deck (starred decks sort first)';
      star.addEventListener('click', event => { event.stopPropagation(); this.toggleFavorite(deck.ref); });
      tile.append(this.pips(deck.colors), star, name);
      if (inLane) tile.append(this.el('span', 'in', 'added ✓'));
      tile.addEventListener('click', () => {
        const max = this.shape()[side];
        if (inLane && max > 1) this.setLane(side, this.lane(side).filter(r => r !== deck.ref));
        else if (max === 1) { this.setLane(side, [deck.ref]); this.target = null; }
        else if (this.lane(side).length < max) this.setLane(side, [...this.lane(side), deck.ref]);
        if (!inLane) burstFrom(tile);
        this.changed();
      });
      return tile;
    });
    this.get('grid').replaceChildren(...(tiles.length ? tiles : [this.el('p', 'rs-sub', 'No decks match.')]));
  }

  toggleFavorite(ref) {
    const favs = this.favorites();
    const next = favs.includes(ref) ? favs.filter(r => r !== ref) : [ref, ...favs].slice(0, 24);
    try { globalThis.localStorage?.setItem(FAVS, JSON.stringify(next)); } catch { /* ignore */ }
    this.renderDrawer();
  }

  pairings() { return this.lane('steve').length * this.lane('opp').length; }

  renderPairs() {
    const n = this.pairings();
    const grid = this.get('pairgrid');
    grid.style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(this.lane('opp').length, 12))}, 9px)`;
    grid.replaceChildren(...Array.from({ length: Math.min(n, 96) }, (_, i) => { const dot = this.el('i'); dot.style.animationDelay = i * 12 + 'ms'; return dot; }));
    this.get('pair-note').textContent = n ? `${n} pairing${n === 1 ? '' : 's'}` : 'pick decks on both sides';
  }

  renderPilot() {
    const provider = this.s.provider ?? 'local';
    const select = this.get('provider');
    select.value = provider;
    if (select.options?.[1]) select.options[1].disabled = this.ready ? !this.ready.hasOpenAi : false;
    this.get('temp').disabled = provider !== 'local';
    const xmage = this.get('xmage');
    const model = this.get('model');
    if (!this.ready) return;
    xmage.textContent = this.ready.xmage ? 'XMage · ready' : 'XMage · offline';
    xmage.className = 'rs-pill ' + (this.ready.xmage ? 'is-ok' : 'is-err');
    const local = provider === 'local';
    const name = (local ? this.ready.local_default : this.ready.openai_model) || (local ? 'Unsloth' : 'OpenAI');
    const usable = local ? Boolean(this.ready.unsloth && this.ready.local_default) : Boolean(this.ready.hasOpenAi);
    model.textContent = name + (usable ? ' · ready' : local && this.ready.unsloth ? ' · keep one Gemma' : ' · offline');
    model.className = 'rs-pill ' + (usable ? 'is-ok' : 'is-err');
  }

  estimate() {
    const n = this.pairings();
    if (!n) return null;
    const shape = this.shape();
    const games = shape.id === 'single' ? 1 : shape.id === 'batch' ? this.s.games : null;
    const low = n * (games ?? EXPECTED_GAMES[this.s.bestOf]);
    const high = n * (games ?? this.s.bestOf);
    const minutes = low * MINUTES[this.s.format] * (this.podOn() ? 2 : 1) * (this.s.provider === 'openai' ? 0.6 : 1);
    return { low: Math.round(low), high, hours: minutes / 60 };
  }

  memoryOn() { return this.s.memory === 'latest' || this.s.toggles.shared; }

  renderSummary() {
    const box = this.get('summary');
    const estimate = this.estimate();
    const memOn = this.memoryOn();
    const badge = this.get('mem-badge');
    badge.className = 'rs-badge ' + (memOn ? 'mem-on' : 'mem-off');
    badge.textContent = memOn ? 'memory ON' : 'memory off';
    box.replaceChildren();
    if (!estimate) box.append(this.el('span', 'dim', 'Pick at least one deck for Steve and one to play against.'));
    else {
      const shape = this.shape();
      const n = this.pairings();
      const per = shape.id === 'single' ? 'one game' : shape.id === 'batch' ? `${this.s.games} game${this.s.games === 1 ? '' : 's'}` : `Bo${this.s.bestOf} each`;
      const gemma = this.ready?.local_default?.match(/gemma[-_ ]?(\d+)[-_ ]?(\d+b)?/iu);
      const brain = (this.s.provider ?? 'local') !== 'local' ? 'GPT' : gemma ? `Gemma ${gemma[1]}${gemma[2] ? ' ' + gemma[2].toUpperCase() : ''}` : 'Local';
      const time = estimate.hours < 1 ? `~${Math.max(5, Math.round(estimate.hours * 12) * 5)} min` : `~${estimate.hours.toFixed(estimate.hours < 10 ? 1 : 0)} h`;
      const games = estimate.low === estimate.high ? `${estimate.low} game${estimate.low === 1 ? '' : 's'}` : `≈ ${estimate.low}–${estimate.high} games`;
      box.append(
        this.el('span', '', `🎴 ${n} pairing${n === 1 ? '' : 's'} · ${per}`),
        this.el('span', 'dim', games),
        this.el('span', '', `🧠 ${brain}`),
        this.el('span', '', `🎮 ${{ autonomous: 'Autonomous', coaching: 'Coaching', benchmark: 'Benchmark' }[this.s.mode]}`),
        this.el('span', 'rs-badge ' + (memOn ? 'mem-on' : 'mem-off'), memOn ? '⚠ memory ON' : 'memory off'),
        ...(this.podOn() ? [this.el('span', '', '👑 pod')] : []),
        ...(shape.id === 'single' ? [] : [this.el('span', '', `⏱ ${time}`), this.el('span', 'dim', this.s.repeat && !this.podOn() ? '🔁 repeats until stopped' : 'stops when done')]),
      );
    }
    const go = this.get('go');
    go.textContent = this.busy ? '⏳ A run is going' : this.shape().id === 'single' ? '▶ Deal' : '▶ Run';
    go.disabled = !estimate || this.pending || this.busy || this.live || this.ready?.xmage === false;
  }

  // ── launching ───────────────────────────────────────────────────────────
  inputs() {
    const s = this.s;
    return {
      format: s.format, provider: s.provider ?? 'local', opponent_pilot: s.pilot, run: s.mode, temperature: Number(s.temperature),
      rules: s.toggles.rules, shared: s.toggles.shared, review: s.toggles.review, deck_memory: s.memory, tactical_review: s.tactical,
    };
  }

  async launch() {
    const go = this.get('go');
    if (go.disabled) return;
    const shape = this.shape();
    const steve = this.lane('steve');
    const opp = this.lane('opp');
    const base = this.inputs();
    let action = 'runs';
    let body;
    if (shape.id === 'single') {
      action = 'deal';
      body = { ...base, steve: steve[0], opponent: opp[0], pod: this.podOn(), calibration: this.s.mode === 'coaching' && this.s.toggles.calibration };
    } else if (this.podOn()) body = { ...base, steve: steve[0], opponent: opp[0], pod: true, count: this.s.games };
    else body = { ...base, steves: steve, opponents: opp, repeat: this.s.repeat, ...(shape.id === 'batch' ? { games: this.s.games } : { best_of: this.s.bestOf }) };
    this.pending = true;
    this.renderSummary();
    this.say(action === 'deal' ? 'Opening the table.' : `Pinning ${this.pairings()} pairing${this.pairings() === 1 ? '' : 's'} and starting the first game.`);
    try {
      const response = await this.api(action, body);
      burstFrom(go);
      this.say('');
      if (action === 'deal') this.hooks.onDeal?.(response.table);
      else { this.busy = true; this.picked = response.run.id; this.runs = [response.run, ...this.runs]; this.renderResults(); await this.loadRuns(); }
    } catch (error) { this.say(error.message); }
    finally { this.pending = false; this.renderSummary(); }
  }

  async openWorkshop(deck) {
    try {
      const id = deck.id || (await this.api('workshop', { ref: deck.ref, format: this.s.format })).id;
      await this.hooks.onWorkshop?.(id, deck.version && deck.version !== 'draft' ? deck.version : null);
    } catch (error) { this.say(error.message); }
  }

  async stop() {
    this.get('stop').disabled = true;
    try { await this.api('stop', {}); await this.loadRuns(); }
    catch (error) { this.say(error.message); this.get('stop').disabled = false; }
  }

  /** Copies a run's decks and settings back into Setup (older batch and gauntlet records included). */
  duplicate(run) {
    const setup = run.setup;
    const format = setup.format === 'modern' ? 'modern' : 'commander';
    const steves = setup.steves ?? [setup.steve].filter(Boolean);
    const opps = setup.opponents ?? [setup.opponent === 'mirror' ? setup.steve : setup.opponent].filter(Boolean);
    const known = new Set(this.decks[format].map(deck => deck.ref));
    if (![...steves, ...opps].every(ref => known.has(ref))) { this.say('A deck pinned by that run is no longer in Setup.'); return; }
    const shape = steves.length > 1 && opps.length > 1 ? 'matrix' : steves.length > 1 ? 'roulette' : opps.length > 1 || setup.best_of ? 'gauntlet' : 'batch';
    Object.assign(this.s, {
      format, shape, bestOf: setup.best_of ?? this.s.bestOf, games: setup.games ?? setup.count ?? this.s.games, repeat: setup.repeat === true,
      pilot: setup.opponent_pilot === 'steven' ? 'steven' : 'xmage', pod: setup.pod === true, mode: setup.run ?? 'benchmark',
      memory: setup.deck_memory === 'empty' ? 'empty' : 'latest', provider: setup.provider ?? this.s.provider,
      temperature: setup.temperature ?? this.s.temperature, tactical: setup.tactical_review ?? 'both',
    });
    Object.assign(this.s.toggles, { rules: setup.rules !== false, shared: setup.shared !== false, review: setup.review !== false, calibration: false });
    this.s.lanes[format] = { steve: steves, opp: opps };
    this.changed();
    this.say('Setup copied. The next run pins the current deck memory, model and shared knowledge.');
    this.get('shapes').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /** From the Table's "set it up" suggestion: Steve's deck, the opponent's, and the mode. */
  async suggest({ steve, opp, run } = {}) {
    if (!this.choices().length) await this.loadChoices();
    const find = pick => {
      for (const format of ['modern', 'commander']) {
        const deck = this.decks[format].find(d => d.ref === pick || d.name.toLowerCase() === String(pick).toLowerCase());
        if (deck) return { format, deck };
      }
      return null;
    };
    const a = steve ? find(steve) : null;
    const b = opp ? find(opp) : null;
    const format = a?.format ?? b?.format ?? this.s.format;
    Object.assign(this.s, { format, shape: 'single' });
    if (a?.format === format) this.s.lanes[format].steve = [a.deck.ref];
    if (b?.format === format) this.s.lanes[format].opp = [b.deck.ref];
    if (['coaching', 'autonomous', 'benchmark'].includes(run)) this.s.mode = run;
    this.changed();
  }

  // ── results ─────────────────────────────────────────────────────────────
  /** Every pairing's score in a run, older records included: a plain batch is one pairing of its games. */
  scores(run) {
    if (run.matches?.length) {
      return run.matches.map(m => ({ steveRef: m.steve_ref ?? run.setup.steve, steveName: m.steve_name ?? run.settings.seats.steve?.name ?? 'Steve',
        oppRef: m.ref, oppName: m.name, w: m.steve, l: m.opponent, status: m.status, games: m.games.length }));
    }
    const seats = run.settings.seats;
    const done = run.games.filter(g => g.status === 'completed');
    return [{ steveRef: run.setup.steve, steveName: seats.steve?.name ?? 'Steve', oppRef: run.setup.opponent, oppName: seats.opponent?.name ?? 'Opponent',
      w: done.filter(g => g.winner === 'steve').length, l: done.filter(g => g.winner === 'opponent').length,
      status: ['running', 'stopping'].includes(run.status) ? 'playing' : 'played', games: run.games.length }];
  }

  kind(run) {
    const steves = run.setup.steves?.length ?? 1;
    const opps = run.setup.opponents?.length ?? 1;
    if (steves > 1 && opps > 1) return '🔮 Matrix';
    if (steves > 1) return '🎡 Roulette';
    if (opps > 1 || run.setup.best_of) return '⚔️ Gauntlet';
    return '🔁 Batch';
  }

  renderResults() {
    const running = this.runs.find(run => ['running', 'stopping'].includes(run.status));
    if (!this.runs.some(run => run.id === this.picked)) this.picked = running?.id ?? this.runs[0]?.id ?? null;
    this.renderLive(running);
    const picked = this.runs.find(run => run.id === this.picked);
    this.renderMatrix(picked);
    const list = this.runs.map(run => {
      const row = this.el('li', run.id === this.picked ? 'is-picked' : '');
      const scores = this.scores(run);
      const done = run.games.filter(g => g.status === 'completed');
      const wins = done.filter(g => g.winner === 'steve').length;
      const steves = [...new Set(scores.map(s => s.steveName))];
      const opps = [...new Set(scores.map(s => s.oppName))];
      const name = steves.length === 1 && opps.length === 1 ? `${steves[0]} vs ${opps[0]}`
        : steves.length === 1 ? `${steves[0]} · ${opps.length} opponents` : opps.length === 1 ? `${steves.length} decks vs ${opps[0]}` : `${steves.length} decks × ${opps.length} opponents`;
      const won = scores.filter(s => s.status === 'won').length;
      const lost = scores.filter(s => s.status === 'lost').length;
      const when = new Date(run.started_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const memory = run.setup.deck_memory === 'empty' && run.setup.shared === false ? 'memory off' : 'memory on';
      const meta = [when, run.settings.model?.replace(/^.*\//u, '') ?? run.setup.provider, run.setup.run, memory, run.status,
        `${wins} of ${done.length} games won`, ...(won + lost ? [`${won} of ${won + lost} matches`] : []),
        ...(run.round > 1 ? [`round ${run.round}`] : [])].filter(Boolean).join(' · ');
      const body = this.el('div');
      body.append(this.el('b', '', `${this.kind(run)} · ${name}`), this.el('small', '', meta));
      const error = run.error || run.games.at(-1)?.error;
      if (error) body.append(this.el('small', '', error));
      const filedFail = run.games.filter(g => g.filed?.ok === false).length;
      if (filedFail) body.append(this.el('small', '', `${filedFail} game(s) failed to file to Deck Memory.`));
      const buttons = this.el('div', 'btns');
      const grid = this.el('button', 'rs-mini', '▦ Grid');
      grid.type = 'button';
      grid.addEventListener('click', () => { this.picked = run.id; this.renderResults(); });
      buttons.append(grid);
      if (!['running', 'stopping'].includes(run.status)) {
        const copy = this.el('button', 'rs-mini', 'Duplicate');
        copy.type = 'button';
        copy.addEventListener('click', () => this.duplicate(run));
        buttons.append(copy);
      }
      if (run.games.length) {
        const zip = this.el('a', 'rs-mini', '📦 Export');
        zip.href = '/api/commander/export?run=' + encodeURIComponent(run.id);
        zip.download = '';
        zip.title = 'Download this run and its game folders as one zip';
        buttons.append(zip);
      }
      row.append(body, buttons);
      return row;
    });
    this.get('list').replaceChildren(...(list.length ? list : [this.el('li', '', 'Runs will appear here after you start one.')]));
  }

  renderLive(run) {
    const box = this.get('live');
    box.hidden = !run;
    if (!run) return;
    const scores = this.scores(run);
    const playing = run.matches?.find(m => m.status === 'playing');
    const index = playing ? run.matches.indexOf(playing) : -1;
    const perRound = run.matches ? (run.setup.steves?.length ?? 1) * (run.setup.opponents?.length ?? 1) : 1;
    const settled = run.matches ? run.matches.filter(m => !['pending', 'playing'].includes(m.status)).length : run.games.length;
    const total = run.matches ? run.matches.length : run.setup.count;
    const score = playing ? scores[index] : scores[0];
    const game = (playing ? playing.games.length : run.games.length) + Number(Boolean(run.current));
    this.get('live-title').textContent = `${run.status === 'stopping' ? 'Stopping after this game · ' : 'Live · '}${score.steveName} vs. ${score.oppName}` +
      (run.current ? ` · game ${game}` : '') + (run.setup.best_of ? ` of Bo${run.setup.best_of} (${score.w}–${score.l})` : ` (${score.w}–${score.l})`);
    this.get('live-sub').textContent = run.matches
      ? `Pairing ${(index >= 0 ? index % perRound : settled % perRound) + 1} of ${perRound}${run.setup.repeat ? ` · round ${run.round ?? 1}` : ''} · ${run.games.length} games recorded`
      : `${run.games.length} of ${run.setup.count} games recorded`;
    this.get('live-bar').style.width = `${Math.round(100 * (run.setup.repeat ? (settled % perRound) / perRound : settled / Math.max(1, total)))}%`;
    this.get('watch').hidden = !run.current;
    this.get('stop').disabled = run.status === 'stopping';
  }

  /** Steve's decks down the side, opponents across: each cell is Steve's game wins–losses for that pairing, all rounds summed. */
  renderMatrix(run) {
    const box = this.get('matrix');
    box.replaceChildren();
    if (!run) return;
    const scores = this.scores(run);
    const rows = [...new Map(scores.map(s => [s.steveRef, s.steveName])).entries()];
    const cols = [...new Map(scores.map(s => [s.oppRef, s.oppName])).entries()];
    const cell = new Map();
    for (const s of scores) {
      const key = s.steveRef + '|' + s.oppRef;
      const c = cell.get(key) ?? { w: 0, l: 0, games: 0, playing: false };
      c.w += s.w; c.l += s.l; c.games += s.games; c.playing ||= s.status === 'playing' && ['running', 'stopping'].includes(run.status);
      cell.set(key, c);
    }
    const shade = (w, l) => `color-mix(in oklab, var(--cell-hi) ${Math.round(100 * w / (w + l))}%, var(--cell-lo))`;
    const table = this.el('table', 'rs-mx');
    const head = this.el('tr');
    head.append(this.el('th'), ...cols.map(([, name]) => this.el('th', '', name)), this.el('th', 'tot', 'Total'));
    const thead = this.el('thead');
    thead.append(head);
    const tbody = this.el('tbody');
    const colTotals = cols.map(() => ({ w: 0, l: 0 }));
    for (const [ref, name] of rows) {
      const tr = this.el('tr');
      tr.append(this.el('th', '', name));
      let w = 0, l = 0;
      cols.forEach(([opp, oppName], i) => {
        const c = cell.get(ref + '|' + opp);
        const td = this.el('td');
        if (!c || (!c.games && !c.playing)) { td.className = 'empty'; td.textContent = '·'; }
        else {
          td.textContent = `${c.w}–${c.l}`;
          td.append(this.el('small', '', c.playing ? 'live' : c.w + c.l ? `${Math.round(100 * c.w / (c.w + c.l))}%` : 'no result'));
          if (c.playing) td.className = 'now';
          if (c.w + c.l) td.style.background = shade(c.w, c.l);
          td.title = `${name} vs ${oppName}: ${c.w} won, ${c.l} lost, ${c.games} played`;
        }
        w += c?.w ?? 0; l += c?.l ?? 0;
        colTotals[i].w += c?.w ?? 0; colTotals[i].l += c?.l ?? 0;
        tr.append(td);
      });
      const tot = this.el('td', 'tot', w + l ? `${Math.round(100 * w / (w + l))}%` : '—');
      tot.append(this.el('small', '', `${w}–${l}`));
      tr.append(tot);
      tbody.append(tr);
    }
    if (rows.length > 1) {
      const tr = this.el('tr');
      tr.append(this.el('th', 'tot', 'Total'));
      for (const t of colTotals) {
        const td = this.el('td', 'tot', t.w + t.l ? `${Math.round(100 * t.w / (t.w + t.l))}%` : '—');
        td.append(this.el('small', '', `${t.w}–${t.l}`));
        tr.append(td);
      }
      tr.append(this.el('td'));
      tbody.append(tr);
    }
    table.append(thead, tbody);
    box.append(this.el('p', 'rs-matrix-title', `${this.kind(run)} · games Steve won–lost per pairing`), table);
  }
}
