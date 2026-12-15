// Has GPT rewrite Steve's decision prompt modules from the mistakes in a replay run (2026-12-15).
//
//   node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/rewrite-prompt.mjs \
//     --results <tune run>/results.jsonl --scenarios scenarios.json --out <folder>/candidate-1.json
//
// GPT sees the current modules and the "tune" scenarios with their answer key and the model's answers. It never sees
// a "held" scenario: results from one stop the tool, so the candidate can be scored on situations it never saw:
//   tools/replay-decisions.mjs --split held --prompt modular,<folder>/candidate-1.json
// The live prompt (server/magic/prompts/decision-modules.json) is never written; promoting a candidate is a copy by hand.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(ROOT, 'server', 'magic', 'prompts', 'decision-modules.json');
/** Modules GPT may rewrite. The rest come from other files or set the identity, and stay as they are. */
export const EDITABLE = ['core', 'execution_contract', 'knowledge_contract', 'mulligan', 'priority', 'declare_attackers',
  'declare_blockers', 'mana', 'target', 'boolean', 'amount', 'multi_amount'];
const TEXT_FIELDS = ['text', 'commanderText', 'standardText'];
const MAX_MODULE_CHARS = 1500;
const BASICS = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);

export function parseArgs(argv) {
  const out = { modules: LIVE };
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/u, '')] = argv[i + 1];
  return out;
}

/** Each scenario's answers in a replay run, joined to its answer key. Throws on a held-out scenario. */
export function collectCases(results, scenarios) {
  const byId = new Map(scenarios.map(sc => [sc.id, sc]));
  const cases = new Map();
  for (const r of results) {
    const sc = byId.get(r.scenario);
    if (!sc) continue;
    if (sc.split !== 'tune') throw new Error(`Scenario ${sc.id} is "${sc.split ?? 'unsplit'}"; only "tune" scenarios may be shown to the rewriter.`);
    if (r.score === 'unscored') continue;
    if (!cases.has(sc.id)) cases.set(sc.id, { id: sc.id, situation: sc.label, right_answers: sc.correct, why_right: sc.why, answers: [] });
    cases.get(sc.id).answers.push({ result: r.score, move: r.move ?? null, his_reason: r.why ?? r.error ?? null });
  }
  return [...cases.values()].map(c => ({ ...c, right: c.answers.filter(a => a.result === 'right').length, of: c.answers.length }));
}

/** The JSON keys a module's answer format names, like "choice" or "attackers". A rewrite must keep them all. */
const formatKeys = text => new Set([...String(text || '').matchAll(/\\?"([a-z_]+)\\?"\s*:/gu)].map(m => m[1]));

/** Checks GPT's edits; returns { library, problems, warnings }. Problems stop the tool, warnings are printed. */
export function applyEdits(live, edits, { cardNames = [] } = {}) {
  const library = structuredClone(live);
  const problems = [];
  const warnings = [];
  for (const [id, fields] of Object.entries(edits || {})) {
    if (!EDITABLE.includes(id) || !library.modules[id]) { problems.push(`${id}: not an editable module`); continue; }
    const mod = library.modules[id];
    for (const [field, value] of Object.entries(fields || {})) {
      if (!TEXT_FIELDS.includes(field)) { problems.push(`${id}.${field}: only ${TEXT_FIELDS.join(', ')} can change`); continue; }
      if (typeof value !== 'string' || !value.trim()) { problems.push(`${id}.${field}: empty`); continue; }
      if (value.length > MAX_MODULE_CHARS) problems.push(`${id}.${field}: ${value.length} characters (most ${MAX_MODULE_CHARS})`);
      const old = mod[field] ?? (field === 'text' ? '' : mod.text ?? '');
      const lost = [...formatKeys(old)].filter(k => !formatKeys(value).has(k));
      if (lost.length) problems.push(`${id}.${field}: drops the answer key(s) ${lost.join(', ')}`);
      const lower = value.toLowerCase();
      const named = cardNames.filter(n => !BASICS.has(n) && lower.includes(n) && !String(old).toLowerCase().includes(n));
      if (named.length) warnings.push(`${id}.${field}: names card(s) ${named.join(', ')}; the prompt should teach principles, not cards`);
      mod[field] = value.trim();
    }
  }
  return { library, problems, warnings };
}

function rewriteRequest(live, cases) {
  const modules = Object.fromEntries(EDITABLE.filter(id => live.modules[id]).map(id => [id, Object.fromEntries(
    Object.entries(live.modules[id]).filter(([k]) => TEXT_FIELDS.includes(k) || k === 'description'))]));
  const system = `You improve the system prompt of an AI that plays Commander (Magic: The Gathering, 40 life, 100-card singleton) through a game engine. The prompt is a set of modules: "core" is always shown; a situation module (mulligan, priority, declare_attackers, ...) is added for its kind of decision. Commander games use "commanderText" where a module has one.

You get the modules you may edit and a set of recorded decisions from real games: the situation, the right answer and why, and what the AI answered several times with its reasons.

Rewrite the modules so the AI makes better decisions in situations LIKE these. The new prompt is scored on different decisions it has not seen, so:
- Teach general principles and checks (land counts in opening hands, using available mana, what a card's text actually does, when attacking or blocking helps). Never name specific cards or give answers to these exact situations.
- Keep every answer format exactly: the same JSON keys, ids and quoting rules. Change wording, not the contract.
- Stay short: each module text at most ${MAX_MODULE_CHARS} characters, written plainly. A longer prompt is not better.
- Change only modules that need it.

Reply with ONE JSON object: {"modules": {"<module id>": {"<text|commanderText|standardText>": "<new text>"}}, "changes": ["<one line per change and the mistake it targets>"]}`;
  const user = JSON.stringify({ modules, decisions: cases }, null, 1);
  return { system, user };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.results || !args.scenarios || !args.out) throw new Error('Give --results <results.jsonl> --scenarios <file> --out <candidate.json>.');
  const results = fs.readFileSync(args.results, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const scenarios = JSON.parse(fs.readFileSync(args.scenarios, 'utf8')).scenarios;
  const cases = collectCases(results, scenarios);
  const live = JSON.parse(fs.readFileSync(args.modules, 'utf8'));
  console.log(`${cases.length} tune scenario(s); ${cases.filter(c => c.right < c.of).length} with mistakes.`);

  const { getOpenAiConfig, callOpenAiChat } = await import('../server/llm.mjs');
  const cfg = getOpenAiConfig();
  if (!cfg) throw new Error('No OpenAI key: the rewrite runs on GPT.');
  const { system, user } = rewriteRequest(live, cases);
  const res = await callOpenAiChat({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    maxTokens: 8000, timeoutMs: 300000, enableThinking: true, json: true }, cfg);
  const raw = String(res?.content ?? '');
  let reply;
  try { reply = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { throw new Error(`GPT's reply isn't JSON:\n${raw.slice(0, 600)}`); }

  let cardNames = [];
  try {
    const { loadCatalog } = await import('../server/magic/catalog.mjs');
    cardNames = [...(loadCatalog()?.byName?.keys() ?? [])].filter(n => /[ ,]/u.test(n));   // one-word names are plain words (Delay, Rally)
  } catch { /* no catalog: skip the card-name check */ }
  const { library, problems, warnings } = applyEdits(live, reply.modules, { cardNames });
  for (const w of warnings) console.log(`warning: ${w}`);
  if (problems.length) throw new Error(`The rewrite breaks the prompt's rules:\n- ${problems.join('\n- ')}`);
  library.version = `${live.version}-gpt-${new Date().toISOString().slice(0, 10)}`;
  library.rewrite = { from: path.relative(ROOT, args.modules), results: args.results, model: cfg.chatModel,
    changes: reply.changes ?? [], tuned_on: cases.map(c => c.id) };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify(library, null, 2)}\n`);
  console.log(`Wrote ${args.out} (${Object.keys(reply.modules || {}).length} module(s) changed):`);
  for (const c of reply.changes ?? []) console.log(`- ${c}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
