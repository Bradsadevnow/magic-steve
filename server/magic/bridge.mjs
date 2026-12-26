/**
 * A tiny client for mage-bench's XMage bridge (Mage.Client.Bridge), which seats
 * Steve at an XMage table and serves the game as MCP tools over HTTP.
 *
 * Plain JSON-RPC over HTTP: no MCP library. Each tool result is a JSON string
 * in result.content[0].text; this parses it and hands back the object.
 *
 * pass_priority and choose_action BLOCK until Steve has a decision to make, so
 * while the opponent takes their turn a call can sit for a long time. The
 * default timeout is generous for that reason, and it's the only one.
 */

import { readHandChoices } from './hand-choices.mjs';
import http from 'node:http';

export class BridgeError extends Error {}

// A whole opponent turn can pass inside one blocking call, so allow a long wait.
const BLOCKING_TIMEOUT_MS = 30 * 60 * 1000;

/** How long each try of a read waits: about a minute in all. */
const READ_TIMEOUTS_MS = [2000, 5000, 15000, 40000];

/** POST with node:http. Node's fetch drops a reply that takes over 5 minutes to start, which a
 * blocking pass_priority can easily do, so this uses plain http with only our own timeout. */
function httpPost(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no reply within ${Math.round(timeoutMs / 1000)}s`)));
    req.on('error', reject);
    req.end(body);
  });
}

/** Pull the JSON-RPC message out of a plain JSON or an SSE (`data: {...}`) body. */
export function parseRpcBody(text) {
  const body = String(text || '').trim();
  if (body.startsWith('{')) return JSON.parse(body);
  const dataLines = body.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
  for (const line of dataLines) {
    try { return JSON.parse(line); } catch { /* keep looking */ }
  }
  throw new BridgeError(`bridge sent an unreadable reply: ${body.slice(0, 160)}`);
}

export function createBridge({ url = 'http://localhost:19000/mcp', post = httpPost, timeoutMs = BLOCKING_TIMEOUT_MS } = {}) {
  let nextId = 1;
  let initialized = false;
  let initializing;

  async function rpc(method, params, { timeout = timeoutMs, notify = false } = {}) {
    const message = { jsonrpc: '2.0', method, ...(params ? { params } : {}) };
    if (!notify) message.id = nextId++;
    let res;
    try {
      res = await post(url, JSON.stringify(message), timeout);
    } catch (e) {
      throw new BridgeError(`cannot reach the bridge at ${url}: ${e.message}`);
    }
    if (notify) return null;
    const reply = parseRpcBody(res.text);
    if (reply.error) throw new BridgeError(`bridge ${method} failed: ${reply.error.message || JSON.stringify(reply.error)}`);
    return reply.result;
  }

  async function init() {
    if (initialized) return;
    initializing ??= (async () => {
      await rpc('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'magic-steve', version: '0.1' },
      }, { timeout: 15000 });
      await rpc('notifications/initialized', null, { notify: true });
      initialized = true;
    })().finally(() => { initializing = null; });
    await initializing;
  }

  /** Call one bridge tool and return its parsed JSON result. A tool-level
   * failure (isError) throws a BridgeError carrying the bridge's own words. */
  async function call(name, args = {}, opts = {}) {
    await init();
    const result = await rpc('tools/call', { name, arguments: args }, opts);
    const text = (result?.content || []).map((c) => c.text || '').join('');
    if (result?.isError) throw new BridgeError(text || `${name} failed`);
    try {
      return readHandChoices(JSON.parse(text));
    } catch {
      return { text };
    }
  }

  /**
   * A read that changes nothing, asked again when the bridge is slow. One 2-second silence at 2026-12-26 10:04 UTC ended
   * game 129 and the 63 after it; the bridge was still running 30 seconds later. Moves are never sent twice, and a bridge
   * that refuses the connection is gone, so neither is retried.
   */
  async function read(name, args) {
    for (const [i, timeout] of READ_TIMEOUTS_MS.entries()) {
      try { return await call(name, args, { timeout }); } catch (error) {
        if (i === READ_TIMEOUTS_MS.length - 1 || !/: no reply within /u.test(error.message)) throw error;
      }
    }
  }

  return { call, url,
    readObservation: (snapshotId) => read('get_game_state', snapshotId == null ? {} : { snapshot_id: snapshotId, include_transitions: true }),
    readChoice: () => read('get_action_choices', {}),
  };
}
