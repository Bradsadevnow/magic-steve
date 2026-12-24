// Games from another machine for the harness report (2026-12-23, step B). The laptop runs its own server and saves
// runs with Run Setup's "Export" (a zip of commander-runs/<run>.json and its game folders); Brad carries them over on a
// flash drive. Intake unpacks or copies them into data/magic/imports/<name>/, apart from this machine's games, so the
// cockpit, recall and every other reader of data/magic/games never sees them. Nothing here writes to a game folder.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gamesDir } from './record.mjs';

export const importsDir = () => process.env.STEVE_MAGIC_IMPORTS?.trim() || path.join(path.dirname(gamesDir()), 'imports');

const isGame = dir => fs.existsSync(path.join(dir, 'meta.json')) && fs.existsSync(path.join(dir, 'decisions.jsonl'));

/** Game folders under root (root itself, or up to three levels down), sorted by id. */
export function findGames(root, depth = 3) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return [];
  if (isGame(root)) return [root];
  if (depth <= 0) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink())
    .flatMap(e => findGames(path.join(root, e.name), depth - 1)).sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/**
 * Bring an export in: a .zip from Run Setup's Export, or a folder holding game folders (a flash drive, an unpacked zip).
 * Returns { name, dir, games, added, already } where already counts games that were imported before under that name.
 * Importing the same zip twice reuses its folder.
 */
export function importExport(source, { into = importsDir(), name = null } = {}) {
  const src = path.resolve(String(source ?? ''));
  if (!fs.existsSync(src)) throw new Error(`Nothing at ${src}.`);
  const zip = fs.statSync(src).isFile();
  if (zip && !/\.zip$/iu.test(src)) throw new Error('Bring a .zip from Run Setup\'s Export, or a folder of games.');
  const label = (name ?? path.basename(src).replace(/\.zip$/iu, '')).replace(/[^\w.-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'import';
  const dir = path.join(into, label);
  const before = new Set(findGames(dir).map(g => path.basename(g)));
  fs.mkdirSync(dir, { recursive: true });
  if (zip) {
    // bsdtar refuses absolute paths and ".." entries unless told otherwise, so nothing lands outside dir.
    execFileSync(TAR, ['-xf', src, '-C', dir], { stdio: ['ignore', 'ignore', 'pipe'] });
  } else {
    for (const game of findGames(src)) {
      const to = path.join(dir, path.basename(game));
      if (!fs.existsSync(to)) fs.cpSync(game, to, { recursive: true });
    }
    const runs = path.join(src, 'commander-runs');
    if (fs.existsSync(runs)) fs.cpSync(runs, path.join(dir, 'commander-runs'), { recursive: true, force: false, errorOnExist: false });
  }
  const games = findGames(dir);
  if (!games.length) throw new Error(`No games in ${src}: a game folder holds meta.json and decisions.jsonl.`);
  return { name: label, dir, games: games.length, added: games.filter(g => !before.has(path.basename(g))).length, already: before.size };
}

/** Every imported game, as { dir, source } with source "import:<name>", skipping ids the local games already have. */
export function importedGames({ into = importsDir(), local = gamesDir() } = {}) {
  if (!fs.existsSync(into)) return [];
  const seen = new Set(fs.existsSync(local) ? fs.readdirSync(local) : []);
  const out = [];
  for (const e of fs.readdirSync(into, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    for (const dir of findGames(path.join(into, e.name))) {
      const id = path.basename(dir);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ dir, source: `import:${e.name}` });
    }
  }
  return out;
}
