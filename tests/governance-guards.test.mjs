import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

function makeTempWorkspace() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-guards-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.cpSync(path.join(repo, 'content/starters'), path.join(root, 'content/starters'), { recursive: true });
  fs.cpSync(path.join(repo, 'content/debate'), path.join(root, 'content/debate'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

// OpenAI rejects JSON mode unless a message mentions JSON. The fakes enforce the same rule.
function assertOpenAiJsonRule(body) {
  if (body.response_format?.type !== 'json_object') return;
  assert.ok(body.messages.some(message => /json/i.test(message.content)),
    "OpenAI: 'messages' must contain the word 'json' to use response_format json_object");
}

test('preserves valid JSON envelopes with inner code fences and rejects raw JSON leaks', async (t) => {
  const root = makeTempWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { extractJsonProposal, stripModelWrapper } = await import(
    pathToFileURL(path.join(root, 'server/llm.mjs')).href
  );

  const raw = JSON.stringify({
    response: 'Try this:\n```js\nconst ok = true;\n```\nLooks clean.',
    pose: 'thinking',
    affect_shift: { momentum: 0.1 },
    memory_nominations: [],
  });

  const direct = extractJsonProposal(raw);
  assert.equal(direct.ok, true);
  assert.equal(direct.extractedBy, 'direct_raw');
  assert.equal(direct.parsed.pose, 'thinking');
  assert.match(direct.parsed.response, /const ok = true;/);

  const outerWrapped = '```json\n' + raw + '\n```';
  assert.equal(stripModelWrapper(outerWrapped), raw);
  const unwrapped = extractJsonProposal(outerWrapped);
  assert.equal(unwrapped.ok, true);
  assert.equal(unwrapped.parsed.pose, 'thinking');
  assert.match(unwrapped.parsed.response, /```js/);

  const midString = '{"response":"Halfway through say\\';
  const salvaged = extractJsonProposal(midString);
  assert.equal(salvaged.ok, true);
  assert.equal(salvaged.extractedBy, 'truncated_salvage');
  assert.equal(salvaged.parsed.response, 'Halfway through say');

  const unusable = '{"pose":"happy","affect_shift":{"momentum":';
  const rejected = extractJsonProposal(unusable);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.malformedEnvelope, true);
  assert.equal(rejected.fallbackText, '');

  const plainProse = 'Just regular plain text without JSON.';
  const prose = extractJsonProposal(plainProse);
  assert.equal(prose.ok, false);
  assert.equal(prose.malformedEnvelope, false);
  assert.equal(prose.fallbackText, plainProse);
});

test('governance gate blocks non-string response, malformed envelope leak, and NaN affect poisoning', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  delete process.env.STEVE_OPENAI_API_KEY;
  t.after(() => {
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
  });
  const root = makeTempWorkspace();
  let nextPayload = '';

  const mockModel = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: nextPayload }, finish_reason: 'stop' }],
      }),
    );
  });

  await new Promise((resolve) => mockModel.listen(0, '127.0.0.1', resolve));
  const { port } = mockModel.address();

  const memory = await import(pathToFileURL(path.join(root, 'server/memory.mjs')).href);
  const affect = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  const { runGovernedTurn } = await import(pathToFileURL(path.join(root, 'server/turn.mjs')).href);

  t.after(() => {
    mockModel.close();
    try {
      memory.getDb().close();
    } catch {
      // Ignore if already closed
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  memory.initMemoryStore();
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-gemma' });
  affect.initAffect();

  // Case A: non-string response + NaN-inducing affect delta
  nextPayload = JSON.stringify({
    response: { nested: 'object' },
    affect_shift: { posture: 'oops', momentum: 0.1 },
  });
  const resA = await runGovernedTurn({ message: 'test object response' });
  assert.equal(resA.gateDecision, 'FALLBACK');
  assert.equal(resA.response.includes('[object Object]'), false);
  assert.equal(Number.isFinite(resA.affect.posture), true);
  assert.equal(Number.isFinite(resA.affect.momentum), true);

  // Case B: unsalvageable malformed JSON envelope must not publish JSON syntax
  nextPayload = '{"title":"","affect_shift":';
  const resB = await runGovernedTurn({ message: 'test malformed envelope' });
  assert.equal(resB.gateDecision, 'FALLBACK');
  assert.equal(resB.response.startsWith('{'), false);

  // Case C: a leftover body field from an old reply format is ignored and the line still lands
  nextPayload = JSON.stringify({
    response: 'Clean follow-up.',
    pose: 'speaking',
    affect_shift: { momentum: 0.05, posture: -0.05 },
  });
  const resC = await runGovernedTurn({ message: 'normal follow-up' });
  assert.equal(resC.gateDecision, 'ACCEPT');
  assert.equal('pose' in resC, false);
  assert.equal(resC.response, 'Clean follow-up.');
  assert.equal(Number.isFinite(resC.affect.posture), true);
});

test('saved conversation extraction is single-run, preserves exact evidence, and records empty results', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const extraction = await load('memory-extraction');
  const { listMemoryLibrary } = await load('memory-recall');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const activity = { activity_id: 'conversation_starters', activity_run_id: 'run-a', activity_context_id: 'context-a' };
  const quote = 'I save every planetarium ticket stub.';
  const source = memory.appendStmTurn({ role: 'user', content: `Yep. ${quote}`, activity });
  memory.appendStmTurn({ role: 'assistant', content: 'My favorite food is imaginary soup.', activity });
  const saved = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const active = memory.admitFact({ key: 'planetarium_stubs', fact: 'Keeps old planetarium ticket stubs.' });
  let finish;
  let calls = 0;
  let waitForModel = true;
  let nextProposals = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(options.body);
    assertOpenAiJsonRule(body);
    const { turns } = JSON.parse(body.messages[1].content);
    assert.ok(turns.every(turn => !Object.hasOwn(turn, 'generation')));
    assert.ok(turns.every(turn => turn.speaker === { user: 'User', assistant: 'Steve' }[turn.role]), 'GPT is told who is the user and who is Steve');
    assert.match(body.messages[0].content, /Steve is never the user/);
    calls++;
    const proposals = waitForModel ? await new Promise(resolve => { finish = resolve; }) : nextProposals;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ proposals }) }, finish_reason: 'stop' }] });
  });
  const proposal = { key: 'stubs_new_key', fact: active.fact, category: 'preference', action: 'new', targetId: null,
    reason: 'An ongoing collection.', evidence: [{ turnId: source.id, quote }] };
  const first = extraction.extractMemoryExchange(saved.archiveId);
  assert.equal(extraction.listMemoryExchanges().exchanges[0].status, 'processing');
  assert.equal((await extraction.extractMemoryExchange(saved.archiveId)).exchange.status, 'processing');
  assert.equal(calls, 1, 'simultaneous extraction cannot call the model twice');
  finish([proposal]);
  const result = await first;
  assert.equal(result.exchange.status, 'pending');
  const [suggestion] = result.exchange.proposals;
  assert.equal(suggestion.action, 'support', 'an exact duplicate becomes extra evidence');
  const expectedEvidence = {
    turn_id: source.id, quote, quote_start: 5, turn_at: source.createdAt,
    activity_id: activity.activity_id, activity_run_id: activity.activity_run_id, activity_context_id: activity.activity_context_id,
  };
  assert.deepEqual({ ...suggestion.evidence[0] }, expectedEvidence);
  assert.equal(memory.listActiveFacts().length, 1);
  assert.equal(listMemoryLibrary({ includeRecallHistory: true })[0].evidence.length, 0, 'pending evidence stays off the map');
  assert.equal(memory.reviewProposal(suggestion.id, 'approved').admittedFact.id, active.id);
  assert.equal(memory.reviewProposal(suggestion.id, 'approved').replayed, true);
  assert.equal(memory.reviewProposal(suggestion.id, 'rejected').ok, false);
  assert.deepEqual({ ...listMemoryLibrary({ includeRecallHistory: true })[0].evidence[0] }, expectedEvidence);
  assert.equal(extraction.getMemoryExchange(saved.archiveId).status, 'complete');
  assert.equal((await extraction.extractMemoryExchange(saved.archiveId)).replayed, true);
  assert.equal(calls, 1);

  const retrySource = memory.appendStmTurn({ role: 'user', content: 'Nice weather today.', activity });
  const retry = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  waitForModel = false;
  nextProposals = [
    { ...proposal, evidence: [{ turnId: retrySource.id, quote: 'Nice weather today.' }] },
    { ...proposal, evidence: [{ turnId: retrySource.id, quote: 'Nice weather today...' }] },
  ];
  await assert.rejects(extraction.extractMemoryExchange(retry.archiveId), /quote did not match/);
  assert.equal(extraction.getMemoryExchange(retry.archiveId).status, 'unprocessed');
  assert.deepEqual(extraction.getMemoryExchange(retry.archiveId).proposals, []);
  nextProposals = [];
  assert.equal((await extraction.extractMemoryExchange(retry.archiveId)).exchange.status, 'complete');
  const repeated = await extraction.extractMemoryExchange(retry.archiveId);
  assert.equal(repeated.replayed, true);
  assert.equal(repeated.exchange.proposalCount, 0);
  assert.equal(calls, 3);

  const update = 'I stopped collecting stubs and keep the programs now.';
  const changeSource = memory.appendStmTurn({ role: 'user', content: update, activity });
  const changed = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  nextProposals = [
    { ...proposal, fact: 'Keeps planetarium programs.', action: 'correction', targetId: active.id,
      evidence: [{ turnId: changeSource.id, quote: update }] },
    { ...proposal, key: 'general_collections', fact: 'Likes collecting things.',
      evidence: [{ turnId: changeSource.id, quote: update }] },
  ];
  const edited = await extraction.extractMemoryExchange(changed.archiveId);
  const [correction, dismissed] = edited.exchange.proposals;
  assert.equal(correction.target, active.fact);
  assert.equal(memory.reviewProposal(correction.id, 'approved').ok, true);
  assert.equal(extraction.getMemoryExchange(changed.archiveId).status, 'pending');
  assert.equal(memory.reviewProposal(dismissed.id, 'rejected').ok, true);
  assert.equal(extraction.getMemoryExchange(changed.archiveId).status, 'complete');
  assert.deepEqual(memory.listActiveFacts().map(item => item.fact), ['Keeps planetarium programs.']);
  assert.deepEqual({ ...memory.memoryEvidence('memory', active.id)[0] }, expectedEvidence, 'supersession preserves earlier evidence');

  // Steve can remember things about himself, backed only by his own words.
  const steveLine = 'Pizza parties are a coupon for disrespect.';
  memory.appendStmTurn({ role: 'user', content: 'What do you think of pizza parties?', activity });
  const steveSource = memory.appendStmTurn({ role: 'assistant', content: `Honestly? ${steveLine}`, activity });
  const selfTalk = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const selfProposal = { about: 'steve', key: 'steve_hates_pizza_parties', fact: 'Steve thinks pizza parties are a cheap substitute for real appreciation.',
    category: 'preference', action: 'new', targetId: null, reason: 'A take he will want to keep.', evidence: [{ turnId: steveSource.id, quote: steveLine }] };
  nextProposals = [{ ...selfProposal, about: 'user' }];
  await assert.rejects(extraction.extractMemoryExchange(selfTalk.archiveId), /original user turn/, 'Steve’s words never become facts about the user');
  nextProposals = [selfProposal];
  const self = (await extraction.extractMemoryExchange(selfTalk.archiveId)).exchange.proposals;
  assert.equal(self.length, 1);
  assert.equal(self[0].provenance, 'steve_self');
  assert.equal(memory.reviewProposal(self[0].id, 'approved').ok, true);
  assert.equal(memory.listActiveFacts().find(fact => fact.key === 'steve_hates_pizza_parties').provenance, 'steve_self');

  assert.throws(() => extraction.deleteMemoryExchange(changed.archiveId), /can't be deleted because 1 saved memory/,
    'a conversation that an approved memory cites stays');
  assert.ok(extraction.getMemoryExchange(changed.archiveId));
  const retryDream = memory.recordDream({ title: 'Weather', summary: 'A cloud asked me for directions.', sourceExchangeId: retry.archiveId,
    sourceTurnIds: [retrySource.id] });
  assert.deepEqual(extraction.deleteMemoryExchange(retry.archiveId), { deleted: retry.archiveId, dreamsDeleted: 1 });
  assert.equal(memory.getDb().prepare('SELECT count(*) AS n FROM dreams WHERE source_exchange_id = ?').get(retry.archiveId).n, 0);
  assert.equal(fs.existsSync(path.join(root, 'data/dreams', retryDream.dreamFile)), false, 'its dream file goes too');
  assert.equal(extraction.getMemoryExchange(retry.archiveId), null);
  assert.equal(memory.getDb().prepare('SELECT clear_disposition FROM stm_turns WHERE id = ?').get(retrySource.id).clear_disposition,
    'binned', 'deleted conversation lines are binned, not removed');
  assert.ok(!extraction.listMemoryExchanges().exchanges.some(item => item.id === retry.archiveId));
  assert.throws(() => extraction.deleteMemoryExchange(retry.archiveId), /not found/);
});

test('OpenAI streams live proposals through the gate and Sleep thinks with GPT too', async (t) => {
  const root = makeTempWorkspace();
  const modulePath = name => pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href;
  const memory = await import(modulePath('memory'));
  const { initAffect } = await import(modulePath('affect'));
  const { runGovernedTurn } = await import(modulePath('turn'));
  const { runSleepCycle } = await import(modulePath('sleep'));
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  memory.initMemoryStore();
  initAffect();
  memory.saveLlmConfig({ baseUrl: 'http://127.0.0.1:8888/v1', model: 'fixture-gemma', apiKey: 'fixture-local-key' });
  const cloud = 'https://api.openai.com/v1/chat/completions';
  const cloudThinking = 'https://api.openai.com/v1/responses';
  const local = 'http://127.0.0.1:8888/v1/chat/completions';
  const modelReply = { response: 'A tomato is just a salad with a PR team.' };
  const fixtureUsage = { prompt_tokens: 1000, completion_tokens: 45 };
  const thinkingNote = 'The model considers a short joke about salad marketing.';
  const requests = [];
  const appraisals = [];
  let sleepReply = 'stop';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    if (url === cloud) assertOpenAiJsonRule(body);
    const system = (body.messages ?? body.input)[0].content;
    if (system.startsWith('Appraise how Steve')) {
      appraisals.push(body);
      const content = JSON.stringify({ reaction: 'surging', secondary_reaction: 'assured', intensity: 4,
        situation: 'Mock absurdity', keywords: ['tomato dinner', 'salad marketing'] });
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { total_tokens: 280 } });
    }
    assert.notEqual(url, local, 'with an OpenAI key, nothing goes to the local model');
    const isSleep = system.startsWith('## Role');
    if (isSleep && sleepReply === 'down') throw new TypeError('fetch failed');
    requests.push({ url, body, authorization: options.headers.Authorization });
    if (isSleep) {
      const consolidation = JSON.stringify({ dream_summary: 'A mock tomato debate.', memory_proposals: [] });
      return Response.json({ choices: [{ message: { content: sleepReply === 'cut' ? consolidation.slice(0, 20) : consolidation },
        finish_reason: sleepReply === 'cut' ? 'length' : 'stop' }] });
    }
    if (url === cloudThinking) {
      const content = JSON.stringify(modelReply);
      const response = { status: 'completed', model: body.model, output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: thinkingNote }] },
        { type: 'message', content: [{ type: 'output_text', text: content }] },
      ], usage: { input_tokens: 1000, output_tokens: 45 } };
      if (!body.stream) return Response.json(response);
      const events = [
        { type: 'response.reasoning_summary_text.delta', delta: thinkingNote },
        { type: 'response.output_text.delta', delta: content.slice(0, 25) },
        { type: 'response.output_text.delta', delta: content.slice(25) },
        { type: 'response.completed', response },
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'Content-Type': 'text/event-stream' } });
    }
    assert.equal(url, cloud);
    if (system.startsWith('Write one short fictional dream')) {
      const dream = { title: 'Night Shift', dream: 'I found a rubber duck operating the elevator.', motifs: ['elevator'] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(dream) }, finish_reason: 'stop' }] });
    }
    const content = JSON.stringify(modelReply);
    if (!body.stream) return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    const events = [
      { choices: [{ delta: { content: content.slice(0, 25) } }] },
      { choices: [{ delta: { content: content.slice(25) }, finish_reason: 'stop' }] },
      { choices: [], usage: fixtureUsage },
    ];
    const stream = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  });

  const progress = [];
  memory.saveLlmConfig({ thinkingEnabled: true });
  assert.equal(memory.getPublicLlmConfig().thinkingEffort, 'low', 'the older toggle still maps to Low');
  memory.saveLlmConfig({ thinkingEffort: 'high' });
  const turn = await runGovernedTurn({ message: 'Defend tomatoes.', onProgress: event => progress.push(event) });
  assert.equal(turn.ok, true);
  assert.equal(turn.receipt.provider, 'OpenAI');
  assert.equal(turn.receipt.model, 'gpt-5.6-terra');
  assert.equal(turn.receipt.usage.prompt_tokens, fixtureUsage.prompt_tokens);
  assert.equal(turn.receipt.usage.completion_tokens, fixtureUsage.completion_tokens);
  assert.equal('pose' in turn, false, 'the reply carries no body');
  assert.equal(turn.response, modelReply.response);
  assert.equal(progress.at(-1).text, modelReply.response);
  assert.deepEqual(progress.filter(event => event.type === 'thinking'), [{ type: 'thinking', delta: thinkingNote, source: 'summary' }]);
  assert.equal(turn.reasoningSummary, thinkingNote);
  assert.doesNotMatch(JSON.stringify(turn.receipt), /model considers a short joke/);
  assert.equal(requests[0].authorization, 'Bearer fixture-cloud-key');
  assert.equal(requests[0].url, cloudThinking);
  assert.deepEqual(requests[0].body.reasoning, { effort: 'high', summary: 'auto' });
  assert.deepEqual(requests[0].body.text.format, { type: 'json_object' });
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.enable_thinking, undefined);
  assert.equal(requests[0].body.temperature, undefined);
  assert.equal(requests[0].body.max_output_tokens, 24000);
  assert.match(requests[0].body.input[0].content, /Immediate reaction: surging, 4\/5/);
  assert.doesNotMatch(requests[0].body.input[0].content, /^- speaking:/m);
  assert.doesNotMatch(requests[0].body.input[0].content, /Gestures by body part|"cues"|"pose"/, 'Steve is not asked to move a body');
  assert.equal(appraisals[0].reasoning_effort, 'none');
  const events = memory.getDb().prepare('SELECT kind, data_json FROM behavior_events WHERE turn_id = ? ORDER BY id').all(turn.traceId);
  assert.deepEqual(events.map(event => event.kind), ['stimulus', 'appraisal', 'recall', 'composition', 'gate', 'reasoning_summary', 'commit']);
  assert.deepEqual(JSON.parse(events[5].data_json), { text: thinkingNote, effort: 'high' });
  assert.equal(JSON.parse(events[4].data_json).decision, 'ACCEPT');
  assert.equal(JSON.parse(events[1].data_json).secondaryReaction, 'assured');
  assert.deepEqual(JSON.parse(events[2].data_json).keywords, ['tomato dinner', 'salad marketing']);

  const quick = await runGovernedTurn({ message: 'One more.', thinking: false });
  assert.equal(quick.ok, true);
  assert.equal(requests[1].body.reasoning_effort, 'none');
  assert.equal(requests[1].body.stream, false);
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /model considers a short joke/, 'a summary is never passed back as chat history');
  assert.equal(memory.getPublicLlmConfig().thinkingEffort, 'high', 'a per-turn override leaves the saved level intact');
  memory.saveLlmConfig({ thinkingEffort: 'none' });

  const tagged = memory.admitFact({ key: 'tomato', fact: 'Tomato makes Steve laugh.', sourceTurnIds: [turn.assistantTurn.id] });
  const contextual = memory.admitFact({ key: 'salad', fact: 'Tomato salad makes dinner.', sourceScope: 'operator' });
  const duplicate = memory.admitFact({ key: 'second_tomato', fact: ' TOMATO   makes Steve laugh. ', sourceTurnIds: [quick.assistantTurn.id] });
  assert.equal(duplicate.id, tagged.id);
  assert.deepEqual(duplicate.source_turn_ids, [turn.assistantTurn.id, quick.assistantTurn.id]);
  const { searchMemories } = await import(pathToFileURL(path.join(root, 'server/memory-recall.mjs')).href);
  assert.deepEqual(searchMemories('airplane', { reaction: 'amused', secondaryReaction: 'curious' }).details, [],
    'a reaction alone never brings back a memory with nothing to do with the topic');
  const ranked = searchMemories('Tomato salad dinner', { reaction: 'amused', secondaryReaction: 'curious' });
  assert.deepEqual(ranked.details.map(entry => [entry.id, entry.bucket]), [[contextual.id, 'topic'], [tagged.id, 'topic']]);
  const offMood = searchMemories('Tomato salad dinner', { reaction: 'sad', secondaryReaction: 'nervous' });
  assert.deepEqual(offMood.details.map(entry => [entry.id, entry.bucket]), [[contextual.id, 'topic'], [tagged.id, 'topic']],
    'reaction labels no longer steer recall');
  assert.deepEqual(offMood.skipped, []);
  assert.deepEqual(searchMemories('airplane', { reaction: 'sad', secondaryReaction: 'nervous' }).details, []);
  const phrased = searchMemories('airplane', { reaction: 'sad', secondaryReaction: 'nervous', keywords: ['tomato laugh'] });
  assert.deepEqual(phrased.details.map(entry => [entry.id, entry.bucket]), [[tagged.id, 'topic'], [contextual.id, 'topic']],
    'search phrases from the appraisal find on-topic memories');
  assert.deepEqual([...phrased.details[0].matchedWords].sort(), ['laugh', 'tomato']);
  assert.deepEqual(searchMemories('airplane', { situation: 'Something made Steve laugh' }).details, [],
    'the appraisal’s read of the situation never brings a memory up on its own');
  const situated = searchMemories('Tomato', { situation: 'Something made Steve laugh' });
  assert.deepEqual(situated.details.map(entry => entry.id), [tagged.id, contextual.id],
    'but its words still rank memories that match the topic');
  assert.deepEqual(phrased.details[0].reactions.sort(), ['assured', 'surging'], 'the turn’s reactions tag the memory');
  const excluded = memory.admitFact({ key: 'ski', fact: 'Buy new ski boots.', sourceTurnIds: [turn.assistantTurn.id] });
  for (let i = 0; i < 12; i++) {
    memory.admitFact({ key: `tomato_${i}`, fact: `Tomato debate alternative ${i}.`, sourceTurnIds: [turn.assistantTurn.id] });
  }
  const full = searchMemories('Tomato debate', { reaction: 'amused', secondaryReaction: 'curious' });
  assert.equal(full.details.length, 8, 'one search fills up to 8 slots');
  assert.ok(full.details.every(entry => entry.bucket === 'topic'));
  assert.equal(new Set(full.details.map(entry => entry.id)).size, 8);
  assert.ok(full.details.every(entry => entry.id !== excluded.id));
  assert.ok(!full.skipped.some(entry => entry.id === excluded.id), 'an off-topic memory is not even a candidate');
  assert.ok(full.skipped.length && full.skipped.every(entry => entry.reason === 'slots'));
  assert.deepEqual(full.mood, { intensity: 0, tilt: 0 }, 'no mood given, no tint');

  // An approved link brings back a memory nothing else would have found, and says how it connects.
  const anchor = full.details.find(entry => entry.bucket === 'topic');
  const addLink = (from, to, relation, status) => memory.getDb().prepare(`INSERT INTO memory_links
    (from_id, to_id, relation, reason, status, source, created_at) VALUES (?, ?, ?, 'test', ?, 'operator', ?)`)
    .run(from, to, relation, status, new Date().toISOString());
  addLink(excluded.id, anchor.id, 'explains', 'approved');
  const pendingOnly = memory.admitFact({ key: 'kayak', fact: 'Kayak paddles hang in the garage.', sourceScope: 'operator' });
  addLink(anchor.id, pendingOnly.id, 'related', 'pending');
  const linked = searchMemories('Tomato debate', { reaction: 'amused', secondaryReaction: 'curious' });
  const viaLink = linked.details.filter(entry => entry.bucket === 'linked');
  assert.deepEqual(viaLink.map(entry => entry.id), [excluded.id], 'only approved links count');
  assert.deepEqual(viaLink[0].via, { id: anchor.id, relation: 'explains' });
  assert.match(viaLink[0].linkNote, /^explains “/u);
  assert.match(linked.memories.find(entry => entry.id === excluded.id).linkNote, /^explains “/u);
  assert.equal(linked.details.length, 9);
  memory.getDb().exec('DELETE FROM memory_links');

  sleepReply = 'down';
  const turnsBefore = memory.getActiveStmTurns().map(item => item.id);
  const moodBefore = memory.getLatestAffectState();
  const refused = await runSleepCycle();
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Sleep needs GPT/);
  assert.deepEqual(memory.getActiveStmTurns().map(item => item.id), turnsBefore, 'a failed Sleep leaves the chat alone');
  assert.deepEqual(memory.getLatestAffectState(), moodBefore, 'and leaves the mood alone');
  assert.deepEqual(memory.getRecentDreams(5).filter(item => /fallback/.test(item.tags_json)), []);
  sleepReply = 'cut';
  const cutOff = await runSleepCycle();
  assert.equal(cutOff.ok, false);
  assert.match(cutOff.error, /cut off/);
  assert.deepEqual(memory.getActiveStmTurns().map(item => item.id), turnsBefore, 'a cut-off Sleep changes nothing');
  requests.pop();
  sleepReply = 'stop';

  const sleep = await runSleepCycle();
  assert.equal(sleep.ok, true);
  assert.equal(sleep.provider, 'OpenAI');
  assert.equal(requests[2].url, cloud);
  assert.equal(requests[2].authorization, 'Bearer fixture-cloud-key');
  assert.equal(requests[2].body.model, 'gpt-5.6-terra');
  assert.equal(requests[2].body.reasoning_effort, 'low');
  assert.match(requests[2].body.messages[1].content, /Defend tomatoes\./);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'data/llm_config.json'), 'utf8'), /fixture-cloud-key/);
  const remembered = await runGovernedTurn({ message: 'Take up the tomato debate again.' });
  const recallPrompt = requests.at(-1).body.messages[0].content;
  assert.match(recallPrompt, /What you remember/);
  assert.doesNotMatch(recallPrompt, /Buy new ski boots|Recent dreams|A mock tomato debate|stuck inside|catgirl/);
  assert.ok(remembered.receipt.recalledFactIds.length);

  assert.equal(memory.getContextPressure().thresholdTokens, 10_000);
  const earlyLine = 'The callback is a rubber duck in charge of the elevator.';
  for (let i = 0; i < 16; i++) {
    memory.appendStmTurn({ role: 'user', content: i === 0 ? earlyLine : `Elevator report ${i}. ${'Floors. '.repeat(34)}` });
    memory.appendStmTurn({ role: 'assistant', content: `Report received ${i}.` });
  }
  const followup = 'Do you remember who runs the elevator?';
  await runGovernedTurn({ message: followup });
  assert.ok(requests.at(-1).body.messages.length > 25);
  assert.ok(requests.at(-1).body.messages.some(message => message.content === earlyLine));
  assert.equal(requests.at(-1).body.messages.at(-1).content, followup);

  memory.saveLlmConfig({ sleepThresholdTokens: 400 });
  const oversized = 'Elevator diary. '.repeat(110);
  await runGovernedTurn({ message: oversized });
  assert.equal(requests.at(-1).body.messages.length, 2);
  assert.equal(requests.at(-1).body.messages.at(-1).content, oversized.trim());

  const archived = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const active = memory.appendStmTurn({ role: 'user', content: 'Fresh conversation.' });
  const { getDreamConsole, writeTrainingDream } = await import(modulePath('dream-preview'));
  const identity = memory.getIdentityContext();
  assert.deepEqual(getDreamConsole().dreams, [], 'Sleep summaries stay out of the Dreams tab');
  const callsBefore = requests.length;
  const kept = await writeTrainingDream(archived.archiveId);
  const dreamCall = requests.at(-1);
  assert.equal(requests.length, callsBefore + 1);
  assert.equal(dreamCall.url, cloud);
  assert.equal(dreamCall.body.model, 'gpt-5.6-terra');
  const source = JSON.parse(dreamCall.body.messages[1].content);
  assert.equal(source.savedExchange, archived.archiveId);
  assert.ok(source.turns.some(item => item.text === earlyLine));
  assert.ok(source.turns.every(item => item.id !== active.id));
  const dreamTab = getDreamConsole();
  assert.equal(dreamTab.dreams.length, 1, 'the dream is kept without review');
  assert.equal(dreamTab.dreams[0].title, 'Night Shift');
  assert.equal(dreamTab.dreams[0].sourceExchangeId, archived.archiveId);
  assert.deepEqual(dreamTab.dreaming, []);
  assert.equal(await writeTrainingDream(archived.archiveId), null, 'one dream per saved conversation');
  assert.equal(requests.length, callsBefore + 1);
  assert.equal(kept.title, 'Night Shift');
  const stored = memory.getRecentDreams(1)[0];
  assert.deepEqual(JSON.parse(stored.source_turn_ids), source.turns.map(item => item.id));
  assert.match(fs.readFileSync(path.join(root, 'data/dreams', stored.dream_file), 'utf8'), /Fictional dream from saved exchange/);
  assert.equal(memory.getIdentityContext(), identity);
  assert.deepEqual(memory.getActiveStmTurns().map(t => t.id), [active.id]);

  const { changeActivity } = await import(modulePath('activities'));
  const round = changeActivity({ activityId: 'premise_deck', payload: { draw: true, order: 'test' } });
  assert.match(round.context.summary, /middle seat on an airplane/i);
  const cardMemory = memory.admitFact({ key: 'airplane_seat', fact: 'Airplane middle seat passengers were discussed.' });
  const nameMemory = memory.admitFact({ key: 'user_name', fact: "The user's name is Brad." });
  const nameTurn = await runGovernedTurn({ message: "What's my name?" });
  assert.ok(nameTurn.receipt.recalledFactIds.includes(nameMemory.id));
  assert.ok(!nameTurn.receipt.recalledFactIds.includes(cardMemory.id), 'the active card does not become a search term for a typed question');
  const appraisalInput = JSON.parse(appraisals.at(-1).messages[1].content);
  assert.equal(appraisalInput.latest, "What's my name?");
  assert.equal(appraisalInput.activity, 'Open Conversation');
  const namePrompt = requests.at(-1).body.messages[0].content;
  assert.match(namePrompt, /\[confirmed fact; sources: operator(; you felt [^\]]+)?\] The user's name is Brad\./);
  assert.match(namePrompt, /:\nAbout them:\n  - \[confirmed fact/, 'recalled memories are grouped by who they are about');
  assert.match(namePrompt, /Confirmed facts are true. Bring them up yourself when they connect to what's being said, not only when asked/,
    'Steve is told to trust and use a recalled fact like his host’s name');
  assert.doesNotMatch(namePrompt, /force them in|background for this reply/);

});

test('shared history keeps full legacy conversations together', async (t) => {
  const root = makeTempWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { buildConversationHistory } = await import(pathToFileURL(path.join(root, 'server/turn.mjs')).href);

  const turns = [
    { role: 'user', mode: 'collab', content: 'Long architecture note about lighting' },
    { role: 'assistant', mode: 'collab', pose: 'thinking', content: 'Multi-paragraph brainstorm response' },
    { role: 'user', mode: 'stream', content: 'Chat asks why you have cat ears' },
  ];

  const messages = buildConversationHistory(turns);
  assert.equal(messages.length, 3);
  assert.equal(messages[2].content, 'Chat asks why you have cat ears');
  assert.equal(messages[1].content, 'Multi-paragraph brainstorm response');
  assert.equal(messages[1].role, 'assistant');
});

test('memory links are suggested by GPT, wait for review, and follow corrected memories', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const links = await load('memory-links');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const add = (key, fact) => memory.admitFact({ key, fact }).id;
  const home = add('lives_with_parents', 'The user lives with their parents.');
  const lonely = add('isolation_bad_days', 'The user’s bad days come from isolation.');
  const company = add('wants_companionship', 'The user wants companionship.');
  const magic = add('plays_magic', 'The user has played Magic for 30 years.');
  let reply = {};
  let sent;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(options.body);
    assertOpenAiJsonRule(body);
    sent = JSON.parse(body.messages[1].content);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ links: reply.links }) }, finish_reason: reply.finish || 'stop' }] });
  });

  reply.links = [
    { from: lonely, to: company, relation: 'explains', reason: 'Isolation is why company matters.' },
    { from: company, to: lonely, relation: 'related', reason: 'Same pair, other way round.' },
    { from: home, to: 999, relation: 'related', reason: 'Not a memory.' },
    { from: magic, to: magic, relation: 'related', reason: 'Itself.' },
    { from: home, to: magic, relation: 'friends', reason: 'Not a relation.' },
    { from: home, to: lonely, relation: 'context_for', reason: '' },
    { from: home, to: lonely, relation: 'context_for', reason: '  Living   at home shapes it.  ' },
  ];
  assert.deepEqual(await links.suggestMemoryLinks(), { added: 2 });
  assert.deepEqual(sent.memories.map(item => item.id).sort(), [home, lonely, company, magic].sort());
  const pending = links.listMemoryLinks();
  assert.deepEqual(pending.map(link => [link.from, link.to, link.relation, link.status]), [
    [lonely, company, 'explains', 'pending'], [home, lonely, 'context_for', 'pending'],
  ], 'invalid IDs, self links, unknown relations, blank reasons and repeat pairs are dropped');
  assert.equal(pending[1].reason, 'Living at home shapes it.');

  const [why, background] = pending;
  assert.equal(links.reviewMemoryLink(why.id, 'approved').status, 'approved');
  assert.throws(() => links.reviewMemoryLink(why.id, 'dismissed'), /already reviewed/);
  assert.equal(links.reviewMemoryLink(background.id, 'dismissed'), null);

  reply.links = [
    { from: home, to: lonely, relation: 'related', reason: 'Dismissed before, so not again.' },
    { from: company, to: magic, relation: 'related', reason: 'Board games.' },
  ];
  assert.deepEqual(await links.suggestMemoryLinks(), { added: 1 });
  const pair = (a, b) => [a, b].sort((x, y) => x - y).join('-');
  assert.deepEqual(sent.alreadyLinked.map(([a, b]) => pair(a, b)).sort(), [pair(lonely, company), pair(home, lonely)].sort(),
    'GPT is told which pairs are already decided, approved or dismissed');

  reply = { links: [{ from: home, to: magic, relation: 'related', reason: 'Cut off.' }], finish: 'length' };
  await assert.rejects(links.suggestMemoryLinks(), /could not read/);
  assert.equal(links.listMemoryLinks().length, 2, 'a cut-off reply changes nothing');

  const corrected = memory.admitFact({ key: 'wants_companionship', fact: 'The user wants someone to watch TV and play board games with.' }).id;
  const followed = links.listMemoryLinks();
  assert.deepEqual(followed.map(link => [link.from, link.to]), [[lonely, corrected], [corrected, magic]],
    'a corrected memory keeps its links');
  assert.deepEqual(links.listReplacedMemories().map(item => [item.id, item.replacedBy]), [[company, corrected]]);

  assert.throws(() => links.addMemoryLink({ from: home, to: home, relation: 'related' }), /two different/);
  assert.throws(() => links.addMemoryLink({ from: home, to: magic, relation: 'friends' }), /how the memories relate/);
  const mine = links.addMemoryLink({ from: home, to: lonely, relation: 'context_for', reason: 'I know this one.' });
  assert.deepEqual([mine.status, mine.source], ['approved', 'operator'], 'the operator can link a pair GPT was told to skip');
  links.removeMemoryLink(mine.id);
  assert.ok(!links.listMemoryLinks().some(link => link.id === mine.id));
  assert.throws(() => links.removeMemoryLink(mine.id), /no longer exists/);

  memory.supersedeFactById(magic);
  assert.deepEqual(links.listMemoryLinks().map(link => link.to), [corrected], 'retiring a memory drops its links');
});

test('a reviewed conversation links its new memories to their likeliest partners, once', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const extraction = await load('memory-extraction');
  const links = await load('memory-links');
  const consolidation = await load('consolidation');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const d = memory.getDb();
  const calm = JSON.stringify({ posture: 0.7, momentum: 0.8, confidence: 0.75 });
  const upset = JSON.stringify({ posture: 0.3, momentum: 0.15, confidence: 0.2 });
  const add = (key, fact, mood = null) => {
    const id = memory.admitFact({ key, fact }).id;
    if (mood) d.prepare('UPDATE ltm_facts SET affect_json = ? WHERE id = ?').run(mood, id);
    return id;
  };
  // An older library: one memory shares words with what's coming, one shares a mood, the rest are noise.
  const telescope = add('owns_telescope', 'The user owns a backyard telescope for looking at galaxies.');
  const happy = add('likes_mornings', 'The user feels great on sunny mornings.', calm);
  const noise = Array.from({ length: 30 }, (_, i) => add(`noise_${i}`, `The user once bought item number ${i} at a flea market.`));
  // Everything already in the library has been looked at.
  for (const id of links.unlinkedMemoryIds()) d.prepare("INSERT INTO memory_link_passes (memory_id, source, checked_at) VALUES (?, 'manual', 'then')").run(id);
  assert.deepEqual(links.unlinkedMemoryIds(), []);

  const userLine = 'I keep reading about JWST galaxies that should not exist.';
  const steveLine = 'I would rather say I do not know than make up a source.';
  const userTurn = memory.appendStmTurn({ role: 'user', content: userLine });
  const steveTurn = memory.appendStmTurn({ role: 'assistant', content: steveLine });
  const saved = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  let linkRequest = null;
  let linkSystem = '';
  let linkCalls = 0;
  let linkReply = [];
  const reply = content => Response.json({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assertOpenAiJsonRule(body);
    const system = body.messages[0].content;
    if (system.includes('remembers facts about the person')) {
      return reply({ proposals: [
        { about: 'user', key: 'loves_galaxies', fact: 'The user loves reading about strange galaxies.', category: 'preference',
          action: 'new', targetId: null, reason: 'Keeps coming up.', evidence: [{ turnId: userTurn.id, quote: userLine }] },
        { about: 'steve', key: 'steve_no_fake_sources', fact: 'Steve would rather admit he does not know than invent a source.', category: 'tendency',
          action: 'new', targetId: null, reason: 'A value.', evidence: [{ turnId: steveTurn.id, quote: steveLine }] },
      ] });
    }
    if (system.includes('Find meaningful links')) {
      linkCalls++;
      linkSystem = system;
      linkRequest = JSON.parse(body.messages[1].content);
      return reply({ links: linkReply });
    }
    throw new Error(`Unexpected model call: ${system.slice(0, 60)}`);
  });

  await extraction.extractMemoryExchange(saved.archiveId);
  const [galaxyProposal, steveProposal] = extraction.getMemoryExchange(saved.archiveId).proposals;
  memory.reviewProposal(galaxyProposal.id, 'approved');
  assert.equal(await links.linkAfterReview(galaxyProposal.id), null, 'nothing runs while the conversation still has suggestions to decide');
  assert.equal(linkCalls, 0);

  memory.reviewProposal(steveProposal.id, 'approved');
  const galaxies = memory.listActiveFacts(-1).find(fact => fact.key === 'loves_galaxies').id;
  const honest = memory.listActiveFacts(-1).find(fact => fact.key === 'steve_no_fake_sources').id;
  d.prepare('UPDATE ltm_facts SET affect_json = ? WHERE id = ?').run(calm, galaxies);
  d.prepare('UPDATE ltm_facts SET affect_json = ? WHERE id = ?').run(upset, honest);
  linkReply = [
    { from: telescope, to: galaxies, relation: 'context_for', strength: 3, reason: 'The telescope is how they look at galaxies.' },
    { from: happy, to: galaxies, relation: 'related', strength: 1, reason: 'Too loose to keep.' },
    { from: telescope, to: happy, relation: 'related', strength: 3, reason: 'Touches nothing new.' },
    { from: honest, to: galaxies, relation: 'related', strength: 2, reason: 'He wanted real sources about the galaxies.' },
  ];
  let prepared = false;
  const [result, twin] = await Promise.all([
    links.linkAfterReview(steveProposal.id, { prepare: async () => { prepared = true; } }),
    links.linkAfterReview(galaxyProposal.id),
  ]);
  assert.ok(prepared, 'the new memories are indexed before partners are picked');
  assert.equal(twin, null, 'a conversation already being linked is not linked twice at once');
  assert.deepEqual(result, { conversation: saved.archiveId, memories: 2, added: 2 });
  assert.deepEqual(linkRequest.focus.sort(), [galaxies, honest].sort());
  const sent = linkRequest.memories.map(item => item.id);
  assert.ok(sent.length <= 2 + 2 * links.PARTNERS_PER_MEMORY && sent.length < 34, 'GPT sees the new memories and their partners, not the whole library');
  assert.ok(sent.includes(telescope), 'a shared word makes a partner');
  assert.ok(sent.includes(happy), 'a shared mood makes a partner');
  assert.ok(noise.some(id => !sent.includes(id)), 'unrelated memories stay out');
  assert.deepEqual(linkRequest.sharedMood, [[galaxies, happy]], 'pairs saved in the same mood are flagged');
  assert.equal(linkRequest.memories.find(item => item.id === honest).about, 'steve');
  assert.match(linkSystem, /Fewer, stronger links/);
  const pending = links.listMemoryLinks().map(link => [link.from, link.to, link.relation]);
  assert.deepEqual(pending, [[telescope, galaxies, 'context_for'], [honest, galaxies, 'related']],
    'weak links and links that touch nothing new are dropped');
  assert.deepEqual(links.unlinkedMemoryIds(), [], 'both new memories are marked as looked at');

  assert.equal(await links.linkAfterReview(steveProposal.id), null, 'a conversation is linked once');
  assert.equal(linkCalls, 1);
});

test('dreams keep their own memories first, follow links, and add mood-matched callbacks with feelings', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const links = await load('memory-links');
  const consolidation = await load('consolidation');
  t.after(() => {
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const d = memory.getDb();
  const glad = JSON.stringify({ posture: 0.55, momentum: 0.8, confidence: 0.7 });
  const flat = JSON.stringify({ posture: 0.5, momentum: 0.5, confidence: 0.5 });
  assert.equal(consolidation.feelingOf(JSON.parse(glad)), 'on a roll, sure', 'the two clearest lifts above resting');
  assert.equal(consolidation.feelingOf(JSON.parse(flat)), null, 'a resting mood names no feeling');

  const add = (key, fact, extra = {}) => memory.admitFact({ key, fact, ...extra }).id;
  const telescope = add('owns_telescope', 'The user owns a backyard telescope for looking at galaxies.', { affect: JSON.parse(glad) });
  const honest = add('steve_galaxy_takes', 'Steve has strong opinions about galaxies and dark matter.', { provenance: 'steve_self' });
  const unrelated = add('likes_soup', 'The user likes tomato soup.');
  const userLine = 'Those JWST galaxies are too big to exist.';
  const userTurn = memory.appendStmTurn({ role: 'user', content: userLine });
  memory.appendStmTurn({ role: 'assistant', content: 'Cosmology is having a week.' });
  const saved = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const turnIds = JSON.parse(d.prepare('SELECT source_turn_ids FROM training_exchanges WHERE id = ?').get(saved.archiveId).source_turn_ids);
  const fresh = add('loves_odd_galaxies', 'The user loves reading about galaxies that should not exist.', { sourceTurnIds: [userTurn.id], affect: JSON.parse(glad) });
  // Evidence ties a memory to the turns it was saved from (the proposal row is not needed here).
  d.exec('PRAGMA foreign_keys = OFF');
  d.prepare("INSERT INTO memory_evidence (proposal_id, turn_id, quote_start, quote, memory_id, turn_at, activity_id) VALUES (0, ?, 0, ?, ?, 'now', 'open_conversation')").run(userTurn.id, userLine, fresh);
  const conversations = [{ conversation: saved.archiveId, lines: [`User: ${userLine}`], turnIds }];

  const plain = await consolidation.selectDreamMemories(d, turnIds, conversations);
  assert.equal(plain[0].id, fresh, 'the dreamed conversation’s own memory leads');
  assert.equal(plain[0].feeling, 'on a roll, sure', 'each memory carries what Steve felt');
  const callbacks = plain.filter(item => item.callback).map(item => item.id);
  assert.deepEqual(callbacks, [honest, telescope], 'callbacks really arrive, Steve’s own first');
  assert.ok(!callbacks.includes(unrelated), 'an off-topic memory is not a callback');

  // A busy conversation: more linked memories than the limit never pushes its own memory out.
  const many = Array.from({ length: 14 }, (_, i) => add(`older_${i}`, `An older memory number ${i}.`));
  for (const id of many) links.addMemoryLink({ from: id, to: fresh, relation: 'related', reason: 'Old friend.' });
  const busy = await consolidation.selectDreamMemories(d, turnIds, conversations);
  assert.equal(busy.length, 12);
  assert.equal(busy[0].id, fresh);
  assert.ok(busy.slice(1).every(item => item.linked), 'linked memories fill the rest; callbacks only get spare room');
});

test('a dream made from memories alone uses the dream writer and hangs exactly among its memories', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const consolidation = await load('consolidation');
  t.after(() => {
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const glad = { posture: 0.55, momentum: 0.8, confidence: 0.7 };
  const cake = memory.admitFact({ key: 'loves_breakfast', fact: 'The user loves cinnamon rolls and breakfast.', affect: glad }).id;
  const glaze = memory.admitFact({ key: 'steve_glaze_side', fact: 'Steve wants cream cheese glaze on the side.', provenance: 'steve_self' }).id;
  const other = memory.admitFact({ key: 'likes_soup', fact: 'The user likes tomato soup.' }).id;
  let request = null;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    request = JSON.parse(options.body);
    assertOpenAiJsonRule(request);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ title: 'The Glaze Treaty', dream: 'A roll on a plate.', motifs: ['glaze'] }) }, finish_reason: 'stop' }] });
  });
  const config = { apiKey: 'fixture', chatModel: 'fixture-model' };

  const dream = await consolidation.writeMemoryDream([cake, glaze], config);
  assert.match(request.messages[0].content, /sleeping on a handful of his memories/);
  assert.match(request.messages[0].content, /Return one JSON object/, 'it shares the sleep dream rules');
  const sent = JSON.parse(request.messages[1].content);
  assert.deepEqual(sent.memories.map(item => [item.id, item.about]), [[cake, 'the user'], [glaze, 'Steve']]);
  assert.equal(sent.memories[0].feeling, 'on a roll, sure', 'each memory carries what Steve felt');
  assert.ok(!('conversations' in sent));
  assert.equal(dream.title, 'The Glaze Treaty');
  const [moon] = consolidation.listDreamMoons().filter(item => item.id === dream.id);
  assert.equal(moon.source, 'exact');
  assert.deepEqual(moon.memoryIds, [cake, glaze], 'the moon hangs by exactly the memories it was made from');
  assert.deepEqual([moon.origin, moon.motifs, moon.model], [{ kind: 'memories' }, ['glaze'], 'fixture-model'], 'the moon carries what the Dreams tab shows');
  const imagination = await load('imagination');
  imagination.applyAisfMutations('CREATE(artifact, The Glaze Treaty)', { source: 'test' });
  imagination.applyAisfMutations('CREATE(place, Soup Kitchen)', { source: 'test' });
  const named = await consolidation.writeMemoryDream([cake, glaze], config);
  const [namedMoon] = consolidation.listDreamMoons().filter(item => item.id === named.id);
  assert.deepEqual(namedMoon.pieces.map(piece => [piece.type, piece.name]), [['artifact', 'The Glaze Treaty']],
    'a dream his world never recorded shows the pieces its story names, and only those');
  assert.equal(memory.getDb().prepare('SELECT count(*) n FROM dream_shows').get()?.n ?? 0, 0, 'no show is made');
  const { getDreamConsole } = await load('dream-preview');
  const listed = getDreamConsole().dreams.find(item => item.id === dream.id);
  assert.deepEqual(listed?.memoryIds, [cake, glaze], 'the Dreams page lists it, with the memories it came from');

  await assert.rejects(consolidation.writeMemoryDream([cake], config), /two or more/);
  memory.getDb().prepare("UPDATE ltm_facts SET status = 'retired' WHERE id = ?").run(other);
  await assert.rejects(consolidation.writeMemoryDream([cake, other], config), /two or more active/, 'a retired memory cannot be dreamed');
});

test('a dream reads a long conversation from both ends, so its ending survives', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const consolidation = await load('consolidation');
  t.after(() => {
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const say = (role, i, size) => memory.appendStmTurn({ role, content: `turn ${i} ${'x'.repeat(size)}` });
  for (let i = 0; i < 4; i++) say(i % 2 ? 'assistant' : 'user', i, 50);
  const short = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const brief = consolidation.conversationExcerpt(memory.getDb(), short.archiveId);
  assert.equal(brief.lines.length, 4, 'a short conversation is read whole');
  assert.ok(!brief.lines.some(line => line.includes('left out')));

  for (let i = 0; i < 40; i++) say(i % 2 ? 'assistant' : 'user', i, 1000);
  const long = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const { lines, turnIds } = consolidation.conversationExcerpt(memory.getDb(), long.archiveId);
  assert.equal(turnIds.length, 40, 'every turn still counts as dreamed');
  assert.match(lines[0], /^User: turn 0 /);
  assert.match(lines.at(-1), /^Steve: turn 39 /, 'the ending survives');
  const marker = lines.findIndex(line => line.includes('from the middle left out'));
  assert.ok(marker > 0 && marker < lines.length - 1, 'the gap is marked where it is');
  assert.ok(lines.filter((_, i) => i !== marker).every(line => line.length <= 'Steve: '.length + 900), 'each turn is clipped');
  assert.ok(lines.join('').length <= 12000 + 60, 'the conversation stays within its budget');
  assert.ok(lines[marker].startsWith(`(${40 - lines.length + 1} turns`), 'the marker counts what was left out');
});

test('consolidation searches for Steve, links what is new, dreams, and only proposes identity', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const extraction = await load('memory-extraction');
  const consolidation = await load('consolidation');
  const affect = await load('affect');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY;
    else process.env.STEVE_OPENAI_API_KEY = previousKey;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const activity = { activity_id: 'conversation_starters', activity_run_id: 'run-a', activity_context_id: 'context-a' };
  const userLine = 'I finally 100% did Elden Ring.';
  const steveLine = 'Ladders in Souls games are a war crime.';
  const userTurn = memory.appendStmTurn({ role: 'user', content: userLine, activity });
  const steveTurn = memory.appendStmTurn({ role: 'assistant', content: `Respect. ${steveLine}`, activity });
  const saved = memory.clearActiveExchange({ disposition: 'saved_for_training' });
  const calls = { self: 0, sleep: 0, dream: 0, identity: 0 };
  let identityReply = null;
  let identityRequest = null;
  let sleepRequest = null;
  const reply = content => Response.json({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assertOpenAiJsonRule(body);
    const system = body.messages[0].content;
    const input = JSON.parse(body.messages[1].content);
    if (system.includes('remembers facts about the person')) {
      return reply({ proposals: [{ about: 'user', key: 'elden_ring_completion', fact: 'The user has 100% completed Elden Ring.', category: 'general',
        action: 'new', targetId: null, reason: 'A real milestone.', evidence: [{ turnId: userTurn.id, quote: userLine }] }] });
    }
    if (system.includes('Extract durable facts about Steve himself')) {
      calls.self++;
      return reply({ proposals: [{ about: 'steve', key: 'steve_hates_souls_ladders', fact: 'Steve thinks Souls-game ladders are badly hidden.',
        category: 'opinion', action: 'new', targetId: null, reason: 'A take he repeats.', evidence: [{ turnId: steveTurn.id, quote: steveLine }] }] });
    }
    if (system.includes('You are Steve’s sleeping mind') && body.messages.length > 2) {
      const { ids } = JSON.parse(body.messages.at(-1).content);
      const other = id => input.memories.find(item => item.id !== id).id;
      return reply({ memories: ids.map(id => ({ id, links: [{ to: other(id), relation: 'related', reason: 'Both are about games.' }] })) });
    }
    if (system.includes('You are Steve’s sleeping mind')) {
      calls.sleep++;
      sleepRequest = input;
      const [a, b] = input.memories.map(item => item.id);
      return reply({ links: input.links.length ? [] : [{ from: a, to: b, relation: 'related', reason: 'Both are about Souls games.' }] });
    }
    if (system.includes('Write one fictional dream')) {
      calls.dream++;
      assert.equal(input.conversations.length, 1);
      assert.ok(input.conversations[0].lines.some(line => line.includes(steveLine)));
      return reply({ title: 'The Mustard Ladder', dream: 'I climbed a ladder made of yellow paint.', motifs: ['ladders'] });
    }
    if (system.includes('You write Steve’s identity notes')) {
      calls.identity++;
      identityRequest = input;
      return reply(identityReply ?? { unchanged: false, changes: ['First notes.'],
        identity: '## Who you talk with\n- They finished Elden Ring.\n\n## Who you are\n- Nothing about yourself is confirmed yet.' });
    }
    throw new Error(`Unexpected model call: ${system.slice(0, 60)}`);
  });

  // An older extraction: facts about the user only, so Steve was never searched for.
  await extraction.extractMemoryExchange(saved.archiveId);
  memory.getDb().prepare('DELETE FROM self_extractions WHERE exchange_id = ?').run(saved.archiveId);
  const [userProposal] = extraction.getMemoryExchange(saved.archiveId).proposals;
  memory.reviewProposal(userProposal.id, 'approved');
  memory.admitFact({ key: 'souls_games_interest', fact: 'The user plays Dark Souls games.' });
  assert.deepEqual(consolidation.getConsolidation().waiting, { conversations: 1, memories: 2, selfBacklog: 1 });

  // Bedtime: one reviewed conversation doesn't make him due at five; at a threshold of one it does. Nothing starts on its own.
  assert.deepEqual(consolidation.getConsolidation().auto, { every: 5, ready: 1 });
  assert.equal(consolidation.isBedtimeDue(), false);
  assert.equal(consolidation.isBedtimeDue({ every: 1 }), true);
  assert.equal(consolidation.getBedtime().running, false, 'being due never starts a run by itself');
  const announced = [];
  consolidation.onRunStep(() => announced.push(consolidation.getBedtime().step));
  consolidation.onRunDream(dreamId => announced.push(`show for dream ${dreamId}`));
  affect.applyAffectShift({ momentum: 0.3 });
  assert.notDeepEqual(affect.getAffectState(), affect.AFFECT_BASELINE);
  const first = consolidation.startConsolidation({ trigger: 'bedtime' });
  assert.equal(consolidation.getBedtime().running, true);
  assert.equal(consolidation.isBedtimeDue({ every: 1 }), false, 'asleep is not due');
  assert.equal(consolidation.startConsolidation().busy, true, 'one run at a time');
  const run = await first.done;
  consolidation.onRunStep(null);
  consolidation.onRunDream(null);
  assert.deepEqual(announced, ['self', 'self', 'sleep', 'dream', 'imagination', `show for dream ${run.steps.dream.id}`, 'identity', null],
    'every step reaches the ritual, then the wake; the dream’s show waits until his world has grown, so new pieces get their art');
  assert.equal(run.status, 'complete');
  assert.deepEqual(run.steps.affectReset, affect.AFFECT_BASELINE);
  assert.deepEqual(memory.getLatestAffectState(), affect.AFFECT_BASELINE);
  assert.equal(run.steps.trigger, 'bedtime');
  assert.equal(consolidation.getBedtime().lastRun.id, run.id);
  assert.equal(consolidation.isBedtimeDue({ every: 1 }), false, 'covered conversations do not make him sleepy again');
  assert.match(run.steps.snapshot, /before-consolidation$/, 'every run snapshots Steve first');
  assert.ok(fs.existsSync(path.join(root, 'data', 'snapshots', run.steps.snapshot, 'steve.db')));
  assert.deepEqual(calls, { self: 1, sleep: 1, dream: 1, identity: 1 });
  assert.deepEqual(run.steps.self, { conversations: 1, proposals: 1 });
  assert.equal(run.steps.sleep.read, 2, 'his sleep reads every memory at once');
  assert.equal(run.steps.sleep.links, 1);
  assert.equal(run.steps.sleep.changes[0].op, 'link');
  assert.equal(run.steps.dream.title, 'The Mustard Ladder');
  assert.ok(Array.isArray(run.steps.dream.memoryIds), 'the run keeps which memories the dream was made from');
  const [moon] = consolidation.listDreamMoons().filter(item => item.id === run.steps.dream.id);
  assert.equal(moon.source, 'exact');
  assert.deepEqual(moon.memoryIds, run.steps.dream.memoryIds, 'the constellation hangs the dream by exactly those memories');

  // Steve's self-memory waits for review in its conversation, like any other.
  const selfProposal = extraction.getMemoryExchange(saved.archiveId).proposals.find(p => p.provenance === 'steve_self');
  assert.equal(selfProposal.status, 'pending');
  assert.equal(memory.listActiveFacts().some(fact => fact.provenance === 'steve_self'), false);
  // Identity is built only from approved memories, kept apart by who they are about.
  assert.equal(identityRequest.aboutSteve.length, 0, 'a pending self-memory cannot shape identity yet');
  assert.equal(identityRequest.aboutTheUser.length, 2);
  assert.equal(identityRequest.currentNotes, null);
  assert.match(memory.getIdentityContext(), /No sleep-cycle notes yet/, 'a proposal is not applied until approved');

  const state = consolidation.getConsolidation();
  assert.deepEqual(state.waiting, { conversations: 0, memories: 0, selfBacklog: 0 });
  assert.match(state.pendingIdentity.content, /## Who you are/);
  const dream = memory.getDb().prepare('SELECT consolidation_run_id, source_exchange_id FROM dreams').get();
  assert.deepEqual({ ...dream }, { consolidation_run_id: run.id, source_exchange_id: null });
  assert.equal(memory.getDb().prepare("SELECT count(*) AS n FROM memory_links WHERE status = 'approved'").get().n, 1, 'sleep links without a review');
  assert.equal(memory.getDb().prepare('SELECT count(*) AS n FROM memory_sleep_changes WHERE run_id = ?').get(run.id).n, 1, 'with a receipt');

  consolidation.reviewIdentityProposal(state.pendingIdentity.id, 'approved');
  assert.match(memory.getIdentityContext(), /They finished Elden Ring/);
  assert.throws(() => consolidation.reviewIdentityProposal(state.pendingIdentity.id, 'approved'), /already reviewed/);

  // Next run: Steve's approved self-memory reaches identity; nothing new to link or dream about.
  memory.reviewProposal(selfProposal.id, 'approved');
  identityReply = { unchanged: true };
  const second = await consolidation.startConsolidation().done;
  assert.equal(second.steps.trigger, 'manual');
  assert.equal(second.steps.dream.skipped, 'Nothing new to dream about.');
  assert.equal(second.steps.self.conversations, 0);
  assert.equal(calls.sleep, 2, 'every night sorts his memory');
  assert.ok(sleepRequest.memories.some(item => item.about === 'steve'), 'the new self-memory is sorted with the rest');
  assert.equal(identityRequest.aboutSteve[0].category, 'opinion');
  assert.ok(identityRequest.currentNotes.includes('Elden Ring'));
  assert.equal(second.steps.identity.unchanged, true);
  assert.equal(consolidation.getConsolidation().pendingIdentity, null);
});

test('memory snapshots restore Steve exactly, and a restore can itself be undone', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { listSnapshots, restoreSnapshot, takeSnapshot } = await import('../server/memory-snapshots.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-snapshot-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const dbPath = path.join(dataDir, 'steve.db');
  let db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE ltm_facts (id INTEGER PRIMARY KEY, fact TEXT, generation INTEGER, status TEXT);
    INSERT INTO ltm_facts (fact, generation, status) VALUES ('Brad 100%ed Elden Ring.', 2, 'active');`);
  fs.writeFileSync(path.join(dataDir, 'identity_context_v2.md'), 'before');
  fs.mkdirSync(path.join(dataDir, 'dreams'));
  fs.writeFileSync(path.join(dataDir, 'dreams', 'one.md'), 'first dream');

  const before = takeSnapshot({ dataDir, db, label: 'Before consolidation' });
  assert.match(before.name, /before-consolidation$/);
  assert.equal(before.counts.memories, 1);
  assert.equal(before.counts.links, null, 'missing tables count as unknown, not zero');

  // Consolidation changes things.
  db.exec("INSERT INTO ltm_facts (fact, generation, status) VALUES ('A bad memory.', 2, 'active')");
  fs.writeFileSync(path.join(dataDir, 'identity_context_v2.md'), 'after');
  fs.writeFileSync(path.join(dataDir, 'dreams', 'two.md'), 'second dream');
  db.close();

  assert.throws(() => restoreSnapshot({ dataDir, name: 'nope' }), /No snapshot named/);
  const { restored, safety } = restoreSnapshot({ dataDir, name: before.name });
  assert.equal(restored.name, before.name);
  db = new DatabaseSync(dbPath);
  assert.deepEqual(db.prepare('SELECT fact FROM ltm_facts').all().map(row => row.fact), ['Brad 100%ed Elden Ring.']);
  db.close();
  assert.equal(fs.readFileSync(path.join(dataDir, 'identity_context_v2.md'), 'utf8'), 'before');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'dreams')), ['one.md']);

  // The state the restore replaced was saved too.
  assert.equal(safety.counts.memories, 2);
  assert.deepEqual(listSnapshots(dataDir).map(snap => snap.name).sort(), [before.name, safety.name].sort());
  restoreSnapshot({ dataDir, name: safety.name });
  db = new DatabaseSync(dbPath);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ltm_facts').get().n, 2);
  db.close();
});

test('admitFact captures 6-emotion snapshot and searchMemories ranks mood-congruent matches higher without hiding others', async (t) => {
  const root = makeTempWorkspace();
  const memory = await import(pathToFileURL(path.join(root, 'server/memory.mjs')).href);
  const recall = await import(pathToFileURL(path.join(root, 'server/memory-recall.mjs')).href);
  const affect = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  t.after(() => {
    try { memory.getDb().close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });

  memory.initMemoryStore();
  affect.initAffect();

  const joyful = { posture: 0.8, momentum: 0.92, confidence: 0.75 };
  const anxious = { posture: 0.2, momentum: 0.1, confidence: 0.15 };

  const win = memory.admitFact({ key: 'stream_win', fact: 'Stream audio setup worked cleanly on Friday.', affect: joyful });
  const scare = memory.admitFact({ key: 'stream_scare', fact: 'Stream audio setup nearly crashed during rehearsal.', affect: anxious });

  const whileAnxious = recall.searchMemories('stream audio setup', {}, null, anxious);
  assert.equal(whileAnxious.details.length, 2);
  assert.equal(whileAnxious.details[0].id, scare.id);

  const whileJoyful = recall.searchMemories('stream audio setup', {}, null, joyful);
  assert.equal(whileJoyful.details.length, 2);
  assert.equal(whileJoyful.details[0].id, win.id);

  // Mood tints the whole search: at rest, topic decides; strongly moved, a memory that leans the
  // same way can overtake a slightly better topic match. Mood alone never brings up an unrelated one.
  const checklist = memory.admitFact({ key: 'stream_checklist', fact: 'Stream audio setup checklist lives in the notes.', affect: { ...affect.AFFECT_BASELINE } });
  const nerves = memory.admitFact({ key: 'rehearsal_nerves', fact: 'Rehearsal nerves before showtime.', affect: anxious });
  const atRest = recall.searchMemories('stream audio setup checklist', {}, null, { ...affect.AFFECT_BASELINE });
  assert.equal(atRest.details[0].id, checklist.id, 'resting: the best topic match leads');
  assert.deepEqual(atRest.mood, { intensity: 0, tilt: 0 });
  const moved = recall.searchMemories('stream audio setup checklist', {}, null, anxious);
  assert.equal(moved.details[0].id, scare.id, 'strongly anxious: the anxious memory overtakes');
  assert.equal(moved.mood.tilt, 1);
  assert.equal(moved.mood.feeling, 'losing ground, doubtful');
  assert.equal(moved.details[0].moodMatch, 1);
  assert.equal(moved.details.find(entry => entry.id === win.id).moodMatch, 0, 'a joyful memory leans the other way');
  assert.ok(!moved.details.some(entry => entry.id === nerves.id), 'a matching mood never brings up an off-topic memory');
  assert.equal(moved.memories.find(entry => entry.id === scare.id).feeling, 'losing ground, doubtful', 'each memory says how Steve felt');
  assert.equal(moved.memories.find(entry => entry.id === checklist.id).feeling, undefined, 'a resting memory names no feeling');
  memory.getDb().prepare("UPDATE ltm_facts SET status = 'superseded' WHERE id IN (?, ?)").run(checklist.id, nerves.id);

  // Source-turn affect lookup captures the mood from the original conversation turn, not approval time.
  const t1 = memory.appendStmTurn({ role: 'user', content: 'Audio check 1' });
  const t2 = memory.appendStmTurn({ role: 'assistant', content: 'Checking!' });
  const t3 = memory.appendStmTurn({ role: 'user', content: 'Audio check 2' });
  memory.recordAffectEvent({ kind: 'signal.shift', cause: 'turn_10', delta: {}, resultingState: anxious, sourceTurnIds: [t1.id, t2.id] });
  memory.recordAffectEvent({ kind: 'signal.shift', cause: 'turn_20', delta: {}, resultingState: joyful, sourceTurnIds: [t3.id] });
  const lateApproved = memory.admitFact({ key: 'late_fact', fact: 'Approved later after mood shifted.', sourceTurnIds: [t1.id] });
  const stored = memory.getDb().prepare('SELECT affect_json FROM ltm_facts WHERE id = ?').get(lateApproved.id);
  assert.deepEqual(JSON.parse(stored.affect_json), anxious);
});

test('memories approved after Sleep carry the peak feeling of their turns, not the sleep reset', async (t) => {
  const root = makeTempWorkspace();
  const memory = await import(pathToFileURL(path.join(root, 'server/memory.mjs')).href);
  const affect = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  t.after(() => {
    try { memory.getDb().close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  affect.initAffect();

  const turn = content => memory.appendStmTurn({ role: 'user', content }).id;
  const [t1, t2, t3, t4, t5] = ['The mic died mid-stream', 'Still mad about it', 'ok calming down', 'chat was nice', 'old turn'].map(turn);
  const angry = { posture: 0.9, momentum: 0.2, confidence: 0.3 };
  const cooling = { posture: 0.6, momentum: 0.45, confidence: 0.5 };
  const shift = (state, ids) => memory.recordAffectEvent({ kind: 'signal.shift', cause: 'interaction_modulation', delta: {}, resultingState: state, sourceTurnIds: ids });
  shift(angry, [t1, t2]);
  shift(cooling, [t3, t4]);
  memory.recordAffectEvent({ kind: 'signal.shift', cause: 'interaction_modulation', delta: {}, resultingState: { valence: -0.5, arousal: 0.7, irritation: 0.8 }, sourceTurnIds: [t5] });
  affect.resetAffectOnSleep({ sourceTurnIds: [t1, t2, t3, t4, t5], sourceScope: 'consolidation_batch' });

  const approveWith = (key, sourceTurnIds, sourceScope = 'turns') => {
    const staged = memory.stageMemoryProposal({ key, fact: `${key} happened.`, provenance: 'sleep_extracted', sourceTurnIds, sourceScope });
    const result = memory.reviewProposal(staged.id, 'approved');
    assert.equal(result.ok, true);
    const row = memory.getDb().prepare('SELECT affect_json FROM ltm_facts WHERE id = ?').get(result.admittedFact.id);
    return row.affect_json ? JSON.parse(row.affect_json) : null;
  };

  assert.deepEqual(approveWith('mic_died', [t1]), angry, 'cited turn keeps its own feeling, not the baseline reset');
  assert.deepEqual(approveWith('whole_night', [t1, t2, t3, t4], 'consolidation_batch'), angry, 'a batch keeps its strongest feeling');
  assert.deepEqual(approveWith('calm_bit', [t4]), cooling);
  assert.equal(approveWith('legacy_turn', [t5]), null, 'old-format moods and the reset alone leave no stamp');
});

test('mood similarity tells different feelings apart', async (t) => {
  const root = makeTempWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { moodSimilarity, AFFECT_BASELINE: calm } = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  // Tilted: swinging hard while losing. Rattled: careful and losing. Hyped: all-in and winning.
  const angry = { posture: 0.95, momentum: 0.1, confidence: 0.2 };
  const sad = { posture: 0.1, momentum: 0.1, confidence: 0.15 };
  const hyped = { posture: 0.85, momentum: 0.95, confidence: 0.9 };
  const irked = { ...calm, posture: 0.7 };
  assert.equal(moodSimilarity(calm, calm), 1);
  for (const [a, b] of [[calm, hyped], [calm, angry], [angry, sad], [angry, hyped]]) {
    assert.ok(moodSimilarity(a, b) < 0.2, `far moods stay far (${moodSimilarity(a, b)})`);
  }
  assert.ok(moodSimilarity(irked, calm) > 0.6, 'a small shift still resembles calm');
  assert.ok(moodSimilarity(irked, angry) > moodSimilarity(sad, angry), 'leaning in is closer to tilted than rattled is');
  assert.equal(moodSimilarity(calm, { valence: 0.2 }), 0, 'old-format moods match nothing');
});

test('mood history lists game-mind points with what was said, marks Sleep, and skips old-format moods', async (t) => {
  const root = makeTempWorkspace();
  const memory = await import(pathToFileURL(path.join(root, 'server/memory.mjs')).href);
  const affect = await import(pathToFileURL(path.join(root, 'server/affect.mjs')).href);
  t.after(() => {
    try { memory.getDb().close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  affect.initAffect();
  memory.recordAffectEvent({ kind: 'signal.shift', cause: 'old', delta: {}, resultingState: { valence: 0.2, arousal: 0.4, irritation: 0 } });
  const asked = memory.appendStmTurn({ role: 'user', content: 'Did the   mic\nwork?' });
  const answered = memory.appendStmTurn({ role: 'assistant', content: `Purrfectly! ${'meow '.repeat(60)}` });
  affect.applyAffectShift({ momentum: 0.3, confidence: 0.2 }, 'interaction_modulation', { sourceTurnIds: [asked.id, answered.id] });
  affect.resetAffectOnSleep({ sourceTurnIds: [asked.id, answered.id] });

  const points = memory.listAffectHistory();
  assert.equal(points.length, 2, 'the old 3-axis record is left out');
  assert.equal(points[0].heard, 'Did the mic work?');
  assert.match(points[0].said, /^Purrfectly! meow/);
  assert.ok(points[0].said.length <= 160 && points[0].said.endsWith('…'));
  assert.equal(points[0].delta.momentum, 0.3);
  assert.ok(points[0].state.momentum > affect.AFFECT_BASELINE.momentum);
  assert.equal(points[1].sleep, true);
  assert.equal(points[1].said, '', 'Sleep carries no conversation clip');
  assert.deepEqual(points[1].state, { ...affect.AFFECT_BASELINE });

  // A new game starts his game mind from rest too (Brad, 2026-12-13: the feelings belong to one game).
  affect.applyAffectShift({ momentum: -0.3 }, 'game_turn');
  assert.deepEqual(affect.resetAffectForGame(), { ...affect.AFFECT_BASELINE });
  assert.deepEqual(affect.getAffectState(), { ...affect.AFFECT_BASELINE });
  assert.deepEqual(memory.listAffectHistory().at(-1).state, { ...affect.AFFECT_BASELINE });
});

test('his mood moves the way the appraisal says, from its reactions and intensity alone', async (t) => {
  const root = makeTempWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { moodFromAppraisal } = await import(pathToFileURL(path.join(root, 'server/appraisal.mjs')).href);
  const loss = moodFromAppraisal({ reaction: 'slipping', secondaryReaction: 'doubting', intensity: 4 });
  assert.ok(loss.momentum < -0.1, `a hard loss drops momentum (${loss.momentum})`);
  assert.ok(loss.confidence < 0, 'and confidence');
  assert.equal(loss.posture, 0, 'and leaves posture alone');
  const win = moodFromAppraisal({ reaction: 'surging', intensity: 5 });
  assert.ok(win.momentum > loss.momentum * -1 - 0.05 && win.momentum > 0.1, 'a big win lifts momentum');
  const mild = moodFromAppraisal({ reaction: 'surging', intensity: 1 });
  assert.ok(mild.momentum > 0 && mild.momentum < win.momentum, 'intensity sets the size');
  assert.deepEqual(moodFromAppraisal({ status: 'fallback' }), { posture: 0, momentum: 0, confidence: 0 }, 'no reaction, no change');
});
