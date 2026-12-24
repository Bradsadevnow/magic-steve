import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { findGames, importExport, importedGames } from '../server/magic/harness-intake.mjs';
import { buildReport, reportMarkdown } from '../server/magic/harness-report.mjs';
import { parseArgs, selectGames } from '../tools/harness-report.mjs';

// Step B of the harness report (2026-12-23): the laptop's exported runs come in apart from this machine's games, and
// the command line picks what to report on. Temporary folders only.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

function game(root, id, env, batch = 'run-a') {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, env_version: env, model: 'test-gemma', batch_id: batch }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ winner: 'steve', end_reason: 'game_over' }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), `${JSON.stringify({ n: 1, turn: 1, context: 'T1 Precombat Main/Precombat Main (Steve) YOUR_MAIN', decided_by: 'steve', outcome: 'passed', choices: [], attempts: [{ n: 1, result: 'ok', parsed: { why: 'Pass.', choice: 'pass' } }] })}\n`);
  return dir;
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-harness-intake-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const local = path.join(root, 'games');
  const imports = path.join(root, 'imports');
  game(local, '2026-12-20_10-00-00_knowledge', 79);
  game(local, '2026-12-23_10-00-00_knowledge', 80);
  // The laptop's export: commander-runs/<run>.json beside its game folders, one of them also on this machine.
  const laptop = path.join(root, 'laptop');
  game(laptop, '2026-12-23_20-00-00_knowledge', 81, 'run-laptop');
  game(laptop, '2026-12-23_20-30-00_knowledge', 81, 'run-laptop');
  game(laptop, '2026-12-23_10-00-00_knowledge', 80);
  fs.mkdirSync(path.join(laptop, 'commander-runs'));
  fs.writeFileSync(path.join(laptop, 'commander-runs', 'run.json'), '{}');
  const zip = path.join(root, 'run-2026-12-23-20-00-abcd1234.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', laptop, 'commander-runs', '2026-12-23_20-00-00_knowledge', '2026-12-23_20-30-00_knowledge', '2026-12-23_10-00-00_knowledge']);
  return { root, local, imports, laptop, zip };
}

test('an export zip unpacks into its own import folder, and importing it again adds nothing', t => {
  const { imports, zip } = setup(t);
  const first = importExport(zip, { into: imports });
  assert.equal(first.name, 'run-2026-12-23-20-00-abcd1234');
  assert.equal(first.games, 3);
  assert.equal(first.added, 3);
  assert.ok(fs.existsSync(path.join(imports, first.name, 'commander-runs', 'run.json')));
  const again = importExport(zip, { into: imports });
  assert.equal(again.added, 0);
  assert.equal(again.already, 3);
  assert.throws(() => importExport(path.join(imports, 'nope.zip'), { into: imports }), /Nothing at/u);
});

test('a folder of games (a flash drive) is copied in; a game this machine already has is reported once, as local', t => {
  const { local, imports, laptop } = setup(t);
  const r = importExport(laptop, { into: imports, name: 'flash drive' });
  assert.equal(r.name, 'flash-drive');
  assert.equal(findGames(r.dir).length, 3);
  const imported = importedGames({ into: imports, local });
  assert.deepEqual(imported.map(e => path.basename(e.dir)), ['2026-12-23_20-00-00_knowledge', '2026-12-23_20-30-00_knowledge']);
  assert.ok(imported.every(e => e.source === 'import:flash-drive'));
});

test('the command line reports the latest two environments across machines unless told otherwise', t => {
  const { local, imports, zip } = setup(t);
  importExport(zip, { into: imports });
  const args = parseArgs([zip, '--top', '5']);
  assert.deepEqual(args.import, [zip]);
  const def = selectGames(args, { local, imports });
  assert.deepEqual(def.envs, [80, 81]);
  assert.deepEqual(def.entries.map(e => [path.basename(e.dir), e.source]), [
    ['2026-12-23_10-00-00_knowledge', 'local'],
    ['2026-12-23_20-00-00_knowledge', 'import:run-2026-12-23-20-00-abcd1234'],
    ['2026-12-23_20-30-00_knowledge', 'import:run-2026-12-23-20-00-abcd1234'],
  ]);
  assert.equal(selectGames(parseArgs(['--env', '79,80,81']), { local, imports }).entries.length, 4);
  assert.equal(selectGames(parseArgs(['--local-only']), { local, imports }).entries.length, 2);
  assert.equal(selectGames(parseArgs(['--imports-only']), { local, imports }).entries.length, 2);
  assert.equal(selectGames(parseArgs(['--run', 'run-laptop']), { local, imports }).entries.length, 2);

  const report = buildReport(def.entries, { catalog: false });
  assert.deepEqual(report.scope.sources, { local: 1, 'import:run-2026-12-23-20-00-abcd1234': 2 });
  assert.match(reportMarkdown(report), /Sources: local 1, import:run-2026-12-23-20-00-abcd1234 2/u);
});
