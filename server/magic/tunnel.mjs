/**
 * A door for apps on the web (2026-12-31, Brad): ChatGPT and Claude on the web can't reach this computer, so Cloudflare's free
 * quick tunnel gives the seats a public address. It points at the MCP port and nothing else, and that port answers only a
 * seat key (mcp-seat.mjs). It opens when a player who needs it is seated, never for anybody else.
 *
 * tools/tunnel.mjs keeps the tunnel, not this server, so a restart of Steve keeps the address. It writes tunnel.json and closes
 * the tunnel when that file is gone, or when Steve has been away for a while.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const CLOUDFLARED = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Where cloudflared is: on the path, where its installer puts it, or where the page's own button saved it. */
export function findCloudflared({ env = process.env, own = null, platform = process.platform, exists = fs.existsSync } = {}) {
  const exe = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', dirs = String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  return [...dirs.map(d => path.join(d.replace(/^"|"$/gu, ''), exe)), ...[env['ProgramFiles(x86)'], env.ProgramFiles].filter(Boolean).map(d => path.join(d, 'cloudflared', exe)), ...(own ? [own] : [])].find(f => exists(f)) ?? null;
}

/** True when this public address leads to our own seats, so a tunnel to something else is never taken for ours. */
async function leadsHere(url, get, instance) {
  try {
    const res = await get(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }), signal: AbortSignal.timeout(6000) });
    const who = (await res.json())?.result?.serverInfo;
    return who?.name === 'magic-table' && (who.instance ?? null) === instance;
  } catch { return false; }
}

export function createTunnel({ port, dir, keeper, instance = null, find = findCloudflared, get = fetch, start = spawn, openMs = 40000, metrics = [20241, 20242, 20243, 20244, 20245] }) {
  const file = () => path.join(dir(), 'tunnel.json'), own = () => path.join(dir(), 'tools', 'cloudflared.exe');
  let opening = null, installing = null, trouble = null, other = null, looked = false;
  // The keeper touches its file every second. An old one is left over from a computer that was switched off.
  const kept = () => { try { const t = JSON.parse(fs.readFileSync(file(), 'utf8')); return t.port === port && t.url && Date.now() - fs.statSync(file()).mtimeMs < 15000 ? t : null; } catch { return null; } };
  const exe = () => find({ own: own() });
  function state() {
    const t = kept(), url = t?.url ?? other;
    return { installed: Boolean(exe()), can_install: process.platform === 'win32', open: Boolean(url), opening: Boolean(opening), installing: Boolean(installing), url: url ?? null, opened_at: t?.opened_at ?? null, ...(!t && other && { by_hand: true }), error: url || opening ? null : trouble };
  }
  /** One somebody opened in a window of their own. cloudflared tells its address on a small port. */
  async function byHand() {
    for (const p of metrics) {
      const name = await get(`http://127.0.0.1:${p}/quicktunnel`, { signal: AbortSignal.timeout(700) }).then(r => r.json()).then(r => r.hostname, () => null);
      if (name && /^[a-z0-9.-]+$/iu.test(name) && await leadsHere(`https://${name}/mcp`, get, instance)) return `https://${name}/mcp`;
    }
    return null;
  }
  async function run() {
    trouble = null;
    if (kept()?.url) return;
    other = await byHand();
    if (other) return;
    const program = exe();
    if (!program) throw new Error('cloudflared isn’t on this computer yet.');
    fs.mkdirSync(dir(), { recursive: true });
    fs.rmSync(file(), { force: true });
    const child = start(process.execPath, [keeper, '--file', file(), '--port', String(port), '--exe', program], { detached: true, stdio: 'ignore', windowsHide: true });
    let gone = false;
    child.on?.('error', () => { gone = true; });
    child.on?.('exit', () => { gone = true; });
    child.unref?.();
    for (const end = Date.now() + openMs; Date.now() < end; await wait(250)) {
      const t = (() => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return null; } })();
      if (t?.url) return;
      if (t?.error || gone) throw new Error(t?.error ?? 'The tunnel closed before it had an address.');
    }
    fs.rmSync(file(), { force: true });   // which also ends the keeper
    throw new Error('Cloudflare gave no address in time. Try again in a minute.');
  }
  return {
    state,
    /** The state, after checking that a tunnel opened by hand is still there. */
    async look() { if (!kept() && (other || !looked)) { looked = true; other = await byHand(); } return state(); },
    /** Opens one unless one is open. Everybody who asks meanwhile waits for the same one. */
    async open() { opening ??= run().catch(e => { trouble = e.message; }).finally(() => { opening = null; }); await opening; return state(); },
    async close() {
      if (!kept() && other) throw new Error('That tunnel was opened in a window of its own. Close the cloudflared window to close it.');
      fs.rmSync(file(), { force: true });
      trouble = null;
      return state();
    },
    /** Fetches cloudflared from Cloudflare's own releases, only when somebody presses the button for it. */
    async install() {
      if (exe()) return state();
      if (process.platform !== 'win32') throw new Error('Install cloudflared with your package manager, then try again.');
      installing ??= (async () => {
        const res = await get(CLOUDFLARED, { signal: AbortSignal.timeout(5 * 60 * 1000) });
        if (!res.ok) throw new Error(`Cloudflare’s download answered ${res.status}.`);
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length < 5e6 || data.toString('latin1', 0, 2) !== 'MZ') throw new Error('What came down isn’t cloudflared, so it was thrown away.');
        fs.mkdirSync(path.dirname(own()), { recursive: true });
        fs.writeFileSync(`${own()}.part`, data);
        fs.renameSync(`${own()}.part`, own());
      })().finally(() => { installing = null; });
      await installing;
      return state();
    },
  };
}
