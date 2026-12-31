import http from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  admitFact,
  clearActiveExchange,
  getActiveStmTurns,
  getConversationTitle,
  getContextPressure,
  getIdentityContext,
  getLatestIdentityRevision,
  getMagicRecallConfig,
  getPublicLlmConfig,
  getRecentReceipts,
  closeMemoryStore,
  DATA_DIR,
  getDb,
  initMemoryStore,
  listActiveFacts,
  memoryEvidence,
  listProposals,
  listTrainingExchanges,
  reviewProposal,
  saveLlmConfig,
  saveMagicRecallConfig,
  supersedeFactById,
  listAffectHistory,
} from './memory.mjs';
import { AFFECT_BASELINE, getAffectMoodLabel, getAffectState, initAffect } from './affect.mjs';
import { fetchUnslothModels, getChatConfig, setChatBrain } from './llm.mjs';
import { isSleepRunning, runSleepCycle } from './sleep.mjs';
import { getConsolidation, onRunStep, reviewIdentityProposal, startConsolidation } from './consolidation.mjs';
import { deleteSnapshot, listSnapshots, restoreSnapshot, takeSnapshot } from './memory-snapshots.mjs';
import { deleteMemoryExchange, extractMemoryExchange, getMemoryExchange, listMemoryExchanges } from './memory-extraction.mjs';
import { talkAtTable } from './magic/table-talk.mjs';
import { createGameLearning, gameOfExchange } from './game-learning.mjs';
import { readLearning } from './magic/learn.mjs';
import { readReflectionTurns } from './magic/reflection.mjs';
import { listKnowledgeProposals, reviewKnowledgeProposal } from './knowledge-proposals.mjs';
import net from 'node:net';
import { gamesDir, playedByBrad, readGameStats } from './magic/record.mjs';
import { plannerAudit } from './magic/planner-audit.mjs';
import { DEFAULT_TACTICAL_REVIEW, tacticalMode } from './magic/tactical-sequence.mjs';
import { judgeMemoryUse, listRecentGames } from './magic/memory-use.mjs';
import { trackedDecks, trackRecords } from './magic/track-records.mjs';
import { createMagicRuntime } from './magic/runtime.mjs';
import { MAGIC_IDENTITY, magicIdentity } from './magic/identity.mjs';
import { createCommanderRuns } from './magic/commander-runs.mjs';
import { createTables } from './magic/tables.mjs';
import { pinTable } from './magic/table-deal.mjs';
import { embedMemoryText } from './memory-embeddings.mjs';
import { createEpisodes } from './magic/episode.mjs';
import { createPlayerMemory } from './magic/player-memory.mjs';
import { createTunnel } from './magic/tunnel.mjs';
import { createMcpSeats, createMcpServer } from './magic/mcp-seat.mjs';
import { duelDoor, tableDoor } from './magic/mcp-doors.mjs';
import { createWorkshop, workshopRef } from './magic/workshop.mjs';
import { catalogFile } from './magic/catalog.mjs';
import { rulesFile } from './magic/rules.mjs';
import { GAME_ID, gameConversation } from './magic/file-game.mjs';
import { lessonFor, lessonsFile, readLessons } from './magic/lessons.mjs';
import { recallMagicMemory } from './magic/magic-recall.mjs';
import { appendScore, latestScoresForGame, readScores, summarizeScores } from './magic/scores.mjs';
import { experimentDirectory, listExperiments, openingCase, readExperiment, replayGames, replaySource } from './magic/diagnostics.mjs';
import { magicStats } from './magic/stats.mjs';
import { saveReview } from './magic/harness-lab.mjs';
import { importExport } from './magic/harness-intake.mjs';
import { Worker } from 'node:worker_threads';
import { decisionRefsForMemory } from './magic/evidence.mjs';
import { groundingStatus, listLessons, startGrounding } from './magic/lesson-checks.mjs';
import { closeReview, decisionUnderReview, reviewTalk, reviewTranscript } from './magic/review.mjs';
import { cardArt, cardInfo } from './magic/card-art.mjs';
import { listDecks, readDeckDetail } from './magic/decks.mjs';
import { callChat, callOpenAiChat, callUnslothChat, defaultLocalModel, extractJsonProposal, magicMinTokens, magicTimeoutMs, getJobsConfig, getOpenAiConfig, pinCommanderPilot, resolveActiveModel } from './llm.mjs';
import { getConversationPrompt, getLastPrompt, runGovernedTurn } from './turn.mjs';
import { getConversationActivity, getCurrentActivity, changeActivity, listActivities } from './activities.mjs';
import { getBehaviorDetail, getToolReceipt, latestCommittedBehaviorTurn, listBehaviorTurns, listToolReceipts, recordBehaviorEvent, recoverBehaviorTurns, saveBehaviorFeedback } from './behavior.mjs';
import { setToolFrozen, toolsEnabled, toolState } from './tools/runtime.mjs';
import { keepEpisode, listGuestMemories, listMemoryLibrary, MEMORY_RECALL_WINDOW, memoryIndexStatus, prepareMemoryQuery, refreshMemoryIndex, searchMemories } from './memory-recall.mjs';
import { addMemoryLink, isSuggestingLinks, linkAfterReview, linkPassStatus, listMemoryLinks, listMemoryMerges, listReplacedMemories, removeMemoryLink, reviewMemoryLink, reviewMemoryMerge, startLinkPass } from './memory-links.mjs';
import { listRetiredMemories, reviveMemory } from './memory-sleep.mjs';
import { applyKnowledgeOp, getDomainTree, getKnowledgeNode, listDomains, listKnowledge, recordApplication } from './knowledge.mjs';
import { assertExchangeScope, assertFactScope, assertProposalScope, clearDeckMemory, listDeckBeliefs, setBeliefHypothesis, createDeckMemoryBranch, getDeckMemoryRevision, listDeckBranches, listDeckMemoryRevisions, restoreDeckMemoryRevision, snapshotDeckMemory } from './deck-memory.mjs';
import { ensureMtgDomain } from './knowledge-domains/mtg.mjs';
import { buildMtgKnowledgeQuery, recallKnowledge, renderKnowledgeBlock } from './knowledge-recall.mjs';
import { knowledgeSituation } from './knowledge-context.mjs';

initMemoryStore();
ensureMtgDomain();
initAffect();
recoverBehaviorTurns();

/**
 * After a review, once a conversation has no suggestions left to decide (2026-12-22): a game's lifecycle goes on past
 * review (its lessons are placed in deck memory, then become evidence for domain knowledge, game-learning.mjs); any
 * other conversation gets its link suggestions, which wait for review. A conversation still holding suggestions waits.
 */
function afterReview(proposalId, indexed) {
  const d = getDb();
  const row = d.prepare('SELECT extraction_id AS id FROM memory_proposals WHERE id = ?').get(Number(proposalId));
  if (!row?.id || d.prepare("SELECT 1 FROM memory_proposals WHERE extraction_id = ? AND status = 'pending' LIMIT 1").get(row.id)) return;
  const game = gameOfExchange(row.id, d);
  const next = game
    ? gameLearning.learn(game).then(status => { if (status.failed) console.warn(`Learning from ${game}: ${status.failed.stage} failed: ${status.failed.error}`); })
    : Promise.resolve();
  next
    .then(() => commanderRuns.isCalibrating() ? null : linkAfterReview(proposalId, { prepare: () => indexed }))
    .then(result => {
      if (!result) return;
      if (result.busy) console.log(`Links for conversation #${result.conversation} wait: Steve was already finding links.`);
      else console.log(`Linked conversation #${result.conversation}: ${result.added} link and ${result.merges ?? 0} merge suggestion(s) for ${result.memories} new memories.`);
      if (result.added || result.merges) broadcastBrain();
    })
    .catch(error => console.warn('After review:', error.message));
}

/** Why memory can't be swapped out right now, or '' if it can. */
function memoryBusyReason() {
  if (getConsolidation().running) return 'Steve is consolidating.';
  if (isSuggestingLinks()) return 'Steve is finding links.';
  if (isSleepRunning()) return 'Steve is sleeping on his notes.';
  if (gameLearning.runningCount()) return 'Steve is learning from his games.';
  return '';
}

function updateMemoryIndex() {
  refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message));
}

updateMemoryIndex();

let replayWorker = null;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const PORT = Number(process.env.PORT || 3737);
/** Changes on every restart. */
const BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const HOST = process.env.HOST || '127.0.0.1';
// Seats for apps that speak MCP, on a port of their own: a tunnel pointed at it can't reach the cockpit.
const MCP_PORT = Number(process.env.STEVE_MCP_PORT || PORT + 1);
let mcpUp = false;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.lol': 'text/plain; charset=utf-8',
  '.mal': 'text/plain; charset=utf-8',
  '.bf': 'text/plain; charset=utf-8',
  '.bfg': 'text/plain; charset=utf-8',
  '.piet': 'text/plain; charset=utf-8',
  '.frac': 'text/plain; charset=utf-8',
  '.spl': 'text/plain; charset=utf-8',
  '.i': 'text/plain; charset=utf-8',
  '.ni': 'text/plain; charset=utf-8',
};

const state = {
  updatedAt: new Date().toISOString(),
};

const clients = new Set();
// Each step of a run reaches the cockpit as it happens, so bedtime plays out live.
onRunStep(() => broadcastBrain());
let chatsInProgress = 0;

/**
 * Files a finished game (2026-12-22): every game, Workshop or not, goes through the one learning lifecycle
 * (game-learning.mjs). Filing waits; with `recap` the rest of the pre-review stages (moments, reflection, lessons) then
 * run in the background, and a failure shows on the game's card. A batch files only: Learn from all runs the rest.
 */
async function fileMagicGame(id, { recap = false } = {}) {
  if (!GAME_ID.test(id)) throw new Error('That is not a game record.');
  const status = await gameLearning.learn(id, { through: 'filed' });
  if (status.failed) throw Object.assign(new Error(status.failed.error), { status: 400 });
  if (recap) gameLearning.learn(id, { through: 'extracted' }).catch(error => console.warn(`Learning from ${id}:`, error.message));
  const exchangeId = readLearning(path.join(gamesDir(), id)).stages.filed?.exchangeId ?? null;
  return { ok: true, exchangeId, learning: gameLearning.status(id) };
}

// The Magic table's runtime: one live game, its controls and its records (server/magic/runtime.mjs).
// The Table's brain, which the chat follows too. It starts on GPT only when STEVE_BRAIN says so and there's a key.
let magicBrain = process.env.STEVE_BRAIN?.trim().toLowerCase() === 'openai' && getOpenAiConfig() ? 'openai' : 'local';
setChatBrain(magicBrain);
const magicBrainInfo = () => ({ brain: magicBrain, hasOpenAi: Boolean(getOpenAiConfig()) });
let workshopBuild;
function workshopReferences() {
  return { cards: fsSync.existsSync(catalogFile()), rules: fsSync.existsSync(rulesFile()) };
}

async function buildWorkshopReferences() {
  if (workshopBuild) return workshopBuild;
  const run = promisify(execFile);
  const ready = workshopReferences();
  const scripts = [!ready.cards && 'build-catalog.mjs', !ready.rules && 'build-rules.mjs'].filter(Boolean);
  workshopBuild = Promise.allSettled(scripts.map(script => run(process.execPath,
    [path.join(ROOT_DIR, 'scripts', script)], { windowsHide: true, timeout: 120000 })))
    .then(results => {
      const errors = results.flatMap((result, i) => result.status === 'rejected'
        ? [scripts[i] + ': ' + String(result.reason.stderr || result.reason.message).trim().split('\n').slice(0, 3).join(' ')] : []);
      return { references: workshopReferences(), errors };
    })
    .finally(() => { workshopBuild = null; });
  return workshopBuild;
}


// 8,192 tokens lets a Brew answer be a whole pilot's guide (2026-12-14); Gemma's context is 131k, so it fits.
const workshopModel = ({ messages }) => callChat({ messages, maxTokens: 8192, timeoutMs: 300000, enableThinking: false }, getChatConfig());
const workshop = createWorkshop({
  db: getDb, callModel: workshopModel,
  learning: game => gameLearning.status(game),
  // Hypotheses (Workshop 11): beliefs in Deck Memory that playtests link to, and Brad's verdicts on them.
  beliefs: { list: listDeckBeliefs, set: setBeliefHypothesis },
  shared: () => renderKnowledgeBlock(listKnowledge({ domain: 'mtg' }).filter(node => node.standing === 'supported').slice(0, 8)),
  toolsOn: () => toolsEnabled() && !toolState('main').frozen,
  recall: recallMagicMemory,
  // OpenAI Brew reads the whole deck's Oracle text up front; Gemma gets the cards named and read so far (card-grounding.mjs).
  readWholeDeck: () => getChatConfig()?.provider === 'openai',
});

// The learning lifecycle for finished games (game-learning.mjs). Reflection and the note run on Steve's own brain;
// lessons, sleep and knowledge on the jobs brain. Every change of a game's stage reaches the cockpit.
const gameLearning = createGameLearning({
  callModel: workshopModel,
  paused: () => commanderRuns.isCalibrating(),
  onChange: (game, learning) => {
    broadcast({ type: 'game_learning', game, learning });
    // Memories it admitted, merged or revised are indexed for meaning search right away.
    if (learning?.status !== 'running') refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message));
  },
});

// Everything on the XMage server shares its ports, so a duel and a shared table never run at once.
const deckMemoryItems = ({ deckId, branch, revision }) => getDeckMemoryRevision({ deckId, branch, revision })?.items ?? [];
const magic = createMagicRuntime({
  busyElsewhere: () => tables.busy() ? 'A shared table is being played. Wait for it to finish, or stop it.' : null,
  onUpdate: table => broadcast({ type: 'magic_update', table }),
  onPlay: play => broadcast({ type: 'play_update', play: withMatch(play) }),
  // Environment 58: the pinned revision's items, read-only, for the planner's deck design intent (design-intent.mjs).
  deckMemoryItems,
  fileGame: (id, { recap = false } = {}) => fileMagicGame(id, { recap }),
  resolveModel: () => (magicBrain === 'openai' ? (getOpenAiConfig()?.chatModel || 'gpt-5.6-terra') : resolveActiveModel()),
  callModel: ({ messages, temperature, maxTokens }) => {
    const budget = Math.max(Number(maxTokens) || 0, magicMinTokens());
    if (magicBrain === 'openai') {
      const cfg = getOpenAiConfig();
      if (!cfg) throw new Error('Set STEVE_OPENAI_API_KEY in .env.local to use OpenAI.');
      return callOpenAiChat({ messages, maxTokens: budget, timeoutMs: magicTimeoutMs(), enableThinking: false, json: true }, cfg);
    }
    return callUnslothChat({
      messages,
      temperature,
      maxTokens: budget,
      enableThinking: false,
      timeoutMs: magicTimeoutMs(),
    });
  },
  log: m => console.log(`[magic] ${m}`),
  // The Memory rung: the chat's own search over his reviewed memories, by words and meaning. No appraisal and no
  // mood: feelings shading recall belong to the Affect rung. Read-only; nothing recalled is saved again.
  recall: recallMagicMemory,
  snapshotKnowledge: () => listKnowledge({ domain: 'mtg' }),
  // Situated (M-17): with the decision's situated context, knowledge is gated and scored like memory; without one
  // (an investigation's free-text search), the older topic and keyword match.
  recallKnowledge: situatedKnowledge,
  talk: async ({ id, game, message, table, workshop: activeDeck }) => {
    if (activeDeck) {
      const result = await workshopModel({ messages: [
        { role: 'system', content: magicIdentity('conversation') + "\nUse the deck and visible table as context. Return JSON {\"reply\":\"...\"}." },
        { role: 'user', content: JSON.stringify({ deck: activeDeck.name, version: activeDeck.version, commanders: activeDeck.commanders, table, message }) },
      ] });
      const parsed = extractJsonProposal(result?.content ?? '');
      const reply = typeof parsed.parsed?.reply === 'string' ? parsed.parsed.reply.trim().slice(0, 3000) : '';
      if (!reply) throw new Error('Steve could not answer the Table.');
      return { reply };
    }
    return talkAtTable({ id, game, message, table, runTurn: runGovernedTurn, onBrainUpdate: broadcastBrain });
  },
});

/** The Play page's view, with the match around the game. */
const withMatch = play => ({ ...play, busy: commanderRuns.busy(), ...commanderRuns.matchView() });
// What each player remembers about the others, in files of its own beside the games. Never part of Steve's mind.
const playerMemory = createPlayerMemory({ dir: () => path.join(path.dirname(gamesDir()), 'players'), embed: text => embedMemoryText(text) });
// Each finished game or match as one file with times, for making videos (2026-12-31).
const episodes = createEpisodes({ dir: () => path.join(path.dirname(gamesDir()), 'episodes'), log: m => console.warn(`[episode] ${m}`) });
const tunnel = createTunnel({ port: MCP_PORT, dir: () => path.dirname(gamesDir()), keeper: path.join(ROOT_DIR, 'tools', 'tunnel.mjs'), instance: BOOT_ID });
const commanderRuns = createCommanderRuns({
  memories: playerMemory, episodes,
  onMatch: () => broadcast({ type: 'play_update', play: withMatch(magic.across.snapshot()) }),
  magic, workshop, directory: gamesDir, snapshotKnowledge: () => listKnowledge({ domain: 'mtg' }),
  pinPilot: (provider = magicBrain, requestedModel, thinking) => pinCommanderPilot(provider, requestedModel, thinking),
});
// Two to four equal chairs, each with its own brain, plan, hand, record and key (2026-12-30).
let dealingTable = false;
const tables = createTables({
  memories: playerMemory, episodes,
  busyElsewhere: () => magic.current()?.busy || commanderRuns.busy() ? 'A game is already being played at the Table.' : null,
  recall: recallMagicMemory, recallKnowledge: situatedKnowledge, deckMemoryItems, log: m => console.log(`[table] ${m}`),
});
let feedbackTarget = null;

function broadcastBehavior(id, quickRating = null) {
  const event = JSON.stringify({ type: 'behavior_update', id, feedbackTarget, quickRating });
  for (const client of clients) if (client.role === 'controls' && client.readyState === 1) client.send(event);
}

/** MTG knowledge for one prompt, from the library its game pinned. */
async function situatedKnowledge({ p, ledger, row, gameId, library, limit, situated, weights }) {
  const query = buildMtgKnowledgeQuery({ p, ledger });
  const found = recallKnowledge({ ...query, ...(Number.isInteger(limit) ? { limit } : {}),
    ...(situated && { situated: knowledgeSituation(p, situated), weights }) }, { library });
  for (const n of found.nodes) {
    try {
      recordApplication({ node_id: n.id, revision: n.revision, domain: 'mtg', ref_id: `${gameId}:${row.at_decision ? 'p' : 'd'}${row.n}`, retrieved: 1 });
    } catch { /* best-effort tracking */ }
  }
  return found;
}

function getClientCounts() {
  let controls = 0;
  let agents = 0;
  for (const client of clients) {
    if (client.readyState !== 1) continue;
    if (client.role === 'controls') controls += 1;
    else if (client.role === 'agent') agents += 1;
  }
  return { controls, agents };
}

function broadcast(payload) {
  const message = JSON.stringify({
    ...payload,
    clients: getClientCounts(),
  });
  for (const client of clients) {
    if (client.readyState === 1) {
      client.send(message);
    }
  }
}

async function serveFile(res, baseDir, relPath) {
  const resolved = path.resolve(baseDir, relPath);
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(JSON.stringify(data));
}

function getBrainSnapshot() {
  const openAi = getChatConfig()?.provider === 'openai';
  const activity = getCurrentActivity();
  const pressure = getContextPressure('main');
  const stmTurns = getActiveStmTurns('main', -1, { tokenBudget: pressure.thresholdTokens, minTurns: 24 });
  return {
    activity,
    conversationActivity: getConversationActivity('main', activity),
    activities: listActivities(),
    llm: { ...getPublicLlmConfig(), liveProvider: openAi ? 'openai' : 'unsloth',
      nextModel: getChatConfig()?.chatModel || getPublicLlmConfig().model || null, hasOpenAi: Boolean(getOpenAiConfig()) },
    affect: {
      ...getAffectState(),
      mood: getAffectMoodLabel(),
      baseline: AFFECT_BASELINE,
    },
    pressure,
    stmTurns,
    conversationTitle: getConversationTitle('main'),
    proposals: listProposals('pending', 25),
    facts: listActiveFacts(40),
    identityContext: getIdentityContext(),
    identityAnchors: [MAGIC_IDENTITY],
    identityRevision: getLatestIdentityRevision(),
    receipts: getRecentReceipts(15),
    sleepRunning: isSleepRunning(),
  };
}

function broadcastBrain() {
  broadcast({
    type: 'brain_update',
    brain: getBrainSnapshot(),
  });
}

const harnessCache = new Map();

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function isLocalRequest(req) {
  return ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress)
    && !['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']);
}

function isLocalDeckRequest(req) {
  return isLocalRequest(req) && !req.headers.origin;
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);
  if (req.method !== 'GET' && commanderRuns.isCalibrating() && (
    /^\/api\/(?:memory|knowledge|proposals|facts|identity-proposals|magic\/(?:scores|lessons|talk-through))(?:\/|$)/u.test(pathname) ||
    ['/api/sleep', '/api/consolidation'].includes(pathname) || pathname.startsWith('/api/commander/memory/') ||
    /^\/api\/workshop\/[^/]+\/(?:train|recap|clear)$/u.test(pathname))) {
    return sendJson(res, 409, { ok: false, error: 'Memory and knowledge are held while the calibration game is active.' });
  }

  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(302, { Location: '/controls' });
    return res.end();
  }
  if (req.method === 'GET' && pathname === '/controls') {
    return serveFile(res, PUBLIC_DIR, 'controls.html');
  }
  if (pathname.startsWith('/api/behavior')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Behavioral records are available locally.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/behavior') {
        return sendJson(res, 200, { ok: true, ...listBehaviorTurns({ from: reqUrl.searchParams.get('from'), to: reqUrl.searchParams.get('to') }), feedbackTarget });
      }
      if (req.method === 'POST' && pathname === '/api/behavior/pin') {
        const { id } = await readJsonBody(req);
        const detail = id === null ? null : getBehaviorDetail(id);
        if (id !== null && !detail) return sendJson(res, 404, { ok: false, error: 'Turn not found.' });
        feedbackTarget = detail ? { id: detail.turn.id, number: detail.turn.number } : null;
        broadcastBehavior(id);
        return sendJson(res, 200, { ok: true, feedbackTarget });
      }
      if (req.method === 'GET' && pathname === '/api/behavior/quick-feedback') {
        if (!isLocalDeckRequest(req)) return sendJson(res, 403, { ok: false, error: 'Stream Deck ratings are local only.' });
        const target = feedbackTarget || latestCommittedBehaviorTurn();
        const rating = reqUrl.searchParams.get('rating');
        if (rating !== 'worked' && rating !== 'needs_work') throw new Error('Choose Fit or Miss.');
        if (!target) throw new Error('There are no committed turns to rate.');
        const saved = saveBehaviorFeedback(target.id, { ratings: { appraisal: rating } }, 'stream_deck');
        broadcastBehavior(target.id, { number: saved.number, rating });
        return sendJson(res, 200, { ok: true, ...saved });
      }
      const behaviorId = /^\/api\/behavior\/([a-f0-9-]{36})(\/feedback)?$/.exec(pathname);
      if (behaviorId && req.method === 'GET' && !behaviorId[2]) {
        const detail = getBehaviorDetail(behaviorId[1]);
        return sendJson(res, detail ? 200 : 404, detail ? { ok: true, ...detail, feedbackTarget } : { ok: false, error: 'Turn not found.' });
      }
      if (behaviorId?.[2] === '/feedback' && req.method === 'POST') {
        const saved = saveBehaviorFeedback(behaviorId[1], await readJsonBody(req));
        broadcastBehavior(behaviorId[1]);
        return sendJson(res, 200, { ok: true, ...saved });
      }
      return sendJson(res, 404, { ok: false, error: 'Behavior route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'GET' && pathname === '/api/affect/history') {
    // Conversation clips ride along, so this stays on this computer like the tools controls.
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Mood history is available locally.' });
    }
    return sendJson(res, 200, { ok: true, points: listAffectHistory(Number(reqUrl.searchParams.get('limit')) || 240) });
  }
  if (pathname.startsWith('/api/tools')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Steve\'s tools are controlled locally.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/tools') {
        return sendJson(res, 200, { ok: true, ...toolState(), receipts: listToolReceipts(20) });
      }
      if (req.method === 'POST' && pathname === '/api/tools/freeze') {
        const { frozen } = await readJsonBody(req);
        const state = setToolFrozen('main', Boolean(frozen));
        return sendJson(res, 200, { ok: true, ...state, receipts: listToolReceipts(20) });
      }
      return sendJson(res, 404, { ok: false, error: 'Tools route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'GET' && pathname === '/api/identity') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Identity is available locally.' });
    }
    // Past versions of the notes; Steve's startup records the same text again, so repeats are folded together.
    const versions = [];
    for (const row of getDb().prepare('SELECT id, content, created_at FROM identity_revisions WHERE generation = 2 ORDER BY id').all()) {
      if (versions.at(-1)?.content !== row.content) versions.push({ id: row.id, content: row.content, createdAt: row.created_at });
    }
    return sendJson(res, 200, {
      ok: true, charter: [MAGIC_IDENTITY], notes: getIdentityContext(),
      versions: versions.reverse().slice(0, 20), conversationPrompt: getConversationPrompt(), lastPrompt: getLastPrompt(),
    });
  }
  const snapshotRoute = pathname.match(/^\/api\/memory\/snapshots(?:\/([A-Za-z0-9-]{1,120})(\/restore)?)?$/u);
  if (snapshotRoute) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Memory controls are available locally.' });
    }
    try {
      const [, name, restore] = snapshotRoute;
      if (req.method === 'GET' && !name) return sendJson(res, 200, { ok: true, snapshots: listSnapshots(DATA_DIR) });
      if (req.method === 'POST' && !name) {
        const { label } = await readJsonBody(req);
        const snapshot = takeSnapshot({ dataDir: DATA_DIR, db: getDb(), label: String(label || '').trim() || 'manual' });
        return sendJson(res, 200, { ok: true, snapshot, snapshots: listSnapshots(DATA_DIR) });
      }
      if (req.method === 'DELETE' && name && !restore) {
        deleteSnapshot({ dataDir: DATA_DIR, name });
        return sendJson(res, 200, { ok: true, snapshots: listSnapshots(DATA_DIR) });
      }
      if (req.method === 'POST' && name && restore) {
        const busy = memoryBusyReason();
        if (busy) return sendJson(res, 409, { ok: false, error: `${busy} Restore when it’s finished.` });
        closeMemoryStore();
        let result;
        try {
          result = restoreSnapshot({ dataDir: DATA_DIR, name });
        } finally {
          initMemoryStore();
          ensureMtgDomain();
        }
        updateMemoryIndex();
        broadcastBrain();
        return sendJson(res, 200, { ok: true, ...result, snapshots: listSnapshots(DATA_DIR), brain: getBrainSnapshot() });
      }
      return sendJson(res, 404, { ok: false, error: 'Snapshot route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  const identityReview = pathname.match(/^\/api\/identity-proposals\/([1-9][0-9]*)\/review$/u);
  if (pathname === '/api/consolidation' || identityReview) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Memory controls are available locally.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/consolidation') return sendJson(res, 200, { ok: true, ...getConsolidation() });
      if (req.method === 'POST' && identityReview) {
        const { decision } = await readJsonBody(req);
        const result = reviewIdentityProposal(Number(identityReview[1]), decision);
        broadcastBrain();
        return sendJson(res, 200, { ok: true, ...result, ...getConsolidation(), brain: getBrainSnapshot() });
      }
      return sendJson(res, 404, { ok: false, error: 'Consolidation route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // The Magic table files a finished game: its postgame runs as a real turn (appraisal, recall, mood,
  // trace, receipt) and the conversation is saved for review like a chat. Only this server writes
  // Steve's database, so the game runner asks it to. Bedtime and one-reply-at-a-time apply as in chat.
  const magicFile = pathname.match(/^\/api\/magic\/games\/([0-9_-]+_[a-z]+)\/file$/u);
  if (magicFile) {
    if (!isLocalRequest(req) || req.headers.origin) return sendJson(res, 403, { ok: false, error: 'Games are filed locally.' });
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      return sendJson(res, 200, await fileMagicGame(magicFile[1]));
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, ...(error.bedtime ? { bedtime: true } : {}), error: error.message });
    }
  }
  if (req.method === 'GET' && pathname === '/api/magic/art') {
    if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'Local only.' });
    const file = await cardArt(reqUrl.searchParams.get('name'));
    if (!file) return sendJson(res, 404, { ok: false, error: 'No art for that card.' });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=604800' });
    return res.end(fsSync.readFileSync(file));
  }
  if (req.method === 'GET' && pathname === '/api/magic/card') {
    if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'Local only.' });
    const card = await cardInfo(reqUrl.searchParams.get('name'));
    if (!card) return sendJson(res, 404, { ok: false, error: 'Card not found.' });
    return sendJson(res, 200, { ok: true, card });
  }
  // Lessons and talking a decision through (Brad, 2026-12-13): local only, like the table.
  const lessonsApi = pathname === '/api/magic/lessons' || pathname === '/api/magic/lessons/ground';
  const talkThrough = pathname.match(/^\/api\/magic\/talk-through\/([0-9_-]+_[a-z]+)\/(\d+)(\/close)?$/u);
  if (lessonsApi || talkThrough) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    try {
      if (lessonsApi && req.method === 'GET') return sendJson(res, 200, { ok: true, lessons: listLessons(), grounding: groundingStatus() });
      if (lessonsApi && req.method === 'POST') {
        const callModel = ({ messages, temperature, maxTokens }) => callUnslothChat({ messages, temperature, maxTokens, enableThinking: false, timeoutMs: 120000 });
        const grounding = startGrounding({ callModel, log: m => console.log(`[lessons] ${m}`) });
        broadcast({ type: 'magic_lessons_update' });
        return sendJson(res, 200, { ok: true, grounding });
      }
      const [, game, n, close] = talkThrough;
      if (req.method === 'POST' && GAME_ID.test(game)) {
        const metaFile = path.join(gamesDir(), game, 'meta.json');
        const meta = fsSync.existsSync(metaFile) ? JSON.parse(fsSync.readFileSync(metaFile, 'utf8')) : null;
        if (meta?.workshop) return sendJson(res, 409, { ok: false, error: 'Review a Workshop game with Steve in that deck’s Brew chat.' });
      }
      if (req.method === 'GET' && !close) {
        return sendJson(res, 200, { ok: true, decision: decisionUnderReview(game, n), transcript: reviewTranscript(game, n) });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      if (close) {
        const out = await closeReview({ game, n,
          callModel: ({ messages, temperature, maxTokens }) => callUnslothChat({
    messages,
    temperature,
    maxTokens: Math.max(Number(maxTokens) || 0, magicMinTokens()),
    enableThinking: true,
    timeoutMs: 120000,
  }),
          admit: options => admitFact(options),
          snapshot: () => takeSnapshot({ dataDir: DATA_DIR, db: getDb(), label: 'before-magic-review-lessons' }) });
        if (out.admitted.length) { updateMemoryIndex(); broadcastBrain(); broadcast({ type: 'magic_lessons_update' }); }
        return sendJson(res, 200, { ok: true, ...out });
      }
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 200, { ok: true, ...(await reviewTalk({ game, n, message: body.message, runTurn: runGovernedTurn, onBrainUpdate: broadcastBrain })) });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  const decisionDetail = pathname.match(/^\/api\/magic\/decisions\/([0-9_-]+_[a-z]+)\/(\d+)$/u);
  if (decisionDetail) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      const [, gameId, nStr] = decisionDetail;
      const n = Number(nStr);
      const file = path.join(gamesDir(), gameId, 'decisions.jsonl');
      if (!fsSync.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'Game decisions not found.' });
      const rows = fsSync.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => {
        try { return [JSON.parse(l)]; } catch { return []; }
      });
      const row = rows.find(r => r.n === n);
      if (!row) return sendJson(res, 404, { ok: false, error: 'Decision not found.' });
      return sendJson(res, 200, { ok: true, decision: row });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // Belief changes waiting at the admission boundary (2026-12-22): Brad approves or rejects each one.
  if (pathname === '/api/knowledge/proposals' || pathname.startsWith('/api/knowledge/proposals/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Knowledge is local only.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/knowledge/proposals') {
        const status = reqUrl.searchParams.get('status') || 'pending';
        return sendJson(res, 200, { ok: true, proposals: listKnowledgeProposals({ domain: reqUrl.searchParams.get('domain') || null, status: status === 'all' ? null : status }) });
      }
      const match = pathname.match(/^\/api\/knowledge\/proposals\/(\d+)$/u);
      if (req.method === 'POST' && match) {
        const body = await readJsonBody(req, 4096);
        const result = reviewKnowledgeProposal(Number(match[1]), body.decision);
        broadcast({ type: 'knowledge_update', domain: null });
        return sendJson(res, 200, { ok: true, result, proposals: listKnowledgeProposals() });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/knowledge' || pathname === '/api/knowledge/domains' || pathname === '/api/knowledge/op' || pathname.startsWith('/api/knowledge/nodes/')) {
    if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'Knowledge is local only.' });
    try {
      if (req.method === 'GET' && pathname === '/api/knowledge/domains') {
        return sendJson(res, 200, { ok: true, domains: listDomains() });
      }
      if (req.method === 'GET' && pathname === '/api/knowledge') {
        const domains = listDomains();
        const domainId = reqUrl.searchParams.get('domain') || domains[0]?.id || 'mtg';
        const tree = getDomainTree(domainId);
        return sendJson(res, 200, { ok: true, domains, tree });
      }
      const nodeMatch = pathname.match(/^\/api\/knowledge\/nodes\/([^/]+)$/u);
      if (req.method === 'GET' && nodeMatch) {
        const node = getKnowledgeNode(decodeURIComponent(nodeMatch[1]));
        if (!node) return sendJson(res, 404, { ok: false, error: 'Knowledge node not found.' });
        return sendJson(res, 200, { ok: true, node });
      }
      if (req.method === 'POST' && pathname === '/api/knowledge/op') {
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
          return sendJson(res, 403, { ok: false, error: 'Local only.' });
        }
        const body = await readJsonBody(req, 32 * 1024);
        const result = applyKnowledgeOp(body);
        broadcast({ type: 'knowledge_update', domain: body.domain || result?.domain || null });
        return sendJson(res, 200, { ok: true, result });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/magic/setup-status') {
    if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    const checkPort = (port) => new Promise((resolve) => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      const done = (up) => { sock.destroy(); resolve(up); };
      sock.setTimeout(350, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    });
    const [xmage, local] = await Promise.all([
      checkPort(17171),
      fetchUnslothModels().catch(() => ({ ok: false })),
    ]);
    const readiness = {
      ok: true, xmage, unsloth: local.ok, ...magicBrainInfo(), local_model: getPublicLlmConfig().model,
      local_models: local.models ?? [],
      local_default: defaultLocalModel(local.models ?? [], getPublicLlmConfig().model),
      openai_model: getOpenAiConfig()?.chatModel ?? null,
      seat_script: path.join(ROOT_DIR, 'tools', 'seat.mjs').replaceAll('\\', '/'),   // for the Table's agent invites
      mcp_url: mcpUp ? `http://127.0.0.1:${MCP_PORT}/mcp` : null,
    };
    if (reqUrl.searchParams.get('ready') === '1') return sendJson(res, 200, readiness);
    // No page reads a scorecard or recent games from here, so no old game is opened (2026-12-26: it took the server down).
    return sendJson(res, 200, { ...readiness, scores: summarizeScores(readScores()) });
  }
  // Brad's seat across from Steve (2026-12-24): what the Table (/stream.html) shows and sends when he plays.
  if (pathname.startsWith('/api/play/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    const action = pathname.slice('/api/play/'.length);
    try {
      if (req.method === 'GET' && action === 'state') return sendJson(res, 200, { ok: true, play: withMatch(magic.across.snapshot()) });
      if (req.method === 'GET' && action === 'memory') return sendJson(res, 200, { ok: true, ...commanderRuns.memory({ seat: reqUrl.searchParams.get('seat') }) });
      if (req.method === 'GET' && action === 'peek') return sendJson(res, 200, { ok: true, ...magic.across.peek() });
      // An agent as Steve's brain (2026-12-27): his next question, and its answer. A plan runs longer than a move.
      if (action === 'brain' && req.method === 'GET') return sendJson(res, 200, { ok: true, ...magic.across.brain(), ...commanderRuns.matchView() });
      if (action === 'brain' && req.method === 'POST') {
        const said = await readJsonBody(req, 64 * 1024);
        return sendJson(res, 200, { ok: true, ...magic.across.think(said.id, said.content) });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      const body = await readJsonBody(req, 8 * 1024);
      const answer = play => sendJson(res, 200, { ok: true, play: withMatch(play) });
      // A match's seats (2026-12-29): I read the ending, I'm ready for the next game, or something looked wrong.
      if (action === 'checkin') { commanderRuns.checkIn(body); return answer(magic.across.snapshot()); }
      // What one seat says to the other (2026-12-29). Never a move.
      if (action === 'say') return sendJson(res, 200, { ok: true, ...commanderRuns.say(body) });
      if (action === 'note') return sendJson(res, 200, { ok: true, ...commanderRuns.note(body) });
      if (action === 'memory') return sendJson(res, 200, { ok: true, ...commanderRuns.memory({ ...body, remember: body.remember ?? null }) });
      if (action === 'act') return answer(magic.across.act(body.id, body.reply));
      if (action === 'prefs') return answer(magic.across.prefs(body));
      if (action === 'freeze') return answer(magic.across.freeze(body.on));
      if (action === 'flag') return answer(magic.across.flag(body));
      if (action === 'concede') return answer(await magic.across.concede());
      return sendJson(res, 404, { ok: false, error: 'No such move.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // A shared table (2026-12-30). A seat's key goes in the x-table-key header, never the address, and without one only what
  // everybody at the table can see comes back. The deal hands out the keys once.
  if (pathname.startsWith('/api/table/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    const action = pathname.slice('/api/table/'.length), key = req.headers['x-table-key'] || null;
    try {
      if (req.method === 'GET' && action === 'state') { if (key && tables.view().table) tables.sit(key); return sendJson(res, 200, { ok: true, ...tables.view(key, { since: Number(reqUrl.searchParams.get('since')) || 0 }) }); }
      if (req.method === 'GET' && action === 'memory') return sendJson(res, 200, { ok: true, ...tables.memory(key) });
      if (req.method === 'GET' && action === 'talk') return sendJson(res, 200, { ok: true, games: tables.talkHistory() });
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      if (action === 'act') { await tables.act(key, await readJsonBody(req, 64 * 1024)); return sendJson(res, 200, { ok: true }); }
      if (action === 'memory') return sendJson(res, 200, { ok: true, ...tables.memory(key, { remember: (await readJsonBody(req, 16 * 1024)).remember ?? null }) });
      if (action === 'stop') { await tables.stop(key); return sendJson(res, 200, { ok: true }); }
      if (action === 'deal') {
        if (dealingTable) throw new Error('A table is already being dealt.');
        dealingTable = true;
        try {
          const pinned = await pinTable(await readJsonBody(req, 16 * 1024), { workshop, directory: gamesDir, snapshotKnowledge: () => listKnowledge({ domain: 'mtg' }), pinPilot: pinCommanderPilot });
          const { id, operator_key, keys } = tables.start(pinned);
          return sendJson(res, 200, { ok: true, id, operator_key, keys });
        } finally { dealingTable = false; }
      }
      return sendJson(res, 404, { ok: false, error: 'No such move.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // Who sits at the table: what they remember about each other, and the tunnel that lets web apps in (2026-12-31).
  if (pathname === '/api/tunnel' || pathname === '/api/players' || pathname.startsWith('/api/players/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    const id = pathname.slice('/api/players/'.length), post = req.method === 'POST';
    try {
      if (!post && req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      if (pathname === '/api/tunnel') {
        if (!post) return sendJson(res, 200, { ok: true, tunnel: await tunnel.look() });
        const { action } = await readJsonBody(req, 1024);
        if (action === 'open' && !mcpUp) throw new Error('The MCP seats aren’t running, so there is nothing to open. Restart Steve, and look at his window if this stays.');
        if (!['open', 'close', 'install'].includes(action)) throw new Error('A tunnel can be opened, closed or installed.');
        return sendJson(res, 200, { ok: true, tunnel: await tunnel[action]() });
      }
      if (pathname === '/api/players') return post ? sendJson(res, 405, { ok: false, error: 'Method unavailable.' }) : sendJson(res, 200, { ok: true, players: playerMemory.list() });
      if (post) { const { forget, revive } = await readJsonBody(req, 1024); if (revive) playerMemory.revive(id, String(revive)); else playerMemory.forget(id, String(forget ?? '')); }
      return sendJson(res, 200, { ok: true, player: playerMemory.read(id) });
    } catch (error) { return sendJson(res, 400, { ok: false, error: error.message }); }
  }
  if (pathname.startsWith('/api/commander/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    const action = pathname.slice('/api/commander/'.length);
    const answer = fields => sendJson(res, 200, { ok: true, ...fields });
    try {
      if (req.method === 'GET' && action === 'decks') {
        const format = reqUrl.searchParams.get('format') === 'modern' ? 'modern' : 'commander';
        return answer({ format, choices: workshop.deckChoices(format).map(({ path, ...choice }) => choice) });
      }
      if (req.method === 'GET' && action === 'runs') return answer({ runs: commanderRuns.list(), busy: commanderRuns.busy() });
      if (req.method === 'GET' && action === 'export') {
        // One zip of a run's record and game folders, for the flash drive (2026-12-23). Windows' own tar writes zips.
        const { cwd, names, label } = commanderRuns.exportFiles(reqUrl.searchParams.get('run'));
        const zip = path.join(tmpdir(), `${label}-${Date.now()}.zip`);
        const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
        await new Promise((resolve, reject) => execFile(tar, ['-a', '-cf', zip, ...names], { cwd, maxBuffer: 1 << 20 }, err => err ? reject(err) : resolve()));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${label}.zip"`, 'Content-Length': fsSync.statSync(zip).size });
        const stream = fsSync.createReadStream(zip);
        stream.on('close', () => fsSync.rm(zip, { force: true }, () => {}));
        return void stream.pipe(res);
      }
      const memMatch = action.match(/^memory\/([^/]+?)(?:\/(branch|snapshot|restore|clear))?$/u);
      if (memMatch) {
        const deckId = decodeURIComponent(memMatch[1]);
        if (req.method === 'GET' && !memMatch[2]) {
          const branch = reqUrl.searchParams.get('branch') || 'main';
          const rev = reqUrl.searchParams.get('revision');
          return answer({
            branches: listDeckBranches(deckId),
            revisions: listDeckMemoryRevisions({ deckId, branch }),
            snapshot: getDeckMemoryRevision({ deckId, branch, revision: rev == null ? null : Number(rev) }),
          });
        }
        if (req.method === 'POST' && memMatch[2] === 'branch') {
          const body = await readJsonBody(req, 4096);
          return answer({ branch: createDeckMemoryBranch({ deckId, newBranch: body.newBranch, fromBranch: body.fromBranch || 'main', fromRevision: body.fromRevision ?? null }) });
        }
        if (req.method === 'POST' && memMatch[2] === 'snapshot') {
          const body = await readJsonBody(req, 4096);
          return answer({ snapshot: snapshotDeckMemory({ deckId, branch: body.branch || 'main', label: body.label || '' }) });
        }
        if (req.method === 'POST' && memMatch[2] === 'restore') {
          const body = await readJsonBody(req, 4096);
          const restored = restoreDeckMemoryRevision({ deckId, branch: body.branch || 'main', revision: body.revision });
          broadcastBrain();
          return answer({ restored });
        }
        if (req.method === 'POST' && memMatch[2] === 'clear') {
          const body = await readJsonBody(req, 4096);
          const cleared = clearDeckMemory({ deckId, branch: body.branch || 'main' });
          broadcastBrain();
          return answer({ cleared });
        }
      }
      if (req.method === 'POST') {
        // 32 KB: a matrix run names up to 30 decks a side (2026-12-23).
        const body = await readJsonBody(req, 32768);
        if (action === 'deal') {
          const memoryBusy = body.calibration === true ? memoryBusyReason() : '';
          if (memoryBusy) return sendJson(res, 409, { ok: false, error: memoryBusy });
          return answer({ table: await commanderRuns.deal(body) });
        }
        if (action === 'runs') return answer({ run: await commanderRuns.start(body) });
        if (action === 'match') return answer({ run: await commanderRuns.startMatch(body), keys: commanderRuns.seatKeys() });
        if (action === 'stop') return answer({ run: commanderRuns.stop() });
        if (action === 'workshop') return answer({ id: workshop.openStock(body.ref, { format: body.format }).id });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  const workshopRoute = pathname.match(/^\/api\/workshop(?:\/([0-9a-f-]{36})(?:\/(edit|chat|save|deal|recap|game|analysis|train|interview|clear|pool|research|consider|evaluate|playtest|belief|judge|learn|reprocess|learn_all))?)?$/u);
  if (workshopRoute || pathname === '/api/workshop/setup' || pathname === '/api/workshop/import') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Workshop is local only.' });
    }
    const [, id, action] = workshopRoute ?? [];
    try {
      const answer = data => sendJson(res, 200, { ok: true, ...data });
      if (pathname === '/api/workshop/import') {
        if (req.method === 'GET') {
          const reference = reqUrl.searchParams.get('deck');
          const format = reqUrl.searchParams.get('format') === 'modern' ? 'modern' : 'commander';
          if (!reference) return answer({ sources: workshop.importSources(format) });
          const { commanders, marked } = workshop.importOptions(reference);
          return answer({ commanders, marked });
        }
        if (req.method === 'POST') {
          const { reference, commander, format } = await readJsonBody(req, 24 * 1024);
          return answer({ deck: workshop.importDeck(reference, commander, { format }) });
        }
      }
      if (req.method === 'POST' && pathname === '/api/workshop/setup') return answer(await buildWorkshopReferences());
      if (req.method === 'GET' && !action) return answer(id ? { deck: workshop.detail(id) } : { decks: workshop.list(), references: workshopReferences() });
      if (req.method === 'GET' && action === 'analysis') {
        const version = reqUrl.searchParams.get('version');
        return answer({ analysis: workshop.analysis(id, version == null ? null : Number(version)) });
      }
      if (req.method === 'GET' && action === 'pool') return answer({ pool: workshop.pool(id, Object.fromEntries(reqUrl.searchParams)) });
      if (req.method === 'GET' && action === 'research') return answer({ research: workshop.research(id) });
      if (req.method === 'GET' && action === 'game') {
        const game = reqUrl.searchParams.get('game');
        if (!workshop.history(id).some(entry => entry.id === game)) throw new Error('That game does not belong to this deck.');
        const folder = path.join(gamesDir(), game);
        const record = gameConversation(folder);
        return answer({ turns: [...record.turns, ...readReflectionTurns(folder)] });
      }
      if (req.method !== 'POST' || !workshopRoute) return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      const body = await readJsonBody(req, 24 * 1024);
      if (!id) return answer({ deck: workshop.create(body.name, { format: body.format }) });
      if (action === 'edit') return answer({ deck: workshop.change(id, body) });
      if (action === 'consider') return answer({ deck: workshop.decide(id, body) });
      if (action === 'evaluate') return answer({ deck: workshop.evaluate(id, body) });
      if (action === 'playtest') return answer({ deck: workshop.playtest(id, body) });
      if (action === 'belief') return answer({ deck: workshop.linkBelief(id, body) });
      if (action === 'judge') return answer({ deck: workshop.judge(id, body) });
      if (action === 'interview') return answer({ steps: workshop.interview(id) });
      if (action === 'clear') {
        if (chatsInProgress) return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish his current reply.' });
        return answer({ deck: workshop.clearBrew(id, body) });
      }
      if (action === 'chat' || action === 'save') {
        if (chatsInProgress) return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish his current reply.' });
        chatsInProgress++;
        try { return answer({ deck: await workshop[action](id, body) }); }
        finally { chatsInProgress--; }
      }
      if (action === 'deal') {
        if (commanderRuns.isActive()) throw new Error('Wait for the active Commander run.');
        const deck = workshop.resolve(workshopRef(id, body.version));
        const opponent = body.opponent ? workshop.resolve(body.opponent) : deck;
        const run = ['coaching', 'autonomous', 'benchmark'].includes(body.run) ? body.run : 'coaching';
        return answer({ table: await magic.start({ mode: 'knowledge', run_mode: run, launch: true, file: run !== 'benchmark', rules: body.rules !== false,
          tactical_review: body.tactical_review,
          ...(body.opponent_pilot === 'steven' && { opponent: 'steven' }) }, { deck, opponent }) });
      }
      // Learn from this game (2026-12-22): the whole lifecycle, resuming where it stopped. It runs in the background;
      // the card follows it through game_learning updates. reprocess redoes it from a chosen stage, on purpose.
      if (action === 'learn' || action === 'reprocess' || action === 'learn_all') {
        const games = workshop.history(id).map(game => game.id);
        const chosen = action === 'learn_all' ? games.filter(game => (body.games ?? games).includes(game)) : [body.game];
        if (!chosen.length || chosen.some(game => !games.includes(game))) throw new Error('That game does not belong to this deck.');
        const start = game => (action === 'reprocess' ? gameLearning.reprocess(game, String(body.from || 'moments')) : gameLearning.learn(game))
          .catch(error => console.warn(`Learning from ${game}:`, error.message));
        if (action === 'learn_all') {
          // Two at a time: inference runs side by side; shared memory commits one at a time (commit-gate.mjs).
          const queue = [...chosen];
          const worker = async () => { while (queue.length) await start(queue.shift()); };
          Promise.all([worker(), worker()]).catch(() => {});
        } else start(chosen[0]);
        return answer({ deck: workshop.detail(id), started: chosen });
      }
      if (action === 'train') {
        const archived = workshop.archiveBrew(id, { branch: body.branch || 'main' });
        if (archived.upToDate) return answer({ archived, upToDate: true, replayed: true });
        const extracted = await extractMemoryExchange(archived.exchangeId);
        if (!extracted.replayed) broadcastBrain();
        return answer({ archived, ...extracted });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      console.error('[workshop]', action || pathname, error.message);
      return sendJson(res, error.status || 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/magic/decks') {
    if (!isLocalRequest(req)) return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      const deckPath = reqUrl.searchParams.get('path');
      if (deckPath) return sendJson(res, 200, { ok: true, deck: readDeckDetail(deckPath) });
      return sendJson(res, 200, { ok: true, decks: listDecks() });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/magic/brain') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...magicBrainInfo() });
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      const body = await readJsonBody(req, 4 * 1024);
      const next = body.brain === 'openai' ? 'openai' : 'local';
      if (next === 'openai' && !getOpenAiConfig()) throw new Error('Set STEVE_OPENAI_API_KEY in .env.local first.');
      magicBrain = next;
      setChatBrain(next);
      const info = magicBrainInfo();
      broadcast({ type: 'magic_brain', ...info });
      broadcastBrain(); // the chat panel's "next reply" changes with it when chat follows the Table
      return sendJson(res, 200, { ok: true, ...info });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // Whether meaning search can run and how much of the library it covers; asking also indexes what is missing (2026-12-22).
  if (pathname === '/api/magic/meaning-status' && req.method === 'GET') {
    const status = memoryIndexStatus();
    if (status.missing && status.model && !status.indexing) refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message));
    return sendJson(res, 200, { ok: true, status });
  }
  if (pathname === '/api/magic/recall-config') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, config: getMagicRecallConfig() });
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      const body = await readJsonBody(req, 8 * 1024);
      const config = saveMagicRecallConfig(body || {});
      return sendJson(res, 200, { ok: true, config });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // Steve's record for the Stats tab, counted fresh from the filed games and scores (read-only).
  if (['/api/magic/experiments', '/api/magic/memory-source'].includes(pathname)) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    if (req.method === 'POST' && pathname.endsWith('/experiments')) {
      const body = await readJsonBody(req, 1024);
      if (replayWorker?.running) return sendJson(res, 409, { ok: false, error: 'A replay is already running.' });
      const repeats = body?.repeats ?? 3;
      if (!Number.isInteger(repeats) || repeats < 2 || repeats > 20) {
        return sendJson(res, 400, { ok: false, error: 'Choose 2 to 20 repeats.' });
      }
      const args = ['--env-file-if-exists=../../.env.local', '--env-file-if-exists=.env.local', 'tools/replay-decisions.mjs'];
      if (body?.game != null) {
        const source = replaySource(body.game, gamesDir(), { decisions: true });
        const decision = source?.decisions.find(row => row.n === body.decision);
        if (!decision?.replayable) return sendJson(res, 400, { ok: false, error: 'Choose a recorded model decision with a full prompt and seat state.' });
        const { model, provider } = source.meta;
        if (!model || !['openai', 'local'].includes(provider)) {
          return sendJson(res, 400, { ok: false, error: 'This game has no recorded model provider.' });
        }
        args.push('--game', body.game, '--decisions', String(decision.n), '--recorded-decision', '--brain', provider, '--model', model);
      } else {
        args.push('--game', openingCase.game, '--decisions', '3,4', '--opening-matrix', '--brain', 'openai', '--model', 'gpt-5.6-terra');
      }
      const output = path.join(experimentDirectory(), randomUUID());
      args.push('--repeats', String(repeats), '--out', output);
      replayWorker = { id: path.basename(output), running: true };
      execFile(process.execPath, args, { cwd: path.resolve(__dirname, '..'), windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, error => {
        replayWorker.running = false;
        if (error) replayWorker.error = `Replay worker exited (${error.code ?? 'unknown error'}).`;
      });
      return sendJson(res, 202, { ok: true, worker: replayWorker });
    }
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      if (pathname.endsWith('/experiments')) {
        const id = reqUrl.searchParams.get('id');
        const game = reqUrl.searchParams.get('game');
        if (game != null) {
          const source = replaySource(game, gamesDir(), { decisions: true });
          return sendJson(res, source ? 200 : 404, { ok: Boolean(source), decisions: source?.decisions });
        }
        if (!id) return sendJson(res, 200, { ok: true, opening: openingCase, worker: replayWorker,
          experiments: listExperiments(), games: replayGames() });
        const trials = readExperiment(id);
        return sendJson(res, trials ? 200 : 404, { ok: Boolean(trials), trials });
      }
      const params = reqUrl.searchParams;
      const memory = getDb().prepare(`
        SELECT fact_id, fact, provenance, activity_refs_json, source_turn_ids FROM deck_memory_revision_items
        WHERE deck_id = ? AND branch = ? AND revision = ? AND fact_id = ?
      `).get(params.get('deck') ?? '', params.get('branch') ?? '', Number(params.get('revision')), Number(params.get('id')));
      return sendJson(res, 200, { ok: true, memory: memory ?? null });
    } catch (error) {
      return sendJson(res, 500, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/magic/stats') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    try {
      // Off until deck stats are used (Brad, 2026-12-26): counting them opens every recorded game.
      if (process.env.MAGIC_DECK_STATS !== 'on') return sendJson(res, 200, { ok: false, off: true, error: 'Deck stats are off while the harness is being tuned. His game records are safe.' });
      const deck = reqUrl.searchParams.get('deck') || null;
      return sendJson(res, 200, { ok: true, ...magicStats({ deck, games: (await readGameStats()).filter(g => !playedByBrad(g.meta)) }) });
    } catch (error) {
      return sendJson(res, 500, { ok: false, error: error.message });
    }
  }
  // The harness report in the Laboratory (2026-12-23, step C). GET builds it in a worker and keeps it 60 s; a label
  // (POST review) is written to data/magic/harness-review.json; POST import takes a run zip from the laptop's Export.
  if (pathname === '/api/magic/harness' || pathname.startsWith('/api/magic/harness/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/magic/harness') {
        const env = /^[\d,]+$/u.test(reqUrl.searchParams.get('env') ?? '') ? reqUrl.searchParams.get('env') : null;
        const source = ['local', 'imports'].includes(reqUrl.searchParams.get('source')) ? reqUrl.searchParams.get('source') : 'all';
        const key = `${env}|${source}`;
        const hit = harnessCache.get(key);
        if (hit && Date.now() - hit.at < 60_000 && reqUrl.searchParams.get('fresh') !== '1') return sendJson(res, 200, { ok: true, report: hit.report });
        const out = await new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./magic/harness-lab-worker.mjs', import.meta.url), { workerData: { query: { env, source } } });
          worker.once('message', resolve);
          worker.once('error', reject);
        });
        if (!out.ok) return sendJson(res, 500, { ok: false, error: out.error });
        harnessCache.set(key, { at: Date.now(), report: out.report });
        return sendJson(res, 200, { ok: true, report: out.report });
      }
      if (req.method === 'POST' && pathname === '/api/magic/harness/review') {
        const body = await readJsonBody(req, 4096);
        const review = saveReview(body.key, body.verdict ?? null, { note: body.note ?? '' });
        harnessCache.clear();
        return sendJson(res, 200, { ok: true, key: body.key, review });
      }
      if (req.method === 'POST' && pathname === '/api/magic/harness/import') {
        const name = String(req.headers['x-file-name'] ?? 'import.zip').replace(/[^\w.-]+/gu, '-');
        if (!/\.zip$/iu.test(name)) return sendJson(res, 400, { ok: false, error: 'Bring a .zip from a run\'s Export at the Table.' });
        const zip = path.join(tmpdir(), `steve-import-${Date.now()}-${name}`);
        let total = 0;
        const out = fsSync.createWriteStream(zip);
        try {
          for await (const chunk of req) {
            total += chunk.length;
            if (total > 512 * 1024 * 1024) throw new Error('That zip is over 512 MB.');
            if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
          }
          await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
          const result = importExport(zip, { name: name.replace(/\.zip$/iu, '') });
          harnessCache.clear();
          return sendJson(res, 200, { ok: true, ...result });
        } finally {
          out.destroy();
          fsSync.rm(zip, { force: true }, () => {});
        }
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // Track records (M-14): per deck, what recall did with each memory, read from the game records (GET only). The
  // "did he follow it?" check was retired the same day (Brad: "that's theater").
  if (pathname === '/api/magic/track-records') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    try {
      if (req.method === 'GET') {
        const decks = trackedDecks(gamesDir());
        const deckId = reqUrl.searchParams.get('deck') || decks[0]?.deck_id || null;
        if (!deckId) return sendJson(res, 200, { ok: true, decks, records: null });
        const memories = getDb().prepare(`SELECT id, fact, category, confidence, status, activity_refs_json FROM ltm_facts
          WHERE deck_id = ? AND generation = 2 AND status = 'active' ORDER BY id`).all(deckId)
          .map(({ activity_refs_json, ...m }) => ({ ...m, from_play: String(activity_refs_json || '').includes('"magic_play"') }));
        const records = trackRecords({ dir: gamesDir(), deckId, memories, scores: readScores(), ledger: readLessons(lessonsFile()),
          knowledge: listKnowledge({ domain: 'mtg' }) });
        return sendJson(res, 200, { ok: true, decks, records });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/magic/scores') {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    try {
      if (req.method === 'GET') {
        const all = readScores();
        const gameId = reqUrl.searchParams.get('game');
        return sendJson(res, 200, {
          ok: true,
          scores: gameId ? latestScoresForGame(all, gameId) : all,
          summary: summarizeScores(all),
        });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      const body = await readJsonBody(req, 8 * 1024);
      const entry = appendScore(body);
      const all = readScores();
      const scores = latestScoresForGame(all, entry.game);
      const summary = summarizeScores(all);
      broadcast({ type: 'magic_scores_update', game: entry.game, scores, summary });
      return sendJson(res, 200, { ok: true, entry, scores, summary });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  // The table itself: state and controls, local only (the cockpit, or play.mjs on this machine).
  const magicApi = pathname.match(/^\/api\/magic\/(state|choices|plans|history|planner|observation|recent|games|pause|resume|step|stop|review|decision|chat|memory-use)$/u);
  if (magicApi) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'The table is local only.' });
    }
    const what = magicApi[1];
    try {
      if (req.method === 'GET') {
        const table = magic.snapshot();
        if (what === 'state') return sendJson(res, 200, { ok: true, ...table });
        if (what === 'choices') return sendJson(res, 200, { ok: true, pending: table.pending });
        if (what === 'plans') return sendJson(res, 200, { ok: true, ledger: table.ledger, plans: magic.history()?.plans ?? [] });
        if (what === 'observation') return sendJson(res, 200, { ok: true, observation: magic.observation() });
        if (what === 'recent') return sendJson(res, 200, { ok: true, games: listRecentGames(gamesDir()) });
        if (what === 'history' || what === 'planner') {
          const id = reqUrl.searchParams.get('id');
          if (id && !/^[0-9_-]+_[a-z]+$/u.test(id)) return sendJson(res, 400, { ok: false, error: 'That is not a game id.' });
          const history = magic.history(id || null, { includeFinalLedger: what === 'planner' });
          if (what === 'planner') {
            const selected = reqUrl.searchParams.get('n');
            if (selected != null && !/^[1-9][0-9]*$/u.test(selected)) return sendJson(res, 400, { ok: false, error: 'That is not a decision number.' });
            if (!history) return sendJson(res, 404, { ok: false, error: 'No such game.' });
            return sendJson(res, 200, { ok: true, ...plannerAudit(history, selected == null ? null : Number(selected),
              { tactical: tacticalMode(reqUrl.searchParams.get('tactical') ?? DEFAULT_TACTICAL_REVIEW) }) });
          }
          return history ? sendJson(res, 200, { ok: true, ...history }) : sendJson(res, 404, { ok: false, error: 'No such game.' });
        }
        return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      const body = await readJsonBody(req, 64 * 1024);
      if (what === 'games') {
        if (commanderRuns.isActive()) throw new Error('Wait for the active Commander run.');
        return sendJson(res, 202, { ok: true, ...(await magic.start(body)) });
      }
      if (what === 'pause') return sendJson(res, 200, { ok: true, ...magic.pause(body.game_id) });
      if (what === 'resume') return sendJson(res, 200, { ok: true, ...magic.resume(body.game_id) });
      if (what === 'step') return sendJson(res, 200, { ok: true, ...magic.step() });
      if (what === 'stop') return sendJson(res, 200, { ok: true, ...magic.stop() });
      if (what === 'review') return sendJson(res, 200, { ok: true, ...magic.setReview(body.on) });
      if (what === 'decision') return sendJson(res, 200, { ok: true, ...magic.decide(body) });
      if (what === 'chat') return sendJson(res, 200, { ok: true, ...(await magic.chat(body.message, body.target)) });
      // The memory inspector's consistency reading, on GPT. Written to the game's own folder only.
      if (what === 'memory-use') {
        const cfg = getOpenAiConfig();
        if (!cfg) throw new Error('Reading memory use needs STEVE_OPENAI_API_KEY in .env.local.');
        const call = ({ messages, maxTokens }) => callOpenAiChat({ messages, maxTokens: Math.max(Number(maxTokens) || 0, 2000), timeoutMs: 180000, json: true }, cfg);
        return sendJson(res, 200, { ok: true, ...(await judgeMemoryUse({ dir: gamesDir(), id: String(body.id || ''), callModel: call, model: cfg?.chatModel ?? null })) });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  const memoryExchange = pathname.match(/^\/api\/memory\/exchanges(?:\/([1-9][0-9]*)(\/extract)?)?$/u);
  const memoryLink = pathname.match(/^\/api\/memory\/links(?:\/([1-9][0-9]*)(\/review)?)?$/u);
  const memoryMerge = pathname.match(/^\/api\/memory\/merges\/([1-9][0-9]*)\/review$/u);
  const memoryRevive = pathname.match(/^\/api\/memory\/([1-9][0-9]*)\/revive$/u);
  if (pathname === '/api/memory/library' || pathname === '/api/memory/episodes' || memoryExchange || memoryLink || memoryMerge || memoryRevive) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Memory controls are available locally.' });
    }
    if (req.method === 'GET' && pathname === '/api/memory/library') {
      const deckId = reqUrl.searchParams.get('deckId') || null;
      const branch = reqUrl.searchParams.get('branch') || 'main';
      const revParam = reqUrl.searchParams.get('revision');
      const pinnedRevision = revParam != null && revParam !== '' ? Number(revParam) : null;
      const memories = listMemoryLibrary({ includeRecallHistory: true, deckId, memoryBranch: branch, pinnedRevision });
      const scopedIds = new Set(memories.map(m => m.id));
      // A link from this view to a memory that lives elsewhere (a deck's memory and a general one) brings that
      // memory along as a guest, so the link has both ends on the map. A pinned revision stays as it was.
      const touching = listMemoryLinks().filter(l => scopedIds.has(l.from) || scopedIds.has(l.to));
      if (pinnedRevision == null) {
        memories.push(...listGuestMemories(touching.flatMap(l => [l.from, l.to]).filter(id => !scopedIds.has(id))));
      }
      const shownIds = new Set(memories.map(m => m.id));
      const allLinks = touching.filter(l => shownIds.has(l.from) && shownIds.has(l.to));
      const allMerges = deckId ? [] : listMemoryMerges();
      const allReplaced = deckId ? [] : listReplacedMemories();
      const allRetired = listRetiredMemories().filter(r => (r.deck_id || null) === deckId && (!deckId || (r.memory_branch || 'main') === branch));
      return sendJson(res, 200, {
        ok: true,
        scope: { deckId, branch, revision: pinnedRevision },
        memories,
        proposals: listProposals('pending', 50, { deckId, memoryBranch: branch }),
        facts: listActiveFacts(100, { deckId, memoryBranch: branch }),
        recallWindow: MEMORY_RECALL_WINDOW,
        links: allLinks,
        merges: allMerges,
        replaced: allReplaced,
        findingLinks: isSuggestingLinks(),
        linkPass: linkPassStatus(),
        retired: allRetired,
      });
    }
    if (memoryRevive) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      try {
        const body = await readJsonBody(req, 4096).catch(() => ({}));
        assertFactScope(getDb(), Number(memoryRevive[1]), { deckId: body.deckId ?? null, memoryBranch: body.branch || 'main' });
        const result = reviveMemory(Number(memoryRevive[1]));
        updateMemoryIndex();
        broadcastBrain();
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        return sendJson(res, error.status || 400, { ok: false, error: error.message });
      }
    }
    if (memoryMerge) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      try {
        const { decision } = await readJsonBody(req);
        const merge = reviewMemoryMerge(Number(memoryMerge[1]), decision);
        if (merge.merged) {
          updateMemoryIndex();
          broadcastBrain();
        }
        return sendJson(res, 200, { ok: true, merge, merges: listMemoryMerges() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }
    if (memoryLink) {
      // Links are suggested by Find links & merges, after a review, or by consolidation; here you review, add or remove them.
      const [, id, review] = memoryLink;
      try {
        if (req.method === 'POST' && id && review) {
          const { decision } = await readJsonBody(req);
          const link = reviewMemoryLink(Number(id), decision);
          return sendJson(res, 200, { ok: true, link, links: listMemoryLinks() });
        }
        if (req.method === 'DELETE' && id && !review) {
          removeMemoryLink(Number(id));
          return sendJson(res, 200, { ok: true, links: listMemoryLinks() });
        }
        if (req.method === 'POST' && !id) {
          const link = addMemoryLink(await readJsonBody(req));
          return sendJson(res, 200, { ok: true, link, links: listMemoryLinks() });
        }
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
      return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
    }
    if (memoryExchange) {
      const [, id, extract] = memoryExchange;
      const scope = {
        deckId: reqUrl.searchParams.get('deckId') || null,
        memoryBranch: reqUrl.searchParams.get('branch') || 'main',
      };
      if (req.method === 'GET' && !id) return sendJson(res, 200, { ok: true, ...listMemoryExchanges(scope) });
      if (req.method === 'GET' && !extract) {
        try {
          assertExchangeScope(getDb(), Number(id), scope);
          const exchange = getMemoryExchange(Number(id));
          return exchange ? sendJson(res, 200, { ok: true, exchange })
            : sendJson(res, 404, { ok: false, error: 'That saved conversation was not found.' });
        } catch (error) {
          return sendJson(res, error.status || 400, { ok: false, error: error.message });
        }
      }
      if (req.method === 'DELETE' && id && !extract) {
        try {
          const body = await readJsonBody(req, 4096).catch(() => ({}));
          const delScope = { deckId: body.deckId ?? scope.deckId, memoryBranch: body.branch || scope.memoryBranch };
          assertExchangeScope(getDb(), Number(id), delScope);
          return sendJson(res, 200, { ok: true, ...deleteMemoryExchange(Number(id)) });
        } catch (error) {
          return sendJson(res, error.status || 400, { ok: false, error: error.message });
        }
      }
      if (req.method === 'POST' && extract) {
        try {
          const body = await readJsonBody(req, 4096).catch(() => ({}));
          const exScope = { deckId: body.deckId ?? scope.deckId, memoryBranch: body.branch || scope.memoryBranch };
          assertExchangeScope(getDb(), Number(id), exScope);
          // A game's lessons come from its lifecycle: Extract runs it (resuming where it stopped), and Extract again
          // reprocesses its lessons. It runs in the background; the conversation shows as extracting until it is done.
          const game = gameOfExchange(Number(id));
          if (game) {
            (body.again === true ? gameLearning.reprocess(game, 'extracted', { through: 'extracted' }) : gameLearning.learn(game, { through: 'extracted' }))
              .then(() => broadcastBrain()).catch(error => console.warn(`Learning from ${game}:`, error.message));
            return sendJson(res, 202, { ok: true, exchange: { ...getMemoryExchange(Number(id)), status: 'processing' }, learning: gameLearning.status(game) });
          }
          const result = await extractMemoryExchange(Number(id), { again: body.again === true });
          if (!result.replayed) broadcastBrain();
          return sendJson(res, result.exchange.status === 'processing' ? 202 : 200, { ok: true, ...result });
        } catch (error) {
          return sendJson(res, error.status || 400, { ok: false, error: error.message });
        }
      }
    }
    if (req.method === 'POST' && pathname === '/api/memory/episodes') {
      try {
        const { turnId, title, summary } = await readJsonBody(req);
        const memory = keepEpisode(turnId, title, summary);
        updateMemoryIndex();
        broadcastBrain();
        return sendJson(res, 200, { ok: true, memory });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }
    return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, {
      state,
      clients: getClientCounts(),
    });
  }
  if (req.method === 'GET' && pathname === '/api/brain') {
    return sendJson(res, 200, { ok: true, brain: getBrainSnapshot() });
  }
  if (req.method === 'GET' && pathname === '/api/training-exchanges') {
    return sendJson(res, 200, { ok: true, exchanges: listTrainingExchanges() });
  }
  if (req.method === 'POST' && pathname === '/api/chat/clear') {
    try {
      const { disposition, expected_turn_id } = await readJsonBody(req);
      if (chatsInProgress || isSleepRunning()) {
        return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish before clearing the exchange.' });
      }
      const result = clearActiveExchange({ disposition, expectedTurnId: expected_turn_id });
      if (!result.ok) return sendJson(res, result.conflict ? 409 : 400, result);
      broadcastBrain();
      return sendJson(res, 200, { ...result, brain: getBrainSnapshot() });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message || 'Could not clear the exchange.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/chat') {
    let streaming = false;
    let turnStarted = false;
    const controller = new AbortController();
    const disconnected = () => {
      if (res.writableEnded) return;
      controller.abort();
    };
    const sendEvent = (event, data) => {
      if (!res.destroyed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.on('close', disconnected);
    try {
      const body = await readJsonBody(req);
      if (chatsInProgress) return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish his current reply.' });
      streaming = body.stream === true;
      if (streaming) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
      }
      chatsInProgress++;
      turnStarted = true;
      const result = await runGovernedTurn({
        message: body.message,
        openingContextId: body.opening_context_id,
        retryId: body.retry_id,
        speaker: body.speaker || 'Brad',
        thinking: body.thinking,
        thinkingEffort: body.thinking_effort,
        signal: controller.signal,
        onProgress: streaming ? (event) => {
          if (event.type !== 'appraised') sendEvent(event.type, event);
        } : undefined,
        onBrainUpdate: broadcastBrain,
      });
      if (!result.ok && result.retryable) broadcastBehavior(result.traceId);
      if (streaming) {
        sendEvent('done', { ...result, brain: getBrainSnapshot() });
        return res.end();
      }
      return sendJson(res, result.ok ? 200 : 502, { ...result, brain: getBrainSnapshot() });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (streaming && res.headersSent) {
        sendEvent('error', { error: err.message || 'Chat request failed.' });
        return res.end();
      }
      return sendJson(res, 400, { ok: false, error: err.message || 'Invalid chat request.' });
    } finally {
      if (turnStarted) chatsInProgress--;
      res.off('close', disconnected);
    }
  }
  if (req.method === 'GET' && pathname === '/api/activities') {
    return sendJson(res, 200, { ok: true, activities: listActivities(), activity: getCurrentActivity() });
  }
  if (req.method === 'POST' && pathname === '/api/activity') {
    try {
      const body = await readJsonBody(req);
      const activity = changeActivity({ activityId: body.activity_id, action: body.action,
        payload: body.payload, end: body.end === true, expectedContextId: body.expected_context_id });
      broadcastBrain();
      return sendJson(res, 200, { ok: true, activity, brain: getBrainSnapshot() });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message || 'Invalid activity request.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/sleep') {
    if (chatsInProgress) return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish replying before running Sleep.' });
    const result = await runSleepCycle({ trigger: 'manual' });
    broadcastBrain();
    return sendJson(res, result.ok ? 200 : 400, { ...result, brain: getBrainSnapshot() });
  }
  if (req.method === 'POST' && pathname === '/api/proposals/review') {
    try {
      const body = await readJsonBody(req);
      const allowExtraction = isLocalRequest(req) && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`);
      const scope = { deckId: body.deckId ?? null, memoryBranch: body.branch || 'main' };
      assertProposalScope(getDb(), body.id, scope);
      const result = reviewProposal(body.id, body.decision, { allowExtraction });
      if (result.forbidden) return sendJson(res, 403, { ok: false, error: result.error });
      const indexed = result.admittedFact ? refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message)) : null;
      broadcastBrain();
      if (result.ok && !result.replayed) afterReview(result.proposalId, indexed);
      return sendJson(res, result.ok ? 200 : 400, {
        ...result,
        proposals: listProposals('pending', 50, scope),
        facts: listActiveFacts(100, scope),
        brain: getBrainSnapshot(),
      });
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, error: error.message || 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/facts') {
    try {
      const body = await readJsonBody(req);
      const scope = { deckId: body.deckId ?? null, memoryBranch: body.branch || 'main' };
      const fact = admitFact({
        key: body.key,
        fact: body.fact,
        category: body.category || 'general',
        provenance: 'operator_confirmed',
        confidence: 1.0,
        deckId: scope.deckId,
        memoryBranch: scope.memoryBranch,
        deckVersion: body.deckVersion ?? null,
        cardNames: Array.isArray(body.cardNames) ? body.cardNames : [],
      });
      if (!fact) return sendJson(res, 400, { ok: false, error: 'Both key and fact are required.' });
      updateMemoryIndex();
      broadcastBrain();
      return sendJson(res, 200, { ok: true, fact, facts: listActiveFacts(100, scope), brain: getBrainSnapshot() });
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, error: error.message || 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/facts/supersede') {
    try {
      const body = await readJsonBody(req);
      const scope = { deckId: body.deckId ?? null, memoryBranch: body.branch || 'main' };
      assertFactScope(getDb(), body.id, scope);
      const ok = supersedeFactById(body.id);
      broadcastBrain();
      return sendJson(res, ok ? 200 : 404, { ok, facts: listActiveFacts(100, scope), brain: getBrainSnapshot() });
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, error: error.message || 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/llm/config') {
    try {
      const body = await readJsonBody(req);
      if (body.chatBrain === 'openai' && !getOpenAiConfig()) {
        return sendJson(res, 400, { ok: false, error: 'Set STEVE_OPENAI_API_KEY in .env.local to chat on OpenAI.' });
      }
      saveLlmConfig(body);
      broadcastBrain();
      return sendJson(res, 200, { ok: true, brain: getBrainSnapshot() });
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/llm/test') {
    try {
      const body = await readJsonBody(req);
      const result = await fetchUnslothModels(body);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err.message || String(err), models: [] });
    }
  }

  if (req.method === 'GET' && pathname === '/vendor/workshop/plotly.js') {
    return serveFile(res, path.join(ROOT_DIR, 'node_modules', 'plotly.js-dist-min'), 'plotly.min.js');
  }
  if (req.method === 'GET' && pathname === '/vendor/workshop/cytoscape.mjs') {
    return serveFile(res, path.join(ROOT_DIR, 'node_modules', 'cytoscape', 'dist'), 'cytoscape.esm.min.mjs');
  }
  // The server files the cockpit imports. One missing file stops every cockpit page (2026-12-29 to 30).
  const BROWSER_MODULES = ['block-assignment.mjs', 'combat-restriction.mjs'];
  if (req.method === 'GET' && BROWSER_MODULES.some(file => pathname === `/server/magic/${file}`)) {
    return serveFile(res, path.join(__dirname, 'magic'), path.basename(pathname));
  }

  if (req.method === 'GET') {
    const cleanRel = pathname.replace(/^\/+/, '');
    return serveFile(res, PUBLIC_DIR, cleanRel);
  }

  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Method Not Allowed');
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  ws.role = 'unknown';
  clients.add(ws);

  ws.send(
    JSON.stringify({
      type: 'init',
      bootId: BOOT_ID,
      state,
      brain: getBrainSnapshot(),
      magic: magic.snapshot(),
      clients: getClientCounts(),
    }),
  );

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON message.' }));
      return;
    }

    if (msg.type === 'hello') {
      ws.role = ['controls', 'agent'].includes(msg.role) ? msg.role : 'unknown';
      broadcast({ type: 'presence', state });
      return;
    }

  });

  ws.on('close', () => {
    clients.delete(ws);
    broadcast({ type: 'presence', state });
  });
});

const mcpServer = createMcpServer(createMcpSeats({ instance: BOOT_ID, tables: tableDoor(tables), duel: duelDoor({ across: magic.across, runs: commanderRuns }) }));
mcpServer.on('error', error => { mcpUp = false; console.error(`MCP seats are off: ${error.message}`); });
mcpServer.listen(MCP_PORT, '127.0.0.1', () => { mcpUp = true; console.log(`  MCP seats: http://127.0.0.1:${MCP_PORT}/mcp`); });

server.listen(PORT, HOST, () => {
  const baseUrl = `http://${HOST}:${PORT}`;
  console.log(`Magic Steve server listening at ${baseUrl}`);
  console.log(`  Cockpit: ${baseUrl}/controls`);
});
