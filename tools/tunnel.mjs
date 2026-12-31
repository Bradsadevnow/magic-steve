// Keeps one Cloudflare quick tunnel to the MCP seats (server/magic/tunnel.mjs starts it; nobody runs it by hand).
//   node tools/tunnel.mjs --file data/magic/tunnel.json --port 3741 --exe cloudflared.exe
// It writes the public address to the file. It closes the tunnel when the file is gone, or when nothing has answered on the
// port for two minutes: Steve is closed, and a restart takes only seconds.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const flag = name => process.argv[process.argv.indexOf(`--${name}`) + 1];
const file = flag('file'), port = Number(flag('port')), exe = flag('exe'), AWAY_MS = Number(process.env.STEVE_TUNNEL_AWAY_MS) || 120000;
const write = more => fs.writeFileSync(file, `${JSON.stringify({ pid: process.pid, port, opened_at: new Date().toISOString(), url: null, ...more })}\n`);
const mine = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid; } catch (e) { return e.code !== 'ENOENT'; } };   // a half-written file is still ours
const answers = () => new Promise(resolve => { const s = net.connect({ host: '127.0.0.1', port }); const done = ok => { s.destroy(); resolve(ok); }; s.setTimeout(1500, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });

write({});
// A test's stand-in is a script, so node runs it.
const args = ['tunnel', '--url', `http://127.0.0.1:${port}`], child = /\.mjs$/u.test(exe) ? spawn(process.execPath, [exe, ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }) : spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
let said = '', url = null, leaving = false;
const leave = () => { leaving = true; child.kill(); if (mine()) fs.rmSync(file, { force: true }); process.exit(0); };
const fail = why => { if (!leaving && mine()) write({ error: why }); process.exit(1); };
child.on('error', e => fail(`cloudflared didn’t start: ${e.message}`));
child.on('exit', () => fail(url ? 'The tunnel closed.' : `cloudflared stopped without an address.${said ? ` It said: ${said.trim().split('\n').at(-1).slice(0, 200)}` : ''}`));
child.stderr.on('data', data => {
  if (url) return;   // keep reading, so cloudflared never blocks on a full pipe
  said = (said + data).slice(-8000);
  const found = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/u.exec(said)?.[0];
  if (found) { url = `${found}/mcp`; if (mine()) write({ url }); }
});
let seen = Date.now(), looking = false;
setInterval(async () => {
  if (!mine()) return leave();
  try { const now = new Date(); fs.utimesSync(file, now, now); } catch { /* gone: the next look closes the tunnel */ }   // still here
  if (looking) return;
  looking = true;
  if (await answers()) seen = Date.now(); else if (Date.now() - seen > AWAY_MS) leave();
  looking = false;
}, 1000);
