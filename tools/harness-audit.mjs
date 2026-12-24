#!/usr/bin/env node
// Command line for the harness audit (2026-12-20); the library is server/magic/harness-audit.mjs.
//
//   node tools/harness-audit.mjs --games 2026-12-20_17-45-09_knowledge,2026-12-20_17-55-48_knowledge \
//     [--out notes/harness-audit.md] [--json audit.json]
//   node tools/harness-audit.mjs --since 2026-12-19_23-00 --autonomous

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gamesDir } from '../server/magic/record.mjs';
import { auditGame, auditMarkdown, summarize } from '../server/magic/harness-audit.mjs';

export * from '../server/magic/harness-audit.mjs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--autonomous') out.autonomous = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const root = args.dir ?? gamesDir();
  let ids = args.games ? args.games.split(',').map(s => s.trim()).filter(Boolean)
    : fs.readdirSync(root).filter(name => /^\d{4}-\d{2}-\d{2}_/u.test(name) && fs.existsSync(path.join(root, name, 'meta.json'))).sort();
  if (args.since) ids = ids.filter(id => id >= args.since);
  const audits = ids.map(id => auditGame(path.join(root, id)))
    .filter(a => !args.autonomous || (a.game.run_mode === 'autonomous' && a.game.winner));
  const summary = summarize(audits);
  const md = auditMarkdown(audits, summary);
  if (args.out) fs.writeFileSync(args.out, md); else process.stdout.write(md);
  if (args.json) fs.writeFileSync(args.json, `${JSON.stringify({ audits, summary }, null, 1)}\n`);
}
