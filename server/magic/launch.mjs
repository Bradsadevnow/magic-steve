/**
 * Opening a table for a game started from the cockpit: the same two steps as run-steve-vs-cpu.sh.
 *   1. the match client creates a table with a seat reserved for Steve against XMage's AI
 *   2. Steve's bridge takes that seat and serves the game on its MCP port
 * The launchers live outside the repo (MAGIC_LAUNCHERS, default C:/Users/bradl/dev), with the XMage server
 * already running. The bridge exits when its game ends; the match client is closed after the game.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LAUNCHERS = () => process.env.MAGIC_LAUNCHERS?.trim() || 'C:/Users/bradl/dev';
// Git Bash, by full path: a bare "bash" on Windows can be WSL's.
const BASH = () => process.env.MAGIC_BASH?.trim() || 'C:/Program Files/Git/bin/bash.exe';

function waitFor(child, patterns, { timeoutMs, logFile }) {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => done(new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${patterns.map(String).join(' or ')}`)), timeoutMs);
    const onData = (chunk) => {
      const s = chunk.toString('utf8');
      text += s;
      if (logFile) fs.appendFileSync(logFile, s);
      const hit = patterns.find((re) => re.test(text));
      if (hit) done(null, hit);
    };
    const onExit = (code) => done(new Error(`exited (${code}) before it was ready`));
    function done(err, hit) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stderr.off('data', onData);
      child.off('exit', onExit);
      // Keep draining output so the process never blocks on a full pipe.
      child.stdout.on('data', (c) => logFile && fs.appendFileSync(logFile, c));
      child.stderr.on('data', (c) => logFile && fs.appendFileSync(logFile, c));
      if (err) reject(err); else resolve({ hit, text });
    }
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', onExit);
  });
}

function closeMatchClients() {
  // The same cleanup as the batch script: the match client is a java process started with aiPuppeteer.
  const ps = spawn('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='java.exe'\" | Where-Object { $_.CommandLine -match 'aiPuppeteer' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
  { stdio: 'ignore' });
  return new Promise((resolve) => ps.on('exit', resolve));
}

/** Opens a table and seats Steve. Resolves once the game has started; `close()` tidies up after. */
export async function openTable({ deck = 'boros-aggro', port = 19000, log = () => {} } = {}) {
  const dir = LAUNCHERS();
  const deckFile = path.join(dir, 'steve-decks', `${deck}.dck`).replaceAll('\\', '/');
  if (!fs.existsSync(path.join(dir, 'run-cpu-match.sh'))) throw new Error(`No launchers in ${dir} (set MAGIC_LAUNCHERS).`);
  await closeMatchClients();
  const matchLog = path.join(dir, 'cpu-match-client.log');
  const bridgeLog = path.join(dir, 'steve-bridge.log');
  fs.writeFileSync(matchLog, '');
  fs.writeFileSync(bridgeLog, '');
  log('opening a table');
  const match = spawn(BASH(), [path.join(dir, 'run-cpu-match.sh').replaceAll('\\', '/')], { cwd: dir, windowsHide: true });
  await waitFor(match, [/waiting for 1 bridge/], { timeoutMs: 240000, logFile: matchLog });
  log('seating Steve');
  const bridge = spawn(BASH(), [path.join(dir, 'run-steve-bridge.sh').replaceAll('\\', '/'), deckFile, String(port)], { cwd: dir, windowsHide: true });
  const { hit } = await waitFor(bridge, [/Game started/, /already owns/], { timeoutMs: 240000, logFile: bridgeLog });
  if (String(hit).includes('already owns')) {
    bridge.kill();
    await closeMatchClients();
    throw new Error('The bridge joined an older game that never finished. Restart the XMage server.');
  }
  return {
    url: `http://localhost:${port}/mcp`,
    async close() { try { bridge.kill(); } catch { /* already gone */ } await closeMatchClients(); },
  };
}
