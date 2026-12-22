// The stages of learning from a finished game (Brad, 2026-12-22), one implementation each, run by the lifecycle in
// magic/learn.mjs. Before review every stage proposes; after it, every stage integrates what Brad approved.
//
//   filed        the game's conversation goes into the review queue (deck-scoped for a Workshop deck, else general)
//   moments      key moments from the decision records: facts only (moments.json)
//   reflected    Steve reflects on each, in his own voice, and writes his short note (reflections.json, workshop-recap.json)
//   extracted    persona-free lessons, each citing a moment and his reflection, proposed for review
//   reviewed     waiting while lessons await Brad; done when none are left
//   integrated   sleep places the approved lessons in the deck memory, preserving meaning, provenance and status
//   generalized  the approved lessons, their decisions and Brad's ratings become evidence for domain knowledge:
//                evidence attaches to principles, and every belief change is proposed for Brad
//
// Inference runs concurrently across games. Shared writes commit through the commit gate (commit-gate.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { getDb, getLlmConfig } from './memory.mjs';
import { callChat, extractJsonProposal, getJobsConfig } from './llm.mjs';
import { appendGameTurns, fileGameExchange } from './deck-memory.mjs';
import { LESSONS_VERSION, extractMemoryExchange, finishEmptyExtraction, supersedePending } from './memory-extraction.mjs';
import { sleepOnMemories } from './memory-sleep.mjs';
import { consolidateDomainKnowledge } from './knowledge-sleep.mjs';
import { gatherKnowledgeEvidence } from './consolidation.mjs';
import { gamesDir } from './magic/record.mjs';
import { gameConversation } from './magic/file-game.mjs';
import { MOMENTS_VERSION } from './magic/moments.mjs';
import { REFLECTION_VERSION, reflectOnMoments, writeMoments } from './magic/reflection.mjs';
import { magicIdentity } from './magic/identity.mjs';
import { binTableTalk } from './magic/table-talk.mjs';
import { STAGES, createLearner } from './magic/learn.mjs';

// Sleep's lesson rules and the knowledge admission boundary are versions too: a change to either can be reprocessed.
export const INTEGRATE_VERSION = 1;
export const KNOWLEDGE_VERSION = 1;
export const STAGE_VERSIONS = {
  filed: 1, moments: MOMENTS_VERSION, reflected: REFLECTION_VERSION, extracted: LESSONS_VERSION, reviewed: 1,
  integrated: INTEGRATE_VERSION, generalized: KNOWLEDGE_VERSION,
};
const JOB_TIMEOUT_MS = 180_000;

const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const deckOf = meta => {
  const deck = meta?.workshop ?? null;
  return {
    deck,
    deckId: deck?.deck_memory?.deck_id || (deck?.id ? `workshop:${deck.id}` : null),
    branch: deck?.deck_memory?.branch || 'main',
    version: Number.isInteger(deck?.version) ? deck.version : null,
  };
};
const exchangeOf = state => {
  const id = state.stages.filed?.exchangeId;
  if (!Number.isSafeInteger(id)) throw new Error('This game has not been filed yet.');
  return id;
};

/** Moves a file aside under a revision name, so a reprocess keeps what the earlier revision said. */
function setAside(file, revision) {
  if (!fs.existsSync(file)) return;
  const parsed = path.parse(file);
  fs.renameSync(file, path.join(parsed.dir, `${parsed.name}.r${revision}${parsed.ext}`));
}

/**
 * The stage implementations. `callModel({ messages })` is Steve's own brain, for his reflection and note (persona on).
 * `jobs()` is the jobs brain's config, for extraction, sleep and knowledge. `paused()` holds the shared-memory stages
 * (while a Commander calibration runs), as waiting rather than failed.
 */
export function gameStages({ callModel, jobs = getJobsConfig, paused = () => false, db = getDb }) {
  const jobsModel = config => ({ messages, maxTokens }) => callChat({ messages, maxTokens, timeoutMs: JOB_TIMEOUT_MS, enableThinking: false }, config);

  return {
    async filed({ id, dir, state }) {
      const meta = readJson(path.join(dir, 'meta.json'), {});
      if (meta.run_mode === 'benchmark') throw new Error('A benchmark arm never teaches (D-028), so it is not filed.');
      const game = gameConversation(dir);
      if (!['game_over', 'player_dead'].includes(game.result.end_reason)) throw new Error('That game did not finish.');
      const { deckId, branch, version } = deckOf(meta);
      const filed = fileGameExchange({
        gameId: id, deckId, deckName: game.meta.deck || 'Commander Deck', branch, deckVersion: version,
        turns: game.turns, title: game.title, revision: state.revision,
      });
      if (!filed) throw new Error('The game has nothing to file.');
      // What Brad and Steve said at the table is in the record (coach.jsonl), so the live session is closed.
      binTableTalk(id);
      return { exchangeId: filed.exchangeId, deckId, revision: state.revision };
    },

    async moments({ dir }) {
      const found = writeMoments(dir, { refresh: true });
      return { count: found.moments?.length ?? 0, flagged: (found.moments ?? []).filter(m => m.needs_review).length,
        game_failure: found.game_failure ?? null };
    },

    async reflected({ id, dir, state }) {
      const exchangeId = exchangeOf(state);
      const meta = readJson(path.join(dir, 'meta.json'), {});
      const budget = Number(getLlmConfig().reflectionBudget);
      const reflected = await reflectOnMoments(dir, { callModel, identity: magicIdentity('review'),
        ...(Number.isInteger(budget) && budget > 0 && { limit: budget }) });
      const failed = reflected.reflections.filter(r => !r.reflection);
      if (failed.length) {
        throw new Error(`${failed.length} of ${reflected.units.length} reflections failed (${failed[0].skipped || 'no reply'}). Learn again to ask only those.`);
      }
      appendGameTurns({ exchangeId, turns: reflected.turns, db: db() });
      const note = reflected.units.length ? await writeNote(dir, id, meta, reflected) : null;
      return { units: reflected.units.length, reflections: reflected.reflections.length, note: Boolean(note),
        ...(reflected.overBudget?.length && { over_budget: reflected.overBudget.length }) };
    },

    async extracted({ state }) {
      const exchangeId = exchangeOf(state);
      if (!state.stages.reflected?.units) {
        finishEmptyExtraction(exchangeId, 'No key moments to learn from in this game.');
        return { proposals: 0, empty: true };
      }
      const result = await extractMemoryExchange(exchangeId);
      if (result.exchange?.status === 'processing') throw new Error('Another extraction of this game is still running.');
      return { proposals: (result.exchange?.proposals ?? []).filter(p => p.status === 'pending').length, dropped: result.dropped?.length ?? 0 };
    },

    async reviewed({ state }) {
      const exchangeId = exchangeOf(state);
      const d = db();
      const pending = d.prepare("SELECT count(*) AS n FROM memory_proposals WHERE extraction_id = ? AND status = 'pending'").get(exchangeId).n;
      if (pending) return { waiting: `${pending} lesson${pending === 1 ? '' : 's'} to review` };
      const approved = d.prepare("SELECT count(*) AS n FROM memory_proposals WHERE extraction_id = ? AND status = 'approved'").get(exchangeId).n;
      return { approved };
    },

    async integrated({ state, dir }) {
      if (paused()) return { waiting: 'Waits for the Commander calibration to finish' };
      if (!state.stages.reviewed?.approved) return { skipped: 'No approved lessons to place.' };
      const config = jobs();
      if (!config) throw new Error('Configure Steve’s jobs brain to place lessons in deck memory.');
      const exchangeId = exchangeOf(state);
      const { deckId, branch } = deckOf(readJson(path.join(dir, 'meta.json'), {}));
      const result = await sleepOnMemories({ exchangeIds: [exchangeId], deckId, memoryBranch: branch, config, d: db(),
        jobKey: `integrate:${exchangeId}:v${INTEGRATE_VERSION}` });
      return { summary: result?.summary ?? result?.skipped ?? null, merges: result?.merges ?? 0, links: result?.links ?? 0 };
    },

    async generalized({ id, state }) {
      if (paused()) return { waiting: 'Waits for the Commander calibration to finish' };
      if (!state.stages.reviewed?.approved) return { skipped: 'No approved lessons to learn from.' };
      const config = jobs();
      if (!config) throw new Error('Configure Steve’s jobs brain to learn domain knowledge.');
      const exchangeId = exchangeOf(state);
      const d = db();
      const memories = d.prepare(`SELECT f.id FROM ltm_facts f JOIN memory_proposals p ON p.id = f.proposal_id
        WHERE p.extraction_id = ? AND p.status = 'approved' AND f.status = 'active' ORDER BY f.id`).all(exchangeId).map(row => row.id);
      const evidence = gatherKnowledgeEvidence(d, { memories });
      if (!evidence.length) return { skipped: 'No evidence to learn from.' };
      const result = await consolidateDomainKnowledge({ evidence, callModel: jobsModel(config), db: d, game: id, exchangeId,
        jobKey: `generalize:${exchangeId}:v${KNOWLEDGE_VERSION}` });
      return { attached: result.attached.length, proposed: result.proposed.length, summary: result.summary, remaining: result.remaining };
    },
  };

  /** His short note, written from his reflections and the result, in his own voice. Kept as workshop-recap.json. */
  async function writeNote(dir, id, meta, reflected) {
    const game = gameConversation(dir);
    const evidence = [...reflected.turns.map(({ kind, content }) => ({ kind, content })),
      ...game.turns.filter(t => t.kind === 'result').map(({ kind, content }) => ({ kind, content }))];
    const { deck } = deckOf(meta);
    const result = await callModel({ messages: [
      { role: 'system', content: `${magicIdentity('review')}\nWrite a short private postgame note from your reflections on this game's key moments. Keep the record's facts apart from your reads, and give one thing to test next game. Return JSON {"recap":"..."}.` },
      { role: 'user', content: JSON.stringify({ deck: meta.deck, version: deck?.version ?? null, evidence }) },
    ] });
    const parsed = extractJsonProposal(result?.content ?? '');
    const recap = typeof parsed.parsed?.recap === 'string' ? parsed.parsed.recap.trim().slice(0, 2600) : '';
    if (!recap) throw new Error('Steve could not write his note. His reflections are kept; Learn again to retry the note.');
    const revision = Number.isInteger(deck?.deck_memory?.revision) ? deck.deck_memory.revision : null;
    fs.writeFileSync(path.join(dir, 'workshop-recap.json'), JSON.stringify({
      recap, game: id, version: deck?.version ?? null, source: 'reflections', interpretation: true,
      ...(revision != null && { starting_memory_revision: revision }),
      ...(deck?.deck_memory?.mode && { memory_mode: deck.deck_memory.mode }),
    }));
    return recap;
  }
}

/**
 * The learner the server uses. Reprocessing sets aside what the redone stages wrote (moments.json, reflections.json
 * and the note, under .r<revision> names) and supersedes the older revision's unreviewed lessons.
 */
export function createGameLearning({ callModel, jobs = getJobsConfig, paused = () => false, onChange = () => {}, db = getDb, directory = gamesDir } = {}) {
  const learner = createLearner({ gamesDir: directory, stages: gameStages({ callModel, jobs, paused, db }), versions: STAGE_VERSIONS, onChange });
  const reprocess = (id, from, options = {}) => learner.reprocess(id, from, {
    ...options,
    supersede: state => {
      const dir = path.join(directory(), id);
      const at = STAGES.indexOf(from);
      if (at <= STAGES.indexOf('moments')) setAside(path.join(dir, 'moments.json'), state.revision);
      if (at <= STAGES.indexOf('reflected')) {
        setAside(path.join(dir, 'reflections.json'), state.revision);
        setAside(path.join(dir, 'workshop-recap.json'), state.revision);
      }
      const exchangeId = state.stages.filed?.exchangeId;
      if (at <= STAGES.indexOf('extracted') && Number.isSafeInteger(exchangeId)) {
        const d = db();
        supersedePending(d, exchangeId);
        // Lessons redone on the same filed conversation: its extraction reopens for the new run.
        if (at === STAGES.indexOf('extracted')) {
          d.prepare('UPDATE memory_extractions SET finished_at = NULL, started_at = 0 WHERE exchange_id = ?').run(exchangeId);
          d.prepare('DELETE FROM self_extractions WHERE exchange_id = ?').run(exchangeId);
        }
      }
    },
  });
  return { ...learner, reprocess };
}

/** The game id behind a filed conversation, or null when it isn't a game. */
export function gameOfExchange(exchangeId, d = getDb()) {
  const row = d.prepare('SELECT session_id FROM training_exchanges WHERE id = ?').get(Number(exchangeId));
  return /^workshop_game:(.+)$/u.exec(row?.session_id ?? '')?.[1] ?? null;
}
