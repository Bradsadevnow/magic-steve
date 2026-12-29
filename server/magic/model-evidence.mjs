/**
 * What a model call did, apart from why (Brad, 2026-12-26, before the model bench).
 *
 * The record used to keep the reply text and token counts and drop the thinking and the stop reason, so an empty reply
 * looked the same whether the model thought until it hit the limit or finished and said nothing. Two layers now:
 *  - OBSERVED, written into the game record: how the call ended, tokens actually spent thinking, and the thinking's
 *    start and end. Facts only. A timeout is "timeout", never "the server's fault".
 *  - ATTRIBUTED, worked out later by the bench report from those facts, with the basis written beside it. It can be
 *    recomputed or argued with; it never overwrites what was observed.
 */
const KEEP = 4000;
const clip = text => (text.length <= KEEP * 2 ? text : `${text.slice(0, KEEP)}\n[... ${text.length - KEEP * 2} characters ...]\n${text.slice(-KEEP)}`);
const int = n => (Number.isInteger(n) && n >= 0 ? n : null);

/** Thinking a server left inside the reply (<think>...</think>) is thinking, not answer. */
function splitInline(content) {
  let inline = '';
  const answer = String(content ?? '').replace(/<think>([\s\S]*?)(?:<\/think>|$)/giu, (_, t) => { inline += t; return ''; });
  return { answer, inline };
}

/**
 * Tokens really spent thinking, never the configured budget. source: "reported" by the server; "split", the reported
 * total shared out by text length; "counted", stream pieces (about one token each) when a call died before its usage.
 */
function tokensSpent({ usage, thinking, answer, streamed }) {
  const total = int(usage?.completion_tokens);
  const reported = int(usage?.completion_tokens_details?.reasoning_tokens);
  if (total != null && reported != null && (reported > 0 || !thinking)) return { thinking: reported, answer: Math.max(0, total - reported), source: 'reported' };
  if (total != null) {
    const chars = thinking.length + answer.length;
    const share = chars ? Math.round(total * thinking.length / chars) : 0;
    return { thinking: share, answer: total - share, source: thinking ? 'split' : 'reported' };
  }
  if (streamed) return { thinking: streamed.thinking_pieces, answer: streamed.answer_pieces, source: 'counted' };
  return { thinking: null, answer: null, source: 'unknown' };
}

function failureKind(error) {
  if (error?.name === 'TimeoutError') return 'timeout';
  if (error?.name === 'AbortError') return 'aborted';
  if (/declined to generate/u.test(error?.message ?? '')) return 'declined';
  if (/too long|context (?:length|window|size)|exceeds the .*context/iu.test(error?.message ?? '')) return 'prompt_too_long';
  if (error?.status) return 'server_error';
  return 'connection_error';
}

/** The observed half of one call: how it ended and what it spent. Goes on the call's row. */
export function observeCall({ res = null, error = null } = {}) {
  const from = res ?? error?.partial ?? {};
  const { answer, inline } = splitInline(from.content);
  const thinking = [from.reasoning, inline].filter(Boolean).join('\n');
  const spent = tokensSpent({ usage: from.usage, thinking, answer, streamed: from.streamed });
  const ended = error ? failureKind(error) : from.finishReason === 'length' ? 'token_limit' : from.finishReason ?? 'unreported';
  return {
    ended,
    thinking_tokens: spent.thinking, answer_tokens: spent.answer, thinking_source: spent.source,
    ...(from.limits && { limits: from.limits }),
    ...(error && from.streamed && { streamed: from.streamed }),
    ...(error?.status && { http_status: error.status }),
    ...(inline && { thinking_inside_reply: true }),
    ...(!answer.trim() && { empty_answer: true }),
    ...(thinking && { thinking_text: clip(thinking) }),
    ...(error && answer && { partial_answer: clip(answer) }),
  };
}

/** The first thing that went wrong with an attempt, as seen: from the call's end, then the reply, then the move. */
export function observedFailure(attempt, call) {
  const ended = call?.observed?.ended;
  if (attempt?.result === 'model_error') return ended ?? 'call_failed';
  if (attempt?.result === 'unparseable') return ended === 'token_limit' ? 'cut_off' : call?.observed?.empty_answer || !String(attempt.raw ?? '').trim() ? 'empty_answer' : 'unreadable_answer';
  if (['illegal', 'duplicate_activation'].includes(attempt?.result)) return 'refused_by_harness';
  if (attempt?.result === 'bridge_rejected') return 'refused_by_game';
  if (['rejected_ops', 'partial', 'escalated', 'repair_failed'].includes(attempt?.result)) return 'plan_ops_refused';
  if (attempt?.result === 'warden_denied') return 'refused_by_warden';
  return null;
}

/** Dead model calls in a row that end a game (2026-12-29: an expired key had the runtime passing whole turns for GPT). */
export const DEAD_CALLS = 6;

/**
 * Counts calls that came back with nothing. A model that was thinking or answering when its time ran out is playing badly,
 * not gone, and so is one that declined; either starts the count over. The wait before the next call grows, about half a
 * minute in all, so a short outage doesn't cost a game.
 */
export function createCallWatch({ limit = DEAD_CALLS, baseMs = 1000 } = {}) {
  let dead = 0, error = null;
  return {
    get gone() { return dead >= limit; },
    get error() { return error; },
    answered() { dead = 0; error = null; },
    failed(e) {
      if (e?.partial?.content || e?.partial?.reasoning || /declined to generate/iu.test(String(e?.message))) { this.answered(); return 0; }
      dead += 1;
      error = String(e?.message ?? e);
      return dead >= limit ? 0 : baseMs * 2 ** (dead - 1);
    },
  };
}

const STALL_MS = 20000;

/**
 * Why it probably failed. owner: "model", "harness", "server" or "unclear". Timeouts and long outputs are not external
 * by default: a call that was still producing tokens when the clock ran out is the model talking too long.
 */
export function attributeFailure(failure, attempt, call) {
  const o = call?.observed ?? {};
  const why = (owner, cause, basis) => ({ owner, cause, basis });
  const spent = `${o.thinking_tokens ?? '?'} thinking and ${o.answer_tokens ?? '?'} answer tokens`;
  if (failure === 'timeout' || failure === 'aborted') {
    const s = o.streamed;
    if (!s) return why('unclear', 'unknown', 'the call was not streamed, so nothing shows whether it was still writing');
    if (!s.thinking_pieces && !s.answer_pieces) return why('server', 'no_output', `no token in ${Math.round(s.ended_ms / 1000)} s`);
    if (s.ended_ms - s.last_ms > STALL_MS) return why('server', 'stalled', `${spent}, then nothing for the last ${Math.round((s.ended_ms - s.last_ms) / 1000)} s`);
    if (failure === 'aborted') return why('unclear', 'stopped', `${spent}, still writing when the call was stopped`);
    return s.answer_pieces ? why('model', 'long_answer', `${spent}, still writing at the deadline`) : why('model', 'long_thinking', `${spent}, still thinking at the deadline`);
  }
  if (failure === 'cut_off') {
    return (o.thinking_tokens ?? 0) > (o.answer_tokens ?? 0) ? why('model', 'long_thinking', `hit the token limit after ${spent}`) : why('model', 'long_answer', `hit the token limit after ${spent}`);
  }
  if (failure === 'empty_answer') {
    if (/"(?:choice|ops|attackers|blockers|amounts?)"\s*:/u.test(o.thinking_text ?? '')) return why('unclear', 'answer_left_in_thinking', 'the answer JSON is in the thinking and the reply is empty: the model or the server\'s splitting');
    return o.ended ? why('model', 'no_answer', `finished on its own with ${spent}`) : why('unclear', 'unknown', 'recorded before stop reasons were kept');
  }
  if (failure === 'unreadable_answer') {
    return /\{/u.test(attempt?.raw ?? '') ? why('unclear', 'format_or_parser', 'there is JSON in the reply that did not read: look at it before blaming either side') : why('model', 'no_json', 'the reply has no JSON in it');
  }
  if (failure === 'prompt_too_long') return why('harness', 'prompt_too_long', attempt?.error ?? '');
  if (['server_error', 'connection_error'].includes(failure)) return why('server', failure, attempt?.error ?? '');
  if (failure === 'declined') return why('model', 'declined', attempt?.error ?? '');
  // A refusal can be the guard's mistake (docs/HANDOFF.md, environment 103), so it isn't charged to the model unread.
  if (failure === 'plan_ops_refused') return why('unclear', 'plan_ops', 'the reply read, and some of its plan changes were refused: judge them against the plan');
  if (failure?.startsWith('refused_')) return why('unclear', 'refusal', 'judge the refusal against the board');
  return why('unclear', 'unknown', attempt?.error ?? '');
}
