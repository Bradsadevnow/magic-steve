#!/usr/bin/env node
// Bring XMage's sample decks into the Workshop as Modern decks (2026-12-23, Brad: "bring them in a few at a time,
// renaming them, making sure they aren't duplicates, and classifying them correctly").
//
//   node tools/import-xmage-decks.mjs [folder ...] [--labels labels.json] [--db data/steve.db] [--write] [--json out.json]
//
// folder defaults to mage-bench's sample-decks/Modern; several may be given, and each is read with its subfolders
// (the year folders keep their decks a level or two down). A file is named by its path under sample-decks. Without --write it only reports, one row a deck: the clean name,
// colors (from what the spells cost), the label from labels.json, legality (checkDraft: in the catalog, legal in
// Modern, playable in XMage) and the closest deck already in the Workshop with how much of the list they share. A deck
// sharing 70% or more of its cards with one already there is a duplicate and is skipped, as is a file imported before.
// Only a deck with an entry in labels.json is written (a legal deck without one reads "not picked"), and --write
// needs an archetype on each; it takes a copy of the database first (data/backups/), and tags each
// deck { kind: "xmage_sample", file } so the batch can be found and removed.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDeck, checkDraft, deckColors } from '../server/magic/workshop.mjs';
import { cardByName, loadCatalog } from '../server/magic/catalog.mjs';
import { normalizeArchetype, normalizeThemes } from '../server/magic/archetypes.mjs';
import { parseDeck } from '../server/magic/decks.mjs';

export const DUPLICATE_SHARE = 0.7;

/** "Death-S-Shadow" → "Death's Shadow", "4-5c-Omnath" → "4-5c Omnath", "Gruul-Basking-Broodscale-Combo" → "Gruul Basking Broodscale Combo". */
export function cleanName(file) {
  return path.basename(file).replace(/\.mwDeck/iu, '').replace(/\.dck$/iu, '')
    .replace(/-S-/gu, "'s ").replace(/-S$/u, "'s")
    .replace(/(\d)-(\d)c\b/giu, '$1~$2c').replace(/-/gu, ' ').replace(/~/gu, '-')
    .replace(/\s+/gu, ' ').trim();
}

/** Cards two lists share, counting copies, over the larger list's size. */
export function sharedShare(a, b) {
  const count = list => { const m = new Map(); for (const c of list) m.set(c.name.toLowerCase(), (m.get(c.name.toLowerCase()) ?? 0) + c.count); return m; };
  const x = count(a); const y = count(b);
  let shared = 0;
  for (const [name, n] of x) shared += Math.min(n, y.get(name) ?? 0);
  const size = Math.max([...x.values()].reduce((s, n) => s + n, 0), [...y.values()].reduce((s, n) => s + n, 0));
  return size ? shared / size : 0;
}

function main() {
  const args = process.argv.slice(2);
  const opt = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const launchers = process.env.MAGIC_LAUNCHERS || 'C:/Users/bradl/dev';
  const samples = path.join(launchers, 'mage-bench', 'Mage.Client', 'release', 'sample-decks');
  const given = args.filter((a, i) => !a.startsWith('--') && !['--labels', '--db', '--json'].includes(args[i - 1]));
  const folders = given.length ? given : [path.join(samples, 'Modern')];
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.dck$/iu.test(e.name) ? [path.join(dir, e.name)] : []);
  const keyOf = full => { const rel = path.relative(samples, full); return (rel.startsWith('..') ? path.basename(full) : rel).replace(/\\/gu, '/'); };
  const dbFile = opt('--db') ?? 'data/steve.db';
  const labels = opt('--labels') ? JSON.parse(fs.readFileSync(opt('--labels'), 'utf8')) : {};
  const write = args.includes('--write');

  const catalog = loadCatalog();
  if (!catalog) throw new Error('Build the card catalog first.');
  const fold = name => String(name).normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  const folded = new Map([...catalog.byName.values()].map(card => [fold(card.name), card]));
  const lookup = name => cardByName(catalog, name) ?? cardByName(catalog, String(name).replace(/\s*\/\/?\s*/u, ' // ')) ?? folded.get(fold(name)) ?? null;
  const resolve = list => {
    const out = [];
    for (const { count, name } of list) {
      const real = lookup(name)?.name ?? name;
      const found = out.find(e => e.name === real);
      if (found) found.count += count; else out.push({ count, name: real });
    }
    return out;
  };

  const db = new DatabaseSync(dbFile, { readOnly: !write });
  const existing = db.prepare('SELECT data FROM workshop_decks').all().map(row => JSON.parse(row.data))
    .filter(deck => deck.draft?.format === 'modern')
    .map(deck => ({ name: deck.draft.name, cards: (deck.versions.at(-1)?.draft ?? deck.draft).cards ?? [], file: deck.source?.file ?? null }));
  const importedFiles = new Set(existing.map(d => d.file).filter(Boolean));

  const rows = [];
  for (const full of folders.flatMap(walk)) {
    // A Modern file keeps its bare name, so labels and earlier imports from the first pass still match.
    const file = keyOf(full).replace(/^Modern\//u, '');
    const parsed = parseDeck(fs.readFileSync(full, 'utf8'));
    const name = labels[file]?.name ?? cleanName(file);
    const draft = { name, format: 'modern', commander: '', cards: resolve(parsed.main), sideboard: resolve(parsed.sideboard) };
    const { count, issues } = checkDraft(draft, catalog);
    const pool = [...existing, ...rows.filter(r => r.status === 'ready').map(r => ({ name: r.name, cards: r.draft.cards }))];
    const closest = pool.map(d => ({ name: d.name, share: sharedShare(draft.cards, d.cards) })).sort((a, b) => b.share - a.share)[0] ?? null;
    const label = labels[file] ?? null;
    const status = importedFiles.has(file) ? 'imported before' : issues.length ? 'not legal' : closest && closest.share >= DUPLICATE_SHARE ? 'duplicate'
      : label?.skip ? 'skipped' : !label ? 'not picked' : 'ready';
    rows.push({ file, folder: path.dirname(keyOf(full)), name, colors: deckColors(draft.cards, catalog) || 'C', count, side: draft.sideboard.reduce((s, c) => s + c.count, 0),
      archetype: normalizeArchetype(label?.archetype), themes: normalizeThemes(label?.themes ?? []), status, issues,
      closest, draft, note: label?.note ?? null });
  }

  const pct = n => `${Math.round(n * 100)}%`;
  console.log('| Status | Deck | Colors | Label | Closest deck already in the Workshop |\n| --- | --- | --- | --- | --- |');
  for (const r of rows) {
    console.log(`| ${r.status} | ${r.name} | ${r.colors} | ${r.archetype ? `${r.archetype}${r.themes.length ? ` · ${r.themes.join(', ')}` : ''}` : '—'} | ${r.closest ? `${r.closest.name} (${pct(r.closest.share)})` : '—'} |`);
    for (const issue of r.issues) console.log(`|  |  ↳ ${issue} |  |  |  |`);
  }
  const ready = rows.filter(r => r.status === 'ready');
  console.log(`\n${ready.length} ready, ${rows.filter(r => r.status === 'not picked').length} legal but not picked (no label), ${rows.filter(r => r.status === 'duplicate').length} duplicates, ${rows.filter(r => r.status === 'not legal').length} not legal, ${rows.filter(r => r.status === 'imported before').length} imported before.`);
  if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(rows.map(({ draft, ...r }) => r), null, 1));
  if (!write) { console.log('Dry run: nothing written (add --write).'); return; }

  const unlabeled = ready.filter(r => !r.archetype);
  if (unlabeled.length) throw new Error(`Give these an archetype first: ${unlabeled.map(r => r.file).join(', ')}`);
  fs.mkdirSync(path.join(path.dirname(dbFile), 'backups'), { recursive: true });
  const backup = path.join(path.dirname(dbFile), 'backups', `steve-before-xmage-decks-${new Date().toISOString().replace(/[:.]/gu, '-')}.db`);
  db.exec(`VACUUM INTO '${backup.replace(/'/gu, "''")}'`);
  console.log(`Copied the database to ${backup}`);
  const insert = db.prepare('INSERT INTO workshop_decks VALUES (?, 0, ?, ?)');
  for (const r of ready) {
    const now = new Date().toISOString();
    const deck = {
      id: randomUUID(), draft: r.draft, turns: [], undo: null,
      versions: [{ version: 1, saved_at: now, draft: r.draft, analysis: analyzeDeck(r.draft, catalog) }],
      labels: { archetype: r.archetype, themes: r.themes },
      source: { kind: 'xmage_sample', file: r.file, folder: r.folder, strategy: r.archetype, imported_at: now, draft: structuredClone(r.draft) },
    };
    insert.run(deck.id, JSON.stringify(deck), now);
  }
  console.log(`Imported ${ready.length} decks.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
