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

/** The patched bridge jar a workshop launch loaded, from the launcher's "Commander bridge overlay: <path>" line. */
export function overlayFromLog(text) {
  return /Commander bridge overlay: .*?(mage-steve-bridge-[a-f0-9]{16}\.jar)/u.exec(String(text ?? ''))?.[1] ?? null;
}

/** The bridge's environment for a four-player pod (the other bots' deck files and names); the plain environment otherwise. */
export function podEnv({ pod = null, opponentName = null } = {}, base = process.env) {
  if (!pod?.length) return { ...base };
  return { ...base, MAGIC_BRIDGE_OPPONENT_NAME: opponentName || 'Mage',
    MAGIC_BRIDGE_POD_DECKS: pod.map(p => String(p.file).replaceAll('\\', '/')).join('|'),
    MAGIC_BRIDGE_POD_NAMES: pod.map(p => p.name).join('|') };
}

/** Opens a table and seats Steve headlessly in a single Bridge JVM. Resolves once the game has started; `close()` tidies up after. */
async function seatSteve({ deck = 'boros-aggro', opponentDeck = 'selesnya-landfall', deckType = '', gameType = null, terminalFile = '',
  deckFile: preparedDeck = null, opponentFile: preparedOpponent = null, port = 19000, log = () => {}, pod = null, opponentName = null } = {}) {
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
    { cwd: dir, windowsHide: true, env: podEnv({ pod, opponentName }) }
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
  return { url: `http://localhost:${port}/mcp`, close, overlay: overlayFromLog(seen), ...(gameType && terminalFile && { terminalFile }) };
}

export const STEVEN_PORT = 19001;
export const STEVEN_NAME = 'Steven';

/** The arguments and environment for one seat's workshop bridge (Steve vs. Steven). Pure, for tests. */
export function pairSeatLaunch({ seat, deckFile, opponentFile = '', port, deckType, gameType, terminalFile, tableId = '', script }) {
  const host = seat === 'host';
  return {
    args: [script, deckFile, String(port), host ? opponentFile : '', String(deckType || '').trim() || 'Constructed - Freeform', gameType, terminalFile.replaceAll('\\', '/')],
    env: {
      MAGIC_BRIDGE_USERNAME: host ? 'Steve' : STEVEN_NAME,
      MAGIC_BRIDGE_OPPONENT_TYPE: host ? 'bridge' : 'cpu',
      MAGIC_BRIDGE_TABLE_ID: host ? '' : String(tableId),
    },
  };
}

/** Waits until a log file holds one of the patterns. */
async function waitForLog(file, patterns, { timeoutMs }) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const hit = patterns.find((re) => re.test(text));
    if (hit) return { hit, text };
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${patterns.map(String).join(' or ')} in ${path.basename(file)}`);
}

/**
 * Steve vs. Steven (2026-12-18): Steve's bridge hosts a table with two human seats (docs/patches/mage-bench-bridge-host
 * .patch), Steven's bridge joins it by table id on port 19001, and the host starts the match once both are seated
 * (mage-bench's observer does the same for its pilots). Resolves after the match has started. Workshop games only.
 */
export async function seatPair({ deckFile, opponentFile, deckType = '', gameType, terminalFile, stevenTerminalFile, port = 19000, log = () => {} } = {}) {
  const dir = LAUNCHERS();
  const script = fileURLToPath(new URL('../../scripts/run-workshop-bridge.sh', import.meta.url)).replaceAll('\\', '/');
  await closeMatchClients();
  await stopBridge(port);
  await stopBridge(STEVEN_PORT);
  const hostLog = path.join(dir, 'steve-bridge.log');
  const stevenLog = path.join(dir, 'steven-bridge.log');
  fs.writeFileSync(hostLog, '');
  fs.writeFileSync(stevenLog, '');
  const children = [];
  const close = async () => {
    for (const [p, child] of [[port, children[0]], [STEVEN_PORT, children[1]]]) await stopBridge(p, child?.pid);
    await closeMatchClients();
  };
  const start = (launch, file) => {
    const child = spawn(BASH(), launch.args, { cwd: dir, windowsHide: true, env: { ...process.env, ...launch.env } });
    children.push(child);
    child.stdout.on('data', (c) => fs.appendFileSync(file, c));
    child.stderr.on('data', (c) => fs.appendFileSync(file, c));
    return child;
  };
  try {
    log('hosting the Steve vs. Steven table');
    start(pairSeatLaunch({ seat: 'host', deckFile, opponentFile, port, deckType, gameType, terminalFile, script }), hostLog);
    const hosted = await waitForLog(hostLog, [/STEVE_BRIDGE_TABLE [0-9a-f-]{36}/u, /Failed to host|already owns|Failed to start MCP HTTP server/u], { timeoutMs: 240000 });
    if (/already owns/u.test(hosted.text)) throw Object.assign(new Error('Steve still owns an older game on the server.'), { staleGame: true });
    const tableId = /STEVE_BRIDGE_TABLE ([0-9a-f-]{36})/u.exec(hosted.text)?.[1];
    if (!tableId) throw new Error(`Steve's bridge couldn't host the table (see ${path.basename(hostLog)}).`);
    log('seating Steven');
    start(pairSeatLaunch({ seat: 'join', deckFile: opponentFile, port: STEVEN_PORT, deckType, gameType, terminalFile: stevenTerminalFile, tableId, script }), stevenLog);
    const joined = await waitForLog(stevenLog, [/MCP HTTP server started on port/u, /Failed to join|already owns|Failed to start MCP HTTP server/u], { timeoutMs: 240000 });
    if (/already owns/u.test(joined.text)) throw Object.assign(new Error('Steven still owns an older game on the server.'), { staleGame: true });
    if (!/MCP HTTP server started/u.test(joined.text)) throw new Error(`Steven's bridge couldn't join table ${tableId} (see ${path.basename(stevenLog)}).`);
    const started = await waitForLog(hostLog, [/STEVE_BRIDGE_MATCH_(STARTED|FAILED|TIMEOUT)/u], { timeoutMs: 660000 });
    if (!/STEVE_BRIDGE_MATCH_STARTED/u.test(started.text)) throw new Error(`The match on table ${tableId} didn't start (see ${path.basename(hostLog)}).`);
    log('both seats are in; the match has started');
    return { url: `http://localhost:${port}/mcp`, stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, tableId, close, terminalFile, stevenTerminalFile, overlay: overlayFromLog(hosted.text) };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Steve vs. Steven, retried once after an XMage restart when the server still holds an old game. */
export async function openPair(opts = {}) {
  try {
    return await seatPair(opts);
  } catch (e) {
    if (!e.staleGame) throw e;
    await restartXmageServer({ log: opts.log });
    return seatPair(opts);
  }
}
