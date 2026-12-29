/**
 * An agent as Steve's brain (2026-12-27, Brad): Claude, or any agent with a shell, answers where GPT or Gemma would.
 *
 * Only the model call is swapped. The agent gets the exact messages Steve's harness builds and its reply goes through the
 * same parser, guards, retries and payment checks, so a good line the harness blocks is blocked for the agent too.
 * Nothing here changes a prompt or a rule, so a game on Gemma or GPT plays as it did.
 *
 * A call waits in a mailbox until the agent picks it up (GET /api/play/brain) and answers (POST /api/play/brain).
 */
export const AGENT_MODEL = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,59}$/u;

/** `number` gives each question its number. The runtime's never repeat, so a late answer can't reach the next game. */
export function createAgentMailbox({ now = Date.now, number = null } = {}) {
  let next = 0;
  let closed = null;   // why no more questions are taken: a retry after the game ended must not wait forever
  const waiting = new Map();
  const ask = ({ messages, phase, signal } = {}) => new Promise((resolve, reject) => {
    if (closed) return reject(new Error(closed));
    if (signal?.aborted) return reject(signal.reason ?? new Error('Game stopped'));
    const id = number ? number() : ++next;
    waiting.set(id, { id, phase: phase === 'planning' ? 'planner' : 'executor', messages: structuredClone(messages), asked_at: now(), resolve, reject });
    signal?.addEventListener('abort', () => { if (waiting.delete(id)) reject(signal.reason ?? new Error('Game stopped')); }, { once: true });
  });
  return {
    ask,
    /** The oldest question nobody has answered, or null. */
    pending() {
      const first = waiting.values().next().value;
      if (!first) return null;
      const { resolve: _, reject: __, ...shown } = first;
      return shown;
    },
    answer(id, content) {
      const call = waiting.get(id);
      if (!call) throw new Error('That question is no longer waiting.');
      if (typeof content !== 'string' || !content.trim()) throw new Error('The answer is empty.');
      waiting.delete(id);
      // No usage: an agent's app doesn't say what it spent, so the record keeps its own estimate and marks it as one.
      call.resolve({ content, finishReason: 'stop' });
    },
    /** The game is over or stopped: nobody is left to hear the answer. */
    cancel(reason = 'Game stopped') {
      closed ??= reason;
      for (const call of waiting.values()) call.reject(new Error(reason));
      waiting.clear();
    },
  };
}

/** The pilot a run pins (llm.mjs pinCommanderPilot's shape), with a mailbox of its own for this game. */
export function agentPilot(model = 'agent', { maxTokens = 4096, mailbox = createAgentMailbox() } = {}) {
  const name = String(model ?? 'agent').trim();
  if (!AGENT_MODEL.test(name)) throw new Error('Name the agent playing Steve, such as claude-opus-5-6.');
  return { provider: 'agent', model: name, endpoint: null, maxTokens, thinking: false, mailbox, call: mailbox.ask };
}
