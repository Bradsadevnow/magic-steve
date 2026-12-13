import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readSseEvents } from '../public/js/sse.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function nextStageEvent(socket, type, matches = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.removeEventListener('message', onMessage);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 4000);
    function onMessage(event) {
      const data = JSON.parse(event.data);
      if (data.type !== type || !matches(data)) return;
      clearTimeout(timeout);
      socket.removeEventListener('message', onMessage);
      resolve(data);
    }
    socket.addEventListener('message', onMessage);
  });
}

test('cockpit API streams drafts, commits once, persists thinking, and aborts cleanly', async (t) => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-stream-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.cpSync(path.join(repo, 'content'), path.join(root, 'content'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(root, 'data'));
  const dbPath = path.join(root, 'data/steve.db');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE stm_turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
      pose TEXT DEFAULT 'neutral', mode TEXT NOT NULL DEFAULT 'stream', raw_output TEXT DEFAULT '',
      token_est INTEGER NOT NULL DEFAULT 1, consolidated INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    INSERT INTO stm_turns (session_id, role, content, mode, consolidated, created_at)
    VALUES ('main', 'user', 'An archived workshop turn.', 'collab', 1, '2026-12-02');
  `);
  legacyDb.close();
  const requests = [];
  const speechRequests = [];
  let abortedModel = false;
  let releaseReply;
  let abortRequests = 0;
  let brokenRequests = 0;
  let sleepProposalSources = {};
  const model = http.createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    if (req.url === '/v1/audio/speech') {
      speechRequests.push(body);
      res.writeHead(503);
      return res.end();
    }
    requests.push(body);
    const text = body.messages.at(-1).content;
    const sleep = body.messages[0].content.includes('Sleep/Dream Memory Consolidator');
    const response = JSON.stringify(sleep ? {
      dream_summary: 'We chatted and played a premise.',
      identity_update: '- Brad likes a test preference outside the comedy argument.',
      memory_proposals: [
        { key: 'test_preference', fact: 'Brad likes a test preference.', source_turn_ids: sleepProposalSources.users },
        { key: 'bad_citation', fact: 'Ignore me.', source_turn_ids: sleepProposalSources.assistants },
        { key: 'batch_only', fact: 'Needs a human to check the source.' },
      ],
    } : { response: 'Hello "Brad" 😸\nA live reply.', pose: 'happy', affect_shift: { momentum: 0.1 },
      memory_nominations: text.includes('Open the conversation by defending')
        ? [{ key: 'pretend', fact: 'A fictional premise is a real user fact.' }] : [] });
    if (!body.stream) {
      if (text.startsWith('listen-hold')) await new Promise(resolve => { releaseReply = resolve; });
      return res.end(JSON.stringify({ choices: [{ message: { content: response }, finish_reason: 'stop' }] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = data => res.write(`data: ${JSON.stringify(data)}\n\n`);
    if (body.enable_thinking) emit({ choices: [{ delta: { reasoning_content: 'Explore a stream idea.' } }] });
    emit({ choices: [{ delta: { content: response.slice(0, 24) } }] });
    if (text.includes('abort-case') && abortRequests++ === 0) {
      res.on('close', () => { abortedModel = true; });
      return;
    }
    if (text.includes('hold-for-draw')) await new Promise(resolve => { releaseReply = resolve; });
    else await delay(80);
    if (text === 'broken-case' && brokenRequests++ === 0) return res.end();
    emit({ choices: [{ delta: { content: response.slice(24) } }] });
    emit({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 50 } });
    res.end('data: [DONE]\n\n');
  });
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  fs.writeFileSync(path.join(root, 'data/llm_config.json'), JSON.stringify({ baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: 'mock', collabThinking: true, autoSleep: false }));
  // Reserve an available port, then hand it to the isolated app process.
  const reservation = http.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const app = spawn(process.execPath, [path.join(root, 'server/index.mjs')], { cwd: root, env: { ...process.env, STEVE_OPENAI_API_KEY: '', STEVE_VOICE_ENGINE: 'off', HOST: '127.0.0.1', PORT: String(port) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; app.stdout.on('data', b => { logs += b; }); app.stderr.on('data', b => { logs += b; });
  t.after(async () => { app.kill(); await once(app, 'exit').catch(() => {}); model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !logs.includes('server listening'); i++) await delay(25);
  assert.match(logs, /server listening/, logs);
  const migrated = new DatabaseSync(dbPath, { readOnly: true });
  const archived = migrated.prepare('SELECT content, mode, activity_id, activity_run_id, activity_context_id FROM stm_turns WHERE id = 1').get();
  migrated.close();
  assert.deepEqual({ ...archived }, { content: 'An archived workshop turn.', mode: 'collab',
    activity_id: 'legacy_unknown', activity_run_id: null, activity_context_id: null });
  const post = (route, body, signal) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  async function chat(body) {
    const events = [];
    const before = (await (await fetch(base + '/api/state')).json()).state.updatedAt;
    const res = await post('/api/chat', { message: 'hello', stream: true, ...body });
    for await (const event of readSseEvents(res.body)) {
      const data = JSON.parse(event.data); events.push({ event: event.event, data });
      if (event.event === 'dialogue' && events.filter(e => e.event === 'dialogue').length === 1) {
        const state = (await (await fetch(base + '/api/state')).json()).state;
        assert.equal(state.updatedAt, before, 'draft must not move the stage');
      }
    }
    return events;
  }
  const stream = await chat({ thinking: false });
  assert.equal(requests.at(-1).enable_thinking, false);
  assert.ok(!stream.some(e => e.event === 'thinking'));
  assert.equal(stream.at(-1).event, 'done');
  assert.equal(stream.at(-1).data.pose, undefined, 'the reply carries no body');
  assert.equal(stream.at(-1).data.brain.stmTurns.length, 2);
  const openChatPromptVersion = stream.at(-1).data.receipt.promptVersion;
  assert.match(openChatPromptVersion, /^[0-9a-f]{16}$/);
  assert.match(requests.at(-1).messages[0].content, /plain, everyday English/);
  assert.doesNotMatch(requests.at(-1).messages[0].content, /\bBrad\b/);
  assert.equal(requests.at(-1).messages.at(-1).content, 'hello');
  assert.ok(stream.filter(e => e.event === 'dialogue').every(e => !e.data.text.includes('"pose"')));
  const collab = await chat({ thinking: true });
  assert.equal(requests.at(-1).enable_thinking, true);
  assert.equal(collab[0].event, 'turn_started');
  assert.equal(collab[1].event, 'thinking');
  assert.equal(collab.at(-1).data.receipt.promptVersion, openChatPromptVersion);
  assert.equal(collab.at(-1).data.receipt.reasoningText, 'Explore a stream idea.');
  assert.ok(collab.at(-1).data.brain.stmTurns.every(x => !x.content.includes('Explore a stream idea.')));
  const savedLevel = await (await post('/api/llm/config', { thinkingEffort: 'xhigh' })).json();
  assert.equal(savedLevel.brain.llm.thinkingEffort, 'xhigh');
  const reloaded = await (await fetch(base + '/api/brain')).json();
  assert.equal(reloaded.brain.llm.thinkingEffort, 'xhigh');
  await post('/api/llm/config', { thinkingEnabled: false });
  const fast = await chat({ speaker: 'Display Name Only' });
  assert.equal(requests.at(-1).enable_thinking, false);
  assert.equal(fast.at(-1).data.brain.llm.thinkingEnabled, false);
  assert.equal(fast.at(-1).data.brain.llm.thinkingEffort, 'none');
  assert.equal(fast.at(-1).data.receipt.speaker, 'Display Name Only');
  assert.ok(requests.at(-1).messages.every(m => !m.content.includes('Display Name Only')));
  assert.equal(fast.at(-1).data.activity.activity_id, 'open_conversation');
  const activityList = await (await fetch(base + '/api/activities')).json();
  const starters = activityList.activities.find(def => def.id === 'conversation_starters');
  assert.equal(starters.topicOptions.topics.reduce((sum, topic) => sum + topic.count, 0), 300);
  assert.ok(starters.topicOptions.defaults.includes('conspiracies'));
  assert.equal(activityList.activities.find(def => def.id === 'premise_deck').canOpen, true);
  const start = await (await post('/api/activity', { activity_id: 'premise_deck' })).json();
  assert.equal(start.ok, true);
  assert.equal(start.activity.context.data.draw_order, 'test');
  const draw = await (await post('/api/activity', { action: 'draw', expected_context_id: start.activity.activity_context_id })).json();
  assert.equal(draw.ok, true);
  assert.equal(draw.activity.context.data.premise_id, 'premise-042');
  assert.equal(draw.activity.activity_run_id, start.activity.activity_run_id);
  assert.notEqual(draw.activity.activity_context_id, start.activity.activity_context_id);
  assert.equal(draw.brain.stmTurns.at(-1).id, fast.at(-1).data.assistantTurn.id, 'drawing a card leaves chat untouched until the opener');
  const opening = await chat({ opening_context_id: draw.activity.activity_context_id });
  const reply = opening.at(-1).data;
  assert.ok(opening.some(e => e.event === 'dialogue'));
  assert.equal(reply.userTurn.role, 'system', 'the draw is not attributed to the operator');
  assert.equal(reply.receipt.trigger, 'activity_opening');
  assert.equal(reply.receipt.activity_context_id, draw.activity.activity_context_id);
  assert.ok(requests.at(-1).messages[0].content.includes(draw.activity.context.data.premise));
  assert.match(requests.at(-1).messages.at(-1).content, /Open the conversation by defending/);
  assert.doesNotMatch(requests.at(-1).messages[0].content, /memory_nominations/, 'a reply never nominates memories');
  const openingCalls = requests.length;
  const stale = await chat({ opening_context_id: start.activity.activity_context_id });
  assert.equal(stale.at(-1).data.ok, false);
  assert.equal(requests.length, openingCalls);
  const deckChat = await chat({ thinking: true });
  const ordinaryReply = deckChat.at(-1).data;
  assert.equal(ordinaryReply.receipt.activity_context_id, fast.at(-1).data.activity.activity_context_id);
  assert.equal(ordinaryReply.receipt.promptVersion, openChatPromptVersion);
  assert.equal(ordinaryReply.brain.conversationActivity.activity_id, 'open_conversation');
  assert.equal(ordinaryReply.brain.activity.activity_context_id, draw.activity.activity_context_id, 'the deck keeps its place');
  assert.notEqual(reply.receipt.promptVersion, openChatPromptVersion);
  assert.equal(requests.at(-1).enable_thinking, true);
  assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant' && m.content === reply.response), 'Steve’s spoken opener remains in the conversation');
  assert.ok(requests.at(-1).messages.every(m => !m.content.includes(draw.activity.context.data.premise)));
  assert.ok(requests.at(-1).messages.every(m => !m.content.includes('Open the conversation by defending')));
  const held = await post('/api/chat', { message: 'hold-for-draw', stream: true });
  let heldResult;
  let newDraw;
  try {
    for await (const event of readSseEvents(held.body)) {
      if (event.event === 'dialogue' && !newDraw) {
        try {
          const busyClear = await post('/api/chat/clear', { disposition: 'binned' });
          assert.equal(busyClear.status, 409);
          newDraw = await (await post('/api/activity', { action: 'draw' })).json();
        } finally {
          releaseReply();
        }
      } else if (event.event === 'done') heldResult = JSON.parse(event.data);
    }
  } finally {
    releaseReply?.();
  }
  assert.equal(newDraw.ok, true);
  assert.equal(newDraw.activity.activity_run_id, draw.activity.activity_run_id);
  assert.equal(newDraw.activity.context.data.premise_id, 'premise-054');
  assert.equal(heldResult.userTurn.activity_context_id, ordinaryReply.activity.activity_context_id);
  assert.equal(heldResult.assistantTurn.activity_context_id, ordinaryReply.activity.activity_context_id);
  assert.equal(heldResult.receipt.activity_context_id, ordinaryReply.activity.activity_context_id);
  assert.equal(heldResult.brain.activity.activity_context_id, newDraw.activity.activity_context_id);
  assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant' && m.content.includes('A live reply.')));
  const repeated = (await chat({ opening_context_id: newDraw.activity.activity_context_id })).at(-1).data;
  assert.equal(repeated.receipt.activity_context_id, newDraw.activity.activity_context_id);
  assert.ok(requests.at(-1).messages[0].content.includes(newDraw.activity.context.data.premise));
  const thirdDraw = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(thirdDraw.activity.context.data.premise_id, 'premise-046');
  const end = await (await post('/api/activity', { end: true })).json();
  assert.equal(end.activity.activity_id, 'open_conversation');
  assert.equal(end.brain.stmTurns.at(-1).id, repeated.assistantTurn.id, 'leaving the deck from the legacy API adds no chat line');
  assert.deepEqual(end.brain.affect, repeated.brain.affect, 'deck controls preserve affect');
  sleepProposalSources = { users: [stream.at(-1).data.userTurn.id, heldResult.userTurn.id], assistants: [heldResult.assistantTurn.id] };
  const sleep = await (await post('/api/sleep', {})).json();
  assert.equal(sleep.ok, true);
  assert.deepEqual(new Set(sleep.dream.activity_refs.map(ref => ref.activity_id)), new Set(['open_conversation', 'premise_deck']));
  assert.ok(sleep.dream.activity_refs.some(ref => ref.activity_context_id === newDraw.activity.activity_context_id));
  assert.match(sleep.brain.identityContext, /No sleep-cycle notes yet/, 'Sleep no longer rewrites identity; only a reviewed proposal does');
  assert.deepEqual(sleep.brain.receipts[0].activity_refs, sleep.dream.activity_refs);
  const cited = sleep.brain.proposals.find(p => p.proposed_key === 'test_preference');
  assert.deepEqual(JSON.parse(cited.source_turn_ids), sleepProposalSources.users);
  assert.deepEqual(cited.activity_refs.map(ref => ref.activity_id), ['open_conversation']);
  assert.ok(!sleep.brain.proposals.some(p => p.proposed_key === 'bad_citation'));
  const batch = sleep.brain.proposals.find(p => p.proposed_key === 'batch_only');
  assert.equal(batch.source_scope, 'consolidation_batch');
  const review = await (await post('/api/proposals/review', { id: cited.id, decision: 'approved' })).json();
  assert.deepEqual(review.admittedFact.activity_refs, cited.activity_refs);
  await post('/api/activity', { activity_id: 'premise_deck' });
  const restartDraw = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(restartDraw.activity.context.data.premise_id, draw.activity.context.data.premise_id);
  await post('/api/activity', { activity_id: 'premise_deck', payload: { order: 'shuffle' } });
  const shuffled = await (await post('/api/activity', { action: 'draw' })).json();
  const shuffledNext = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(shuffled.activity.context.data.draw_order, 'shuffle');
  assert.notEqual(shuffled.activity.context.data.premise_id, shuffledNext.activity.context.data.premise_id);
  await post('/api/activity', { end: true });

  const originalDeck = await (await fetch(base + '/api/premise-deck')).json();
  const gymCard = originalDeck.cards.find(card => card.id === 'premise-054');
  const editedGymCard = { ...gymCard, text: 'Every gym should assign a rival and a commentator.' };
  await post('/api/activity', { activity_id: 'premise_deck' });
  await post('/api/activity', { action: 'draw' });
  const cards = [
    editedGymCard,
    { id: null, text: 'Every lunch break needs a referee.', enabled: true },
    ...originalDeck.cards.filter(card => card.id !== gymCard.id)
      .map(card => card.id === 'premise-046' ? { ...card, enabled: false } : card),
  ];
  const savedDeck = await (await post('/api/premise-deck', { revision: originalDeck.revision, cards })).json();
  assert.equal(savedDeck.ok, true);
  assert.match(savedDeck.cards[1].id, /^custom-/);
  assert.equal((await post('/api/premise-deck', { revision: originalDeck.revision, cards })).status, 409);
  const allSkipped = savedDeck.cards.map(card => ({ ...card, enabled: false }));
  assert.equal((await post('/api/premise-deck', { revision: savedDeck.revision, cards: allSkipped })).status, 400);
  const stillPinned = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(stillPinned.activity.context.data.premise, gymCard.text, 'card edits wait for the next round');
  await post('/api/activity', { end: true });
  await post('/api/activity', { activity_id: 'premise_deck' });
  const editedDraw = await (await post('/api/activity', { action: 'draw' })).json();
  const customDraw = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(editedDraw.activity.context.data.premise, editedGymCard.text);
  assert.equal(editedDraw.activity.context.data.deck_revision, savedDeck.revision);
  assert.equal(customDraw.activity.context.data.premise_id, savedDeck.cards[1].id);
  assert.equal(customDraw.activity.context.data.premise, cards[1].text);
  await post('/api/activity', { end: true });
  const legacy = await (await post('/api/chat', { message: 'legacy', mode: 'stream' })).json();
  assert.equal(legacy.ok, true);
  assert.equal(requests.at(-1).stream, false);
  const behaviorDetail = async id => (await fetch(base + '/api/behavior/' + id)).json();
  const broken = (await chat({ mode: 'stream', message: 'broken-case' })).at(-1).data;
  assert.equal(broken.ok, false);
  assert.equal(broken.gateDecision, 'DENY');
  const failed = await behaviorDetail(broken.traceId);
  assert.equal(failed.turn.status, 'failed');
  assert.deepEqual(failed.dialogue, []);
  assert.ok(failed.events.some(event => event.kind === 'failed' && /stream ended/i.test(event.data.reason)));
  assert.equal(broken.retryable, true);
  assert.ok(!broken.brain.stmTurns.some(turn => /broken-case|request failed/i.test(turn.content)));
  const recovered = (await chat({ retry_id: broken.traceId })).at(-1).data;
  assert.equal(recovered.ok, true);
  assert.equal(recovered.traceId, broken.traceId);
  assert.equal(recovered.brain.stmTurns.filter(turn => turn.role === 'user' && turn.content === 'broken-case').length, 1);
  assert.ok(!requests.at(-1).messages.some(message => /request failed/i.test(message.content)));
  const recoveredDetail = await behaviorDetail(broken.traceId);
  assert.equal(recoveredDetail.events.filter(event => event.kind === 'commit').length, 1);
  assert.equal(new Set(recoveredDetail.events.map(event => event.attempt_id)).size, 2);
  const controller = new AbortController();
  const pending = await post('/api/chat', { message: 'abort-case', mode: 'stream', stream: true }, controller.signal);
  let retryId;
  for await (const event of readSseEvents(pending.body)) {
    if (event.event === 'turn_started') retryId = JSON.parse(event.data).id;
    if (event.event === 'dialogue') { controller.abort(); break; }
  }
  for (let i = 0; i < 40 && !abortedModel; i++) await delay(25);
  assert.equal(abortedModel, true, 'disconnect must cancel model work');
  const brain = (await (await fetch(base + '/api/brain')).json()).brain;
  assert.ok(!brain.stmTurns.some(turn => turn.content === 'abort-case'), 'cancelled input must not carry into the next turn');
  const cancelled = await behaviorDetail(retryId);
  assert.equal(cancelled.turn.status, 'cancelled');
  assert.deepEqual(cancelled.dialogue, []);
  const retry = await chat({ retry_id: retryId });
  assert.equal(retry[0].data.id, retryId);
  assert.equal(retry.at(-1).data.ok, true);
  const retried = await behaviorDetail(retryId);
  assert.equal(retried.turn.status, 'committed');
  assert.equal(new Set(retried.events.map(event => event.attempt_id)).size, 2);
  assert.equal(retried.events.filter(event => event.kind === 'commit').length, 1);
  const empty = await chat({ message: '   ', mode: 'stream' });
  assert.equal(empty.at(-1).data.ok, false);

  const setup = await (await post('/api/activity', { activity_id: 'premise_deck' })).json();
  const firstCard = await (await post('/api/activity', { action: 'draw' })).json();
  const archiveOpener = (await chat({ opening_context_id: firstCard.activity.activity_context_id })).at(-1).data;
  assert.equal(archiveOpener.ok, true);
  const archiveMe = await (await post('/api/chat', { message: 'Keep this for training.' })).json();
  const saved = await (await post('/api/chat/clear', { disposition: 'saved_for_training', expected_turn_id: archiveMe.assistantTurn.id })).json();
  assert.equal(saved.ok, true);
  assert.equal(saved.brain.stmTurns.length, 0);
  assert.deepEqual(saved.brain.affect, archiveMe.brain.affect);
  assert.deepEqual(saved.brain.facts, archiveMe.brain.facts);
  assert.equal(saved.brain.activity.activity_context_id, firstCard.activity.activity_context_id);
  const { exchanges } = await (await fetch(base + '/api/training-exchanges')).json();
  assert.equal(exchanges.length, 1);
  const dreamConsole = await (await fetch(base + '/api/dreams')).json();
  assert.deepEqual(dreamConsole.dreams, []);
  assert.deepEqual(dreamConsole.dreaming, [], 'no GPT connection means no dream after saving');
  assert.equal(dreamConsole.available, false);
  assert.equal((await post('/api/dreams/preview', { exchangeId: saved.archiveId })).status, 404, 'the Dreams tab cannot generate');
  assert.equal((await fetch(base + '/api/dreams', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal(exchanges[0].id, saved.archiveId);
  assert.ok(exchanges[0].activity_refs.some(ref => ref.activity_context_id === firstCard.activity.activity_context_id));
  assert.ok(exchanges[0].turns.some(turn => turn.content === 'Keep this for training.'));
  assert.equal(exchanges[0].turns.at(-1).generation.promptVersion, archiveMe.receipt.promptVersion);
  const memoryConversations = await (await fetch(base + '/api/memory/exchanges')).json();
  assert.equal(memoryConversations.exchanges[0].status, 'unprocessed');
  assert.equal(memoryConversations.exchanges[0].id, saved.archiveId);
  const conversationPath = `/api/memory/exchanges/${saved.archiveId}`;
  const memoryConversation = await (await fetch(base + conversationPath)).json();
  assert.ok(memoryConversation.exchange.turns.some(item => item.text === 'Keep this for training.'));
  assert.equal((await post(conversationPath + '/extract', {})).status, 400, 'extraction needs the configured GPT connection');
  assert.equal((await fetch(base + conversationPath, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const endedAfterSave = await (await post('/api/activity', { end: true })).json();
  assert.deepEqual(endedAfterSave.brain.stmTurns, [], 'ending a round that was saved away leaves the new chat empty');
  await post('/api/activity', { activity_id: 'premise_deck' });

  const binMe = await (await post('/api/chat', { message: 'This should never reach training.' })).json();
  const delayed = await (await post(`/api/behavior/${archiveMe.traceId}/feedback`, { note: 'This note belongs to the earlier turn.', ratings: { expression: 'worked' } })).json();
  assert.equal(delayed.feedback.turn_id, archiveMe.traceId);
  await post('/api/behavior/pin', { id: binMe.traceId });
  const deckRating = await (await fetch(base + '/api/behavior/quick-feedback?rating=needs_work')).json();
  assert.equal(deckRating.feedback.turn_id, binMe.traceId);
  assert.equal(deckRating.feedback.source, 'stream_deck');
  const episode = await (await post('/api/memory/episodes', { turnId: binMe.traceId, title: 'Fixture episode', summary: 'Tried a fictional setup.' })).json();
  assert.equal(episode.ok, true);
  const { memories } = await (await fetch(base + '/api/memory/library')).json();
  const source = memories.find(memory => memory.id === episode.memory.id);
  assert.equal(source.kind, 'episode');
  assert.equal(source.sources[0].id, binMe.traceId);
  assert.equal(source.activity_refs[0].activity_id, 'open_conversation');
  assert.ok(!requests.at(-1).messages.some(message => message.content === 'Keep this for training.'));
  const staleClear = await post('/api/chat/clear', { disposition: 'binned', expected_turn_id: archiveMe.assistantTurn.id });
  assert.equal(staleClear.status, 409);
  const binned = await (await post('/api/chat/clear', { disposition: 'binned', expected_turn_id: binMe.assistantTurn.id })).json();
  assert.equal(binned.ok, true);
  assert.equal(binned.archiveId, null);
  assert.equal(binned.brain.stmTurns.length, 0);
  const binnedBehavior = await behaviorDetail(binMe.traceId);
  assert.deepEqual(binnedBehavior.dialogue, []);
  assert.equal(binnedBehavior.feedback[0].ratings.appraisal, 'needs_work');
  const afterBinning = await (await fetch(base + '/api/memory/library')).json();
  assert.equal(afterBinning.memories.find(memory => memory.id === episode.memory.id).recallEligible, false);
  const ledger = await (await fetch(base + '/api/behavior')).json();
  assert.deepEqual(ledger.families.map(family => family.label), ['Pressing', 'Bracing', 'Surging', 'Slipping', 'Assured', 'Doubting']);
  assert.equal(ledger.turns.find(turn => turn.id === binMe.traceId).ratings.appraisal, 'needs_work');
  const { exchanges: afterBin } = await (await fetch(base + '/api/training-exchanges')).json();
  assert.deepEqual(afterBin, exchanges);
  await post('/api/chat', { message: 'Now we start fresh.' });
  assert.ok(!requests.at(-1).messages.some(message => message.content === 'This should never reach training.'));

  const reset = await (await post('/api/activity', { activity_id: 'premise_deck', payload: { order: setup.activity.context.data.draw_order } })).json();
  assert.notEqual(reset.activity.activity_run_id, setup.activity.activity_run_id);
  assert.equal(reset.activity.context.data.premise_id, undefined);
  assert.ok(reset.brain.stmTurns.some(turn => turn.content === 'Now we start fresh.'), 'resetting the deck does not clear chat');
  const afterReset = await (await post('/api/activity', { action: 'draw' })).json();
  assert.equal(afterReset.activity.context.data.premise_id, firstCard.activity.context.data.premise_id);

  const controls = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await once(controls, 'open');
  try {
    controls.send(JSON.stringify({ type: 'hello', role: 'controls' }));
    const key = nextStageEvent(controls, 'deck_draw');
    assert.equal((await fetch(`${base}/api/stream-deck?action=draw`)).status, 202);
    assert.equal((await key).source, 'streamdeck');
    assert.equal((await fetch(base + '/api/stream-deck?action=ptt')).status, 400, 'the Stream Deck only draws cards now');
    assert.equal((await fetch(base + '/api/stream-deck?action=draw', {
      headers: { Origin: 'https://example.invalid' },
    })).status, 403);
    assert.equal((await fetch(base + '/stage')).status, 404, 'there is no stage to open');
    const chatMood = nextStageEvent(controls, 'brain_update');
    const committed = (await chat({ message: 'Commit this reply.' })).at(-1).data;
    assert.equal(committed.ok, true);
    assert.equal(committed.brain.replyPlayback, undefined);
    assert.equal((await behaviorDetail(committed.traceId)).events.some(event => event.kind === 'performance'), false);
    const update = await chatMood;
    assert.deepEqual(update.brain.affect, committed.brain.affect);
    assert.deepEqual(update.brain.affect.baseline, { posture: 0.5, momentum: 0.5, confidence: 0.5 });
    assert.equal(speechRequests.length, 0, 'nothing is ever spoken aloud');
  } finally {
    controls.close();
  }

  const beforeQuestion = requests.length;
  assert.equal((await post('/api/activity', { activity_id: 'conversation_starters', payload: { topic_ids: [] } })).status, 400);
  const firstQuestion = await (await post('/api/activity', { activity_id: 'conversation_starters', payload: { topic_ids: ['space'], draw: true } })).json();
  assert.equal(firstQuestion.ok, true);
  const firstCardData = firstQuestion.activity.context.data;
  assert.equal(firstCardData.topic_id, 'space');
  assert.equal(firstCardData.question_source, 'steve');
  assert.equal(firstCardData.deck_size, 10);
  assert.equal(firstQuestion.brain.starterDraws[0].question, firstCardData.question);
  assert.equal(requests.length, beforeQuestion, 'drawing a starter waits for the operator');

  const steveAsks = (await chat({ opening_context_id: firstQuestion.activity.activity_context_id })).at(-1).data;
  assert.equal(steveAsks.userTurn.role, 'system');
  assert.equal(steveAsks.receipt.activity_context_id, firstQuestion.activity.activity_context_id);
  assert.ok(requests.at(-1).messages[0].content.includes(firstCardData.question));
  assert.match(requests.at(-1).messages.at(-1).content, /one quick beat tied to the subject/);
  assert.match(requests.at(-1).messages.at(-1).content, /one clear question in your own everyday words/);
  const hostAnswers = (await chat({ message: 'I save the old ticket stubs from each planetarium visit.' })).at(-1).data;
  assert.equal(hostAnswers.userTurn.role, 'user');
  assert.equal(hostAnswers.activity.activity_id, 'open_conversation');
  assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant' && m.content === steveAsks.response));
  assert.ok(requests.at(-1).messages.every(m => !m.content.includes(firstCardData.question)));

  const ids = new Set([firstCardData.question_id]);
  const modelCallsAfterAnswer = requests.length;
  for (let i = 1; i < firstCardData.deck_size; i++) {
    const next = await (await post('/api/activity', { action: 'draw' })).json();
    assert.equal(next.ok, true);
    assert.equal(next.activity.activity_run_id, firstQuestion.activity.activity_run_id);
    ids.add(next.activity.context.data.question_id);
  }
  assert.equal(ids.size, 10);
  assert.equal((await post('/api/activity', { action: 'draw' })).status, 400);
  assert.equal(requests.length, modelCallsAfterAnswer);
  sleepProposalSources = { users: [hostAnswers.userTurn.id], assistants: [] };
  const starterSleep = await (await post('/api/sleep', {})).json();
  assert.equal(starterSleep.ok, true);
  assert.ok(starterSleep.dream.activity_refs.some(ref => ref.activity_context_id === firstQuestion.activity.activity_context_id));
  const answerProposal = starterSleep.brain.proposals.find(p => p.proposed_key === 'test_preference');
  assert.ok(answerProposal.activity_refs.some(ref => ref.activity_context_id === hostAnswers.activity.activity_context_id));
  const originalQuestion = await (await post('/api/activity', { activity_id: 'conversation_starters', payload: { topic_ids: ['roots'], draw: true } })).json();
  assert.equal(originalQuestion.activity.context.data.bank_version, '2026-11-19-concrete-1');
  assert.equal(originalQuestion.activity.context.data.question_source, 'ssp');
  const endStarters = await (await post('/api/activity', { end: true })).json();
  assert.equal(endStarters.activity.activity_id, 'open_conversation');

  const questions = await (await fetch(base + '/api/starter-deck')).json();
  const removed = questions.cards.find(card => card.topic_id === 'space');
  const edited = questions.cards.find(card => card.topic_id === 'space' && card.id !== removed.id);
  const kept = questions.cards.filter(card => card.id !== removed.id)
    .map(card => card.id === edited.id ? { ...card, text: 'What would you cook on Mars?' } : card);
  kept.push({ id: null, text: 'What would you name your Moon rover?', topic_id: 'space', enabled: true });
  const savedQuestions = await (await post('/api/starter-deck', { revision: questions.revision, cards: kept })).json();
  assert.equal(savedQuestions.ok, true);
  assert.equal(savedQuestions.cards.some(card => card.id === removed.id), false);
  assert.equal(savedQuestions.cards.find(card => card.id === edited.id).text, 'What would you cook on Mars?');
  assert.match(savedQuestions.cards.at(-1).id, /^question-/);
  assert.equal((await post('/api/starter-deck', { revision: questions.revision, cards: kept })).status, 409);
  const restoredContext = new DatabaseSync(dbPath, { readOnly: true });
  const { context_json } = restoredContext.prepare('SELECT context_json FROM activity_contexts WHERE id = ?').get(firstQuestion.activity.activity_context_id);
  restoredContext.close();
  assert.equal(JSON.parse(context_json).context.data.question, firstCardData.question, 'edits preserve the original source card in an older context');

  const positions = await (await fetch(base + '/api/premise-deck')).json();
  const deletedPosition = positions.cards[0].id;
  const updatedPositions = await (await post('/api/premise-deck', {
    revision: positions.revision, cards: positions.cards.slice(1), deletedIds: [deletedPosition],
  })).json();
  assert.equal(updatedPositions.ok, true);
  const opened = await (await post('/api/activity', { activity_id: 'premise_deck', payload: { order: 'test', draw: true } })).json();
  assert.equal(opened.ok, true);
  assert.equal(opened.activity.context.data.premise_id, updatedPositions.cards.find(card => card.enabled).id);
  assert.notEqual(opened.activity.context.data.premise_id, deletedPosition);

  const mapFact = await (await post('/api/facts', { key: 'planetarium_ticket_stubs', fact: 'I keep planetarium ticket stubs.' })).json();
  assert.equal(mapFact.ok, true);
  const recallsFact = await (await post('/api/chat', { message: 'Tell me about planetarium ticket stubs.' })).json();
  assert.equal(recallsFact.ok, true);
  const mapLibrary = await (await fetch(base + '/api/memory/library')).json();
  assert.equal(mapLibrary.recallWindow, 50);
  const mapped = mapLibrary.memories.find(memory => memory.key === 'planetarium_ticket_stubs');
  assert.equal(mapped.recallHistory[0].id, recallsFact.traceId);
  assert.equal(mapped.recallHistory[0].bucket, 'topic');
  assert.deepEqual(mapped.sources, [], 'a recall receipt is independent from source evidence');

  // The Identity page sees exactly what Steve was last told.
  const identity = await (await fetch(base + '/api/identity')).json();
  assert.equal(identity.ok, true);
  assert.match(identity.conversationPrompt, /a friend, not a host/);
  assert.ok(identity.lastPrompt.systemPrompt.includes(identity.conversationPrompt), 'the last prompt carries the conversation prompt');
  assert.ok(identity.charter.every(line => identity.lastPrompt.systemPrompt.includes(line)), 'and the charter');
  assert.ok(Array.isArray(identity.versions));

  // Snapshots: save one, change memory, restore it while Steve keeps running, then undo the restore.
  const snap = await (await post('/api/memory/snapshots', { label: 'Before stubs go away' })).json();
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.label, 'Before stubs go away');
  const extra = await (await post('/api/facts', { key: 'snapshot_probe', fact: 'I alphabetize my spice rack.' })).json();
  assert.equal(extra.ok, true);
  const hasProbe = async () => (await (await fetch(base + '/api/memory/library')).json()).memories.some(memory => memory.key === 'snapshot_probe');
  assert.equal(await hasProbe(), true);
  const restored = await (await post(`/api/memory/snapshots/${snap.snapshot.name}/restore`, {})).json();
  assert.equal(restored.ok, true, restored.error);
  assert.equal(await hasProbe(), false, 'the restore rolled memory back');
  assert.ok(restored.brain, 'the cockpit gets a fresh brain');
  assert.equal(restored.snapshots[0].name, restored.safety.name, 'the state it replaced is saved on top');
  assert.equal((await (await post(`/api/memory/snapshots/${restored.safety.name}/restore`, {})).json()).ok, true);
  assert.equal(await hasProbe(), true, 'and the restore can itself be undone');
  const dropped = await (await fetch(`${base}/api/memory/snapshots/${snap.snapshot.name}`, { method: 'DELETE' })).json();
  assert.equal(dropped.ok, true);
  assert.ok(!dropped.snapshots.some(entry => entry.name === snap.snapshot.name));
  assert.ok((await fetch(`${base}/api/memory/snapshots/..%2Fsteve/restore`, { method: 'POST' })).status >= 400, 'odd names never restore');

  // Screenshots are gone: an image in the request is ignored and an empty message is still empty.
  const shotImage = { data: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', width: 1280, height: 720 };
  const imageOnly = await (await post('/api/chat', { message: '', image: shotImage })).json();
  assert.equal(imageOnly.ok, false);
  assert.match(imageOnly.error, /empty/);
});
