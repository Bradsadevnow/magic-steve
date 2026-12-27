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
// The worker opens the source database read-only and runs inference against a disposable state directory.
// Game records, lessons and scores are read-only inputs.
//
//   node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs \
//     --scenarios scenarios.json --out ../magic-steve-experiments/elven-empire-env9/replay-1 \
//     [--memory empty,recorded] [--recall situated,semantic] [--prompt modular,monolithic] [--repeats 1]
//   ... or, without an answer key: --game <game id> --decisions 12,29,40
//   --reasoning-effort low|medium|high asks a local model with effort levels (gpt-oss) to reason that hard.
//   --thinking on|off and --max-tokens N override the recorded game's thinking and token cap on every call.
//   --model <name> asks another model Unsloth serves (Studio's "Switch model by request" must be on for one that isn't
//   loaded); --brain openai asks the configured OpenAI model instead (--model overrides it).
//   The decision part of each prompt is drawn again by today's renderer; --as-recorded keeps the text the game showed.
//   --prompt also takes a path to a module library .json (a candidate from tools/rewrite-prompt.mjs) as a condition.
//   A scenario may give "avoid" (moves that are wrong) instead of "correct", and a "kind" to report on; the thinking levels
//   use tools/thinking-scenarios.json. Results are also written one by one to partial.jsonl, so a stopped run keeps them.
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
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { experimentDirectory, validExperimentId } from '../server/magic/diagnostics.mjs';
import { fileURLToPath } from 'node:url';
import { observeCall } from '../server/magic/model-evidence.mjs';
import { backup, DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECTION = /^=== (.+?) ===$/u;
// The sections renderDecision writes; any other section in a recorded prompt was put in front of it by the game loop.
const RENDERED = ['DECISION', 'TABLE AT A GLANCE', 'PRESSURE', 'RECENT TURNS', 'BOARD', 'MANA AVAILABLE', 'YOUR COMMANDER', 'MULLIGAN',
  'OPENING HAND MANA', 'YOUR HAND', 'STACK & COMBAT', 'LEGAL CHOICES', 'AVAILABLE BLOCKERS'];

export function parseArgs(argv) {
  const out = { memory: ['empty', 'recorded'], recall: ['situated', 'semantic'], prompt: ['modular', 'monolithic'], repeats: 1 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/u, '');
    const value = argv[i + 1];
    if (key === 'recorded-decision') { out.recordedDecision = true; continue; }
    if (key === 'opening-matrix') { out.openingMatrix = true; continue; }
    if (key === 'dry-run') { out.dryRun = true; continue; }
    if (key === 'as-recorded') { out.asRecorded = true; continue; }
    i++;
    if (['memory', 'recall', 'prompt', 'decisions', 'interventions'].includes(key)) out[key] = String(value).split(',').map(s => s.trim()).filter(Boolean);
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
  // Environment 80 moved DECISION down to just above the legal choices: the renderer's part starts at its first section.
  const at = sections.findIndex(s => RENDERED.some(name => s.name === name || s.name.startsWith(`${name} (`)));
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
    obligations: row.obligations ?? [],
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
export function scoreMove(move, correct, avoid = null) {
  const matches = keys => keys.some(key => Object.entries(key).every(([k, want]) => {
    if (k === 'verb') return move.verb === want;
    const got = move.args?.[k];
    return ['attackers', 'blockers'].includes(k) ? sameSet(got, want) : String(got) === String(want);
  }));
  // "avoid" lists moves known to be wrong when many others are fine. An unusable answer is wrong either way.
  if (Array.isArray(avoid) && avoid.length) {
    if (!move || matches(avoid)) return 'wrong';
    if (!correct?.length) return 'right';
  }
  if (!Array.isArray(correct) || !correct.length) return 'unscored';
  if (!move) return 'wrong';
  return matches(correct) ? 'right' : 'wrong';
}

/** The roadmap's replay table: was a relevant memory recalled, and was the move right. */
export function quadrant(relevant, score) {
  if (score === 'unscored' || relevant == null) return null;
  if (relevant) return score === 'right' ? 'transfer candidate' : 'reasoning or memory quality';
  return score === 'right' ? 'succeeded independently' : 'acquisition or retrieval';
}

export function conditionsFor({ memory, recall, prompt, memories, interventions }) {
  const variants = interventions?.length ? interventions : [null];
  if (variants.some(name => name && !['baseline', 'recall', 'planning', 'feasibility', 'all'].includes(name))) {
    throw new Error('Interventions must be baseline, recall, planning, feasibility or all.');
  }
  const out = [];
  for (const mem of memory) {
    for (const alg of ['empty', 'shown'].includes(mem) ? ['-'] : recall) {
      // How many recalled memories a decision shows: the game's own cap unless --memories lists counts to compare.
      for (const shown of mem === 'empty' || !memories?.length ? [null] : memories) {
        for (const pm of prompt) for (const intervention of variants) {
          out.push({ memory: mem, recall: alg, prompt: pm, ...(shown != null && { shown }), ...(intervention && { intervention }) });
        }
      }
    }
  }
  return out;
}

export const openingConditions = () => ['baseline', 'cap', 'recall', 'planning', 'feasibility', 'all'].map(intervention => ({
  memory: 'recorded', recall: 'situated', prompt: 'modular', intervention, opening: true,
}));

function settingsDiff(before, after, prefix = '') {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key => {
    const a = before[key] ?? null;
    const b = after[key] ?? null;
    const name = prefix + key;
    if (a && b && Object.getPrototypeOf(a) === Object.prototype && Object.getPrototypeOf(b) === Object.prototype) {
      return settingsDiff(a, b, name + '.');
    }
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [{ key: name, before: a, after: b }];
  });
}

function changedSections(before, after) {
  if (before === after) return [];
  const a = splitSections(before);
  const b = splitSections(after);
  const names = new Set([...a, ...b].map(section => section.name));
  return [...names].flatMap(name => {
    const from = a.filter(section => section.name === name).map(section => section.lines.join('\n')).join('\n').trimEnd();
    const to = b.filter(section => section.name === name).map(section => section.lines.join('\n')).join('\n').trimEnd();
    return from === to ? [] : [{ section: name, before: from, after: to }];
  });
}

function insertFeasibility(prompt, p, renderDecision) {
  const section = splitSections(renderDecision(p, { feasibility: true })).find(part => part.name === 'OPENING HAND MANA');
  if (!section) return prompt;
  return prompt.replace(/^=== YOUR HAND .* ===$/mu, header => section.lines.join('\n').trimEnd() + '\n\n' + header);
}

const intervenes = (c, type) => c.intervention === type || c.intervention === 'all';

/** Use the recorded opening stops and the table's readiness gate. */
async function replayOpeningPlans(rows, end, { play, decide, plans, mode, meta, callModel, observations = [] }) {
  let ledger = plans.createLedger({ commander: true });
  let ready = false;
  let lastReview = 0;
  const trace = [];
  let cursor = 0;
  for (const row of rows.filter(row => row.n <= end).sort((a, b) => a.n - b.n)) {
    if (!row.visible_state?.board) throw new Error(`Decision ${row.n} lacks a captured seat board`);
    const p = pendingFromRow(row);
    const through = row.prompt_revision ?? row.state_revision;
    const changed = [];
    const observed = [];
    while (observations[cursor]?.revision <= through) {
      const observation = observations[cursor++];
      observed.push({ id: observation.observation, revision: observation.revision, gap: observation.gap });
      changed.push(...plans.reconcileCommander(ledger, observation),
        ...plans.observeCommander(ledger, { board: observation.board, turn: observation.turn, observation: observation.observation, revision: observation.revision }));
      if (observation.revision === through) p.board = observation.board;
    }
    changed.push(...plans.observeCommander(ledger, { board: p.board, turn: row.turn, decision: row.n }));
    const trigger = play.commanderPlanningTrigger(p, { ready, lastReview, changed, flags: plans.openFlags(ledger) });
    const item = { decision: row.n, hand_size: p.board.find(seat => seat.is_you)?.hand?.length ?? null,
      state_revision: through ?? null, ...(observed.length && { observations: observed }), ...trigger };
    trace.push(item);
    if (trigger.status !== 'triggered') continue;
    const prompt = plans.renderPlanning({ ledger, boardText: decide.renderBoard(p.board), turn: row.turn });
    item.messages = [{ role: 'system', content: decide.planningSystemPrompt(mode, { commander: true }) }, { role: 'user', content: prompt }];
    const started = Date.now();
    let res;
    try {
      res = await callModel({ messages: item.messages, temperature: meta.temperature ?? 0.2, enableThinking: meta.thinking ?? false, maxTokens: 600 });
    } catch (error) {
      item.status = 'model_error';
      item.error = [error.message, error.cause?.code].filter(Boolean).join(' · ');
      return { ledger, trace, error: item.error };
    } finally {
      item.ms = Date.now() - started;
    }
    item.usage = res?.usage ?? null;
    item.prompt = prompt;
    item.raw = res?.content ?? '';
    const parsed = decide.parseReply(item.raw);
    item.status = 'incomplete';
    if (!parsed.ok || !Array.isArray(parsed.reply.ops)) continue;
    const result = plans.applyOps(ledger, parsed.reply.ops, { board: p.board, turn: row.turn, decision: row.n });
    item.rejected = result.rejected;
    if (result.rejected.length) continue;
    ledger = result.ledger;
    item.status = 'completed';
    ready = true;
    lastReview = row.turn;
  }
  return { ledger, trace };
}

function replaceLedger(prompt, ledger, renderLedger) {
  const sections = splitSections(prompt);
  const at = sections.findIndex(section => section.name === 'GOALS & PLANS');
  const replacement = { lines: ['=== GOALS & PLANS ===', renderLedger(ledger)] };
  if (at >= 0) sections.splice(at, 1, replacement);
  else sections.unshift(replacement);
  return sections.map(section => section.lines.join('\n').trimEnd()).join('\n\n');
}

function readGame(gamesDir, id) {
  const dir = path.join(gamesDir, id);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const readRows = name => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  };
  const provisional = new Map(readRows('calibration.jsonl').map(row => [row.n, row]));
  for (const row of readRows('decisions.jsonl')) provisional.set(row.n, row);
  const rows = [...provisional.values()];
  return { meta, rows, observations: readRows('observations.jsonl').sort((a, b) => a.revision - b.revision) };
}

/** Runs every scenario under every condition. Dependencies are passed in so the test can use a mock model. */
const libraries = new Map();
/** A module library given as a --prompt condition (a path to a .json like prompts/decision-modules.json). */
function libraryFrom(file) {
  if (!libraries.has(file)) libraries.set(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  return libraries.get(file);
}

export async function replay({ scenarios, conditions, repeats = 1, gamesDir, callModel, recall, deckCards, recallDefaults = () => ({}), recallOverride = {}, rerender = true, decisionPrompt = null, log = () => {}, onResult = () => {} }) {
  const decide = await import('../server/magic/decide.mjs');
  const play = await import('../server/magic/play.mjs');
  const plans = await import('../server/magic/plans.mjs');
  const { reviewTactics, tacticalPrompt } = await import('../server/magic/tactical-review.mjs');
  const { tacticalMode } = await import('../server/magic/tactical-sequence.mjs');
  const results = [];
  const games = new Map();
  for (const sc of scenarios) {
    if (!games.has(sc.game)) games.set(sc.game, readGame(gamesDir, sc.game));
    const { meta, rows, observations } = games.get(sc.game);
    const row = rows.find(r => r.n === Number(sc.n));
    if (!row?.prompt) { results.push({ scenario: sc.id, error: `decision ${sc.n} of ${sc.game} has no recorded prompt`, game: sc.game, n: sc.n }); continue; }
    const p = pendingFromRow(row);
    const capturedSystem = row.initial_system_prompt ?? row.calibration_system;
    const mode = meta.mode || 'knowledge';
    const knowledgeOn = decide.KNOWLEDGE_MODES.has(mode);
    const ledger = ledgerFromPrompt(row.prompt);
    const deck = meta.workshop || {};
    const baseRecall = meta.recall_config ?? recallDefaults() ?? {};
    const recallConfig = { ...baseRecall, ...recallOverride,
      weights: { ...baseRecall.weights, ...recallOverride.weights },
      context: { ...baseRecall.context, ...recallOverride.context } };
    const recalls = new Map();   // one search per memory × recall style, so both prompt styles see the same lessons
    for (const c of conditions) {
      if (sc.planningCheckpoint && c.opening && !intervenes(c, 'planning')) continue;
      let lessons = '';
      let recalled = [];
      let recallInfo = null;
      let recallAt = null;
      const useRecordedLessons = c.exact || c.intervention && c.intervention !== 'cap' && !intervenes(c, 'recall') && c.memory === 'recorded' && c.shown == null;
      if (c.memory === 'shown' || useRecordedLessons) {
        if (row.knowledge_recall?.absorbed?.length && c.shown != null) {
          results.push({ scenario: sc.id, error: `Decision ${sc.n} has memories folded into shared knowledge; a cap-only replay would change their placement` });
          continue;
        }
        const block = splitSections(row.prompt).find(s => s.name === 'RECALLED LESSONS');
        const original = block?.lines.slice(1).join('\n').trim() ?? '';
        const bullets = original.split(/\n(?=- \[m\d+\])/u);
        const heading = /^- \[m\d+\]/u.test(original) ? 0 : 1;
        lessons = c.shown == null ? original : c.shown > 0 ? bullets.slice(0, c.shown + heading).join('\n') : '';
        recalled = [...lessons.matchAll(/^- \[m(\d+)\]/gmu)].map(match => Number(match[1]));
        recallInfo = { source: 'live injection order' };
      } else if (c.memory !== 'empty' && decide.MEMORY_MODES.has(mode)) {
        const pinnedRevision = c.memory === 'recorded' ? (deck.deck_memory?.revision ?? 0)
          : c.memory === 'latest' ? null : Number(c.memory);
        const applicability = !c.opening && intervenes(c, 'recall');
        const lanes = intervenes(c, 'recall');
        const shown = c.opening && ['cap', 'all'].includes(c.intervention) ? 20 : c.shown ?? play.contextFor(recallConfig.context, knowledgeOn).decisionMemories;
        const topicLimit = lanes ? shown : Math.max(8, shown);
        recallAt = async recallLedger => {
          const situated = play.buildSituatedContext(p, { ledger: recallLedger, kind: 'decision', stateRevision: row.prompt_revision ?? row.state_revision ?? null, applicability });
          if (c.opening) situated.procedureLanes = lanes;
          const key = JSON.stringify([c.memory, c.recall, topicLimit, applicability, lanes, situated.activeStrategy, situated.activeObjectives]);
          if (!recalls.has(key)) {
            recalls.set(key, await recall(play.decisionQuery(p), {
              situated, deckId: deck.deck_id, memoryBranch: deck.deck_memory?.branch || 'main', pinnedRevision,
              currentDeckCards: deckCards(deck), recallConfig: { ...recallConfig, algorithm: c.recall }, topicLimit,
            }));
          }
          const found = recalls.get(key);
          const memories = play.recalledToShow(found, shown);
          return { lessons: decide.renderRecall(memories), recalled: memories.map(m => m.id),
            recallInfo: { weights_from: meta.recall_config ? 'game' : 'current settings', pinned_revision: found?.revision ?? pinnedRevision,
              algorithm: found?.algorithm ?? c.recall, candidates: found?.candidates ?? 0,
              ...(lanes && { lane_limits: found?.laneLimits, excluded: found?.filteredOut, skipped: found?.skipped }) } };
        };
        ({ lessons, recalled, recallInfo } = await recallAt(intervenes(c, 'planning') ? plans.createLedger({ commander: true }) : ledger));
      }
      const render = (pending, options) => decide.renderDecision(pending, { ...options, feasibility: intervenes(c, 'feasibility') });
      let user = rebuildPrompt((!c.opening && (rerender || intervenes(c, 'feasibility'))) ? rerenderDecision(row.prompt, p, render) : row.prompt, lessons);
      if (decisionPrompt || c.exact) user = decisionPrompt?.user ?? row.prompt;
      if (c.opening) {
        user = useRecordedLessons ? row.prompt : user;
        if (intervenes(c, 'feasibility')) user = insertFeasibility(user, p, decide.renderDecision);
      }
      const candidate = /\.json$/iu.test(c.prompt) ? libraryFrom(c.prompt) : null;
      if (c.prompt === 'recorded' && !capturedSystem && !decisionPrompt?.system) {
        results.push({ scenario: sc.id, error: `Decision ${sc.n} has no captured calibration system prompt` });
        continue;
      }
      const assembled = c.prompt === 'recorded' ? { system: decisionPrompt?.system ?? capturedSystem } : decide.assembleDecisionSystemPrompt(p, {
        mode, commander: Boolean(meta.workshop), planningOn: decide.PLANNING_MODES.has(mode),
        hasMemories: Boolean(lessons), hasKnowledge: /^=== DOMAIN KNOWLEDGE ===$/mu.test(user),
        promptMode: candidate ? 'modular' : c.prompt, library: candidate,
      });
      const referenceSystem = capturedSystem ?? (c.opening ? decide.assembleDecisionSystemPrompt(p, {
        mode, commander: Boolean(meta.workshop), planningOn: decide.PLANNING_MODES.has(mode),
        hasMemories: /^=== RECALLED LESSONS ===$/mu.test(row.prompt), hasKnowledge: /^=== DOMAIN KNOWLEDGE ===$/mu.test(row.prompt),
        promptMode: meta.prompt_mode ?? 'modular',
      }).system : null);
      const context = play.contextFor(recallConfig.context, knowledgeOn);
      for (let r = 1; r <= repeats; r++) {
        const out = { scenario: sc.id, label: sc.label ?? null, game: sc.game, n: row.n, repeat: r, kind: sc.kind ?? null, ...c, recall_info: recallInfo, recalled };
        out.replay_mode = decisionPrompt || c.intervention === 'baseline' ? 'decision' : 'pipeline';
        out.evidence = { deck: meta.deck, environment: meta.env_version, model: meta.model, observation: row.observation, prompt_library: row.prompt_meta?.prompt_library_version,
          seat_revision: row.prompt_revision ?? row.state_revision, memory: deck.deck_memory, knowledge: meta.knowledge_revisions };
        if (c.opening) {
          const settings = { decisionMemories: context.decisionMemories, planningMemories: context.planningMemories,
            knowledgeNodes: context.knowledgeNodes, procedureLanes: false, keptHandTrigger: false, feasibility: false };
          const effective = { ...settings, decisionMemories: ['cap', 'all'].includes(c.intervention) ? 20 : settings.decisionMemories,
            procedureLanes: intervenes(c, 'recall'), keptHandTrigger: intervenes(c, 'planning'), feasibility: intervenes(c, 'feasibility') };
          out.config_diff = settingsDiff(settings, effective);
          out.settings = { ...effective, recall_config: { ...recallConfig, context: { ...recallConfig.context, decisionMemories: effective.decisionMemories } } };
        } else {
          const pinnedMemory = deck.deck_memory?.revision ?? null;
          const before = { recall: baseRecall, deckMemory: pinnedMemory, prompt: meta.prompt_mode ?? null };
          const after = decisionPrompt || c.exact ? before : {
            recall: { ...recallConfig, ...(c.recall !== '-' && { algorithm: c.recall }),
              context: { ...recallConfig.context, ...(c.shown != null && { decisionMemories: c.shown }) } },
            deckMemory: c.memory === 'recorded' || c.memory === 'shown' ? pinnedMemory : c.memory,
            prompt: c.prompt === 'recorded' ? before.prompt : c.prompt,
          };
          out.settings = after;
          out.config_diff = settingsDiff(before, after);
        }
        const t0 = Date.now();
        let trialPrompt = user;
        try {
          if (intervenes(c, 'planning')) {
            if (c.opening && !observations.some(item => item.revision === (row.prompt_revision ?? row.state_revision))) {
              throw new Error('The decision has no matching recorded observation.');
            }
            const planned = await replayOpeningPlans(rows, row.n, { play, decide, plans, mode, meta, callModel, observations });
            out.planning_trace = planned.trace;
            if (planned.error) throw new Error(planned.error);
            trialPrompt = replaceLedger(user, planned.ledger, plans.renderLedger);
            if (recallAt) {
              const projected = await recallAt(planned.ledger);
              out.recalled = projected.recalled;
              out.recall_info = projected.recallInfo;
              trialPrompt = rebuildPrompt(trialPrompt, projected.lessons);
            }
          }
          if (c.tactical) {
            const tactical = tacticalMode(c.tactical);
            const notes = tacticalPrompt(reviewTactics(p, tactical), tactical, p);
            const sections = splitSections(trialPrompt);
            const baseline = sections.filter(section => !['RESOURCE TRADEOFFS', 'CURRENT SEQUENCE', 'SEQUENCING'].includes(section.name));
            if (baseline.length !== sections.length) trialPrompt = baseline.map(section => section.lines.join('\n').trimEnd()).join('\n\n');
            if (notes) trialPrompt = `${notes}\n\n${trialPrompt}`;
          }
          out.messages = [{ role: 'system', content: c.opening ? referenceSystem : assembled.system }, { role: 'user', content: trialPrompt }];
          out.request_settings = { temperature: meta.temperature ?? 0.2, enableThinking: meta.thinking ?? false, maxTokens: c.intervention || decisionPrompt ? Number(meta.max_tokens) || 300 : Math.max(Number(meta.max_tokens) || 0, 4096) };
          const executorStarted = Date.now();
          let res;
          try {
            res = await callModel({ messages: out.messages, ...out.request_settings });
            out.observed = observeCall({ res });
          } catch (error) {
            out.observed = observeCall({ error });
            throw error;
          } finally {
            out.executor_ms = Date.now() - executorStarted;
          }
          out.raw = res?.content ?? '';
          out.prompt_tokens = res?.usage?.prompt_tokens ?? null;
          out.estimated_prompt_tokens = (assembled.meta?.estimated_system_tokens ?? Math.ceil(assembled.system.length / 4)) + Math.ceil(trialPrompt.length / 4);
          const parsed = decide.parseReply(out.raw);
          if (!parsed.ok) out.result = 'unparseable';
          else {
            const v = decide.validateReply(parsed.reply, p);
            out.result = v.ok ? 'legal' : 'illegal';
            if (v.ok) { out.move = { verb: v.verb, args: v.args }; out.why = v.why; } else out.error = v.error;
          }
        } catch (e) {
          out.result = 'model_error';
          out.error = [e.message, e.cause?.code].filter(Boolean).join(' · ');
        }
        out.ms = Date.now() - t0;
        // A call that ran out of time or tokens is an answer he didn't give, not a gap in the data (Brad, 2026-12-26).
        const ranOut = out.result === 'model_error' && out.observed?.ended === 'timeout' && Boolean(out.observed.streamed?.thinking_pieces || out.observed.streamed?.answer_pieces);
        out.score = out.result === 'model_error' && !ranOut ? 'unscored' : scoreMove(out.move, sc.correct, sc.avoid);
        const relevant = Array.isArray(sc.relevant_memories)
          ? (c.memory === 'empty' ? false : out.recalled.some(id => sc.relevant_memories.map(Number).includes(Number(id)))) : null;
        out.relevant_recalled = relevant;
        out.quadrant = quadrant(relevant, out.score);
        out.recorded_choice = row.attempts?.find(a => a.move)?.move ?? null;
        out.system_modules = assembled.meta?.selected_modules ?? null;
        out.user_prompt = trialPrompt;
        out.prompt_diff = {
          system_reference: capturedSystem ? 'recorded' : referenceSystem ? 'reconstructed' : 'unavailable',
          system: out.messages && referenceSystem !== out.messages[0].content
            ? { before: referenceSystem, after: out.messages[0].content } : null,
          user: changedSections(row.prompt, trialPrompt),
        };
        results.push(out);
        onResult(out);
        log(`${sc.id} ${c.memory}/${c.recall}/${c.prompt} #${r}: ${out.result}${out.move ? ' ' + JSON.stringify(out.move.args) : ''} → ${out.score}`);
      }
    }
  }
  return results;
}

/** Right answers by kind of scenario, and the thinking really spent. Empty when the scenarios name no kinds. */
export function summarizeThinking(results) {
  const kinds = new Map();
  for (const r of results.filter(x => x.kind)) {
    const k = kinds.get(r.kind) ?? { asked: 0, right: 0, unscored: 0, unusable: 0, thinking: [], seconds: [] };
    k.asked += 1;
    if (r.score === 'right') k.right += 1;
    if (r.score === 'unscored') k.unscored += 1;
    if (r.result !== 'legal') k.unusable += 1;
    if (Number.isFinite(r.observed?.thinking_tokens)) k.thinking.push(r.observed.thinking_tokens);
    if (Number.isFinite(r.executor_ms)) k.seconds.push(r.executor_ms / 1000);
    kinds.set(r.kind, k);
  }
  if (!kinds.size) return '';
  const at = (list, q) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10 : '-'; };
  return ['', '| Kind | Asked | Right | No usable answer | Not scored | Thinking tokens (median / p90 / max) | Seconds (median / p90) |', '|---|---:|---:|---:|---:|---:|---:|',
    ...[...kinds].map(([kind, k]) => `| ${kind} | ${k.asked} | ${k.right} | ${k.unusable} | ${k.unscored} | ${at(k.thinking, 0.5)} / ${at(k.thinking, 0.9)} / ${at(k.thinking, 1)} | ${at(k.seconds, 0.5)} / ${at(k.seconds, 0.9)} |`)].join('\n') + '\n';
}

/** One line per condition: right, wrong, illegal or unreadable, prompt size, and the replay table's counts. */
export function summarize(results) {
  const by = new Map();
  for (const r of results.filter(x => !x.error || x.result)) {
    const key = `${r.memory}${r.shown != null ? ` ×${r.shown}` : ''} · ${r.recall} · ${/\.json$/iu.test(r.prompt) ? path.basename(r.prompt) : r.prompt}`;
    const condition = [key, r.intervention, r.tactical && `tactical ${r.tactical}`].filter(Boolean).join(' · ');
    const s = by.get(condition) || { asked: 0, right: 0, wrong: 0, unscored: 0, legal: 0, tokens: [], quadrants: {} };
    s.asked++;
    s[r.score]++;
    if (r.result === 'legal') s.legal++;
    const t = r.prompt_tokens ?? r.estimated_prompt_tokens;
    if (Number.isFinite(t)) s.tokens.push(t);
    if (r.quadrant) s.quadrants[r.quadrant] = (s.quadrants[r.quadrant] || 0) + 1;
    by.set(condition, s);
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
  const generatedId = randomUUID();
  const decisionPrompt = args['decision-prompt'] ? JSON.parse(fs.readFileSync(args['decision-prompt'], 'utf8')) : null;
  if (args.openingMatrix && decisionPrompt) throw new Error('Choose either the opening matrix or an executor-only prompt.');
  if (decisionPrompt && !['user', 'system'].some(key => typeof decisionPrompt[key] === 'string')) throw new Error('Provide user or system prompt text.');
  const gamesDir = args.games || process.env.STEVE_MAGIC_DIR || path.join(ROOT, 'data', 'magic', 'games');
  process.env.STEVE_MAGIC_DIR = path.resolve(gamesDir);
  args.out ??= path.join(experimentDirectory(), generatedId);
  const folderName = path.basename(path.resolve(args.out));
  const experiment = validExperimentId(folderName) ? folderName : generatedId;
  let scenarios;
  if (args.scenarios) {
    scenarios = JSON.parse(fs.readFileSync(args.scenarios, 'utf8')).scenarios;
    // --split tune|held: only the scenarios marked for tuning, or only the held-out ones that score the result.
    if (args.split) scenarios = scenarios.filter(sc => sc.split === args.split);
  }
  else if (args.game && args.decisions) scenarios = args.decisions.map(n => ({ id: `${args.game}#${n}`, game: args.game, n: Number(n) }));
  else throw new Error('Give --scenarios <file>, or --game <id> --decisions 1,2,3.');
  let conditions = args.openingMatrix ? openingConditions() : decisionPrompt
    || args.recordedDecision ? [{ memory: 'recorded', recall: 'situated', prompt: 'recorded', intervention: 'baseline', exact: true }] : conditionsFor(args);
  if (args.tactical) {
    const modes = String(args.tactical).split(',').map(mode => mode.trim());
    if (modes.some(mode => !['off', 'both', 'sequence', 'valuation'].includes(mode))) throw new Error('Use --tactical off,sequence,valuation,both.');
    conditions = conditions.flatMap(condition => modes.map(mode => ({ ...condition, tactical: mode })));
  } else if (!args.asRecorded && !args.recordedDecision && !args['decision-prompt'] && !args.openingMatrix) {
    const { DEFAULT_TACTICAL_REVIEW } = await import('../server/magic/tactical-sequence.mjs');
    conditions = conditions.map(condition => ({ ...condition, tactical: DEFAULT_TACTICAL_REVIEW }));
  }
  if (args.openingMatrix) {
    if (args['recall-config']) throw new Error('The opening matrix uses the recorded recall settings.');
    args.repeats = Math.max(2, args.repeats === 1 ? 3 : args.repeats);
    for (const scenario of scenarios) if (scenario.n === 4) scenario.planningCheckpoint = true;
  }
  if (scenarios.some(({ game }) => !/^[\w-]+$/u.test(game))) throw new Error('Invalid game ID.');
  const gamesPath = path.resolve(gamesDir);
  const outPath = path.resolve(args.out);
  for (const source of [gamesPath, path.join(ROOT, 'data')]) {
    const relative = path.relative(source, outPath);
    const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    if (inside && !(source !== gamesPath && outPath.startsWith(experimentDirectory() + path.sep))) {
      throw new Error('Choose an experiment output folder separate from live data and game records.');
    }
  }
  fs.mkdirSync(args.out, { recursive: true });
  if (fs.existsSync(path.join(args.out, 'results.jsonl'))) throw new Error('Choose a new output folder for this experiment.');
  const trials = scenarios.reduce((count, sc) => count + (sc.planningCheckpoint ? 2 : conditions.length), 0) * args.repeats;
  console.log(`${trials} replay trials, plus any triggered planner calls.`);
  if (args.dryRun) return;

  const tempRoot = fs.realpathSync(os.tmpdir());
  const workspace = fs.mkdtempSync(path.join(tempRoot, 'steve-replay-'));
  const copy = path.join(workspace, 'steve.db');
  let memory;
  try {
    const real = new DatabaseSync(process.env.STEVE_DB_FILE || path.join(ROOT, 'data', 'steve.db'), { readOnly: true });
    try {
      await backup(real, copy);
    } finally {
      real.close();
    }
    const configFile = path.join(ROOT, 'data', 'llm_config.json');
    if (fs.existsSync(configFile)) fs.copyFileSync(configFile, path.join(workspace, 'llm_config.json'));
    const embeddingCache = path.join(ROOT, 'data', 'embedding-model');
    if (fs.existsSync(embeddingCache)) fs.cpSync(embeddingCache, path.join(workspace, 'embedding-model'), { recursive: true });
    process.env.STEVE_DB_FILE = copy;
    process.env.STEVE_REPLAY_STATE_DIR = workspace;
    memory = await import('../server/memory.mjs');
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
    let stream = null;
    if (args.brain === 'openai') {
      const cfg = getOpenAiConfig();
      if (!cfg) throw new Error('Set STEVE_OPENAI_API_KEY in .env.local to replay on OpenAI.');
      const pinned = { ...cfg, chatModel: args.model || cfg.chatModel };
      modelName = `openai:${pinned.chatModel}`;
      callModel = ({ messages, maxTokens, enableThinking }) => callOpenAiChat({ messages, maxTokens, timeoutMs: 180000, enableThinking, json: true }, pinned);
    } else {
      const pinned = { ...memory.getLlmConfig(), ...(args.model ? { model: args.model } : {}) };
      modelName = pinned.model || 'loaded local model';
      const reasoningEffort = args['reasoning-effort'] || undefined;
      callModel = ({ messages, temperature, maxTokens, enableThinking }) => callUnslothChat({ messages, temperature, maxTokens, enableThinking, reasoningEffort, timeoutMs: 300000, ...(stream && { onDelta: stream }) }, pinned);
      if (reasoningEffort) modelName += ` (reasoning ${reasoningEffort})`;
    }
    // --thinking on|off and --max-tokens N override every call (a reasoning model needs room to think; the recorded
    // game's own settings are the default).
    if (args.thinking != null || args['max-tokens'] != null) {
      const base = callModel;
      const thinking = args.thinking == null ? null : /^(on|true|1|yes)$/iu.test(args.thinking);
      const cap = Number(args['max-tokens']) || null;
      callModel = request => base({ ...request, ...(thinking != null && { enableThinking: thinking }), ...(cap && { maxTokens: cap }) });
      // Streamed, so a call that times out shows how far it got.
      if (args.brain !== 'openai') stream = () => {};
      modelName += ` (thinking ${thinking == null ? 'as recorded' : thinking ? 'on' : 'off'}${cap ? `, ${cap} tokens` : ''})`;
    }
    // --temperature N overrides the recorded one: a thinking model run too cold can repeat itself until its tokens run out.
    if (args.temperature != null) {
      const temperature = Number(args.temperature);
      if (args.brain === 'openai') throw new Error('--temperature is for the local model.');
      if (String(args.temperature).trim() === '' || !(temperature >= 0 && temperature <= 2)) throw new Error('Give --temperature a number from 0 to 2.');
      const base = callModel;
      callModel = request => base({ ...request, temperature });
      modelName += ` (temperature ${temperature})`;
    }
    console.log(`Model: ${modelName}`);
    const recallOverride = args['recall-config'] ? JSON.parse(fs.readFileSync(args['recall-config'], 'utf8')) : {};
    const { readScores, scoresFile } = await import('../server/magic/scores.mjs');
    const { readLessons, lessonsFile } = await import('../server/magic/lessons.mjs');
    const ratings = readScores(scoresFile(gamesDir));
    const lessons = readLessons(lessonsFile(gamesDir));
    const results = (await replay({ scenarios, conditions, repeats: args.repeats, gamesDir, callModel, recall: (query, scope) => recallMagicMemory(query, scope, { ratings, lessons }), deckCards, recallDefaults: memory.getMagicRecallConfig, recallOverride, rerender: !args.asRecorded, decisionPrompt, log: console.log,
      onResult: row => fs.appendFileSync(path.join(args.out, 'partial.jsonl'), JSON.stringify({ model: modelName, ...row }) + '\n') }))
      .map(r => ({ schema_version: 1, experiment, model: modelName, ...r }));
    const resultPath = path.join(args.out, 'results.jsonl');
    const pendingResult = resultPath + '.' + experiment + '.tmp';
    fs.writeFileSync(pendingResult, results.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
    fs.linkSync(pendingResult, resultPath);
    fs.unlinkSync(pendingResult);
    fs.rmSync(path.join(args.out, 'partial.jsonl'), { force: true });   // everything in it is in results.jsonl now
    fs.writeFileSync(path.join(args.out, 'summary.md'), `# Decision replay\n\nModel: ${modelName}. ${new Date().toISOString()}\n\n${summarize(results)}${summarizeThinking(results)}`);
    console.log('\n' + summarize(results) + summarizeThinking(results));
    console.log(`Results: ${path.join(args.out, 'results.jsonl')}`);
  } finally {
    memory?.closeMemoryStore();
    if (path.dirname(workspace) === tempRoot && path.basename(workspace).startsWith('steve-replay-')) {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(process.env.REPLAY_DEBUG ? e.stack : e.message); process.exit(1); });
}
