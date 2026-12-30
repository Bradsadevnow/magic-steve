/** Steve's side of the Table, in the cockpit: every decision, his Planner, his memory and the setup. The board is its own
 * tab (/stream.html), so a game is only ever drawn in one place (2026-12-30). This renders the server's snapshot and owns
 * no game state. */
import { burstFrom, victory } from './sparkle.js';
import { RunSetup } from './run-setup.js';
import { LiveRecall, RecallTuning } from './live-recall.js';
import { MemoryInspector } from './memory-inspector.js';
import { outcomeText } from './task-scheduler.js';
import { MindView } from './mind-view.js';
import { matchupChips, themeChips } from './archetype-chips.js';
import { ActionVoice } from './action-voice.js';

let doc = globalThis.document;   // the page this Table draws in (set by the constructor)
const el = (tag, cls, text) => {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/** "T4 Precombat Main (Steve) YOUR_MAIN" -> { turn: 4, phase: 'Precombat Main', player: 'Steve' } */
export function readContext(context) {
  const m = /^T(\d+)(?:\s+([^()]*?))?(?:\s*\(([^)]*)\)(?:\s.*)?|$)/u.exec(String(context || ''));
  return m ? { turn: Number(m[1]), phase: m[2]?.trim() || '', player: m[3] || '' } : { turn: null, phase: '', player: '' };
}

const OUTCOME_LABEL = {
  chose: 'chose', passed: 'passed', chose_after_retry: 'chose on retry', passed_after_retry: 'passed on retry',
  invalid_fallback: 'runtime passed', runtime_forced: 'runtime picked', auto_passed: 'auto-pass', brad_chose: 'your pick', brad_passed: 'you passed',
};

const SCREENS = ['mind', 'planner', 'memory', 'setup'];

export class MagicTable {
  /** hooks (2026-12-13, the Steve dock): onLive(running) when a game starts or stops running, onTalk(open) when a
   * talk-through opens or is put away. */
  constructor(document, { onLive = null, onTalk = null, onWorkshop = async () => {} } = {}) {
    doc = document;
    this.hooks = { onLive, onTalk };
    this.wasLive = false;
    const get = id => document.getElementById(id);
    this.root = get('table-panel');
    if (!this.root) return;
    this.actionVoice = new ActionVoice(this.root.querySelector('.table-head-actions'));
    this.status = get('table-status');
    this.turnBanner = get('table-turn-banner');
    this.topline = get('table-topline');
    const mindRoot = get('mind-pipeline');
    this.mind = mindRoot ? new MindView(document, { root: mindRoot, liveGrid: get('table-mind-grid') }, async url => {
      const data = await this.api(url);
      if (!data?.ok) throw new Error(data?.error || 'The server did not answer.');
      return data;
    }, { onSelect: () => this.table?.decisions && this.drawHistory(this.table.decisions) }) : null;
    const recallList = get('table-recall-list');
    const recallPicker = get('table-recall-prompt');
    this.liveRecall = recallList && recallPicker ? new LiveRecall(document, recallList, recallPicker) : null;
    this.recallTuning = get('table-recall-tuning') ? new RecallTuning(document, (...args) => this.api(...args)) : null;
    this.historyList = get('table-history-list');
    this.scoreSummary = get('table-score-summary');
    this.screenMind = get('table-screen-mind');
    this.screenPlanner = get('table-screen-planner');
    this.plannerFrame = get('table-planner-frame');
    this.lock = get('table-lock');
    this.unlocked = null;   // the game he chose to look inside anyway
    get('table-unlock')?.addEventListener('click', () => { this.unlocked = this.table?.game?.id ?? null; this.showScreen(); });
    this.screenSetup = get('table-screen-setup');
    this.screenMemory = get('table-screen-memory');
    this.screenBtnMemory = get('table-screen-btn-memory');
    const inspectorRoot = get('memory-inspector');
    this.memoryInspector = inspectorRoot ? new MemoryInspector(document, inspectorRoot, async (url, body) => {
      const data = await this.api(url, body);
      if (!data?.ok) throw new Error(data?.error || 'The server did not answer.');
      return data;
    }) : null;
    this.screenBtnMind = get('table-screen-btn-mind');
    this.screenBtnPlanner = get('table-screen-btn-planner');
    this.screenBtnSetup = get('table-screen-btn-setup');
    this.brainBtn = get('table-brain-toggle');
    this.brain = 'local';
    this.hasOpenAi = false;
    this.brainBtn?.addEventListener('click', () => void this.toggleBrain());
    void this.loadBrain();
    this.commanderSetup = get('run-shapes') ? new RunSetup(document, {
      request: (...args) => this.api(...args),
      onDeal: table => { this.render(table); this.setScreen('mind'); },
      onWorkshop,
      onWatch: () => globalThis.open?.('/stream.html', 'steve-stream'),
    }) : null;
    this.stopBtn = get('table-stop');
    this.table = null;
    this.lastDecision = 0;
    this.scores = {};
    this.scoreGameId = null;
    this.inspectOpenN = null;
    this.inspectCache = {};
    const paramScreen = new URLSearchParams(globalThis.location?.search || '').get('table');
    this.screen = SCREENS.includes(paramScreen) ? paramScreen : 'mind';
    for (const screen of SCREENS) this.screenButton(screen)?.addEventListener('click', () => this.setScreen(screen));
    this.setScreen(this.screen);
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('magic-steve-table') : null;
    this.channel?.unref?.(); // Node only (the tests): an open channel must not keep the process alive. Browsers have no unref.
    this.channel?.addEventListener('message', ({ data }) => { if (data?.type === 'scores') this.applyScoresUpdate(data); });
    globalThis.window?.addEventListener('focus', () => {
      void this.refresh();
      if (this.scoreGameId) void this.loadScores(this.scoreGameId);
    });

    this.stopBtn?.addEventListener('click', () => {
      if (globalThis.confirm?.('Stop this game? It is saved as stopped and not filed.') === false) return;
      void this.post('stop');
    });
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
      const data = await (await fetch('/api/magic/state')).json();
      if (data.ok) this.render(data);
    } catch { /* the socket will bring the next update */ }
  }

  async post(route, body = {}) {
    const res = await fetch(`/api/magic/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'No answer from the server.' }));
    if (data.ok && data.game !== undefined) this.render(data);
    return data;
  }

  screenButton(name) { return { mind: this.screenBtnMind, planner: this.screenBtnPlanner, memory: this.screenBtnMemory, setup: this.screenBtnSetup }[name]; }

  setScreen(screen) {
    this.screen = SCREENS.includes(screen) ? screen : 'mind';
    this.showScreen();
  }

  /** Brad is in the other chair right now. An agent there has its own name, and Brad is only watching. */
  playingHim() { const g = this.table?.game; return Boolean(this.table?.active && g?.opponent === 'brad' && !g.opponent_name); }

  /** One screen at a time. While Brad plays Steve, the ones that would give his hand away are covered (2026-12-30). */
  showScreen() {
    const locked = this.screen !== 'setup' && this.playingHim() && this.unlocked !== this.table.game.id;
    const panels = { mind: this.screenMind, planner: this.screenPlanner, memory: this.screenMemory, setup: this.screenSetup };
    for (const name of SCREENS) {
      const on = name === this.screen;
      if (panels[name]) panels[name].hidden = !on || locked;
      this.screenButton(name)?.classList.toggle('active', on);
      this.screenButton(name)?.setAttribute('aria-pressed', String(on));
    }
    if (this.lock) this.lock.hidden = !locked;
    doc.body?.classList?.toggle('playing-steve', this.playingHim() && this.unlocked !== this.table.game.id);   // Cognition shows the same things
    this.memoryInspector?.setVisible(this.screen === 'memory' && !locked);
    this.commanderSetup?.setVisible(this.screen === 'setup');
    // The Planner's own page. Away from it the frame is empty, so nothing keeps asking the server.
    const planner = this.screen === 'planner' && !locked && !this.root?.hidden;
    if (this.plannerFrame && planner !== this.plannerOpen) { this.plannerOpen = planner; this.plannerFrame.src = planner ? '/planner.html?embed=1' : 'about:blank'; }
  }

  async applySuggestion({ steve, opp, run } = {}) {
    this.setScreen('setup');
    const setup = this.commanderSetup;
    if (!setup) return;
    try { await setup.suggest({ steve, opp, run }); } catch (error) { setup.say(error.message); }
  }

  applyBrainUpdate({ brain, hasOpenAi, openai_model, local_model } = {}) {
    if (brain) this.brain = brain;
    if (hasOpenAi !== undefined) this.hasOpenAi = Boolean(hasOpenAi);
    if (openai_model) this.brainModels = { ...this.brainModels, openai: openai_model };
    if (local_model) this.brainModels = { ...this.brainModels, local: local_model };
    this.renderBrain();
  }

  /**
   * The brain button names the model actually playing (2026-12-22: it read "✨ OpenAI" while a batch played on
   * Gemma, because a batch pins its own pilot from Setup). During a game it shows that game's model; between games,
   * the model the toggle will deal with next. Clicking still flips the toggle, which only affects the next game.
   */
  renderBrain() {
    if (!this.brainBtn) return;
    const isOpenAi = this.brain === 'openai';
    const short = name => String(name || '').split('/').pop().replace(/-GGUF$/iu, '');
    const g = this.table?.active ? this.table.game : null;
    const playing = g?.model || null;
    const playingOpenAi = playing ? (g.provider ? g.provider === 'openai' : /\bgpt|terra/iu.test(playing)) : isOpenAi;
    const next = short(this.brainModels?.[isOpenAi ? 'openai' : 'local']) || (isOpenAi ? 'OpenAI' : 'Local');
    const shown = playing ? short(playing) : next;
    this.brainBtn.textContent = `${playingOpenAi ? '✨' : '🏠'} ${shown}`;
    this.brainBtn.classList.toggle('active', playingOpenAi);
    this.brainBtn.disabled = !this.hasOpenAi && !isOpenAi;
    const toggle = `The Table's toggle: ${isOpenAi ? 'OpenAI' : 'Local'} (${next}) — click to switch; it applies to the next game you deal.`;
    this.brainBtn.title = !this.hasOpenAi
      ? 'Set STEVE_OPENAI_API_KEY in .env.local to use OpenAI'
      : playing ? `Playing this game: ${playing}.\n${toggle}` : toggle;
  }

  async loadBrain() {
    const [data, ready] = await Promise.all([
      this.api('/api/magic/brain').catch(() => null),
      this.api('/api/magic/setup-status').catch(() => null),
    ]);
    if (data?.ok) this.applyBrainUpdate({ ...data, ...(ready?.ok && { openai_model: ready.openai_model, local_model: ready.local_default ?? ready.local_model }) });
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
    this.actionVoice?.update(table, { replay: false });
    this.table = table;
    this.renderBrain();
    this.showScreen();
    this.memoryInspector?.update(table);
    const g = table.game;
    const live = table.active;
    const running = Boolean(live && g?.status === 'running');
    if (running !== this.wasLive) { this.wasLive = running; this.hooks.onLive?.(running); }
    this.commanderSetup?.setLive(Boolean(live));
    if (this.topline) this.topline.hidden = !g;
    if (this.stopBtn) this.stopBtn.hidden = !live;
    this.status.textContent = this.statusText(table);
    this.liveRecall?.update(g?.id, table.recalls, table.knowledge_recalls, table.decisions, table.plans);
    if (!g) return;
    this.drawMatchup(g.workshop?.matchup ?? null);
    this.drawSteven(table);
    this.drawTurn(table);
    this.celebrate(table);
    if (g.id !== this.scoreGameId) {
      this.scoreGameId = g.id;
      this.scores = {};
      this.inspectOpenN = null;
      this.inspectCache = {};
      void this.loadScores(g.id);
    }
    this.drawHistory(table.decisions || []);
    this.mind?.update(g.id, table.decisions || [], table.calibration_review ? {
      decision: table.calibration_review, recalls: table.recalls || [], plans: table.plans || [],
    } : null);
  }

  /**
   * Steve won: once per game, the whole screen celebrates. Ten glitter explosions, a giant banner,
   * then a 👑 pill in the top strip that stays for the rest of the view.
   * Display only, and never in the way: nothing on the server waits for it (filing, memory, receipts, the next deal),
   * the banner lets clicks through to what is under it, any click or key ends it early, and a new game clears it.
   */
  celebrate(table) {
    const g = table.game;
    if (!g) return;
    const won = g.status === 'finished' && g.result?.winner === 'steve';
    if (!won) {
      this.endVictory?.();
      this.topline?.querySelectorAll('.table-victory-pill').forEach(n => n.remove());
      return;
    }
    this.crownPill(g.id);
    const key = `steve.victory.${g.id}`;
    if (this.celebrated === g.id || globalThis.localStorage?.getItem(key)) return;
    this.celebrated = g.id;
    globalThis.localStorage?.setItem(key, String(Date.now()));

    const players = table.seat_board || table.pending?.board || [];
    const me = players.find(p => p.is_you);
    const them = players.find(p => !p.is_you);
    const turns = g.result?.totals?.turns ?? readContext(table.pending?.context).turn;
    const banner = el('div', 'table-victory');
    banner.setAttribute('role', 'status');
    banner.append(
      el('div', 'table-victory-stars', '✦ ✧ ✦ ✧ ✦'),
      el('div', 'table-victory-title', '✨ STEVE WINS! ✨'),
      el('div', 'table-victory-sub', [
        turns ? `Turn ${turns}` : null,
        me?.life != null ? `❤ ${me.life} to ${them?.life ?? '?'}` : null,
        g.result?.end_reason ? String(g.result.end_reason).replace(/_/gu, ' ') : null,
      ].filter(Boolean).join(' · ')),
      this.victoryReport(g, table),
      el('div', 'table-victory-hint', 'any click or key carries on'),
    );
    const done = () => {
      doc.removeEventListener('pointerdown', done, true);
      doc.removeEventListener('keydown', done, true);
      this.endVictory = null;
      if (!banner.isConnected) return;
      banner.classList.add('is-leaving');
      setTimeout(() => banner.remove(), 650);
      this.root.classList.remove('is-victory');
    };
    this.endVictory?.();
    this.endVictory = done;
    // Listening only: the click or key still reaches whatever it was meant for.
    setTimeout(() => {
      if (this.endVictory !== done) return;
      doc.addEventListener('pointerdown', done, true);
      doc.addEventListener('keydown', done, true);
    }, 600);
    this.root.append(banner);
    this.root.classList.add('is-victory');
    victory();
    setTimeout(done, 12000);
  }

  /**
   * The victory report: turns, decisions Steve made himself, objectives the engine confirmed, and the tokens the
   * game recorded, each counting up. The bill is not known here (calls outside the decision loop and planning, like
   * memory extraction, are not in the totals, and prices live with the provider), so it says so in style.
   */
  victoryReport(g, table) {
    const totals = g.result?.totals ?? {};
    const ledger = g.result?.ledger ?? table.ledger;
    const objectives = (ledger?.entries ?? []).filter(e => e.type === 'objective' && e.status === 'completed').length;
    const tokens = [totals.prompt_tokens, totals.completion_tokens, totals.planning?.prompt_tokens, totals.planning?.completion_tokens]
      .reduce((sum, n) => sum + (Number(n) || 0), 0);
    const stats = [
      ['🕰', 'turns played', totals.turns ?? readContext(table.pending?.context).turn],
      ['🧠', 'decisions made', totals.asked],
      ['🎯', 'objectives completed', objectives],
      ['🪙', 'tokens counted', tokens],
    ].filter(([, , n]) => Number.isFinite(Number(n)) && n != null);
    const report = el('div', 'table-victory-report');
    const grid = el('div', 'table-victory-stats');
    stats.forEach(([icon, label, n], i) => {
      const cell = el('div', 'table-victory-stat');
      const value = el('span', 'table-victory-number', '0');
      cell.append(el('span', 'table-victory-icon', icon), value, el('span', 'table-victory-label', label));
      grid.append(cell);
      this.countUp(value, Number(n), 900 + i * 450);
    });
    const bill = el('div', 'table-victory-bill');
    bill.append(el('span', 'table-victory-bill-label', 'TOTAL COST OF ABSOLUTE DOMINATION:'),
      el('span', 'table-victory-bill-amount', '💸 $check your provider for further details'));
    report.append(grid, bill);
    return report;
  }

  /** Count a number up from 0, easing out; shows the final number at once without animation frames or with less motion. */
  countUp(node, target, delay) {
    const show = n => { node.textContent = Math.round(n).toLocaleString('en-US'); };
    const raf = globalThis.requestAnimationFrame;
    const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!raf || still || !(target > 0)) { show(target || 0); return; }
    const duration = 1400;
    setTimeout(() => {
      const start = performance.now();
      const step = now => {
        const t = Math.min(1, (now - start) / duration);
        show(target * (1 - (1 - t) ** 3));
        if (t < 1) raf(step);
        else node.classList.add('is-done');
      };
      raf(step);
    }, delay);
  }

  /** The 👑 pill in the top strip after a win; drawn again whenever the strip is redrawn. */
  crownPill(gameId) {
    const home = this.topline;
    if (!home) return;
    const pills = [...home.querySelectorAll('.table-victory-pill')];
    if (pills.some(n => n.dataset.game === gameId)) return;
    pills.forEach(n => n.remove());
    const pill = el('span', 'table-victory-pill', '👑 Steve won');
    pill.dataset.game = gameId;
    home.prepend(pill);
  }

  statusText(table) {
    const g = table.game;
    if (!g) return 'No game yet. Deal one in Setup.';
    const ctx = readContext(table.pending?.context);
    const where = ctx.turn ? `Turn ${ctx.turn} · ${ctx.phase}${ctx.player ? ` (${ctx.player})` : ''}` : '';
    const how = g.calibration ? 'Calibration · memory and knowledge held' : `${g.mode} · ${g.run_mode}`;
    if (g.status === 'starting') return `Opening the table… ${g.starting || ''}`;
    if (g.status === 'failed') return `The game failed: ${g.error}`;
    if (g.status === 'finished') {
      const r = g.result || {};
      const who = r.winner === 'steve' ? 'Steve won! 🎉' : r.winner === 'opponent' ? 'Steve lost.' : 'Game over.';
      const filed = g.filed ? (g.filed.ok === false ? ` Not filed: ${g.filed.error}` : ` Filed for learning (conversation #${g.filed.exchangeId}).`) : '';
      return `${who} (${r.end_reason}) · ${how}.${filed}`;
    }
    const paused = table.controls?.paused
      ? (g.run_mode === 'autonomous' && table.controls.paused_at == null ? ' · pause queued' : ' · ⏸ paused')
      : '';
    const waiting = table.proposal ? ' · waiting for you' : '';
    return `${where} · ${how}${paused}${waiting}`;
  }

  /**
   * The matchup banner (environment 24): Steve's archetype vs the opponent's as Steve was told it, with both decks'
   * themes. When the opponent wasn't disclosed, the banner says so and shows what the record knows in a tooltip.
   */
  drawMatchup(matchup) {
    // The matchup shares one strip with the turn pills (left and right), so the board starts higher.
    const home = this.topline;
    if (!home) return;
    let banner = home.querySelector(':scope > .mtg-matchup');
    if (!matchup) { banner?.remove(); return; }
    const told = matchup.opponent?.disclosed ?? {};
    const key = JSON.stringify([matchup.steve?.archetype, told.archetype, matchup.steve?.deck, told.deck]);
    if (banner?.dataset.key === key) return;
    if (!banner) {
      banner = doc.createElement('div');
      banner.className = 'mtg-matchup';
      home.prepend(banner);
    }
    banner.dataset.key = key;
    const side = (cls, name, themes) => {
      const el = doc.createElement('span');
      el.className = `mtg-matchup-side ${cls}`;
      const deck = doc.createElement('strong');
      deck.textContent = name || '—';
      el.append(deck, ...themeChips(doc, themes));
      return el;
    };
    banner.replaceChildren(
      side('is-steve', matchup.steve?.deck, matchup.steve?.themes),
      matchupChips(doc, matchup.steve?.archetype, told.archetype, { unknownAgainst: 'Not told' }),
      side('is-opp', told.deck ?? 'Opponent unknown to Steve', told.themes),
    );
    banner.title = matchup.opponent?.disclosure === 'given'
      ? 'Steve is told the opponent\'s archetype. Knowledge and deck memory are gated on this matchup.'
      : `Steve was not told the opponent's deck (the record has ${matchup.opponent?.actual?.archetype ?? 'no label'}).`;
  }

  /**
   * Steve vs. Steven (2026-12-18): a glowing "vs Steven" chip and Steven's live strip (turn, last move, planner revision,
   * status). Brad's view only: this comes from the cockpit snapshot, which never reaches either seat's prompt.
   */
  drawSteven(table) {
    const home = this.topline;
    if (!home) return;
    let strip = home.querySelector(':scope > .mtg-steven');
    const s = table.steven;
    if (!s) { strip?.remove(); return; }
    if (!strip) { strip = el('div', 'mtg-steven'); home.append(strip); }
    const last = [...(s.decisions || [])].reverse().find(d => d.move && d.move !== 'passed') ?? s.decisions?.at(-1);
    const match = table.game?.match;
    const status = match ? (match.status === 'complete' ? (s.result?.winner === 'steve' ? 'Steven won 👑' : 'Steven lost') : `incomplete · ${match.failure_kind}`)
      : s.status === 'running' ? (s.pending ? 'thinking…' : 'waiting') : s.status;
    const key = JSON.stringify([s.status, s.turn, last?.n, s.ledger?.revision, status, s.error]);
    if (strip.dataset.key === key) return;
    strip.dataset.key = key;
    strip.classList.toggle('is-thinking', s.status === 'running' && Boolean(s.pending));
    strip.classList.toggle('is-incomplete', match?.status === 'incomplete' || s.status === 'failed');
    const chip = el('a', 'mtg-steven-chip', '✦ vs Steven');
    chip.href = '/planner.html?split=1';
    chip.target = 'steve-planner-split';
    chip.rel = 'noopener';
    chip.title = 'Open both planners side by side';
    strip.replaceChildren(
      chip,
      el('span', 'mtg-steven-fact', s.turn != null ? `turn ${s.turn}` : 'seating…'),
      el('span', 'mtg-steven-move', last ? `#${last.n} ${last.move}` : 'no move yet'),
      el('span', 'mtg-steven-fact', s.ledger ? `plan r${s.ledger.revision}` : 'no plan yet'),
      el('span', 'mtg-steven-status', status),
    );
    strip.title = [s.error, last?.why && `Steven: ${last.why}`, s.ledger?.text].filter(Boolean).join('\n\n').slice(0, 1200)
      || 'Steven: a second instance of Steve, playing the opponent deck.';
  }

  drawTurn(table) {
    if (!this.turnBanner) return;
    const state = table.seat_state;
    const context = readContext(table.pending?.context);
    const turn = state ? state.turn : context.turn;
    const active = state?.active_player || context.player || (table.seat_board ?? table.pending?.board)?.find(p => p.is_active)?.name;
    const phase = (state ? [state.phase, state.step].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ') : '') || context.phase;
    const priority = state?.priority_player;
    this.turnBanner.replaceChildren();
    for (const [label, value, cls] of [
      [turn != null ? `Turn ${turn}` : 'Turn', active ? `${active}’s turn` : 'Player not reported', 'turn'],
      ['Phase / step', phase || 'Not reported', 'phase'],
      ['Priority', priority || 'Not reported', 'priority'],
    ]) {
      const item = el('div', `table-turn-fact table-turn-fact--${cls}`);
      item.append(el('span', 'table-turn-label', label), el('strong', '', value));
      this.turnBanner.append(item);
    }
    if (!table.active) this.turnBanner.append(el('span', 'table-turn-ended', 'Last reported position · game inactive'));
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
    const icon = { coaching: '🫶', reflection: '💭', record: '📜', brew: '🧪' }[source] || '•';
    const item = el('li', `table-lesson source-${source}${reason ? ' is-refused' : ''}`);
    item.append(el('span', 'table-lesson-icon', icon), el('span', 'table-lesson-text', l.fact || l.lesson));
    const chips = el('span', 'table-lesson-chips');
    const status = l.lesson?.status;
    if (status === 'grounded') chips.append(el('span', 'table-chip lesson-grounded', '✓ the record backs it'));
    if (status === 'contradicted') chips.append(el('span', 'table-chip lesson-contradicted', '✗ the record contradicts it'));
    if (source === 'brew') chips.append(el('span', 'table-chip lesson-untested', '🧪 untested in play'));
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

  endingDetail(ending) {
    const detail = el('details', 'table-plan-ending');
    const status = ending.status.charAt(0).toUpperCase() + ending.status.slice(1);
    const label = ending.by === 'cascade' ? 'parent ended' : ending.verification;
    const moment = ending.decision ? ` · ${ending.planning ? 'before ' : ''}decision #${ending.decision}` : '';
    detail.append(el('summary', null, `${status} · ${label}${moment}`));
    if (ending.why) detail.append(el('p', 'subtext', ending.why));
    for (const proof of ending.evidence ?? []) {
      const source = proof.source === 'engine_history' ? proof.line
        : proof.source === 'game_result' ? `Recorded result: ${proof.winner}`
          : proof.source === 'snapshot_difference' ? `${proof.observation} · Seat revision ${proof.revision} · Cause unknown`
            : proof.source === 'turn_structure' ? `Reached: ${String(proof.event ?? '').replaceAll('_', ' ')}`
              : proof.source === 'correlated_cast' ? proof.line ?? `Cast: ${proof.spell_name ?? proof.card_name ?? 'the named card'}`
                // A life total has no cards behind it, and neither does a criterion that stopped holding.
                : `Visible board: ${proof.life != null ? `life ${proof.life}` : (proof.cards ?? []).map(card => card.name ?? card).join(', ') || (proof.holds === false ? 'no longer true' : 'met')}${proof.observation ? ` · ${proof.observation}` : ''}`;
      detail.append(el('p', 'subtext', source));
    }
    return detail;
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
    if (!data?.ok) throw new Error(data?.error || 'The server did not save the feedback');
    if (payload.game === this.scoreGameId) this.scores[payload.n] = data.entry;
    this.channel?.postMessage({ type: 'scores', game: payload.game, scores: data.scores || { [payload.n]: data.entry } });
    if (targetBtn && payload.score >= 3) burstFrom(targetBtn);
    if (this.table?.decisions) this.drawHistory(this.table.decisions);
  }

  drawHistory(decisions) {
    this.historyList.replaceChildren();
    const scoredList = Object.values(this.scores);
    if (this.scoreSummary) {
      this.scoreSummary.textContent = scoredList.length
        ? `${scoredList.length} historical rating${scoredList.length === 1 ? '' : 's'} recorded`
        : '';
    }
    for (const d of [...decisions].reverse()) {
      if (d.decided_by === 'auto' && !d.planning_evidence?.length) continue;
      const item = el('li', `table-history-item by-${d.decided_by}${this.mind?.selected === d.n ? ' is-selected' : ''}`);
      const head = el('p', 'table-history-head');
      head.append(el('span', 'table-history-n', `#${d.n}${d.turn ? ` · T${d.turn}` : ''}`), ` ${d.message} → `, el('strong', null, d.move),
        el('span', `table-outcome outcome-${d.outcome}`, OUTCOME_LABEL[d.outcome] || d.outcome));
      item.append(head);
      if (this.mind) {
        head.classList.add('mind-pick');
        head.title = 'Inspect this decision in the pipeline above (replay)';
        head.addEventListener('click', () => this.mind.select(d.n));
      }
      if (d.why) item.append(el('p', 'table-history-why', d.why));
      for (const ending of d.planning_evidence ?? []) {
        const evidence = el('section', 'table-plan-evidence');
        evidence.append(el('strong', null, ending.text), this.endingDetail(ending));
        item.append(evidence);
      }
      const chips = el('p', 'table-history-chips');
      if (d.serves && d.serves !== 'none') chips.append(el('span', 'table-chip', `serves ${d.serves}`));
      if (d.schedule?.outcome && d.schedule.outcome.kind !== 'none_ready') chips.append(el('span', `table-chip sched-${d.schedule.outcome.kind}`, `🗓️ ${outcomeText(d.schedule.outcome)}`));
      // Environment 34: a follow-up that left the task's intended ability or permanent, flagged live for review.
      const div = d.execution?.divergence;
      if (div && div.at === d.n) chips.append(el('span', 'table-chip exec-diverged', `⚠ diverged from ${d.execution.task}: intended ${div.intended}, chose ${div.chose}`));
      for (const a of d.execution_closed ?? []) chips.append(el('span', `table-chip exec-closed result-${a.result}`, `◆ ${a.id} ${String(a.result).replace('_', ' ')}`));
      for (const v of d.plan_check || []) if (v.verdict !== 'unrelated') chips.append(el('span', `table-chip verdict-${v.verdict}`, `${v.plan} ${v.verdict}`));
      for (const c of d.coaching || []) if (c.kind !== 'approve') chips.append(el('span', 'table-chip coach', c.kind === 'reconsider' ? '↺ reconsidered' : '🫵 your pick'));
      const saved = this.scores[d.n] || null;
      if (saved?.tags?.length) for (const t of saved.tags) chips.append(el('span', 'table-chip score-tag', t.replace(/_/g, ' ')));
      if (chips.childElementCount) item.append(chips);
      if (saved?.better_play || saved?.note) {
        item.append(el('p', 'table-score-note', [saved.better_play ? `Better: ${saved.better_play}` : '', saved.note || ''].filter(Boolean).join(' — ')));
      }
      const gameId = this.table?.game?.id;
      if (gameId && !['runtime', 'auto'].includes(d.decided_by)) {
        const actions = el('div', 'table-history-actions');
        const inspectBtn = el('button', 'table-talk-open', this.inspectOpenN === d.n ? 'Hide prompt' : '🔍 Prompt & Raw');
        inspectBtn.type = 'button';
        inspectBtn.addEventListener('click', () => void this.toggleInspect(gameId, d.n));
        const talk = el('button', 'table-talk-open', '💬 Talk it through');
        talk.type = 'button';
        talk.addEventListener('click', () => void this.openTalk(gameId, d.n));
        actions.append(inspectBtn, talk);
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
            if (full.state_revision) box.append(el('p', 'subtext', `Seat revision ${full.state_revision} · ${full.observation}`));
            box.append(el('pre', 'table-observation', full.prompt || '(empty)'));
            const attempts = full.attempts || [];
            if (attempts.length) {
              box.append(el('p', 'table-inspect-label', `Model replies (${attempts.length})`));
              const rawText = attempts.map((a, idx) => {
                const audit = a.revalidation;
                const status = audit ? `\nLegality ${audit.legality} · Freshness ${audit.status}` +
                  (audit.observations.length ? ` · ${audit.observations.join(', ')}` : '') : '';
                return `#${idx + 1} [${a.result}]${a.state_revision ? ` · Seat revision ${a.state_revision}` : ''}${status}` +
                  `${a.error ? `\n${a.error}` : ''}\n${a.raw || ''}`;
              }).join('\n\n---\n\n');
              box.append(el('pre', 'table-observation', rawText));
            }
          }
          item.append(box);
        }

      }
      this.historyList.append(item);
    }
    const newest = decisions.at(-1)?.n || 0;
    if (newest > this.lastDecision && this.lastDecision) this.historyList.firstElementChild?.classList.add('is-new');
    this.lastDecision = newest;
  }

}
