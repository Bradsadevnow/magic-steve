/**
 * Steve's Magic loop: wait for a decision, ask Steve, send his move through the
 * Warden to the bridge, record everything, repeat until the game ends.
 *
 *   node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local \
 *     server/magic/play.mjs --mode baseline --temperature 0.2 --opponent cpu --deck boros-aggro
 *
 * Every decision gets exactly one outcome label:
 *   chose / passed                  Steve's first answer was legal and went through
 *   chose_after_retry / passed_after_retry
 *                                   his first answer failed, he was told why, the second worked
 *   invalid_fallback                he failed twice; the runtime passed (only where passing is legal)
 *   runtime_forced                  he failed twice where passing is NOT legal; the runtime took the first legal option
 *   auto_passed                     passing was the only option, so he wasn't asked
 * A retry never erases the first failure: each row keeps every attempt and
 * `first_attempt_valid` separately from the final outcome.
 *
 * Note: the bridge's pass_priority already skips stretches where Steve has
 * nothing to do; those engine-level skips never reach this loop and are the
 * same in every mode.
 *
 * Evidence is collected DURING the game: the bridge disconnects the moment a
 * game ends, so after each decision the loop pulls XMage's new history and log
 * text (read-only observation; it makes no move, so it doesn't go through the
 * Warden).
 */
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBridge } from './bridge.mjs';
import { createGameRecord } from './record.mjs';
import { createTableWarden } from './table-boundary.mjs';
import {
  MODES, TABLE_ENV_VERSION, PLANNING_MODES, systemPrompt, planningSystemPrompt, renderBoard, renderDecision, parseReply, validateReply,
  fallbackMove, onlyPass, passIsLegal,
} from './decide.mjs';
import {
  createLedger, applyOps, raiseFlags, renderLedger, renderPlanning, openFlags, checkAdherence, checkServes, estimateTokens as ledgerTokens,
} from './plans.mjs';

const MAX_DECISIONS = 3000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function gameEnded(p) {
  return Boolean(p && (p.game_over || p.player_dead || p.stop_reason === 'game_over'));
}

function bridgeRejected(fetched) {
  if (!fetched) return 'the bridge sent nothing back';
  if (fetched.error) return String(fetched.error);
  if (fetched.success === false) return fetched.message || 'the bridge refused the move';
  return null;
}

function turnOf(context) {
  const m = /^T(\d+)/.exec(String(context || ''));
  return m ? Number(m[1]) : null;
}

function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/** Pulls XMage's game history and log incrementally into the record. Best-effort: evidence
 * gathering never stops a game. */
export function createEvidence(bridge, record) {
  let historyCursor;
  let logCursor;
  let events = 0;
  let logText = '';
  let recent = '';
  return {
    get events() { return events; },
    get logText() { return logText; },
    /** XMage's history since the last call, for the planning call: the newest 1500 characters. */
    takeRecent() { const out = recent.slice(-1500); recent = ''; return out; },
    async pull(atDecision) {
      try {
        const h = await bridge.call('get_game_history', historyCursor != null ? { cursor: historyCursor } : {});
        if (h?.history && String(h.history).trim()) {
          record.events([{ at_decision: atDecision, event_count: h.event_count ?? null, history: h.history }]);
          recent += `${String(h.history).trim()}\n`;
          events += h.event_count ?? 1;
        }
        if (h?.cursor != null) historyCursor = h.cursor;
      } catch { /* the game may have just ended */ }
      try {
        const g = await bridge.call('get_game_log', logCursor != null ? { cursor: logCursor } : {});
        if (g?.log) { record.appendLog(g.log); logText += g.log; }
        if (g?.cursor != null) logCursor = g.cursor;
      } catch { /* same */ }
    },
  };
}

/** Who won, from what the loop saw live: the bridge is gone once the game ends.
 * The bridge reports player_dead when Steve dies, so a duel that ends without it was won by
 * Steve, unless XMage's log says outright that he lost or conceded. (The log runs entries
 * together with no line breaks, "Steve gained 3 lifeMage lost 1 life", so only whole
 * "... the game" phrases count; a loose "Steve ... lost" match once called a win a loss.) */
export function decideWinner({ endReason, last, lastBoard, logText }) {
  if (last?.player_dead || endReason === 'player_dead') return 'opponent';
  const me = (lastBoard || []).find((pl) => pl.is_you);
  if (me && me.life <= 0) return 'opponent';
  const log = logText || '';
  if (/Steve (has )?(lost|conceded|left) the game/i.test(log)) return 'opponent';
  if (endReason === 'game_over') return 'steve';
  return 'unknown';
}

/** True when the decision falls in Steve's own turn. */
function isMyTurn(p) {
  const me = (p?.board || []).find((pl) => pl.is_you);
  return Boolean(me?.is_active);
}

function planRetryText(error, rejected) {
  const lines = error ? [`That didn't work: ${error}.`] : ['Some ops didn\'t work:', ...rejected.map((r) => `- ${JSON.stringify(r.op)}: ${r.error}`)];
  return `${lines.join('\n')}\nSend your whole answer again, fixed, as one JSON object: {"ops": [...]}.`;
}

function retryText(error) {
  return `That didn't work: ${error}. Look at the legal choices again and reply with one JSON object.`;
}

/**
 * Play one game to its end. Everything external is injected so tests can run
 * it against a fake bridge and a fake model.
 *   bridge     { call(name, args) }
 *   callModel  async ({ messages, temperature, maxTokens }) -> { content, usage }
 *   record     from createGameRecord
 */
export async function playGame({
  bridge, callModel, record, mode = 'baseline', temperature = 0.2, maxTokens = 300,
  log = () => {}, clock = () => performance.now(), startRetries = 150, startRetryMs = 2000, planMaxTokens = 600,
}) {
  const system = systemPrompt(mode);
  const planningOn = PLANNING_MODES.has(mode);
  let fulfillStartedAt = null;
  const timedBridge = { call: (name, args) => { fulfillStartedAt = clock(); return bridge.call(name, args); } };
  const warden = createTableWarden({ bridge: timedBridge });
  const evidence = createEvidence(bridge, record);
  let lastBoard = null;

  const totals = {
    decisions: 0, asked: 0, first_attempt_valid: 0, model_calls: 0, prompt_tokens: 0, completion_tokens: 0,
    tokens_estimated: false, think_ms: [], outcomes: {}, turns: 0,
  };
  // The Planning rung's ledger. Baseline never touches any of this.
  let ledger = planningOn ? createLedger() : null;
  let lastPlannedTurn = 0;
  if (planningOn) totals.planning = { calls: 0, model_calls: 0, prompt_tokens: 0, completion_tokens: 0, think_ms_total: 0, outcomes: {} };

  /** One planning call: his ledger ops for the turn that's starting. A failed call leaves the ledger as it was. */
  async function plan(p, turn) {
    const planning = totals.planning.calls + 1;
    const t0 = clock();
    const prompt = renderPlanning({ ledger, boardText: renderBoard(p.board), recent: evidence.takeRecent(), turn });
    const messages = [{ role: 'system', content: planningSystemPrompt() }, { role: 'user', content: prompt }];
    const row = { n: planning, turn, at_decision: totals.decisions + 1, prompt, open_flags_before: openFlags(ledger).map((f) => f.id), attempts: [], calls: [] };
    let result = null;
    for (let attempt = 1; attempt <= 2 && !result; attempt++) {
      const a = { n: attempt };
      const callStart = clock();
      let content = '';
      try {
        const res = await callModel({ messages, temperature, maxTokens: planMaxTokens });
        content = res?.content ?? '';
        const usage = res?.usage || {};
        const cost = {
          latency_ms: Math.round(clock() - callStart),
          prompt_tokens: usage.prompt_tokens ?? messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
          completion_tokens: usage.completion_tokens ?? estimateTokens(content),
          estimated: usage.prompt_tokens == null || usage.completion_tokens == null,
        };
        row.calls.push(cost);
        totals.planning.prompt_tokens += cost.prompt_tokens;
        totals.planning.completion_tokens += cost.completion_tokens;
      } catch (e) {
        row.calls.push({ latency_ms: Math.round(clock() - callStart), error: e.message });
        a.result = 'model_error';
        a.error = `the model call failed (${e.message})`;
      }
      totals.planning.model_calls += 1;
      a.raw = content;
      if (!a.result) {
        const parsed = parseReply(content);
        if (!parsed.ok) { a.result = 'unparseable'; a.error = parsed.error; }
        else if (!Array.isArray(parsed.reply.ops)) { a.result = 'unparseable'; a.error = 'the reply needs "ops": a list'; }
        else {
          a.parsed = parsed.reply;
          const r = applyOps(ledger, parsed.reply.ops, { turn, board: p.board, planning });
          a.applied = r.applied;
          a.rejected = r.rejected;
          if (!r.rejected.length) { a.result = 'ok'; result = r; }
          else if (attempt === 2 && r.applied.length) { a.result = 'partial'; result = r; }
          else a.result = 'rejected_ops';
        }
      }
      row.attempts.push(a);
      if (!result && attempt === 1) {
        messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: planRetryText(a.error, a.rejected || []) });
      }
    }
    const last = row.attempts.at(-1);
    row.outcome = !result ? 'plan_failed' : last.result === 'partial' ? 'partial' : row.attempts.length === 1 ? 'planned' : 'planned_after_retry';
    if (result) ledger = result.ledger;
    row.applied = result?.applied ?? [];
    row.rejected = last.rejected ?? [];
    row.ledger_after = ledger;
    row.think_ms = Math.round(clock() - t0);
    totals.planning.calls += 1;
    totals.planning.think_ms_total += row.think_ms;
    totals.planning.outcomes[row.outcome] = (totals.planning.outcomes[row.outcome] || 0) + 1;
    record.plan(row);
    log(`plan ${planning} (turn ${turn}) -> ${row.outcome}: ${row.applied.map((x) => `${x.op} ${x.id}`).join(', ') || 'no changes'}`);
  }

  // Wait for the game to start: before it does, the bridge answers with an error.
  let p = null;
  for (let i = 0; i <= startRetries; i++) {
    p = await bridge.call('pass_priority', {});
    if (!p?.error) break;
    if (i === startRetries) throw new Error(`the game never started: ${p.error}`);
    await sleep(startRetryMs);
  }

  let bridgeErrors = 0;
  let endReason = null;
  await evidence.pull(0);
  while (true) {
    if (p?.board) lastBoard = p.board;
    if (gameEnded(p)) { endReason = p.player_dead ? 'player_dead' : 'game_over'; await evidence.pull(totals.decisions); break; }
    if (totals.decisions >= MAX_DECISIONS) { endReason = 'decision_cap'; break; }
    if (p?.error && !p.action_pending) {
      if (++bridgeErrors > 10) { endReason = 'bridge_errors'; break; }
      log(`bridge error: ${p.error}`);
      await sleep(1000);
      p = await bridge.call('pass_priority', {});
      continue;
    }
    bridgeErrors = 0;
    if (!p?.action_pending) { p = await bridge.call('pass_priority', {}); continue; }

    if (planningOn) {
      const turnNow = turnOf(p.context);
      if (p.board) raiseFlags(ledger, p.board, { turn: turnNow, decision: totals.decisions + 1 });
      if (turnNow && turnNow > lastPlannedTurn && isMyTurn(p)) {
        lastPlannedTurn = turnNow;
        await plan(p, turnNow);
      }
    }

    warden.startDecision();
    const t0 = clock();
    fulfillStartedAt = null;
    const turn = turnOf(p.context);
    if (turn) totals.turns = Math.max(totals.turns, turn);
    const row = {
      n: totals.decisions + 1, turn, context: p.context, action_type: p.action_type, message: p.message,
      response_type: p.response_type, required: p.required ?? null, can_cancel: p.can_cancel ?? null,
      pass_legal: passIsLegal(p), choices: p.choices || [], attempts: [], calls: [],
      ...(p.items ? { items: p.items, total_min: p.total_min ?? null, total_max: p.total_max ?? null } : {}),
    };
    let next = null;

    if (onlyPass(p)) {
      const r = await warden.act('table_runtime', 'mtg_pass', {}, 'Passing is the only legal option.');
      record.receipt(r.receipt);
      row.outcome = 'auto_passed';
      row.decided_by = 'auto';
      row.first_attempt_valid = null;
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
    } else {
      totals.asked += 1;
      let prompt = renderDecision(p);
      if (planningOn) {
        // Only the active ledger goes in; its full history stays in plans.jsonl.
        const ledgerText = renderLedger(ledger);
        row.ledger_tokens = ledgerTokens(ledgerText);
        prompt = `${ledgerText}\n\n${prompt}`;
      }
      row.prompt = prompt;
      const messages = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
      let moved = null;
      for (let attempt = 1; attempt <= 2 && !moved; attempt++) {
        const a = { n: attempt };
        const callStart = clock();
        let content = '';
        try {
          const res = await callModel({ messages, temperature, maxTokens });
          content = res?.content ?? '';
          const usage = res?.usage || {};
          const estimated = usage.prompt_tokens == null || usage.completion_tokens == null;
          const cost = {
            latency_ms: Math.round(clock() - callStart),
            prompt_tokens: usage.prompt_tokens ?? messages.reduce((s, m) => s + estimateTokens(m.content), 0),
            completion_tokens: usage.completion_tokens ?? estimateTokens(content),
            estimated,
          };
          row.calls.push(cost);
          totals.model_calls += 1;
          totals.prompt_tokens += cost.prompt_tokens;
          totals.completion_tokens += cost.completion_tokens;
          if (estimated) totals.tokens_estimated = true;
        } catch (e) {
          row.calls.push({ latency_ms: Math.round(clock() - callStart), error: e.message });
          totals.model_calls += 1;
          a.result = 'model_error';
          a.error = `the model call failed (${e.message})`;
        }
        a.raw = content;

        if (!a.result) {
          const parsed = parseReply(content);
          if (!parsed.ok) {
            a.result = 'unparseable';
            a.error = parsed.error;
          } else {
            a.parsed = parsed.reply;
            const v = validateReply(parsed.reply, p);
            if (!v.ok) {
              a.result = 'illegal';
              a.error = v.error;
            } else {
              const r = await warden.act('steve', v.verb, v.args, v.why);
              record.receipt(r.receipt);
              a.move = { verb: v.verb, args: v.args };
              a.warden = r.decision;
              if (r.decision !== 'ACCEPT') {
                a.result = 'warden_denied';
                a.error = `the Warden refused it: ${r.feedback?.reason || r.decision}`;
              } else {
                const rejected = bridgeRejected(r.fetched);
                if (rejected) {
                  a.result = 'bridge_rejected';
                  a.error = `the game refused it: ${rejected}`;
                } else {
                  a.result = 'ok';
                  moved = { passed: v.passed, next: r.fetched };
                }
              }
            }
          }
        }
        // A repeat of the same failed answer is worth knowing: low temperature doesn't guarantee a new one.
        if (attempt === 2 && row.attempts[0] && content.trim() && content.trim() === String(row.attempts[0].raw || '').trim()) a.repeated_first = true;
        row.attempts.push(a);
        if (!moved && attempt === 1) {
          messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: retryText(a.error) });
        }
      }

      row.first_attempt_valid = row.attempts[0]?.result === 'ok';
      if (row.first_attempt_valid) totals.first_attempt_valid += 1;
      if (moved) {
        const first = row.attempts.length === 1;
        row.outcome = moved.passed ? (first ? 'passed' : 'passed_after_retry') : (first ? 'chose' : 'chose_after_retry');
        row.decided_by = 'steve';
        next = moved.next;
        if (planningOn) {
          const ok = row.attempts.find((x) => x.result === 'ok');
          row.plan_check = checkAdherence(ledger, p, ok.move);
          Object.assign(row, checkServes(ledger, ok.parsed?.serves, row.plan_check));
        }
      } else {
        const fb = fallbackMove(p);
        const lastError = row.attempts.at(-1)?.error || 'no usable answer';
        const r = await warden.act('table_runtime', fb.verb, fb.args, `Steve failed twice (${lastError}); keeping the game moving.`);
        record.receipt(r.receipt);
        row.outcome = fb.label;
        row.decided_by = 'runtime';
        row.runtime_move = { verb: fb.verb, args: fb.args, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
        next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      }
    }

    row.think_ms = Math.round((fulfillStartedAt ?? clock()) - t0);
    if (row.decided_by !== 'auto') totals.think_ms.push(row.think_ms);
    totals.decisions += 1;
    totals.outcomes[row.outcome] = (totals.outcomes[row.outcome] || 0) + 1;
    record.decision(row);
    log(`#${row.n} ${row.context || ''} | ${row.message || row.action_type} -> ${row.outcome}${row.attempts.at(-1)?.move ? ` ${JSON.stringify(row.attempts.at(-1).move.args)}` : ''}`);

    await evidence.pull(row.n);
    p = next ?? await bridge.call('pass_priority', {});
  }

  const winner = decideWinner({ endReason, last: p, lastBoard, logText: evidence.logText });
  return { endReason, last: p, totals, winner, events: evidence.events, ledger };
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function finishTotals(totals) {
  const { think_ms: thinks, ...rest } = totals;
  return {
    ...rest,
    think_ms_median: median(thinks),
    think_ms_total: thinks.reduce((a, b) => a + b, 0),
    runtime_interventions: (totals.outcomes.invalid_fallback || 0) + (totals.outcomes.runtime_forced || 0),
    auto_passed: totals.outcomes.auto_passed || 0,
  };
}

// ---- CLI ---------------------------------------------------------------------------

function parseCli(argv) {
  const opts = { mode: 'baseline', temperature: 0.2, maxTokens: 300, opponent: 'cpu', deck: 'boros-aggro', bridge: 'http://localhost:19000/mcp', games: 1, opponentDeck: null, fileTo: null, fileOnly: null };
  for (let i = 0; i < argv.length; i++) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (k === '--mode') { opts.mode = v; i++; }
    else if (k === '--temperature') { opts.temperature = Number(v); i++; }
    else if (k === '--max-tokens') { opts.maxTokens = Number(v); i++; }
    else if (k === '--opponent') { opts.opponent = v; i++; }
    else if (k === '--opponent-deck') { opts.opponentDeck = v; i++; }
    else if (k === '--deck') { opts.deck = v; i++; }
    else if (k === '--bridge') { opts.bridge = v; i++; }
    else if (k === '--file-to') { opts.fileTo = v.replace(/\/+$/u, ''); i++; }
    else if (k === '--file-only') { opts.fileOnly = v; i++; }
    else throw new Error(`unknown option ${k}`);
  }
  if (!MODES.includes(opts.mode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);
  if (!Number.isFinite(opts.temperature)) throw new Error('--temperature must be a number');
  return opts;
}

/** Asks Magic Steve's web server to run the postgame and save the game for review. */
async function fileGame(server, id) {
  const res = await fetch(`${server}/api/magic/games/${id}/file`, { method: 'POST' });
  const body = await res.json();
  if (!body.ok) throw new Error(body.error);
  return body.alreadyFiled ? `already filed as conversation #${body.archiveId}`
    : `postgame ${body.reaction ? `(${body.reaction}) ` : ''}with ${body.recalled} recalled, filed as conversation #${body.archiveId}`;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.fileOnly) {
    // File a game that was saved but not filed (Steve was asleep, or the server was down).
    console.log(await fileGame(opts.fileTo || 'http://127.0.0.1:3740', opts.fileOnly));
    return;
  }
  const system = systemPrompt(opts.mode);   // fails fast on a mode that isn't built
  const { callUnslothChat, resolveActiveModel } = await import('../llm.mjs');
  const model = await resolveActiveModel();
  const callModel = ({ messages, temperature, maxTokens }) =>
    callUnslothChat({ messages, temperature, maxTokens, enableThinking: false, timeoutMs: 120000 });

  const bridge = createBridge({ url: opts.bridge });
  const record = createGameRecord({
    env_version: TABLE_ENV_VERSION, mode: opts.mode, provider: 'local', model, temperature: opts.temperature, max_tokens: opts.maxTokens,
    thinking: false, opponent: opts.opponent, opponent_deck: opts.opponentDeck, deck: opts.deck, bridge: opts.bridge,
    system_prompt: system, system_prompt_sha: createHash('sha256').update(system).digest('hex').slice(0, 12),
  });
  console.log(`Game ${record.id}: Steve (${opts.deck}) vs ${opts.opponent}, mode ${opts.mode}, temperature ${opts.temperature}, model ${model}`);

  const { endReason, totals, winner, events, ledger } = await playGame({
    bridge, callModel, record, mode: opts.mode, temperature: opts.temperature, maxTokens: opts.maxTokens, log: console.log,
  });
  record.finish({ end_reason: endReason, winner, events, totals: finishTotals(totals), ...(ledger ? { ledger } : {}) });
  // After the game, and outside its numbers: the postgame, a real turn on the web server, then saved for review.
  const after = [];
  if (opts.fileTo) {
    try { after.push(await fileGame(opts.fileTo, record.id)); }
    catch (e) { after.push(`not filed (${e.message}); later: play.mjs --file-only ${record.id}`); }
  }
  console.log(`Game over (${endReason}): winner ${winner}. ${totals.decisions} decisions, ${totals.model_calls} model calls, ${events} history events.${after.length ? ` ${after.join('; ')}.` : ''} Saved to ${record.folder}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
