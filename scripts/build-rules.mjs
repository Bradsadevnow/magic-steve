// Build data/rules/rules.json from Wizards' Comprehensive Rules (2026-12-13).
//
//   node scripts/build-rules.mjs                 find the current text file on Wizards' rules page and build
//   node scripts/build-rules.mjs --from rules.txt build from a file you already have
//   node scripts/build-rules.mjs --out other.json write somewhere else (tests, previews)
//
// The text is Wizards'; the JSON stays in data/ and out of Git.
import fs from 'node:fs';
import path from 'node:path';
import { RULES_PAGE, parseRules, rulesFile } from '../server/magic/rules.mjs';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const HEADERS = { 'User-Agent': 'MagicSteve/1.0', Accept: 'text/html,text/plain' };

async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

let source = opt('--from');
let raw;
if (source) {
  raw = fs.readFileSync(source, 'utf8');
} else {
  const page = await fetchText(RULES_PAGE);
  const link = page.match(/https:\/\/media\.wizards\.com\/[^"'<>\n]+?\.txt/u)?.[0];
  if (!link) throw new Error(`No rules text link on ${RULES_PAGE}; download it by hand and use --from.`);
  source = link.replaceAll(' ', '%20');
  console.log(`Downloading ${source}`);
  raw = await fetchText(source);
}
const data = parseRules(raw);
if (Object.keys(data.rules).length < 1000) throw new Error(`Only ${Object.keys(data.rules).length} rules parsed; the format may have changed.`);
const out = opt('--out') || rulesFile();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ built_at: new Date().toISOString(), source, ...data }));
console.log(`Rules effective ${data.effective}: ${Object.keys(data.rules).length} rules, ${Object.keys(data.glossary).length} glossary terms, ${Object.keys(data.keywords).length} keywords → ${out}`);
