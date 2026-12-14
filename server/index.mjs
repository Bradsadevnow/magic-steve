import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  admitFact,
  clearActiveExchange,
  getActiveStmTurns,
  getConversationTitle,
  getContextPressure,
  getIdentityAnchors,
  getIdentityContext,
  getLatestIdentityRevision,
  getPublicLlmConfig,
  getRecentDreams,
  getRecentReceipts,
  closeMemoryStore,
  DATA_DIR,
  getDb,
  initMemoryStore,
  listActiveFacts,
  listProposals,
  listTrainingExchanges,
  reviewProposal,
  saveLlmConfig,
  supersedeFactById,
  listAffectHistory,
} from './memory.mjs';
import { AFFECT_BASELINE, applyAffectShift, getAffectMoodLabel, getAffectState, initAffect, resetAffectForGame } from './affect.mjs';
import { appraiseTurn, moodFromAppraisal } from './appraisal.mjs';
import { fetchUnslothModels, getChatConfig } from './llm.mjs';
import { isSleepRunning, runSleepCycle } from './sleep.mjs';
import { getDreamConsole } from './dream-preview.mjs';
import { getBedtime, getConsolidation, listDreamMoons, onRunDream, onRunStep, reviewIdentityProposal, startConsolidation } from './consolidation.mjs';
import { anchorImagePath, getImaginationSnapshot, isFleshingOut, paintImaginationAnchor, seedImaginationFromDreams, startFleshOut, startPaintAnchors } from './imagination.mjs';
import { dealDaydream, getDaydream, playDaydream, redrawDaydreamHand } from './daydream.mjs';
import { deleteShow, getShowConsole, queueShowForDream, scenePicturePath, startPainting, startShow } from './dream-show.mjs';
import { deleteSnapshot, listSnapshots, restoreSnapshot, takeSnapshot } from './memory-snapshots.mjs';
import { deleteMemoryExchange, extractMemoryExchange, getMemoryExchange, listMemoryExchanges } from './memory-extraction.mjs';
import { debriefGame, talkAtTable } from './magic/debrief.mjs';
import net from 'node:net';
import { gamesDir, readGames } from './magic/record.mjs';
import { summarize } from './magic/summarize.mjs';
import { createMagicRuntime } from './magic/runtime.mjs';
import { lessonFor, lessonsFile, readLessons } from './magic/lessons.mjs';
import { appendScore, latestScoresForGame, readScores, summarizeScores } from './magic/scores.mjs';
import { groundingStatus, listLessons, startGrounding } from './magic/lesson-checks.mjs';
import { closeReview, decisionUnderReview, reviewTalk, reviewTranscript } from './magic/review.mjs';
import { cardArt, cardInfo } from './magic/card-art.mjs';
import { listDecks, readDeckDetail } from './magic/decks.mjs';
import { callOpenAiChat, callUnslothChat, getOpenAiConfig, resolveActiveModel } from './llm.mjs';
import { getConversationPrompt, getLastPrompt, runGovernedTurn } from './turn.mjs';
import { getConversationActivity, getCurrentActivity, changeActivity, listActivities, listStarterDraws } from './activities.mjs';
import { getPremiseDeckConfig, savePremiseDeckConfig } from './premise-deck.mjs';
import { getStarterDeckConfig, saveStarterDeckConfig } from './starter-deck.mjs';
import { getBehaviorDetail, getToolReceipt, latestCommittedBehaviorTurn, listBehaviorTurns, listToolReceipts, recordBehaviorEvent, recoverBehaviorTurns, saveBehaviorFeedback } from './behavior.mjs';
import { applyDeckAction, setToolFrozen, toolState, undoToolReceipt } from './tools/runtime.mjs';
import { keepEpisode, listMemoryLibrary, MEMORY_RECALL_WINDOW, prepareMemoryQuery, refreshMemoryIndex, searchMemories } from './memory-recall.mjs';
import { addMemoryLink, isSuggestingLinks, linkAfterReview, linkPassStatus, listMemoryLinks, listMemoryMerges, listReplacedMemories, removeMemoryLink, reviewMemoryLink, reviewMemoryMerge, startLinkPass } from './memory-links.mjs';
import { listRetiredMemories, reviveMemory } from './memory-sleep.mjs';
import { applyKnowledgeOp, getDomainTree, getKnowledgeNode, listDomains, recordApplication } from './knowledge.mjs';
import { ensureMtgDomain } from './knowledge-domains/mtg.mjs';
import { admitKnowledgeFromEvidence } from './knowledge-admission.mjs';
import { buildMtgKnowledgeQuery, recallKnowledge } from './knowledge-recall.mjs';

initMemoryStore();
ensureMtgDomain();
initAffect();
recoverBehaviorTurns();

/** Start unified consolidation after extraction: the cockpit and stage both follow. */
function startBedtime(trigger = 'extract') {
  const started = startConsolidation({ trigger });
  if (started.busy) return started;
  console.log(`Consolidation run #${started.runId} started (${trigger}).`);
  started.done.then(run => {
    updateMemoryIndex();
    broadcastBrain();
    broadcast({ type: 'bedtime_wake', run });
  });
  return started;
}

/** Why memory can't be swapped out right now, or '' if it can. */
function memoryBusyReason() {
  if (getConsolidation().running) return 'Steve is consolidating.';
  if (isSuggestingLinks()) return 'Steve is finding links.';
  if (isFleshingOut()) return 'Steve is fleshing out his imagination.';
  if (isSleepRunning()) return 'Steve is sleeping on his notes.';
  return '';
}

function updateMemoryIndex() {
  refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message));
}

updateMemoryIndex();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const PORT = Number(process.env.PORT || 3737);
/** Changes on every restart. */
const BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const HOST = process.env.HOST || '127.0.0.1';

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
let deckCockpit = null;
// Dream Theater: every consolidation dream gets a storybook; Brad starts each one himself.
onRunDream(dreamId => queueShowForDream(dreamId));
// Each step of a run reaches the cockpit as it happens, so bedtime plays out live.
onRunStep(() => broadcastBrain());
let chatsInProgress = 0;

/** Files a finished game: its postgame runs as a real turn and the conversation is saved for review.
 * Only this server writes Steve's database. Bedtime and one-reply-at-a-time apply as in chat. */
async function fileMagicGame(id) {
  if (chatsInProgress) throw Object.assign(new Error('Wait for Steve to finish his current reply.'), { status: 409 });
  chatsInProgress++;
  try {
    const filed = await debriefGame(path.join(gamesDir(), id), { runTurn: runGovernedTurn, onBrainUpdate: broadcastBrain });
    if (!filed.alreadyFiled) broadcastBrain();
    return { ok: true, ...filed };
  } finally {
    chatsInProgress--;
  }
}

// The Magic table's runtime: one live game, its controls and its records (server/magic/runtime.mjs).
let magicBrain = 'local';
const magicBrainInfo = () => ({ brain: magicBrain, hasOpenAi: Boolean(getOpenAiConfig()) });
const magic = createMagicRuntime({
  onUpdate: table => broadcast({ type: 'magic_update', table }),
  fileGame: id => fileMagicGame(id),
  resolveModel: () => (magicBrain === 'openai' ? (getOpenAiConfig()?.chatModel || 'gpt-5.6-terra') : resolveActiveModel()),
  callModel: ({ messages, temperature, maxTokens }) => {
    const budget = Math.max(Number(maxTokens) || 0, 4096);
    if (magicBrain === 'openai') {
      const cfg = getOpenAiConfig();
      if (!cfg) throw new Error('Set STEVE_OPENAI_API_KEY in .env.local to use OpenAI.');
      return callOpenAiChat({ messages, maxTokens: budget, timeoutMs: 120000, enableThinking: true, json: true }, cfg);
    }
    return callUnslothChat({
      messages,
      temperature,
      maxTokens: budget,
      enableThinking: true,
      timeoutMs: 120000,
    });
  },
  log: m => console.log(`[magic] ${m}`),
  // The Memory rung: the chat's own search over his reviewed memories, by words and meaning. No appraisal and no
  // mood: feelings shading recall belong to the Affect rung. Read-only; nothing recalled is saved again.
  recall: async text => {
    const vector = await Promise.race([prepareMemoryQuery(text).catch(() => null), new Promise(resolve => setTimeout(resolve, 1500, null))]);
    const found = searchMemories(text, null, vector, null);
    // Each memory carries its standing as a lesson: source, check against the record, track record (lessons.mjs).
    const rows = readLessons(lessonsFile());
    return { ...found, memories: found.memories.map(memory => ({ ...memory, lesson: lessonFor(memory, rows) })) };
  },
  recallKnowledge: async ({ p, ledger, row, gameId }) => {
    const query = buildMtgKnowledgeQuery({ p, ledger });
    const found = recallKnowledge(query);
    for (const n of found.nodes) {
      try {
        recordApplication({ node_id: n.id, revision: n.revision, domain: 'mtg', ref_id: `${gameId}:d${row.n}`, retrieved: 1 });
      } catch { /* best-effort tracking */ }
    }
    return found;
  },
  // The game mind is per game (Brad, 2026-12-13): it starts from rest, and each finished game turn is appraised like a
  // chat turn is, moving posture, momentum and confidence. Decisions never see it until the Affect rung.
  mind: {
    reset: () => { const state = resetAffectForGame(); broadcastBrain(); return state; },
    appraise: async ({ turn, text, game }) => {
      if (getBedtime().running) return { appraisal: { status: 'asleep' }, state: getAffectState() };
      const activity = { label: 'Magic game', context: { summary: `Playing Magic: ${game.deck} vs ${game.opponent_deck}, in the middle of the game. The latest event is the Table's account of game turn ${turn}; the game is not over.` } };
      const appraisal = await appraiseTurn({ openAi: getChatConfig(), activity, history: [], text: `The Table, game turn ${turn}:\n${text}` });
      if (!appraisal.reaction) return { appraisal, state: getAffectState() };
      const state = applyAffectShift(moodFromAppraisal(appraisal), 'game_turn');
      broadcastBrain();
      return { appraisal, state };
    },
  },
  talk: async ({ id, game, message, table }) => {
    return talkAtTable({ id, game, message, table, runTurn: runGovernedTurn, onBrainUpdate: broadcastBrain });
  },
});
let feedbackTarget = null;

function broadcastBehavior(id, quickRating = null) {
  const event = JSON.stringify({ type: 'behavior_update', id, feedbackTarget, quickRating });
  for (const client of clients) if (client.role === 'controls' && client.readyState === 1) client.send(event);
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
    ...(activity.activity_id === 'conversation_starters' ? { starterDraws: listStarterDraws(activity) } : {}),
    activities: listActivities(),
    llm: { ...getPublicLlmConfig(), liveProvider: openAi ? 'openai' : 'unsloth' },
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
    dreams: getRecentDreams(8),
    identityContext: getIdentityContext(),
    identityAnchors: getIdentityAnchors().immutable_charter,
    identityRevision: getLatestIdentityRevision(),
    receipts: getRecentReceipts(15),
    sleepRunning: isSleepRunning(),
    bedtime: getBedtime(),
  };
}

function broadcastBrain() {
  broadcast({
    type: 'brain_update',
    brain: getBrainSnapshot(),
  });
}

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
      if (req.method === 'POST' && pathname === '/api/tools/deck') {
        const payload = await readJsonBody(req);
        const state = applyDeckAction('main', payload);
        return sendJson(res, 200, { ok: true, ...state, receipts: listToolReceipts(20) });
      }
      if (req.method === 'POST' && pathname === '/api/tools/undo') {
        const { receiptId } = await readJsonBody(req);
        const row = getToolReceipt(receiptId);
        if (!row) return sendJson(res, 404, { ok: false, error: 'Tool receipt not found.' });
        if (row.decision !== 'ACCEPT' || !row.receipt?.result?.undo) {
          return sendJson(res, 400, { ok: false, error: 'That receipt cannot be undone.' });
        }
        const state = undoToolReceipt('main', row.id, row.receipt.result.undo);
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
      ok: true, charter: getIdentityAnchors().immutable_charter || [], notes: getIdentityContext(),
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
      if (req.method === 'GET' && !close) {
        return sendJson(res, 200, { ok: true, decision: decisionUnderReview(game, n), transcript: reviewTranscript(game, n) });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      if (close) {
        const out = await closeReview({ game, n,
          callModel: ({ messages, temperature, maxTokens }) => callUnslothChat({
    messages,
    temperature,
    maxTokens: Math.max(Number(maxTokens) || 0, 4096),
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
    const [xmage, unsloth] = await Promise.all([
      checkPort(17171),
      fetchUnslothModels().then(() => true).catch(() => false),
    ]);
    const games = readGames().filter((g) => g.result?.winner);
    const recent = games.slice(-8).reverse().map((g) => ({
      id: g.id,
      deck: g.meta?.deck || '?',
      opponent_deck: g.meta?.opponent_deck || '?',
      winner: g.result?.winner,
      run_mode: g.meta?.run_mode || 'benchmark',
      turns: g.result?.turns ?? null,
    }));
    return sendJson(res, 200, {
      ok: true,
      xmage,
      unsloth,
      ...magicBrainInfo(),
      scorecard: summarize(games),
      scores: summarizeScores(readScores()),
      recent,
    });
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
      const info = magicBrainInfo();
      broadcast({ type: 'magic_brain', ...info });
      return sendJson(res, 200, { ok: true, ...info });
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
  const magicApi = pathname.match(/^\/api\/magic\/(state|choices|plans|history|observation|games|pause|resume|step|stop|review|decision|chat)$/u);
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
        if (what === 'history') {
          const id = reqUrl.searchParams.get('id');
          if (id && !/^[0-9_-]+_[a-z]+$/u.test(id)) return sendJson(res, 400, { ok: false, error: 'That is not a game id.' });
          const history = magic.history(id || null);
          return history ? sendJson(res, 200, { ok: true, ...history }) : sendJson(res, 404, { ok: false, error: 'No such game.' });
        }
        return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      const body = await readJsonBody(req, 64 * 1024);
      if (what === 'games') return sendJson(res, 202, { ok: true, ...(await magic.start(body)) });
      if (what === 'pause') return sendJson(res, 200, { ok: true, ...magic.pause() });
      if (what === 'resume') return sendJson(res, 200, { ok: true, ...magic.resume() });
      if (what === 'step') return sendJson(res, 200, { ok: true, ...magic.step() });
      if (what === 'stop') return sendJson(res, 200, { ok: true, ...magic.stop() });
      if (what === 'review') return sendJson(res, 200, { ok: true, ...magic.setReview(body.on) });
      if (what === 'decision') return sendJson(res, 200, { ok: true, ...magic.decide(body) });
      if (what === 'chat') return sendJson(res, 200, { ok: true, ...(await magic.chat(body.message)) });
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
      return sendJson(res, 200, { ok: true, memories: listMemoryLibrary({ includeRecallHistory: true }), recallWindow: MEMORY_RECALL_WINDOW,
        links: listMemoryLinks(), merges: listMemoryMerges(), replaced: listReplacedMemories(), findingLinks: isSuggestingLinks(), linkPass: linkPassStatus(),
        dreams: listDreamMoons(), retired: listRetiredMemories() });
    }
    if (memoryRevive) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method unavailable.' });
      try {
        const result = reviveMemory(Number(memoryRevive[1]));
        updateMemoryIndex();
        broadcastBrain();
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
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
      if (req.method === 'GET' && !id) return sendJson(res, 200, { ok: true, ...listMemoryExchanges() });
      if (req.method === 'GET' && !extract) {
        const exchange = getMemoryExchange(Number(id));
        return exchange ? sendJson(res, 200, { ok: true, exchange })
          : sendJson(res, 404, { ok: false, error: 'That saved conversation was not found.' });
      }
      if (req.method === 'DELETE' && id && !extract) {
        try {
          return sendJson(res, 200, { ok: true, ...deleteMemoryExchange(Number(id)) });
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error.message });
        }
      }
      if (req.method === 'POST' && extract) {
        try {
          const result = await extractMemoryExchange(Number(id));
          if (!result.replayed) broadcastBrain();
          let consolidation = null;
          if (result.exchange.status === 'complete') {
            try {
              consolidation = startBedtime('extract');
            } catch (err) {
              console.warn('Unified consolidation after extract:', err.message);
            }
          }
          return sendJson(res, result.exchange.status === 'processing' ? 202 : 200, { ok: true, ...result, consolidation });
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error.message });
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
  if (pathname === '/api/imagination' || pathname === '/api/imagination/seed' || pathname.startsWith('/api/imagination/')) {
    try {
      if (req.method === 'GET' && pathname === '/api/imagination') {
        return sendJson(res, 200, { ok: true, ...getImaginationSnapshot() });
      }
      if (req.method === 'POST' && pathname === '/api/imagination/seed') {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await seedImaginationFromDreams({ reset: Boolean(body?.reset) });
        return sendJson(res, 200, { ok: true, ...result, ...getImaginationSnapshot() });
      }
      const anchorGet = /^\/api\/imagination\/anchors\/(\d+)$/.exec(pathname);
      if (req.method === 'GET' && anchorGet) {
        const filePath = anchorImagePath(Number(anchorGet[1]));
        if (!fsSync.existsSync(filePath)) return sendJson(res, 404, { ok: false, error: 'Anchor image not found.' });
        const bytes = await fs.readFile(filePath);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.end(bytes);
        return;
      }
      if (req.method === 'POST' && pathname === '/api/imagination/flesh-out') {
        const started = startFleshOut();
        started.finished?.then(() => broadcastBrain()).catch(error => console.warn('Imagination flesh-out:', error.message));
        const { finished: _, ...status } = started;
        return sendJson(res, started.started ? 202 : 200, { ok: true, ...status, ...getImaginationSnapshot() });
      }
      if (req.method === 'POST' && pathname === '/api/imagination/paint-anchors') {
        const started = startPaintAnchors();
        started.finished?.then(() => broadcastBrain()).catch(error => console.warn('Imagination anchors:', error.message));
        const { finished: _, ...status } = started;
        return sendJson(res, started.started ? 202 : 200, { ok: true, ...status, ...getImaginationSnapshot() });
      }
      const anchorPost = /^\/api\/imagination\/nodes\/(\d+)\/anchor$/.exec(pathname);
      if (req.method === 'POST' && anchorPost) {
        const painted = await paintImaginationAnchor(Number(anchorPost[1]));
        return sendJson(res, 200, { ok: true, ...painted, ...getImaginationSnapshot() });
      }
      return sendJson(res, 404, { ok: false, error: 'Imagination route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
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
  if (pathname === '/api/daydream' || pathname.startsWith('/api/daydream/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Daydreams are available locally.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/daydream') return sendJson(res, 200, { ok: true, ...getDaydream() });
      if (req.method === 'POST' && pathname === '/api/daydream/deal') {
        const { pack } = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...dealDaydream({ pack }) });
      }
      if (req.method === 'POST' && pathname === '/api/daydream/redraw') return sendJson(res, 200, { ok: true, ...redrawDaydreamHand() });
      if (req.method === 'POST' && pathname === '/api/daydream/play') {
        const { card } = await readJsonBody(req);
        const { done, ...state } = playDaydream(card);
        done.finally(() => broadcastBrain());
        return sendJson(res, 202, { ok: true, ...state });
      }
      return sendJson(res, 404, { ok: false, error: 'Daydream route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }
  if (pathname === '/api/dreams' || pathname.startsWith('/api/dreams/')) {
    if (!isLocalRequest(req) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { ok: false, error: 'Dream controls are available locally.' });
    }
    try {
      if (req.method === 'GET' && pathname === '/api/dreams') {
        return sendJson(res, 200, { ok: true, ...getDreamConsole(), ...getShowConsole() });
      }
      const makeShow = /^\/api\/dreams\/(\d+)\/show$/.exec(pathname);
      if (req.method === 'POST' && makeShow) {
        const { showId } = startShow(Number(makeShow[1]));
        return sendJson(res, 202, { ok: true, showId });
      }
      const media = /^\/api\/dreams\/shows\/(\d+)\/scene-([1-4])(-detail)?\.png$/.exec(pathname);
      if (req.method === 'GET' && media) {
        const id = Number(media[1]), n = Number(media[2]);
        const file = scenePicturePath(id, n, media[3] ? 'detail' : 'wide');
        if (!fsSync.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'Nothing saved for that scene yet.' });
        const bytes = fsSync.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      const show = /^\/api\/dreams\/shows\/(\d+)(?:\/(pictures|scenes\/([1-4])\/(image)(\/detail)?))?$/.exec(pathname);
      if (show) {
        const id = Number(show[1]);
        if (req.method === 'DELETE' && !show[2]) {
          deleteShow(id);
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && show[2] === 'pictures') {
          startPainting(id);
          return sendJson(res, 202, { ok: true });
        }
        if (req.method === 'POST' && show[4] === 'image') {
          startPainting(id, Number(show[3]), show[5] ? 'detail' : 'wide');
          return sendJson(res, 202, { ok: true });
        }
      }
      return sendJson(res, 404, { ok: false, error: 'Dream route not found.' });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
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
  if (pathname === '/api/premise-deck' || pathname === '/api/starter-deck') {
    const isQuestionDeck = pathname === '/api/starter-deck';
    const readDeck = isQuestionDeck ? getStarterDeckConfig : getPremiseDeckConfig;
    const saveDeck = isQuestionDeck ? saveStarterDeckConfig : savePremiseDeckConfig;
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...readDeck() });
    if (req.method === 'POST') {
      try {
        const { revision, cards, deletedIds } = await readJsonBody(req);
        const result = saveDeck(revision, cards, deletedIds);
        if (result.ok && isQuestionDeck) broadcastBrain();
        return sendJson(res, result.conflict ? 409 : 200, result);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || 'Could not save the deck.' });
      }
    }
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
  if (req.method === 'GET' && pathname === '/api/stream-deck') {
    if (!isLocalDeckRequest(req)) return sendJson(res, 403, { ok: false, error: 'Stream Deck commands are local only.' });
    try {
      const action = reqUrl.searchParams.get('action');
      if (action !== 'draw') return sendJson(res, 400, { ok: false, error: 'Unknown Stream Deck command.' });
      if (chatsInProgress) {
        return sendJson(res, 409, { ok: false, error: 'Wait for Steve to finish before drawing.' });
      }
      const cockpit = deckCockpit?.readyState === 1 && deckCockpit.role === 'controls' ? deckCockpit
        : [...clients].findLast(client => client.role === 'controls' && client.readyState === 1);
      if (!cockpit) return sendJson(res, 409, { ok: false, error: 'Open Steve’s cockpit first.' });
      cockpit.send(JSON.stringify({ type: 'deck_draw', source: 'streamdeck' }));
      return sendJson(res, 202, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message || 'Invalid Stream Deck command.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/proposals/review') {
    try {
      const body = await readJsonBody(req);
      const allowExtraction = isLocalRequest(req) && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`);
      const result = reviewProposal(body.id, body.decision, { allowExtraction });
      if (result.forbidden) return sendJson(res, 403, { ok: false, error: result.error });
      if (result.admittedFact) refreshMemoryIndex().catch(error => console.warn('Memory indexing:', error.message));
      broadcastBrain();
      return sendJson(res, result.ok ? 200 : 400, { ...result, brain: getBrainSnapshot() });
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/facts') {
    try {
      const body = await readJsonBody(req);
      const fact = admitFact({
        key: body.key,
        fact: body.fact,
        category: body.category || 'general',
        provenance: 'operator_confirmed',
        confidence: 1.0,
      });
      if (!fact) return sendJson(res, 400, { ok: false, error: 'Both key and fact are required.' });
      updateMemoryIndex();
      broadcastBrain();
      return sendJson(res, 200, { ok: true, fact, brain: getBrainSnapshot() });
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/facts/supersede') {
    try {
      const body = await readJsonBody(req);
      const ok = supersedeFactById(body.id);
      broadcastBrain();
      return sendJson(res, ok ? 200 : 404, { ok, brain: getBrainSnapshot() });
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body.' });
    }
  }
  if (req.method === 'POST' && pathname === '/api/llm/config') {
    try {
      const body = await readJsonBody(req);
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
      if (ws.role === 'controls' && msg.focused === true) deckCockpit = ws;
      broadcast({ type: 'presence', state });
      return;
    }

    if (msg.type === 'deck_focus' && ws.role === 'controls') {
      deckCockpit = ws;
      return;
    }

  });

  ws.on('close', () => {
    if (ws === deckCockpit) deckCockpit = null;
    clients.delete(ws);
    broadcast({ type: 'presence', state });
  });
});

server.listen(PORT, HOST, () => {
  const baseUrl = `http://${HOST}:${PORT}`;
  console.log(`Magic Steve server listening at ${baseUrl}`);
  console.log(`  Cockpit: ${baseUrl}/controls`);
});
