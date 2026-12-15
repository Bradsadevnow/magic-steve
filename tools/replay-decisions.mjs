#!/usr/bin/env node
// Replays recorded Commander decisions under chosen conditions (2026-12-15, the Elven Empire baseline plan).
//
// XMage can't be seeded, so two full games never meet the same moment. A recorded decision keeps the visible board,
// the ordered legal choices and the prompt Steve saw; this asks the model that same question again under each
// condition and scores the answers against an answer key written before the run.
//
// Conditions: deck memory (empty, the revision the game pinned, a revision number, or latest) × recall (situated,
// semantic) × prompt (modular, monolithic). With empty memory there is nothing to recall, so recall is not varied.
//
// Steve's mind is never touched: the tool backs up data/steve.db into the output folder, points the server code at
// that copy (STEVE_DB_FILE), and deletes it when done. Game records, lessons and scores are only read.
//
//   node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs \
//     --scenarios scenarios.json --out ../magic-steve-experiments/elven-empire-env9/replay-1 \
//     [--memory empty,recorded] [--recall situated,semantic] [--prompt modular,monolithic] [--repeats 1]
//   ... or, without an answer key: --game <game id> --decisions 12,29,40
//   --model <name> asks another model Unsloth serves (Studio's "Switch model by request" must be on for one that isn't
//   loaded); --brain openai asks the configured OpenAI model instead (--model overrides it).
//   The decision part of each prompt is drawn again by today's renderer; --as-recorded keeps the text the game showed.
//   --prompt also takes a path to a module library .json (a candidate from tools/rewrite-prompt.mjs) as a condition.
//   --split tune|held keeps only scenarios with that "split", so a prompt tuned on one half is scored on the other.
//   --memories 1,4 compares how many recalled memories a decision shows (default: the game's own cap). Recent turns
//   and domain knowledge come from the recording, so their caps can't be varied here.
//
// A scenarios file: {"scenarios":[{"id":"s01","game":"<game id>","n":29,"label":"Roots of Wisdom pick",
//   "correct":[{"choice":"p48"}],"why":"Marwyn ramps toward Lathril","relevant_memories":[57]}]}
// "correct" lists the acceptable moves; each is matched against the move's arguments (attackers and blockers as
// unordered sets). "relevant_memories", when given, says which recalled memories count as the right lesson.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECTION = /^=== (.+?) ===$/u;

export function parseArgs(argv) {
  const out = { memory: ['empty', 'recorded'], recall: ['situated', 'semantic'], prompt: ['modular', 'monolithic'], repeats: 1 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/u, '');
    const value = argv[i + 1];
    if (key === 'dry-run') { out.dryRun = true; continue; }
    if (key === 'as-recorded') { out.asRecorded = true; continue; }
    i++;
    if (['memory', 'recall', 'prompt', 'decisions'].includes(key)) out[key] = String(value).split(',').map(s => s.trim()).filter(Boolean);
    else if (key === 'memories') out.memories = String(value).split(',').map(Number).filter(Number.isInteger);
    else if (key === 'repeats') out.repeats = Math.max(1, Number(value) || 1);
    else out[key] = value;
  }
  return out;
}

/** Splits a recorded prompt into its === sections, in order. Text before the first header is kept as a section too. */
export function splitSections(prompt) {
  const sections = [];
  for (const line of String(prompt || '').split('\n')) {
    const m = SECTION.exec(line);
    if (m) sections.push({ name: m[1], lines: [line] });
    else if (sections.length) sections.at(-1).lines.push(line);
    else sections.push({ name: '', lines: [line] });
  }
  return sections;
}

/**
 * The recorded prompt with its recall swapped: the old RECALLED LESSONS and any COACHING are taken out (coaching was
 * Brad's help in that game, not a condition), and new lessons go where the game puts them: after DOMAIN KNOWLEDGE,
 * before IN PROGRESS, RULES and the decision itself.
 */
export function rebuildPrompt(recorded, lessons = '') {
  const kept = splitSections(recorded).filter(s => s.name !== 'RECALLED LESSONS' && s.name !== 'COACHING');
  const text = s => s.lines.join('\n').replace(/\n+$/u, '');
  if (lessons) {
    const at = kept.findIndex(s => ['IN PROGRESS', 'RULES', 'DECISION'].includes(s.name));
    kept.splice(at < 0 ? kept.length : at, 0, { name: 'RECALLED LESSONS', lines: [`=== RECALLED LESSONS ===\n${lessons}`] });
  }
  return kept.map(text).join('\n\n');
}

/**
 * The recorded prompt with its decision part (=== DECISION === onward) drawn again by today's renderer, so a replay
 * sees renderer fixes. The recorded recent turns are reused, with the line breaks that env 9 and earlier lost put back.
 */
export function rerenderDecision(recorded, p, renderDecision) {
  const sections = splitSections(recorded);
  const at = sections.findIndex(s => s.name === 'DECISION');
  if (at < 0) return recorded;
  const recentSection = sections.find(s => s.name === 'RECENT TURNS');
  const recent = (recentSection?.lines.slice(1) || []).filter(l => !/^\(Here each player/u.test(l)).join('\n')
    .replace(/([^\n])(Turn \d+ \()/gu, '$1\n$2').trim()
    .split('\n').filter((line, i, all) => !/^Turn \d+ \(/u.test(line) || line !== all.slice(0, i).findLast(l => /^Turn \d+ \(/u.test(l)))
    .join('\n');
  const before = sections.slice(0, at).map(s => s.lines.join('\n').replace(/\n+$/u, '')).join('\n\n');
  return `${before ? `${before}\n\n` : ''}${renderDecision(p, { recent })}`;
}

/** The decision as the game loop had it, from a recorded row. */
export function pendingFromRow(row) {
  const v = row.visible_state || {};
  return {
    action_pending: true, context: row.context, action_type: row.action_type, message: row.message,
    response_type: row.response_type, required: row.required, can_cancel: row.can_cancel, choices: row.choices || [],
    board: v.board ?? [], stack: v.stack ?? [], combat: v.combat ?? null,
    incoming_attackers: v.incoming_attackers ?? row.incoming_attackers ?? [], min: v.min ?? null, max: v.max ?? null,
    ...(row.items ? { items: row.items, total_min: row.total_min, total_max: row.total_max } : {}),
  };
}

/** Goals and plans as recall's situated context reads them, from the GOALS & PLANS section's "kindN: text" lines. */
export function ledgerFromPrompt(prompt) {
  const goals = splitSections(prompt).find(s => s.name === 'GOALS & PLANS');
  const entries = [];
  for (const line of goals?.lines.slice(1) || []) {
    const m = /^\s*(goal|strategy|objective|plan|task|policy)\d+\b[^:]*:\s*(.+)$/iu.exec(line);
    if (m) entries.push({ kind: m[1].toLowerCase(), status: 'active', versions: [{ text: m[2].trim() }] });
  }
  return { entries };
}

const sameSet = (a, b) => {
  const norm = v => String(v ?? '').split(',').map(s => s.trim()).filter(Boolean).sort().join(',');
  return norm(a) === norm(b);
};

/** right / wrong against the answer key, or unscored without one. */
export function scoreMove(move, correct) {
  if (!Array.isArray(correct) || !correct.length) return 'unscored';
  if (!move) return 'wrong';
  const hit = correct.some(key => Object.entries(key).every(([k, want]) => {
    if (k === 'verb') return move.verb === want;
    const got = move.args?.[k];
    return ['attackers', 'blockers'].includes(k) ? sameSet(got, want) : String(got) === String(want);
  }));
  return hit ? 'right' : 'wrong';
}

/** The roadmap's replay table: was a relevant memory recalled, and was the move right. */
export function quadrant(relevant, score) {
  if (score === 'unscored' || relevant == null) return null;
  if (relevant) return score === 'right' ? 'transfer candidate' : 'reasoning or memory quality';
  return score === 'right' ? 'succeeded independently' : 'acquisition or retrieval';
}

export function conditionsFor({ memory, recall, prompt, memories }) {
  const out = [];
  for (const mem of memory) {
    for (const alg of mem === 'empty' ? ['-'] : recall) {
      // How many recalled memories a decision shows: the game's own cap unless --memories lists counts to compare.
      for (const shown of mem === 'empty' || !memories?.length ? [null] : memories) {
        for (const pm of prompt) out.push({ memory: mem, recall: alg, prompt: pm, ...(shown != null && { shown }) });
      }
    }
  }
  return out;
}

function readGame(gamesDir, id) {
  const dir = path.join(gamesDir, id);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const rows = fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { meta, rows };
}

/** Runs every scenario under every condition. Dependencies are passed in so the test can use a mock model. */
const libraries = new Map();
/** A module library given as a --prompt condition (a path to a .json like prompts/decision-modules.json). */
function libraryFrom(file) {
  if (!libraries.has(file)) libraries.set(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  return libraries.get(file);
}

export async function replay({ scenarios, conditions, repeats = 1, gamesDir, callModel, recall, deckCards, recallDefaults = () => ({}), rerender = true, log = () => {} }) {
  const decide = await import('../server/magic/decide.mjs');
  const play = await import('../server/magic/play.mjs');
  const results = [];
  const games = new Map();
  for (const sc of scenarios) {
    if (!games.has(sc.game)) games.set(sc.game, readGame(gamesDir, sc.game));
    const { meta, rows } = games.get(sc.game);
    const row = rows.find(r => r.n === Number(sc.n));
    if (!row?.prompt) { results.push({ scenario: sc.id, error: `decision ${sc.n} of ${sc.game} has no recorded prompt` }); continue; }
    const p = pendingFromRow(row);
    const mode = meta.mode || 'knowledge';
    const knowledgeOn = decide.KNOWLEDGE_MODES.has(mode);
    const ledger = ledgerFromPrompt(row.prompt);
    const deck = meta.workshop || {};
    const recalls = new Map();   // one search per memory × recall style, so both prompt styles see the same lessons
    for (const c of conditions) {
      let lessons = '';
      let recalled = [];
      let recallInfo = null;
      if (c.memory !== 'empty' && decide.MEMORY_MODES.has(mode)) {
        const pinnedRevision = c.memory === 'recorded' ? (deck.deck_memory?.revision ?? 0)
          : c.memory === 'latest' ? null : Number(c.memory);
        const situated = play.buildSituatedContext(p, { ledger, kind: 'decision', stateRevision: row.prompt_revision ?? row.state_revision ?? null });
        const key = `${c.memory}|${c.recall}`;
        if (!recalls.has(key)) {
          recalls.set(key, await recall(play.decisionQuery(p), {
            situated, deckId: deck.deck_id, memoryBranch: deck.deck_memory?.branch || 'main', pinnedRevision,
            currentDeckCards: deckCards(deck), recallConfig: { ...(meta.recall_config || recallDefaults()), algorithm: c.recall },
          }));
        }
        const found = recalls.get(key);
        const shown = c.shown ?? play.contextFor(meta.recall_config?.context, knowledgeOn).decisionMemories;
        const memories = play.recalledToShow(found, shown);
        lessons = decide.renderRecall(memories);
        recalled = memories.map(m => m.id);
        recallInfo = { weights_from: meta.recall_config ? 'game' : 'current settings', pinned_revision: found?.revision ?? pinnedRevision, algorithm: found?.algorithm ?? c.recall, candidates: found?.candidates ?? 0 };
      }
      const user = rebuildPrompt(rerender ? rerenderDecision(row.prompt, p, decide.renderDecision) : row.prompt, lessons);
      const candidate = /\.json$/iu.test(c.prompt) ? libraryFrom(c.prompt) : null;
      const assembled = decide.assembleDecisionSystemPrompt(p, {
        mode, commander: Boolean(meta.workshop), planningOn: decide.PLANNING_MODES.has(mode),
        hasMemories: Boolean(lessons), hasKnowledge: /^=== DOMAIN KNOWLEDGE ===$/mu.test(user),
        promptMode: candidate ? 'modular' : c.prompt, library: candidate,
      });
      for (let r = 1; r <= repeats; r++) {
        const out = { scenario: sc.id, label: sc.label ?? null, game: sc.game, n: row.n, repeat: r, ...c, recall_info: recallInfo, recalled };
        const t0 = Date.now();
        try {
          const res = await callModel({ messages: [{ role: 'system', content: assembled.system }, { role: 'user', content: user }],
            temperature: meta.temperature ?? 0.2, maxTokens: Math.max(Number(meta.max_tokens) || 0, 4096) });
          out.raw = res?.content ?? '';
          out.prompt_tokens = res?.usage?.prompt_tokens ?? null;
          out.estimated_prompt_tokens = assembled.meta?.estimated_system_tokens + Math.ceil(user.length / 4);
          const parsed = decide.parseReply(out.raw);
          if (!parsed.ok) out.result = 'unparseable';
          else {
            const v = decide.validateReply(parsed.reply, p);
            out.result = v.ok ? 'legal' : 'illegal';
            if (v.ok) { out.move = { verb: v.verb, args: v.args }; out.why = v.why; } else out.error = v.error;
          }
        } catch (e) {
          out.result = 'model_error';
          out.error = e.message;
        }
        out.ms = Date.now() - t0;
        out.score = out.result === 'model_error' ? 'unscored' : scoreMove(out.move, sc.correct);
        const relevant = Array.isArray(sc.relevant_memories)
          ? (c.memory === 'empty' ? false : recalled.some(id => sc.relevant_memories.map(Number).includes(Number(id)))) : null;
        out.relevant_recalled = relevant;
        out.quadrant = quadrant(relevant, out.score);
        out.recorded_choice = row.attempts?.find(a => a.move)?.move ?? null;
        out.system_modules = assembled.meta?.selected_modules ?? null;
        out.user_prompt = user;
        results.push(out);
        log(`${sc.id} ${c.memory}/${c.recall}/${c.prompt} #${r}: ${out.result}${out.move ? ' ' + JSON.stringify(out.move.args) : ''} → ${out.score}`);
      }
    }
  }
  return results;
}

/** One line per condition: right, wrong, illegal or unreadable, prompt size, and the replay table's counts. */
export function summarize(results) {
  const by = new Map();
  for (const r of results.filter(x => !x.error || x.result)) {
    const key = `${r.memory}${r.shown != null ? ` ×${r.shown}` : ''} · ${r.recall} · ${/\.json$/iu.test(r.prompt) ? path.basename(r.prompt) : r.prompt}`;
    const s = by.get(key) || { asked: 0, right: 0, wrong: 0, unscored: 0, legal: 0, tokens: [], quadrants: {} };
    s.asked++;
    s[r.score]++;
    if (r.result === 'legal') s.legal++;
    const t = r.prompt_tokens ?? r.estimated_prompt_tokens;
    if (Number.isFinite(t)) s.tokens.push(t);
    if (r.quadrant) s.quadrants[r.quadrant] = (s.quadrants[r.quadrant] || 0) + 1;
    by.set(key, s);
  }
  const lines = ['| Memory · recall · prompt | Asked | Right | Wrong | Unscored | Legal first try | Avg prompt tokens | Replay table |',
    '|---|---:|---:|---:|---:|---:|---:|---|'];
  for (const [key, s] of by) {
    const avg = s.tokens.length ? Math.round(s.tokens.reduce((a, b) => a + b, 0) / s.tokens.length) : '–';
    const q = Object.entries(s.quadrants).map(([k, v]) => `${k}: ${v}`).join('; ') || '–';
    lines.push(`| ${key} | ${s.asked} | ${s.right} | ${s.wrong} | ${s.unscored} | ${s.legal}/${s.asked} | ${avg} | ${q} |`);
  }
  const errors = results.filter(x => x.error && !x.result);
  if (errors.length) lines.push('', ...errors.map(e => `- ${e.scenario}: ${e.error}`));
  return lines.join('\n') + '\n';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) throw new Error('Give --out <folder> for the results.');
  const gamesDir = args.games || path.join(ROOT, 'data', 'magic', 'games');
  let scenarios;
  if (args.scenarios) {
    scenarios = JSON.parse(fs.readFileSync(args.scenarios, 'utf8')).scenarios;
    // --split tune|held: only the scenarios marked for tuning, or only the held-out ones that score the result.
    if (args.split) scenarios = scenarios.filter(sc => sc.split === args.split);
  }
  else if (args.game && args.decisions) scenarios = args.decisions.map(n => ({ id: `${args.game}#${n}`, game: args.game, n: Number(n) }));
  else throw new Error('Give --scenarios <file>, or --game <id> --decisions 1,2,3.');
  const conditions = conditionsFor(args);
  fs.mkdirSync(args.out, { recursive: true });
  console.log(`${scenarios.length} scenario(s) × ${conditions.length} condition(s) × ${args.repeats} = ${scenarios.length * conditions.length * args.repeats} model calls.`);
  if (args.dryRun) return;

  // A private copy of Steve's database; the real one is opened read-only, once, for the backup.
  const copy = path.resolve(args.out, `steve-copy-${process.pid}.db`);
  const real = new DatabaseSync(path.join(ROOT, 'data', 'steve.db'), { readOnly: true });
  await backup(real, copy);
  real.close();
  process.env.STEVE_DB_FILE = copy;
  const memory = await import('../server/memory.mjs');
  try {
    const db = memory.initMemoryStore();
    const { recallMagicMemory } = await import('../server/magic/magic-recall.mjs');
    const { callUnslothChat } = await import('../server/llm.mjs');
    const deckCards = deck => {
      const row = deck.id && db.prepare('SELECT data FROM workshop_decks WHERE id = ?').get(deck.id);
      if (!row) return null;
      const saved = JSON.parse(row.data);
      const list = deck.version === 'stock' ? saved.source?.draft
        : saved.versions?.find(v => String(v.version) === String(deck.version))?.draft ?? saved.draft;
      return list ? [list.commander, ...(list.cards || []).map(c => c.name)].filter(Boolean) : null;
    };
    const { getOpenAiConfig, callOpenAiChat } = await import('../server/llm.mjs');
    let callModel;
    let modelName;
    if (args.brain === 'openai') {
      const cfg = getOpenAiConfig();
      if (!cfg) throw new Error('Set STEVE_OPENAI_API_KEY in .env.local to replay on OpenAI.');
      const pinned = { ...cfg, chatModel: args.model || cfg.chatModel };
      modelName = `openai:${pinned.chatModel}`;
      callModel = ({ messages, maxTokens }) => callOpenAiChat({ messages, maxTokens, timeoutMs: 180000, enableThinking: false, json: true }, pinned);
    } else {
      const pinned = { ...memory.getLlmConfig(), ...(args.model ? { model: args.model } : {}) };
      modelName = pinned.model || 'loaded local model';
      callModel = ({ messages, temperature, maxTokens }) => callUnslothChat({ messages, temperature, maxTokens, enableThinking: false, timeoutMs: 300000 }, pinned);
    }
    console.log(`Model: ${modelName}`);
    const results = (await replay({ scenarios, conditions, repeats: args.repeats, gamesDir, callModel, recall: recallMagicMemory, deckCards, recallDefaults: memory.getMagicRecallConfig, rerender: !args.asRecorded, log: console.log }))
      .map(r => ({ model: modelName, ...r }));
    fs.writeFileSync(path.join(args.out, 'results.jsonl'), results.map(r => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(args.out, 'summary.md'), `# Decision replay\n\nModel: ${modelName}. ${new Date().toISOString()}\n\n${summarize(results)}`);
    console.log('\n' + summarize(results));
    console.log(`Results: ${path.join(args.out, 'results.jsonl')}`);
  } finally {
    memory.closeMemoryStore?.();
    for (const f of [copy, `${copy}-wal`, `${copy}-shm`]) fs.rmSync(f, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(process.env.REPLAY_DEBUG ? e.stack : e.message); process.exit(1); });
}
