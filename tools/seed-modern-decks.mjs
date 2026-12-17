#!/usr/bin/env node
// Seed Modern tournament lists into the Workshop as `metagame_seed` decks, the same shape as the first 30.
//
//   node tools/seed-modern-decks.mjs <lists.json> [--db data/steve.db] [--write]
//
// lists.json is an array of { name, strategy, themes, pilot, event, placement, date, e, d, list }, where `list` is
// mtgtop8's MTGO export ("4 Card Name" lines, then "Sideboard"). Without --write it only checks: every card must be
// in the catalog, legal in Modern and playable in XMage (checkDraft), and a deck already seeded under the same name
// (or the same mtgtop8 deck id) is skipped. Take a database snapshot before --write.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { analyzeDeck, checkDraft } from '../server/magic/workshop.mjs';
import { cardByName, loadCatalog } from '../server/magic/catalog.mjs';
import { normalizeArchetype } from '../server/magic/archetypes.mjs';

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
const dbFile = args.includes('--db') ? args[args.indexOf('--db') + 1] : 'data/steve.db';
const write = args.includes('--write');
if (!file) throw new Error('Usage: node tools/seed-modern-decks.mjs <lists.json> [--db data/steve.db] [--write]');

const catalog = loadCatalog();
if (!catalog) throw new Error('Build the card catalog first.');
// mtgtop8 drops accents ("Troll of Khazad-dum"); the catalog keeps them.
const fold = name => String(name).normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
const folded = new Map([...catalog.byName.values()].map(card => [fold(card.name), card]));
const lookup = name => cardByName(catalog, name) ?? folded.get(fold(name)) ?? null;

function parseList(text) {
  const main = []; const side = []; let target = main;
  for (const raw of String(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^sideboard$/iu.test(line)) { target = side; continue; }
    const match = /^(\d+)\s+(.+)$/u.exec(line);
    if (!match) throw new Error(`Unreadable line: ${line}`);
    const written = match[2].replace(/\s*\/\/?\s*/u, ' // ');
    const card = lookup(written) ?? lookup(match[2]);
    const name = card?.name ?? match[2];
    const found = target.find(entry => entry.name === name);
    if (found) found.count += Number(match[1]); else target.push({ count: Number(match[1]), name });
  }
  return { main, side };
}

const db = new DatabaseSync(dbFile);
const seeds = db.prepare('SELECT data FROM workshop_decks').all()
  .map(row => JSON.parse(row.data)).filter(deck => deck.source?.kind === 'metagame_seed');
const existing = new Set(seeds.map(deck => deck.draft.name.toLowerCase()));
// The same tournament list seeded under another name is a duplicate too (mtgtop8's deck id).
const seededIds = new Set(seeds.map(deck => /[?&]d=(\d+)/u.exec(deck.source.source_url ?? '')?.[1]).filter(Boolean));

let bad = 0;
const ready = [];
for (const entry of JSON.parse(fs.readFileSync(file, 'utf8'))) {
  if (!normalizeArchetype(entry.strategy)) throw new Error(`${entry.name}: unknown strategy ${entry.strategy}`);
  const { main, side } = parseList(entry.list);
  const draft = { name: entry.name, format: 'modern', commander: '', cards: main, sideboard: side };
  const { count, issues } = checkDraft(draft, catalog);
  const sideIssues = checkDraft({ ...draft, cards: side }, catalog).issues.filter(issue => !/at least 60/u.test(issue));
  const problems = [...issues, ...sideIssues.map(issue => `sideboard: ${issue}`)];
  const skip = existing.has(entry.name.toLowerCase()) || seededIds.has(String(entry.d));
  console.log(`${skip ? 'SKIP' : problems.length ? 'FAIL' : 'ok  '} ${entry.name} [${entry.strategy}] ${count} main, ${side.reduce((n, c) => n + c.count, 0)} side`);
  for (const problem of problems) console.log(`       ${problem}`);
  if (problems.length) bad += 1;
  else if (!skip) ready.push({ entry, draft });
}

if (!write) {
  console.log(`\n${ready.length} ready, ${bad} with problems. Dry run: nothing written (add --write).`);
} else {
  if (bad) throw new Error('Fix the problems before writing.');
  const insert = db.prepare('INSERT INTO workshop_decks VALUES (?, 0, ?, ?)');
  for (const { entry, draft } of ready) {
    const now = new Date().toISOString();
    const deck = {
      id: randomUUID(), draft, turns: [], undo: null,
      versions: [{ version: 1, saved_at: now, draft, analysis: analyzeDeck(draft, catalog) }],
      source: {
        kind: 'metagame_seed', strategy: entry.strategy, pilot: entry.pilot, event: entry.event, date: entry.date,
        placement: entry.placement, source_url: `https://www.mtgtop8.com/event?e=${entry.e}&d=${entry.d}&f=MO`,
        mtgo_url: `https://www.mtgtop8.com/mtgo?d=${entry.d}`, seeded_at: now, draft: structuredClone(draft),
      },
    };
    insert.run(deck.id, JSON.stringify(deck), now);
  }
  console.log(`\nSeeded ${ready.length} decks.`);
}
db.close();
