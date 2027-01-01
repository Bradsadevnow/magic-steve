// Build data/cards/catalog.json from Scryfall's Oracle Cards and Tagger files, marking what XMage can play (2026-12-13).
//
//   node scripts/build-catalog.mjs                     download both files (about 32 MB compressed) and build
//   node scripts/build-catalog.mjs --cards f.jsonl.gz --tags t.jsonl.gz   build from files you already have
//   node scripts/build-catalog.mjs --marks             only mark again what XMage can play, in the file you have
//   node scripts/build-catalog.mjs --out other.json    write somewhere else (tests, previews)
//
// XMage's card names come from its set sources (mage-bench/Mage.Sets); MAGIC_LAUNCHERS points at the folder holding
// mage-bench, as it does for decks. The data is Scryfall's; the JSON stays in data/ and out of Git.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { catalogFile, playable, slimCard, tagIndex } from '../server/magic/catalog.mjs';
import { LAUNCHERS_DIR } from '../server/magic/decks.mjs';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
// Scryfall asks every client for a User-Agent and Accept header.
const HEADERS = { 'User-Agent': 'MagicSteve/1.0', Accept: 'application/json;q=0.9,*/*;q=0.8' };

async function bulkLink(type) {
  const res = await fetch('https://api.scryfall.com/bulk-data', { headers: HEADERS });
  if (!res.ok) throw new Error(`Scryfall bulk-data answered ${res.status}`);
  const entry = (await res.json()).data.find(b => b.type === type);
  if (!entry) throw new Error(`Scryfall has no ${type} file`);
  return { url: entry.jsonl_download_uri ?? entry.download_uri, updated: entry.updated_at };
}

async function readRows(file, type) {
  let buf;
  let updated = null;
  if (file) buf = fs.readFileSync(file);
  else {
    const link = await bulkLink(type);
    updated = link.updated;
    console.log(`Downloading ${link.url}`);
    const res = await fetch(link.url, { headers: HEADERS });
    if (!res.ok) throw new Error(`${link.url} answered ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  }
  const text = (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf).toString('utf8').trim();
  const rows = text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { rows, updated };
}

function xmageNames() {
  const dir = path.join(LAUNCHERS_DIR(), 'mage-bench', 'Mage.Sets', 'src', 'mage', 'sets');
  if (!fs.existsSync(dir)) { console.warn(`No XMage sets at ${dir}: cards won't be marked playable or not.`); return null; }
  const names = new Set();
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.java')) continue;
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/SetCardInfo\("([^"]+)"/gu)) names.add(m[1]);
  }
  return names;
}

if (args.includes('--marks')) {
  const file = catalogFile(), names = xmageNames(), data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!names) process.exit(1);
  const changed = data.cards.filter(c => c.xmage !== playable(names, c.name));
  for (const c of changed) c.xmage = !c.xmage;
  fs.writeFileSync(`${file}.new`, JSON.stringify({ ...data, xmage_names: names.size }));
  fs.renameSync(`${file}.new`, file);
  console.log(`${changed.length} cards marked again: ${changed.slice(0, 12).map(c => `${c.name} ${c.xmage ? '✓' : '✗'}`).join(', ')}`);
  process.exit(0);
}

const cards = await readRows(opt('--cards'), 'oracle_cards');
const tagRows = await readRows(opt('--tags'), 'oracle_tags');
const xmage = xmageNames();
const tags = tagIndex(tagRows.rows);
const slim = cards.rows.map(raw => slimCard(raw, { xmage, tags })).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
const out = opt('--out') || catalogFile();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ built_at: new Date().toISOString(), scryfall_updated: cards.updated, xmage_names: xmage?.size ?? null, cards: slim }));
const inXmage = slim.filter(c => c.xmage).length;
console.log(`${slim.length} cards (${inXmage} playable in XMage, ${slim.filter(c => c.commander).length} can be a commander) → ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
