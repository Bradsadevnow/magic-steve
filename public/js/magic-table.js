/** The Table: Steve's live Magic game in the cockpit (server/magic/runtime.mjs). It draws what a player at the
 * table could see (both battlefields, his hand, the stack, the decision), his goals and plans, and
 * every decision, and in a coaching game it holds the controls: pause, one decision at a time, and a review of
 * each move (let him, ask him to reconsider, or play your own pick). It renders the server's snapshot and owns
 * no game state. */
import { DecisionFeedback } from './decision-feedback.js';
import { burstFrom, victory } from './sparkle.js';
import { RunSetup } from './run-setup.js';
import { LiveRecall, RecallTuning } from './live-recall.js';
import { MemoryInspector } from './memory-inspector.js';
import { outcomeText } from './task-scheduler.js';
import { MindView } from './mind-view.js';
import { matchupChips, themeChips } from './archetype-chips.js';
import { TABLE_CHANNEL, boardReplayRef, readBoardReplay, tableReplayHref } from './table-replay.js';
import { blockAttackers, blockerChoices, blockError } from '../../server/magic/block-assignment.mjs';
import { cardColors, faceWords, frameTint, manaPips, textSize } from './card-face.js';
import { drawPodBoard } from './pod-board.js';
import { podSample } from './pod-sample.js';
import { ActionVoice } from './action-voice.js';

const CARD_SIZE_KEY = 'magic-table-card-size';

// Bust the browser's week-long art cache for tokens that used to display the front of a double-sided card.
const cardQuery = name => `name=${encodeURIComponent(name)}${/\s+token$/iu.test(String(name).trim()) ? '&face=2' : ''}`;
const art = name => `/api/magic/art?${cardQuery(name)}`;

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

const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
/** XMage's board doesn't always mark lands. Its card types decide when it reports them (Mind Stone is an Artifact,
 * not a land, though it taps for mana: 2026-12-19); otherwise a card with no power that is a basic or taps for mana
 * is drawn as one. Mana creatures and lands turned into creatures keep their power, so they stay with the creatures. */
export function isLand(c) {
  if (c.is_land != null) return Boolean(c.is_land);
  const types = Array.isArray(c.card_types) ? c.card_types : Array.isArray(c.types) ? c.types : null;
  if (types?.length) return types.some(t => /^land$/iu.test(String(t)));
  if (c.power != null) return false;
  return BASICS.has(c.name) || (c.rules || []).some(r => /^\{T\}: Add \{/u.test(r));
}

export function classifyPermanent(c, catalogType = '') {
  const explicitTypes = Array.isArray(c?.card_types) ? c.card_types
    : Array.isArray(c?.types) ? c.types : null;
  const typeText = explicitTypes ? explicitTypes.join(' ') : String(c?.type || catalogType || '');
  const hasTypeText = Boolean(typeText.trim());
  const hasType = (word) => new RegExp(`\\b${word}\\b`, 'iu').test(typeText);

  if (c?.is_land || (hasTypeText && hasType('Land')) || isLand(c)) return 'land';
  if (c?.is_creature || (hasTypeText && hasType('Creature'))) return 'creature';
  if (c?.is_planeswalker || (hasTypeText && hasType('Planeswalker'))) return 'planeswalker';
  if (c?.is_artifact || (hasTypeText && hasType('Artifact'))) return 'artifact';
  if (c?.is_enchantment || (hasTypeText && hasType('Enchantment'))) return 'enchantment';
  if (!hasTypeText && c?.power != null && c?.toughness != null) return 'creature';
  return 'other';
}

// A stack item that makes a player discard or show their hand: Thoughtseize, Inquisition, Grief, Duress.
const HAND_ATTACK = /\bdiscards?\b|\breveals? (?:their|his or her) hand\b|\blooks? at (?:target (?:player|opponent)'s|their) hand\b/iu;
const EACH_HAND = /\beach (opponent|player) (?:discards?|reveals?)\b/iu;

/**
 * What the stack aims at, keyed for the board: card id → the stack items targeting it, player name → the same, and
 * players whose hand a stack item attacks. XMage reports a player target as `{name: "Steve (you)", id: "p2"}` with
 * an id no card carries, so players are matched by name. A target listed twice by one item counts once.
 */
export function stackTargets(stack = [], board = []) {
  const cards = new Map();
  const players = new Map();
  const hands = new Map();
  const cardById = new Map();
  const add = (map, key, entry) => { if (!map.has(key)) map.set(key, []); map.get(key).push(entry); };
  for (const p of board || []) {
    for (const c of [...(p.battlefield || []), ...(p.hand || [])]) if (c?.id != null) cardById.set(String(c.id), c);
  }
  const playerNamed = raw => {
    const name = String(raw ?? '').replace(/\s*\(you\)\s*$/u, '').trim();
    return (board || []).find(p => p.name === name)?.name ?? null;
  };
  for (const [index, s] of (stack || []).entries()) {
    const entry = { index, source: s.name || s.description || 'Stack item' };
    const text = [s.ability_text, ...(s.rules || []), s.description].filter(Boolean).join(' ');
    const seen = new Set();
    for (const t of s.targets || []) {
      const id = t?.id != null ? String(t.id) : null;
      const key = id ?? String(t?.name ?? t);
      if (seen.has(key)) continue;
      seen.add(key);
      if (id && cardById.has(id)) { add(cards, id, entry); continue; }
      const player = playerNamed(t?.name ?? t);
      if (!player) continue;
      add(players, player, entry);
      if (HAND_ATTACK.test(text)) add(hands, player, entry);
    }
    const each = EACH_HAND.exec(text);
    if (each) {
      for (const p of board || []) {
        if (each[1].toLowerCase() === 'opponent' && p.name === s.owner) continue;
        if (!(hands.get(p.name) || []).some(e => e.index === index)) add(hands, p.name, entry);
      }
    }
  }
  return { cards, players, hands, cardById };
}

const targetOf = entries => entries.map(e => `s${e.index}`).join(' ');
const targetedBy = entries => [...new Set(entries.map(e => e.source))].join(', ');

export function buildCombatMap(state) {
  const byId = new Map();
  const byName = new Map();
  const arrows = [];
  const combat = state?.combat ?? (state?.incoming_attackers || []).map(a =>
    ({ attackers: [a], defending: 'Steve', blockersUnreported: true }));
  const record = (card, info) => {
    if (!card) return;
    if (card.id != null && card.id !== '') byId.set(String(card.id), info);
    else if (card.name) byName.set(card.name, info);
  };
  for (const group of combat) {
    const attackers = group.attackers || [];
    const blockers = group.blockers || [];
    const attackerNames = attackers.map(a => a.name).filter(Boolean);
    const blockerNames = blockers.map(b => b.name).filter(Boolean);
    for (const a of attackers) {
      record(a, { role: 'attacker', target: group.defending || 'Defender not reported',
        blockedBy: blockerNames, blocked: group.blocked, blockersUnreported: group.blockersUnreported });
      if (!a.id) continue;
      if (blockers.length) {
        for (const b of blockers) {
          if (b.id) arrows.push({ kind: 'block', from: String(b.id), to: String(a.id) });
        }
      } else if (!group.blocked && !group.blockersUnreported && group.defending) {
        arrows.push({ kind: 'attack', from: String(a.id), defender: group.defending });
      }
    }
    for (const b of blockers) {
      record(b, { role: 'blocker', blocking: attackerNames });
    }
  }
  return { byId, byName, arrows };
}

function combatCurve(source, target, origin) {
  const a = source.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  const x1 = a.left + a.width / 2 - origin.left;
  const x2 = b.left + b.width / 2 - origin.left;
  const down = b.top + b.height / 2 > a.top + a.height / 2;
  const y1 = (down ? a.bottom : a.top) - origin.top;
  const y2 = (down ? b.top - 4 : b.bottom + 4) - origin.top;
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

// Counters whose number the card's own rules depend on ("enters with X charge counters", "the number of charge counters
// on {this}"): Chalice of the Void, Engineered Explosives, Aether Vial. The bridge sends "counters" only when a permanent
// has some (BridgeGameStateBuilder), so a missing count here is zero, and it is shown as 0, not left out. Added
// 2026-12-17: Mage's Chalice entered with X = 0 and neither Steve nor the Table showed what it was set to.
// The same helper is in public/js/magic-table.js and server/magic/decide.mjs.
function countedCounters(card) {
  const rules = Array.isArray(card?.rules) ? card.rules.join('\n') : '';
  const kinds = new Set();
  for (const m of rules.matchAll(/\bwith X ([a-z+/0-9-]+) counters?\b|\bnumber of ([a-z+/0-9-]+) counters? on \{this\}/giu)) {
    kinds.add((m[1] ?? m[2]).toLowerCase());
  }
  if (!kinds.size) return card?.counters ?? null;
  const counters = { ...(card.counters ?? {}) };
  for (const kind of kinds) if (!Object.keys(counters).some(k => k.toLowerCase() === kind)) counters[kind] = 0;
  return counters;
}

/** The glowing pill for counts a card's rules depend on: "X = 0" when it entered with X of them, else "charge 2". */
export function settingPills(card) {
  const counted = Object.keys(countedCounters({ rules: card.rules }) ?? {});
  if (!counted.length) return [];
  const counters = countedCounters(card);
  const rules = (card.rules ?? []).join('\n');
  return counted.map(kind => {
    const value = Object.entries(counters).find(([k]) => k.toLowerCase() === kind)?.[1] ?? 0;
    const isX = new RegExp(`\\bwith X ${kind.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')} counters?\\b`, 'iu').test(rules);
    return { kind, value, text: isX ? `X = ${value}` : `${kind} ${value}` };
  });
}

/** Badge text for a permanent's counters. A count its rules depend on is always shown, zero included (charge: 0). */
function formatCounters(card) {
  const counters = countedCounters(card);
  if (!counters || typeof counters !== 'object') return [];
  const counted = new Set(Object.keys(countedCounters({ rules: card.rules }) ?? {}));
  return Object.entries(counters)
    .filter(([k, v]) => v != null && v !== false && (v !== 0 || counted.has(k)))
    .map(([k, v]) => (counted.has(k) ? `${k}: ${v}` : typeof v === 'number' && v > 1 ? `${k} ×${v}` : typeof v === 'number' && v === 1 ? k : `${k}: ${v}`));
}

function zoneDrawer(pillText, title, bodyText) {
  const drawer = el('details', 'table-zone-drawer');
  drawer.append(el('summary', 'table-count table-zone-pill', pillText));
  const pop = el('div', 'table-zone-popover');
  if (title) pop.append(el('strong', 'table-zone-title', title));
  pop.append(el('p', 'table-yard', bodyText));
  drawer.append(pop);
  return drawer;
}

const GROUP_LABELS = [
  ['creature', 'Creatures'],
  ['artifact', 'Artifacts'],
  ['enchantment', 'Enchantments'],
  ['planeswalker', 'Planeswalkers'],
  ['other', 'Other'],
];

const OUTCOME_LABEL = {
  chose: 'chose', passed: 'passed', chose_after_retry: 'chose on retry', passed_after_retry: 'passed on retry',
  invalid_fallback: 'runtime passed', runtime_forced: 'runtime picked', auto_passed: 'auto-pass', brad_chose: 'your pick', brad_passed: 'you passed',
};

export class MagicTable {
  /** hooks (2026-12-13, the Steve dock): onLive(running) when a game starts or stops running, onTalk(open) when a
   * talk-through opens or is put away, onTableLine() when the table chat gains a line. */
  constructor(document, { onLive = null, onTalk = null, onTableLine = null, onPlannerDock = null, onFeedback = null, onWorkshop = async () => {} } = {}) {
    doc = document;
    this.hooks = { onLive, onTalk, onTableLine, onPlannerDock };
    this.wasLive = false;
    this.chatLines = 0;
    const get = id => document.getElementById(id);
    this.root = get('table-panel');
    if (!this.root) return;
    this.actionVoice = new ActionVoice(this.root.querySelector('.table-head-actions'));
    this.status = get('table-status');
    this.gameEl = get('table-game');
    this.emptyEl = get('table-empty');
    this.replayBanner = get('table-board-replay');
    this.replayMessage = get('table-board-replay-message');
    this.replayPlannerLink = get('table-board-replay-planner');
    this.replayExit = get('table-board-replay-exit');
    this.replayExit?.addEventListener('click', () => this.leaveBoardReplay());
    this.exitSampleBtn = get('table-exit-sample');
    this.exitSampleBtn?.addEventListener('click', () => {
      this.samplePinned = false;
      if (this.exitSampleBtn) this.exitSampleBtn.hidden = true;
      try {
        const url = new URL(globalThis.location?.href || '');
        if (url.searchParams.has('sample')) {
          url.searchParams.delete('sample');
          globalThis.history?.replaceState?.(null, '', url.toString());
        }
      } catch {}
      void this.refresh({ ignoreSampleParam: true });
    });
    get('table-load-sample')?.addEventListener('click', () => {
      this.samplePinned = true;
      void this.loadSample('1');
    });
    get('table-load-pod')?.addEventListener('click', () => {
      this.samplePinned = true;
      void this.loadSample('pod');
    });
    this.them = get('table-them');
    this.me = get('table-me');
    this.podRoot = get('table-pod-board');
    this.middle = get('table-middle');
    this.stackRail = get('table-stack-rail');
    this.tableGame = get('table-game');
    this.combatOverlay = get('table-combat-arrows');
    if (this.combatOverlay && globalThis.ResizeObserver) {
      this.combatResize = new ResizeObserver(() => {
        if (this.root.dataset.podPreview) this.sizePodPreview();
        this.queueCombatArrows();
      });
      this.combatResize.observe(this.combatOverlay.parentElement);
      const header = this.root.querySelector('.table-head');
      if (header) this.combatResize.observe(header);
    }
    this.turnBanner = get('table-turn-banner');
    this.topline = get('table-topline');
    this.feedback = null;
    this.decisionBody = get('table-decision-body');
    this.proposal = get('table-proposal');
    this.proposalBody = get('table-proposal-body');
    this.proposalPrompt = get('table-proposal-prompt');
    this.proposalRaw = get('table-proposal-raw');
    this.proposalMsg = get('table-proposal-msg');
    this.overrideBtn = get('table-override');
    this.ledger = get('table-ledger');
    this.ledgerBody = get('table-ledger-body');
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
    this.screenGame = get('table-screen-game');
    this.screenMind = get('table-screen-mind');
    this.screenCoach = get('table-screen-coach');
    this.screenSetup = get('table-screen-setup');
    this.screenMemory = get('table-screen-memory');
    this.screenBtnMemory = get('table-screen-btn-memory');
    this.coachLeft = get('table-coach-left');
    this.coachRight = get('table-coach-right');
    this.dockChatCard = document.querySelector?.('.dock-pane--table .table-chat') || null;
    this.decisionEl = get('table-decision');
    this.chatHint = get('table-chat-hint');
    this.steveDock = get('steve-dock');
    const inspectorRoot = get('memory-inspector');
    this.memoryInspector = inspectorRoot ? new MemoryInspector(document, inspectorRoot, async (url, body) => {
      const data = await this.api(url, body);
      if (!data?.ok) throw new Error(data?.error || 'The server did not answer.');
      return data;
    }) : null;
    this.screenBtnGame = get('table-screen-btn-game');
    this.screenBtnMind = get('table-screen-btn-mind');
    this.screenBtnCoach = get('table-screen-btn-coach');
    this.screenBtnSetup = get('table-screen-btn-setup');
    this.brainBtn = get('table-brain-toggle');
    this.brain = 'local';
    this.hasOpenAi = false;
    this.brainBtn?.addEventListener('click', () => void this.toggleBrain());
    void this.loadBrain();
    this.commanderSetup = get('run-shapes') ? new RunSetup(document, {
      request: (...args) => this.api(...args),
      onDeal: table => { this.render(table); this.setScreen('game'); },
      onWorkshop,
      onWatch: () => this.setScreen('game'),
    }) : null;
    this.chatLog = get('table-chat-log');
    this.chatForm = get('table-chat-form');
    this.chatInput = get('table-chat-input');
    this.buttons = { pause: get('table-pause'), step: get('table-step'), resume: get('table-resume'), stop: get('table-stop') };
    this.reviewWrap = get('table-review-wrap');
    this.review = get('table-review');
    this.cardTypes = new Map();
    this.cardText = new Map();
    this.cardTypePending = new Set();
    // Full-art faces or compact tiles (Brad, 2026-12-18), remembered between visits.
    this.cardInfo = new Map();
    this.cardInfoPending = new Set();
    // Cards are always the full-art faces Brad tuned (2026-12-19: the compact tiles toggle is gone).
    globalThis.localStorage?.removeItem('magic-table-card-mode');
    // Card size (35-100% of a full face), remembered; it only sets a CSS variable, so dragging needs no redraw.
    this.cardSize = get('table-card-size');
    const savedSize = Number(globalThis.localStorage?.getItem(CARD_SIZE_KEY));
    if (this.cardSize && savedSize >= 35 && savedSize <= 100) this.cardSize.value = String(savedSize);
    const applySize = () => {
      const pct = Number(this.cardSize?.value) || 50;
      this.root.style.setProperty('--card-scale', String(pct / 100));
      if (this.cardSize) this.cardSize.title = `Card size: ${pct}%`;
    };
    this.cardSize?.addEventListener('input', () => { applySize(); this.queueCombatArrows?.(); });
    this.cardSize?.addEventListener('change', () => globalThis.localStorage?.setItem(CARD_SIZE_KEY, this.cardSize.value));
    applySize();
    this.table = null;
    this.picked = new Set();   // your pick, for "play my pick instead"
    this.lastDecision = 0;
    this.scores = {};
    this.scoreGameId = null;
    this.inspectOpenN = null;
    this.inspectCache = {};
    const paramScreen = new URLSearchParams(globalThis.location?.search || '').get('table');
    this.screen = ['mind', 'setup', 'memory'].includes(paramScreen) ? paramScreen : 'game';
    this.screenBtnMemory?.addEventListener('click', () => this.setScreen('memory'));
    this.screenBtnGame?.addEventListener('click', () => this.setScreen('game'));
    this.screenBtnMind?.addEventListener('click', () => this.setScreen('mind'));
    this.screenBtnCoach?.addEventListener('click', () => this.setScreen('coach'));
    this.screenBtnSetup?.addEventListener('click', () => this.setScreen('setup'));
    this.setScreen(this.screen);
    const search = globalThis.location?.search || '';
    this.plannerTableId = globalThis.crypto.randomUUID();
    this.plannerFocusedAt = Date.now();
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(TABLE_CHANNEL) : null;
    this.channel?.unref?.(); // Node only (the tests): an open channel must not keep the process alive. Browsers have no unref.
    this.channel?.addEventListener('message', ({ data }) => {
      this.receivePlannerBoard(data);
      if (data?.type === 'scores') this.applyScoresUpdate(data);
      if (data?.type === 'picked' && this.table) {
        if (data.game !== this.table.game?.id || data.decision !== this.table.proposal?.n) return;
        this.picked = new Set(data.picked || []);
        this.render(this.table);
      }
    });
    globalThis.window?.addEventListener('focus', () => {
      this.plannerFocusedAt = Date.now();
      void this.refresh();
      if (this.scoreGameId) void this.loadScores(this.scoreGameId);
    });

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
    const replay = readBoardReplay(search);
    if (replay) void this.openBoardReplay(replay);
    void this.refresh();
  }

  async refresh({ ignoreSampleParam = false } = {}) {
    try {
      const sample = ignoreSampleParam || this.boardReplay ? null : new URLSearchParams(globalThis.location?.search || '').get('sample');
      if (sample) {
        this.samplePinned = true;
        if (await this.loadSample(sample)) return;
        this.samplePinned = false;
      }
      const res = await fetch('/api/magic/state');
      const data = await res.json();
      if (data.ok) this.render(data);
    } catch { /* the socket will bring the next update */ }
  }

  canReceivePlannerBoard() {
    return !this.root.hidden && this.screen === 'game' && (this.replayLiveTable ?? this.table)?.active === false;
  }

  receivePlannerBoard(data) {
    if (data?.type === 'planner-board-find' && this.canReceivePlannerBoard()) {
      this.channel.postMessage({ type: 'planner-board-offer', request: data.request,
        target: this.plannerTableId, focusedAt: this.plannerFocusedAt });
    }
    if (data?.target !== this.plannerTableId) return;
    if (data.type === 'planner-board-live' && this.boardReplay?.fromPlanner) this.leaveBoardReplay();
    if (data.type !== 'planner-board' || !this.canReceivePlannerBoard() || (!data.activate && !this.boardReplay?.fromPlanner)) return;
    const ref = boardReplayRef(data.game, data.frame?.n);
    if (!ref || !Array.isArray(data.frame.before?.board)) return;
    this.boardReplay = { ...ref, frame: data.frame, fromPlanner: true };
    this.samplePinned = false;
    this.renderBoardReplay();
    if (data.request) this.channel.postMessage({ type: 'planner-board-ack', request: data.request, target: this.plannerTableId });
  }

  async openBoardReplay(ref) {
    if (this.boardReplay?.game === ref.game && this.boardReplay?.n === ref.n && !this.boardReplay.error) return;
    const replay = { ...ref, frame: null };
    this.boardReplay = replay;
    this.samplePinned = false;
    this.setScreen('game');
    if (globalThis.history) globalThis.history.replaceState(null, '', tableReplayHref(ref.game, ref.n));
    this.renderBoardReplay();
    try {
      const query = new URLSearchParams({ id: ref.game, n: ref.n });
      const data = await this.api('/api/magic/planner?' + query);
      if (!data?.ok || data.frame?.n !== ref.n) throw new Error(data?.error || 'Recorded decision unavailable.');
      replay.frame = data.frame;
    } catch (error) {
      replay.error = error.message;
    }
    if (this.boardReplay === replay) this.renderBoardReplay();
  }

  leaveBoardReplay() {
    if (!this.boardReplay) return;
    this.boardReplay = null;
    this.replayBanner.hidden = true;
    delete this.root.dataset.boardReplay;
    if (globalThis.history && globalThis.location?.href) {
      const url = new URL(globalThis.location.href);
      url.searchParams.delete('replay');
      url.searchParams.delete('followPlanner');
      globalThis.history.replaceState(null, '', url);
    }
    const live = this.replayLiveTable ?? this.table;
    this.replayLiveTable = null;
    if (live) this.render(live);
    else void this.refresh({ ignoreSampleParam: true });
  }

  renderBoardReplay() {
    const replay = this.boardReplay;
    if (!replay) return;
    const frame = replay.frame;
    const before = frame?.before;
    this.actionVoice?.stop();
    this.root.dataset.boardReplay = 'true';
    this.syncTableDock();
    this.replayBanner.hidden = false;
    this.emptyEl.hidden = true;
    this.gameEl.hidden = !Array.isArray(before?.board);
    if (this.exitSampleBtn) this.exitSampleBtn.hidden = true;
    this.status.textContent = 'Board replay · #' + replay.n;
    this.replayPlannerLink.href = '/planner.html?' + new URLSearchParams({ game: replay.game, decision: replay.n });
    this.replayMessage.textContent = replay.error || (!frame ? 'Loading recorded board…' :
      [before?.observation, frame.message, !Array.isArray(before?.board) ? 'Board unavailable in this recording.' : '',
        before?.stack == null ? 'Stack unavailable.' : '', before?.combat == null ? 'Combat unavailable.' : ''].filter(Boolean).join(' · '));
    if (!this.gameEl.hidden) {
      this.drawBoard({ replay: true, seat_board: before.board, seat_state: before,
        pending: { context: frame.context }, game: { workshop: frame.table } });
    }
  }

  async loadSample(sample) {
    if (sample === 'pod' || sample === 'pod-crowded') {
      this.render(podSample(sample), { fromSample: true });
      return true;
    }
    const [gameId, nStr] = sample === '1' ? ['2026-12-15_15-27-56_knowledge', '215'] : String(sample).split(':');
    if (!gameId || !nStr) return false;
    try {
      const data = await this.api(`/api/magic/decisions/${encodeURIComponent(gameId)}/${encodeURIComponent(nStr)}`);
      const d = data?.decision;
      if (!data?.ok || !d?.visible_state) return false;
      this.render({
        ok: true,
        game: {
          id: gameId, status: 'running', mode: 'knowledge', run_mode: 'coaching',
          opts: { mode: 'knowledge', run_mode: 'coaching' },
          workshop: { commanders: { steve: 'Lathril, Blade of the Elves', opponent: 'Lathril, Blade of the Elves' } },
        },
        pending: { ...d, ...d.visible_state },
        decisions: [d],
        plans: [],
        chat: [],
      }, { fromSample: true });
      return true;
    } catch { return false; }
  }

  async post(route, body = {}) {
    if (this.boardReplay) return { ok: false, error: 'Return to the live game to use game controls.' };
    const res = await fetch(`/api/magic/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ ok: false, error: 'No answer from the server.' }));
    if (data.ok && data.game !== undefined) this.render(data);
    return data;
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
    this.screen = ['mind', 'coach', 'setup', 'memory'].includes(screen) ? screen : 'game';
    if (this.screen !== 'game' && this.boardReplay) this.leaveBoardReplay();
    if (this.screenMemory) this.screenMemory.hidden = this.screen !== 'memory';
    this.screenBtnMemory?.classList.toggle('active', this.screen === 'memory');
    this.screenBtnMemory?.setAttribute('aria-pressed', String(this.screen === 'memory'));
    this.memoryInspector?.setVisible(this.screen === 'memory');
    if (this.screenGame) this.screenGame.hidden = this.screen !== 'game';
    if (this.screenMind) this.screenMind.hidden = this.screen !== 'mind';
    if (this.screenCoach) this.screenCoach.hidden = this.screen !== 'coach';
    if (this.screenSetup) this.screenSetup.hidden = this.screen !== 'setup';
    this.screenBtnGame?.classList.toggle('active', this.screen === 'game');
    this.screenBtnGame?.setAttribute('aria-pressed', String(this.screen === 'game'));
    this.screenBtnMind?.classList.toggle('active', this.screen === 'mind');
    this.screenBtnMind?.setAttribute('aria-pressed', String(this.screen === 'mind'));
    this.screenBtnCoach?.classList.toggle('active', this.screen === 'coach');
    this.screenBtnCoach?.setAttribute('aria-pressed', String(this.screen === 'coach'));
    this.screenBtnSetup?.classList.toggle('active', this.screen === 'setup');
    this.screenBtnSetup?.setAttribute('aria-pressed', String(this.screen === 'setup'));
    this.commanderSetup?.setVisible(this.screen === 'setup');
    this.syncCoachHost();
  }

  syncCoachHost() {
    this.syncTableDock();
    if (!this.coachLeft || !this.coachRight || !this.dockChatCard) return;
    const isCoach = this.screen === 'coach';
    if (this.root?.dataset) {
      if (isCoach) this.root.dataset.coachScreen = 'true';
      else delete this.root.dataset.coachScreen;
    }
    if (isCoach) {
      for (const node of [this.proposal, this.decisionEl]) if (node && node.parentElement !== this.coachLeft) this.coachLeft.append(node);
      for (const node of [this.chatLog, this.chatForm, this.chatHint]) if (node && node.parentElement !== this.coachRight) this.coachRight.append(node);
    } else {
      for (const node of [this.decisionEl, this.proposal, this.chatLog, this.chatForm, this.chatHint]) {
        if (node && node.parentElement !== this.dockChatCard) this.dockChatCard.append(node);
      }
    }
  }

  syncTableDock() {
    const tableShowing = Boolean(this.root && !this.root.hidden);
    const gameScreen = tableShowing && this.screen === 'game';
    const planner = gameScreen && !this.boardReplay && Boolean(this.table?.game);
    this.hooks.onPlannerDock?.(planner);
    if (this.steveDock) this.steveDock.hidden = tableShowing && (this.screen === 'coach' || (gameScreen && !planner));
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
    if (this.boardReplay) return;
    const next = this.brain === 'openai' ? 'local' : 'openai';
    const data = await this.api('/api/magic/brain', { brain: next });
    if (data?.ok) this.applyBrainUpdate(data);
    else if (this.status && data?.error) this.status.textContent = data.error;
  }

  // ---- drawing -------------------------------------------------------------------------------

  render(table, { fromSample = false } = {}) {
    if (this.boardReplay) {
      this.actionVoice?.stop();
      if (!fromSample) this.replayLiveTable = table;
      if (!fromSample && table.active && this.boardReplay.fromPlanner) this.leaveBoardReplay();
      return;
    }
    if (this.samplePinned && !fromSample) return;
    if (!this.root) return;
    if (this.exitSampleBtn) this.exitSampleBtn.hidden = !this.samplePinned;
    if (this.table?.game?.id !== table.game?.id || this.table?.proposal?.n !== table.proposal?.n) this.picked.clear();
    this.actionVoice?.update(table, { replay: fromSample });
    this.table = table;
    this.renderBrain();
    this.syncTableDock();
    this.memoryInspector?.update(table);
    const g = table.game;
    const live = table.active;
    const running = Boolean(live && g?.status === 'running');
    if (running !== this.wasLive) { this.wasLive = running; this.hooks.onLive?.(running); }
    this.commanderSetup?.setLive(Boolean(live));
    this.gameEl.hidden = !g;
    if (this.emptyEl) this.emptyEl.hidden = Boolean(g);
    const c = table.controls || {};
    const coaching = live && c.coaching;
    this.buttons.pause.hidden = !coaching || c.paused;
    this.buttons.resume.hidden = !coaching || !c.paused;
    this.buttons.step.hidden = !coaching || !c.paused;
    this.buttons.stop.hidden = !live;
    this.reviewWrap.hidden = !coaching;
    this.review.checked = Boolean(c.review);
    this.root.dataset.paused = String(Boolean(coaching && c.paused));
    this.status.textContent = table.podPreview === 'attack' ? 'Recorded position · turn 5'
      : table.podPreview === 'crowded' ? 'Crowded sample position' : this.statusText(table);
    this.liveRecall?.update(g?.id, table.recalls, table.knowledge_recalls, table.decisions, table.plans);
    this.feedback?.update(g?.id, table.decisions || [], table.proposal || null, table.pending || null);
    if (!g) {
      delete this.root.dataset.podPreview;
      this.combatArrows = [];
      this.queueCombatArrows();
      return;
    }
    const canTalk = live && g.status === 'running' && g.run_mode !== 'benchmark';
    this.chatInput.disabled = !canTalk || Boolean(c.talking);
    this.chatInput.placeholder = !live ? 'The game is over.' : g.run_mode === 'benchmark' ? 'Benchmark games are unassisted: no chat.'
      : c.talking ? 'Steve is answering…' : 'Ask about the board, explain a play, teach him something…';
    this.drawBoard(table);
    this.celebrate(table);
    this.drawDecision(table.pending, table.proposal);
    this.drawProposal(table.proposal, table.pending);
    this.drawLedger(table.ledger, table.situation);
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
    this.drawChat(table.chat || []);
  }

  /**
   * Steve won: once per game, the whole screen celebrates. Ten glitter explosions, a giant banner over the board, a gold
   * glow and a hop on his side, then a 👑 pill in the top strip that stays for the rest of the view. ?victory=1 plays it
   * on demand (with ?sample=1) so it can be seen without winning.
   * Display only, and never in the way: nothing on the server waits for it (filing, memory, receipts, the next deal),
   * the banner lets clicks through to what is under it, any click or key ends it early, and a new game clears it.
   */
  celebrate(table) {
    let g = table.game;
    if (!g || this.boardReplay) return;
    const preview = new URLSearchParams(globalThis.location?.search || '').get('victory') === '1' && this.samplePinned;
    const won = preview || (g.status === 'finished' && g.result?.winner === 'steve');
    if (!won) {
      this.endVictory?.();
      this.topline?.querySelectorAll('.table-victory-pill').forEach(n => n.remove());
      return;
    }
    this.crownPill(g.id);
    const key = `steve.victory.${g.id}`;
    if (!preview && (this.celebrated === g.id || globalThis.localStorage?.getItem(key))) return;
    this.celebrated = g.id;
    if (!preview) globalThis.localStorage?.setItem(key, String(Date.now()));

    // The preview board has no finished game behind it, so it borrows the totals of a real win (2026-12-17_22-18-55).
    if (preview && !g.result) {
      g = { ...g, result: { end_reason: 'preview', totals: { turns: 7, asked: 77, prompt_tokens: 169983, completion_tokens: 3369,
        planning: { prompt_tokens: 57827, completion_tokens: 3533 } },
      ledger: { entries: Array.from({ length: 6 }, () => ({ type: 'objective', status: 'completed' })) } } };
    }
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
        g.result?.end_reason ? String(g.result.end_reason).replace(/_/gu, ' ') : (preview ? 'preview' : null),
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
      this.gameEl.classList.remove('is-victory');
      this.me?.classList.remove('is-victory-hop');
    };
    this.endVictory?.();
    this.endVictory = done;
    // Listening only: the click or key still reaches whatever it was meant for.
    setTimeout(() => {
      if (this.endVictory !== done) return;
      doc.addEventListener('pointerdown', done, true);
      doc.addEventListener('keydown', done, true);
    }, 600);
    this.gameEl.append(banner);
    this.gameEl.classList.add('is-victory');
    this.me?.classList.add('is-victory-hop');
    const sparkled = victory();
    const life = this.me?.querySelector('.table-life');
    if (life) {
      life.classList.add('is-victory');
      if (sparkled) for (let i = 0; i < 3; i++) setTimeout(() => burstFrom(life, { count: 22, speed: 160 }), 400 + i * 600);
    }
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
    const home = this.topline ?? this.gameEl;
    if (!home) return;
    const pills = [...home.querySelectorAll('.table-victory-pill')];
    if (pills.some(n => n.dataset.game === gameId)) return;
    pills.forEach(n => n.remove());
    const pill = el('span', 'table-victory-pill', '👑 Steve won');
    pill.dataset.game = gameId;
    home.prepend(pill);
  }

  drawBoard(table) {
    const workshop = table.game?.workshop;
    this.drawMatchup(workshop?.matchup ?? null);
    this.drawSteven(table);
    const players = table.seat_board || table.pending?.board || [];
    const observed = table.seat_state || table.pending;
    const combatMap = buildCombatMap(observed);
    const stack = this.withCardText(observed?.stack);
    this.targets = stackTargets(stack, players);
    const auras = this.groupAuras(players);
    // Four-player Commander (2026-12-21): any table with more than one opponent, live or recorded, uses the pod board.
    const isPod = Boolean(table.podPreview) || players.filter(p => p && !p.is_you).length > 1;
    if (isPod && this.podRoot) {
      this.root.dataset.podPreview = table.podPreview || 'live';
      this.podRoot.hidden = false;
      this.setStackRail(false);
      const podTable = table.podPreview ? table : { ...table, seat_board: players, seat_state: { ...(observed ?? {}), stack: observed?.stack ?? [] },
        game: { ...(table.game ?? {}), workshop: { ...(table.game?.workshop ?? {}), podCommanders: table.game?.workshop?.podCommanders ?? table.podCommanders ?? {} } } };
      drawPodBoard(this.podRoot, podTable, {
        combat: combatMap, auras: this.groupAuras(players, { equipment: true }), isLand, targets: this.targets,
        renderCards: (cards, options) => this.stackCards(cards, new Set(), false, options),
        renderCard: card => this.card(card),
        renderCommand: card => this.card(card, { commanderZone: true }),
        highlight: (index, on) => this.lightTargets(index, on),
        onSample: kind => void this.loadSample(kind === 'crowded' ? 'pod-crowded' : 'pod'),
        onLayout: () => this.queueCombatArrows(),
      });
    } else {
      if (this.podRoot) {
        this.podRoot.hidden = true;
        this.podRoot.dataset.focus = '';
      }
      if (this.root) delete this.root.dataset.podPreview;
      this.drawSide(this.them, players.find(p => !p.is_you), false, workshop?.commanders?.opponent, combatMap, auras);
      this.drawSide(this.me, players.find(p => p.is_you), true, workshop?.commanders?.steve, combatMap, auras);
      this.drawMiddle(observed && stack ? { ...observed, stack } : observed);
    }
    this.combatArrows = combatMap.arrows;
    this.queueCombatArrows();
    this.drawTurn(table);
    if (this.root?.dataset.podPreview) this.sizePodPreview();
  }

  sizePodPreview() {
    if (!this.root || this.screen !== 'game' || this.root.hidden) return;
    const available = Math.max(0, Math.floor(globalThis.innerHeight - this.root.getBoundingClientRect().top - 12));
    this.root.style.setProperty('--pod-preview-height', `${available}px`);
  }

  groupAuras(players, { equipment = false } = {}) {
    const permanents = new Map();
    for (const player of players) for (const card of player.battlefield ?? []) {
      if (card.id != null) permanents.set(String(card.id), { card, controller: player.name });
    }
    const hostByAttachment = new Map();
    for (const [id, { card }] of permanents) for (const attachment of card.attachments ?? []) {
      if (attachment?.id != null) hostByAttachment.set(String(attachment.id), id);
    }
    const byHost = new Map();
    const hosts = new Map();
    for (const [id, entry] of permanents) {
      const { card } = entry;
      const types = [card.type, card.type_line, card.types, card.subtypes, card.sub_types, card.card_types, this.cardTypes?.get(card.name)].flat();
      // The pod board (2026-12-22) also tucks attached Equipment behind its creature.
      const aura = types.some(type => /\bAura\b/iu.test(type ?? '')) || (card.rules ?? []).some(rule => /^Enchant\s/iu.test(rule));
      const gear = equipment && (card.attached_to_id != null || card.attached_to != null || hostByAttachment.has(id))
        && (types.some(type => /\bEquipment\b/iu.test(type ?? '')) || (card.rules ?? []).some(rule => /^Equip\b|Living weapon/iu.test(rule)));
      if (!aura && !gear) continue;
      const hostId = String(card.attached_to_id ?? card.attached_to?.id ?? hostByAttachment.get(id));
      if (!permanents.has(hostId)) continue;
      let ancestor = hostId;
      while (ancestor !== id && hosts.has(ancestor)) ancestor = hosts.get(ancestor);
      if (ancestor === id) continue;
      hosts.set(id, hostId);
      if (!byHost.has(hostId)) byHost.set(hostId, []);
      byHost.get(hostId).push({ ...entry, host: permanents.get(hostId) });
    }
    return { byHost, hosts };
  }

  /**
   * Recorded audits keep a stack item's name, owner and targets but not its text. Fill the text in from the card
   * catalog, so a replayed Thoughtseize still reads as a hand attack; redraw once the lookup lands.
   */
  withCardText(stack) {
    if (!Array.isArray(stack)) return stack;
    return stack.map(s => {
      if (s?.rules?.length || s?.ability_text || !s?.name) return s;
      const text = this.cardText?.get(s.name);
      if (text) return { ...s, rules: [text] };
      if (this.cardText && this.api && !this.cardText.has(s.name)) {
        this.cardText.set(s.name, '');
        void this.api(`/api/magic/card?${cardQuery(s.name)}`).then(res => {
          const oracle = res?.ok ? res.card?.oracle_text || '' : '';
          if (!oracle) return;
          this.cardText.set(s.name, oracle);
          if (this.boardReplay) this.renderBoardReplay();
          else if (this.table) this.render(this.table, { fromSample: this.samplePinned });
        }).catch(() => {});
      }
      return s;
    });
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

  /** A card's catalog entry (type line, Oracle text, cost), fetched once; the board redraws when it lands. */
  lookupInfo(name) {
    if (!name) return null;
    this.cardInfo ??= new Map();
    this.cardInfoPending ??= new Set();
    if (this.cardInfo.has(name)) return this.cardInfo.get(name);
    if (!this.api || this.cardInfoPending.has(name)) return null;
    this.cardInfoPending.add(name);
    void this.api(`/api/magic/card?${cardQuery(name)}`).then(res => {
      const info = res?.ok ? res.card : null;
      this.cardInfo.set(name, info);
      if (!info) return;
      if (info.type_line && !this.cardTypes.has(name)) this.cardTypes.set(name, info.type_line);
      if (info.oracle_text && !this.cardText.get(name)) this.cardText.set(name, info.oracle_text);
      if (this.cardInfoRenderQueued) return;
      this.cardInfoRenderQueued = true;
      setTimeout(() => {
        this.cardInfoRenderQueued = false;
        if (this.boardReplay) this.renderBoardReplay();
        else if (this.table) this.render(this.table, { fromSample: this.samplePinned });
      }, 60);
    }).catch(() => {}).finally(() => this.cardInfoPending.delete(name));
    return null;
  }

  /** The full-art overlay: name bar with mana pips on top, type line and rules text on a frosted panel below. */
  dressFace(node, c, { ability = null } = {}) {
    const info = ability ? null : this.lookupInfo(c.name);
    const words = faceWords(c, info, { ability });
    const colors = ability ? cardColors(this.lookupInfo(c.name)?.mana_cost || c.mana_cost || '') : cardColors(words.cost, words.text);
    node.classList.add('is-full', `tint-${frameTint(colors)}`, `text-${textSize(words.text)}`);
    if (ability) node.classList.add('is-ability');
    const top = el('div', 'mtg-face-top');
    top.append(el('span', 'mtg-face-name', words.title));
    const pips = manaPips(words.cost);
    if (pips.length) {
      const cost = el('span', 'mtg-face-cost');
      for (const p of pips) {
        const kind = /^[WUBRGC]$/u.test(p) ? p : /\//u.test(p) ? 'H' : 'N';
        const pip = el('span', `mtg-pip pip-${kind}`, p.replace('/P', 'ᵖ').replace(/^([WUBRG])\/([WUBRG])$/u, '$1$2'));
        if (kind === 'H') {
          const [a, b] = p.split('/');
          pip.style.setProperty('--pip-a', `var(--pip-${a}, #b9a6c9)`);
          pip.style.setProperty('--pip-b', `var(--pip-${/^[WUBRG]$/u.test(b) ? b : a}, #b9a6c9)`);
        }
        cost.append(pip);
      }
      top.append(cost);
    }
    const panel = el('div', 'mtg-face-panel');
    if (words.typeLine) panel.append(el('div', 'mtg-face-type', words.typeLine));
    if (words.text) panel.append(el('div', 'mtg-face-text', words.text));
    node.append(top, panel);
  }

  /** Hovering a full card shows it big beside itself, so long text boxes are easy to read. */
  showZoom(source, c, opts) {
    if (!doc?.body) return;
    if (!this.zoomEl) {
      this.zoomEl = doc.body.appendChild(el('div', 'mtg-card-zoom'));
      this.zoomEl.setAttribute('aria-hidden', 'true');
      this.zoomEl.addEventListener('mouseenter', () => clearTimeout(this.zoomHideTimer));
      this.zoomEl.addEventListener('mouseleave', () => this.hideZoom());
    }
    clearTimeout(this.zoomHideTimer);
    const big = this.card(c, { ...opts, choosable: false, zoom: true });
    this.zoomEl.replaceChildren(big);
    const r = source.getBoundingClientRect();
    const pad = 8;
    const vw = globalThis.innerWidth || 1200, vh = globalThis.innerHeight || 800;
    const w = big.offsetWidth, h = big.offsetHeight;
    const left = r.right + pad + w <= vw ? r.right + pad : Math.max(pad, r.left - pad - w);
    const top = Math.max(pad, Math.min(r.top + r.height / 2 - h / 2, vh - h - pad));
    Object.assign(this.zoomEl.style, { left: `${left}px`, top: `${top}px` });
    this.zoomEl.classList.add('is-on');
  }

  hideZoom() {
    clearTimeout(this.zoomHideTimer);
    this.zoomHideTimer = setTimeout(() => this.zoomEl?.classList.remove('is-on'), 220);
  }

  card(c, { choosable = false, small = false, stackCount = 1, commanderZone = false, isCommander = false, combat = null, ability = null, zoom = false } = {}) {
    const showCmdr = commanderZone || isCommander;
    const roleClass = combat?.role === 'attacker' ? ' is-attacker' : combat?.role === 'blocker' ? ' is-blocker' : '';
    const node = el('button', `mtg-card${c.tapped ? ' is-tapped' : ''}${isLand(c) ? ' is-land' : ''}${small ? ' is-small' : ''}${choosable ? ' is-choice' : ''}${!this.boardReplay && this.picked.has(String(c.id)) ? ' is-picked' : ''}${stackCount > 1 ? ' is-stacked' : ''}${showCmdr ? ' is-commander-zone' : ''}${roleClass}`);
    node.type = 'button';
    const counterList = formatCounters(c);
    const attachList = Array.isArray(c.attachments) ? c.attachments.map(a => a.name || a).filter(Boolean) : [];
    const combatStatus = combat?.blockedBy?.length ? `Blocked by ${combat.blockedBy.join(', ')}`
      : combat?.blocked ? 'Blocked · no blockers remain'
        : combat?.blockersUnreported ? 'Blockers not reported' : '';
    const combatNote = combat?.role === 'attacker'
      ? [`Attacking → ${combat.target}`, combatStatus].filter(Boolean).join(' · ')
      : combat?.role === 'blocker'
        ? `Blocking ${combat.blocking?.join(', ') || 'attacker'}`
        : '';
    node.title = [
      commanderZone ? `Command zone: ${c.name}` : isCommander ? `Commander: ${c.name}` : stackCount > 1 ? `${c.name} ×${stackCount}` : c.name,
      c.mana_cost,
      combatNote,
      c.summoning_sick ? 'Summoning sick' : '',
      counterList.length ? `Counters: ${counterList.join(', ')}` : '',
      attachList.length ? `Attached: ${attachList.join(', ')}` : '',
      c.attached_to ? `Attached to: ${c.attached_to.name || c.attached_to}` : '',
      ...(c.rules || []),
    ].filter(Boolean).join('\n');
    const img = el('img', 'mtg-card-art');
    img.alt = '';
    img.loading = 'lazy';
    img.src = art(c.name);
    img.addEventListener('error', () => img.remove(), { once: true });
    node.append(img, el('span', 'mtg-card-name', c.name));
    if (showCmdr) node.append(el('span', 'mtg-card-cmdr', '👑 Cmdr'));
    else if (stackCount > 1) node.append(el('span', 'mtg-card-stack', `×${stackCount}`));
    if (c.mana_cost) node.append(el('span', 'mtg-card-cost', c.mana_cost.replace(/[{}]/gu, '')));
    if (c.power != null && c.toughness != null) node.append(el('span', 'mtg-card-pt', `${c.power}/${c.toughness}`));
    if (combat?.role === 'attacker') {
      const label = combat.blocked && !combat.blockedBy.length ? '⚔ Blocked' : `⚔ → ${combat.target}`;
      node.append(el('span', 'mtg-card-combat is-attacker', label));
    } else if (combat?.role === 'blocker') {
      const targetName = combat.blocking?.[0] || 'attacker';
      node.append(el('span', 'mtg-card-combat is-blocker', `🛡 ${targetName}`));
    }
    const flags = [];
    if (c.summoning_sick) flags.push('💤');
    const pills = settingPills(c);
    const otherCounters = formatCounters(c).filter(text => !pills.some(pill => text.startsWith(`${pill.kind}:`)));
    if (otherCounters.length) flags.push(otherCounters.join(' '));
    for (const pill of pills) {
      node.append(el('span', `mtg-card-setting${pill.value === 0 ? ' is-zero' : ''}`, pill.text));
    }
    if (attachList.length) flags.push(`🔗${attachList.length}`);
    else if (c.attached_to) flags.push('🔗');
    if (c.base_power != null && c.base_toughness != null && (c.base_power !== c.power || c.base_toughness !== c.toughness)) {
      const dp = (c.power ?? 0) - c.base_power;
      const dt = (c.toughness ?? 0) - c.base_toughness;
      flags.push(`${dp >= 0 ? '+' : ''}${dp}/${dt >= 0 ? '+' : ''}${dt}`);
    }
    if (flags.length) node.append(el('span', 'mtg-card-flags', flags.join(' · ')));
    const aimed = c.id != null ? this.targets?.cards.get(String(c.id)) : null;
    if (aimed?.length) {
      node.className += ' is-targeted';
      node.dataset.targetOf = targetOf(aimed);
      node.append(el('span', 'mtg-card-target', '🎯'));
      node.title = `🎯 Targeted by ${targetedBy(aimed)}\n${node.title}`;
    }
    if (zoom || !small) {
      this.dressFace(node, c, { ability });
      if (zoom) node.classList.add('is-zoom');
      else {
        const opts = { small, stackCount, commanderZone, isCommander, combat, ability };
        node.addEventListener('mouseenter', () => this.showZoom(node, c, opts));
        node.addEventListener('mouseleave', () => this.hideZoom());
        node.addEventListener('focus', () => {
          if (node.matches(':focus-visible')) this.showZoom(node, c, opts);
        });
        node.addEventListener('blur', () => this.hideZoom());
      }
    }
    node.dataset.id = c.id;
    if (choosable) node.addEventListener('click', () => this.togglePick(String(c.id)));
    else node.tabIndex = -1;
    return node;
  }

  stackCards(cards, choices, canPick, { small = false, forceStack = false, commander = null, combatMap = null, auras = null } = {}) {
    const groups = [];
    const byKey = new Map();
    const combatFor = (c) => {
      if (!combatMap) return null;
      return (c.id != null && combatMap.byId.get(String(c.id))) || (c.name && combatMap.byName.get(c.name)) || null;
    };
    for (const c of cards) {
      const choosable = canPick && choices.has(String(c.id));
      const isCmdr = Boolean(commander && c.name === commander);
      const combat = combatFor(c);
      const aimed = c.id != null && this.targets?.cards.has(String(c.id));
      const stackable = !choosable && !isCmdr && !combat && !aimed && !auras?.byHost.has(String(c.id))
        && (forceStack || /\bToken\b/iu.test(String(c.name || '')));
      if (!stackable) {
        groups.push({ card: c, choosable, isCmdr, combat, count: 1 });
        continue;
      }
      const key = JSON.stringify([c.name, Boolean(c.tapped), Boolean(c.summoning_sick), c.power ?? null, c.toughness ?? null, countedCounters(c) || null]);
      const existing = byKey.get(key);
      if (existing) existing.count += 1;
      else {
        const entry = { card: c, choosable: false, isCmdr: false, combat: null, count: 1 };
        byKey.set(key, entry);
        groups.push(entry);
      }
    }
    return groups.map(g => {
      const card = this.card(g.card, {
        choosable: g.choosable, small, stackCount: g.count, isCommander: g.isCmdr, combat: g.combat,
      });
      if (g.card.id) card.dataset.permanentId = String(g.card.id);
      if (g.count === 1) card.dataset.defender = g.card.name;
      return this.drawAuraGroup(card, g.card, auras, choices, canPick);
    });
  }

  drawAuraGroup(node, host, auras, choices, canPick) {
    const attachments = auras?.byHost.get(String(host.id));
    if (!attachments?.length) return node;
    const group = el('div', 'table-aura-group');
    const row = el('div', 'table-auras');
    row.setAttribute('aria-label', `Auras enchanting ${host.name}`);
    for (const { card, controller, host: target } of attachments) {
      const aura = this.card(card, { choosable: canPick && choices.has(String(card.id)) });
      aura.dataset.permanentId = String(card.id);
      if (!card.attached_to) aura.title += `\nAttached to: ${host.name}`;
      if (controller !== target.controller) {
        aura.append(el('span', 'table-aura-controller', controller));
        aura.title += `\nControlled by ${controller}`;
      }
      row.append(this.drawAuraGroup(aura, card, auras, choices, canPick));
    }
    group.append(node, row);
    return group;
  }

  choiceIds() {
    if (blockerChoices(this.table?.pending || {}).length) return new Set();
    return new Set((this.table?.pending?.choices || []).map(ch => String(ch.id ?? ch.index)));
  }

  drawSide(root, player, mine, commander, combatMap = null, auras = null) {
    root.replaceChildren();
    if (!player) return;
    const allCards = player.battlefield || [];
    const grouped = { land: [], creature: [], artifact: [], enchantment: [], planeswalker: [], other: [] };
    for (const c of allCards) {
      const cachedType = this.cardTypes?.get(c.name) || '';
      if (!cachedType && !c.type && !c.card_types && !c.types && c.name && this.cardTypePending && !this.cardTypePending.has(c.name) && this.api) {
        this.cardTypePending.add(c.name);
        void this.api(`/api/magic/card?${cardQuery(c.name)}`).then(res => {
          const typeLine = res?.ok ? (res.card?.type_line || res.card?.type || '') : '';
          if (typeLine) {
            this.cardTypes.set(c.name, typeLine);
            if (this.table && !this.cardTypeRenderQueued) {
              this.cardTypeRenderQueued = true;
              queueMicrotask(() => {
                this.cardTypeRenderQueued = false;
              if (this.boardReplay) this.renderBoardReplay();
              else if (this.table) this.render(this.table, { fromSample: this.samplePinned });
              });
            }
          }
        }).catch(() => {});
      }
      if (!auras?.hosts.has(String(c.id))) grouped[classifyPermanent(c, cachedType)].push(c);
    }
    const lands = grouped.land;
    const untappedLands = lands.filter(c => !c.tapped).length;
    const head = el('div', 'table-side-head');
    const life = el('span', 'table-life', `❤ ${player.life}`);
    life.dataset.defender = player.name || (mine ? 'Steve' : '');
    const aimedAt = this.targets?.players.get(player.name) ?? [];
    const handAttacked = this.targets?.hands.get(player.name) ?? [];
    const handCount = el('span', `table-count${handAttacked.length ? ' is-hand-attacked' : ''}`, `🂠 ${player.hand_size ?? (player.hand || []).length} in hand`);
    if (handAttacked.length) {
      handCount.title = `Hand under attack: ${targetedBy(handAttacked)}`;
      handCount.dataset.targetOf = targetOf(handAttacked);
    }
    if (aimedAt.length) {
      head.className += ' is-targeted';
      head.dataset.targetOf = targetOf(aimedAt);
      head.title = `🎯 Targeted by ${targetedBy(aimedAt)}`;
    }
    head.append(el('span', 'table-name', mine ? 'Steve' : player.name),
      ...(aimedAt.length ? [el('span', 'table-target-badge', `🎯 ${targetedBy(aimedAt)}`)] : []),
      life,
      handCount,
      zoneDrawer(`📚 ${player.library_size}`, 'Library', `${player.library_size ?? '?'} cards remaining in deck.`));
    if (lands.length) head.append(el('span', 'table-count', `🌿 ${untappedLands}/${lands.length} lands`));
    const poolEntries = Object.entries(player.mana_pool ?? {}).filter(([, n]) => Number(n) > 0);
    if (poolEntries.length) {
      const pool = el('span', 'table-count table-mana-pool', `✨ Pool ${poolEntries.map(([col, n]) => `{${col}}:${Number(n)}`).join(' ')}`);
      pool.title = 'Floating mana currently in mana pool';
      head.append(pool);
    }
    if (player.graveyard?.length) {
      head.append(zoneDrawer(`🪦 ${player.graveyard.length}`, `Graveyard (${player.graveyard.length})`, player.graveyard.map(c => c.name).join(', ')));
    }
    root.append(head);
    const choices = this.choiceIds();
    const canPick = !this.boardReplay && Boolean(this.table?.proposal);
    const field = el('div', 'table-row table-battlefield');
    let cmdGroup = null;
    if (commander) {
      const commandCards = player.command_zone ?? player.commanders;
      const listed = Array.isArray(commandCards)
        ? commandCards.map(card => typeof card === 'string' ? { name: card } : card).find(card => card?.name === commander)
        : null;
      cmdGroup = el('section', 'table-type-group table-type-group--command');
      cmdGroup.append(el('span', 'table-type-label', '👑 Command Zone'));
      const cmdRow = el('div', 'table-type-cards');
      if (listed) {
        cmdRow.append(this.card(listed, { commanderZone: true, choosable: canPick && Boolean(listed.id) && choices.has(String(listed.id)) }));
      } else {
        const onField = allCards.some(c => c.name === commander);
        const status = [
          commander,
          onField ? 'on battlefield' : Array.isArray(commandCards) ? 'cast' : 'zone ?',
          Number.isInteger(player.commander_tax) && player.commander_tax > 0 ? `tax ${player.commander_tax}` : '',
        ].filter(Boolean).join(' · ');
        const cmdDetails = [
          Number.isInteger(player.commander_tax) ? `Commander tax: +${player.commander_tax * 2} mana (${player.commander_tax} casts)` : 'Commander tax: not reported',
          Number.isInteger(player.commander_damage_received) ? `Commander damage received: ${player.commander_damage_received}` : '',
        ].filter(Boolean).join(' · ');
        cmdRow.append(zoneDrawer(status, `👑 ${commander}`, cmdDetails));
      }
      if (Number.isInteger(player.commander_tax) && player.commander_tax > 0 && listed) {
        cmdRow.append(el('span', 'table-command-status', `tax +${player.commander_tax * 2}`));
      }
      cmdGroup.append(cmdRow);
      if (Number.isInteger(player.commander_damage_received) && player.commander_damage_received > 0) {
        head.append(el('span', 'table-count', `⚔Cmdr dmg ${player.commander_damage_received}`));
      }
    }
    for (const [key, label] of GROUP_LABELS) {
      const cards = grouped[key];
      if (!cards.length) continue;
      const group = el('section', `table-type-group table-type-group--${key}`);
      group.append(el('span', 'table-type-label', `${label} (${cards.length})`));
      const row = el('div', 'table-type-cards');
      row.append(...this.stackCards(cards, choices, canPick, { commander, combatMap, auras }));
      group.append(row);
      field.append(group);
    }
    // Exile is a zone of its own beside the battlefield: out of play, but foretold cards, Ragavan's steals and
    // Agatha's Soul Cauldron all use it. A card Steve can cast from there is a choice like any other.
    if (player.exile?.length) {
      const exile = el('section', 'table-type-group table-type-group--exile');
      exile.append(el('span', 'table-type-label', `✨ Exile (${player.exile.length})`));
      const row = el('div', 'table-type-cards');
      for (const c of player.exile) {
        row.append(this.card(c, { small: true, choosable: canPick && c.id != null && choices.has(String(c.id)) }));
      }
      exile.append(row);
      field.append(exile);
    }
    const landRow = el('div', 'table-row table-lands');
    landRow.append(...this.stackCards(lands, choices, canPick, { small: false, forceStack: true, commander, combatMap, auras }));
    if (mine) {
      root.append(field, landRow);
      const handBand = el('div', 'table-anchor-band table-hand-band');
      if (cmdGroup) handBand.append(cmdGroup);
      const handAttack = this.targets?.hands.get(player.name) ?? [];
      const handGroup = el('section', `table-hand-group${handAttack.length ? ' is-hand-attacked' : ''}`);
      if (handAttack.length) {
        handGroup.dataset.targetOf = targetOf(handAttack);
        handGroup.title = `Hand under attack: ${targetedBy(handAttack)}`;
      }
      const hand = el('div', 'table-row table-hand');
      for (const c of player.hand || []) hand.append(this.card(c, { choosable: canPick && choices.has(String(c.id)) }));
      handGroup.append(el('h4', 'table-zone', 'Hand'), hand);
      handBand.append(handGroup);
      root.append(handBand);
    } else {
      const resourcesBand = el('div', 'table-anchor-band table-resources-band');
      if (cmdGroup) resourcesBand.append(cmdGroup);
      resourcesBand.append(landRow);
      root.append(resourcesBand, field);
    }
  }

  /** A stack item's targets as art chips (cards) and 🎯 pills (players), each listed once. */
  targetChips(s) {
    const box = el('div', 'table-stack-target');
    const seen = new Set();
    // Environment 48: XMage lists the controller as the "target" of an ability whose text targets nothing.
    const untargeted = s.ability_text && !/\btarget/iu.test(s.ability_text);
    for (const t of (s.targets || []).filter(t => !(untargeted && (t?.name ?? t) === s.owner))) {
      const id = t?.id != null ? String(t.id) : null;
      const key = id ?? String(t?.name ?? t);
      if (seen.has(key)) continue;
      seen.add(key);
      const card = id ? this.targets?.cardById.get(id) : null;
      const label = String(t?.name ?? t?.id ?? t);
      if (card) {
        const chip = el('span', 'table-target-chip');
        const img = el('img', 'table-target-art');
        img.alt = '';
        img.loading = 'lazy';
        img.src = art(card.name);
        img.addEventListener('error', () => img.remove(), { once: true });
        chip.append(img, el('span', '', card.name));
        chip.title = label;
        box.append(chip);
      } else {
        box.append(el('span', 'table-target-chip is-player', `🎯 ${label}`));
      }
    }
    if (!seen.size) box.append(el('span', 'table-target-none', 'No target'));
    return box;
  }

  /** Hovering a stack item brightens what it targets on the board. */
  lightTargets(index, on) {
    for (const node of this.gameEl?.querySelectorAll?.(`[data-target-of~="s${index}"]`) ?? []) node.classList.toggle('is-hot', on);
  }

  /** The stack lives in a left rail that slides in while anything is on it, and slides away when it empties. */
  setStackRail(open) {
    if (this.tableGame) this.tableGame.dataset.stack = open ? 'open' : 'closed';
    this.stackRail?.setAttribute('aria-hidden', String(!open));
  }

  drawMiddle(p) {
    this.middle.replaceChildren();
    const rail = this.stackRail;
    if (!rail) return;
    const stack = p?.stack || [];
    if (!p || (!stack.length && !(this.boardReplay && p.stack == null))) {
      this.setStackRail(false);
      return;
    }
    // Keep the old entries while the rail slides out; replace them only when there is something to show.
    rail.replaceChildren();
    if (this.boardReplay && p.stack == null) {
      rail.append(el('h4', 'table-stack-rail-title', '⚡ Stack'), el('div', 'table-stack-clear', 'Stack unavailable in this recording'));
      this.setStackRail(true);
      return;
    }
    rail.append(el('h4', 'table-stack-rail-title', `⚡ Stack · ${stack.length} pending`));
    const list = el('div', 'table-stack-cards');
    const choices = this.choiceIds();
    const canPick = !this.boardReplay && Boolean(this.table?.proposal);
    // BridgeCardFormatter preserves GameView's LinkedHashMap order, from SpellStack's deque: top first.
    for (const [index, s] of stack.entries()) {
      const ability = s.ability_text?.trim();
      const rules = s.rules?.length ? s.rules : [s.description].filter(text => text && text !== s.name);
      const cardData = {
        id: s.id || '',
        name: s.name || s.description || 'Stack item',
        mana_cost: s.mana_cost,
        rules: ability ? [`Ability: ${ability}`, ...rules.filter(line => line.trim() !== ability)] : rules,
      };
      const abilityName = ability ? (s.source_card || s.name || cardData.name) : null;
      const cardEl = this.card(ability ? { ...cardData, name: abilityName } : cardData,
        { choosable: Boolean(canPick && s.id && choices.has(String(s.id))), ability });
      if (s.owner || s.targets?.length) {
        const targets = (s.targets || []).map(t => t.name || t).join(', ');
        cardEl.title = [cardEl.title, s.owner ? `Owner: ${s.owner}` : '', targets ? `Targets: ${targets}` : ''].filter(Boolean).join('\n');
      }
      const item = el('section', `table-stack-entry${index === 0 ? ' is-next' : ''}`);
      item.style.setProperty('--stack-i', String(index));
      const detail = el('div', 'table-stack-detail');
      detail.append(el('strong', 'table-stack-order', index === 0 ? '✦ Next to resolve' : `${index + 1} · Then`),
        el('strong', 'table-stack-name', abilityName ? `${abilityName}'s ability` : cardData.name),
        el('span', 'table-stack-owner', s.owner ? `Owner: ${s.owner}` : 'Owner not reported'));
      detail.append(this.targetChips(s));
      item.append(cardEl, detail);
      item.addEventListener('mouseenter', () => this.lightTargets(index, true));
      item.addEventListener('mouseleave', () => this.lightTargets(index, false));
      list.append(item);
    }
    rail.append(list);
    this.setStackRail(true);
  }

  queueCombatArrows() {
    if (!this.combatOverlay || this.combatFrame != null) return;
    this.combatFrame = requestAnimationFrame(() => {
      this.combatFrame = null;
      this.drawCombatArrows();
    });
  }

  drawCombatArrows() {
    const svg = this.combatOverlay;
    const paths = svg.querySelector('g');
    paths.replaceChildren();
    if (!this.combatArrows?.length) return;
    const bounds = svg.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
    const board = svg.parentElement;
    const cards = new Map([...board.querySelectorAll('[data-permanent-id]')].map(node => [node.dataset.permanentId, node]));
    const defenders = [...board.querySelectorAll('[data-defender]')];
    for (const arrow of this.combatArrows) {
      const source = cards.get(arrow.from);
      const matches = arrow.defender ? defenders.filter(node => node.dataset.defender === arrow.defender) : [];
      const target = arrow.to ? cards.get(arrow.to) : matches.length === 1 ? matches[0] : null;
      if (!source || !target) continue;
      const path = doc.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', combatCurve(source, target, bounds));
      path.setAttribute('class', `table-combat-link table-combat-link--${arrow.kind}`);
      path.setAttribute('marker-end', `url(#table-${arrow.kind}-tip)`);
      paths.append(path);
    }
  }

  /**
   * The matchup banner (environment 24): Steve's archetype vs the opponent's as Steve was told it, with both decks'
   * themes. When the opponent wasn't disclosed, the banner says so and shows what the record knows in a tooltip.
   */
  drawMatchup(matchup) {
    // The matchup shares one strip with the turn pills (left and right), so the board starts higher.
    const home = this.topline ?? this.gameEl;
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
    const home = this.topline ?? this.gameEl;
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
    if (!table.active && !table.replay) this.turnBanner.append(el('span', 'table-turn-ended', 'Last reported position · game inactive'));
  }

  drawDecision(p, proposal) {
    this.decisionBody.replaceChildren();
    if (!p) { this.decisionBody.append(el('p', 'subtext', 'Waiting for the game…')); return; }
    this.decisionBody.append(el('p', 'table-ask', p.message || p.action_type));
    const blockers = blockerChoices(p);
    const list = el('ul', 'table-choices');
    if (blockers.length) {
      this.decisionBody.append(el('p', 'subtext', 'Choose which creatures block each attacker.'), this.drawBlockChoices(p, blockers, proposal));
    }
    for (const ch of blockers.length ? [] : p.choices || []) {
      const key = String(ch.id ?? ch.index);
      const item = el('li');
      const btn = el('button', `table-choice${this.picked.has(key) ? ' is-picked' : ''}`);
      btn.type = 'button';
      btn.disabled = !proposal;
      const label = /see screenshot/i.test(ch.description || '') ? ch.name ?? key : ch.description ?? ch.name ?? key;
      btn.textContent = `${label}${ch.action ? ` · ${ch.action}` : ch.choice_type ? ` · ${ch.choice_type}` : ''}`;
      btn.addEventListener('click', () => this.togglePick(key));
      item.append(btn);
      list.append(item);
    }
    if (!(p.choices || []).length) list.append(el('li', 'subtext', 'Nothing to do but pass.'));
    if (!blockers.length) this.decisionBody.append(list);
    if (proposal) {
      const pass = el('button', `table-choice table-choice--pass${this.picked.has('no') ? ' is-picked' : ''}`, blockers.length ? 'No blocks' : 'Pass / no');
      pass.type = 'button';
      pass.addEventListener('click', () => {
        this.picked = new Set(['no']);
        this.updatePicks();
      });
      this.decisionBody.append(pass);
    }
  }

  drawBlockChoices(p, blockers, proposal) {
    const groups = el('div', 'table-block-groups');
    for (const attacker of blockAttackers(p)) {
      const group = el('fieldset', 'table-block-group');
      group.append(el('legend', '', `${attacker.name}${attacker.menace ? ' · Menace (2+ blockers)' : ''}`));
      for (const blocker of blockers) {
        const key = `${blocker.id ?? blocker.index}:${attacker.id}`;
        const label = el('label', 'table-block-choice');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = this.picked.has(key);
        check.disabled = !proposal;
        check.addEventListener('change', () => this.toggleBlock(key));
        label.append(check, el('span', '', blocker.name || blocker.id));
        group.append(label);
      }
      groups.append(group);
    }
    const picked = [...this.picked];
    if (picked.length && picked[0] !== 'no') {
      const error = blockError(p, picked);
      if (error) groups.append(el('p', 'table-proposal-warn', error));
    }
    return groups;
  }

  toggleBlock(key) {
    const assigned = this.picked.has(key);
    const blocker = key.split(':')[0];
    this.picked = new Set([...this.picked].filter(pair => pair !== 'no' && pair.split(':')[0] !== blocker));
    if (!assigned) this.picked.add(key);
    this.updatePicks();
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
    this.updatePicks();
  }

  updatePicks() {
    this.channel?.postMessage({ type: 'picked', picked: [...this.picked], game: this.table.game?.id, decision: this.table.proposal?.n });
    this.render(this.table);
  }

  /** Your pick as a reply the server validates like any of Steve's. */
  pickReply() {
    const keys = [...this.picked];
    const p = this.table?.pending || {};
    if (!keys.length) return null;
    if (keys[0] === 'no') return { choice: 'no' };
    if (blockerChoices(p).length) return blockError(p, keys) ? null : { blockers: keys.join(',') };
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

  drawProposal(proposal) {
    this.proposal.hidden = !proposal;
    this.overrideBtn.disabled = !this.pickReply();
    if (!proposal) return;
    this.proposalBody.replaceChildren();
    if (proposal.failed) {
      const attempts = proposal.attempts ?? [];
      const invalidFormat = attempts.length > 0 && attempts.every(attempt => attempt.result === 'unparseable');
      const problem = invalidFormat ? 'Neither reply was in the required move format.' : 'Steve didn’t submit a usable move.';
      this.proposalBody.append(el('p', 'table-proposal-move', `${problem} Pick a move for him.`));
      if (attempts.at(-1)?.error) this.proposalBody.append(el('p', 'table-proposal-note', attempts.at(-1).error));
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

  drawLedger(ledger, situation) {
    // The live ledger card gave way to the Planner (Mind & Scoring, 2026-12-15), which shows the selected decision's.
    if (!this.ledger) return;
    const entries = ledger?.entries || [];
    this.ledger.hidden = !ledger;
    if (!ledger) return;
    this.ledgerBody.replaceChildren();
    if (situation) {
      const label = [`Seat revision ${situation.revision}`, situation.observation, situation.gap && 'Snapshot gap',
        situation.recall_stale && 'Recall awaiting this revision'].filter(Boolean).join(' · ');
      this.ledgerBody.append(el('p', 'subtext', label));
    }
    if (ledger.commander) {
      const draw = (parent, root) => {
        for (const entry of entries.filter(item => (item.parent ?? null) === parent)) {
          const version = entry.versions.at(-1);
          const row = el('div', `table-intent is-${entry.status}`);
          const head = el('p', 'table-plan');
          head.append(el('span', 'table-chip', entry.type),
            ` ${version.text}${version.v > 1 ? ` · v${version.v}` : ''}`);
          row.append(head);
          if (version.criteria?.length && !entry.ending) {
            const criteria = version.criteria.map(rule => rule.kind === 'life'
              ? `${rule.player === 'opponent' ? 'They are' : 'You are'} at ${rule.max != null ? `most ${rule.max}` : `least ${rule.min}`} life`
              : rule.kind === 'cast' ? `Cast ${rule.name}`
              : rule.kind === 'zone_count' ? `${rule.player === 'opponent' ? 'Their' : 'Your'} ${rule.zone} holds ${rule.max != null ? (rule.max === 0 ? 'no' : `at most ${rule.max}`) : `at least ${rule.min}`} ${rule.name ?? 'cards'}`
              : `${rule.player === 'opponent' ? 'They control' : 'Control'} ${rule.max != null ? (rule.max === 0 ? 'no' : `at most ${rule.max}`) : rule.count} ${rule.untapped ? 'untapped ' : ''}${rule.name ?? rule.type ?? rule.subtype}${rule.exclude ? ` other than ${rule.exclude}` : ''}`);
            row.append(el('p', 'subtext', criteria.join(' · ')));
          }
          // Environment 46: an advisory for Brad, never shown to Steve and never part of verification.
          for (const note of version.advisories ?? []) row.append(el('p', 'subtext table-advisory', `⚠ ${note}`));
          if (entry.ending) row.append(this.endingDetail(entry.ending));
          draw(entry.id, row);
          root.append(row);
        }
      };
      draw(null, this.ledgerBody);
      for (const f of (ledger.flags ?? []).filter(flag => !flag.resolved_at)) {
        this.ledgerBody.append(el('p', 'table-flag', `${f.plan}: ${f.name} ${f.where}`));
      }
      return;
    }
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
