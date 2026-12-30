/**
 * Opening a table for a game started from the cockpit: the same two steps as run-steve-vs-cpu.sh.
 *   1. the match client creates a table with a seat reserved for Steve against XMage's AI
 *   2. Steve's bridge takes that seat and serves the game on its MCP port
 * The launchers live outside the repo (MAGIC_LAUNCHERS, default C:/Users/bradl/dev), with the XMage server
 * already running. The bridge exits when its game ends; the match client is closed after the game.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDeckPath } from './decks.mjs';
import { createBridge } from './bridge.mjs';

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

/**
 * Ends the match on the table a bridge created (its close_table tool): XMage removes the table, so a game still running
 * there ends with no winner, CPU seats included. Before 2026-12-23 a stopped game kept running on the server with its
 * CPU players, a quick re-deal could hand Steve's next bridge that old game, and enough of them ran XMage out of heap.
 * Never throws: the bridge may already be gone, and the next bridge removes leftovers when it starts.
 */
export async function endMatch(url, { makeBridge = createBridge } = {}) {
  try {
    const out = await makeBridge({ url }).call('close_table', {}, { timeout: 5000 });
    return out?.success === true;
  } catch {
    return false;
  }
}

/** The bridge jar a launch loaded, from the launcher's "Magic Steve bridge: <path>" line (2026-12-23). */
export function bridgeFromLog(text) {
  return /Magic Steve bridge: .*?(mage-bench-bridge-[a-f0-9]{12}-[a-f0-9]{16}\.jar)/u.exec(String(text ?? ''))?.[1] ?? null;
}

const BRIDGE_BUILD = fileURLToPath(new URL('../../.bridge-build/', import.meta.url));

/**
 * What a game record stamps about its bridge: the jar, the mage-bench commit it was built from (scripts/build-bridge.py
 * writes <jar>.json beside it), and the SHA-256 of the jar file itself, hashed now. `bridge_jar_verified` is false when
 * the file no longer matches the hash recorded at build time. Null when the log names no jar.
 */
export function bridgeStamp(jar, dir = BRIDGE_BUILD) {
  if (!jar) return null;
  let built = {};
  try { built = JSON.parse(fs.readFileSync(path.join(dir, `${jar}.json`), 'utf8')); } catch { /* no build record */ }
  let sha = null;
  try { sha = createHash('sha256').update(fs.readFileSync(path.join(dir, jar))).digest('hex'); } catch { /* jar missing */ }
  return { bridge_jar: jar, bridge_commit: built.commit ?? null, bridge_branch: built.branch ?? null, bridge_jar_sha256: sha,
    bridge_jar_verified: Boolean(sha && built.jar_sha256 && sha === built.jar_sha256) };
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
  if (!fs.existsSync(path.join(dir, 'xmage-env.sh'))) throw new Error(`No launchers in ${dir} (set MAGIC_LAUNCHERS).`);
  await closeMatchClients();
  await stopBridge(port);   // a bridge left from an earlier game would answer for this one
  const bridgeLog = path.join(dir, 'steve-bridge.log');
  fs.writeFileSync(bridgeLog, '');
  log('starting headless match & seating Steve');
  const bridge = spawn(
    BASH(),
    [
      // One launcher and one bridge jar for every table (2026-12-23); a plain table is a Two Player Duel.
      fileURLToPath(new URL('../../scripts/run-workshop-bridge.sh', import.meta.url)).replaceAll('\\', '/'),
      deckFile,
      String(port),
      oppFile,
      String(deckType || '').trim() || 'Constructed - Freeform',
      gameType || 'Two Player Duel',
      String(terminalFile || '').replaceAll('\\', '/'),
    ],
    { cwd: dir, windowsHide: true, env: podEnv({ pod, opponentName }) }
  );
  const { hit } = await waitFor(bridge, [/Failed to start MCP HTTP server/, /already owns/, /MCP HTTP server started on port/], { timeoutMs: 240000, logFile: bridgeLog });
  await new Promise((r) => setTimeout(r, 500));
  const seen = `${String(hit)}\n${fs.readFileSync(bridgeLog, 'utf8')}`;
  const url = `http://localhost:${port}/mcp`;
  const close = async () => { await endMatch(url); await stopBridge(port, bridge.pid); await closeMatchClients(); };
  if (/Failed to start MCP HTTP server/.test(seen)) {
    await close();
    throw new Error(`Steve's bridge couldn't open port ${port}: something else still holds it. Deal again.`);
  }
  if (/already owns/.test(seen)) {
    await close();
    throw Object.assign(new Error('The bridge joined an older game that never finished, even after restarting the XMage server.'), { staleGame: true });
  }
  return { url, close, endMatch: () => endMatch(url), bridge: bridgeStamp(bridgeFromLog(seen)), ...(gameType && terminalFile && { terminalFile }) };
}

export const STEVEN_PORT = 19001;
export const STEVEN_NAME = 'Steven';

/** The arguments and environment for one seat's workshop bridge (Steve vs. Steven). Pure, for tests. */
export function pairSeatLaunch({ seat, deckFile, opponentFile = '', port, deckType, gameType, terminalFile, tableId = '', script, guest = STEVEN_NAME }) {
  const host = seat === 'host';
  return {
    args: [script, deckFile, String(port), host ? opponentFile : '', String(deckType || '').trim() || 'Constructed - Freeform', gameType, terminalFile.replaceAll('\\', '/')],
    env: {
      MAGIC_BRIDGE_USERNAME: host ? 'Steve' : guest,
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
export async function seatPair({ deckFile, opponentFile, deckType = '', gameType, terminalFile, stevenTerminalFile = '', guest = STEVEN_NAME, port = 19000, log = () => {} } = {}) {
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
  // Steve's bridge hosts, so it owns the table: ending its match ends Steven's seat too.
  const hostUrl = `http://localhost:${port}/mcp`;
  const close = async () => {
    await endMatch(hostUrl);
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
    log(`hosting the Steve vs. ${guest} table`);
    start(pairSeatLaunch({ seat: 'host', deckFile, opponentFile, port, deckType, gameType, terminalFile, script }), hostLog);
    const hosted = await waitForLog(hostLog, [/STEVE_BRIDGE_TABLE [0-9a-f-]{36}/u, /Failed to host|already owns|Failed to start MCP HTTP server/u], { timeoutMs: 240000 });
    if (/already owns/u.test(hosted.text)) throw Object.assign(new Error('Steve still owns an older game on the server.'), { staleGame: true });
    const tableId = /STEVE_BRIDGE_TABLE ([0-9a-f-]{36})/u.exec(hosted.text)?.[1];
    if (!tableId) throw new Error(`Steve's bridge couldn't host the table (see ${path.basename(hostLog)}).`);
    log(`seating ${guest}`);
    start(pairSeatLaunch({ seat: 'join', deckFile: opponentFile, port: STEVEN_PORT, deckType, gameType, terminalFile: stevenTerminalFile, tableId, script, guest }), stevenLog);
    const joined = await waitForLog(stevenLog, [/MCP HTTP server started on port/u, /Failed to join|already owns|Failed to start MCP HTTP server/u], { timeoutMs: 240000 });
    if (/already owns/u.test(joined.text)) throw Object.assign(new Error(`${guest} still owns an older game on the server.`), { staleGame: true });
    if (!/MCP HTTP server started/u.test(joined.text)) throw new Error(`${guest}'s bridge couldn't join table ${tableId} (see ${path.basename(stevenLog)}).`);
    const started = await waitForLog(hostLog, [/STEVE_BRIDGE_MATCH_(STARTED|FAILED|TIMEOUT)/u], { timeoutMs: 660000 });
    if (!/STEVE_BRIDGE_MATCH_STARTED/u.test(started.text)) throw new Error(`The match on table ${tableId} didn't start (see ${path.basename(hostLog)}).`);
    log('both seats are in; the match has started');
    return { url: hostUrl, stevenUrl: `http://localhost:${STEVEN_PORT}/mcp`, tableId, close, endMatch: () => endMatch(hostUrl), terminalFile, stevenTerminalFile, bridge: bridgeStamp(bridgeFromLog(hosted.text)) };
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

export const FIRST_PORT = 19000;

/**
 * Checks a table's chairs and works out how each one is launched. Pure, for tests.
 * A chair is { name, deckFile, bot?, terminalFile? }: a player's chair gets a bridge of its own, and a bot's is XMage's AI.
 * The first player hosts, which says nothing about who they are. XMage needs every name to be different, and letters are safe.
 */
export function tableLaunch(chairs, { deckType = '', gameType, tableId = '', script = '', firstPort = FIRST_PORT } = {}) {
  if (!Array.isArray(chairs) || chairs.length < 2 || chairs.length > 4) throw new Error('A table has 2 to 4 chairs.');
  const names = chairs.map(c => String(c.name ?? '').trim());
  for (const [i, name] of names.entries()) {
    if (!/^[A-Za-z]{3,14}$/u.test(name)) throw new Error(`"${name}" can't sit down: a player's name is 3 to 14 letters.`);
    if (names.findIndex(n => n.toLowerCase() === name.toLowerCase()) !== i) throw new Error(`Two players are called ${name}. Give one another name.`);
    if (!chairs[i].deckFile) throw new Error(`${name} has no deck.`);
  }
  const players = chairs.filter(c => !c.bot), bots = chairs.filter(c => c.bot);
  if (players.length < 2) throw new Error('This table needs at least two players who aren’t XMage bots.');
  const slash = file => String(file || '').replaceAll('\\', '/');
  return players.map((c, i) => ({
    name: c.name.trim(), port: firstPort + i, host: i === 0,
    args: [script, slash(c.deckFile), String(firstPort + i), '', deckType.trim() || 'Constructed - Freeform', gameType, slash(c.terminalFile)],
    env: {
      MAGIC_BRIDGE_USERNAME: c.name.trim(), MAGIC_BRIDGE_OPPONENT_TYPE: i ? 'cpu' : 'bridge', MAGIC_BRIDGE_TABLE_ID: i ? String(tableId) : '',
      MAGIC_BRIDGE_PLAYER_SEATS: String(players.length),
      MAGIC_BRIDGE_POD_DECKS: i ? '' : bots.map(b => slash(b.deckFile)).join('|'), MAGIC_BRIDGE_POD_NAMES: i ? '' : bots.map(b => b.name.trim()).join('|'),
    },
  }));
}

/**
 * Opens one table for any mix of players and XMage bots (2026-12-30), each player on a bridge that holds only that player's
 * hand. The first hosts and seats the bots, the rest join by table id, and the match starts once every chair is taken.
 * Closing it ends the match and stops every bridge; stopping one bridge is `seats[i].stop()`.
 */
export async function seatTable({ chairs, deckType = '', gameType, log = () => {}, firstPort = FIRST_PORT, env = {} } = {}) {
  const dir = LAUNCHERS();
  const script = fileURLToPath(new URL('../../scripts/run-workshop-bridge.sh', import.meta.url)).replaceAll('\\', '/');
  const plan = tableId => tableLaunch(chairs, { deckType, gameType, tableId, script, firstPort });
  const seats = plan('').map(({ name, port, host }) => ({ name, port, host, url: `http://localhost:${port}/mcp`, log: path.join(dir, `table-seat-${port}.log`), child: null }));
  // A smaller table must not leave an earlier one's bridges on the ports above it.
  await Promise.all([0, 1, 2, 3].map(i => stopBridge(firstPort + i)));
  for (const s of seats) { fs.writeFileSync(s.log, ''); s.stop = () => stopBridge(s.port, s.child?.pid); }
  // The host owns the table. If its bridge has died, the players left concede, which leaves nobody to play for.
  const end = async () => await endMatch(seats[0].url)
    || (await Promise.all(seats.slice(1).map(s => createBridge({ url: s.url }).call('concede', {}, { timeout: 5000 }).then(r => r?.success === true, () => false)))).some(Boolean);
  const close = async () => { await end(); await Promise.all(seats.map(s => s.stop())); };
  const start = (s, launch) => {
    s.child = spawn(BASH(), launch.args, { cwd: dir, windowsHide: true, env: { ...process.env, ...env, ...launch.env } });
    for (const out of [s.child.stdout, s.child.stderr]) out.on('data', c => fs.appendFileSync(s.log, c));
  };
  const stale = (text, name) => { if (/already owns/u.test(text)) throw Object.assign(new Error(`${name} is still in an older game on the XMage server.`), { staleGame: true }); };
  try {
    log(`${seats[0].name} is opening the table`);
    start(seats[0], plan('')[0]);
    const hosted = await waitForLog(seats[0].log, [/STEVE_BRIDGE_TABLE [0-9a-f-]{36}/u, /Failed to host|already owns|Failed to start MCP HTTP server|Exception in thread "main"/u], { timeoutMs: 240000 });
    stale(hosted.text, seats[0].name);
    const tableId = /STEVE_BRIDGE_TABLE ([0-9a-f-]{36})/u.exec(hosted.text)?.[1];
    if (!tableId) throw new Error(`${seats[0].name}'s bridge couldn't open the table (see ${path.basename(seats[0].log)}).`);
    const launches = plan(tableId);
    log(`seating ${seats.slice(1).map(s => s.name).join(', ')}`);
    seats.forEach((s, i) => { if (i) start(s, launches[i]); });
    await Promise.all(seats.map(async s => {
      const up = await waitForLog(s.log, [/MCP HTTP server started on port/u, /Failed to join|already owns|Failed to start MCP HTTP server|Exception in thread "main"/u], { timeoutMs: 240000 });
      stale(up.text, s.name);
      if (!/MCP HTTP server started/u.test(up.text)) throw new Error(`${s.name}'s bridge couldn't sit down (see ${path.basename(s.log)}).`);
    }));
    const started = await waitForLog(seats[0].log, [/STEVE_BRIDGE_MATCH_(STARTED|FAILED|TIMEOUT)/u], { timeoutMs: 660000 });
    if (!/STEVE_BRIDGE_MATCH_STARTED/u.test(started.text)) throw new Error(`The match didn't start (see ${path.basename(seats[0].log)}).`);
    log('every chair is taken; the match has started');
    return { tableId, seats, close, endMatch: end, bridge: bridgeStamp(bridgeFromLog(hosted.text)) };
  } catch (error) {
    await close();
    throw error;
  }
}
