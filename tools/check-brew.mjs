#!/usr/bin/env node
// Check a brewed Modern deck, and print its fingerprint so it can be locked without being shown (2026-12-30, Brad).
//
//   node tools/check-brew.mjs my-deck.txt [more.txt]
//
// A list is "4 Card Name" lines, a line saying "Sideboard", then 15 more. Lines starting with # are notes. It reads the card
// catalog only: nothing is saved, and the Workshop isn't opened. The fingerprint covers the cards, not the notes or the order.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cardByName, loadCatalog } from '../server/magic/catalog.mjs';
import { checkDraft } from '../server/magic/workshop.mjs';

export function readBrew(text, catalog) {
  const main = [], side = [];
  let target = main;
  for (const line of String(text).split(/\r?\n/u).map(l => l.trim())) {
    if (!line || line.startsWith('#')) continue;
    if (/^sideboard:?$/iu.test(line)) { target = side; continue; }
    const m = /^(\d+)x?\s+(.+)$/u.exec(line);
    if (!m) throw new Error(`Unreadable line: ${line}`);
    const name = cardByName(catalog, m[2])?.name ?? m[2];
    const same = target.find(c => c.name === name);
    if (same) same.count += Number(m[1]); else target.push({ count: Number(m[1]), name });
  }
  return { main, side };
}

export const fingerprint = ({ main, side }) => createHash('sha256').update([main, side]
  .map(cards => cards.map(c => `${c.count} ${c.name}`).sort().join('\n')).join('\nSideboard\n')).digest('hex').slice(0, 16);

export function checkBrew(brew, name, catalog) {
  const total = cards => cards.reduce((n, c) => n + c.count, 0);
  const { issues } = checkDraft({ name, format: 'modern', commander: '', cards: brew.main, sideboard: brew.side }, catalog);
  return [...issues, ...(total(brew.main) === 60 ? [] : [`${total(brew.main)} main, not 60`]), ...(total(brew.side) === 15 ? [] : [`${total(brew.side)} sideboard, not 15`])];
}

if (process.argv[1] && path.basename(process.argv[1]) === 'check-brew.mjs') {
  const catalog = loadCatalog();
  if (!catalog) throw new Error('Build the card catalog first: node scripts/build-catalog.mjs');
  if (process.argv.length < 3) throw new Error('Usage: node tools/check-brew.mjs my-deck.txt [more.txt]');
  for (const file of process.argv.slice(2)) {
    const name = path.basename(file).replace(/\.\w+$/u, '');
    const brew = readBrew(fs.readFileSync(file, 'utf8'), catalog);
    const problems = checkBrew(brew, name, catalog);
    console.log(problems.length ? `FAIL ${name}\n${problems.map(p => `     ${p}`).join('\n')}` : `ok   ${name}   fingerprint ${fingerprint(brew)}`);
    if (problems.length) process.exitCode = 1;
  }
}
