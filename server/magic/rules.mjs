// The Comprehensive Rules as JSON (2026-12-13): every numbered rule with its parent, the glossary, and an index from
// each keyword ability (702.x) and keyword action (701.x) to its rule. Lookups are exact, by keyword or number, so the
// keywords on his cards pull exactly the rules he needs; no semantic search. Built by scripts/build-rules.mjs from
// Wizards' text file into data/rules/rules.json (kept out of Git).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const rulesFile = () => process.env.STEVE_RULES_FILE?.trim() || path.join(ROOT, 'data', 'rules', 'rules.json');
export const RULES_PAGE = 'https://magic.wizards.com/en/rules';

const RULE_LINE = /^(\d{3}(?:\.\d+[a-z]?)?)\.?\s+(.+)$/u;
const SECTION_LINE = /^(\d)\. (.+)$/u;

// Keyword actions too ordinary to explain at the table: every player knows "destroy" and "tap".
const PLAIN_ACTIONS = new Set(['activate', 'attach', 'cast', 'counter', 'create', 'destroy', 'discard', 'double', 'exchange', 'exile',
  'play', 'regenerate', 'reveal', 'sacrifice', 'search', 'shuffle', 'tap and untap', 'triple']);

function parentOf(id) {
  if (/^\d{3}\.\d+[a-z]$/u.test(id)) return id.replace(/[a-z]$/u, '');
  if (/^\d{3}\.\d+$/u.test(id)) return id.split('.')[0];
  return null;
}

/** Wizards' text file → { effective, rules: { id: { text, title?, parent, children, examples } }, glossary, keywords }. */
export function parseRules(raw) {
  const lines = String(raw).replace(/^﻿/u, '').split(/\r?\n/u);
  const effective = lines.slice(0, 12).join(' ').match(/effective as of ([A-Z][a-z]+ \d{1,2}, \d{4})/u)?.[1] ?? null;
  // The contents list repeats the section and glossary headings; the rules proper start at the second "1. Game Concepts".
  const starts = lines.map((l, i) => (l.trim() === '1. Game Concepts' ? i : -1)).filter(i => i >= 0);
  const glossaries = lines.map((l, i) => (l.trim() === 'Glossary' ? i : -1)).filter(i => i >= 0);
  const credits = lines.map((l, i) => (l.trim() === 'Credits' ? i : -1)).filter(i => i >= 0);
  const bodyStart = starts[1] ?? starts[0] ?? 0;
  const glossaryStart = glossaries.at(-1) ?? lines.length;
  const glossaryEnd = credits.at(-1) ?? lines.length;

  const rules = {};
  const sections = {};
  let last = null;
  for (const line of lines.slice(bodyStart, glossaryStart)) {
    const text = line.trim();
    if (!text) continue;
    const section = SECTION_LINE.exec(text);
    if (section && !RULE_LINE.test(text)) { sections[section[1]] = section[2]; last = null; continue; }
    if (text.startsWith('Example:') && last) { rules[last].examples.push(text.slice(8).trim()); continue; }
    const m = RULE_LINE.exec(text);
    if (!m) { if (last) rules[last].text += ` ${text}`; continue; }
    const [, id, body] = m;
    // "702.6. Equip" is a title; "702.6a Equip is…" is a rule.
    const isTitle = /^\d{3}(?:\.\d+)?$/u.test(id) && body.length < 70 && !/[.:]$/u.test(body);
    rules[id] = { id, ...(isTitle ? { title: body } : {}), text: isTitle ? '' : body, parent: parentOf(id), children: [], examples: [] };
    last = id;
  }
  for (const r of Object.values(rules)) if (r.parent && rules[r.parent]) rules[r.parent].children.push(r.id);

  const glossary = {};
  let term = null;
  for (const line of lines.slice(glossaryStart + 1, glossaryEnd)) {
    const text = line.trim();
    if (!text) { term = null; continue; }
    if (term == null) { term = text; glossary[term] = ''; continue; }
    glossary[term] = glossary[term] ? `${glossary[term]} ${text}` : text;
  }

  const keywords = {};
  for (const r of Object.values(rules)) {
    if (!r.title || !/^70[12]\.\d+$/u.test(r.id) || r.id === '701.1' || r.id === '702.1') continue;
    keywords[r.title.toLowerCase()] = { name: r.title, id: r.id, kind: r.id.startsWith('702') ? 'ability' : 'action' };
  }
  return { effective, sections, rules, glossary, keywords };
}

let cache = null;
/** The built rules, or null when scripts/build-rules.mjs hasn't been run. */
export function loadRules(file = rulesFile()) {
  if (cache?.file === file) return cache.data;
  if (!fs.existsSync(file)) return null;
  cache = { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  return cache.data;
}
export function clearRulesCache() { cache = null; }

/** A rule and its sub-rules as plain lines ("702.6a Equip is …"), up to `limit` lines. */
export function ruleText(data, id, { limit = 8, examples = false } = {}) {
  const r = data?.rules?.[id];
  if (!r) return [];
  const out = [];
  const walk = (node) => {
    if (out.length >= limit) return;
    if (node.text) out.push(`${node.id} ${node.text}`);
    if (examples) for (const e of node.examples) if (out.length < limit) out.push(`  Example: ${e}`);
    for (const c of node.children) walk(data.rules[c]);
  };
  walk(r);
  return out;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The keywords named in some card text: keyword abilities always, keyword actions unless they are plain verbs. */
export function keywordsIn(data, texts) {
  if (!data) return [];
  const hay = ` ${[].concat(texts).filter(Boolean).join(' \n ').toLowerCase()} `;
  const found = [];
  for (const [key, k] of Object.entries(data.keywords)) {
    if (k.kind === 'action' && PLAIN_ACTIONS.has(key)) continue;
    if (new RegExp(`(^|[^a-z])${escape(key)}([^a-z]|$)`, 'u').test(hay)) found.push(k);
  }
  return found.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Look up a rule number, a keyword, or a glossary term. Returns { title, id?, lines } or null. */
export function lookupRule(data, query, { limit = 10 } = {}) {
  if (!data) return null;
  const q = String(query || '').trim().replace(/^rule\s+/iu, '').replace(/\.$/u, '');
  if (!q) return null;
  if (data.rules[q]) {
    const r = data.rules[q];
    return { title: r.title ? `${r.id} ${r.title}` : r.id, id: r.id, lines: ruleText(data, r.id, { limit, examples: true }) };
  }
  const key = q.toLowerCase();
  const kw = data.keywords[key];
  if (kw) return { title: `${kw.id} ${kw.name}`, id: kw.id, lines: ruleText(data, kw.id, { limit, examples: true }) };
  const term = Object.keys(data.glossary).find(t => t.toLowerCase() === key)
    ?? Object.keys(data.glossary).find(t => t.toLowerCase().startsWith(key));
  if (term) return { title: term, lines: [data.glossary[term]] };
  return null;
}

// Glossary entries pulled in by a phrase in the card text (or, for "Target", by the decision itself).
const PHRASE_TERMS = [['any target', 'Any Target']];
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Every card text Steve can see at this decision: the board, his hand, the stack and the choices. */
export function decisionTexts(p) {
  const out = [];
  const card = c => { if (!c) return; out.push(c.name || '', ...[].concat(c.rules || []), c.type || c.type_line || ''); };
  for (const pl of p?.board || []) for (const c of [...(pl.battlefield || []), ...(pl.hand || [])]) card(c);
  for (const s of p?.stack || []) card(s);
  for (const ch of p?.choices || []) { if (typeof ch === 'string') out.push(ch); else { out.push(ch.label || ch.text || ''); card(ch.card); } }
  return out.filter(Boolean);
}

/**
 * A decision's texts without the hand cards it can't act with (environment 80, Brad, 2026-12-23): the battlefield,
 * the stack, and the legal choices, with a hand card only when it is one of the choices. In the Jund gauntlet the
 * RULES block was 14% of every decision prompt, mostly keywords of hand cards he couldn't cast yet (Retrace from a
 * Wrenn and Six with no RG). The planner still sees the whole hand's keywords.
 */
export function actionTexts(p) {
  const chosen = new Set((p?.choices || []).map(ch => (typeof ch === 'string' ? null : ch.id)).filter(Boolean).map(String));
  const out = [];
  const card = c => { if (!c) return; out.push(c.name || '', ...[].concat(c.rules || []), c.type || c.type_line || ''); };
  for (const pl of p?.board || []) {
    for (const c of pl.battlefield || []) card(c);
    for (const c of pl.hand || []) if (chosen.has(String(c.id))) card(c);
  }
  for (const s of p?.stack || []) card(s);
  for (const ch of p?.choices || []) { if (typeof ch === 'string') out.push(ch); else { out.push(ch.label || ch.text || ''); card(ch.card); } }
  return out.filter(Boolean);
}

/**
 * The RULES block for one decision (2026-12-13, D-023): the definition of each keyword on the cards in view (its
 * first sub-rule), plus Target/Any Target when they apply. Exact lookups only. Returns { text, ids } or null.
 */
export function rulesBlock(data, p, { maxKeywords = 8, maxChars = 1800, scope = 'all' } = {}) {
  if (!data) return null;
  const texts = scope === 'action' ? actionTexts(p) : decisionTexts(p);
  const lines = [];
  const ids = [];
  for (const k of keywordsIn(data, texts).slice(0, maxKeywords)) {
    const subs = (data.rules[k.id]?.children || []).map(c => data.rules[c]).filter(r => r?.text);
    if (!subs.length) continue;
    // "Flying is an evasion ability." says little on its own; the next sub-rule says what it does.
    const used = subs[0].text.length < 120 && subs[1] ? [subs[0], subs[1]] : [subs[0]];
    lines.push(`${k.name} (${used.map(r => r.id).join(', ')}): ${clip(used.map(r => r.text).join(' '), 360)}`);
    ids.push(k.id);
  }
  const hay = texts.join(' ').toLowerCase();
  const asked = String(p?.message || '').toLowerCase();
  const terms = PHRASE_TERMS.filter(([phrase]) => hay.includes(phrase)).map(([, term]) => term);
  if (/\btarget/u.test(asked)) terms.unshift('Target');
  for (const term of terms) {
    if (!data.glossary[term]) continue;
    lines.push(`${term} (glossary): ${clip(data.glossary[term], 320)}`);
    ids.push(`glossary:${term}`);
  }
  if (!lines.length) return null;
  let text = '';
  for (const l of lines) { if ((text + l).length > maxChars) break; text += `${text ? '\n' : ''}${l}`; }
  return { text, ids };
}
