// The door for web apps (2026-12-31). cloudflared is played by a small script, so no test opens anything to the internet.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTunnel, findCloudflared } from '../server/magic/tunnel.mjs';

const keeper = path.join(path.dirname(fileURLToPath(import.meta.url)), '../tools/tunnel.mjs');
const until = async (check, ms = 9000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise(r => setTimeout(r, 50)); } };
const FINE = `import fs from 'node:fs'; fs.writeFileSync(process.env.STAND_IN_PID, String(process.pid)); console.error('INF Requesting https://api.trycloudflare.com/tunnel'); setTimeout(() => console.error('INF |  https://two-cute-cats.trycloudflare.com  |'), 200); setInterval(() => {}, 1000);`;
const nobody = async () => { throw new Error('offline'); };
async function setup(t, script, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunnel-')), exe = path.join(dir, 'cloudflared.mjs'), pid = path.join(dir, 'pid');
  fs.writeFileSync(exe, script);
  process.env.STAND_IN_PID = pid;
  const server = http.createServer((_, res) => res.end()); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port, make = () => createTunnel({ port, dir: () => dir, keeper, find: () => exe, get: nobody, openMs: 9000, ...more }), tunnel = make();
  const running = () => { try { process.kill(Number(fs.readFileSync(pid, 'utf8')), 0); return true; } catch { return false; } };
  t.after(async () => { fs.rmSync(path.join(dir, 'tunnel.json'), { force: true }); server.close(); await until(() => !running()).catch(() => {}); await new Promise(r => setTimeout(r, 200)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { dir, tunnel, make, running, server };
}

test('it opens once, outlives a restart of the server, and closes when asked', { timeout: 30000 }, async t => {
  const x = await setup(t, FINE);
  assert.deepEqual([x.tunnel.state().open, x.tunnel.state().installed], [false, true]);
  const [a, b] = await Promise.all([x.tunnel.open(), x.tunnel.open()]);
  assert.equal(a.url, 'https://two-cute-cats.trycloudflare.com/mcp', 'never Cloudflare’s own API address');
  assert.deepEqual(b, a);
  assert.equal(x.make().state().url, a.url, 'a restarted server finds the same tunnel');
  assert.equal((await x.tunnel.close()).open, false);
  await until(() => !x.running());
});

test('it closes itself once Steve has been gone a while', { timeout: 30000 }, async t => {
  process.env.STEVE_TUNNEL_AWAY_MS = '1500';
  t.after(() => { delete process.env.STEVE_TUNNEL_AWAY_MS; });
  const x = await setup(t, FINE);
  assert.ok((await x.tunnel.open()).open);
  x.server.close();
  await until(() => !x.running() && !x.tunnel.state().open);
});

test('a tunnel that can’t open says why, and a leftover file is not a tunnel', { timeout: 30000 }, async t => {
  const x = await setup(t, `console.error('ERR too many tunnels'); process.exit(1);`);
  const s = await x.tunnel.open();
  assert.deepEqual([s.open, /too many tunnels/u.test(s.error)], [false, true]);
  const file = path.join(x.dir, 'tunnel.json'), old = new Date(Date.now() - 60000);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: x.server.address().port, url: 'https://old.trycloudflare.com/mcp' })); fs.utimesSync(file, old, old);
  assert.equal(x.tunnel.state().open, false);
  const none = createTunnel({ port: 1, dir: () => x.dir, keeper, find: () => null, get: nobody });
  assert.match((await none.open()).error, /isn’t on this computer/u);
});

test('a tunnel opened by hand is used only when it leads to our seats', async () => {
  const make = name => createTunnel({ port: 1, dir: () => os.tmpdir(), keeper, find: () => null, metrics: [20241], get: async url => ({ ok: true, json: async () => url.endsWith('/quicktunnel') ? { hostname: 'x.trycloudflare.com' } : { result: { serverInfo: { name } } } }) });
  const ours = make('magic-table');
  assert.deepEqual([(await ours.look()).url, ours.state().by_hand], ['https://x.trycloudflare.com/mcp', true]);
  await assert.rejects(ours.close(), /window of its own/u);
  assert.equal((await make('somebody-else').look()).open, false);
});

test('a download that isn’t cloudflared is thrown away', { skip: process.platform !== 'win32' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunnel-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = body => createTunnel({ port: 1, dir: () => dir, keeper, find: ({ own }) => (fs.existsSync(own) ? own : null), get: async () => ({ ok: true, arrayBuffer: async () => body }) });
  await assert.rejects(make(Buffer.from('<html>')).install(), /thrown away/u);
  const good = Buffer.alloc(5.1e6); good.write('MZ');
  assert.equal((await make(good).install()).installed, true);
  assert.equal(findCloudflared({ env: { PATH: 'C:\\a;C:\\b' }, platform: 'win32', exists: f => f === path.join('C:\\b', 'cloudflared.exe') }), path.join('C:\\b', 'cloudflared.exe'));
});
