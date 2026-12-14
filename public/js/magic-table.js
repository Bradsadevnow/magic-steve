/** The Table: Steve's live Magic game in the cockpit (server/magic/runtime.mjs). It draws what a player at the
 * table could see (both battlefields, his hand, the stack, the decision), his goals and plans, and
 * every decision, and in a coaching game it holds the controls: pause, one decision at a time, and a review of
 * each move (let him, ask him to reconsider, or play your own pick). It renders the server's snapshot and owns
 * no game state. */
import { burstFrom } from './sparkle.js';

const art = name => `/api/magic/art?name=${encodeURIComponent(name)}`;

/** A deck's colours as one glow for its box: two colours blend, five (or none) shimmer. */
const PIP_GLOW = { W: '#fff3c4', U: '#6cc4ff', B: '#b58cff', R: '#ff7a5c', G: '#6fe39a', C: '#c9c3d8' };
function deckGlow(colors = 'C') {
  const list = String(colors || 'C').split('').map(c => PIP_GLOW[c]).filter(Boolean);
  if (list.length <= 1) return list[0] || PIP_GLOW.C;
  return `linear-gradient(135deg, ${list.join(', ')})`;
}
let doc = globalThis.document;   // the page this Table draws in (set by the constructor)
const el = (tag, cls, text) => {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/** "T4 Precombat Main (Steve) YOUR_MAIN" -> { turn: 4, phase: 'Precombat Main', player: 'Steve' } */
export function readContext(context) {
  const m = /^T(\d+)\s+([^()]*?)\s*(?:\(([^)]*)\))?(?:\s|$)/u.exec(String(context || ''));
  return m ? { turn: Number(m[1]), phase: m[2] || '', player: m[3] || '' } : { turn: null, phase: '', player: '' };
}

const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
/** XMage's board doesn't mark lands: a card with no power that is a basic or taps for mana is drawn as one.
 * Mana creatures and lands turned into creatures keep their power, so they stay with the creatures. */
export function isLand(c) {
  if (c.is_land != null) return Boolean(c.is_land);
  if (c.power != null) return false;
  return BASICS.has(c.name) || (c.rules || []).some(r => /^\{T\}: Add \{/u.test(r));
}

/** How many deck boxes the grid draws at a time; "Show more" adds another page. */
const GRID_PAGE = 60;

const OUTCOME_LABEL = {
  chose: 'chose', passed: 'passed', chose_after_retry: 'chose on retry', passed_after_retry: 'passed on retry',
  invalid_fallback: 'runtime passed', runtime_forced: 'runtime picked', auto_passed: 'auto-pass', brad_chose: 'your pick', brad_passed: 'you passed',
};

const SCORE_LEVELS = [
  { score: 0, label: '0 Blunder' },
  { score: 1, label: '1 Weak' },
  { score: 2, label: '2 Fine' },
  { score: 3, label: '3 Good' },
  { score: 4, label: '4 Sharp' },
];
const QUICK_TAGS = [
  { id: 'wrong_target', label: 'wrong target' },
  { id: 'missed_line', label: 'missed line' },
  { id: 'bad_block', label: 'bad block' },
  { id: 'bad_attack', label: 'bad attack' },
  { id: 'good_restraint', label: 'good restraint' },
  { id: 'good_read', label: 'good read' },
  { id: 'plan_mismatch', label: 'plan mismatch' },
];

export class MagicTable {
  /** hooks (2026-12-13, the Steve dock): onLive(running) when a game starts or stops running, onTalk(open) when a
   * talk-through opens or is put away, onTableLine() when the table chat gains a line. */
  constructor(document, { onLive = null, onTalk = null, onTableLine = null } = {}) {
    doc = document;
    this.hooks = { onLive, onTalk, onTableLine };
    this.wasLive = false;
    this.chatLines = 0;
    const get = id => document.getElementById(id);
    this.root = get('table-panel');
    if (!this.root) return;
    this.status = get('table-status');
    this.startForm = get('table-start');
    this.startMsg = get('table-start-msg');
    this.gameEl = get('table-game');
    this.them = get('table-them');
    this.me = get('table-me');
    this.middle = get('table-middle');
    this.decisionBody = get('table-decision-body');
    this.proposal = get('table-proposal');
    this.proposalBody = get('table-proposal-body');
    this.proposalPrompt = get('table-proposal-prompt');
    this.proposalRaw = get('table-proposal-raw');
    this.proposalMsg = get('table-proposal-msg');
    this.overrideBtn = get('table-override');
    this.ledger = get('table-ledger');
    this.ledgerBody = get('table-ledger-body');
    this.recallList = get('table-recall-list');
    this.historyList = get('table-history-list');
    this.scoreSummary = get('table-score-summary');
    this.screenGame = get('table-screen-game');
    this.screenMind = get('table-screen-mind');
    this.screenSetup = get('table-screen-setup');
    this.screenBtnGame = get('table-screen-btn-game');
    this.screenBtnMind = get('table-screen-btn-mind');
    this.screenBtnSetup = get('table-screen-btn-setup');
    this.brainBtn = get('table-brain-toggle');
    this.brain = 'local';
    this.hasOpenAi = false;
    this.brainBtn?.addEventListener('click', () => void this.toggleBrain());
    void this.loadBrain();
    this.decks = [];
    this.deckCache = new Map();
    this.cardCache = new Map();
    this.hoverCardName = '';
    this.recentFromScorecard = { steve: [], opp: [] };
    this.gridLimit = { steve: GRID_PAGE, opp: GRID_PAGE };
    // Setup's own tabs: each deck gets the whole width; the versus cards jump back to their deck.
    for (const btn of this.root.querySelectorAll('[data-setup-tab]')) {
      btn.addEventListener('click', () => this.setSetupTab(btn.dataset.setupTab));
    }
    this.setupDeckPicker('steve', 'boros-aggro');
    this.setupDeckPicker('opp', 'selesnya-landfall');
    get('table-deck-swap')?.addEventListener('click', () => this.swapDecks());
    get('table-preflight-refresh')?.addEventListener('click', () => void this.loadSetupStatus());
    for (const btn of this.root.querySelectorAll('[data-preset]')) {
      btn.addEventListener('click', () => this.applyPreset(btn.dataset.preset));
    }
    void this.loadDecks();
    void this.loadSetupStatus();
    this.mindGrid = get('table-mind-grid');
    this.mindCol = get('table-mind-col');
    this.mindColToggle = get('table-toggle-mind-col');
    this.mindReopen = get('table-mind-reopen');
    const toggleMindSidebar = () => {
      const collapsed = this.mindCol ? !this.mindCol.hidden : false;
      if (this.mindCol) this.mindCol.hidden = collapsed;
      if (this.mindReopen) this.mindReopen.hidden = !collapsed;
      this.mindGrid?.classList.toggle('is-collapsed', collapsed);
      this.mindColToggle?.setAttribute('aria-expanded', String(!collapsed));
    };
    this.mindColToggle?.addEventListener('click', toggleMindSidebar);
    this.mindReopen?.addEventListener('click', toggleMindSidebar);
    this.chatLog = get('table-chat-log');
    this.chatForm = get('table-chat-form');
    this.chatInput = get('table-chat-input');
    this.buttons = { pause: get('table-pause'), step: get('table-step'), resume: get('table-resume'), stop: get('table-stop') };
    this.reviewWrap = get('table-review-wrap');
    this.review = get('table-review');
    this.table = null;
    this.picked = new Set();   // your pick, for "play my pick instead"
    this.lastDecision = 0;
    this.scores = {};
    this.scoreGameId = null;
    this.scoringOpenN = null;
    this.inspectOpenN = null;
    this.inspectCache = {};
    const paramScreen = new URLSearchParams(globalThis.location?.search || '').get('table');
    this.screen = paramScreen === 'mind' ? 'mind' : paramScreen === 'setup' ? 'setup' : 'game';
    this.screenBtnGame?.addEventListener('click', () => this.setScreen('game'));
    this.screenBtnMind?.addEventListener('click', () => this.setScreen('mind'));
    this.screenBtnSetup?.addEventListener('click', () => this.setScreen('setup'));
    this.setScreen(this.screen);
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('magic-steve-table') : null;
    this.channel?.unref?.(); // Node only (the tests): an open channel must not keep the process alive. Browsers have no unref.
    this.channel?.addEventListener('message', ({ data }) => {
      if (data?.type === 'scores') this.applyScoresUpdate(data);
      if (data?.type === 'picked' && this.table) {
        this.picked = new Set(data.picked || []);
        this.render(this.table);
      }
    });
    globalThis.window?.addEventListener('focus', () => {
      void this.refresh();
      if (this.scoreGameId) void this.loadScores(this.scoreGameId);
    });

    this.startForm.addEventListener('submit', event => { event.preventDefault(); void this.start(); });
    for (const [what, btn] of Object.entries(this.buttons)) {
      btn.addEventListener('click', () => {
        if (what === 'stop' && globalThis.confirm?.('Stop this game? It is saved as stopped and not filed.') === false) return;
        void this.post(what);
      });
    }
    this.review.addEventListener('change', () => void this.post('review', { on: this.review.checked }));
    get('table-approve').addEventListener('click', event => { burstFrom(event.currentTarget); void this.decide({ action: 'approve' }); });
    this.overrideBtn.addEventListener('click', () => void this.decide({ action: 'override', reply: this.pickReply() }));
    get('table-reconsider-btn')?.addEventListener('click', () => {
      const note = this.chatInput?.value?.trim() || '';
      void this.decide({ action: 'reconsider', note }).then(ok => {
        if (ok && note && this.chatInput) this.chatInput.value = '';
      });
    });
    this.chatForm.addEventListener('submit', event => { event.preventDefault(); void this.chat(); });
    // Talking a decision through (Brad, 2026-12-13).
    this.talk = { panel: get('table-talk'), decision: get('table-talk-decision'), prompt: get('table-talk-prompt'), log: get('table-talk-log'),
      form: get('table-talk-form'), input: get('table-talk-input'), msg: get('table-talk-msg'), result: get('table-talk-result'), at: null };
    this.talk.form?.addEventListener('submit', event => { event.preventDefault(); void this.sendTalk(); });
    get('table-talk-close')?.addEventListener('click', event => { burstFrom(event.currentTarget); void this.closeTalk(); });
    get('table-talk-hide')?.addEventListener('click', () => { this.talk.panel.hidden = true; this.hooks.onTalk?.(false); });
    void this.refresh();
  }

  async refresh() {
    try {
      const res = await fetch('/api/magic/state');
      const data = await res.json();
      if (data.ok) this.render(data);
    } catch { /* the socket will bring the next update */ }
  }

  async post(route, body = {}) {
    const res = await fetch(`/api/magic/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'No answer from the server.' }));
    if (data.ok && data.game !== undefined) this.render(data);
    return data;
  }

  async start() {
    const get = id => doc.getElementById(id);
    const steveDeck = get('table-deck-steve')?.value || 'boros-aggro';
    const oppDeck = get('table-deck-opp')?.value || 'selesnya-landfall';
    this.recordRecentDeck('steve', steveDeck);
    this.recordRecentDeck('opp', oppDeck);
    this.startMsg.textContent = 'Opening the table… (the XMage windows take a minute)';
    const data = await this.post('games', {
      mode: 'knowledge', run_mode: get('table-start-run').value, temperature: Number(get('table-start-temp').value),
      deck: steveDeck,
      opponent_deck: oppDeck,
      deck_type: get('table-start-format')?.value || 'Constructed - Freeform',
      paused: get('table-start-paused').checked, review: get('table-start-review').checked, file: get('table-start-file').checked, launch: true,
      rules: Boolean(get('table-start-rules')?.checked),
    });
    this.startMsg.textContent = data.ok ? '' : data.error;
    if (data.ok) { burstFrom(get('table-start-go')); this.setScreen('game'); }
  }

  async decide(verdict) {
    this.proposalMsg.textContent = '';
    const data = await this.post('decision', verdict);
    if (!data.ok) this.proposalMsg.textContent = data.error;
    else this.picked.clear();
    return data.ok;
  }

  async chat() {
    const text = this.chatInput.value.trim();
    if (!text) return;
    this.chatInput.value = '';
    this.chatInput.disabled = true;
    const data = await this.post('chat', { message: text });
    if (!data.ok) {
      this.chatInput.disabled = false;
      this.chatInput.value = text;   // nothing was said: give his words back
      this.chatLog.append(el('li', 'table-chat-line table-chat-line--error', data.error));
    } else if (this.table?.active && this.table?.game?.status === 'running' && this.table?.game?.run_mode !== 'benchmark') {
      this.chatInput.disabled = false;
    }
    this.chatInput.focus();
  }

  setScreen(screen) {
    this.screen = screen === 'mind' ? 'mind' : screen === 'setup' ? 'setup' : 'game';
    if (this.screenGame) this.screenGame.hidden = this.screen !== 'game';
    if (this.screenMind) this.screenMind.hidden = this.screen !== 'mind';
    if (this.screenSetup) this.screenSetup.hidden = this.screen !== 'setup';
    this.screenBtnGame?.classList.toggle('active', this.screen === 'game');
    this.screenBtnGame?.setAttribute('aria-pressed', String(this.screen === 'game'));
    this.screenBtnMind?.classList.toggle('active', this.screen === 'mind');
    this.screenBtnMind?.setAttribute('aria-pressed', String(this.screen === 'mind'));
    this.screenBtnSetup?.classList.toggle('active', this.screen === 'setup');
    this.screenBtnSetup?.setAttribute('aria-pressed', String(this.screen === 'setup'));
    if (this.screen === 'setup') void this.loadSetupStatus();
  }

  applyPreset(preset) {
    const get = id => doc.getElementById(id);
    for (const btn of this.root.querySelectorAll('[data-preset]')) {
      btn.classList.toggle('active', btn.dataset.preset === preset);
    }
    if (preset === 'coaching') {
      get('table-start-run').value = 'coaching';
      get('table-start-review').checked = true;
      get('table-start-paused').checked = false;
      get('table-start-file').checked = true;
    } else if (preset === 'autonomous') {
      get('table-start-run').value = 'autonomous';
      get('table-start-review').checked = false;
      get('table-start-paused').checked = false;
      get('table-start-file').checked = true;
    } else if (preset === 'benchmark') {
      get('table-start-run').value = 'benchmark';
      get('table-start-review').checked = false;
      get('table-start-paused').checked = false;
      get('table-start-file').checked = false;
    }
  }

  swapDecks() {
    const sSel = doc.getElementById('table-deck-steve');
    const oSel = doc.getElementById('table-deck-opp');
    if (!sSel || !oSel) return;
    const sVal = sSel.value;
    const oVal = oSel.value;
    const ensureOpt = (sel, val) => {
      if (!val || [...sel.options].some(o => o.value === val)) return;
      const d = this.decks.find(x => x.path === val);
      if (d) {
        const opt = el('option', null, `${d.name}  (${d.category})`);
        opt.value = d.path;
        sel.prepend(opt);
      }
    };
    ensureOpt(sSel, oVal);
    ensureOpt(oSel, sVal);
    sSel.value = oVal;
    oSel.value = sVal;
    void this.previewDeck(sSel.value, doc.getElementById('table-deck-preview-steve'));
    void this.previewDeck(oSel.value, doc.getElementById('table-deck-preview-opp'));
    this.refreshDeckTrays();
  }

  async loadSetupStatus() {
    const data = await this.api('/api/magic/setup-status').catch(() => null);
    if (!data?.ok) return;
    const xm = doc.getElementById('table-preflight-xmage');
    const br = doc.getElementById('table-preflight-brain');
    if (xm) {
      xm.textContent = data.xmage ? '● XMage :17171 ready' : '○ XMage :17171 offline';
      xm.classList.toggle('is-ok', Boolean(data.xmage));
      xm.classList.toggle('is-err', !data.xmage);
    }
    if (br) {
      const ok = data.brain === 'openai' ? data.hasOpenAi : data.unsloth;
      const label = data.brain === 'openai' ? 'OpenAI' : 'Unsloth';
      br.textContent = ok ? `● ${label} ready` : `○ ${label} offline`;
      br.classList.toggle('is-ok', Boolean(ok));
      br.classList.toggle('is-err', !ok);
    }
    const overall = doc.getElementById('table-scorecard-overall');
    const body = doc.getElementById('table-scorecard-body');
    if (!body) return;
    body.replaceChildren();
    const rows = data.scorecard || [];
    const totalGames = rows.reduce((s, r) => s + (r.games || 0), 0);
    const totalWins = rows.reduce((s, r) => s + (r.wins || 0), 0);
    if (overall) {
      const avgScore = data.scores?.average != null ? ` · Human avg ${data.scores.average}/4 (${data.scores.total})` : '';
      overall.textContent = totalGames ? `${totalWins}-${totalGames - totalWins} (${Math.round((totalWins / totalGames) * 100)}% win)${avgScore}` : 'No finished games yet';
    }
    if ((data.recent || []).length) {
      this.syncRecentFromScorecard(data.recent);
      const list = el('ul', 'table-recent-games');
      for (const g of data.recent) {
        const li = el('li', `table-recent-game win-${g.winner}`);
        li.append(
          el('span', 'table-recent-who', g.winner === 'steve' ? '✓ Won' : '✗ Lost'),
          el('span', null, `${g.deck} vs ${g.opponent_deck}`),
          el('span', 'subtext', `${g.run_mode}${g.turns ? ` · ${g.turns}T` : ''}`),
        );
        list.append(li);
      }
      body.append(list);
    } else {
      body.append(el('p', 'subtext', 'Deal a game to start building Steve’s scorecard.'));
    }
  }

  readDeckListStorage(key) {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x) : [];
    } catch { return []; }
  }

  writeDeckListStorage(key, list) {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(list)); } catch { /* ignore */ }
  }

  getFavoriteDecks() {
    return this.readDeckListStorage('magic_steve_deck_favs');
  }

  toggleFavoriteDeck(deckPath) {
    if (!deckPath) return;
    const favs = this.getFavoriteDecks();
    const idx = favs.indexOf(deckPath);
    if (idx >= 0) favs.splice(idx, 1);
    else favs.unshift(deckPath);
    this.writeDeckListStorage('magic_steve_deck_favs', favs.slice(0, 24));
    this.refreshDeckTrays();
  }

  recordRecentDeck(who, deckPath) {
    if (!deckPath) return;
    const key = `magic_steve_deck_recent_${who}`;
    const next = [deckPath, ...this.readDeckListStorage(key).filter(x => x !== deckPath)].slice(0, 6);
    this.writeDeckListStorage(key, next);
    this.refreshDeckTrays();
  }

  resolveDeckMeta(nameOrPath) {
    if (!nameOrPath) return null;
    const clean = String(nameOrPath).toLowerCase();
    return this.decks.find(d => d.path === nameOrPath)
      || this.decks.find(d => d.name.toLowerCase() === clean)
      || this.decks.find(d => d.path.toLowerCase().endsWith(`/${clean}.dck`) || d.path.toLowerCase().endsWith(`\\${clean}.dck`));
  }

  syncRecentFromScorecard(recentGames = []) {
    const steve = [];
    const opp = [];
    for (const g of recentGames) {
      if (g.deck && !steve.includes(g.deck)) steve.push(g.deck);
      if (g.opponent_deck && !opp.includes(g.opponent_deck)) opp.push(g.opponent_deck);
    }
    this.recentFromScorecard = { steve: steve.slice(0, 6), opp: opp.slice(0, 6) };
    this.refreshDeckTrays();
  }

  selectDeckPath(who, deckPath) {
    const select = doc.getElementById(`table-deck-${who}`);
    const preview = doc.getElementById(`table-deck-${who === 'steve' ? 'preview-steve' : 'preview-opp'}`);
    if (!select || !deckPath) return;
    if (![...select.options].some(o => o.value === deckPath)) {
      const d = this.decks.find(x => x.path === deckPath);
      const opt = el('option', null, d ? `[${d.colors || 'C'}] ${d.name}  (${d.category})` : deckPath);
      opt.value = deckPath;
      select.prepend(opt);
    }
    select.value = deckPath;
    void this.previewDeck(deckPath, preview);
    this.refreshDeckTrays();
  }

  /** Steve's chat card picked decks or a whole match (2026-12-13): fill the setup and open the Match screen. */
  applySuggestion({ steve = null, opp = null, run = null } = {}) {
    for (const d of [steve, opp]) if (d && !this.decks.some(x => x.path === d.path)) this.decks.push(d);
    if (steve) { this.selectDeckPath('steve', steve.path); this.recordRecentDeck('steve', steve.path); }
    if (opp) { this.selectDeckPath('opp', opp.path); this.recordRecentDeck('opp', opp.path); }
    const runSelect = doc.getElementById('table-start-run');
    if (run && runSelect && [...runSelect.options].some(o => o.value === run)) runSelect.value = run;
    this.setScreen('setup');
    this.setSetupTab(steve && opp || run ? 'match' : steve ? 'steve' : 'opp');
    this.startMsg.textContent = 'Steve set this up from the chat. Deal when you\'re ready ✨';
  }

  setSetupTab(tab) {
    const which = ['steve', 'opp', 'match'].includes(tab) ? tab : 'steve';
    for (const btn of this.root.querySelectorAll('.setup-tab')) {
      const on = btn.dataset.setupTab === which;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    for (const pane of this.root.querySelectorAll('[data-setup-pane]')) pane.hidden = pane.dataset.setupPane !== which;
    if (which !== 'match') doc.querySelector?.(`#table-deck-${which}-grid .deck-tile.is-selected`)?.scrollIntoView?.({ block: 'nearest' });
  }

  /** One deck box in the grid: its cover card's art, its colours as a glow, its name and pips. */
  deckTile(who, d) {
    const tile = el('button', `deck-tile${d.cover ? '' : ' no-art'}`);
    tile.type = 'button';
    tile.dataset.path = d.path;
    tile.style.setProperty('--deck-glow', deckGlow(d.colors));
    tile.title = `${d.name} · ${d.category}${d.cover ? ` · cover: ${d.cover}` : ''}`;
    if (d.cover) {
      const img = el('img', 'deck-tile-art');
      img.alt = '';
      img.loading = 'lazy';
      img.src = art(d.cover);
      img.addEventListener('error', () => { img.remove(); tile.classList.add('no-art'); }, { once: true });
      tile.append(img);
    }
    const info = el('span', 'deck-tile-info');
    const pips = el('span', 'deck-tile-pips');
    for (const c of (d.colors || 'C').split('')) pips.append(el('span', `mana-pip pip-${c}`, c));
    info.append(pips, el('span', 'deck-tile-name', d.name), el('span', 'deck-tile-cat', d.category));
    tile.append(el('span', 'deck-tile-scrim'), info, el('span', 'deck-tile-check', '✦'));
    tile.addEventListener('click', event => {
      this.selectDeckPath(who, d.path);
      burstFrom(event.currentTarget);
    });
    return tile;
  }

  /** The face of a chosen deck on the Match screen. */
  versusFace(target, meta, who) {
    if (!target) return;
    target.replaceChildren();
    target.style.setProperty('--deck-glow', deckGlow(meta?.colors));
    if (meta?.cover) {
      const img = el('img', 'vs-art');
      img.alt = '';
      img.src = art(meta.cover);
      img.addEventListener('error', () => img.remove(), { once: true });
      target.append(img);
    }
    const info = el('span', 'vs-info');
    const pips = el('span', 'deck-tile-pips');
    for (const c of (meta?.colors || 'C').split('')) pips.append(el('span', `mana-pip pip-${c}`, c));
    info.append(el('span', 'vs-who', who === 'steve' ? 'Steve' : 'The Mage'), el('span', 'vs-name', meta?.name || 'No deck yet'), pips,
      el('span', 'vs-cat', meta ? `${meta.category}${meta.count ? ` · ${meta.count} cards` : ''}` : 'Pick one'));
    target.append(el('span', 'vs-scrim'), info);
  }

  /** After any pick, swap or filter: mark the chosen tile, name it on its tab, and redraw the versus cards and Deal bar. */
  refreshDeckChoice() {
    const chosen = {};
    for (const who of ['steve', 'opp']) {
      const value = doc.getElementById(`table-deck-${who}`)?.value || '';
      const meta = this.decks.find(d => d.path === value) || null;
      chosen[who] = meta;
      const grid = doc.getElementById(`table-deck-${who}-grid`);
      for (const tile of grid?.querySelectorAll?.('.deck-tile') || []) tile.classList.toggle('is-selected', tile.dataset.path === value);
      const tab = doc.getElementById(`table-setup-tab-${who}`);
      if (tab) tab.textContent = meta?.name || '…';
      this.versusFace(doc.getElementById(`table-vs-${who}`), meta, who);
    }
    const summary = doc.getElementById('table-dealbar-summary');
    if (summary) {
      summary.replaceChildren(el('strong', null, chosen.steve?.name || '…'), el('span', 'setup-dealbar-vs', ' vs '), el('strong', null, chosen.opp?.name || '…'));
    }
  }

  refreshDeckTrays() {
    doc.getElementById('table-deck-steve')?._renderTray?.();
    doc.getElementById('table-deck-opp')?._renderTray?.();
  }

  setupDeckPicker(who, defaultName) {
    const get = id => doc.getElementById(id);
    const select = get(`table-deck-${who}`);
    const catSelect = get(`table-deck-${who}-cat`);
    const colorSelect = get(`table-deck-${who}-color`);
    const pipsBox = get(`table-deck-${who}-pips`);
    const search = get(`table-deck-${who}-search`);
    const randBtn = get(`table-deck-${who}-rand`);
    const favBtn = get(`table-deck-${who}-fav`);
    const tray = get(`table-deck-${who}-tray`);
    const preview = get(`table-deck-${who === 'steve' ? 'preview-steve' : 'preview-opp'}`);
    if (!select) return;
    select.dataset.defaultName = defaultName;
    if (pipsBox && colorSelect) {
      const pipOpts = [
        { value: '', label: 'All', title: 'All colors' },
        { value: 'W', label: 'W', title: 'White' },
        { value: 'U', label: 'U', title: 'Blue' },
        { value: 'B', label: 'B', title: 'Black' },
        { value: 'R', label: 'R', title: 'Red' },
        { value: 'G', label: 'G', title: 'Green' },
        { value: 'multi', label: '✦', title: 'Multicolor' },
        { value: 'C', label: '◇', title: 'Colorless' },
      ];
      pipsBox.replaceChildren();
      const syncPips = () => {
        for (const b of pipsBox.children) b.classList.toggle('active', b.dataset.color === colorSelect.value);
      };
      for (const opt of pipOpts) {
        const btn = el('button', `deck-pip-btn${opt.value ? ` pip-${opt.value}` : ' pip-all'}`, opt.label);
        btn.type = 'button';
        btn.dataset.color = opt.value;
        btn.title = opt.title;
        btn.addEventListener('click', () => {
          colorSelect.value = colorSelect.value === opt.value && opt.value !== '' ? '' : opt.value;
          syncPips();
          renderOptions();
        });
        pipsBox.append(btn);
      }
      syncPips();
    }
    const renderCategories = () => {
      if (!catSelect) return;
      const cats = [...new Set(this.decks.map(d => d.category))];
      catSelect.replaceChildren();
      catSelect.append(el('option', null, 'All folders'));
      catSelect.firstChild.value = '';
      for (const c of cats) {
        const opt = el('option', null, c);
        opt.value = c;
        catSelect.append(opt);
      }
    };
    const matchColor = (d, col) => {
      if (!col) return true;
      if (col === 'multi') return (d.colors || '').length > 1;
      if (col === 'C') return d.colors === 'C';
      return (d.colors || '').includes(col);
    };
    const filteredDecks = () => {
      const q = (search?.value || '').trim().toLowerCase();
      const cat = catSelect?.value || '';
      const col = colorSelect?.value || '';
      return this.decks.filter(d => (!cat || d.category === cat) && matchColor(d, col) && (!q || `${d.category} ${d.colors || ''} ${d.name}`.toLowerCase().includes(q)));
    };
    const renderOptions = () => {
      const prevVal = select.value;
      const list = filteredDecks().slice(0, 250);
      select.replaceChildren();
      for (const d of list) {
        const opt = el('option', null, `[${d.colors || 'C'}] ${d.name}  (${d.category})`);
        opt.value = d.path;
        select.append(opt);
      }
      if (prevVal && list.some(d => d.path === prevVal)) select.value = prevVal;
      else if (!(search?.value || '').trim() && !(catSelect?.value || '') && !(colorSelect?.value || '')) {
        const def = list.find(d => d.name.toLowerCase() === defaultName);
        if (def) select.value = def.path;
      }
      void this.previewDeck(select.value, preview);
      renderGrid();
      renderTray();
    };
    const renderGrid = () => {
      const grid = get(`table-deck-${who}-grid`);
      if (!grid) return;
      const list = filteredDecks();
      const shown = list.slice(0, this.gridLimit[who]);
      grid.replaceChildren(...shown.map(d => this.deckTile(who, d)));
      if (!list.length) grid.append(el('p', 'deck-grid-empty', 'No decks match. Try another folder or colour.'));
      if (list.length > shown.length) {
        const more = el('button', 'btn sm quiet deck-grid-more', `Show more (${list.length - shown.length} left)`);
        more.type = 'button';
        more.addEventListener('click', () => { this.gridLimit[who] += GRID_PAGE; renderGrid(); this.refreshDeckChoice(); });
        grid.append(more);
      }
    };
    const resetGrid = () => { this.gridLimit[who] = GRID_PAGE; };
    const renderTray = () => {
      const current = select.value;
      const favs = this.getFavoriteDecks();
      if (favBtn) {
        const isFav = Boolean(current && favs.includes(current));
        favBtn.classList.toggle('is-fav', isFav);
        favBtn.textContent = isFav ? '★ Starred' : '☆ Fav';
      }
      if (!tray) return;
      tray.replaceChildren();
      const makeChip = (deckPath, { removable = false } = {}) => {
        const meta = this.resolveDeckMeta(deckPath);
        const resolvedPath = meta?.path || deckPath;
        const label = meta?.name || String(deckPath).replace(/\.dck$/iu, '');
        const colors = (meta?.colors || '').split('').filter(Boolean);
        const chip = el('button', `deck-chip${current === resolvedPath ? ' is-active' : ''}`);
        chip.type = 'button';
        chip.title = meta ? `${meta.name} (${meta.category})` : resolvedPath;
        for (const c of colors) chip.append(el('span', `deck-chip-dot pip-${c}`));
        chip.append(el('span', 'deck-chip-name', label));
        chip.addEventListener('click', () => this.selectDeckPath(who, resolvedPath));
        if (removable) {
          const x = el('span', 'deck-chip-remove', '×');
          x.title = 'Remove favorite';
          x.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleFavoriteDeck(resolvedPath);
          });
          chip.append(x);
        }
        return chip;
      };

      const favRow = el('div', 'deck-tray-row');
      favRow.append(el('span', 'deck-tray-label', '★ Favorites'));
      const favChips = el('div', 'deck-tray-chips');
      if (favs.length) {
        for (const f of favs) favChips.append(makeChip(f, { removable: true }));
      } else {
        favChips.append(el('span', 'deck-tray-empty', 'Click ☆ Fav to pin decks here'));
      }
      favRow.append(favChips);
      tray.append(favRow);

      const storedRecent = this.readDeckListStorage(`magic_steve_deck_recent_${who}`);
      const mergedRecent = [...storedRecent];
      for (const r of (this.recentFromScorecard?.[who] || [])) {
        const meta = this.resolveDeckMeta(r);
        const val = meta?.path || r;
        if (val && !mergedRecent.includes(val)) mergedRecent.push(val);
      }
      const recentList = mergedRecent.slice(0, 6);
      if (recentList.length) {
        const recRow = el('div', 'deck-tray-row');
        recRow.append(el('span', 'deck-tray-label', '🕘 Recent'));
        const recChips = el('div', 'deck-tray-chips');
        for (const r of recentList) recChips.append(makeChip(r));
        recRow.append(recChips);
        tray.append(recRow);
      }
      this.refreshDeckChoice();
    };
    select._renderCategories = renderCategories;
    select._renderOptions = renderOptions;
    select._renderTray = renderTray;
    catSelect?.addEventListener('change', () => { resetGrid(); renderOptions(); });
    colorSelect?.addEventListener('change', () => { resetGrid(); renderOptions(); });
    search?.addEventListener('input', () => { resetGrid(); renderOptions(); });
    select.addEventListener('change', () => {
      void this.previewDeck(select.value, preview);
      renderTray();
    });
    favBtn?.addEventListener('click', () => {
      if (!select.value) return;
      this.toggleFavoriteDeck(select.value);
      burstFrom(favBtn);
    });
    randBtn?.addEventListener('click', () => {
      const pool = filteredDecks();
      if (!pool.length) return;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      this.selectDeckPath(who, pick.path);
    });
  }

  async loadDecks() {
    const data = await this.api('/api/magic/decks').catch(() => null);
    if (!data?.ok) return;
    this.decks = data.decks || [];
    const countEl = doc.getElementById('table-deck-count');
    if (countEl) countEl.textContent = `${this.decks.length} decks available`;
    doc.getElementById('table-deck-steve')?._renderCategories?.();
    doc.getElementById('table-deck-opp')?._renderCategories?.();
    doc.getElementById('table-deck-steve')?._renderOptions?.();
    doc.getElementById('table-deck-opp')?._renderOptions?.();
    this.refreshDeckTrays();
  }

  renderHoverCardDetails(tip, card) {
    const cost = tip.querySelector('.deck-hover-cost');
    const type = tip.querySelector('.deck-hover-type');
    const text = tip.querySelector('.deck-hover-text');
    const pt = tip.querySelector('.deck-hover-pt');
    if (cost) cost.textContent = card?.mana_cost ? card.mana_cost.replace(/[{}]/gu, ' ').trim() : '';
    if (type) type.textContent = card?.type_line || '';
    if (text) text.textContent = card?.oracle_text || (card ? '(No rules text)' : 'Loading card text…');
    if (pt) {
      pt.textContent = card?.power != null && card?.toughness != null ? `${card.power}/${card.toughness}` : '';
      pt.hidden = !pt.textContent;
    }
  }

  async showDeckHover(cardName, count, anchorEl) {
    if (!doc?.body) return;
    this.hoverCardName = cardName;
    let tip = doc.getElementById('table-deck-hover');
    if (!tip) {
      tip = el('div', 'deck-hover-card');
      tip.id = 'table-deck-hover';
      tip.hidden = true;
      const img = el('img', 'deck-hover-img');
      img.alt = '';
      const head = el('div', 'deck-hover-head');
      head.append(el('span', 'deck-hover-meta'), el('span', 'deck-hover-cost'));
      const body = el('div', 'deck-hover-body');
      body.append(head, el('div', 'deck-hover-type'), el('div', 'deck-hover-text'), el('div', 'deck-hover-pt'));
      tip.append(img, body);
      doc.body.append(tip);
    }
    const img = tip.querySelector('.deck-hover-img');
    const meta = tip.querySelector('.deck-hover-meta');
    if (img) img.src = art(cardName);
    if (meta) meta.textContent = `${count}× ${cardName}`;
    const cached = this.cardCache.get(cardName);
    this.renderHoverCardDetails(tip, cached || null);
    const rect = anchorEl.getBoundingClientRect();
    const left = Math.min(window.innerWidth - 290, Math.max(12, rect.right + 12));
    const top = Math.min(window.innerHeight - 360, Math.max(12, rect.top - 40));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tip.hidden = false;
    if (!cached) {
      const data = await this.api(`/api/magic/card?name=${encodeURIComponent(cardName)}`).catch(() => null);
      if (data?.ok && data.card) {
        this.cardCache.set(cardName, data.card);
        if (this.hoverCardName === cardName && !tip.hidden) this.renderHoverCardDetails(tip, data.card);
      } else if (this.hoverCardName === cardName && !tip.hidden) {
        this.renderHoverCardDetails(tip, { type_line: '', oracle_text: '(No card text found)' });
      }
    }
  }

  hideDeckHover() {
    this.hoverCardName = '';
    const tip = doc?.getElementById('table-deck-hover');
    if (tip) tip.hidden = true;
  }

  async previewDeck(deckPath, targetEl) {
    if (!targetEl) return;
    if (!deckPath) { targetEl.replaceChildren(); return; }
    let d = this.deckCache?.get(deckPath);
    if (!d) {
      const data = await this.api(`/api/magic/decks?path=${encodeURIComponent(deckPath)}`).catch(() => null);
      if (!data?.ok) { targetEl.replaceChildren(el('p', 'subtext', 'Could not load decklist.')); return; }
      d = data.deck;
      this.deckCache?.set(deckPath, d);
    }
    const meta = this.decks.find(x => x.path === deckPath);
    const colors = (meta?.colors || 'C').split('');
    const LAND_RE = /\b(Plains|Island|Swamp|Mountain|Forest|Wastes|Foundry|Shrine|Fountain|Garden|Vantage|Verge|Retreat|Fortress|Chapel|Grove|Strand|Heath|Flats|Mesa|Wastes|Koilos|Forge|Brushland|Grave|Vents|Pool|Canal|Shores|Catacomb|Falls|Harbor|Delta|Tarn|Rainforest|River|Reef|Coast|Crypt|Tomb|Cliffs|Summit|Cemetery|Mire|Catacombs|Springs|Ground|Thicket|Gorge|Crag|Foothills|Lair|Passage|Bridge|Temple|Sanctum|Gate|Bog|Fen|Cavern|Tower|Citadel|Campus|Triome|Meadow|Bivouac|Monastery|Outpost|Palace|Frontier|Shire|Grotto|Quarry|Marsh|Heathland)\b/iu;
    const isLikelyLand = name => BASICS.has(name) || LAND_RE.test(name);
    const spells = (d.main || []).filter(c => !isLikelyLand(c.name)).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const lands = (d.main || []).filter(c => isLikelyLand(c.name)).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const sb = (d.sideboard || []).slice().sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const heroCard = spells[0]?.name || d.main?.[0]?.name || '';

    const frag = doc.createDocumentFragment();
    const hero = el('div', 'deck-box-hero');
    if (heroCard) {
      const bg = el('img', 'deck-box-bg');
      bg.alt = '';
      bg.src = art(heroCard);
      bg.addEventListener('error', () => bg.remove(), { once: true });
      hero.append(bg);
    }
    const heroScrim = el('div', 'deck-box-scrim');
    const heroInfo = el('div', 'deck-box-info');
    const titleRow = el('div', 'deck-box-title-row');
    titleRow.append(el('strong', 'deck-box-name', meta?.name || deckPath));
    const pips = el('span', 'deck-box-pips');
    for (const c of colors) pips.append(el('span', `mana-pip pip-${c}`, c));
    titleRow.append(pips);
    const subRow = el('div', 'deck-box-sub');
    if (meta?.category) subRow.append(el('span', 'deck-box-cat', meta.category));
    subRow.append(el('span', 'deck-box-counts', `${d.mainCount} Main${d.sideCount ? ` · ${d.sideCount} SB` : ''}`));
    heroInfo.append(titleRow, subRow);
    hero.append(heroScrim, heroInfo);
    frag.append(hero);

    const addSection = (title, cards) => {
      if (!cards.length) return;
      const total = cards.reduce((sum, c) => sum + c.count, 0);
      frag.append(el('div', 'deck-section-label', `${title} (${total})`));
      const grid = el('div', 'deck-card-grid');
      for (const c of cards) {
        const row = el('div', `deck-card-row${c.count >= 4 ? ' is-playset' : ''}`);
        const thumb = el('img', 'deck-card-thumb');
        thumb.alt = '';
        thumb.loading = 'lazy';
        thumb.src = art(c.name);
        thumb.addEventListener('error', () => thumb.remove(), { once: true });
        row.append(
          thumb,
          el('span', 'deck-card-fade'),
          el('span', 'deck-card-title', c.name),
          el('span', 'deck-card-qty', `${c.count}×`),
        );
        row.addEventListener('mouseenter', () => this.showDeckHover(c.name, c.count, row));
        row.addEventListener('mouseleave', () => this.hideDeckHover());
        grid.append(row);
      }
      frag.append(grid);
    };

    addSection('Spells & Creatures', spells);
    addSection('Lands', lands);
    addSection('Sideboard', sb);
    targetEl.replaceChildren(frag);
  }

  applyBrainUpdate({ brain, hasOpenAi } = {}) {
    if (brain) this.brain = brain;
    if (hasOpenAi !== undefined) this.hasOpenAi = Boolean(hasOpenAi);
    if (!this.brainBtn) return;
    const isOpenAi = this.brain === 'openai';
    this.brainBtn.textContent = isOpenAi ? '✨ OpenAI' : '🏠 Local';
    this.brainBtn.classList.toggle('active', isOpenAi);
    this.brainBtn.disabled = !this.hasOpenAi && !isOpenAi;
    this.brainBtn.title = !this.hasOpenAi
      ? 'Set STEVE_OPENAI_API_KEY in .env.local to use OpenAI'
      : `Magic brain: ${isOpenAi ? 'OpenAI (GPT)' : 'Local (Unsloth)'} — click to switch`;
  }

  async loadBrain() {
    const data = await this.api('/api/magic/brain').catch(() => null);
    if (data?.ok) this.applyBrainUpdate(data);
  }

  async toggleBrain() {
    const next = this.brain === 'openai' ? 'local' : 'openai';
    const data = await this.api('/api/magic/brain', { brain: next });
    if (data?.ok) this.applyBrainUpdate(data);
    else if (this.status && data?.error) this.status.textContent = data.error;
  }

  // ---- drawing -------------------------------------------------------------------------------

  render(table) {
    if (!this.root) return;
    this.table = table;
    const g = table.game;
    const live = table.active;
    const running = Boolean(live && g?.status === 'running');
    if (running !== this.wasLive) { this.wasLive = running; this.hooks.onLive?.(running); }
    this.startForm.hidden = live;
    this.gameEl.hidden = !g;
    const c = table.controls || {};
    const coaching = live && c.coaching;
    this.buttons.pause.hidden = !coaching || c.paused;
    this.buttons.resume.hidden = !coaching || !c.paused;
    this.buttons.step.hidden = !coaching || !c.paused;
    this.buttons.stop.hidden = !live;
    this.reviewWrap.hidden = !coaching;
    this.review.checked = Boolean(c.review);
    this.root.dataset.paused = String(Boolean(coaching && c.paused));
    this.status.textContent = this.statusText(table);
    if (!g) return;
    const canTalk = live && g.status === 'running' && g.run_mode !== 'benchmark';
    this.chatInput.disabled = !canTalk || Boolean(c.talking);
    this.chatInput.placeholder = !live ? 'The game is over.' : g.run_mode === 'benchmark' ? 'Benchmark games are unassisted: no chat.'
      : c.talking ? 'Steve is answering…' : 'Ask about the board, explain a play, teach him something…';
    const players = table.pending?.board || [];
    this.drawSide(this.them, players.find(p => !p.is_you), false);
    this.drawSide(this.me, players.find(p => p.is_you), true);
    this.drawMiddle(table.pending);
    this.drawDecision(table.pending, table.proposal);
    this.drawProposal(table.proposal, table.pending);
    this.drawLedger(table.ledger);
    this.drawRecalls(table.recalls || [], table.knowledge_recalls || []);
    if (g.id !== this.scoreGameId) {
      this.scoreGameId = g.id;
      this.scores = {};
      this.scoringOpenN = null;
      this.inspectOpenN = null;
      this.inspectCache = {};
      void this.loadScores(g.id);
    }
    this.drawHistory(table.decisions || []);
    this.drawChat(table.chat || []);
  }

  statusText(table) {
    const g = table.game;
    if (!g) return 'No game yet. Deal one in Mind & Scoring.';
    const ctx = readContext(table.pending?.context);
    const where = ctx.turn ? `Turn ${ctx.turn} · ${ctx.phase}${ctx.player ? ` (${ctx.player})` : ''}` : '';
    const how = `${g.mode} · ${g.run_mode}`;
    if (g.status === 'starting') return `Opening the table… ${g.starting || ''}`;
    if (g.status === 'failed') return `The game failed: ${g.error}`;
    if (g.status === 'finished') {
      const r = g.result || {};
      const who = r.winner === 'steve' ? 'Steve won! 🎉' : r.winner === 'opponent' ? 'Steve lost.' : 'Game over.';
      const filed = g.filed ? (g.filed.ok === false ? ` Not filed: ${g.filed.error}` : ` Filed as conversation #${g.filed.archiveId}.`) : '';
      return `${who} (${r.end_reason}) · ${how}.${filed}`;
    }
    const paused = table.controls?.paused ? ' · ⏸ paused' : '';
    const waiting = table.proposal ? ' · waiting for you' : '';
    return `${where} · ${how}${paused}${waiting}`;
  }

  card(c, { choosable = false, small = false } = {}) {
    const node = el('button', `mtg-card${c.tapped ? ' is-tapped' : ''}${isLand(c) ? ' is-land' : ''}${small ? ' is-small' : ''}${choosable ? ' is-choice' : ''}${this.picked.has(String(c.id)) ? ' is-picked' : ''}`);
    node.type = 'button';
    node.title = [c.name, c.mana_cost, ...(c.rules || [])].filter(Boolean).join('\n');
    const img = el('img', 'mtg-card-art');
    img.alt = '';
    img.loading = 'lazy';
    img.src = art(c.name);
    img.addEventListener('error', () => img.remove(), { once: true });
    node.append(img, el('span', 'mtg-card-name', c.name));
    if (c.mana_cost) node.append(el('span', 'mtg-card-cost', c.mana_cost.replace(/[{}]/gu, '')));
    if (c.power != null && c.toughness != null) node.append(el('span', 'mtg-card-pt', `${c.power}/${c.toughness}`));
    const flags = [c.summoning_sick && '💤', c.counters && Object.keys(c.counters).length && '◆'].filter(Boolean);
    if (flags.length) node.append(el('span', 'mtg-card-flags', flags.join(' ')));
    node.dataset.id = c.id;
    if (choosable) node.addEventListener('click', () => this.togglePick(String(c.id)));
    else node.tabIndex = -1;
    return node;
  }

  choiceIds() {
    return new Set((this.table?.pending?.choices || []).map(ch => String(ch.id ?? ch.index)));
  }

  drawSide(root, player, mine) {
    root.replaceChildren();
    if (!player) return;
    const head = el('div', 'table-side-head');
    head.append(el('span', 'table-name', mine ? 'Steve' : player.name),
      el('span', 'table-life', `❤ ${player.life}`),
      el('span', 'table-count', `🂠 ${player.hand_size ?? (player.hand || []).length} in hand`),
      el('span', 'table-count', `📚 ${player.library_size}`));
    if (player.graveyard?.length) head.append(el('span', 'table-count', `🪦 ${player.graveyard.length}`));
    root.append(head);
    const choices = this.choiceIds();
    const canPick = Boolean(this.table?.proposal);
    const field = el('div', 'table-row table-battlefield');
    const lands = (player.battlefield || []).filter(isLand);
    const others = (player.battlefield || []).filter(c => !isLand(c));
    for (const c of others) field.append(this.card(c, { choosable: canPick && choices.has(String(c.id)) }));
    const landRow = el('div', 'table-row table-lands');
    for (const c of lands) landRow.append(this.card(c, { small: true, choosable: canPick && choices.has(String(c.id)) }));
    if (mine) {
      root.append(landRow, field);
      const hand = el('div', 'table-row table-hand');
      for (const c of player.hand || []) hand.append(this.card(c, { choosable: canPick && choices.has(String(c.id)) }));
      root.append(el('h4', 'table-zone', 'Hand'), hand);
    } else {
      root.append(field, landRow);
    }
    if (player.graveyard?.length) root.append(el('p', 'table-yard', `Graveyard: ${player.graveyard.map(c => c.name).join(', ')}`));
  }

  drawMiddle(p) {
    this.middle.replaceChildren();
    if (!p) return;
    const stack = p.stack || [];
    if (stack.length) {
      const box = el('div', 'table-stack');
      box.append(el('h4', 'table-zone', 'Stack'));
      const row = el('div', 'table-row table-stack-cards');
      const choices = this.choiceIds();
      const canPick = Boolean(this.table?.proposal);
      for (const s of stack) {
        const cardData = {
          id: s.id || '',
          name: s.name || s.description || 'Stack item',
          mana_cost: s.mana_cost,
          rules: s.rules || (s.description && s.description !== s.name ? [s.description] : []),
        };
        const cardEl = this.card(cardData, { choosable: Boolean(canPick && s.id && choices.has(String(s.id))) });
        if (s.owner || s.targets?.length) {
          const targets = (s.targets || []).map(t => t.name || t).join(', ');
          cardEl.title = [cardEl.title, s.owner ? `Owner: ${s.owner}` : '', targets ? `Targets: ${targets}` : ''].filter(Boolean).join('\n');
        }
        row.append(cardEl);
      }
      box.append(row);
      this.middle.append(box);
    }
    if (p.incoming_attackers?.length) {
      this.middle.append(el('div', 'table-combat', `⚔ Attacking Steve: ${p.incoming_attackers.map(a => `${a.name}${a.power != null ? ` ${a.power}/${a.toughness}` : ''}`).join(', ')}`));
    }
    if (!stack.length && !p.incoming_attackers?.length) this.middle.append(el('div', 'table-middle-empty', '✦'));
  }

  drawDecision(p, proposal) {
    this.decisionBody.replaceChildren();
    if (!p) { this.decisionBody.append(el('p', 'subtext', 'Waiting for the game…')); return; }
    this.decisionBody.append(el('p', 'table-ask', p.message || p.action_type));
    const list = el('ul', 'table-choices');
    for (const ch of p.choices || []) {
      const key = String(ch.id ?? ch.index);
      const item = el('li');
      const btn = el('button', `table-choice${this.picked.has(key) ? ' is-picked' : ''}`);
      btn.type = 'button';
      btn.disabled = !proposal;
      btn.textContent = `${ch.description ?? ch.name ?? key}${ch.action ? ` · ${ch.action}` : ch.choice_type ? ` · ${ch.choice_type}` : ''}`;
      btn.addEventListener('click', () => this.togglePick(key));
      item.append(btn);
      list.append(item);
    }
    if (!(p.choices || []).length) list.append(el('li', 'subtext', 'Nothing to do but pass.'));
    this.decisionBody.append(list);
    if (proposal) {
      const pass = el('button', `table-choice table-choice--pass${this.picked.has('no') ? ' is-picked' : ''}`, 'Pass / no');
      pass.type = 'button';
      pass.addEventListener('click', () => {
        this.picked = new Set(['no']);
        this.channel?.postMessage({ type: 'picked', picked: ['no'] });
        this.render(this.table);
      });
      this.decisionBody.append(pass);
    }
  }

  togglePick(key) {
    const attack = (this.table?.pending?.choices || []).some(ch => ch.choice_type === 'attacker');
    if (attack && key !== 'all') {
      this.picked.delete('no');
      this.picked.delete('all');
      if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
    } else {
      this.picked = new Set([key]);
    }
    this.channel?.postMessage({ type: 'picked', picked: [...this.picked] });
    this.render(this.table);
  }

  /** Your pick as a reply the server validates like any of Steve's. */
  pickReply() {
    const keys = [...this.picked];
    const p = this.table?.pending || {};
    if (!keys.length) return null;
    if (keys[0] === 'no') return { choice: 'no' };
    if ((p.choices || []).some(ch => ch.choice_type === 'attacker')) return keys.includes('all') ? { attackers: 'all' } : { attackers: keys.join(',') };
    return { choice: keys[0] };
  }

  async api(url, body) {
    const res = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.json().catch(() => ({ ok: false, error: 'No answer from the server.' }));
  }

  talkUrl() { return `/api/magic/talk-through/${this.talk.at.game}/${this.talk.at.n}`; }

  async openTalk(game, n) {
    this.talk.at = { game, n };
    this.talk.panel.hidden = false;
    this.hooks.onTalk?.(true);
    this.talk.msg.textContent = '';
    this.talk.result.replaceChildren();
    const data = await this.api(this.talkUrl());
    if (!data.ok) { this.talk.msg.textContent = data.error; return; }
    const d = data.decision;
    this.talk.decision.textContent = `#${d.n}${d.turn ? ` · T${d.turn}` : ''} ${d.message} → ${d.move}${d.why ? ` — “${d.why}”` : ''}`;
    this.talk.prompt.textContent = d.prompt;
    this.drawTalk(data.transcript);
    this.talk.panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    this.talk.input.focus();
  }

  drawTalk(transcript = []) {
    this.talk.log.replaceChildren();
    for (const t of transcript) {
      // Brad's first line opens with the table's record of the decision; it's shown above, so the log keeps his words.
      const text = t.role === 'user' ? t.content.replace(/^\(The decision under review[\s\S]*?\.\)\n\n/u, '') : t.content;
      this.talk.log.append(el('li', `table-chat-line from-${t.role === 'user' ? 'brad' : 'steve'}`, `${t.role === 'user' ? 'You' : 'Steve'}: ${text}`));
    }
    this.talk.log.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
  }

  async sendTalk() {
    const message = this.talk.input.value.trim();
    if (!message || !this.talk.at) return;
    this.talk.input.value = '';
    this.talk.log.append(el('li', 'table-chat-line from-brad', `You: ${message}`), el('li', 'table-chat-line from-steve is-thinking', 'Steve is thinking…'));
    const data = await this.api(this.talkUrl(), { message });
    if (!data.ok) { this.talk.msg.textContent = data.error; this.talk.log.lastElementChild?.remove(); return; }
    this.drawTalk(data.transcript);
  }

  lessonItem(l, { reason = null } = {}) {
    const source = l.lesson?.source || l.source;
    const icon = { coaching: '🫶', reflection: '💭', record: '📜' }[source] || '•';
    const item = el('li', `table-lesson source-${source}${reason ? ' is-refused' : ''}`);
    item.append(el('span', 'table-lesson-icon', icon), el('span', 'table-lesson-text', l.fact || l.lesson));
    const chips = el('span', 'table-lesson-chips');
    const status = l.lesson?.status;
    if (status === 'grounded') chips.append(el('span', 'table-chip lesson-grounded', '✓ the record backs it'));
    if (status === 'contradicted') chips.append(el('span', 'table-chip lesson-contradicted', '✗ the record contradicts it'));
    if (l.lesson?.followed) chips.append(el('span', 'table-chip', `followed in ${l.lesson.followed}: ${l.lesson.won_when_followed} won, ${l.lesson.lost_when_followed} lost`));
    else if (l.lesson?.games_recalled) chips.append(el('span', 'table-chip', `recalled in ${l.lesson.games_recalled} game${l.lesson.games_recalled === 1 ? '' : 's'}`));
    if (reason) chips.append(el('span', 'table-chip lesson-contradicted', `not kept: ${reason}`));
    if (chips.childElementCount) item.append(chips);
    if (l.check?.reasoning) item.title = `The check: ${l.check.reasoning}`;
    return item;
  }

  async closeTalk() {
    if (!this.talk.at) return;
    this.talk.msg.textContent = 'Turning the conversation into lessons…';
    const data = await this.api(`${this.talkUrl()}/close`, {});
    if (!data.ok) { this.talk.msg.textContent = data.error; return; }
    this.talk.msg.textContent = data.admitted.length ? `${data.admitted.length} lesson${data.admitted.length === 1 ? '' : 's'} kept. ✨` : 'Nothing in that conversation made a lesson.';
    this.talk.result.replaceChildren(...data.admitted.map(l => this.lessonItem(l)), ...data.refused.map(l => this.lessonItem(l, { reason: l.reason })));
    this.talk.log.replaceChildren();
  }

  async toggleInspect(gameId, n) {
    if (this.inspectOpenN === n) {
      this.inspectOpenN = null;
      if (this.table?.decisions) this.drawHistory(this.table.decisions);
      return;
    }
    this.inspectOpenN = n;
    const key = `${gameId}:${n}`;
    if (!this.inspectCache[key]) {
      if (this.table?.decisions) this.drawHistory(this.table.decisions);
      const data = await this.api(`/api/magic/decisions/${encodeURIComponent(gameId)}/${n}`).catch(() => null);
      this.inspectCache[key] = data?.ok ? data.decision : { error: data?.error || 'Could not load decision.' };
    }
    if (this.table?.decisions) this.drawHistory(this.table.decisions);
  }

  drawProposal(proposal) {
    this.proposal.hidden = !proposal;
    this.overrideBtn.disabled = !this.picked.size;
    if (!proposal) return;
    this.proposalBody.replaceChildren();
    if (proposal.failed) {
      this.proposalBody.append(el('p', 'table-proposal-move', 'He couldn’t find a legal move twice. Pick one for him, or the runtime will.'));
    } else {
      this.proposalBody.append(el('p', 'table-proposal-move', `→ ${proposal.describe}`));
      if (proposal.self_target) this.proposalBody.append(el('p', 'table-proposal-warn', '⚠ He’s aiming his own spell at himself.'));
      if (proposal.why) this.proposalBody.append(el('p', 'table-proposal-why', `“${proposal.why}”`));
    }
    for (const c of proposal.coaching || []) {
      if (c.kind === 'reconsider') this.proposalBody.append(el('p', 'table-proposal-note', `You asked him to reconsider${c.note ? `: ${c.note}` : ''}`));
    }
    this.proposalPrompt.textContent = proposal.prompt || '';
    this.proposalRaw.textContent = proposal.raw || proposal.attempts?.map(a => `${a.result}: ${a.error || ''}\n${a.raw}`).join('\n\n') || '';
    doc.getElementById('table-approve').disabled = Boolean(proposal.failed);
  }

  drawLedger(ledger) {
    const entries = ledger?.entries || [];
    this.ledger.hidden = !ledger;
    if (!ledger) return;
    this.ledgerBody.replaceChildren();
    const goals = entries.filter(e => e.type === 'goal');
    if (!goals.length) { this.ledgerBody.append(el('p', 'subtext', 'No goals yet; he sets them at the start of his turn.')); return; }
    for (const goal of goals) {
      const box = el('div', `table-goal is-${goal.status}`);
      box.append(el('p', 'table-goal-text', `${goal.id} · ${goal.versions.at(-1).text}`));
      for (const plan of entries.filter(e => e.type === 'plan' && e.goal === goal.id)) {
        const v = plan.versions.at(-1);
        const line = el('p', `table-plan is-${plan.status}`);
        line.append(el('span', `table-plan-kind kind-${v.kind}`, v.kind), ` ${plan.id}: ${v.text}`);
        if (v.cards?.length) line.append(el('span', 'table-plan-cards', ` (${v.cards.map(c => c.name).join(', ')})`));
        if (plan.versions.length > 1) line.append(el('span', 'table-plan-v', ` v${v.v}`));
        box.append(line);
      }
      this.ledgerBody.append(box);
    }
    for (const f of ledger.flags || []) this.ledgerBody.append(el('p', 'table-flag', `⚑ ${f.plan}: ${f.name} ${f.where}`));
  }

  applyScoresUpdate({ game, scores } = {}) {
    if (!game || game !== this.scoreGameId) return;
    this.scores = scores || {};
    if (this.table?.decisions) this.drawHistory(this.table.decisions);
  }

  async loadScores(gameId) {
    if (!gameId) return;
    const data = await this.api(`/api/magic/scores?game=${encodeURIComponent(gameId)}`).catch(() => null);
    if (!data?.ok || this.scoreGameId !== gameId) return;
    this.scores = data.scores || {};
    if (this.table?.decisions) this.drawHistory(this.table.decisions);
  }

  async saveScore(payload, targetBtn = null) {
    const data = await this.api('/api/magic/scores', payload);
    if (!data?.ok) return;
    this.scores[payload.n] = data.entry;
    this.channel?.postMessage({ type: 'scores', game: payload.game, scores: data.scores || this.scores });
    if (targetBtn && payload.score >= 3) burstFrom(targetBtn);
    if (this.table?.decisions) this.drawHistory(this.table.decisions);
  }

  drawRecalls(recalls = [], knowledgeRecalls = []) {
    if (!this.recallList) return;
    this.recallList.replaceChildren();
    const recentK = knowledgeRecalls.filter(r => (r.nodes || []).length).slice(-5).reverse();
    for (const r of recentK) {
      const item = el('li', 'table-recall-item is-knowledge');
      item.append(el('p', 'table-recall-head', `📚 Knowledge · ${r.kind === 'planning' ? 'Planning' : `Decision #${r.n ?? '?'}`}${r.turn ? ` · T${r.turn}` : ''}`));
      for (const n of r.nodes || []) {
        item.append(el('p', 'table-recall-line', `[${n.standing} r${n.revision}] ${n.title}: ${n.principle}`));
      }
      this.recallList.append(item);
    }
    const recent = recalls.filter(r => (r.memories || r.shown || []).length).slice(-6).reverse();
    if (!recent.length && !recentK.length) {
      this.recallList.append(el('li', 'subtext', 'No knowledge or memories recalled yet in this game.'));
      return;
    }
    for (const r of recent) {
      const item = el('li', 'table-recall-item');
      const head = el('p', 'table-recall-head', `${r.kind === 'planning' ? 'Planning' : `Decision #${r.n ?? '?'}`}${r.turn ? ` · T${r.turn}` : ''}`);
      item.append(head);
      for (const m of r.memories || []) {
        const icon = m.category === 'instruction' ? '🫶' : m.category === 'game_record' ? '📜' : '💭';
        item.append(el('p', 'table-recall-line', `${icon} ${m.fact || ''}`));
      }
      this.recallList.append(item);
    }
  }

  drawHistory(decisions) {
    this.historyList.replaceChildren();
    const scoredList = Object.values(this.scores);
    if (this.scoreSummary) {
      if (scoredList.length) {
        const avg = (scoredList.reduce((a, s) => a + s.score, 0) / scoredList.length).toFixed(2);
        this.scoreSummary.textContent = `${scoredList.length} scored · avg ${avg}/4`;
      } else {
        this.scoreSummary.textContent = decisions.length ? 'Click 0–4 to score a move' : '';
      }
    }
    for (const d of [...decisions].reverse()) {
      if (d.decided_by === 'auto') continue;
      const item = el('li', `table-history-item by-${d.decided_by}`);
      const head = el('p', 'table-history-head');
      head.append(el('span', 'table-history-n', `#${d.n}${d.turn ? ` · T${d.turn}` : ''}`), ` ${d.message} → `, el('strong', null, d.move),
        el('span', `table-outcome outcome-${d.outcome}`, OUTCOME_LABEL[d.outcome] || d.outcome));
      item.append(head);
      if (d.why) item.append(el('p', 'table-history-why', d.why));
      const chips = el('p', 'table-history-chips');
      if (d.serves && d.serves !== 'none') chips.append(el('span', 'table-chip', `serves ${d.serves}`));
      for (const v of d.plan_check || []) if (v.verdict !== 'unrelated') chips.append(el('span', `table-chip verdict-${v.verdict}`, `${v.plan} ${v.verdict}`));
      for (const c of d.coaching || []) if (c.kind !== 'approve') chips.append(el('span', 'table-chip coach', c.kind === 'reconsider' ? '↺ reconsidered' : '🫵 your pick'));
      const saved = this.scores[d.n] || null;
      if (saved?.tags?.length) for (const t of saved.tags) chips.append(el('span', 'table-chip score-tag', t.replace(/_/g, ' ')));
      if (chips.childElementCount) item.append(chips);
      if (saved?.better_play || saved?.note) {
        item.append(el('p', 'table-score-note', [saved.better_play ? `Better: ${saved.better_play}` : '', saved.note || ''].filter(Boolean).join(' — ')));
      }
      const gameId = this.table?.game?.id;
      if (gameId && d.decided_by !== 'runtime') {
        const actions = el('div', 'table-history-actions');
        const scoreBar = el('div', 'table-score-bar');
        for (const lvl of SCORE_LEVELS) {
          const btn = el('button', `table-score-btn score-${lvl.score}${saved?.score === lvl.score ? ' is-picked' : ''}`, lvl.label);
          btn.type = 'button';
          btn.addEventListener('click', (event) => {
            void this.saveScore({
              game: gameId, n: d.n, score: lvl.score,
              tags: saved?.tags || [], note: saved?.note || '', better_play: saved?.better_play || '',
              decided_by: d.decided_by, move: d.move,
            }, event.currentTarget);
          });
          scoreBar.append(btn);
        }
        const detailBtn = el('button', 'table-talk-open', this.scoringOpenN === d.n ? 'Close note' : '🏷 Note');
        detailBtn.type = 'button';
        detailBtn.addEventListener('click', () => {
          this.scoringOpenN = this.scoringOpenN === d.n ? null : d.n;
          this.drawHistory(this.table?.decisions || []);
        });
        const inspectBtn = el('button', 'table-talk-open', this.inspectOpenN === d.n ? 'Hide prompt' : '🔍 Prompt & Raw');
        inspectBtn.type = 'button';
        inspectBtn.addEventListener('click', () => void this.toggleInspect(gameId, d.n));
        const talk = el('button', 'table-talk-open', '💬 Talk it through');
        talk.type = 'button';
        talk.addEventListener('click', () => void this.openTalk(gameId, d.n));
        actions.append(scoreBar, detailBtn, inspectBtn, talk);
        item.append(actions);

        if (this.inspectOpenN === d.n) {
          const box = el('div', 'table-inspect');
          const full = this.inspectCache[`${gameId}:${d.n}`];
          if (!full) {
            box.append(el('p', 'subtext', 'Loading what was sent to the model…'));
          } else if (full.error) {
            box.append(el('p', 'table-msg', full.error));
          } else {
            box.append(el('p', 'table-inspect-label', 'Prompt sent to model'));
            box.append(el('pre', 'table-observation', full.prompt || '(empty)'));
            const attempts = full.attempts || [];
            if (attempts.length) {
              box.append(el('p', 'table-inspect-label', `Model replies (${attempts.length})`));
              const rawText = attempts.map((a, idx) => `#${idx + 1} [${a.result}]${a.error ? ` ${a.error}` : ''}\n${a.raw || ''}`).join('\n\n---\n\n');
              box.append(el('pre', 'table-observation', rawText));
            }
          }
          item.append(box);
        }

        if (this.scoringOpenN === d.n) {
          const form = el('form', 'table-score-editor');
          const pickedTags = new Set(saved?.tags || []);
          let chosenScore = saved?.score ?? 2;
          const tagRow = el('div', 'table-score-tags');
          for (const t of QUICK_TAGS) {
            const chip = el('button', `table-tag-btn${pickedTags.has(t.id) ? ' is-picked' : ''}`, t.label);
            chip.type = 'button';
            chip.addEventListener('click', () => {
              if (pickedTags.has(t.id)) pickedTags.delete(t.id); else pickedTags.add(t.id);
              chip.classList.toggle('is-picked', pickedTags.has(t.id));
            });
            tagRow.append(chip);
          }
          const better = el('input', 'table-score-input');
          better.type = 'text';
          better.maxLength = 200;
          better.placeholder = 'Better play (optional)…';
          better.value = saved?.better_play || '';
          const note = el('input', 'table-score-input');
          note.type = 'text';
          note.maxLength = 500;
          note.placeholder = 'Why? (optional)…';
          note.value = saved?.note || '';
          const save = el('button', 'btn sm primary', 'Save score');
          save.type = 'submit';
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            this.scoringOpenN = null;
            void this.saveScore({
              game: gameId, n: d.n, score: chosenScore,
              tags: [...pickedTags], note: note.value.trim(), better_play: better.value.trim(),
              decided_by: d.decided_by, move: d.move,
            });
          });
          form.append(tagRow, better, note, save);
          item.append(form);
        }
      }
      this.historyList.append(item);
    }
    const newest = decisions.at(-1)?.n || 0;
    if (newest > this.lastDecision && this.lastDecision) this.historyList.firstElementChild?.classList.add('is-new');
    this.lastDecision = newest;
  }

  drawChat(chat) {
    this.chatLog.replaceChildren();
    for (const line of chat) {
      const item = el('li', `table-chat-line table-chat-line--${line.who}`);
      item.append(el('span', 'table-chat-who', line.who === 'brad' ? 'You' : 'Steve'), el('span', 'table-chat-text', line.text));
      this.chatLog.append(item);
    }
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    if (chat.length > this.chatLines) this.hooks.onTableLine?.();
    this.chatLines = chat.length;
  }
}
