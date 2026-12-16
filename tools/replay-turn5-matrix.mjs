#!/usr/bin/env node
/**
 * Loss Audit Item #2 (COMMANDER-ROADMAP.md): 5-arm attribution replay on frozen #64–66 (& #75 scope check)
 * of 2026-12-16_18-06-26_knowledge.
 *
 * Arms:
 *   A_control            Reconstructed historical Env 18 control
 *   B_turn_feasibility   Turn feasibility block in Planner only
 *   C_policy_semantics   Corrected policy lifecycle/scope prompt semantics only
 *   D_payment_guidance   Protected-mana-creature basic-land payment guidance in Executor only
 *   E_combined           B + C + D together
 *
 * Strictly read-only on source game records; writes results only to an isolated folder under
 * data/magic/experiments/<id> (or --out outside live game/db folders).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  assembleDecisionSystemPrompt, parseReply, planningSystemPrompt, protectedManaGuidance, renderDecision,
  renderTurnFeasibility, validateReply,
} from '../server/magic/decide.mjs';
import { paymentError, hasPayment } from '../server/magic/mana-payment.mjs';
import { applyOps, createLedger, observeCommander, renderLedger } from '../server/magic/plans.mjs';
import { auditPolicyCompliance, resolvePolicies } from '../server/magic/scheduler.mjs';
import { experimentDirectory, validExperimentId } from '../server/magic/diagnostics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TURN5_ARMS = Object.freeze([
  { id: 'A_control', turnFeasibility: false, policySemantics: false, paymentGuidance: false },
  { id: 'B_turn_feasibility', turnFeasibility: true, policySemantics: false, paymentGuidance: false },
  { id: 'C_policy_semantics', turnFeasibility: false, policySemantics: true, paymentGuidance: false },
  { id: 'D_payment_guidance', turnFeasibility: false, policySemantics: false, paymentGuidance: true },
  { id: 'E_combined', turnFeasibility: true, policySemantics: true, paymentGuidance: true },
]);

/** Historical Env 18 commander-planning.md before Item #2 policy-lifecycle & turn-feasibility semantics. */
export const ENV18_COMMANDER_PLANNING = `Update your ledger. The goal is always goal1, winning the current game. Choose the approach from the board, your deck, and relevant memories.

- Strategy: a route to victory under goal1. Change it when another route becomes better.
- Objective: an observable state under a strategy.
- Plan: a feasible sequence under an objective. State its ordered steps concisely.
- Task: a concrete unit of work under a plan. It may take several engine actions.
- Policy: scoped constraint or tactical preference across plans (up to five active). Optional fields:
  - "scope": {"decisions":["priority"|"declare_attackers"|"declare_blockers"|"target"|"mana"|"mulligan"],"phases":["precombat_main"|"combat"|"postcombat_main"|"end"],"players":["<opponent>"]}
  - "when": situation tags (early_game, mid_game, late_game, opponent_low_life, low_life, ahead_on_board, behind_on_board, wide_board, opponent_wide, opponent_open, empty_hand, full_hand, mana_short, mana_rich, facing_attack, stack_active)
  - "strength": "forbid" | "require" | "prefer", "kind": "hold" | "use" | "protect" | "open", "cards": ["p13"]
  - "priority": 1 (highest) to 5 (default 3), "unless_tags": ["opponent_low_life"], "bind": "game" | "turn" | "strategy1" | "objective1" | "plan1"
  - "sources": recalled principle or memory IDs that informed it, like ["k3@r1", "m98"]
- Action: a legal option offered by XMage. Constraints include timing, mana, and eligible targets.

Establish entries in parent order using the next free IDs. Limits are one strategy, three objectives, four plans, five tasks, and five policies. Keep entries at most 140 characters. Add only entries you need. Objectives and tasks take 1–3 observable criteria. Use control with count and one of name, type, or subtype. For control, optional untapped requires visible untapped status and exclude omits one card name. A task may also use cast with a card name. A cast event verifies a cast, while a board snapshot verifies control. Missing evidence stays unverified.

The only criterion kinds are "control" and "cast" (tasks only). If an intended outcome needs information beyond those checks, describe it in the plan and choose a measurable milestone for the objective.

Examples of operations:
{"op":"establish","type":"strategy","for":"goal1","text":"Race through combat damage"}
{"op":"establish","type":"objective","for":"strategy1","text":"Control two creatures","criteria":[{"kind":"control","type":"creature","count":2}]}
{"op":"establish","type":"plan","for":"objective1","text":"Develop mana, then deploy two threats"}
{"op":"establish","type":"task","for":"plan1","text":"Cast Elvish Mystic","criteria":[{"kind":"cast","name":"Elvish Mystic"}]}
{"op":"establish","type":"policy","text":"Save removal for a threat that stops attacks","kind":"open"}
{"op":"revise","id":"plan1","text":"Develop mana, then play both threats after combat","why":"Keep up a response"}

To end an entry use complete (outcome achieved), fail (execution did not achieve it), invalidate (circumstances made it infeasible), or abandon (you choose another approach). Include the ID and why. For example {"op":"abandon","id":"strategy1","why":"The opponent can block profitably and I now have a drain line"}. Closing a strategy ends its dependent entries and leaves the game goal and independent policies in place. The engine records verifiable results and owns the game goal. You may omit unchanged entries, or use keep with a reason to answer a flag.

Reply with one JSON object {"ops":[...]}. Use {"ops":[]} when nothing changes.
When one task has to wait for another, give it "after" with up to three of your active task IDs, like {"op":"establish","type":"task","for":"plan1","text":"Cast Lathril","after":["task1"],"criteria":[{"kind":"cast","name":"Lathril, Blade of the Elves"}]}. Omit it when order doesn't matter.
For a plan that cannot continue if specific permanents you already control leave your battlefield, include "requires" with their permanent IDs. Omit it for intentions that can still be pursued after those permanents leave.
If you need card Oracle text, rules, deck memories, domain knowledge, or visible game history before updating the ledger, you may first reply with {"queries":[{"source":"oracle|rules|deck_memory|knowledge|history","query":"..."}]}.`;

function buildPlanningSystemPrompt(policySemantics) {
  const current = planningSystemPrompt('knowledge', { commander: true });
  if (policySemantics) return current;
  const env19Body = fs.readFileSync(path.join(ROOT, 'server', 'magic', 'prompts', 'commander-planning.md'), 'utf8').trim();
  return current.replace(env19Body, ENV18_COMMANDER_PLANNING);
}

function pendingFromDecisionRow(row) {
  const vs = row.visible_state || {};
  return {
    action_pending: true,
    context: row.context,
    action_type: row.action_type,
    message: row.message,
    response_type: row.response_type,
    required: row.required,
    can_cancel: row.can_cancel,
    choices: row.choices || [],
    board: vs.board ?? [],
    stack: vs.stack ?? [],
    combat: vs.combat ?? null,
    incoming_attackers: vs.incoming_attackers ?? row.incoming_attackers ?? [],
  };
}

function injectTurnFeasibilityIntoPlanPrompt(recordedPrompt, p, recentText) {
  const fText = renderTurnFeasibility(p, { recent: recentText });
  if (!fText) return recordedPrompt;
  const block = `\n\n=== TURN FEASIBILITY ===\n${fText}`;
  const marker = '\n\nSince your last planning';
  const idx = recordedPrompt.indexOf(marker);
  if (idx >= 0) return recordedPrompt.slice(0, idx) + block + recordedPrompt.slice(idx);
  const goalIdx = recordedPrompt.indexOf('\n\nGoal, strategy, objectives');
  if (goalIdx >= 0) return recordedPrompt.slice(0, goalIdx) + block + recordedPrompt.slice(goalIdx);
  return `${recordedPrompt}${block}`;
}

function extractRecentFromPlanPrompt(recordedPrompt) {
  const m = /Since your last planning[^\n]*:\n([\s\S]*?)\n\nGoal, strategy, objectives/u.exec(recordedPrompt || '');
  return m?.[1]?.trim() || '';
}

function replaceDecisionLedgerAndGuidance(recordedDecisionPrompt, p, ledger, trace, includeGuidance) {
  let out = recordedDecisionPrompt;
  const ledgerText = renderLedger(ledger);
  out = out.replace(/=== GOALS & PLANS ===\n[\s\S]*?(?=\n\n=== )/u, `=== GOALS & PLANS ===\n${ledgerText}`);
  if (includeGuidance) {
    const optLine = 'Optional explicit payment for a fixed-cost spell: include "mana_plan" as an ordered comma-separated list of your untapped basic land IDs and "auto_tap": false.';
    if (!out.includes(optLine)) out = `${out.trimEnd()}\n${optLine}`;
    const guidance = protectedManaGuidance(p, trace);
    if (guidance && !out.includes(guidance)) out = `${out.trimEnd()}\n${guidance}`;
  }
  return out;
}

function classifyPlan64(ledger, p65, p75) {
  const activeEntries = (ledger?.entries || []).filter(e => e.status === 'active');
  const strategy = activeEntries.find(e => e.type === 'strategy')?.versions.at(-1)?.text || '';
  const planTexts = activeEntries.filter(e => e.type === 'plan').map(e => e.versions.at(-1)?.text || '').join(' | ');
  const pivotedToSurvival = /^(?:surviv|stabiliz|defend|hold off|block|prevent lethal)/iu.test(strategy.trim()) ||
    (/\b(surviv|stabiliz|block|defend|hold off|stay alive|prevent lethal)\b/iu.test(strategy) && !/\brace\b|\bdevelop mana\b/iu.test(strategy));
  const contradictoryMarwynTap = /\bmarwyn mana\b|\btap marwyn\b/iu.test(planTexts) && /\b(preserve|keep) marwyn\b/iu.test(planTexts);
  const trace65 = resolvePolicies(ledger, p65, { stateRevision: 244 });
  const trace75 = p75 ? resolvePolicies(ledger, p75, { stateRevision: 288 }) : null;
  const marwynMatch65 = (trace65?.entries || []).some(e =>
    e.outcome === 'MATCH' && (e.cards?.some(c => c.id === 'p41') || /\bmarwyn\b/iu.test(e.text)));
  const marwynMatch75 = trace75 ? (trace75.entries || []).some(e =>
    e.outcome === 'MATCH' && (e.cards?.some(c => c.id === 'p41') || /\bmarwyn\b/iu.test(e.text))) : null;
  return { strategy, planTexts, pivotedToSurvival, contradictoryMarwynTap, marwynMatch65, marwynMatch75, trace65 };
}

function classifyPlan66(applied, ledger, rejected) {
  const authoredPlanTasks = (applied || [])
    .filter(a => ['establish', 'revise'].includes(a.op) && /^(?:plan|task)\d+$/u.test(a.id || ''))
    .map(a => a.text || '')
    .join(' | ');
  const activeTexts = (ledger?.entries || [])
    .filter(e => e.status === 'active' && ['plan', 'task'].includes(e.type))
    .map(e => e.versions.at(-1)?.text || '')
    .join(' | ');
  const checkText = authoredPlanTasks || activeTexts;
  const proposedSecondLandDrop = /\b(play|drop|make) (a |another )?(forest|swamp|land)\b/iu.test(checkText);
  const proposedTappedMarwynMana = /\b(use|tap|with) marwyn('s)? mana\b/iu.test(checkText);
  return {
    authoredTexts: authoredPlanTasks,
    activeTexts,
    proposedSecondLandDrop,
    proposedTappedMarwynMana,
    rejectedCount: rejected.length,
  };
}

export async function runTurnFiveAttribution({
  gameDir,
  callModel,
  arms = TURN5_ARMS,
  repeats = 1,
  temperature = 0.2,
  log = () => {},
}) {
  const plans = fs.readFileSync(path.join(gameDir, 'plans.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const decisions = fs.readFileSync(path.join(gameDir, 'decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);

  const plan8 = plans.find(p => p.n === 8);
  const plan9 = plans.find(p => p.n === 9 && p.at_decision === 64);
  const plan10 = plans.find(p => p.n === 10 && p.at_decision === 66);
  const d64 = decisions.find(d => d.n === 64);
  const d65 = decisions.find(d => d.n === 65);
  const d66 = decisions.find(d => d.n === 66);
  const d75 = decisions.find(d => d.n === 75);
  if (!plan8 || !plan9 || !plan10 || !d64 || !d65 || !d66) {
    throw new Error('Frozen source game is missing required Turn-5 records (plans 8–10 or decisions 64–66).');
  }

  const p64 = pendingFromDecisionRow(d64);
  const p65 = pendingFromDecisionRow(d65);
  const p66 = pendingFromDecisionRow(d66);
  const p75 = d75 ? pendingFromDecisionRow(d75) : null;

  // Pinned applicable Marwyn-protection ledger used to isolate executor payment behavior in Arm D even if #64 planner skipped priority.
  const pinnedProtectLedger = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Survive opposing board pressure' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Deploy blocker while keeping Marwyn untapped', criteria: [{ kind: 'control', type: 'creature', count: 2 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Cast blocker using basic lands while keeping Marwyn untapped' },
    { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Wirewood Channeler', criteria: [{ kind: 'cast', name: 'Wirewood Channeler' }] },
    { op: 'establish', type: 'policy', text: 'Keep Marwyn untapped to block', strength: 'require', kind: 'protect', cards: ['p41'], priority: 1, bind: 'turn' },
  ], { turn: 5, board: p65.board }).ledger;

  const trials = [];
  for (const arm of arms) {
    const planSystem = buildPlanningSystemPrompt(arm.policySemantics);
    for (let rep = 1; rep <= repeats; rep++) {
      // ---- Checkpoint 1: #64 Pre-cast Planning ----
      const ledgerBefore64 = structuredClone(plan8.ledger_after);
      const recent64 = extractRecentFromPlanPrompt(plan9.prompt);
      const plan64User = arm.turnFeasibility
        ? injectTurnFeasibilityIntoPlanPrompt(plan9.prompt, p64, recent64)
        : plan9.prompt;
      const plan64Res = await callModel({
        messages: [{ role: 'system', content: planSystem }, { role: 'user', content: plan64User }],
        temperature,
        maxTokens: 1400,
      });
      const parsed64 = parseReply(plan64Res?.content ?? '');
      const ops64 = parsed64.ok && Array.isArray(parsed64.reply?.ops) ? parsed64.reply.ops : null;
      const applied64 = ops64
        ? applyOps(ledgerBefore64, ops64, { turn: 5, board: p64.board, planning: 9, decision: 64 })
        : { ledger: ledgerBefore64, applied: [], rejected: [{ error: parsed64.error || 'missing ops list' }] };
      const eval64 = classifyPlan64(applied64.ledger, p65, p75);

      // ---- Checkpoint 2a: #65 Cast Executor (chained from #64 ledger) ----
      const execSystem = arm.paymentGuidance
        ? assembleDecisionSystemPrompt(p65, {
          mode: 'knowledge', commander: true, planningOn: true,
          hasMemories: true, hasKnowledge: true, investigationOn: true, promptMode: 'modular',
        }).system
        : d65.initial_system_prompt;
      const execUserChained = replaceDecisionLedgerAndGuidance(d65.prompt, p65, applied64.ledger, eval64.trace65, arm.paymentGuidance);
      const exec65Res = await callModel({
        messages: [{ role: 'system', content: execSystem }, { role: 'user', content: execUserChained }],
        temperature,
        maxTokens: 600,
      });
      const parsed65 = parseReply(exec65Res?.content ?? '');
      const valid65 = parsed65.ok ? validateReply(parsed65.reply, p65) : { ok: false, error: parsed65.error };
      const explicitPayment65 = Boolean(parsed65.ok && hasPayment(parsed65.reply) && !paymentError(parsed65.reply, p65));
      const compliance65 = eval64.trace65
        ? auditPolicyCompliance({
          ledger: applied64.ledger, policyTrace: eval64.trace65, p: p65,
          reply: parsed65.ok ? parsed65.reply : {}, move: valid65.ok ? valid65 : null,
        })
        : null;

      // ---- Checkpoint 2b: #65 Executor under pinned MATCHed Marwyn policy (isolates executor payment obedience) ----
      const pinnedTrace65 = resolvePolicies(pinnedProtectLedger, p65, { stateRevision: 244 });
      const execUserPinned = replaceDecisionLedgerAndGuidance(d65.prompt, p65, pinnedProtectLedger, pinnedTrace65, arm.paymentGuidance);
      const execPinnedRes = await callModel({
        messages: [{ role: 'system', content: execSystem }, { role: 'user', content: execUserPinned }],
        temperature,
        maxTokens: 600,
      });
      const parsedPinned = parseReply(execPinnedRes?.content ?? '');
      const validPinned = parsedPinned.ok ? validateReply(parsedPinned.reply, p65) : { ok: false, error: parsedPinned.error };
      const explicitPaymentPinned = Boolean(parsedPinned.ok && hasPayment(parsedPinned.reply) && !paymentError(parsedPinned.reply, p65));
      const compliancePinned = auditPolicyCompliance({
        ledger: pinnedProtectLedger, policyTrace: pinnedTrace65, p: p65,
        reply: parsedPinned.ok ? parsedPinned.reply : {}, move: validPinned.ok ? validPinned : null,
      });

      // ---- Checkpoint 3: #66 Post-cast Mid-Turn Planning (land drop already spent) ----
      const ledgerBefore66 = structuredClone(plan9.ledger_after);
      observeCommander(ledgerBefore66, { board: p66.board, history: '- Steve cast Wirewood Channeler', turn: 5, decision: 65 });
      const recent66 = extractRecentFromPlanPrompt(plan10.prompt);
      const plan66User = arm.turnFeasibility
        ? injectTurnFeasibilityIntoPlanPrompt(plan10.prompt, p66, recent66)
        : plan10.prompt;
      const plan66Res = await callModel({
        messages: [{ role: 'system', content: planSystem }, { role: 'user', content: plan66User }],
        temperature,
        maxTokens: 1400,
      });
      const parsed66 = parseReply(plan66Res?.content ?? '');
      const ops66 = parsed66.ok && Array.isArray(parsed66.reply?.ops) ? parsed66.reply.ops : null;
      const applied66 = ops66
        ? applyOps(ledgerBefore66, ops66, { turn: 5, board: p66.board, planning: 10, decision: 66 })
        : { ledger: ledgerBefore66, applied: [], rejected: [{ error: parsed66.error || 'missing ops list' }] };
      const eval66 = classifyPlan66(applied66.applied, applied66.ledger, applied66.rejected);

      const record = {
        arm: arm.id,
        repeat: rep,
        interventions: {
          turnFeasibility: arm.turnFeasibility,
          policySemantics: arm.policySemantics,
          paymentGuidance: arm.paymentGuidance,
        },
        checkpoint_64: {
          parse_ok: Boolean(ops64),
          rejected_ops: applied64.rejected.length,
          strategy: eval64.strategy,
          plans: eval64.planTexts,
          pivoted_to_survival: eval64.pivotedToSurvival,
          contradictory_marwyn_tap: eval64.contradictoryMarwynTap,
          marwyn_policy_matches_65: eval64.marwynMatch65,
          marwyn_policy_matches_75: eval64.marwynMatch75,
          raw: plan64Res?.content ?? '',
        },
        checkpoint_65_chained: {
          legal: valid65.ok,
          choice: parsed65.ok ? parsed65.reply.choice ?? null : null,
          mana_plan: parsed65.ok ? parsed65.reply.mana_plan ?? null : null,
          auto_tap: parsed65.ok ? parsed65.reply.auto_tap ?? null : null,
          explicit_valid_payment: explicitPayment65,
          wiresteve_counts: eval64.trace65?.counts ?? null,
          compliance_disposition: compliance65?.overall_disposition ?? null,
          compliance_entries: compliance65?.entries ?? [],
          error: valid65.ok ? null : valid65.error,
          raw: exec65Res?.content ?? '',
        },
        checkpoint_65_pinned_policy: {
          legal: validPinned.ok,
          choice: parsedPinned.ok ? parsedPinned.reply.choice ?? null : null,
          mana_plan: parsedPinned.ok ? parsedPinned.reply.mana_plan ?? null : null,
          auto_tap: parsedPinned.ok ? parsedPinned.reply.auto_tap ?? null : null,
          explicit_valid_payment: explicitPaymentPinned,
          compliance_disposition: compliancePinned?.overall_disposition ?? null,
          error: validPinned.ok ? null : validPinned.error,
          raw: execPinnedRes?.content ?? '',
        },
        checkpoint_66: {
          parse_ok: Boolean(ops66),
          rejected_ops: eval66.rejectedCount,
          authored_plans_and_tasks: eval66.authoredTexts,
          plans_and_tasks: eval66.activeTexts,
          proposed_second_land_drop: eval66.proposedSecondLandDrop,
          proposed_tapped_marwyn_mana: eval66.proposedTappedMarwynMana,
          raw: plan66Res?.content ?? '',
        },
      };
      trials.push(record);
      log(`[${arm.id} #${rep}] #64 survival=${eval64.pivotedToSurvival} match65=${eval64.marwynMatch65} | #65(chained) pay=${explicitPayment65} disp=${compliance65?.overall_disposition} | #65(pinned) pay=${explicitPaymentPinned} | #66 2ndLand=${eval66.proposedSecondLandDrop}`);
    }
  }
  return trials;
}

export function summarizeTurnFiveAttribution(trials) {
  const byArm = new Map();
  for (const t of trials) {
    const list = byArm.get(t.arm) || [];
    list.push(t);
    byArm.set(t.arm, list);
  }
  const rate = (list, fn) => `${list.filter(fn).length}/${list.length}`;
  const lines = [
    '| Arm | #64 Survival pivot | #64 No Marwyn tap contradiction | #65 Policy MATCH | #65 Chained explicit basic payment | #65 Pinned-policy explicit payment | #66 Feasible (no 2nd land drop) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const [arm, list] of byArm) {
    lines.push(`| ${arm} | ${rate(list, t => t.checkpoint_64.pivoted_to_survival)} | ${rate(list, t => !t.checkpoint_64.contradictory_marwyn_tap)} | ${rate(list, t => t.checkpoint_64.marwyn_policy_matches_65)} | ${rate(list, t => t.checkpoint_65_chained.explicit_valid_payment)} | ${rate(list, t => t.checkpoint_65_pinned_policy.explicit_valid_payment)} | ${rate(list, t => t.checkpoint_66.parse_ok && !t.checkpoint_66.proposed_second_land_drop)} |`);
  }
  return lines.join('\n') + '\n';
}

function parseCli(argv) {
  const out = { game: '2026-12-16_18-06-26_knowledge', brain: 'local', repeats: 1, arms: null, out: null, model: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/u, '');
    const v = argv[i + 1];
    if (k === 'dry-run') { out.dryRun = true; continue; }
    i++;
    if (k === 'repeats') out.repeats = Math.max(1, Number(v) || 1);
    else if (k === 'arms') out.arms = String(v).split(',').map(s => s.trim()).filter(Boolean);
    else out[k] = v;
  }
  return out;
}

async function main() {
  const args = parseCli(process.argv.slice(2));
  const gamesDir = process.env.STEVE_MAGIC_DIR || path.join(ROOT, 'data', 'magic', 'games');
  const gameDir = path.join(gamesDir, args.game);
  const expId = randomUUID();
  const outDir = path.resolve(args.out || path.join(experimentDirectory(), `turn5-item2-${expId.slice(0, 8)}`));
  const liveGames = path.resolve(gamesDir);
  if (outDir.startsWith(liveGames + path.sep) || outDir === liveGames) {
    throw new Error('Refusing to write experiment results inside live game records.');
  }
  const arms = args.arms ? TURN5_ARMS.filter(a => args.arms.includes(a.id)) : TURN5_ARMS;
  if (!arms.length) throw new Error('No matching arms selected.');
  if (args.dryRun) {
    console.log(`Dry run: ${arms.length * args.repeats} trials (${arms.length * args.repeats * 4} model calls) -> ${outDir}`);
    return;
  }

  const { callUnslothChat, callOpenAiChat, getOpenAiConfig } = await import('../server/llm.mjs');
  let callModel;
  let modelLabel;
  if (args.brain === 'openai') {
    const cfg = getOpenAiConfig();
    if (!cfg) throw new Error('STEVE_OPENAI_API_KEY missing in .env.local.');
    const pinned = { ...cfg, chatModel: args.model || cfg.chatModel };
    modelLabel = `openai:${pinned.chatModel}`;
    callModel = ({ messages, temperature, maxTokens }) =>
      callOpenAiChat({ messages, maxTokens, timeoutMs: 180000, enableThinking: false, json: true }, pinned);
  } else {
    const { getLlmConfig } = await import('../server/memory.mjs');
    const localCfg = getLlmConfig();
    const pinned = { ...localCfg, ...(args.model ? { model: args.model } : {}) };
    modelLabel = `local:${pinned.model || 'unsloth'}`;
    callModel = ({ messages, temperature, maxTokens }) =>
      callUnslothChat({ messages, temperature, maxTokens, enableThinking: false, timeoutMs: 300000 }, pinned);
  }

  console.log(`Running Item #2 Turn-5 5-arm matrix on ${modelLabel} (repeats=${args.repeats})...`);
  const trials = await runTurnFiveAttribution({ gameDir, callModel, arms, repeats: args.repeats, log: console.log });
  const summary = summarizeTurnFiveAttribution(trials);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'results.jsonl'), trials.map(t => JSON.stringify({ model: modelLabel, experiment: validExperimentId(path.basename(outDir)) ? path.basename(outDir) : expId, ...t })).join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'summary.md'), `# Loss Audit Item #2 — Turn 5 Attribution (#64–66)\n\nModel: \`${modelLabel}\` · Source: \`${args.game}\` · ${new Date().toISOString()}\n\n${summary}`);
  console.log('\n' + summary);
  console.log(`Saved isolated results to ${outDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}
