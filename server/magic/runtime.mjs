/**
 * The Magic table's runtime, inside the web server (Brad, 2026-12-13: "MCP is an implementation detail,
 * not Steve's cognitive interface"). It owns one live game at a time: the bridge connection, the record,
 * the play loop (play.mjs `playGame`, the same loop for every kind of run), and the controls.
 *
 * Run modes are separate from the rung (planning, memory...):
 *   benchmark   unassisted, fixed settings: no pause, no review, no coaching. The ablation's numbers.
 *   autonomous  unassisted play outside a controlled batch.
 *   coaching    Brad at the table: pause, step one decision, review each proposal (approve, ask him to
 *               reconsider, or pick the move himself), and chat. Every intervention is on the record.
 * Games are stamped with their run mode, and the summary never pools them together.
 *
 * The runtime provides the environment, observations, controls and records; Steve provides the decisions.
 */
import { PHASES, createHumanSeat, guestName } from './human-seat.mjs';
import { createAgentMailbox } from './agent-pilot.mjs';
import { AGENT_QUIET_MS, quietSeat } from './seat-match.mjs';
import { buildMatchup } from './archetypes.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { blockerChoices } from './block-assignment.mjs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBridge } from './bridge.mjs';
import { createGameRecord, gamesDir } from './record.mjs';
import { playGame, finishTotals, isActionableCoaching } from './play.mjs';
import { MODES, TABLE_ENV_VERSION, ENV_VERSION, systemPrompt, renderDecision, renderBoard, validateReply, PLANNING_MODES, targetsSelf, paymentLines, xCostLines } from './decide.mjs';
import { renderLedger, openFlags } from './plans.mjs';
import { designIntentFrom } from './design-intent.mjs';
import { describeMove } from './file-game.mjs';
import { openTable as defaultOpenTable } from './launch.mjs';
import { bridgeLogFile, readBridgeEnding } from './bridge-ending.mjs';
import { openPair as defaultOpenPair, STEVEN_PORT } from './launch.mjs';
import { classifyFailure, createPairWatch, matchOutcome } from './pair.mjs';
import { loadRules, rulesBlock } from './rules.mjs';
import { COMMANDER_POD_GAME, FORMAT_SPECS, workshopDeckFile } from './workshop.mjs';
import { createPublicLog } from './table-events.mjs';
import { weave } from './table-voice.mjs';
import { acceptSequence, DEFAULT_TACTICAL_REVIEW, tacticalIncludes, tacticalMode } from './tactical-sequence.mjs';

export const RUN_MODES = ['benchmark', 'autonomous', 'coaching'];

function checkCoachTarget(game, target) {
  if (!target) return;
  if (target.game_id !== game.id || target.decision_n !== (game.proposal?.n ?? game.pending_n ?? null) ||
    target.attempt_n !== (game.proposal?.attempt ?? null)) {
    throw new Error('That decision has moved on. Review the current decision before sending feedback.');
  }
}

/** Brad reviews real moves only (2026-12-13): a pass (no attackers and no blockers included) or a land drop goes straight in. */
export function skipsReview(move, p) {
  if (!move) return false;
  if (move.verb === 'mtg_pass') return !blockerChoices(p || {}).length;
  const picked = (p?.choices || []).find((ch) => String(ch.id ?? ch.index) === String(move.args?.choice));
  return picked?.action === 'land';
}
const KEEP_DECISIONS = 40;

// END_GAME_INFO can arrive just after the terminal result has returned to the runner.
export async function readTerminalEvidence(file) {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const evidence = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (evidence?.source === 'xmage_end_game_info' && Array.isArray(evidence.life)) return evidence;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await delay(75);
  }
  return null;
}

const defaultOpts = {
  mode: 'knowledge', run_mode: 'benchmark', temperature: 0.2, max_tokens: 300, opponent: 'cpu', opponent_deck: null,
  deck: 'boros-aggro', bridge: 'http://localhost:19000/mcp', file: false, launch: false,
  rules: false,   // D-023: the RULES block. An agent change, so it's recorded and never pooled with games without it.
};

/** A decision, cut down for the Table: what was asked, what happened, and why. */
export function brief(row) {
  const ok = [...(row.attempts || [])].reverse().find((a) => ['ok', 'reconsider', 'overridden'].includes(a.result));
  return {
    n: row.n, turn: row.turn, context: row.context, message: row.message, outcome: row.outcome, decided_by: row.decided_by,
    move: row.decided_by === 'auto' ? 'passed' : row.brad_move && row.decided_by === 'brad' ? `Brad: ${describeMove({ ...row, attempts: [{ result: 'ok', move: row.brad_move }] })}` : describeMove(row),
    why: ok?.parsed?.why || '', serves: row.serves ?? null, plan_check: row.plan_check ?? null, coaching: row.coaching ?? null,
    planning_evidence: row.planning_evidence ?? null, rules: row.rules ?? null, schedule: row.schedule ?? null,
    policy_trace: row.policy_trace ?? null,
    state_revision: row.state_revision ?? null, observation: row.observation ?? null,
    lessons_cited: row.lessons_cited ?? null,
    revalidation: (row.attempts ?? []).filter(a => a.revalidation).map(a => ({ from: a.state_revision, ...a.revalidation })),
    attempt: ok?.n ?? null, attempts: (row.attempts || []).length, think_ms: row.think_ms ?? null,
  };
}

/**
 * createMagicRuntime({ onUpdate, fileGame, callModel, resolveModel, bridgeFactory, dir })
 *   onUpdate(snapshot)   called whenever the table changes (the server broadcasts it)
 *   fileGame(id)         the postgame, run by the server after a game when `file` is set
 *   callModel            async ({ messages, temperature, maxTokens }) -> { content, usage }
 *   recall               the Memory rung's memory search: async (text) -> searchMemories' result. Each recall is
 *                        kept for the Table (last 20) and in recall.jsonl; the rows record it too.
 *   talk                 async ({ id, game, message, table }) -> { reply, reaction }: one chat turn through the
 *                        governed pipeline (table-talk.mjs talkAtTable). Chat never acts and never touches the ledger.
 */
/** A brain that is told, with every question, what its player remembers about the other one. */
const remembering = (call, block) => (block ? args => call({ ...args, messages: weave(args.messages ?? [], { block: block() }) }) : call);

export function createMagicRuntime({
  onUpdate = () => {}, onPlay = () => {}, agentQuietMs = AGENT_QUIET_MS, fileGame = null, callModel, resolveModel = async () => 'unknown', bridgeFactory = (url, opts = {}) => createBridge({ url, ...opts }),
  dir = null, log = () => {}, openTable = defaultOpenTable, openPair = defaultOpenPair, pairStallMs = 15 * 60 * 1000, talk = null, recall = null, recallKnowledge = null, snapshotKnowledge = null, lessonsFile = null, prepareWorkshopDeck = workshopDeckFile,
  deckMemoryItems = null, busyElsewhere = () => null,
} = {}) {

  let game = null;          // the live game, or the last one to finish
  let liveTable = null;     // the open XMage table of the live game, so Stop can end its match (2026-12-23)
  let waiter = null;        // resolves when a paused game may go on
  let reviewWaiter = null;  // resolves with Brad's verdict on a proposal
  let thaw = null;          // resolves when Brad lets a frozen Steve go on (a game against Brad)
  let asked = 0;   // question numbers for both chairs, never used twice while the server runs
  const number = () => ++asked;
  const playPrefs = { every: false, stops: [] };   // where Brad's own seat stops, kept from game to game

  const release = () => { const w = waiter; waiter = null; w?.(); };
  const changed = () => { try { onUpdate(snapshot()); } catch { /* a viewer never stops a game */ } if (game?.opts.opponent === 'brad') playChanged(); };
  const playChanged = () => { try { onPlay(playSnapshot()); } catch { /* same */ } };

  function snapshot() {
    if (!game) return { active: false, game: null };
    const p = game.pending;
    return {
      active: game.status === 'starting' || game.status === 'running',
      game: {
        id: game.id, status: game.status, error: game.error, starting: game.starting ?? null, filed: game.filed ?? null, mode: game.opts.mode, run_mode: game.opts.run_mode,
        tactical_review: game.opts.tactical_review ?? 'off',
        ...(game.opts.calibration && { calibration: true }),
        temperature: game.opts.temperature, opponent: game.opts.opponent, opponent_deck: game.opts.opponent_deck, deck: game.opts.deck, ...(game.opts.opponent_name && { opponent_name: game.opts.opponent_name }),
        ...(game.workshop && { workshop: { id: game.workshop.id, version: game.workshop.version,
          commanders: game.workshop.commanders, deck_memory: game.workshop.deck_memory,
          ...(game.workshop.podCommanders && { podCommanders: game.workshop.podCommanders }),
          ...(game.workshop.matchup && { matchup: game.workshop.matchup }) } }),
        model: game.model, started_at: game.started_at, result: game.result,
        ...(game.match && { match: game.match }),
      },
      // Steve vs. Steven: Steven's side, for Brad's cockpit only. It is never put into either agent's prompt.
      ...(game.steven && { steven: {
        id: game.steven.id, status: game.steven.status, error: game.steven.error, result: game.steven.result,
        turn: game.steven.seatState?.turn ?? null, phase: game.steven.seatState?.phase ?? null, pending: game.steven.pending,
        decisions: game.steven.decisions.map(brief), totals: game.steven.totals, model: game.steven.model,
        // For the board Brad streams: his hand, and why he did what he did.
        hand: game.steven.seatBoard?.find(p => p.is_you)?.hand ?? null, narration: game.steven.narration,
        ledger: game.steven.ledger ? { revision: game.steven.ledger.revision ?? 1, text: renderLedger(game.steven.ledger), entries: game.steven.ledger.entries, flags: openFlags(game.steven.ledger), table: game.steven.ledger.table ?? null } : null,
      } }),
      controls: { paused: game.paused, paused_at: game.paused_at ?? null,
        can_pause: game.status === 'running' && game.opts.run_mode !== 'benchmark' && !game.stop_requested,
        review: game.review_mode, coaching: game.opts.run_mode === 'coaching', talking: Boolean(game.talking) },
      pending: p ? {
        n: game.pending_n ?? null,
        context: p.context, message: p.message, action_type: p.action_type, response_type: p.response_type,
        choices: p.choices || [], board: p.board || null, stack: p.stack || [], combat: p.combat || [],
        incoming_attackers: p.incoming_attackers || [], min: p.min ?? null, max: p.max ?? null, items: p.items || null,
      } : null,
      proposal: game.proposal,
      calibration_review: game.calibrationReview ?? null,
      situation: game.situation ?? null,
      seat_board: game.seatBoard ?? null,
      seat_state: game.seatState ?? null,
      ledger: game.ledger ? { revision: game.ledger.revision ?? 1, text: renderLedger(game.ledger), entries: game.ledger.entries, flags: openFlags(game.ledger), table: game.ledger.table ?? null } : null,
      decisions: game.decisions.map(brief),
      plans: game.plans.slice(-6).map((r) => ({
        n: r.n, at_decision: r.at_decision, turn: r.turn, outcome: r.outcome, applied: r.applied, rejected: r.rejected,
        ...(r.knowledge_recall && {
          knowledge_recall: {
            lanes: r.knowledge_recall.lanes ?? null,
            details: r.knowledge_recall.details ?? [],
            nodes: (r.knowledge_recall.nodes ?? []).map(({ id, revision, title, standing }) => ({ id, revision, title, standing })),
          },
        }),
        ...(r.recall && {
          recall: { shown: r.recall.shown ?? [], selected: r.recall.selected ?? [] },
        }),
      })),
      speechHistory: game.speechHistory ?? [],
      chat: game.chat,
      recalls: game.recalls.slice(-20),
      knowledge_recalls: (game.knowledge_recalls || []).slice(-20),
      lessons: game.lessons ?? null,
      totals: game.totals ? { decisions: game.totals.decisions, asked: game.totals.asked, model_calls: game.totals.model_calls,
        tokens: game.totals.prompt_tokens + game.totals.completion_tokens, turns: game.totals.turns, planning: game.totals.planning ?? null } : null,
    };
  }

  /** The hooks playGame calls. Benchmark and autonomous games only get the viewing and stop hooks. */
  function controlFor(g) {
    const control = {
      onEvent(type, data) {
        if (type === 'speech-history') {
          g.publicLog?.hear('Steve', data.text);
          g.speechHistory ??= [];
          g.speechSequence = (g.speechSequence ?? 0) + 1;
          g.speechHistory.push({ n: g.speechSequence, text: String(data.text).slice(-6000),
            ...(Array.isArray(data.narration) && data.narration.length && { narration: data.narration.slice(0, 6) }) });
          g.speechHistory = g.speechHistory.slice(-12);
        }
        if (type === 'observation') {
          const o = data.observation;
          g.situation = { revision: o.revision, observation: o.observation, gap: o.gap,
            recall_stale: true, planning: o.planning };
          g.seatBoard = o.board;
          // Display facts from the same committed observation as the battlefield, even between decisions.
          g.seatState = { turn: o.turn, phase: o.phase, step: o.step,
            active_player: o.active_player, priority_player: o.priority_player, stack: o.stack, combat: o.combat };
          g.ledger = data.ledger;
        }
        if (type === 'pending') { g.pending = data.p; g.pending_n = data.n; g.ledger = data.ledger; if (data.recent != null) g.recent = data.recent; }
        if (type === 'decision') {
          g.decisions.push(data.row);
          if (g.decisions.length > KEEP_DECISIONS) g.decisions.shift();
          g.totals = data.totals;
          g.ledger = data.ledger;
          g.proposal = null;
          g.pending_n = null;
        }
        if (type === 'plan') { g.plans.push(data.row); g.ledger = data.ledger; }
        if (type === 'knowledge_recall') {
          if (g.situation && data.state_revision === g.situation.revision) g.situation.recall_stale = false;
          const row = { at: new Date().toISOString(), ...data };
          (g.knowledge_recalls ||= []).push(row);
          if (g.knowledge_recalls.length > 20) g.knowledge_recalls.shift();
        }
        if (type === 'recall') {
          if (g.situation && data.state_revision === g.situation.revision) g.situation.recall_stale = false;
          const row = { at: new Date().toISOString(), ...data };
          g.recalls.push(row);
          if (g.recalls.length > 20) g.recalls.shift();
          try { fs.appendFileSync(path.join(g.folder, 'recall.jsonl'), `${JSON.stringify(row)}\n`); } catch { /* the record is best effort */ }
        }
        changed();
      },
      shouldStop: () => g.stop_requested,
    };
    async function waitAtDecision(n, shouldStop = control.shouldStop) {
      if (!g.paused || g.step_once || shouldStop()) return false;
      g.paused_at = n;
      try {
        while (g.paused && !g.step_once && !shouldStop()) {
          await new Promise(resolve => { waiter = resolve; changed(); });
        }
      } finally {
        g.paused_at = null;
        changed();
      }
      return true;
    }
    if (g.opts.opponent === 'brad') {
      // Freeze: his move is chosen and checked, and hasn't gone in yet. His prompt is the same as in any benchmark game.
      return {
        ...control,
        async review({ p, row, attempt, move, why }) {
          g.upcoming = { n: row.n, turn: row.turn, context: row.context, message: row.message, why,
            what: move ? describeMove({ ...row, attempts: [{ result: 'ok', move }] }) : 'no legal move (the runtime will pick one)',
            options: optionNames(p), raw: attempt?.raw ?? null, held: Boolean(g.frozen) };
          const since = Date.now();
          while (g.frozen && !g.stop_requested) {
            g.upcoming.held = true;
            await new Promise(resolve => { thaw = resolve; changed(); });
          }
          if (g.upcoming.held) row.held_ms = Date.now() - since;   // think_ms includes it
          g.upcoming = null;
          return null;
        },
      };
    }
    if (g.opts.run_mode === 'autonomous') {
      return { ...control, beforeOpportunity: ({ n, shouldStop }) => waitAtDecision(n, shouldStop) };
    }
    if (g.opts.run_mode !== 'coaching') return control;
    return {
      ...control,
      async beforeDecision({ n, shouldStop }) {
        await waitAtDecision(n, shouldStop);
        g.step_once = false;   // a step lets exactly one decision through; the game stays paused for the next
      },
      coachNotes() {
        // Include both Brad's coaching and Steve's chat replies (so he remembers what they just agreed on)
        // plus reconsider notes, sorted chronologically.
        const said = [
          ...g.chat.map((c) => ({ at: c.at, text: `${c.who === 'brad' ? 'Brad' : 'You'}: ${c.text}` })),
          ...g.coach_notes.map((c) => ({ at: c.at, text: `Brad (asking you to reconsider): ${c.text}` })),
        ].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-6).map((c) => `- ${c.text}`);
        return said.length ? `Coaching conversation this game:\n${said.join('\n').slice(0, 1400)}` : '';
      },
      peekCoachPlanning: () => [...(g.pending_coach_planning ?? [])],
      consumeCoachPlanning: (n = 0) => {
        if (n > 0 && Array.isArray(g.pending_coach_planning)) g.pending_coach_planning.splice(0, n);
      },
      async review({ p, row, attempt, move, why }) {
        // With review on, his real moves wait for Brad (casting, activating, attacking, blocking, targeting); so do two
        // failed answers, so Brad can pick instead of the runtime. Passes and land drops go straight in.
        if (!g.opts.calibration && (!g.review_mode || skipsReview(move, p))) return null;
        g.pending = p;
        g.pending_n = row.n;
        g.proposal = {
          n: row.n, attempt: attempt?.n ?? null, prompt: row.prompt, raw: attempt?.raw ?? null, move, why, describe: move ? describeMove({ ...row, attempts: [{ result: 'ok', move }] }) : null,
          failed: !move, attempts: row.attempts.map((a) => ({ n: a.n, result: a.result, error: a.error ?? null, raw: a.raw })),
          coaching: row.coaching ?? [], paying: [...paymentLines(p), ...xCostLines(p)], self_target: Boolean(move && targetsSelf(p, move)),
          ...(row.tactical && { tactical: row.tactical }),
          ...(tacticalIncludes(g.opts.tactical_review, 'sequence') && attempt?.parsed && Object.hasOwn(attempt.parsed, 'line') &&
            { sequence_proposal: acceptSequence(attempt.parsed.line, p, row.n) }),
        };
        if (g.opts.calibration) {
          const proposed = { ...attempt, move, result: move ? 'proposed' : 'no_proposal' };
          const decision = { ...structuredClone(row), attempts: [...row.attempts, proposed], provisional: true };
          fs.appendFileSync(path.join(g.folder, 'calibration.jsonl'), JSON.stringify(decision) + '\n');
          g.calibrationReview = decision;
        }
        changed();
        const verdict = await new Promise((resolve) => { reviewWaiter = resolve; });
        g.proposal = null;
        g.calibrationReview = null;
        changed();
        return verdict;
      },
    };
  }

  async function start(input = {}, workshop = null) {
    if (busyElsewhere()) throw new Error(busyElsewhere());
    if (game?.busy) throw new Error(`Game ${game.id} is still running or filing.`);
    const opts = { ...defaultOpts, ...input };
    if (!MODES.includes(opts.mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
    if (!RUN_MODES.includes(opts.run_mode)) throw new Error(`run_mode must be one of ${RUN_MODES.join(', ')}`);
    opts.tactical_review = tacticalMode(opts.tactical_review ?? DEFAULT_TACTICAL_REVIEW) ?? 'off';
    opts.temperature = Number(opts.temperature);
    if (!Number.isFinite(opts.temperature)) throw new Error('temperature must be a number');
    const rulesWanted = opts.rules !== false;   // on unless turned off (2026-12-20)
    // Steve vs. Steven (2026-12-18): the opponent seat is a second instance of the same loop.
    const versusSteven = opts.opponent === 'steven';
    if (versusSteven && !(workshop && opts.launch)) throw new Error('Steve vs. Steven needs a Workshop deal opened from the cockpit.');
    // Brad across the table (2026-12-24): his own bridge and a browser page in Steven's chair (human-seat.mjs).
    const versusBrad = opts.opponent === 'brad';
    if (versusBrad && !(workshop && opts.launch)) throw new Error('Deal this game from the Play page.');
    if (versusBrad) Object.assign(opts, { run_mode: 'benchmark', file: false, calibration: false });
    // Another agent may hold that chair (2026-12-27). The game stays opponent "brad", so no pooled number counts it.
    const guest = versusBrad ? guestName(opts.opponent_name) : null;
    const rulesData = rulesWanted ? (workshop?.rulesData ?? loadRules()) : null;
    if (opts.rules === true && !rulesData) throw new Error('The rules aren\'t built yet: run node scripts/build-rules.mjs, or deal without them.');
    opts.rules = Boolean(rulesData);
    const system = workshop?.pinnedPrompts?.system ?? systemPrompt(opts.mode, { commander: Boolean(workshop) });
    const model = workshop?.pilot?.model ?? await resolveModel();
    if (game?.busy) throw new Error(`Game ${game.id} is still running or filing.`);
    const library = opts.mode === 'knowledge' ? (workshop?.library ?? snapshotKnowledge?.()) : undefined;
    const deckLabel = workshop?.deck.name ?? (String(opts.deck || 'boros-aggro').replaceAll('\\', '/').split('/').pop().replace(/\.dck$/iu, '') || 'boros-aggro');
    const oppLabel = workshop?.opponent.name ?? (opts.opponent_deck ? String(opts.opponent_deck).replaceAll('\\', '/').split('/').pop().replace(/\.dck$/iu, '') : 'selesnya-landfall');
    const baseline = Boolean(workshop && (workshop.emptyMemory ?? (opts.run_mode === 'benchmark')));
    const memoryBranch = workshop?.memoryBranch || 'main';
    const pinnedRevision = baseline ? 0 : (workshop?.pinnedRevision ?? null);
    const deckMemoryMeta = workshop
      ? (baseline
        ? { mode: 'empty', deck_id: workshop.deck.deckId ?? workshop.deck.id, branch: memoryBranch, revision: 0 }
        : { mode: 'pinned', deck_id: workshop.deck.deckId ?? workshop.deck.id, branch: memoryBranch, revision: pinnedRevision })
      : null;
    const commanders = workshop ? { steve: workshop.deck.draft.commander, opponent: workshop.opponent.draft.commander } : null;
    // The other chair's own brain and memory, pinned with the deal. Without them it plays on Steve's model and remembers nothing.
    const across = versusSteven ? workshop.across ?? null : null;
    const recallConfig = workshop?.recallConfig ?? opts.recall_config ?? null;
    const promptMode = workshop?.promptMode ?? recallConfig?.promptMode ?? opts.prompt_mode ?? 'modular';
    const retrievalMode = workshop?.retrievalMode ?? recallConfig?.retrievalMode ?? opts.retrieval_mode ?? 'hybrid';
    // Filtered by default (2026-12-20): Steve sees only the policies WireSteve finds in force. Shadow listed every
    // policy as written, and in game 2026-12-20_01-33-36 he kept a vigilant Hearthhull home for a policy that was
    // SKIP at all 43 decisions it covered. Shadow is still reachable for experiments through opts.policy_mode.
    const policyMode = workshop?.policyMode ?? opts.policy_mode ?? 'filtered';
    const deckIntel = Boolean(workshop?.deckIntel ?? opts.deck_intel ?? /^(1|on|true|yes)$/iu.test(String(process.env.MAGIC_DECK_INTEL ?? '')));
    const knowledgeRouting = workshop?.knowledgeRouting ?? recallConfig?.knowledgeRouting ?? opts.knowledge_routing ?? 'both';
    const knowledgeRevisions = library ? library.map(node => ({ id: node.id, revision: node.revision })) : null;
    if (workshop) { opts.deck = deckLabel; opts.opponent_deck = oppLabel; }
    // Environment 24: both seats' archetypes and themes. Steve is told the opponent's (disclosure "given"); the record
    // keeps the actual labels beside the disclosed ones, so a later "work it out" mode can show the difference.
    const podSeats = workshop?.pod?.length ? [{ player: workshop.opponentName, deck: workshop.opponent }, ...workshop.pod.map(p => ({ player: p.name, deck: p.deck }))] : null;
    const matchup = workshop ? buildMatchup({ format: workshop.format === 'modern' ? 'modern' : 'commander', deck: workshop.deck, opponent: workshop.opponent, pod: podSeats }) : null;
    if (opts.run_mode === 'benchmark') opts.file = false;
    const record = createGameRecord({
      env_version: workshop ? ENV_VERSION : TABLE_ENV_VERSION, ...(workshop && { scheduler: 'shadow' }), ...(workshop && { deck_intel: deckIntel, sequences: workshop.sequences === true, obligations: process.env.MAGIC_OBLIGATIONS !== 'off', loops: process.env.MAGIC_LOOPS !== 'off' }), mode: opts.mode, run_mode: opts.run_mode, provider: workshop?.pilot?.provider ?? 'local', model, temperature: opts.temperature,
      tactical_review: opts.tactical_review,
      max_tokens: workshop?.pilot?.maxTokens ?? opts.max_tokens, thinking: workshop?.pilot?.thinking ?? false,
      opponent: opts.opponent, ...(guest && guest !== 'Brad' && { opponent_name: guest }), opponent_deck: oppLabel, deck: deckLabel, bridge: opts.bridge,
      ...(workshop?.batchId && { batch_id: workshop.batchId }),
      ...(workshop?.pilot?.endpoint && { inference_endpoint: workshop.pilot.endpoint }),
      ...(workshop?.pilot?.plannerCacheMode && { planner_cache_mode: workshop.pilot.plannerCacheMode }),
      ...(workshop?.promptSha && { prompt_sha256: workshop.promptSha, prompt_library_version: workshop.pinnedPrompts.library.version }),
      ...(opts.calibration && { calibration: true }),
      ...(workshop?.social?.steve?.() && { social_memory: workshop.social.steve() }),   // read with every question, and not part of the saved prompts
      ...(recallConfig ? { recall_config: recallConfig } : {}),
      prompt_mode: promptMode,
      retrieval_mode: retrievalMode,
      policy_mode: policyMode,
      knowledge_routing: knowledgeRouting,
      ...(opts.rules ? { rules: { on: true, effective: rulesData.effective } } : {}),
      ...(knowledgeRevisions ? { knowledge_revisions: knowledgeRevisions } : {}),
      ...(matchup && { matchup }),
      ...(workshop ? { workshop: { id: workshop.deck.id, deck_id: workshop.deck.deckId ?? null, version: workshop.deck.version, commanders,
        deck_memory: deckMemoryMeta,
        ...(!baseline && { game_refs: workshop.deck.gameRefs }),
        ...(workshop.files && { list_sha256: workshop.files.deck.sha256 }),
        // The list itself (2026-12-20), so playtests know which cards a draft game held without a saved version.
        ...(workshop.deck.draft && { list: { commander: workshop.deck.draft.commander ?? null,
          cards: (workshop.deck.draft.cards ?? []).filter(card => card.zone !== 'side').map(({ name, count }) => ({ name, count })) } }),
        opponent: { id: workshop.opponent.id, version: workshop.opponent.version,
          ...(workshop.files && { list_sha256: workshop.files.opponent.sha256 }) } } } : {}),
      ...(podSeats && { pod: { players: podSeats.length + 1, game_type: COMMANDER_POD_GAME,
        seats: podSeats.map((p, i) => ({ player: p.player, deck: p.deck.name ?? p.deck.draft?.name, commander: p.deck.draft?.commander ?? null,
          id: p.deck.id, version: p.deck.version, ...(i > 0 && workshop.files?.pod?.[i - 1] && { list_sha256: workshop.files.pod[i - 1].sha256 }) })) } }),
      system_prompt: system, system_prompt_sha: createHash('sha256').update(system).digest('hex').slice(0, 12),
    }, dir ? { dir } : {});
    // Steven's own record: the same meta from his side of the table, linked to Steve's by the match id (Steve's id).
    // No "workshop" block, so his games never join the Workshop deck's history, filing or deck memory.
    let stevenRecord = null;
    if (versusSteven) {
      const metaFile = path.join(record.folder, 'meta.json');
      const steveMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const match = { id: record.id, seat: 'steve', opponent_seat: 'steven' };
      fs.writeFileSync(metaFile, `${JSON.stringify({ ...steveMeta, opponent: 'steven', ...(across && { opponent_model: across.pilot.model }), match }, null, 2)}\n`);
      const { id: _id, started_at: _at, workshop: steveWorkshop, matchup: _m, social_memory: _s, ...shared } = steveMeta;
      stevenRecord = createGameRecord({
        ...shared, ...(workshop.social?.guest?.() && { social_memory: workshop.social.guest() }), seat: 'steven', opponent: 'steve', deck: oppLabel, opponent_deck: deckLabel,
        match: { id: record.id, seat: 'steven', opponent_seat: 'steve' },
        steven: { deck: { id: workshop.opponent.id, version: workshop.opponent.version }, opponent: { id: workshop.deck.id, version: workshop.deck.version } },
        ...(across && { opponent_model: model, provider: across.pilot.provider, model: across.pilot.model, max_tokens: across.pilot.maxTokens, thinking: across.pilot.thinking,
          inference_endpoint: across.pilot.endpoint ?? null, planner_cache_mode: across.pilot.plannerCacheMode ?? null, knowledge_revisions: across.library.map(({ id, revision }) => ({ id, revision })) }),
        ...(steveWorkshop?.deck_memory && { deck_memory: across && !across.emptyMemory ? { mode: 'pinned', deck_id: workshop.opponent.deckId, branch: memoryBranch, revision: across.pinnedRevision } : { mode: 'empty', revision: 0 } }),
        matchup: buildMatchup({ format: workshop.format === 'modern' ? 'modern' : 'commander', deck: workshop.opponent, opponent: workshop.deck }),
      }, dir ? { dir } : {});
    }
    game = {
      id: record.id, folder: record.folder, opts, model, record, status: opts.launch ? 'starting' : 'running', busy: true, error: null, started_at: new Date().toISOString(),
      pending: null, proposal: null, ledger: null, decisions: [], plans: [], chat: [], coach_notes: [], totals: null, result: null,
      paused: opts.run_mode === 'coaching' && Boolean(input.paused), review_mode: opts.run_mode === 'coaching' && Boolean(input.review),
      step_once: false, stop_requested: false,
      recalls: [], knowledge_recalls: [],
      ...(stevenRecord && { steven: { id: stevenRecord.id, folder: stevenRecord.folder, status: 'starting', model: across?.pilot.model ?? model, narration: [], decisions: [], plans: [],
        totals: null, ledger: null, pending: null, seatBoard: null, seatState: null, result: null, error: null } }),
      match: null,
    };
    const g = game;
    // What both players could see, told the way a shared table tells it: no line says what somebody drew (player-memory.mjs).
    if (versusBrad || versusSteven) { g.publicLines = []; g.publicLog = createPublicLog({ names: ['Steve', guest ?? 'Steven'], publish: line => { g.publicLines.push({ ...line, at: new Date().toISOString() }); workshop?.social?.heard?.(line); } }); }
    const format = workshop?.format === 'modern' ? 'modern' : (opts.format === 'modern' ? 'modern' : 'commander');
    const formatSpec = FORMAT_SPECS[format] ?? FORMAT_SPECS.commander;
    // A box of its own for each game: a match deals one pinned pilot many times, and a closed box stays closed.
    if (workshop?.pilot?.mailbox) g.mailbox = createAgentMailbox({ number });
    if (workshop) g.workshop = { id: workshop.deck.id, deck_id: workshop.deck.deckId ?? null, format, version: workshop.deck.version, name: workshop.deck.name,
      commanders, deck_memory: deckMemoryMeta, ...(matchup && { matchup }),
      // Four-player Commander (2026-12-21): each seat's commander by player name, for the pod board.
      ...(podSeats && { podCommanders: Object.fromEntries([['Steve', workshop.deck.draft.commander],
        ...podSeats.map(p => [p.player, p.deck.draft?.commander ?? ''])]) }) };
    changed();

    /**
     * Both seats' loops, side by side (Steve vs. Steven). Each has its own bridge, record, ledger, Warden and control;
     * the pair watch is the only thing they share. The first failure or a stall aborts both: loops stop at their next
     * decision, and after a grace period the bridges are closed so a loop waiting on the other seat is released.
     */
    async function playPair({ shared, table }) {
      const watch = createPairWatch({ stallMs: pairStallMs });
      let closer = null;
      const closeSoon = (ms) => { if (!closer) closer = setTimeout(() => { table?.close?.().catch(() => {}); }, ms); };
      const steveControl = shared.control;
      const wrap = (seat, control) => {
        const shouldStop = () => Boolean(control.shouldStop?.()) || Boolean(watch.aborted);
        return {
          ...control,
          onEvent(type, data) { if (type === 'decision' || type === 'pending') watch.active(seat); control.onEvent?.(type, data); },
          shouldStop,
        };
      };
      const s = g.steven;
      const stevenControl = {
        onEvent(type, data) {
          if (type === 'observation') { s.seatBoard = data.observation.board; s.seatState = { turn: data.observation.turn, phase: data.observation.phase, step: data.observation.step }; s.ledger = data.ledger; }
          if (type === 'pending') { s.pending = { context: data.p.context, message: data.p.message }; s.ledger = data.ledger; }
          if (type === 'decision') { s.decisions.push(data.row); if (s.decisions.length > 8) s.decisions.shift(); s.totals = data.totals; s.ledger = data.ledger; }
          if (type === 'speech-history') g.publicLog?.hear('Steven', data.text);
          if (type === 'speech-history') s.narration = [...s.narration, ...(data.narration ?? [])].slice(-12);
          if (type === 'plan') { s.plans.push(data.row); if (s.plans.length > 4) s.plans.shift(); s.ledger = data.ledger; }
          changed();
        },
        shouldStop: () => g.stop_requested,
      };
      const stall = setInterval(() => {
        // A pause or a pending review is Brad's, not a stall.
        if (g.paused_at != null || g.proposal) { watch.active('steve'); watch.active('steven'); return; }
        if (watch.checkStall()) { log(`Steve vs. Steven stalled: ${watch.aborted.reason}`); release(); changed(); closeSoon(0); }
      }, 30000);
      const run = (seat, promise) => promise.then((res) => ({ res }), (error) => ({ error })).then((out) => {
        const kind = classifyFailure({ error: out.error, endReason: out.res?.endReason });
        if (kind && kind !== 'stopped') {
          watch.abort(seat, kind, out.error?.message ?? `ended with ${out.res.endReason}`);
          release();
          closeSoon(20000);
        }
        return out;
      });
      const his = { deckId: workshop.opponent.deckId ?? workshop.opponent.id, branch: memoryBranch, revision: across?.pinnedRevision ?? 0 };
      const remembers = Boolean(across && !across.emptyMemory);
      let hisIntent = [];
      if (remembers && deckMemoryItems) {
        try { hisIntent = designIntentFrom(deckMemoryItems(his)); } catch (e) { log(`Deck design intent unavailable: ${e.message}`); }
      }
      const hisLibrary = across ? across.library : library;
      // The loser of a match's last game starts the next one (seat-match.mjs); XMage knows the players by name.
      const first = { steve: 'Steve', guest: 'Steven' }[workshop.first] ?? null;
      const stevenArgs = {
        ...shared, seatName: 'Steven', bridge: bridgeFactory(table.stevenUrl), record: stevenRecord, control: wrap('steven', stevenControl),
        callModel: remembering(across?.pilot.call ?? workshop.pilot?.call ?? callModel, workshop.social?.guest), ...(across && { knowledgeRevisions: across.library.map(({ id, revision }) => ({ id, revision })) }),
        first, deckId: his.deckId, deckRevision: workshop.opponent.version ?? null, deckMemoryRevision: his.revision,
        // His deck memory only when his chair asked for it, and only his own deck's. His games are never filed.
        recall: remembers && recall
          ? (text, extra = {}) => recall(text, { ...extra, deckId: workshop.opponent.deckId, memoryBranch, pinnedRevision: his.revision, currentDeckCards: workshop.opponent.currentDeckCards, recallConfig })
          : async () => ({ memories: [], branch: 'steven', revision: 0 }),
        designIntent: hisIntent, // Never Steve's deck design (environment 58).
        matchup: JSON.parse(fs.readFileSync(path.join(stevenRecord.folder, 'meta.json'), 'utf8')).matchup ?? null,
        // His own list and Steve's as the opponent's (the shared ones are Steve's view).
        deckList: workshop?.opponent?.draft ?? null, opponentCards: workshop?.deck?.draft?.cards ?? [],
        sideboard: workshop?.opponent?.draft?.sideboard ?? [], calibration: false,
        readTerminal: table.stevenTerminalFile ? () => readTerminalEvidence(table.stevenTerminalFile) : null,
        readEnding: (since) => readBridgeEnding(bridgeLogFile(STEVEN_PORT), { since }),
        recallKnowledge: shared.recallKnowledge ? (args) => recallKnowledge({ ...args, gameId: stevenRecord.id, library: hisLibrary, weights: recallConfig?.knowledgeWeights ?? null }) : null,
      };
      const [steve, steven] = await Promise.all([
        run('steve', playGame({ ...shared, first, seatName: 'Steve', control: wrap('steve', steveControl) })),
        run('steven', playGame(stevenArgs)),
      ]);
      clearInterval(stall);
      if (closer) clearTimeout(closer);
      // A seat whose game "ended" with no events never really ran (an old bridge answering): a bridge failure.
      for (const [seat, out] of [['steve', steve], ['steven', steven]]) {
        if (out.res && !out.res.events && out.res.endReason === 'game_over') {
          out.error = new Error(`${seat === 'steve' ? 'Steve' : 'Steven'}'s bridge answered for a game that was already over.`);
          watch.abort(seat, 'bridge', out.error.message);
        }
      }
      const outcome = matchOutcome({ matchId: record.id,
        seats: { steve: { endReason: steve.res?.endReason, error: steve.error }, steven: { endReason: steven.res?.endReason, error: steven.error } },
        aborted: watch.aborted });
      g.match = outcome.steve;
      // Both records are kept either way. An incomplete match has no winner, so nothing scores it as a loss.
      const finish = (rec, out, block) => {
        if (!out.res) {
          fs.writeFileSync(path.join(rec.folder, 'failed.json'), `${JSON.stringify({ failed_at: new Date().toISOString(), error: out.error?.message ?? 'unknown', match: block }, null, 2)}\n`);
          return null;
        }
        const result = { end_reason: out.res.endReason, winner: outcome.complete ? out.res.winner : null, events: out.res.events,
          ...(out.res.terminal && { terminal: out.res.terminal }), match: block };
        rec.finish({ ...result, totals: finishTotals(out.res.totals), ...(out.res.ledger ? { ledger: out.res.ledger } : {}), ...(out.res.attempts && { attempts: out.res.attempts }) });
        return result;
      };
      g.result = finish(record, steve, outcome.steve);
      s.result = finish(stevenRecord, steven, outcome.steven);
      if (steve.res) { g.ledger = steve.res.ledger; g.totals = steve.res.totals; }
      s.status = steven.res ? 'finished' : 'failed';
      s.error = steven.error?.message ?? null;
      g.status = steve.res ? 'finished' : 'failed';
      g.error = outcome.complete ? null : outcome.steve.failure_kind === 'stopped' ? 'Match stopped from the cockpit.'
        : `Match incomplete: ${outcome.steve.reason} (${outcome.steve.failed_seat ?? '?'} seat, ${outcome.steve.failure_kind}).`;
      changed();
      // Only Steve's game is filed, and only a complete match.
      if (outcome.complete && opts.file && fileGame && steve.res.events > 0) {
        try { g.filed = await fileGame(g.id, { recap: !workshop?.batchId, automatic: true }); } catch (e) { g.filed = { ok: false, error: e.message }; }
        changed();
      }
    }

    /** Steve's loop and Brad's chair, side by side. Brad's thinking time is never a stall. */
    async function playAcross({ shared, table, patient }) {
      let lost = null;
      // A match says which seat lost the last game (seat-match.mjs); XMage knows the players by name.
      const firstName = workshop?.first === 'steve' ? 'Steve' : workshop?.first === 'guest' ? guest : null;
      g.brad = createHumanSeat({ bridge: bridgeFactory(table.stevenUrl, ...patient), name: guest, prefs: playPrefs, onChange: playChanged, number, first: firstName, onLog: text => g.publicLog?.hear(guest, text),
        onMove: row => fs.appendFileSync(path.join(g.folder, 'brad-moves.jsonl'), `${JSON.stringify(row)}\n`) });
      const chair = g.brad.run().catch(error => { lost = error; log(error.message); return table.endMatch?.().catch(() => {}); });
      let res, open = null;
      // Which questions were still open when the game ended, read before anything lets go of them.
      const note = () => { open ??= { at: Date.now(), asked: { guest: g.brad.askedAt(), steve: g.mailbox?.pending()?.asked_at ?? null } }; };
      // Once that chair sees the game end, an agent still thinking as Steve would be answering nobody.
      const clock = setInterval(() => {
        const open = { steve: g.mailbox?.pending()?.asked_at, guest: guest === 'Brad' ? null : g.brad.askedAt() };
        const seat = ['steve', 'guest'].find(s => open[s] && Date.now() - open[s] >= agentQuietMs);
        if (!seat || g.quiet || g.conceded || g.stop_requested) return;
        g.quiet = seat;
        log(`${seat === 'steve' ? 'Steve' : guest} left a question open too long; ending this game.`);
        table.endMatch?.().catch(() => {});
        g.brad.finish();
        g.mailbox?.cancel('This seat went quiet, so the game is over.');
      }, Math.min(5000, agentQuietMs / 4));
      void chair.then(() => { note(); g.mailbox?.cancel('The game is over.'); });
      try { res = await playGame({ ...shared, first: firstName }); } finally {
        clearInterval(clock);
        note();
        g.brad.finish();
        g.mailbox?.cancel('The game is over.');
        await Promise.race([chair, delay(3000)]);
        if (!g.quiet && !g.conceded && !g.stop_requested) g.quiet = quietSeat({ log: g.brad.view().log, guest, ...open });
      }
      // Without his chair the game had one player: keep the trace, never a winner.
      if (lost && !g.stop_requested) throw lost;
      return res;
    }

    g.done = (async () => {
      let table = null;
      try {
        if (opts.launch && (versusSteven || versusBrad)) {
          // Steve vs. Steven: Steve's bridge hosts, Steven's joins by table id, and the match starts once both sit.
          // Against Brad, the second bridge is Brad's chair.
          const lists = path.join(path.dirname(record.folder), 'workshop-lists');
          table = await openPair({
            deckType: formatSpec.deckType, gameType: formatSpec.gameType,
            terminalFile: path.resolve(record.folder, 'terminal-evidence.json'),
            stevenTerminalFile: stevenRecord ? path.resolve(stevenRecord.folder, 'terminal-evidence.json') : '',
            ...(versusBrad && { guest }),
            deckFile: workshop.files?.deck.file ?? prepareWorkshopDeck(workshop.deck, lists),
            opponentFile: workshop.files?.opponent.file ?? prepareWorkshopDeck(workshop.opponent, lists),
            log: (m) => { g.starting = m; changed(); },
          });
          opts.bridge = table.url;
          liveTable = table;
          if (table.bridge) { record.amend?.(table.bridge); stevenRecord?.amend?.(table.bridge); }
          g.status = 'running';
          if (g.steven) g.steven.status = 'running';
          changed();
        } else if (opts.launch) {
          // Opened from the cockpit: open the XMage table and seat Steve first.
          table = await openTable({
            deck: opts.deck,
            opponentDeck: opts.opponent_deck || 'selesnya-landfall',
            deckType: workshop ? formatSpec.deckType : opts.deck_type || 'Constructed - Freeform',
            ...(workshop && { gameType: workshop.pod?.length ? COMMANDER_POD_GAME : formatSpec.gameType,
              ...(workshop.pod?.length && { pod: workshop.pod, opponentName: workshop.opponentName }),
              terminalFile: path.resolve(record.folder, 'terminal-evidence.json'),
              deckFile: workshop.files?.deck.file ?? prepareWorkshopDeck(workshop.deck, path.join(path.dirname(record.folder), 'workshop-lists')),
              opponentFile: workshop.files?.opponent.file ?? prepareWorkshopDeck(workshop.opponent, path.join(path.dirname(record.folder), 'workshop-lists')) }),
            log: (m) => { g.starting = m; changed(); },
          });
          opts.bridge = table.url;
          liveTable = table;
          if (table.bridge) record.amend?.(table.bridge);
          g.status = 'running';
          changed();
        }
        // Steve's call blocks while Brad thinks, so it may wait far longer than the usual half hour.
        const patient = versusBrad ? [{ timeoutMs: 12 * 60 * 60 * 1000 }] : [];
        const bridge = bridgeFactory(opts.bridge, ...patient);
        const control = controlFor(g);
        const gameRecall = workshop
          ? (baseline
            ? async () => ({ memories: [], branch: memoryBranch, revision: 0 })
            : (recall ? (text, extra = {}) => recall(text, { ...extra, deckId: workshop.deck.deckId, memoryBranch, pinnedRevision, currentDeckCards: workshop.deck.currentDeckCards, recallConfig }) : null))
          : (recall ? (text, extra = {}) => recall(text, { ...extra, recallConfig }) : null);
        // Environment 58: Brew design intent from the pinned deck memory; none in an empty-memory run.
        let designIntent = [];
        if (workshop && !baseline && deckMemoryItems) {
          try {
            designIntent = designIntentFrom(deckMemoryItems({ deckId: workshop.deck.deckId ?? workshop.deck.id, branch: memoryBranch, revision: pinnedRevision }));
          } catch (e) { log(`Deck design intent unavailable: ${e.message}`); }
        }
        const shared = {
          designIntent,
          bridge, callModel: remembering(g.mailbox?.ask ?? workshop?.pilot?.call ?? callModel, workshop?.social?.steve), record, mode: opts.mode, temperature: opts.temperature, maxTokens: opts.max_tokens, log, control, recall: gameRecall,
          captureVisibleState: Boolean(workshop), commander: Boolean(workshop), format,
          stackDelayMs: opts.run_mode === 'benchmark' ? 0 : 500,
          sideboard: workshop?.deck?.draft?.sideboard ?? [],
          promptMode, retrievalMode, policyMode, knowledgeRouting,
          deckIntel, deckList: workshop?.deck?.draft ?? null,
          // Environment 97: what a "choose a card name" prompt offers instead of every card in Magic.
          opponentCards: [workshop?.opponent, ...(workshop?.pod ?? []).map(s => s.deck)].flatMap(d => [...(d?.draft?.cards ?? []), ...(d?.draft?.commander ? [{ name: d.draft.commander, count: 1 }] : [])]),
          tactical: tacticalMode(opts.tactical_review),
          deckId: workshop?.deck?.deckId ?? workshop?.deck?.id ?? null,
          deckRevision: workshop?.deck?.version ?? null,
          readTerminal: table?.terminalFile ? () => readTerminalEvidence(table.terminalFile) : null,
          // Environment 45: the bridge's log holds the ending its exit takes from us (bridge-ending.mjs).
          readEnding: (since) => readBridgeEnding(bridgeLogFile(new URL(opts.bridge).port || 19000), { since }),
          deckMemoryRevision: pinnedRevision, knowledgeRevisions,
          context: recallConfig?.context ?? null, scheduler: workshop ? 'shadow' : 'off',
          sequences: workshop?.sequences === true, pinnedPrompts: workshop?.pinnedPrompts, calibration: opts.calibration === true, matchup,
          recallKnowledge: recallKnowledge ? (args) => recallKnowledge({ ...args, gameId: g.id, library, weights: recallConfig?.knowledgeWeights ?? null }) : null,
          rules: rulesData ? (p, options) => rulesBlock(rulesData, p, options) : null,
        };
        if (versusSteven) { await playPair({ shared, table }); return; }
        const res = versusBrad ? await playAcross({ shared, table, patient }) : await playGame(shared);
        // XMage records events from the first draw on; a game that "ended" with none never ran here. It may be an old
        // bridge answering for a finished game. Never record a winner for it, and never file it.
        if (!res.events && res.endReason === 'game_over') {
          throw new Error('The game ended before XMage recorded anything: the bridge answered for a game that was already over. Not recorded or filed; deal again.');
        }
        g.result = { end_reason: res.endReason, winner: res.winner, events: res.events, ...(res.modelError && { model_error: res.modelError }), ...(res.terminal && { terminal: res.terminal }), ...(g.quiet && { quiet: g.quiet }) };
        g.ledger = res.ledger;
        record.finish({ ...g.result, totals: finishTotals(res.totals), ...(res.ledger ? { ledger: res.ledger } : {}), ...(res.attempts && { attempts: res.attempts }) });
        g.totals = res.totals;
        // No post-game "did he follow it?" check (retired 2026-12-15, Brad: "that's theater"; lessons.mjs).
        g.status = 'finished';
        changed();
        const canFile = workshop
          ? res.events > 0 && ['game_over', 'player_dead'].includes(res.endReason)
          : !['stopped', 'numeric_recovery_stopped', 'model_unreachable'].includes(res.endReason);
        if (opts.file && fileGame && canFile) {
          try { g.filed = await fileGame(g.id, { recap: !workshop?.batchId, automatic: true }); } catch (e) { g.filed = { ok: false, error: e.message }; }
          changed();
        }
      } catch (e) {
        g.status = 'failed';
        g.error = e.message;
        // A game that failed has no result.json, so the summary never counts it.
        if (!g.result) fs.writeFileSync(path.join(g.folder, 'failed.json'), `${JSON.stringify({ failed_at: new Date().toISOString(), error: e.message }, null, 2)}\n`);
        // Steve vs. Steven: Steven's record is kept too, marked with the same failure.
        if (g.steven && !g.steven.result && !fs.existsSync(path.join(g.steven.folder, 'failed.json'))) {
          g.steven.status = 'failed';
          g.steven.error = e.message;
          fs.writeFileSync(path.join(g.steven.folder, 'failed.json'), `${JSON.stringify({ failed_at: new Date().toISOString(), error: e.message,
            match: { id: g.id, seat: 'steven', status: 'incomplete', reason: e.message, failed_seat: null, failure_kind: classifyFailure({ error: e }), attribution: 'match_setup' } }, null, 2)}\n`);
        }
        changed();
      } finally {
        liveTable = null;
        try { await table?.close(); }
        finally { g.busy = false; }
      }
    })();
    return snapshot();
  }

  /** What a prompt offered, in words. */
  const optionNames = p => [...new Set((p?.choices ?? []).map(c => c.name ?? c.description).filter(Boolean))];

  /** The Play page's whole view: Brad's own seat, and only what he could tell about Steve by looking at him. */
  // Numbered, because the reply to a click can reach the page after a newer update did. Clock-based, so a restart still counts up.
  let playSeq = 0;
  function playSnapshot() {
    const g = game?.opts.opponent === 'brad' ? game : null;
    return {
      seq: playSeq = Math.max(playSeq + 1, Date.now()), busy: Boolean(game?.busy), prefs: { ...playPrefs },
      game: g ? { id: g.id, status: g.status, error: g.error, starting: g.starting ?? null, result: g.result, ...(g.quiet && { quiet: g.quiet }), model: g.model,
        deck: g.opts.deck, brad_deck: g.opts.opponent_deck, format: g.workshop?.format ?? null, conceded: Boolean(g.conceded), ...(g.mailbox && { agent: true }), ...(g.opts.opponent_name && { opponent_name: g.opts.opponent_name }) } : null,
      seat: g?.brad?.view() ?? null,
      steve: g ? { thinking: g.status === 'running' && (g.pending_n != null || Boolean(g.upcoming)), frozen: Boolean(g.frozen), held: g.upcoming?.held ? g.upcoming.n : null,
        last: g.decisions.findLast(row => row.decided_by !== 'auto')?.n ?? null, flags: g.flags ?? [] } : null,
    };
  }

  function needAcross() {
    if (game?.opts.opponent !== 'brad') throw new Error('You aren’t in a game with Steve.');
    return game;
  }
  const across = {
    snapshot: playSnapshot,
    /** Steve's own question, for the agent answering as him. It holds his hand, so it is never part of the page's view. */
    brain() {
      const g = game?.opts.opponent === 'brad' ? game : null;
      const mailbox = g?.mailbox;
      return { game: g ? { id: g.id, status: g.status, error: g.error, starting: g.starting ?? null, result: g.result, ...(g.quiet && { quiet: g.quiet }), deck: g.opts.deck, opponent_deck: g.opts.opponent_deck,
        opponent_name: g.opts.opponent_name ?? 'Brad', agent: Boolean(mailbox) } : null, ask: mailbox?.pending() ?? null };
    },
    think(id, content) {
      const mailbox = needAcross().mailbox;
      if (!mailbox) throw new Error('Steve has his own brain in this game.');
      mailbox.answer(id, content);
      return { answered: id };
    },
    act(id, reply) { const g = needAcross(); if (!g.brad) throw new Error('Your seat isn’t ready yet.'); g.brad.act(id, reply); return playSnapshot(); },
    prefs({ every, stops } = {}) {
      if (every != null) playPrefs.every = every === true;
      if (Array.isArray(stops)) playPrefs.stops = PHASES.filter(p => stops.includes(p));
      playChanged();
      return playSnapshot();
    },
    freeze(on) { const g = needAcross(); g.frozen = on === true; const w = thaw; thaw = null; w?.(); changed(); return playSnapshot(); },
    /** Behind the curtain, asked for only while Peek is open: his hand, the move he's about to make, and his last ones. */
    peek() {
      const g = needAcross();
      const hand = (g.seatBoard ?? g.pending?.board ?? []).find(p => p.is_you)?.hand ?? [];
      return { hand: hand.map(c => c.name), upcoming: g.upcoming ?? null, plan: g.ledger ? renderLedger(g.ledger) : '',
        decisions: g.decisions.filter(row => row.decided_by !== 'auto').slice(-20).reverse().map(row => ({ ...brief(row), options: optionNames(row) })) };
    },
    /** Marks one decision with a note, in the game's folder. The full prompt stays in decisions.jsonl under the same number. */
    flag({ n, kind = '', note = '' } = {}) {
      const g = needAcross();
      const row = g.decisions.find(d => d.n === n);
      const next = g.upcoming?.n === n ? g.upcoming : null;
      if (!row && !next) throw new Error('That decision is no longer here to flag.');
      const b = row ? brief(row) : next;
      const v = g.brad?.view();
      const entry = { at: new Date().toISOString(), n, kind: String(kind).slice(0, 40), note: String(note).trim().slice(0, 1000), turn: b.turn, context: b.context, asked: b.message,
        move: row ? b.move : next.what, why: b.why, options: optionNames(row).length ? optionNames(row) : next?.options ?? [], made: Boolean(row),
        table: { turn: v?.turn, phase: v?.phase, step: v?.step, stack: v?.stack, combat: v?.combat, board: v?.board } };
      fs.appendFileSync(path.join(g.folder, 'flags.jsonl'), `${JSON.stringify(entry)}\n`);
      const { table: _, options: _o, ...kept } = entry;
      g.flags = [...(g.flags ?? []).filter(f => f.n !== n), kept];
      playChanged();
      return playSnapshot();
    },
    async concede() {
      const g = needAcross();
      if (g.status !== 'running' || !g.brad) throw new Error('No game is being played.');
      await g.brad.concede();
      g.conceded = true;
      g.frozen = false; const w = thaw; thaw = null; w?.();
      return playSnapshot();
    },
  };

  function needCoaching() {
    if (!game || game.status !== 'running') throw new Error('No game is being played.');
    if (game.opts.run_mode !== 'coaching') throw new Error(`This is a ${game.opts.run_mode} game; only coaching games can be stepped or reviewed.`);
  }

  function needPausable(expectedGame) {
    if (expectedGame != null && expectedGame !== game?.id) throw new Error('The live game has changed.');
    if (!game || game.status !== 'running' || game.stop_requested) throw new Error('No game is being played.');
    if (game.opts.run_mode === 'benchmark') throw new Error('Benchmark games run without pausing.');
  }

  return {
    snapshot,
    start,
    current: () => game,
    across,
    pause(expectedGame) { needPausable(expectedGame); game.paused = true; game.step_once = false; changed(); return snapshot(); },
    resume(expectedGame) { needPausable(expectedGame); game.paused = false; game.step_once = false; release(); changed(); return snapshot(); },
    step() { needCoaching(); game.paused = true; game.step_once = true; release(); changed(); return snapshot(); },
    setReview(on) { needCoaching(); game.review_mode = game.opts.calibration || Boolean(on); changed(); return snapshot(); },
    stop() {
      if (!game || game.status !== 'running') throw new Error('No game is being played.');
      game.stop_requested = true;
      // End the match in XMage now (2026-12-23). A loop waiting on the bridge, such as one seat of Steve vs. Steven
      // waiting for the other, wakes to the game's end and stops; the CPU seats stop playing too.
      liveTable?.endMatch?.().catch(() => {});
      release();
      { const w = thaw; thaw = null; w?.(); }
      game.brad?.finish();
      game.mailbox?.cancel();
      reviewWaiter?.({ action: 'approve' });
      changed();
      return snapshot();
    },
    /** Brad's verdict on the proposal waiting for him: approve, reconsider (with a note) or override (with a reply). */
    decide(verdict = {}) {
      needCoaching();
      if (!game.proposal || !reviewWaiter) throw new Error('Nothing is waiting for your review.');
      checkCoachTarget(game, verdict.target);
      const action = String(verdict.action || '');
      if (!['approve', 'reconsider', 'override'].includes(action)) throw new Error('action must be approve, reconsider or override');
      if (action === 'approve' && game.proposal.failed) throw new Error('Steve has no legal move to approve; pick one yourself.');
      let out = { action };
      if (action === 'reconsider') {
        if (game.proposal.failed) throw new Error('Steve has no move to reconsider; pick one yourself.');
        out.note = String(verdict.note || '').slice(0, 600);
        if (out.note.trim()) game.coach_notes.push({ at: new Date().toISOString(), text: out.note.trim(), n: game.proposal.n });
      }
      if (action === 'override') {
        const reply = verdict.reply && typeof verdict.reply === 'object' ? verdict.reply : null;
        const v = reply ? validateReply(reply, game.pending) : { ok: false, error: 'give the move as a reply, like {"choice": "p13"}' };
        if (!v.ok) throw new Error(v.error);
        out = { action, reply, why: String(verdict.why || '').slice(0, 300) };
      }
      const resolve = reviewWaiter;
      reviewWaiter = null;
      resolve(out);
      return snapshot();
    },
    /** What a decision looked like to Steve: the exact observation, for the Table's inspector. */
    observation() {
      if (!game?.pending) return null;
      return renderDecision(game.pending);
    },
    addChat(entry) { if (game) { game.chat.push({ at: new Date().toISOString(), ...entry }); changed(); } },
    /**
     * Brad talks with Steve during a game. Both lines go to the game's coach.jsonl at the game turn and decision
     * they were said at. In a coaching game Brad's words reach Steve's next decisions as "Brad, your coach, said";
     * in an autonomous game they don't; a benchmark game is unassisted, so it has no chat.
     */
    async chat(message, target = null) {
      const text = String(message || '').trim().slice(0, 1200);
      if (!text) throw new Error('Say something first.');
      if (!game || game.status !== 'running') throw new Error('No game is being played.');
      if (game.opts.run_mode === 'benchmark') throw new Error('This is a benchmark game: unassisted, so no chat. Start a coaching or autonomous game to talk.');
      if (!talk) throw new Error('Chat is not connected.');
      if (game.talking) throw new Error('Steve is still answering.');
      const g = game;
      checkCoachTarget(g, target);
      const at = { turn: Number(/^T(\d+)/u.exec(g.pending?.context || '')?.[1]) || null,
        decision_n: g.proposal?.n ?? g.pending_n ?? null, attempt_n: g.proposal?.attempt ?? null };
      const line = (entry) => {
        const row = { at: new Date().toISOString(), ...at, ...entry };
        g.chat.push(row);
        fs.appendFileSync(path.join(g.folder, 'coach.jsonl'), `${JSON.stringify(row)}\n`);
        changed();
        return row;
      };
      line({ who: 'brad', text });
      // Actionable coaching triggers a planner review (this game only — never persistent memory or knowledge).
      if (g.opts.run_mode === 'coaching' && isActionableCoaching(text)) {
        (g.pending_coach_planning ||= []).push(text);
      }
      g.talking = true;
      changed();
      try {
        const parts = [];
        if (g.pending) {
          const paying = paymentLines(g.pending);
          if (paying.length) parts.push(`=== PAYING ===\n${paying.join('\n')}`);
          parts.push(renderDecision(g.pending, { recent: g.recent || '' }));
        }
        if (g.ledger) parts.push(renderLedger(g.ledger));
        if (g.proposal && !g.proposal.failed) {
          parts.push(`Your current proposed move (waiting for Brad): ${g.proposal.describe}${g.proposal.why ? ` — "${g.proposal.why}"` : ''}`);
        }
        const table = parts.filter(Boolean).join('\n\n');
        const res = await talk({ id: g.id, workshop: g.workshop, game: { deck: g.opts.deck, opponent_deck: g.opts.opponent_deck, mode: g.opts.mode, run_mode: g.opts.run_mode }, message: text, table });
        g.talking = false;
        line({ who: 'steve', text: res.reply, reaction: res.reaction ?? null });
        return snapshot();
      } finally {
        if (g.talking) {
          g.talking = false;
          changed();
        }
      }
    },
    history(id, { includeFinalLedger = false } = {}) {
      const folder = id ? path.join(dir || gamesDir(), id) : game?.folder;
      if (!folder || !fs.existsSync(folder)) return null;
      const read = (name) => (fs.existsSync(path.join(folder, name)) ? fs.readFileSync(path.join(folder, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
      const metaPath = path.join(folder, 'meta.json');
      const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
      const memoryPin = meta.workshop?.deck_memory ?? null;
      const table = { deck: meta.deck, opponent: meta.opponent_deck, commanders: meta.workshop?.commanders, matchup: meta.workshop?.matchup,
        ...(meta.pod?.seats && { podCommanders: Object.fromEntries([['Steve', meta.workshop?.commanders?.steve ?? ''], ...meta.pod.seats.map(s => [s.player, s.commander ?? ''])]) }) };
      const resultPath = path.join(folder, 'result.json');
      const finalLedger = includeFinalLedger && fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')).ledger ?? null : null;
      return { id: path.basename(folder), memoryPin, table, ...(includeFinalLedger && { finalLedger }),
        decisions: read('decisions.jsonl'), plans: read('plans.jsonl'), events: read('events.jsonl'),
        observations: read('observations.jsonl'), coach: read('coach.jsonl'), recalls: read('recall.jsonl'), memory_use: read('memory-use.jsonl') };
    },
    planningOn: () => Boolean(game && PLANNING_MODES.has(game.opts.mode)),
  };
}
