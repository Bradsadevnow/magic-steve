import { readSseEvents } from './sse.js';
import { SteveSidebar } from './steve-sidebar.js';
import { BehaviorControls } from './behavior-controls.js';
import { TurnDrawer } from './turn-drawer.js';
import { Bedtime } from './bedtime.js';
import { MemoryGraph, memoryFeelings, memoryLabel } from './memory-graph.js';
import { appendMemoryEvidence, MemoryConversations } from './memory-conversations.js';
import { ConsolidationPanel } from './consolidation-panel.js';
import { SnapshotsPanel } from './memory-snapshots.js';
import { IdentityPanel } from './identity-panel.js';
import { ToolsPanel } from './tools-panel.js';
import { RickrollPlayer, toolCard } from './tool-cards.js';
import { MagicTable } from './magic-table.js';
import { SteveDock } from './steve-dock.js';
import { MagicStats } from './magic-stats.js';
import { Workshop } from './workshop.js';
import { KnowledgeControls } from './knowledge-controls.js';
import { feelingLabel } from './feelings.js';
import { applyMoodTint, chatMascot, newIds, PRESSURE_CAT_TITLES, pressureCatState } from './cockpit-charm.js';
import { burstFrom, feelingOf, fireworks, initSparkle, sendToSky, setSparkleLevel, sparkleLevel, sparkleMotion, sparkleOrigin, sparklePage } from './sparkle.js';

initSparkle();
const SPARKLE_HELP = {
  off: 'Decorative sparkle is off.',
  cozy: 'Soft stars, a cursor trail, and small bursts.',
  max: 'Brighter bursts and a thicker glitter trail.',
};
const sparkleButtons = document.querySelectorAll('[data-sparkle-level]');
function renderSparkleLevel() {
  const current = sparkleLevel();
  for (const button of sparkleButtons) {
    const active = button.dataset.sparkleLevel === current;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  document.getElementById('sparkle-level-help').textContent = SPARKLE_HELP[current];
}
for (const button of sparkleButtons) {
  button.addEventListener('click', () => {
    setSparkleLevel(button.dataset.sparkleLevel);
    renderSparkleLevel();
    if (sparkleOrigin(button)) burstFrom(button, { count: 16 });
  });
}
renderSparkleLevel();

const connDot = document.getElementById('conn-dot');
const connText = document.getElementById('conn-text');

// Chat
const chatLog = document.getElementById('chat-log');
const chatScroll = document.getElementById('chat-scroll');
const chatStatus = document.getElementById('chat-status');
const chatError = document.getElementById('chat-error');
const speakerInput = document.getElementById('speaker-input');
const chatInput = document.getElementById('chat-input');
const pttBtn = document.getElementById('ptt-btn');
const sendChatBtn = document.getElementById('send-chat-btn');
const retryChatBtn = document.getElementById('retry-chat-btn');
const saveExchange = document.getElementById('save-exchange');
const binExchange = document.getElementById('bin-exchange');
const activityLabel = document.getElementById('activity-label');
let activityBusy = false;
let clearBusy = false;
const thinkingEffort = document.getElementById('thinking-effort');
const thinkingLevelNote = document.getElementById('thinking-level-note');
const thinkingPanel = document.getElementById('thinking-panel');
const thinkingSummary = document.getElementById('thinking-summary');
const thinkingText = document.getElementById('thinking-text');
const chatLive = document.getElementById('chat-live');
const liveUserBubble = document.getElementById('live-user-bubble');
const liveUser = document.getElementById('live-user');
const liveUserLabel = document.getElementById('live-user-label');
const liveLabel = document.getElementById('live-label');
const liveDialogue = document.getElementById('live-dialogue');

// Settings
const liveModelStatus = document.getElementById('live-model-status');
const lastReplyModel = document.getElementById('last-reply-model');
const memoryPreferences = document.getElementById('memory-preferences');
const memorySettingsStatus = document.getElementById('memory-settings-status');
const llmThreshold = document.getElementById('llm-threshold');
const toggleAutoSleep = document.getElementById('toggle-autosleep');
const saveMemoryBtn = document.getElementById('save-memory-settings');
const memorySettingsDraft = new Map();
let memorySettingsSaving = false;

// Memory and identity
const tokenPressure = document.getElementById('token-pressure');
const pressureMeter = document.getElementById('pressure-meter');
const pressureDetail = document.getElementById('pressure-detail');
const pressureFill = document.getElementById('pressure-fill');
const pressureCat = document.getElementById('pressure-cat');
// The sleepy cat points you to "Tuck him in" instead of pressing it, so bedtime only ever starts from its own button.
pressureCat?.addEventListener('click', () => {
  const tuck = document.getElementById('bedtime-tuck');
  const lock = document.getElementById('bedtime-lock');
  if (pressureCat.dataset.state === 'asleep' && tuck && lock && !lock.hidden) {
    tuck.focus();
    sparkleMotion(tuck, 'sparkle-catch');
    burstFrom(tuck, { count: 10, speed: 70, size: 3, colors: ['#cbb8ff', '#ffe9a8', '#fff3ff'] });
  } else {
    sparkleMotion(pressureCat, 'is-purring');
  }
});
const proposalCount = document.getElementById('proposal-count');
const navProposalBadge = document.getElementById('nav-proposal-badge');
const proposalsList = document.getElementById('proposals-list');
const factsCount = document.getElementById('facts-count');
const identityDossier = document.getElementById('identity-dossier');
const identityAnchors = document.getElementById('identity-anchors');
const identityEvidence = document.getElementById('identity-evidence');
const memoryFilters = document.getElementById('memory-filters');
const memoryStatus = document.getElementById('memory-status');
const libraryFilter = Object.fromEntries(['search', 'date', 'reaction', 'activity', 'about', 'kind'].map(key => [key, document.getElementById(`memory-${key}`)]));
let library = [];
let libraryRequest = 0;
let recallWindow;
let memoryLinks = { links: [], merges: [], replaced: [], dreams: [], retired: [], findingLinks: false, linkPass: null };

let ws = null;
let currentState = null;
let currentBrain = null;
let chatInFlight = false;
let failedChat = null;
let preferencesBusy = false;
let thinkingDraft = '';
let thinkingIsSummary = false;
let recentReasoning = null;
let dialogueDraft = '';
let previewFrame = null;

function syncChatAvailability() {
  // Bedtime: chat waits while Steve is due for bed or asleep.
  sendChatBtn.disabled = chatInFlight || preferencesBusy || activityBusy || clearBusy || bedtime.locked;
  retryChatBtn.disabled = sendChatBtn.disabled;
  retryChatBtn.hidden = failedChat === null;
  saveExchange.disabled = binExchange.disabled = sendChatBtn.disabled || !currentBrain?.stmTurns?.length || Boolean(currentBrain.sleepRunning);
  chatInput.disabled = chatInFlight || bedtime.locked;
  thinkingEffort.disabled = chatInFlight || preferencesBusy || !currentBrain?.llm;
}

function flushPreview() {
  const atBottom = isChatAtBottom();
  if (previewFrame !== null) cancelAnimationFrame(previewFrame);
  previewFrame = null;
  liveDialogue.textContent = dialogueDraft;
  thinkingText.textContent = thinkingDraft;
  thinkingText.scrollTop = thinkingText.scrollHeight;
  if (atBottom) scrollToLatest();
}

function isChatAtBottom() {
  return chatScroll.scrollHeight - chatScroll.clientHeight - chatScroll.scrollTop < 36;
}

function scrollToLatest() {
  chatScroll.scrollTop = chatScroll.scrollHeight;
}

function schedulePreview() {
  if (previewFrame === null) previewFrame = requestAnimationFrame(flushPreview);
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}


const workspace = document.getElementById('workspace');
const conversation = document.getElementById('conversation');
const memoryPanel = document.getElementById('memory-panel');
const nerdstatsPanel = document.getElementById('nerdstats-panel');
const tablePanel = document.getElementById('table-panel');
// Steve's column beside every tab: Chat, Table talk and Talk it through (steve-dock.js).
const steveDock = new SteveDock(document);
const magicStats = new MagicStats(document);
const magicTable = new MagicTable(document, {
  onLive: running => steveDock.live(running),
  onTalk: open => steveDock.talk(open),
  onTableLine: () => steveDock.notify('table'),
  onWorkshop: async (id, version) => { showView('workshop'); await workshop.open(id, version); },
});
const workshopPanel = document.getElementById('workshop-panel');
const workshopMemorySubview = document.getElementById('workshop-memory-subview');
const memoryScopeBar = document.getElementById('memory-scope-bar');
const memoryScopeTitle = document.getElementById('memory-scope-title');
const memoryScopeNote = document.getElementById('memory-scope-note');
const memoryScopeBranch = document.getElementById('memory-scope-branch');
const memoryScopeBranchAdd = document.getElementById('memory-scope-branch-add');
const memoryScopeRevision = document.getElementById('memory-scope-revision');
const memoryScopeTrain = document.getElementById('memory-scope-train');
let memoryScope = { deckId: null, branch: 'main', revision: null, deckName: '', workshopId: null };
const workshop = workshopPanel ? new Workshop(document, {
  onDeal: table => { showView('table'); magicTable.render(table); magicTable.setScreen('game'); },
  onMemoryScope: scope => void setMemoryScope(scope),
  getBranch: () => memoryScope.branch || 'main',
  onTrained: data => {
    void loadMemoryScopeMeta();
    memoryConversations.load(data?.archived?.exchangeId);
    reloadMemory();
  },
}) : null;
const knowledgePanel = document.getElementById('knowledge-panel');
const knowledgeControls = new KnowledgeControls(document);
const memoryDreamsPanel = document.getElementById('memory-dreams-panel');
const behavior = new BehaviorControls(document);
// Every five reviewed conversations Steve gets sleepy; chat locks until he's tucked in and wakes up.
const bedtime = new Bedtime(document, { onLockChange: () => syncChatAvailability() });
const rickroll = new RickrollPlayer(document);
const tools = new ToolsPanel(document, {
  onUpdate: state => {
    if (currentBrain) renderChat(currentBrain.stmTurns || []);
    rickroll.check(state?.receipts);
  },
});
tools.setVisible(true);
const turnCueCounts = new Map();
const turnDrawer = new TurnDrawer(document, {
  // The Chat sidebar draws each turn with NerdStats' own renderer, so you never have to leave Chat to see it.
  renderStory: (container, data, options) => behavior.renderStory(container, data, options),
  onChange: () => {
    for (const button of chatLog.querySelectorAll('[data-turn-id]')) {
      button.setAttribute('aria-expanded', String(button.dataset.turnId === turnDrawer.shown?.id));
    }
  },
  onCount: updateChatCueCount,
  restoreFocus: opener => {
    const button = [...chatLog.querySelectorAll('[data-turn-id]')].find(button => button.dataset.turnId === opener?.dataset.turnId);
    (button || chatInput).focus({ preventScroll: true });
  },
});
const memoryGraph = new MemoryGraph(document, {
  renderDetails: renderMemoryDetails,
  reload: () => reloadMemory(),
});
// A review can start a consolidation run on its own, so the Consolidation card checks in after each one.
const memoryConversations = new MemoryConversations(document, {
  activityLabel: memoryActivityLabel,
  onDecision: (brain, { admittedFact, replayed } = {}, origin) => {
    renderBrain(brain);
    consolidation.load();
    if (!replayed) void celebrateMemoryApproval(admittedFact?.id, origin);
  },
});
// A finished run leaves suggestions in conversations, links on the map, and maybe a new identity proposal.
const consolidation = new ConsolidationPanel(document, {
  onFinished: () => {
    // A finished run gets a shower of stars over the map, or over the consolidation card.
    const sky = document.getElementById('memory-sky');
    fireworks(sky && !sky.closest('[hidden]') ? sky : document.querySelector('.consolidate-card') || document.body);
    memoryConversations.load();
    snapshots.load();
  },
  onIdentityReviewed: brain => { if (brain) renderBrain(brain); identity.load(); },
  // The Identity tab shows a badge while an identity update waits for review.
  onState: state => { navIdentityBadge.hidden = !state.pendingIdentity; },
});
const identity = new IdentityPanel(document);
const identityPanel = document.getElementById('identity-panel');
const navIdentityBadge = document.getElementById('nav-identity-badge');
consolidation.load(); // Light the Identity badge on startup if an update is waiting.
// A restore swaps out everything Steve remembers, so every memory view reloads.
const snapshots = new SnapshotsPanel(document, {
  onRestored: brain => {
    if (brain) renderBrain(brain);
    if (memoryScope.deckId) void loadMemoryScopeMeta();
    reloadMemory();
    memoryConversations.load();
    consolidation.load();
  },
});
// Cards that fold down to their heading. The choice is remembered.
const collapseKey = id => `steve.collapsed.${id}`;
function setCollapsed(id, collapsed) {
  const card = document.getElementById(id);
  const button = document.querySelector(`[data-collapse="${id}"]`);
  if (!card || !button) return;
  card.dataset.collapsed = String(collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.title = collapsed ? 'Expand' : 'Collapse';
  try { localStorage.setItem(collapseKey(id), collapsed ? '1' : '0'); } catch {}
}
for (const button of document.querySelectorAll('[data-collapse]')) {
  const id = button.dataset.collapse;
  let saved = null;
  try { saved = localStorage.getItem(collapseKey(id)); } catch {}
  setCollapsed(id, saved === '1');
  button.addEventListener('click', () => setCollapsed(id, document.getElementById(id).dataset.collapsed !== 'true'));
}
const expandCard = id => setCollapsed(id, false);

const steveSidebar = new SteveSidebar(document, (id, number, opener) => turnDrawer.show({ id, number }, opener));
const settingsPanel = document.getElementById('settings-panel');
const viewButtons = document.querySelectorAll('.view-btn');
const memorySubviewButtons = document.querySelectorAll('[data-memory-subview]');
let memorySubview = 'memory';

function applyMemorySubview() {
  if (memoryScope.deckId) {
    const inWorkshopMemory = workspace.dataset.view === 'workshop';
    if (inWorkshopMemory && workshopMemorySubview && memoryPanel.parentElement !== workshopMemorySubview) {
      workshopMemorySubview.append(memoryPanel);
    }
    memoryPanel.hidden = !inWorkshopMemory;
    identityPanel.hidden = true;
    identity.setVisible(false);
    consolidation.setVisible(false);
    snapshots.setVisible(inWorkshopMemory);
    memoryConversations.setVisible(inWorkshopMemory);
    memoryGraph.setVisible(inWorkshopMemory);
    if (inWorkshopMemory) reloadMemory();
    return;
  }
  if (memoryDreamsPanel && identityPanel && memoryPanel.parentElement !== memoryDreamsPanel) {
    memoryDreamsPanel.insertBefore(memoryPanel, identityPanel);
  }
  const inMemory = workspace.dataset.view === 'memory-dreams';
  memoryPanel.hidden = !inMemory || memorySubview !== 'memory';
  identityPanel.hidden = !inMemory || memorySubview !== 'identity';
  for (const btn of memorySubviewButtons) {
    const active = btn.dataset.memorySubview === memorySubview;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  identity.setVisible(inMemory && memorySubview === 'identity');
  memoryConversations.setVisible(inMemory && memorySubview === 'memory');
  consolidation.setVisible(inMemory && (memorySubview === 'memory' || memorySubview === 'identity'));
  snapshots.setVisible(inMemory && memorySubview === 'memory');
  memoryGraph.setVisible(inMemory && memorySubview === 'memory');
  if (inMemory && memorySubview === 'memory') reloadMemory();
}

async function loadMemoryScopeMeta() {
  if (!memoryScope.deckId || !memoryScopeBranch || !memoryScopeRevision) return;
  try {
    const qs = new URLSearchParams({ branch: memoryScope.branch || 'main' });
    const res = await fetch(`/api/commander/memory/${encodeURIComponent(memoryScope.deckId)}?${qs}`);
    const data = await res.json();
    if (!res.ok || !data.ok) return;
    const branches = data.branches?.length ? data.branches : [{ branch: 'main', current_revision: 0 }];
    if (!branches.some(b => b.branch === memoryScope.branch)) {
      branches.push({ branch: memoryScope.branch, current_revision: 0 });
    }
    memoryScopeBranch.replaceChildren();
    for (const b of branches) {
      const opt = document.createElement('option');
      opt.value = b.branch;
      opt.textContent = b.parent_branch ? `${b.branch} (from ${b.parent_branch}@r${b.parent_revision}) · r${b.current_revision}` : `${b.branch} · r${b.current_revision}`;
      memoryScopeBranch.append(opt);
    }
    memoryScopeBranch.value = memoryScope.branch;
    const activeBranch = branches.find(b => b.branch === memoryScope.branch) || branches[0];
    const maxRev = Number(activeBranch?.current_revision || 0);
    memoryScopeRevision.replaceChildren();
    const liveOpt = document.createElement('option');
    liveOpt.value = '';
    liveOpt.textContent = `Live (r${maxRev})`;
    memoryScopeRevision.append(liveOpt);
    for (let r = maxRev; r >= 1; r--) {
      const opt = document.createElement('option');
      opt.value = String(r);
      opt.textContent = `Pinned r${r}`;
      memoryScopeRevision.append(opt);
    }
    memoryScopeRevision.value = memoryScope.revision == null ? '' : String(memoryScope.revision);
    if (memoryScopeNote) {
      memoryScopeNote.textContent = memoryScope.revision != null
        ? `Viewing immutable snapshot ${memoryScope.branch}@r${memoryScope.revision} (read-only)`
        : `Scoped to ${memoryScope.deckId} · branch ${memoryScope.branch} (r${maxRev})`;
    }
  } catch { /* ignore */ }
}

async function setMemoryScope(next) {
  memoryScope = next?.deckId
    ? { deckId: next.deckId, branch: next.branch || 'main', revision: next.revision ?? null, deckName: next.deckName || '', workshopId: next.workshopId || null }
    : { deckId: null, branch: 'main', revision: null, deckName: '', workshopId: null };
  if (memoryScopeBar) memoryScopeBar.hidden = !memoryScope.deckId;
  if (memoryScopeTitle && memoryScope.deckId) memoryScopeTitle.textContent = `${memoryScope.deckName || memoryScope.deckId} · Deck Memory`;
  if (memoryScopeTrain) memoryScopeTrain.hidden = !memoryScope.workshopId;
  memoryGraph.scope = { deckId: memoryScope.deckId, branch: memoryScope.branch };
  memoryConversations.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
  snapshots.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
  applyMemorySubview();
  if (memoryScope.deckId) await loadMemoryScopeMeta();
}

memoryScopeBranch?.addEventListener('change', async () => {
  memoryScope.branch = memoryScopeBranch.value || 'main';
  memoryScope.revision = null;
  memoryGraph.scope = { deckId: memoryScope.deckId, branch: memoryScope.branch };
  memoryConversations.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
  snapshots.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
  await loadMemoryScopeMeta();
  reloadMemory();
  memoryConversations.load();
  snapshots.load();
});

memoryScopeRevision?.addEventListener('change', () => {
  memoryScope.revision = memoryScopeRevision.value === '' ? null : Number(memoryScopeRevision.value);
  if (memoryScopeNote) {
    memoryScopeNote.textContent = memoryScope.revision != null
      ? `Viewing immutable snapshot ${memoryScope.branch}@r${memoryScope.revision} (read-only)`
      : `Scoped to ${memoryScope.deckId} · branch ${memoryScope.branch}`;
  }
  reloadMemory();
});

memoryScopeBranchAdd?.addEventListener('click', async () => {
  if (!memoryScope.deckId) return;
  const name = window.prompt('New memory branch name (forks from current revision):');
  if (!name || !name.trim()) return;
  try {
    const res = await fetch(`/api/commander/memory/${encodeURIComponent(memoryScope.deckId)}/branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newBranch: name.trim(), fromBranch: memoryScope.branch, fromRevision: memoryScope.revision }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not create branch.');
    memoryScope.branch = data.branch.branch;
    memoryScope.revision = null;
    memoryGraph.scope = { deckId: memoryScope.deckId, branch: memoryScope.branch };
    memoryConversations.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
    snapshots.setScope({ deckId: memoryScope.deckId, branch: memoryScope.branch });
    await loadMemoryScopeMeta();
    reloadMemory();
    memoryConversations.load();
    snapshots.load();
  } catch (err) {
    memoryStatus.textContent = err.message;
  }
});

memoryScopeTrain?.addEventListener('click', async () => {
  if (!memoryScope.workshopId) return;
  memoryScopeTrain.disabled = true;
  try {
    const res = await fetch(`/api/workshop/${encodeURIComponent(memoryScope.workshopId)}/train`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch: memoryScope.branch || 'main' }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not train from Brew.');
    await loadMemoryScopeMeta();
    memoryConversations.load(data.archived?.exchangeId);
    reloadMemory();
    if (memoryScopeNote) {
      memoryScopeNote.textContent = data.replayed
        ? 'Brew conversation already extracted (idempotent replay).'
        : 'Extracted Brew conversation — review proposals below!';
    }
  } catch (err) {
    if (memoryScopeNote) memoryScopeNote.textContent = err.message;
  } finally {
    memoryScopeTrain.disabled = false;
  }
});

for (const btn of memorySubviewButtons) {
  btn.addEventListener('click', () => {
    const changed = memorySubview !== btn.dataset.memorySubview;
    memorySubview = btn.dataset.memorySubview;
    applyMemorySubview();
    if (changed) sparklePage(workspace);
  });
}

function showView(requestedView) {
  const previousView = workspace.dataset.view;
  const previousMemorySubview = memorySubview;
  let view = requestedView;
  if (view === 'memory' || view === 'identity') {
    memorySubview = view;
    view = 'memory-dreams';
  } else if (view === 'behavior') {
    view = 'nerdstats';
  } else if (view === 'tools' || view === 'chat') {
    // Chat lives in Steve's dock now, beside every tab.
    steveDock.setChannel('chat', { focus: true });
    return;
  }
  const atBottom = isChatAtBottom();
  workspace.dataset.view = view;
  memoryDreamsPanel.hidden = view !== 'memory-dreams';
  nerdstatsPanel.hidden = view !== 'nerdstats';
  if (tablePanel) tablePanel.hidden = view !== 'table';
  if (knowledgePanel) knowledgePanel.hidden = view !== 'knowledge';
  if (workshopPanel) workshopPanel.hidden = view !== 'workshop';
  if (view !== 'workshop' && memoryScope.deckId) {
    void setMemoryScope(null);
  }
  if (view === 'workshop') {
    steveDock.setChannel('workshop');
    steveDock.setFolded(window.matchMedia('(max-width: 760px)').matches);
    void workshop?.refresh();
  } else if (view === 'table') {
    if (steveDock.channel !== 'talk') steveDock.setChannel('table');
  } else {
    steveDock.setChannel('chat');
  }
  if (view === 'knowledge') void knowledgeControls.refresh?.();
  behavior.setVisible(view === 'nerdstats');
  if (view === 'nerdstats') void magicStats.load();
  tools.setVisible(true);
  settingsPanel.hidden = view !== 'settings';
  applyMemorySubview();
  for (const button of viewButtons) {
    const active = button.dataset.view === view;
    // The page sweep and button click already supply the stars.
    if (active && !button.classList.contains('active') && sparkleOrigin(button)) {
      button.classList.add('just-picked');
      button.addEventListener('animationend', () => button.classList.remove('just-picked'), { once: true });
    }
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  if (atBottom) scrollToLatest();
  if (previousView !== view || (view === 'memory-dreams' && previousMemorySubview !== memorySubview)) sparklePage(workspace);
}

memoryFilters.addEventListener('input', () => renderMemoryLibrary());
memoryFilters.addEventListener('submit', event => event.preventDefault());
proposalCount.addEventListener('click', event => {
  event.preventDefault();
  // Suggestions from conversations are reviewed in that conversation; anything else waits in the box below.
  if (currentBrain?.proposals?.some(p => p.extraction_id)) {
    expandCard('memory-conversations');
    return memoryConversations.openNextReview();
  }
  const review = document.getElementById('memory-proposals');
  review.open = true;
  review.querySelector('summary').focus();
});

for (const button of viewButtons) {
  button.addEventListener('click', () => showView(button.dataset.view));
}
for (const button of document.querySelectorAll('[data-open-chat]')) {
  button.addEventListener('click', () => steveDock.setChannel('chat', { focus: true }));
}

function renderState(state) {
  currentState = state;
}

function replyDetailsLabel(reaction, count, effort) {
  const label = reaction ? feelingLabel(reaction) : 'Turn details';
  return [label, count ? `${count} ${count === 1 ? 'gesture' : 'gestures'}` : null,
    effort && effort !== 'none' ? 'Thinking' : null].filter(Boolean).join(' · ');
}

function updateChatCueCount(id, count) {
  if (!id || !Number.isInteger(count) || !currentBrain?.stmTurns?.some(turn => turn.trace_id === id)) return;
  turnCueCounts.set(id, count);
  const button = [...chatLog.querySelectorAll('[data-turn-id]')].find(button => button.dataset.turnId === id);
  if (button) button.firstChild.textContent = replyDetailsLabel(button.dataset.reaction, count, button.dataset.effort);
}

/** The Chat heading carries the name Steve gave this conversation. */
function renderChatTitle(name) {
  const heading = document.getElementById('chat-title');
  if (!heading) return;
  heading.textContent = 'Chat';
  if (!name) return;
  const chip = document.createElement('span');
  chip.className = 'chat-name';
  chip.textContent = name;
  chip.title = 'Steve named this conversation. The name and his feeling pick his stage music.';
  heading.append(chip);
}

/** A deck or match card in the chat was clicked: fill the Table's setup and show it. Dealing stays Brad's. */
function setUpFromChat(pick) {
  if (magicTable.table?.active) { showView('table'); return; }
  showView('table');
  magicTable.applySuggestion(pick);
}

let lastAssistantId = null;
function renderChat(turns = []) {
  renderChatTitle(currentBrain?.conversationTitle);
  // A new reply from Steve lights the Chat dot when you're on another channel or folded.
  const newest = turns.findLast(turn => turn.role === 'assistant')?.id ?? null;
  if (newest !== null && lastAssistantId !== null && newest !== lastAssistantId) steveDock.notify('chat');
  lastAssistantId = newest ?? lastAssistantId;
  const atBottom = isChatAtBottom();
  const focusedTurnId = document.activeElement?.dataset.turnId;
  const hasTurns = turns.some(turn => !(turn.role === 'system'
    && ['conversation_starters', 'premise_deck'].includes(turn.activity_id || turn.activity?.activity_id)));
  // Steve is already peeking into the empty chat: leave him be, so his peek-in doesn't replay on every update.
  if (!hasTurns && emptyMascot && chatLog.firstChild === emptyMascot && chatLog.children.length === 1) return;
  chatLog.innerHTML = '';
  const traceIds = new Set(turns.map(turn => turn.trace_id));
  for (const id of turnCueCounts.keys()) {
    if (!traceIds.has(id)) turnCueCounts.delete(id);
  }
  const visibleTurns = turns.filter(turn => !(turn.role === 'system'
    && ['conversation_starters', 'premise_deck'].includes(turn.activity_id || turn.activity?.activity_id)));
  if (!visibleTurns.length) {
    // Keep the same peeking Steve across brain updates so his peek-in plays once instead of on every update.
    emptyMascot = chatMascot(document);
    chatLog.appendChild(emptyMascot);
    return;
  }

  for (const t of visibleTurns) {
    const bubble = document.createElement('article');
    const isEvent = t.role === 'system';
    bubble.className = `chat-bubble ${isEvent ? 'event' : t.role === 'assistant' ? 'assistant' : 'user'}`;

    const head = document.createElement('div');
    head.className = 'chat-head';
    const who = document.createElement('strong');
    const activityName = t.activity?.label || 'Activity unknown';
    who.textContent = isEvent ? activityName : t.role === 'assistant' ? 'Steve' : 'You';
    who.title = activityName;
    const ts = document.createElement('time');
    if (t.created_at) ts.dateTime = t.created_at;
    ts.textContent = t.created_at ? new Date(t.created_at).toLocaleTimeString() : '';
    head.append(who, ts);

    const body = document.createElement('div');
    body.className = 'chat-body';
    body.textContent = String(t.content || '');

    bubble.append(head, body);
    const turnReceipts = t.role === 'assistant' && t.trace_number != null ? tools.receiptsForTurn(t.trace_number) : [];
    for (const r of turnReceipts) {
      bubble.append(toolCard(document, r, { onReplay: from => rickroll.play(from), onSetup: pick => setUpFromChat(pick) }));
    }
    let inspect;
    if (t.role === 'assistant' && t.trace_id) {
      inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.className = 'turn-link chat-turn-link';
      inspect.dataset.turnId = t.trace_id;
      inspect.dataset.reaction = t.trace_reaction || '';
      inspect.dataset.effort = t.trace_thinking_effort || '';
      if (t.trace_reaction) inspect.dataset.feeling = feelingOf(t.trace_reaction);
      inspect.setAttribute('aria-controls', 'turn-drawer');
      inspect.setAttribute('aria-expanded', String(turnDrawer.shown?.id === t.trace_id));
      inspect.setAttribute('aria-description', `Show details for turn ${t.trace_number}`);
      const label = document.createElement('span');
      label.textContent = replyDetailsLabel(t.trace_reaction, turnCueCounts.get(t.trace_id), t.trace_thinking_effort);
      const arrow = document.createElement('span');
      arrow.textContent = '›';
      arrow.setAttribute('aria-hidden', 'true');
      inspect.append(label, arrow);
      inspect.addEventListener('click', () => {
        if (turnDrawer.shown?.id === t.trace_id) turnDrawer.close();
        else void turnDrawer.show({ id: t.trace_id, number: t.trace_number }, inspect);
      });
      bubble.append(inspect);
    }
    chatLog.appendChild(bubble);
    if (inspect && t.trace_id === focusedTurnId) inspect.focus({ preventScroll: true });
  }
  if (atBottom) scrollToLatest();
}

let emptyMascot = null;

// A new memory proposal from chat sends a star from his latest words to the Memory tab.
let seenProposals = null;
function flyNewMemories(items) {
  const ids = items.map(item => item.id);
  const fresh = newIds(seenProposals, ids);
  seenProposals = new Set(ids);
  if (!fresh.length) return;
  const words = !chatLive.hidden ? liveDialogue : [...chatLog.querySelectorAll('.chat-bubble.assistant')].at(-1);
  fresh.slice(0, 3).forEach((id, index) => setTimeout(() => sendToSky(sparkleOrigin(words || chatInput)), index * 260));
}

function renderProposals(items = []) {
  proposalCount.textContent = `${items.length} pending`;
  const summaryCount = document.getElementById('proposal-summary-count');
  if (summaryCount) summaryCount.textContent = String(items.length);
  if (navProposalBadge) {
    navProposalBadge.hidden = items.length === 0;
    navProposalBadge.textContent = String(items.length);
    navProposalBadge.title = `${items.length} pending memory proposal${items.length === 1 ? '' : 's'}`;
  }
  proposalsList.innerHTML = '';
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty cute-empty';
    empty.textContent = 'All caught up. No memories waiting for you.';
    proposalsList.appendChild(empty);
    return;
  }

  for (const p of items) {
    const row = document.createElement('div');
    row.className = 'item-row memory-item proposal-item';

    const top = document.createElement('div');
    top.className = 'item-top';
    const key = document.createElement('span');
    key.className = 'memory-key-badge memory-key-badge--pink';
    key.textContent = p.proposed_key;
    const prov = document.createElement('span');
    prov.className = 'memory-meta-tag';
    prov.textContent = `${p.category} · ${p.provenance}`;
    top.append(key, prov);

    const fact = document.createElement('div');
    fact.className = 'memory-item-body';
    fact.textContent = p.fact;

    const actions = document.createElement('div');
    actions.className = 'row memory-item-actions';
    const approveBtn = document.createElement('button');
    approveBtn.className = 'btn sm primary';
    approveBtn.dataset.sparkleClick = 'custom';
    approveBtn.textContent = 'Approve';
    approveBtn.addEventListener('click', () => reviewProposal(p.id, 'approved', sparkleOrigin(approveBtn)));

    const rejectBtn = document.createElement('button');
    rejectBtn.className = 'btn sm quiet';
    rejectBtn.textContent = 'Reject';
    rejectBtn.addEventListener('click', () => reviewProposal(p.id, 'rejected'));

    if (p.extraction_id) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn sm quiet';
      open.textContent = `Open conversation #${p.extraction_id}`;
      open.addEventListener('click', () => { expandCard('memory-conversations'); memoryConversations.open(p.extraction_id); });
      actions.append(open);
    } else {
      actions.append(approveBtn, rejectBtn);
    }
    row.append(top, fact);
    if (p.rationale) {
      const rat = document.createElement('div');
      rat.className = 'memory-rationale';
      rat.textContent = `Why: ${p.rationale}`;
      row.append(rat);
    }
    const lineage = document.createElement('p');
    lineage.className = 'subtext memory-record-meta';
    lineage.textContent = memoryLineage(p, true);
    row.append(lineage);
    row.append(actions);
    proposalsList.appendChild(row);
  }
}

function memoryLineage(row, includeTurns = false) {
  const ids = Array.isArray(row.source_turn_ids) ? row.source_turn_ids : JSON.parse(row.source_turn_ids || '[]');
  const scope = {
    turns: 'Cited turns', consolidation_batch: 'Whole consolidation batch',
    cumulative_consolidation: 'Consolidation history', mixed_sources: 'Mixed source records',
    operator: 'Operator entry', legacy_unknown: 'Source unavailable',
  }[row.source_scope];
  const activities = [...new Set((row.activity_refs || []).map(ref => memoryActivityLabel(ref.activity_id)))];
  return [scope, ids.length ? `${ids.length} source message${ids.length === 1 ? '' : 's'}` : '', ...activities,
    includeTurns && ids.length ? `Message IDs ${ids.join(', ')}` : ''].filter(Boolean).join(' · ') || 'Source unavailable';
}

async function reloadMemory() {
  const version = ++libraryRequest;
  try {
    const url = memoryScope.deckId
      ? `/api/memory/library?${new URLSearchParams({
          deckId: memoryScope.deckId,
          branch: memoryScope.branch || 'main',
          ...(memoryScope.revision != null ? { revision: String(memoryScope.revision) } : {}),
        })}`
      : '/api/memory/library';
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not open the memory library.');
    if (version !== libraryRequest) return;
    library = data.memories;
    if (memoryScope.deckId && Array.isArray(data.proposals)) renderProposals(data.proposals);
    recallWindow = data.recallWindow;
    memoryLinks = { links: data.links || [], merges: data.merges || [], replaced: data.replaced || [], dreams: data.dreams || [], retired: data.retired || [], findingLinks: Boolean(data.findingLinks), linkPass: data.linkPass || null };
    const aboutSteve = library.filter(item => item.about === 'steve').length;
    factsCount.textContent = `${library.length - aboutSteve} about you · ${aboutSteve} about Steve`;
    for (const [key, options] of [
      ['reaction', [...new Set(library.flatMap(item => memoryFeelings(item).feelings))].sort().map(id => [id, memoryLabel(id)])],
      ['activity', [...new Set(library.flatMap(item => item.activity_refs.map(ref => ref.activity_id)))].sort().map(id => [id, memoryActivityLabel(id)])],
    ]) {
      const control = libraryFilter[key];
      const selected = control.value;
      control.innerHTML = '';
      for (const [id, label] of [['', 'All'], ...options]) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = label;
        control.append(option);
      }
      control.value = options.some(([id]) => id === selected) ? selected : '';
    }
    renderMemoryLibrary();
  } catch (error) {
    if (version === libraryRequest) memoryStatus.textContent = error.message;
  }
}

function memoryActivityLabel(id) {
  return currentBrain?.activities?.find(activity => activity.id === id)?.label || memoryLabel(id);
}

function renderMemoryLibrary() {
  const filters = Object.fromEntries(Object.entries(libraryFilter).map(([key, field]) => [key, field.value]));
  const words = filters.search.toLowerCase().trim().split(/\s+/u);
  const items = library.filter(item => {
    const searchable = [item.fact, item.key.replaceAll('_', ' '), item.category, ...item.keywords].join(' ').toLowerCase();
    return words.every(word => searchable.includes(word))
      && (!filters.date || new Date(item.date).toLocaleDateString('sv-SE') === filters.date)
      && (!filters.reaction || memoryFeelings(item).feelings.includes(filters.reaction))
      && (!filters.activity || item.activity_refs.some(ref => ref.activity_id === filters.activity))
      && (!filters.about || item.about === filters.about)
      && (!filters.kind || item.kind === filters.kind);
  });
  memoryGraph.setLibrary({ items, all: library, recallWindow, ...memoryLinks });
}

function memoryInspectorText(parent, tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  parent.append(el);
}

// The detail half of a memory's popup on the map: where it came from and how it's been used.
function renderMemoryDetails(inspector, memory, windowSize) {
  memoryInspectorText(inspector, 'p', `${memoryLabel(memory.kind)} · ${new Date(memory.date).toLocaleDateString()} · ${memoryLabel(memory.provenance)}`, 'subtext');
  memoryInspectorText(inspector, 'p', memoryLineage(memory), 'subtext');
  if (!memory.recallEligible) memoryInspectorText(inspector, 'p', 'Source exchange unavailable for recall.', 'subtext');
  const { feelings, fromMood } = memoryFeelings(memory);
  if (feelings.length) memoryInspectorText(inspector, 'p', `${fromMood ? 'Mood when saved' : 'Reactions'} · ${feelings.map(memoryLabel).join(', ')}`, 'subtext');
  if (memory.keywords.length) memoryInspectorText(inspector, 'p', `Search keywords · ${memory.keywords.join(', ')}`, 'subtext');
  appendMemoryEvidence(document, inspector, memory.evidence || [], memoryActivityLabel);

  if (memory.sources.length) {
    memoryInspectorText(inspector, 'h4', 'Source turns');
    for (const turn of memory.sources) addMemoryTurn(inspector, turn, 'source');
  }
  const recalls = memory.recallHistory || [];
  if (windowSize) memoryInspectorText(inspector, 'h4', `Recall · ${recalls.length} in the last ${windowSize} turns`);
  for (const turn of recalls) addMemoryTurn(inspector, turn, 'recall');

  const actions = document.createElement('div');
  actions.className = 'row memory-inspector-actions';
  const retire = document.createElement('button');
  retire.className = 'btn sm quiet';
  retire.textContent = 'Retire';
  retire.addEventListener('click', () => supersedeFact(memory.id));
  actions.append(retire);
  inspector.append(actions);
}

function addMemoryTurn(inspector, turn, kind) {
  const open = document.createElement('button');
  open.className = 'memory-inspector-link';
  open.dataset.edge = kind;
  open.textContent = `Turn #${turn.number}`;
  if (kind === 'recall') {
    const details = [
      turn.bucket && `${memoryLabel(turn.bucket)} match`,
      turn.matches ? `${turn.matches} shared word${turn.matches === 1 ? '' : 's'}` : '',
      turn.keywordMatches ? `${turn.keywordMatches} keyword match${turn.keywordMatches === 1 ? '' : 'es'}` : '',
      Number.isFinite(turn.similarity) ? `Similarity ${turn.similarity.toFixed(2)}` : '',
    ].filter(Boolean);
    if (details.length) memoryInspectorText(open, 'span', details.join(' · '), 'subtext');
  }
  open.addEventListener('click', () => behavior.openDetail(turn.id));
  inspector.append(open);
}

function renderIdentityDossier(markdown = '') {
  if (!identityDossier) return;
  identityDossier.innerHTML = '';
  const raw = String(markdown || '').trim();
  if (!raw || raw.endsWith('- No sleep-cycle notes yet.')) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty cute-empty';
    empty.textContent = 'No learned notes yet. He’s still figuring himself out.';
    identityDossier.appendChild(empty);
    return;
  }

  const sections = [];
  let current = { heading: 'Notes', lines: [] };
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      if (current.lines.length) sections.push(current);
      current = { heading: headingMatch[1], lines: [] };
    } else {
      current.lines.push(trimmed.replace(/^[-*]\s+/, ''));
    }
  }
  if (current.lines.length) sections.push(current);

  for (const sec of sections) {
    const card = document.createElement('div');
    card.className = 'identity-section';
    const h = document.createElement('div');
    h.className = 'identity-section-title';
    h.textContent = sec.heading;
    card.appendChild(h);
    for (const item of sec.lines) {
      const p = document.createElement('div');
      p.className = 'identity-line';
      p.textContent = item;
      card.appendChild(p);
    }
    identityDossier.appendChild(card);
  }
}

function renderActivity(brain) {
  const activity = brain.conversationActivity || brain.activity;
  if (!activity) return;
  activityLabel.hidden = ['open_conversation', 'conversation_starters', 'premise_deck'].includes(activity.activity_id);
  activityLabel.textContent = activity.label;
  activityLabel.title = activity.label;
  syncChatAvailability();
}

async function clearChat(disposition) {
  if (saveExchange.disabled || binExchange.disabled) return;
  const expectedTurnId = currentBrain.stmTurns.at(-1).id;
  clearBusy = true;
  syncChatAvailability();
  chatError.textContent = '';
  chatStatus.textContent = 'Clearing chat…';
  try {
    const res = await fetch('/api/chat/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disposition, expected_turn_id: expectedTurnId }),
    });
    const result = await res.json();
    if (!res.ok || !result.ok) throw new Error(result.error || 'Could not clear the chat.');
    failedChat = null;
    renderBrain(result.brain);
    chatStatus.textContent = result.archiveId ? 'Saved for training. Chat cleared.' : 'Exchange binned.';
  } catch (err) {
    chatStatus.textContent = '';
    chatError.textContent = err.message || String(err);
  } finally {
    clearBusy = false;
    syncChatAvailability();
    if (!conversation.hidden) chatInput.focus();
  }
}

async function setThinking() {
  const requested = thinkingEffort.value;
  renderThinkingLevel();
  preferencesBusy = true;
  syncChatAvailability();
  chatError.textContent = '';
  try {
    const res = await fetch('/api/llm/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thinkingEffort: requested }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save thinking preference.');
    if (data.brain?.llm?.thinkingEffort !== requested) throw new Error('Restart Steve’s server to save Thinking levels.');
    renderBrain(data.brain);
  } catch (err) {
    chatError.textContent = String(err);
  } finally {
    preferencesBusy = false;
    syncThinkingLevel();
    syncChatAvailability();
  }
}

function syncThinkingLevel() {
  const llm = currentBrain?.llm;
  if (!llm || preferencesBusy) return;
  thinkingEffort.value = llm.thinkingEffort ?? (llm.thinkingEnabled ? 'low' : 'none');
  renderThinkingLevel();
}

function renderThinkingLevel() {
  const option = thinkingEffort.selectedOptions?.[0];
  if (option) thinkingLevelNote.textContent = `${option.dataset.effort} · ${option.dataset.note}`;
}

function renderBrain(brain) {
  if (!brain) return;
  const latest = brain.stmTurns?.findLast(turn => turn.role === 'assistant' && turn.trace_id);
  if (latest) turnDrawer.followLatest({ id: latest.trace_id, number: latest.trace_number });
  steveSidebar.setBrain(brain);
  bedtime.render(brain.bedtime);
  if (!latest && currentBrain?.stmTurns?.some(turn => turn.trace_id)) turnDrawer.close({ focus: false });
  currentBrain = brain;
  if (latest) updateChatCueCount(latest.trace_id, brain.replyPlayback?.cues?.length);
  renderActivity(brain);

  if (brain.llm) {
    syncThinkingLevel();
    liveModelStatus.textContent = brain.llm.liveProvider === 'openai' ? 'OpenAI'
      : brain.llm.liveProvider === 'unsloth' ? 'Local · Unsloth Studio' : '—';
    if (!memorySettingsDraft.has('sleepThresholdTokens')) {
      llmThreshold.value = String(brain.llm.sleepThresholdTokens ?? llmThreshold.defaultValue);
    }
    if (!memorySettingsDraft.has('autoSleep')) toggleAutoSleep.checked = Boolean(brain.llm.autoSleep);
    syncMemorySettings();
  }
  lastReplyModel.textContent = brain.receipts?.find(receipt => receipt.kind === 'chat_turn')?.model || '—';

  tokenPressure.hidden = !brain.pressure;
  if (brain.pressure) {
    const { totalTokens, thresholdTokens, percent, sleepRecommended } = brain.pressure;
    const fillPercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    const budget = totalTokens.toLocaleString() + ' / ' + thresholdTokens.toLocaleString() + ' tokens';
    // Styled as a little counter: what's used bright, out of the budget softer (Brad, 2026-12-10).
    const used = document.createElement('b');
    used.textContent = totalTokens.toLocaleString();
    pressureDetail.replaceChildren(used, ` / ${thresholdTokens.toLocaleString()} tokens`);
    pressureMeter.setAttribute('aria-valuenow', String(fillPercent));
    pressureMeter.setAttribute('aria-valuetext', budget);
    pressureFill.style.width = fillPercent + '%';
    tokenPressure.classList.toggle('warn', Boolean(sleepRecommended));
    if (pressureCat) {
      const state = pressureCatState(fillPercent, sleepRecommended);
      pressureCat.dataset.state = state;
      pressureCat.title = PRESSURE_CAT_TITLES[state];
      pressureCat.setAttribute('aria-label', PRESSURE_CAT_TITLES[state]);
    }
  }
  applyMoodTint(document.documentElement, brain.affect);
  flyNewMemories(brain.proposals || []);

  if (!chatInFlight) {
    renderChat(brain.stmTurns || []);
    const lastReply = brain.stmTurns?.findLast(turn => turn.role === 'assistant');
    const lastChat = lastReply && brain.receipts?.find(r => r.kind === 'chat_turn' && r.turnIds?.[1] === lastReply.id);
    if (recentReasoning?.turnId !== lastReply?.trace_id) recentReasoning = null;
    thinkingIsSummary = Boolean(recentReasoning);
    thinkingDraft = recentReasoning?.text || lastChat?.reasoningText || '';
    thinkingText.textContent = thinkingDraft;
    thinkingSummary.textContent = thinkingIsSummary ? 'Reasoning summary' : 'Local model thinking';
    thinkingPanel.hidden = !thinkingDraft;
  }
  if (!memoryScope.deckId) renderProposals(brain.proposals || []);
  if (workspace.dataset.view === 'memory') reloadMemory();
  identityAnchors.innerHTML = '';
  const pinned = brain.identityAnchors || [];
  for (const line of pinned) {
    const item = document.createElement('li');
    item.textContent = line;
    identityAnchors.append(item);
  }
  const hasNotes = Boolean(brain.identityContext?.trim()) && !brain.identityContext.trim().endsWith('- No sleep-cycle notes yet.');
  identityEvidence.textContent = hasNotes && brain.identityRevision ? memoryLineage(brain.identityRevision) : '';
  renderIdentityDossier(brain.identityContext || '');
}

async function sendChat({ openingContextId, retry } = {}) {
  if (chatInFlight || preferencesBusy || activityBusy || clearBusy || bedtime.locked) return;
  const isOpening = retry?.isOpening ?? (openingContextId !== undefined);
  const message = retry?.message ?? chatInput.value.trim();
  const speaker = retry?.speaker ?? (speakerInput.value.trim() || 'Brad');
  if (!isOpening && !message) return;
  const effort = thinkingEffort.value || 'none';
  const thinking = effort !== 'none';

  chatError.textContent = '';
  chatStatus.textContent = thinking ? 'Thinking…' : 'Replying…';
  failedChat = null;
  chatInFlight = true;
  if (!isOpening && !retry && sparkleOrigin(sendChatBtn)) {
    sparkleMotion(sendChatBtn, 'send-sticker-launch');
    burstFrom(sendChatBtn, { count: 8, speed: 65, size: 3, colors: ['#ffafd8', '#ffd8ef'] });
  }
  liveLabel.classList.remove('reply-first-star');
  // Paw prints wait for a reply; a swishing tail waits while he thinks. Both step aside when his words arrive.
  chatLive.classList.toggle('is-thinking', thinking);
  chatLive.classList.remove('has-words');
  let firstWords = true;
  syncChatAvailability();
  thinkingDraft = '';
  thinkingIsSummary = currentBrain?.llm?.liveProvider === 'openai';
  dialogueDraft = '';
  flushPreview();
  thinkingPanel.hidden = true;
  thinkingPanel.open = false;
  thinkingSummary.textContent = thinkingIsSummary ? 'Reasoning summary' : 'Local model thinking';
  liveUserLabel.textContent = 'You';
  liveUserBubble.hidden = isOpening;
  liveUser.textContent = isOpening ? '' : message;
  liveLabel.textContent = thinking ? 'Steve · thinking…' : 'Steve · replying…';
  chatLive.hidden = false;
  chatLive.setAttribute('aria-busy', 'true');
  scrollToLatest();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(retry ? { retry_id: retry.id, speaker }
          : isOpening ? { opening_context_id: openingContextId } : { message, speaker }),
        thinking_effort: effort,
        stream: true,
      }),
    });
    let data = null;
    if (res.ok && res.headers.get('content-type')?.includes('text/event-stream')) {
      for await (const event of readSseEvents(res.body)) {
        const update = JSON.parse(event.data);
        if (event.event === 'thinking') {
          thinkingIsSummary = update.source === 'summary';
          thinkingSummary.textContent = thinkingIsSummary ? 'Reasoning summary' : 'Local model thinking';
          thinkingDraft += update.delta || '';
          thinkingPanel.hidden = false;
          schedulePreview();
        } else if (event.event === 'dialogue') {
          dialogueDraft = update.text || '';
          if (firstWords && dialogueDraft.trim()) {
            firstWords = false;
            chatLive.classList.add('has-words');
            sparkleMotion(liveLabel, 'reply-first-star');
          }
          liveLabel.textContent = 'Steve · replying…';
          chatStatus.textContent = 'Replying…';
          schedulePreview();
        } else if (event.event === 'error') {
          throw new Error(update.error || 'Chat stream failed.');
        } else if (event.event === 'done') {
          data = update;
          break;
        }
      }
      if (!data) throw new Error('Reply interrupted before it finished. Please try again.');
    } else {
      data = await res.json();
    }
    if (data.reasoningSummary && data.traceId) recentReasoning = { turnId: data.traceId, text: data.reasoningSummary };
    chatInFlight = false;
    if (data.brain) renderBrain(data.brain);
    if (res.ok && data.ok) void tools.load({ quiet: true });
    if (!res.ok || !data.ok) {
      chatError.textContent = data.error || 'Chat turn returned an error.';
      chatStatus.textContent = 'Error';
      if (data.retryable && data.traceId) failedChat = { id: data.traceId, message, speaker, isOpening };
    } else {
      if (!isOpening && chatInput.value.trim() === message) chatInput.value = '';
      chatStatus.textContent = data.receipt?.finishReason === 'length'
        ? 'Reply reached its length limit'
        : '';
    }
  } catch (err) {
    chatError.textContent = String(err);
    chatStatus.textContent = 'Error';
  } finally {
    chatInFlight = false;
    flushPreview();
    chatLive.hidden = true;
    chatLive.setAttribute('aria-busy', 'false');
    const summaryLabel = thinkingIsSummary ? 'Reasoning summary' : 'Local model thinking';
    thinkingSummary.textContent = chatStatus.textContent === 'Error' ? `${summaryLabel} · interrupted` : summaryLabel;
    thinkingPanel.hidden = !thinkingDraft;
    if (currentBrain) renderChat(currentBrain.stmTurns || []);
    if (chatStatus.textContent !== 'Error') celebrateReply();
    syncChatAvailability();
    if (!conversation.hidden) chatInput.focus();
  }
}

/** Steve's newest reply lands with a glow and a burst of stars from his name. */
function celebrateReply() {
  const bubble = [...chatLog.querySelectorAll('.chat-bubble.assistant')].at(-1);
  if (!bubble) return;
  bubble.classList.add('just-arrived');
  bubble.addEventListener('animationend', () => bubble.classList.remove('just-arrived'), { once: true });
  burstFrom(bubble.querySelector('.chat-head strong'), { count: 16, speed: 160 });
}

async function celebrateMemoryApproval(factId, origin) {
  if (factId == null) return;
  await reloadMemory();
  sendToSky(origin, () => memoryGraph.approvalPoint(factId));
}

async function reviewProposal(id, decision, origin) {
  const payload = memoryScope.deckId
    ? { id, decision, deckId: memoryScope.deckId, branch: memoryScope.branch || 'main' }
    : { id, decision };
  const res = await fetch('/api/proposals/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (memoryScope.deckId) {
    if (Array.isArray(data.proposals)) renderProposals(data.proposals);
    await loadMemoryScopeMeta();
    await reloadMemory();
  } else if (data.brain) {
    renderBrain(data.brain);
  }
  if (res.ok && data.ok && !data.replayed) void celebrateMemoryApproval(data.admittedFact?.id, origin);
}

async function supersedeFact(id) {
  const payload = memoryScope.deckId
    ? { id, deckId: memoryScope.deckId, branch: memoryScope.branch || 'main' }
    : { id };
  const res = await fetch('/api/facts/supersede', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (memoryScope.deckId) {
    await loadMemoryScopeMeta();
    await reloadMemory();
  } else if (data.brain) {
    renderBrain(data.brain);
  }
}

function syncMemorySettings() {
  llmThreshold.disabled = toggleAutoSleep.disabled = memorySettingsSaving || !currentBrain?.llm;
  saveMemoryBtn.disabled = llmThreshold.disabled || !memorySettingsDraft.size;
}

function editMemorySetting(key, value) {
  if (value === currentBrain?.llm?.[key]) memorySettingsDraft.delete(key);
  else memorySettingsDraft.set(key, value);
  memorySettingsStatus.textContent = '';
  syncMemorySettings();
}

async function saveMemorySettings(event) {
  event.preventDefault();
  if (saveMemoryBtn.disabled) return;
  memorySettingsSaving = true;
  syncMemorySettings();
  memorySettingsStatus.textContent = 'Saving…';
  try {
    const res = await fetch('/api/llm/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(memorySettingsDraft)),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save memory settings.');
    memorySettingsDraft.clear();
    renderBrain(data.brain);
    memorySettingsStatus.textContent = 'Saved';
  } catch (err) {
    memorySettingsStatus.textContent = err.message;
  } finally {
    memorySettingsSaving = false;
    syncMemorySettings();
  }
}

const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
let pttRecognition = null;
let pttListening = false;
let pttFinalText = '';
let pttSubmitOnEnd = false;

function setPttUi(listening) {
  pttListening = listening;
  pttBtn.textContent = listening ? 'Listening…' : 'Mic';
  pttBtn.classList.toggle('ptt-listening', listening);
  pttBtn.setAttribute('aria-pressed', String(listening));
}

function togglePtt() {
  if (pttListening && pttRecognition) {
    pttSubmitOnEnd = true;
    pttRecognition.stop();
    return;
  }
  if (!SpeechRecognitionApi) {
    chatError.textContent = 'Speech recognition is not supported in this browser.';
    return;
  }
  if (sendChatBtn.disabled) return;
  chatError.textContent = '';
  pttFinalText = '';
  pttSubmitOnEnd = false;
  const recognition = new SpeechRecognitionApi();
  recognition.lang = 'en-US';
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = (event) => {
    let interim = '';
    let finals = '';
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) finals += result[0].transcript;
      else interim += result[0].transcript;
    }
    pttFinalText = finals;
    chatInput.value = `${finals}${interim}`.trim();
  };
  recognition.onerror = (event) => {
    pttSubmitOnEnd = false;
    setPttUi(false);
    pttRecognition = null;
    if (event.error && event.error !== 'aborted' && event.error !== 'no-speech') {
      chatError.textContent = `Mic error: ${event.error}`;
    }
  };
  recognition.onend = () => {
    const shouldSend = pttSubmitOnEnd;
    pttSubmitOnEnd = false;
    setPttUi(false);
    pttRecognition = null;
    const text = (chatInput.value || pttFinalText).trim();
    if (shouldSend && text && !sendChatBtn.disabled) {
      chatInput.value = text;
      void sendChat();
    }
  };
  pttRecognition = recognition;
  setPttUi(true);
  chatStatus.textContent = 'Listening… press again to send.';
  recognition.start();
}

function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    connDot.className = 'dot ok';
    connText.textContent = 'Connected';
    sendWs({ type: 'hello', role: 'controls', focused: document.hasFocus() });
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'init') {
      renderState(msg.state);
      renderBrain(msg.brain);
      if (msg.magic) magicTable.render(msg.magic);
      void magicTable.loadBrain?.();
      if (msg.magic?.game?.id) void magicTable.loadScores?.(msg.magic.game.id);
      return;
    }

    if (msg.type === 'magic_brain') {
      magicTable.applyBrainUpdate?.(msg);
      return;
    }

    if (msg.type === 'knowledge_update') {
      void knowledgeControls.refresh?.();
      return;
    }

    if (msg.type === 'magic_update') {
      magicTable.render(msg.table);
      return;
    }

    if (msg.type === 'magic_scores_update') {
      magicTable.applyScoresUpdate?.(msg);
      return;
    }

    if (msg.type === 'magic_lessons_update') {
      void magicTable.loadLessons?.();
      return;
    }

    if (msg.type === 'state_update' || msg.type === 'presence') {
      renderState(msg.state);
      return;
    }

    if (msg.type === 'brain_update') {
      renderBrain(msg.brain);
      return;
    }

    if (msg.type === 'behavior_update') {
      behavior.updated(msg);
      turnDrawer.setPlayback(msg.id, msg.playback);
      updateChatCueCount(msg.id, msg.playback?.cues?.length);
      return;
    }

    if (msg.type === 'error') {
      console.warn('Server rejected a command:', msg.error);
    }
  });

  ws.addEventListener('close', () => {
    connDot.className = 'dot err';
    connText.textContent = 'Reconnecting…';
    setTimeout(connectWebSocket, 1500);
  });
}

pttBtn.addEventListener('click', () => togglePtt());
sendChatBtn.addEventListener('click', () => sendChat());
retryChatBtn.addEventListener('click', () => { if (failedChat) return sendChat({ retry: failedChat }); });
saveExchange.addEventListener('click', () => clearChat('saved_for_training'));
binExchange.addEventListener('click', () => clearChat('binned'));
thinkingEffort.addEventListener('change', setThinking);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendChat();
  }
});

llmThreshold.addEventListener('input', () => editMemorySetting('sleepThresholdTokens', llmThreshold.valueAsNumber));
toggleAutoSleep.addEventListener('change', () => editMemorySetting('autoSleep', toggleAutoSleep.checked));
memoryPreferences.addEventListener('submit', saveMemorySettings);
syncMemorySettings();

const navCollapse = document.getElementById('nav-collapse');
navCollapse?.addEventListener('click', () => {
  const collapsed = document.body.classList.toggle('nav-collapsed');
  navCollapse.textContent = collapsed ? '▶' : '◀';
  navCollapse.setAttribute('aria-expanded', String(!collapsed));
  navCollapse.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
});

// The Table is home; ?view= opens another tab.
const startParams = new URLSearchParams(window.location.search);
showView(startParams.get('view') || 'table');

connectWebSocket();
