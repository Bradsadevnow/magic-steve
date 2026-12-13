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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createBridge } from './bridge.mjs';
import { createGameRecord, gamesDir } from './record.mjs';
import { playGame, finishTotals } from './play.mjs';
import { MODES, TABLE_ENV_VERSION, systemPrompt, renderDecision, renderBoard, validateReply, PLANNING_MODES, targetsSelf } from './decide.mjs';
import { renderLedger, openFlags } from './plans.mjs';
import { describeMove } from './file-game.mjs';
import { openTable as defaultOpenTable } from './launch.mjs';

export const RUN_MODES = ['benchmark', 'autonomous', 'coaching'];

/** Brad reviews real moves only (2026-12-13): a pass (no attackers and no blockers included) or a land drop goes straight in. */
export function skipsReview(move, p) {
  if (!move) return false;
  if (move.verb === 'mtg_pass') return true;
  const picked = (p?.choices || []).find((ch) => String(ch.id ?? ch.index) === String(move.args?.choice));
  return picked?.action === 'land';
}
const KEEP_DECISIONS = 40;

const defaultOpts = {
  mode: 'planning', run_mode: 'benchmark', temperature: 0.2, max_tokens: 300, opponent: 'cpu', opponent_deck: null,
  deck: 'boros-aggro', bridge: 'http://localhost:19000/mcp', file: false, launch: false,
};

/** A decision, cut down for the Table: what was asked, what happened, and why. */
export function brief(row) {
  const ok = [...(row.attempts || [])].reverse().find((a) => ['ok', 'reconsider', 'overridden'].includes(a.result));
  return {
    n: row.n, turn: row.turn, context: row.context, message: row.message, outcome: row.outcome, decided_by: row.decided_by,
    move: row.decided_by === 'auto' ? 'passed' : row.brad_move && row.decided_by === 'brad' ? `Brad: ${describeMove({ ...row, attempts: [{ result: 'ok', move: row.brad_move }] })}` : describeMove(row),
    why: ok?.parsed?.why || '', serves: row.serves ?? null, plan_check: row.plan_check ?? null, coaching: row.coaching ?? null,
    attempts: (row.attempts || []).length, think_ms: row.think_ms ?? null,
  };
}

/**
 * createMagicRuntime({ onUpdate, fileGame, callModel, resolveModel, bridgeFactory, dir })
 *   onUpdate(snapshot)   called whenever the table changes (the server broadcasts it)
 *   fileGame(id)         the postgame, run by the server after a game when `file` is set
 *   callModel            async ({ messages, temperature, maxTokens }) -> { content, usage }
 *   mind                 the per-game game mind (Brad, 2026-12-13): reset() when a game starts -> state, and
 *                        async appraise({ id, turn, text, game }) -> { appraisal, state } when a game turn ends.
 *                        Never awaited by the game; decisions never see it. Absent: no in-game mind.
 *   talk                 async ({ id, game, message, table }) -> { reply, reaction }: one chat turn through the
 *                        governed pipeline (debrief.mjs talkAtTable). Chat never acts and never touches the ledger.
 */
export function createMagicRuntime({
  onUpdate = () => {}, fileGame = null, callModel, resolveModel = async () => 'unknown', bridgeFactory = (url) => createBridge({ url }),
  dir = null, log = () => {}, openTable = defaultOpenTable, talk = null, mind = null,
} = {}) {
  let game = null;          // the live game, or the last one to finish
  let waiter = null;        // resolves when a paused game may go on
  let reviewWaiter = null;  // resolves with Brad's verdict on a proposal

  const release = () => { const w = waiter; waiter = null; w?.(); };
  const changed = () => { try { onUpdate(snapshot()); } catch { /* a viewer never stops a game */ } };

  function snapshot() {
    if (!game) return { active: false, game: null };
    const p = game.pending;
    return {
      active: game.status === 'starting' || game.status === 'running',
      game: {
        id: game.id, status: game.status, error: game.error, starting: game.starting ?? null, filed: game.filed ?? null, mode: game.opts.mode, run_mode: game.opts.run_mode,
        temperature: game.opts.temperature, opponent: game.opts.opponent, opponent_deck: game.opts.opponent_deck, deck: game.opts.deck,
        model: game.model, started_at: game.started_at, result: game.result,
      },
      controls: { paused: game.paused, review: game.review_mode, coaching: game.opts.run_mode === 'coaching', talking: Boolean(game.talking) },
      pending: p ? {
        context: p.context, message: p.message, action_type: p.action_type, response_type: p.response_type,
        choices: p.choices || [], board: p.board || null, stack: p.stack || [], combat: p.combat || [],
        incoming_attackers: p.incoming_attackers || [], min: p.min ?? null, max: p.max ?? null, items: p.items || null,
      } : null,
      proposal: game.proposal,
      ledger: game.ledger ? { text: renderLedger(game.ledger), entries: game.ledger.entries, flags: openFlags(game.ledger) } : null,
      decisions: game.decisions.map(brief),
      plans: game.plans.slice(-6).map((r) => ({ n: r.n, turn: r.turn, outcome: r.outcome, applied: r.applied, rejected: r.rejected })),
      chat: game.chat,
      mind: { state: game.mind.state, moves: game.mind.moves.slice(-12) },
      totals: game.totals ? { decisions: game.totals.decisions, asked: game.totals.asked, model_calls: game.totals.model_calls,
        tokens: game.totals.prompt_tokens + game.totals.completion_tokens, turns: game.totals.turns, planning: game.totals.planning ?? null } : null,
    };
  }

  /** The game mind reads each finished game turn, one at a time, beside the game. Each move goes to mind.jsonl. */
  function readTurn(g, { turn, history }) {
    if (!mind?.appraise || !String(history || '').trim()) return;
    g.mind_queue = g.mind_queue.then(async () => {
      const started = Date.now();
      let row;
      try {
        const res = await mind.appraise({ id: g.id, turn, text: history,
          game: { deck: g.opts.deck, opponent_deck: g.opts.opponent_deck, mode: g.opts.mode, run_mode: g.opts.run_mode } });
        const a = res?.appraisal || {};
        row = { at: new Date().toISOString(), turn, status: a.status ?? null, reaction: a.reaction ?? null, secondary: a.secondaryReaction ?? null,
          intensity: a.intensity ?? null, situation: a.situation ?? '', state: res?.state ?? null, ms: Date.now() - started, usage: a.usage ?? null };
      } catch (e) {
        row = { at: new Date().toISOString(), turn, status: 'failed', error: e.message, ms: Date.now() - started };
      }
      fs.appendFileSync(path.join(g.folder, 'mind.jsonl'), `${JSON.stringify(row)}\n`);
      g.mind.moves.push(row);
      if (row.state) g.mind.state = row.state;
      changed();
    });
  }

  /** The hooks playGame calls. Benchmark and autonomous games only get the viewing and stop hooks. */
  function controlFor(g) {
    const control = {
      onEvent(type, data) {
        if (type === 'pending') { g.pending = data.p; g.ledger = data.ledger; }
        if (type === 'decision') {
          g.decisions.push(data.row);
          if (g.decisions.length > KEEP_DECISIONS) g.decisions.shift();
          g.totals = data.totals;
          g.ledger = data.ledger;
          g.proposal = null;
        }
        if (type === 'plan') { g.plans.push(data.row); g.ledger = data.ledger; }
        if (type === 'turn_end') readTurn(g, data);
        changed();
      },
      shouldStop: () => g.stop_requested,
    };
    if (g.opts.run_mode !== 'coaching') return control;
    return {
      ...control,
      async beforeDecision() {
        while (g.paused && !g.step_once && !g.stop_requested) await new Promise((resolve) => { waiter = resolve; });
        g.step_once = false;   // a step lets exactly one decision through; the game stays paused for the next
      },
      coachNotes() {
        // His chat lines and his reconsider notes alike: a note written on one decision used to stay with it, so the
        // next step of the same spell (its mode, its target) never heard it (2026-12-13, Boros Charm).
        const said = [
          ...g.chat.filter((c) => c.who === 'brad').map((c) => ({ at: c.at, text: c.text })),
          ...g.coach_notes.map((c) => ({ at: c.at, text: `(asking you to reconsider) ${c.text}` })),
        ].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-3).map((c) => `- ${c.text}`);
        return said.length ? `Brad, your coach, said this game:\n${said.join('\n').slice(0, 900)}` : '';
      },
      async review({ p, row, attempt, move, why }) {
        // With review on, his real moves wait for Brad (casting, activating, attacking, blocking, targeting); so do two
        // failed answers, so Brad can pick instead of the runtime. Passes and land drops go straight in.
        if (!g.review_mode || skipsReview(move, p)) return null;
        g.proposal = {
          n: row.n, prompt: row.prompt, raw: attempt?.raw ?? null, move, why, describe: move ? describeMove({ ...row, attempts: [{ result: 'ok', move }] }) : null,
          failed: !move, attempts: row.attempts.map((a) => ({ n: a.n, result: a.result, error: a.error ?? null, raw: a.raw })),
          coaching: row.coaching ?? [], self_target: Boolean(move && targetsSelf(p, move)),
        };
        changed();
        const verdict = await new Promise((resolve) => { reviewWaiter = resolve; });
        g.proposal = null;
        changed();
        return verdict;
      },
    };
  }

  async function start(input = {}) {
    if (game && (game.status === 'starting' || game.status === 'running')) throw new Error(`Game ${game.id} is still being played.`);
    const opts = { ...defaultOpts, ...input };
    if (!MODES.includes(opts.mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
    if (!RUN_MODES.includes(opts.run_mode)) throw new Error(`run_mode must be one of ${RUN_MODES.join(', ')}`);
    opts.temperature = Number(opts.temperature);
    if (!Number.isFinite(opts.temperature)) throw new Error('temperature must be a number');
    const system = systemPrompt(opts.mode);   // fails fast on a rung that isn't built
    const model = await resolveModel();
    const record = createGameRecord({
      env_version: TABLE_ENV_VERSION, mode: opts.mode, run_mode: opts.run_mode, provider: 'local', model, temperature: opts.temperature,
      max_tokens: opts.max_tokens, thinking: false, opponent: opts.opponent, opponent_deck: opts.opponent_deck, deck: opts.deck, bridge: opts.bridge,
      system_prompt: system, system_prompt_sha: createHash('sha256').update(system).digest('hex').slice(0, 12),
    }, dir ? { dir } : {});
    game = {
      id: record.id, folder: record.folder, opts, model, record, status: opts.launch ? 'starting' : 'running', error: null, started_at: new Date().toISOString(),
      pending: null, proposal: null, ledger: null, decisions: [], plans: [], chat: [], coach_notes: [], totals: null, result: null,
      paused: opts.run_mode === 'coaching' && Boolean(input.paused), review_mode: opts.run_mode === 'coaching' && Boolean(input.review),
      step_once: false, stop_requested: false,
      mind: { state: null, moves: [] }, mind_queue: Promise.resolve(),
    };
    const g = game;
    changed();
    g.done = (async () => {
      let table = null;
      try {
        if (opts.launch) {
          // Opened from the cockpit: open the XMage table and seat Steve first.
          table = await openTable({ deck: opts.deck, log: (m) => { g.starting = m; changed(); } });
          opts.bridge = table.url;
          g.status = 'running';
          changed();
        }
        // Every game starts from a resting mind; its feelings belong to this game.
        if (mind?.reset) { try { g.mind.state = mind.reset(g.id); } catch (e) { log(`game mind reset failed: ${e.message}`); } }
        const bridge = bridgeFactory(opts.bridge);
        const control = controlFor(g);
        const res = await playGame({ bridge, callModel, record, mode: opts.mode, temperature: opts.temperature, maxTokens: opts.max_tokens, log, control });
        // XMage records events from the first draw on; a game that "ended" with none never ran here. It may be an old
        // bridge answering for a finished game. Never record a winner for it, and never file it.
        if (!res.events && res.endReason === 'game_over') {
          throw new Error('The game ended before XMage recorded anything: the bridge answered for a game that was already over. Not recorded or filed; deal again.');
        }
        g.result = { end_reason: res.endReason, winner: res.winner, events: res.events };
        record.finish({ end_reason: res.endReason, winner: res.winner, events: res.events, totals: finishTotals(res.totals), ...(res.ledger ? { ledger: res.ledger } : {}) });
        g.totals = res.totals;
        await g.mind_queue;   // the last turn's reading lands before the postgame reads the game
        g.status = 'finished';
        changed();
        if (opts.file && fileGame && res.endReason !== 'stopped') {
          try { g.filed = await fileGame(g.id); } catch (e) { g.filed = { ok: false, error: e.message }; }
          changed();
        }
      } catch (e) {
        g.status = 'failed';
        g.error = e.message;
        // A game that failed has no result.json, so the summary never counts it.
        if (!g.result) fs.writeFileSync(path.join(g.folder, 'failed.json'), `${JSON.stringify({ failed_at: new Date().toISOString(), error: e.message }, null, 2)}\n`);
        changed();
      } finally {
        await table?.close();
      }
    })();
    return snapshot();
  }

  function needCoaching() {
    if (!game || game.status !== 'running') throw new Error('No game is being played.');
    if (game.opts.run_mode !== 'coaching') throw new Error(`This is a ${game.opts.run_mode} game; only coaching games can be paused, stepped or reviewed.`);
  }

  return {
    snapshot,
    start,
    current: () => game,
    pause() { needCoaching(); game.paused = true; changed(); return snapshot(); },
    resume() { needCoaching(); game.paused = false; game.step_once = false; release(); changed(); return snapshot(); },
    step() { needCoaching(); game.paused = true; game.step_once = true; release(); changed(); return snapshot(); },
    setReview(on) { needCoaching(); game.review_mode = Boolean(on); changed(); return snapshot(); },
    stop() {
      if (!game || game.status !== 'running') throw new Error('No game is being played.');
      game.stop_requested = true;
      release();
      reviewWaiter?.({ action: 'approve' });
      changed();
      return snapshot();
    },
    /** Brad's verdict on the proposal waiting for him: approve, reconsider (with a note) or override (with a reply). */
    decide(verdict = {}) {
      needCoaching();
      if (!game.proposal || !reviewWaiter) throw new Error('Nothing is waiting for your review.');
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
    async chat(message) {
      const text = String(message || '').trim().slice(0, 1200);
      if (!text) throw new Error('Say something first.');
      if (!game || game.status !== 'running') throw new Error('No game is being played.');
      if (game.opts.run_mode === 'benchmark') throw new Error('This is a benchmark game: unassisted, so no chat. Start a coaching or autonomous game to talk.');
      if (!talk) throw new Error('Chat is not connected.');
      if (game.talking) throw new Error('Steve is still answering.');
      const g = game;
      const at = { turn: Number(/^T(\d+)/u.exec(g.pending?.context || '')?.[1]) || null, decision_n: g.decisions.at(-1)?.n ?? 0 };
      const line = (entry) => {
        const row = { at: new Date().toISOString(), ...at, ...entry };
        g.chat.push(row);
        fs.appendFileSync(path.join(g.folder, 'coach.jsonl'), `${JSON.stringify(row)}\n`);
        changed();
        return row;
      };
      line({ who: 'brad', text });
      g.talking = true;
      try {
        const table = g.pending ? `${g.pending.context || ''}\n${renderBoard(g.pending.board)}`.trim() : '';
        const res = await talk({ id: g.id, game: { deck: g.opts.deck, opponent_deck: g.opts.opponent_deck, mode: g.opts.mode, run_mode: g.opts.run_mode }, message: text, table });
        line({ who: 'steve', text: res.reply, reaction: res.reaction ?? null });
        return snapshot();
      } finally {
        g.talking = false;
      }
    },
    history(id) {
      const folder = id ? path.join(dir || gamesDir(), id) : game?.folder;
      if (!folder || !fs.existsSync(folder)) return null;
      const read = (name) => (fs.existsSync(path.join(folder, name)) ? fs.readFileSync(path.join(folder, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
      return { id: path.basename(folder), decisions: read('decisions.jsonl'), plans: read('plans.jsonl'), events: read('events.jsonl'), coach: read('coach.jsonl'), mind: read('mind.jsonl') };
    },
    planningOn: () => Boolean(game && PLANNING_MODES.has(game.opts.mode)),
  };
}
