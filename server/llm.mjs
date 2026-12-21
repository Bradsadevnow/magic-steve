import { getLlmConfig, saveLlmConfig } from './memory.mjs';
import { readSseEvents } from '../public/js/sse.js';

export function getOpenAiConfig() {
  const apiKey = process.env.STEVE_OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    apiKey,
    chatModel: 'gpt-5.6-terra',
    voiceModel: 'gpt-realtime-2.1-mini',
    voice: process.env.STEVE_OPENAI_VOICE?.trim() || 'cedar',
  };
}

// Who Steve thinks with. STEVE_BRAIN picks the live chat's brain, STEVE_JOBS_BRAIN the background
// jobs' (sleep, memories, links, knowledge); the jobs follow STEVE_BRAIN unless
// told otherwise. 'local' is the model loaded in Unsloth Studio; 'openai' is GPT. Left unset, Steve
// uses GPT when there is an OpenAI key, as he always has. Pictures and web search use the OpenAI key
// whichever brain is chosen, so a local config still carries the key for painting.
function brainChoice(variable) {
  const choice = process.env[variable]?.trim().toLowerCase();
  return choice === 'local' || choice === 'openai' ? choice : null;
}

function brainConfig(choice) {
  const openAi = getOpenAiConfig();
  if (choice === 'local') {
    return { provider: 'local', chatModel: getLlmConfig().model || 'local model', apiKey: openAi?.apiKey ?? null };
  }
  return openAi ? { provider: 'openai', ...openAi } : null;
}

// The Table's Local/OpenAI toggle also picks the chat's brain (2026-12-13, D-021) unless the Chat & memory panel pins
// one (chatBrain 'local' or 'openai', 2026-12-20: flipping the Table to Gemma for a game used to move chat with it).
// The background jobs follow the same choice (2026-12-20, Brad: extract and tune on Gemma without paying for tokens),
// unless STEVE_JOBS_BRAIN is set on purpose.
let tableBrain = null;
/** The Table's brain, 'local' or 'openai'; null goes back to STEVE_BRAIN. Chat follows it unless pinned. */
export function setChatBrain(choice) {
  tableBrain = choice === 'local' || choice === 'openai' ? choice : null;
}

/** Which brain the live chat uses: the panel's pin, else the Table's, else STEVE_BRAIN. */
export function chatBrainChoice() {
  const pinned = getLlmConfig().chatBrain;
  if (pinned === 'local' || (pinned === 'openai' && getOpenAiConfig())) return pinned;
  return tableBrain ?? brainChoice('STEVE_BRAIN');
}

/** The live chat's brain, or null to use the local model the old way. */
export function getChatConfig() {
  return brainConfig(chatBrainChoice());
}

/**
 * The background jobs' brain (extraction, links, learning, sleep), or null when they have none (no key, and not told
 * to think locally). STEVE_JOBS_BRAIN, when set, wins; otherwise the jobs think with the same brain as the chat.
 */
export function getJobsConfig() {
  return brainConfig(brainChoice('STEVE_JOBS_BRAIN') ?? chatBrainChoice());
}

/** One call for any job: the local model or GPT, whichever the config names. */
export async function callChat({ messages, maxTokens, timeoutMs, enableThinking, onDelta, signal, json = true }, config) {
  if (config?.provider === 'local') {
    return callUnslothChat({ messages, maxTokens: maxTokens ?? null, timeoutMs, enableThinking, onDelta, signal });
  }
  return callOpenAiChat({ messages, maxTokens, timeoutMs, enableThinking, onDelta, signal, json }, config);
}

function buildHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

/**
 * The local model a Magic game uses when Setup names none (2026-12-18, Brad: just a Local/OpenAI toggle, Gemma only):
 * the configured model if it is loaded, else the only model loaded, else the only Gemma. Null when it can't tell.
 */
export function defaultLocalModel(models = [], configured = '') {
  return models.find(id => id === configured) ?? models.find(id => configured && id.endsWith('/' + configured))
    ?? (models.length === 1 ? models[0] : null)
    ?? (models.filter(id => /gemma/iu.test(id)).length === 1 ? models.find(id => /gemma/iu.test(id)) : null);
}

/**
 * The least a Magic model call may spend (2026-12-18, Brad: a trial at double the floor). Every Magic call asks for at
 * least this many tokens, whatever its own budget. MAGIC_MIN_TOKENS in .env.local (or the shell) sets it, 1024 to
 * 32768; unset or unreadable, 4096. Call timeouts grow with it (magicTimeoutMs): Gemma 12B ran 93 s to spend 4096.
 */
export function magicMinTokens(env = process.env) {
  const n = Number(env.MAGIC_MIN_TOKENS);
  return Number.isFinite(n) && n >= 1024 ? Math.min(Math.round(n), 32768) : 4096;
}

/** 120 s at the 4096 floor, in proportion above it, so a bigger floor isn't cut off by the clock instead. */
export function magicTimeoutMs(env = process.env) {
  return Math.round(120000 * Math.max(1, magicMinTokens(env) / 4096));
}

export async function pinCommanderPilot(provider, requestedModel) {
  const options = { maxTokens: magicMinTokens(), timeoutMs: magicTimeoutMs(), enableThinking: false };
  if (provider === 'openai') {
    const config = getOpenAiConfig();
    if (!config) throw new Error('OpenAI is not configured for Magic Steve.');
    const explicitPlannerCache = config.chatModel === 'gpt-5.6-terra' && process.env.MAGIC_PLANNER_CACHE === 'explicit';
    return { provider, model: config.chatModel, endpoint: 'https://api.openai.com/v1/chat/completions', maxTokens: options.maxTokens, thinking: false,
      plannerCacheMode: explicitPlannerCache ? 'explicit' : 'implicit',
      call: request => callOpenAiChat({ ...request, ...options, json: true,
        cacheSystemPrefix: explicitPlannerCache && request.phase === 'planning' }, config) };
  }
  if (provider !== 'local') throw new Error('Choose a supported pilot provider.');
  const config = getLlmConfig();
  const check = await fetchUnslothModels(config);
  const configured = config.model;
  if (!check.ok) throw new Error(check.error || 'Unsloth is unavailable.');
  const models = check.models ?? [];
  const model = requestedModel != null ? models.find(id => id === requestedModel) : defaultLocalModel(models, configured);
  if (!model) throw new Error(models.length
    ? `More than one local model is available and none is the configured one (${configured || 'none'}): keep one Gemma in Unsloth. Available: ${models.join(', ')}.`
    : 'Unsloth lists no models.');
  const pinned = { ...config, model };
  const endpoint = new URL(config.baseUrl + '/chat/completions');
  endpoint.username = endpoint.password = endpoint.search = endpoint.hash = '';
  return { provider, model, endpoint: endpoint.href, maxTokens: options.maxTokens, thinking: false,
    call: request => callUnslothChat({ ...request, ...options }, pinned) };
}

export async function fetchUnslothModels(overrideCfg = null) {
  const cfg = overrideCfg ? { ...getLlmConfig(), ...overrideCfg } : getLlmConfig();
  const url = `${cfg.baseUrl}/models`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(cfg.apiKey),
    signal: AbortSignal.timeout(5000),
  });

  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    const errMsg = json?.error?.message || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: errMsg, models: [] };
  }

  const models = Array.isArray(json.data) ? json.data.map((m) => m.id).filter(Boolean) : [];
  if (!cfg.model && models.length > 0) {
    saveLlmConfig({ model: models[0] });
  }
  return { ok: true, status: res.status, models };
}

export async function resolveActiveModel() {
  const cfg = getLlmConfig();
  if (cfg.model) return cfg.model;
  const check = await fetchUnslothModels(cfg);
  if (check.ok && check.models.length > 0) {
    return check.models[0];
  }
  throw new Error(check.error || 'No model configured or detected on Unsloth endpoint.');
}

export function stripModelWrapper(rawText) {
  let cleaned = String(rawText || '').trim();
  // Strip closed or unclosed reasoning blocks from thinking-tuned Gemma/Qwen variants
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '').trim();
  // Strip ONLY outer markdown fences (never inner fences inside a JSON response string)
  const closedOuter = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (closedOuter) {
    cleaned = closedOuter[1].trim();
  } else {
    const openOuter = cleaned.match(/^```(?:json)?\s*/i);
    if (openOuter) {
      cleaned = cleaned.slice(openOuter[0].length).replace(/```\s*$/i, '').trim();
    }
  }
  return cleaned;
}

function unescapePartialJsonString(rawInner) {
  // Drop a lone trailing backslash left by mid-escape truncation
  const safe = rawInner.endsWith('\\') ? rawInner.slice(0, -1) : rawInner;
  try {
    return JSON.parse(`"${safe}"`);
  } catch {
    return safe
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

function extractJsonStringField(text, fieldName, allowUnclosed = false) {
  const re = new RegExp(`"${fieldName}"\\s*:\\s*"`);
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  let rawInner = '';
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 >= text.length) break;
      rawInner += ch + text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      // Gemma sometimes leaves quotes inside the string unescaped (now "spent" and...). A quote ends the string
      // only where a JSON field could end: before a comma and the next key, a closing brace, or the end of the
      // text. Any other quote is part of what he said (2026-12-14: Brew replies were cut at the first quoted word).
      if (/^\s*(?:,\s*"[A-Za-z_]\w*"\s*:|[}\]]|$)/u.test(text.slice(i + 1))) {
        return unescapePartialJsonString(rawInner);
      }
      rawInner += '\\"';
      i += 1;
      continue;
    }
    rawInner += ch;
    i += 1;
  }
  if (allowUnclosed && rawInner.trim()) {
    return unescapePartialJsonString(rawInner);
  }
  return null;
}

function salvageTruncatedJson(cleaned) {
  const response =
    extractJsonStringField(cleaned, 'response', true) ??
    extractJsonStringField(cleaned, 'reply', true);
  if (!response || !response.trim()) return null;

  const salvaged = { response: response.trim() };
  const pose = extractJsonStringField(cleaned, 'pose', false);
  if (pose) salvaged.pose = pose;

  const affectMatch = cleaned.match(/"affect_shift"\s*:\s*(\{[^}]*\})/);
  if (affectMatch) {
    try {
      salvaged.affect_shift = JSON.parse(affectMatch[1]);
    } catch {
      // Ignore partial affect object
    }
  }
  return salvaged;
}

function looksLikeJsonEnvelope(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') && /"(response|reply|text|pose|affect_shift|memory_nominations)"\s*:/.test(trimmed)) {
    return true;
  }
  return trimmed.startsWith('{') && trimmed.includes('"');
}

export function extractJsonProposal(rawText) {
  const rawTrimmed = String(rawText || '').trim();
  // Try parsing the untouched text first so valid envelopes with code/tags inside never get mangled
  try {
    const parsedDirect = JSON.parse(rawTrimmed);
    if (parsedDirect && typeof parsedDirect === 'object' && !Array.isArray(parsedDirect)) {
      return { ok: true, parsed: parsedDirect, extractedBy: 'direct_raw' };
    }
  } catch {
    // Continue to wrapper-stripped extraction
  }

  const cleaned = stripModelWrapper(rawText);
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, parsed, extractedBy: 'direct' };
    }
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            ok: true,
            parsed,
            extractedBy: 'brace_slice',
          };
        }
      } catch {
        // Fall through to truncated salvage
      }
    }
    const salvaged = salvageTruncatedJson(cleaned);
    if (salvaged) {
      return { ok: true, parsed: salvaged, extractedBy: 'truncated_salvage' };
    }
    const malformedEnvelope = looksLikeJsonEnvelope(cleaned);
    return {
      ok: false,
      parsed: null,
      malformedEnvelope,
      fallbackText: malformedEnvelope ? '' : cleaned,
    };
  }
  return {
    ok: false,
    parsed: null,
    malformedEnvelope: looksLikeJsonEnvelope(cleaned),
    fallbackText: looksLikeJsonEnvelope(cleaned) ? '' : cleaned,
  };
}

export async function callUnslothChat({ messages, temperature, maxTokens, timeoutMs = 45000, enableThinking, reasoningEffort, onDelta, signal }, pinnedConfig = null) {
  const cfg = pinnedConfig ?? getLlmConfig();
  const model = cfg.model || await resolveActiveModel();
  const url = `${cfg.baseUrl}/chat/completions`;

  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(cfg.apiKey),
    body: JSON.stringify({
      model,
      messages,
      temperature: temperature ?? cfg.temperature ?? 0.7,
      ...(maxTokens === null ? {} : { max_tokens: maxTokens ?? cfg.maxTokens ?? 1536 }),
      stream: typeof onDelta === 'function',
      ...(typeof onDelta === 'function' ? { stream_options: { include_usage: true } } : {}),
      ...(typeof enableThinking === 'boolean' ? { enable_thinking: enableThinking } : {}),
      // gpt-oss and other models with effort levels (low, medium, high); only sent when asked for.
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    }),
    signal: chatSignal(signal, timeoutMs),
  });
  return readChatCompletion(res, { model, onDelta, provider: 'Unsloth' });
}

export async function callOpenAiChat({ messages, maxTokens, timeoutMs = 45000, enableThinking, onDelta, signal, json = true,
  cacheSystemPrefix = false }, config) {
  const stream = typeof onDelta === 'function';
  // Leave the system text and role intact. Mark its endpoint on the wire so the live board and ledger are outside the write.
  const system = messages[0];
  const explicitCache = cacheSystemPrefix && system?.role === 'system' && typeof system.content === 'string' && system.content.length > 0;
  const input = explicitCache ? [{
    ...system, content: [{ type: 'text', text: system.content, prompt_cache_breakpoint: { mode: 'explicit' } }],
  }, ...messages.slice(1)] : messages;
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: buildHeaders(config.apiKey),
    redirect: 'error',
    body: JSON.stringify({
      model: config.chatModel,
      messages: input,
      ...(explicitCache && { prompt_cache_options: { mode: 'explicit', ttl: '30m' } }),
      max_completion_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      reasoning_effort: enableThinking ? 'low' : 'none',
      store: false,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    }),
    signal: chatSignal(signal, timeoutMs),
  });
  return readChatCompletion(res, { model: config.chatModel, onDelta, provider: 'OpenAI' });
}

/** Live chat with Thinking on. The summary is a separate API output, never part of the reply envelope. */
export async function callOpenAiThinking({ messages, maxTokens, timeoutMs, thinkingEffort, onDelta, signal }, config) {
  const stream = typeof onDelta === 'function';
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: buildHeaders(config.apiKey),
    redirect: 'error',
    body: JSON.stringify({
      model: config.chatModel,
      input: messages,
      max_output_tokens: maxTokens,
      text: { format: { type: 'json_object' } },
      reasoning: { effort: thinkingEffort, summary: 'auto' },
      store: false,
      stream,
    }),
    signal: chatSignal(signal, timeoutMs),
  });

  if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) {
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error?.message || `OpenAI HTTP ${res.status}`);
    const reply = readThinkingResponse(result, config.chatModel);
    onDelta?.({ contentDelta: reply.content, reasoningDelta: reply.reasoningSummary });
    return reply;
  }

  for await (const event of readSseEvents(res.body)) {
    if (event.data === '[DONE]') break;
    const data = JSON.parse(event.data);
    switch (data.type ?? event.event) {
      case 'response.output_text.delta':
        if (typeof data.delta === 'string') onDelta?.({ contentDelta: data.delta });
        break;
      case 'response.reasoning_summary_text.delta':
        if (typeof data.delta === 'string') onDelta?.({ reasoningDelta: data.delta });
        break;
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed':
        return readThinkingResponse(data.response, config.chatModel);
      case 'response.refusal.delta':
        throw new Error('OpenAI declined to generate this reply.');
      case 'error':
        throw new Error(data.message || 'OpenAI could not complete this reply.');
    }
  }
  throw new Error('OpenAI’s stream ended before the reply finished.');
}

function readThinkingResponse(response, model) {
  const output = response?.output ?? [];
  if (output.some(item => item.type === 'message' && item.content?.some(part => part.type === 'refusal'))) {
    throw new Error('OpenAI declined to generate this reply.');
  }
  const limited = response?.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens';
  if (response?.status !== 'completed' && !limited) throw new Error(response?.error?.message || 'OpenAI could not complete this reply.');
  const content = output.filter(item => item.type === 'message')
    .flatMap(item => (item.content ?? []).filter(part => part.type === 'output_text').map(part => part.text)).join('');
  const reasoningSummary = output.filter(item => item.type === 'reasoning')
    .flatMap(item => (item.summary ?? []).filter(part => part.type === 'summary_text').map(part => part.text)).join('\n\n');
  const usage = response.usage;
  return {
    model: response.model || model,
    content, reasoningSummary,
    usage: usage ? {
      prompt_tokens: usage.input_tokens,
      prompt_tokens_details: usage.input_tokens_details,
      completion_tokens: usage.output_tokens,
      completion_tokens_details: usage.output_tokens_details,
      total_tokens: usage.total_tokens,
    } : {},
    finishReason: limited ? 'length' : 'stop',
  };
}

function chatSignal(signal, timeoutMs) {
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function readChatCompletion(res, { model, onDelta, provider }) {
  if (res.ok && res.headers.get('content-type')?.includes('text/event-stream')) {
    let content = '';
    let reasoning = '';
    let usage = {};
    let finishReason = null;
    let done = false;
    for await (const event of readSseEvents(res.body)) {
      if (event.data === '[DONE]') { done = true; break; }
      const chunk = JSON.parse(event.data);
      if (chunk.error) throw new Error(chunk.error.message || String(chunk.error));
      const choice = chunk.choices?.[0];
      const delta = choice?.delta || {};
      if (delta.refusal || choice?.finish_reason === 'content_filter') {
        throw new Error(`${provider} declined to generate this reply.`);
      }
      const contentDelta = typeof delta.content === 'string' ? delta.content : '';
      const reasoningDelta = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
      content += contentDelta;
      reasoning += reasoningDelta;
      if (chunk.usage) usage = chunk.usage;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (contentDelta || reasoningDelta) onDelta?.({ contentDelta, reasoningDelta });
    }
    if (!done && !finishReason) throw new Error(`${provider}’s stream ended before the reply finished.`);
    return { model, content, reasoning, usage, finishReason };
  }

  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Invalid response from ${provider} (${res.status}): ${text.slice(0, 200)}`);
  }

  if (!res.ok) {
    throw new Error(json?.error?.message || `${provider} HTTP ${res.status}`);
  }

  const choice = json?.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') {
    throw new Error(`${provider} declined to generate this reply.`);
  }
  const content = choice?.message?.content ?? '';
  const reasoning = choice?.message?.reasoning_content ?? '';
  const usage = json?.usage || {};
  if (onDelta) onDelta({ contentDelta: content, reasoningDelta: reasoning });
  return { model, content, reasoning, usage, finishReason: choice?.finish_reason ?? null };
}
