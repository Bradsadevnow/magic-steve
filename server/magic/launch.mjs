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
import { fileURLToPath } from 'node:url';
import { resolveDeckPath } from './decks.mjs';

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

function runPowerShell(command) {
  const ps = spawn('powershell', ['-NoProfile', '-Command', command], { stdio: 'ignore', windowsHide: true });
  return new Promise((resolve) => { ps.on('exit', resolve); ps.on('error', resolve); });
}

/**
 * Stops whatever bridge holds the MCP port, with its whole process tree. Killing the bash wrapper alone leaves its
 * java child serving the port: the next game then talks to the old, finished game (2026-12-13: a game "won" at its
 * first decision with no events, and was filed).
 */
export function stopBridge(port = 19000, pid = null) {
  const tree = pid ? `taskkill /PID ${Number(pid)} /T /F 2>$null | Out-Null; ` : '';
  return runPowerShell(`${tree}Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /T /F 2>$null | Out-Null }`);
}

function closeMatchClients() {
  // The same cleanup as the batch script: the match client is a java process started with aiPuppeteer.
  const ps = spawn('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='java.exe'\" | Where-Object { $_.CommandLine -match 'aiPuppeteer' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
  { stdio: 'ignore' });
  return new Promise((resolve) => ps.on('exit', resolve));
}

/**
 * Restarts the XMage server: stops whatever holds port 17171 and the run-xmage-server.sh wrapper (with their trees),
 * starts it again in a minimized window, and waits for "Started MAGE server". A restart clears a game Steve's
 * username still owns on the server, which no new bridge can get out of.
 */
export async function restartXmageServer({ log = () => {}, timeoutMs = 240000 } = {}) {
  const dir = LAUNCHERS();
  const serverLog = path.join(dir, 'xmage-server.log');
  log('restarting the XMage server');
  await runPowerShell("Get-NetTCPConnection -LocalPort 17171 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /T /F 2>$null | Out-Null }; "
    + "Get-CimInstance Win32_Process -Filter \"Name='bash.exe'\" | Where-Object { $_.CommandLine -like '*run-xmage-server*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null | Out-Null }");
  fs.writeFileSync(serverLog, '');
  const script = path.join(dir, 'run-xmage-server.sh').replaceAll('\\', '/');
  const logPath = serverLog.replaceAll('\\', '/');
  await runPowerShell(`Start-Process -FilePath '${BASH()}' -ArgumentList '-c', '"bash ''${script}'' > ''${logPath}'' 2>&1"' -WindowStyle Minimized`);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (/Started MAGE server/.test(fs.readFileSync(serverLog, 'utf8'))) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`The XMage server didn't come back within ${Math.round(timeoutMs / 1000)} s (see xmage-server.log).`);
}

/** Opens a table and seats Steve; if the server still holds Steve in an old game, restarts it and tries once more. */
export async function openTable(opts = {}) {
  try {
    return await seatSteve(opts);
  } catch (e) {
    if (!e.staleGame) throw e;
    await restartXmageServer({ log: opts.log });
    return seatSteve(opts);
  }
}

/** Opens a table and seats Steve headlessly in a single Bridge JVM. Resolves once the game has started; `close()` tidies up after. */
async function seatSteve({ deck = 'boros-aggro', opponentDeck = 'selesnya-landfall', deckType = '', gameType = null, terminalFile = '',
  deckFile: preparedDeck = null, opponentFile: preparedOpponent = null, port = 19000, log = () => {} } = {}) {
  const dir = LAUNCHERS();
  const deckFile = (preparedDeck || resolveDeckPath(deck) || path.join(dir, 'steve-decks', `${deck}.dck`)).replaceAll('\\', '/');
  const oppFile = (preparedOpponent || resolveDeckPath(opponentDeck) || path.join(dir, 'steve-decks', `${opponentDeck}.dck`)).replaceAll('\\', '/');
  if (!fs.existsSync(path.join(dir, 'run-steve-bridge.sh'))) throw new Error(`No launchers in ${dir} (set MAGIC_LAUNCHERS).`);
  await closeMatchClients();
  await stopBridge(port);   // a bridge left from an earlier game would answer for this one
  const bridgeLog = path.join(dir, 'steve-bridge.log');
  fs.writeFileSync(bridgeLog, '');
  log('starting headless match & seating Steve');
  const bridge = spawn(
    BASH(),
    [
      (gameType ? fileURLToPath(new URL('../../scripts/run-workshop-bridge.sh', import.meta.url)) : path.join(dir, 'run-steve-bridge.sh')).replaceAll('\\', '/'),
      deckFile,
      String(port),
      oppFile,
      String(deckType || '').trim() || 'Constructed - Freeform',
      ...(gameType ? [gameType, terminalFile.replaceAll('\\', '/')] : []),
    ],
    { cwd: dir, windowsHide: true }
  );
  const { hit } = await waitFor(bridge, [/Failed to start MCP HTTP server/, /already owns/, /MCP HTTP server started on port/], { timeoutMs: 240000, logFile: bridgeLog });
  await new Promise((r) => setTimeout(r, 500));
  const seen = `${String(hit)}\n${fs.readFileSync(bridgeLog, 'utf8')}`;
  const close = async () => { await stopBridge(port, bridge.pid); await closeMatchClients(); };
  if (/Failed to start MCP HTTP server/.test(seen)) {
    await close();
    throw new Error(`Steve's bridge couldn't open port ${port}: something else still holds it. Deal again.`);
  }
  if (/already owns/.test(seen)) {
    await close();
    throw Object.assign(new Error('The bridge joined an older game that never finished, even after restarting the XMage server.'), { staleGame: true });
  }
  return { url: `http://localhost:${port}/mcp`, close, ...(gameType && terminalFile && { terminalFile }) };
}
