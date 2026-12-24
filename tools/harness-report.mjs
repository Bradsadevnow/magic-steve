#!/usr/bin/env node
// Command line for the harness report (2026-12-23, step B); the library is server/magic/harness-report.mjs.
// Double-clicking "Harness Report.bat" runs it with the defaults, and dropping an export zip on it imports that first.
//
//   node tools/harness-report.mjs                       this machine's and imported games, latest two environments
//   node tools/harness-report.mjs --import E:\run-2026-12-23-21-40-ab12cd34.zip   bring the laptop's run in first
//   node tools/harness-report.mjs --env 79,80,81 --run <batch id> --since 2026-12-23 --games a,b
//   node tools/harness-report.mjs --local-only | --imports-only   [--top 12] [--out report.md] [--json report.json]
//
// Read-only on games. --import unpacks into data/magic/imports/, never into data/magic/games.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport, reportMarkdown } from '../server/magic/harness-report.mjs';
import { importExport } from '../server/magic/harness-intake.mjs';
import { readReviews, selectGames } from '../server/magic/harness-lab.mjs';

export function parseArgs(argv) {
  const out = { import: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local-only' || a === '--imports-only') out[a.slice(2).replace('-', '_')] = true;
    else if (a === '--import') out.import.push(argv[++i]);
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out.import.push(a); // a dropped file or folder
  }
  return out;
}

export { selectGames };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  for (const source of args.import) {
    const r = importExport(source);
    process.stderr.write(`Imported ${r.name}: ${r.games} games (${r.added} new) in ${r.dir}\n`);
  }
  const { entries, envs } = selectGames(args);
  if (!entries.length) {
    process.stderr.write(`No games to report on${envs.length ? ` in environment ${envs.join(', ')}` : ''}.\n`);
    process.exit(1);
  }
  const reviews = readReviews();
  const report = buildReport(entries, { reviews });
  const md = reportMarkdown(report, { top: Number(args.top) || 12 });
  if (args.out) {
    fs.writeFileSync(args.out, md);
    process.stderr.write(`Wrote ${path.resolve(args.out)} (${report.scope.games} games, environments ${report.scope.envs.join(', ')}).\n`);
  } else process.stdout.write(md);
  if (args.json) fs.writeFileSync(args.json, `${JSON.stringify(report, null, 1)}\n`);
}
