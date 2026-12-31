/**
 * Steve's Magic loop: wait for a decision, ask Steve, send his move through the
 * Warden to the bridge, record everything, repeat until the game ends. The loop
 * (`playGame`) runs inside the web server's table runtime (runtime.mjs); this file's
 * command line is a client of that runtime, so batch and coached games run the same code:
 *
 *   node server/magic/play.mjs --mode planning --temperature 0.2 --opponent cpu --deck boros-aggro
 *     [--run-mode benchmark|autonomous] [--file-to http://127.0.0.1:3740] [--server http://127.0.0.1:3740]
 * (The bridge must already be seated; the server must be running.)
 *
 * Every decision gets exactly one outcome label:
 *   chose / passed                  Steve's first answer was legal and went through
 *   chose_after_retry / passed_after_retry
 *                                   his first answer failed, he was told why, the second worked
 *   invalid_fallback                he failed twice; the runtime passed (only where passing is legal)
 *   runtime_forced                  he failed twice where passing is NOT legal; the runtime took the first legal option
 *   auto_passed                     passing was the only option, so he wasn't asked
 *   brad_chose / brad_passed        coaching only: Brad picked the move himself (his own Warden principal)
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
import { startingPick } from './seat-match.mjs';
import { createAttackList } from './split-attack.mjs';
import { readShift } from './table-read.mjs';
import { requestKind } from './request-kind.mjs';
import { createTrajectory } from './trajectory.mjs';
import { combatHits, lastTurns, pressure, readableHistory, seatFacts, tableGlance } from './table-view.mjs';
import { billInProgress, castChoice, checkPayment, commandZoneCast, describeSources, floatingMana, hasPayment, paymentFields, planFromSources, strictSources, warpCost, warpOnly, withoutLoneAutoTap } from './mana-payment.mjs';
import { acceptSequence, observeSequence, tacticalIncludes, tacticalMode } from './tactical-sequence.mjs';
import { dividedPick } from './land-facts.mjs';
import { graveyardCast } from './action-kinds.mjs';
import { activeSequence, createSequenceRunner, fetchable, hasPlay, precondition, sequenceLines, sequenceReport } from './sequences.mjs';
import { reviewTactics, tacticalPrompt } from './tactical-review.mjs';
import { activationDependencies, activationRegression, createActivationTransactions } from './activation-transactions.mjs';
import { auditPolicyCompliance, clearViabilityReview, createViabilityLatch, detectReactiveOpportunities, evaluatePlanHealth, reactiveOpportunityLines, recordReactiveResponse, resolvePolicies, deferReason, scheduleOutcome, scheduleTasks, taskMetrics, trackerLines, updatePlanHealth, verifyExceptionRequest, windowStatus } from './scheduler.mjs';
import { cardManaValue, defendRecheck } from './static-facts.mjs';
import { manaValueTargetNote } from './mode-choice.mjs';
import { settleSuspend, suspendRecord, watchSuspend, withSuspends } from './suspends.mjs';
import { createLandEntries, finishLandEntries, landEntryMetrics, observeLandEntries, recordLandEntry } from './land-entries.mjs';
import { attemptBrief, attemptLines, attemptMetrics, createAttempts, followUp, inProgress, observeAttempts, startAttempt, usedThisTurn } from './attempts.mjs';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import { createPlannerDigest } from './planner-digest.mjs';
import { renderDesignIntent, strategicPlanningReason } from './design-intent.mjs';
import { createOpportunityWatch, opportunityText } from './strategic-opportunity.mjs';
import { INTERVENTIONS_FILE, createInterventions, interventionLine, interventionNote, withInterventions } from './bridge-interventions.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTableWarden } from './table-boundary.mjs';
import { createSituation, observeWhilePlaying, seatBoard } from './situation.mjs';
import { matchupLine } from './archetypes.mjs';
import { boardFacts, inferDecisionType, renderKnowledgeBlock, situationTags } from '../knowledge-context.mjs';
import { lessonLine } from './lessons.mjs';
import {
  MODES, PLANNING_MODES, MEMORY_MODES, KNOWLEDGE_MODES, RECALL_SHOWN, renderRecall, systemPrompt, planningSystemPrompt, assembleDecisionSystemPrompt, renderBoard, renderDecision, landEntryChoice, renderTurnFeasibility, protectedManaGuidance, continuedOps, parseReply, repairJson, validateReply,
  fallbackMove, onlyPass, passIsLegal, isPriority, isLandCard, isNumericDecision, exileCast, paymentLines, noteManaChoice, altCostCheck, onlyManaForBill, onlyAnswer, pickedAbility, requiredManaPickerChoice, planningStack, seatOut,
  SPENDS_CREATURES,
  keepPick,
} from './decide.mjs';
import { createCallWatch, observeCall } from './model-evidence.mjs';
import { canRepair, ownOps, provenance, refusalGroups, repairPrompt, sortRepairOps } from './plan-repair.mjs';
import { createInvestigationService, MAX_INVESTIGATION_HOPS, parseInvestigationRequest } from './investigate.mjs';
import { createDeckIntel } from './deck-intel.mjs';

/**
 * A spell's steps (mode, targets, kicker, paying life) are separate decisions, each asked fresh. Without this he
 * forgot why he started: he cast Boros Charm "for direct damage" and then chose double strike at its mode
 * (2026-12-13). While his own spell or ability is being put together, each step opens with his reason.
 */
export function castingLine(casting) {
  if (!casting) return '';
  const verb = casting.action === 'activate' ? 'activating' : 'casting';
  const whose = casting.by === 'brad' ? 'Brad chose it for you' : 'your reason when you chose it';
  const spell = casting.fromExile ? `${casting.name} from exile`
    : casting.zone === 'command_zone' && casting.action === 'cast' ? `${casting.name} from the command zone` : `your ${casting.name}`;
  return `You're in the middle of ${verb} ${spell}; ${whose}: "${casting.why || 'none given'}". This decision is part of it.`;
}

const names = (cards) => (cards || []).map((c) => c.name).filter(Boolean);

/** What the turn's recall searches with: the cards in play and in his hand, and his active goals and plans. */
export function planningQuery(p, ledger) {
  const me = (p.board || []).find((pl) => pl.is_you) || {};
  const them = (p.board || []).filter((pl) => !pl.is_you);
  const aims = (ledger?.entries || []).filter((e) => e.status === 'active').map((e) => e.versions.at(-1)?.text).filter(Boolean);
  return [...names(me.hand), ...names(me.battlefield), ...them.flatMap((pl) => names(pl.battlefield)), ...aims].join('. ');
}

/** The memories a search puts in the prompt: only those it matched on the topic, best first (shared with replays). */
export function recalledToShow(found, shown) {
  const matched = new Set((found?.details || []).filter((d) => d.bucket === 'topic' && d.score > 0).map((d) => d.id));
  return (found?.memories || []).filter((m) => matched.has(m.id)).slice(0, shown);
}

/**
 * The memories his reply says he relied on ("lessons": ["m96"], 2026-12-15): his own claim, kept apart from whether
 * the move fits the memory. Ids that weren't in this prompt are kept separately rather than trusted.
 */
export function citedLessons(lessons, shown = []) {
  if (!Array.isArray(lessons) || !lessons.length) return {};
  const inPrompt = new Set((shown || []).map(Number));
  const ids = [...new Set(lessons.map(id => /^m?(\d+)$/u.exec(String(id).trim())?.[1]).filter(Boolean).map(Number))];
  const cited = ids.filter(id => inPrompt.has(id));
  const unknown = ids.filter(id => !inPrompt.has(id));
  return { ...(cited.length && { lessons_cited: cited }), ...(unknown.length && { lessons_cited_unknown: unknown }) };
}

/** The context caps a game plays with. Games before 2026-12-15 had no caps in their config and used these. */
export function contextFor(context, knowledgeOn) {
  const legacy = {
    decisionMemories: knowledgeOn ? 1 : RECALL_SHOWN.decision, planningMemories: knowledgeOn ? 2 : RECALL_SHOWN.planning,
    knowledgeNodes: 4, decisionRecentChars: 700, planningRecentChars: 1500,
  };
  return { ...legacy, ...(context || {}) };
}

/** What a decision's recall searches with: the question, the stack, and the choices on offer. */
export function decisionQuery(p) {
  const stack = (p.stack || []).map((s) => s.name).filter(Boolean);
  const choices = (p.choices || []).map((c) => c.description || c.name).filter(Boolean);
  return [p.message, ...stack, ...choices].filter(Boolean).join('. ');
}

const untappedIds = (p) => ((p?.board ?? []).find(pl => pl.is_you)?.battlefield ?? []).filter(c => !c.tapped && c.id != null).map(c => String(c.id));

/** The alternative cost he picked on XMage's question and how it was labelled (environment 46), or null. */
export function altCostPick(p, choice, { n, spell = null, logOffset = 0 } = {}) {
  if (choice == null) return null;
  const c = (p?.choices ?? []).find(x => String(x.id ?? x.index) === String(choice));
  const seat = (p?.board ?? []).find(pl => pl.is_you);
  const field = seat?.battlefield ?? [];
  const check = c && altCostCheck(c, field, seat?.mana_pool);
  if (!check) return null;
  const source = /\(source: ([^)]+)\)/u.exec(String(c.description ?? ''))?.[1] ?? spell;
  return { chosen_at: n, choice: String(c.description ?? c.name).replace(/\s*\(source:[^)]*\)/u, ''), spell: source, cost: check.cost,
    label: check.state, ...(check.uncounted.length && { not_counted: check.uncounted }), untapped_before: untappedIds(p), logOffset };
}

/**
 * What XMage did with it, at the next priority stop: "cancelled" when the log says the spell was cancelled, "accepted"
 * when the spell was cast, else "unknown". A cancel records what it cost: lands still untapped and the card back in hand.
 */
export function altCostResult(pick, p, logText = '') {
  const since = String(logText).slice(pick.logOffset);
  const me = (p?.board ?? []).find(pl => pl.is_you);
  const cancelled = /Spell cancelled/iu.test(since);
  const cast = pick.spell && (new RegExp(`cast ${pick.spell.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u').test(since)
    || (p?.stack ?? []).some(s => s.name === pick.spell && s.owner === me?.name));
  const outcome = cancelled ? 'cancelled' : cast ? 'accepted' : 'unknown';
  const after = untappedIds(p);
  const { logOffset, untapped_before, ...rest } = pick;
  return { ...rest, outcome,
    discrepancy: (pick.label === 'payable' && outcome === 'cancelled') || (pick.label === 'not_payable' && outcome === 'accepted'),
    ...(outcome === 'cancelled' && { cost_of_cancel: {
      lands_tapped: untapped_before.filter(id => !after.includes(id)),
      back_in_hand: pick.spell ? (me?.hand ?? []).some(c => c.name === pick.spell) : null,
    } }) };
}

/**
 * Environment 48: he started a spell or ability and passed a choice inside it (a target, usually), so XMage cancelled it
 * and gave priority back with nothing on the record saying so. In 2026-12-18_21-12-41 (#80-#101) Steve cast Fatal Push
 * at Arclight Phoenix's trigger 11 times; each time the only target offered was his own Nethergoyf. Returns the facts
 * for the next priority prompt, or null. Facts only: it never blocks the cast.
 */
export function targetCancel(casting, p, { n, turn } = {}) {
  if (!casting || isPriority(p) || !(p.choices ?? []).length) return null;
  const mine = new Set(((p.board ?? []).find(pl => pl.is_you)?.battlefield ?? []).map(c => String(c.id)));
  const offered = p.choices.map(c => ({ id: String(c.id ?? c.index), name: c.name || c.description || String(c.id),
    ...(mine.has(String(c.id)) && { yours: true }) }));
  return { id: casting.id ?? null, name: casting.name, action: casting.action, message: p.message ?? '', offered, n, turn,
    ...(/^GAME_PLAY_X?MANA$/u.test(p.action_type ?? '') && { paying: true }) };
}

export function cancelledCastLine(c) {
  if (!c) return '';
  const verb = c.action === 'activate' ? 'activating' : 'casting';
  const what = c.id ? `${c.id} ${c.name}` : c.name;
  const times = c.times > 1 ? ` That is ${c.times} times this turn.` : '';
  if (c.kind === 'silent') {
    const how = [c.x != null ? `X = ${c.x}` : '', c.modes?.length ? `modes: ${c.modes.join(' + ')}` : ''].filter(Boolean).join('; ');
    const next = c.cause === 'no_legal_target' ? ' Change X or the modes, or choose another action.' : '';
    return `You started ${verb} ${what}${how ? ` (${how})` : ''} and the game cancelled it before casting finished: `
      + `it is still in your ${c.zone.replace('_', ' ')}.${c.cause === 'unreported' ? ' The game gave no reason.' : ''} ${c.why}${times}${next}`;
  }
  const shown = c.offered.map(o => `${o.id} ${o.name}${o.yours ? ' (your permanent)' : ''}`).join(', ');
  return `You started ${verb} ${what} and passed at "${c.message}", so it was cancelled. `
    + `${c.offered.length === 1 ? 'The only choice offered was' : 'The choices offered were'} ${shown}.${times}`
    // The bridge offers a card he called off while paying once more, then not until the next turn (environment 107).
    + (!c.paying ? '' : c.times > 1 ? ` ${c.name} isn't offered again until the next turn.` : ' You can try it once more this turn; a second "no" while paying takes it away until the next turn.');
}

/**
 * 2026-12-21 (2026-12-21_13-53-05_knowledge, #57-#129): he cast Kozilek's Command at X = 1 with "exile target creature
 * with mana value X or less" when the only creature was mana value 2. He never passed anything: XMage found no legal
 * target after the modes, dropped the spell and gave priority back, so environment 48's note never fired and he cast it
 * the same way 16 times. At the next priority stop: a spell he started that is not on the stack, not logged as
 * cast, and still in the zone he cast it from was cancelled by the game. Returns the facts, or null. Never blocks.
 * `since` is the log text after he started it.
 */
export function silentCancel(casting, p, since = '', { n, turn } = {}) {
  if (!casting || casting.action !== 'cast' || casting.id == null || !isPriority(p)) return null;
  const you = (p.board ?? []).find(pl => pl.is_you);
  if (!you) return null;
  const name = String(casting.name ?? '').toLowerCase();
  const log = String(since).toLowerCase();
  if (log.includes(`${String(you.name ?? 'steve').toLowerCase()} cast ${name}`)) return null;
  if ((p.stack ?? []).some(s => String(s?.name ?? '').toLowerCase() === name && (!s.owner || s.owner === you.name || s.is_you))) return null;
  const zone = (casting.zone ? [casting.zone] : ['hand', 'exile', 'command_zone'])
    .find(z => Array.isArray(you[z]) && you[z].some(card => String(card?.id) === String(casting.id)));
  if (!zone) return null;
  const mvNotes = (casting.modes ?? []).map(m => ({ m, note: manaValueTargetNote(m, casting.x, p.board, cardManaValue) }))
    .filter(e => e.note && !e.note.legal);
  const logged = /spell cancelled[^\n]*/iu.exec(String(since))?.[0];
  const cause = logged ? 'reported_cancel' : mvNotes.length ? 'no_legal_target' : 'unreported';
  const why = logged ? `The game log says: "${logged.trim()}"`
    : mvNotes.length ? `Why: "${mvNotes[0].m}" ${mvNotes[0].note.text}.`
      : 'Check the chosen modes, targets and payment before trying again.';
  const short = logged ? logged.trim() : mvNotes.length ? `"${mvNotes[0].m}" had no legal target at X = ${casting.x}` : null;
  return { kind: 'silent', id: String(casting.id), name: casting.name, action: 'cast', zone, cause,
    ...(casting.started_at != null && { started_at: casting.started_at }),
    ...(casting.x != null && { x: casting.x }), ...(casting.modes?.length && { modes: casting.modes }), why, short, n, turn };
}

/** A block XMage refused: the step closed with it, so no block was declared. */
export function lostBlockLine(b) {
  return `Your block "${b.blockers}" was refused by the game (${b.error}), and the declare-blockers step closed with it: no block was declared that combat.`;
}

/** Environment 104: his plan was set aside and the game picked the sources. */
export function asidePlanLine(b) {
  return `Your mana plan "${b.plan}" for ${b.name} couldn't be used (${String(b.reason).split(/(?<=\.)\s/u)[0].replace(/\.$/u, '')}), so the game picked which sources to tap. The spell was still sent.`;
}

export function startedCasting(p, move, why, by, n) {
  if (!isPriority(p) || move?.args?.choice == null) return null;
  const c = (p.choices || []).find((x) => String(x.id ?? x.index) === String(move.args.choice));
  if (!c || !['cast', 'activate'].includes(c.action)) return null;
  const fromExile = Boolean(exileCast(p, c));
  const commander = commandZoneCast(p, c);
  // The cost and the lands untapped when it started let each payment step say what is paid and what is owed (environment 28).
  const you = (p.board ?? []).find((pl) => pl.is_you);
  const manaSources = you?.battlefield ?? [];
  const untapped = manaSources.filter(x => !x.tapped && x.id != null).map(x => String(x.id));
  const zone = ['hand', 'exile', 'command_zone'].find(z => Array.isArray(you?.[z]) && you[z].some(x => x.id === c.id));
  const card = zone ? you[zone].find(x => x.id === c.id) : null;
  const cost = commander ? commander.cost : c.mana_cost;
  // Environment 83: what the spell is (type line, colorless or its colors), for spend restrictions; kicker is no longer an
  // unknown modifier, because each kicker paid is added to the cost as he answers (payment-context.mjs).
  const spell = c.action === 'cast' || fromExile || commander ? spellFacts(c.name || card?.name, c) : null;
  // Environment 85: a modifier whose own text excludes this spell (mana value, colorless, type) doesn't count. For an X
  // spell, a "mana value N or greater" modifier applies only from some X up: it is kept as a threshold, and the cost
  // turns uncertain only when the X announced reaches it (decide.mjs noteManaChoice, xCost).
  const permanents = [card, ...(p.board ?? []).flatMap(seat => seat.battlefield ?? [])].filter(Boolean);
  // Environment 95: convoke, improvise and delve change nothing with no untapped creature or artifact and no graveyard.
  // Chord of Calling at X = 4 with four lands went through as "unverified" and was cancelled (2026-12-25_20-31-20 #149).
  const idle = rule => (/^convoke\b/iu.test(rule) && Array.isArray(you?.battlefield) && !manaSources.some(x => !x.tapped && (x.card_types ?? []).includes('Creature')))
    || (/^improvise\b/iu.test(rule) && Array.isArray(you?.battlefield) && !manaSources.some(x => !x.tapped && (x.card_types ?? []).includes('Artifact')))
    || (/^delve\b/iu.test(rule) && Array.isArray(you?.graveyard) && !you.graveyard.length);
  const changing = permanents.flatMap(permanent => (permanent.rules ?? []).filter(rule => /\b(?:affinity|convoke|delve|improvise|emerge|offering|escalate|bargain)\b/iu.test(rule)
    && !(permanent === card && idle(rule))
    // Environment 102: a keyword line is about its own card. Emry's affinity on the Mage's side made Indomitable Creativity's
    // cost "unverified", and X = 3 with three lands was cancelled (2026-12-26_18-29-36 #75).
    && !(permanent !== card && /^(?:affinity for|convoke|delve|improvise|emerge|escalate|bargain|[\w ]*offering)\b/iu.test(String(rule).trim()))).map(rule => ({ rule, own: permanent === card })));
  const keyword = changing.length > 0;
  const modifiers = permanents.flatMap(permanent => (permanent.rules ?? []).filter(rule => /costs? .*\b(?:less|more)\b/iu.test(rule) && !(permanent !== card && /\bthis spell costs\b/iu.test(rule))
    && !(permanent !== card && modifierExcludes(rule, spell))).map(rule => ({ rule, own: permanent === card })));
  const thresholds = spell?.xBaseMv != null && modifiers.length && modifiers.every(m => !m.own && mvThreshold(m.rule) != null)
    ? modifiers.map(m => mvThreshold(m.rule)) : null;
  const costUncertain = keyword || (modifiers.length > 0 && !thresholds);
  // Environment 100: uncertain only because he can pay part of it with creatures, artifacts or his graveyard (decide.mjs xCost).
  const helped = keyword && !modifiers.length && changing.every(c => c.own && /^(?:convoke|improvise|delve)\b/iu.test(c.rule));
  const xThreshold = !keyword && thresholds ? { mv: Math.min(...thresholds), base: spell.xBaseMv } : null;
  const warp = warpOnly(c) ? warpCost(card?.rules) : null;
  return { id: c.id != null ? String(c.id) : null, name: c.name || c.description || 'spell',
    ...(warp && { alt: { label: 'warp (alternative cost)', cost: warp } }), action: fromExile || commander ? 'cast' : c.action,
    ...(spell?.type_line && { spell }),
    ...(fromExile && { fromExile }), zone, started_at: n, why: String(why || '').slice(0, 200), by,
    ...(cost && { cost, untapped, manaSources: manaSources.filter(x => untapped.includes(String(x.id))),
      initialMana: floatingMana(you), ...(costUncertain && { costUncertain }), ...(helped && { helped }), ...(xThreshold && { xThreshold }) }) };
}
import { creatureTypeLines, modifierExcludes, mvThreshold, spellFacts } from './payment-context.mjs';
import { createNarrator } from './narration.mjs';
import { lethalAttackLines, moonLine, untapLoopLines } from './line-facts.mjs';
import { withShortNames } from './card-names.mjs';
import { createLoops, loopLines, loopRefusal } from './loops.mjs';
import { createObligations, landsPlayed, obligationLines, underwritingLines } from './obligations.mjs';
import {
  createLedger, applyOps, closeSpentHolds, expireHolds, tableReadOut, tableReadText, raiseFlags, raisePolicyReviewFlags, raiseContradictionFlag, assessStrategyAssumptions, raiseMissedWindowFlag, expireTurnPolicies,
  renderLedger, renderFilteredLedger, renderPlanning, openFlags, checkAdherence, checkServes,
  observeCommander, reconcileCommander, finishCommanderGoal, estimateTokens as ledgerTokens,
  duplicateTasks,
  landDropHolds,
} from './plans.mjs';
import { assessLedgerPremises, assessExecutionOutcome } from './premise.mjs';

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

function modelCallCost({ usage, messages, content, latency }) {
  const details = usage.prompt_tokens_details;
  const reads = details?.cached_tokens;
  const writes = details?.cache_write_tokens;
  return {
    latency_ms: Math.round(latency),
    prompt_tokens: usage.prompt_tokens ?? messages.reduce((sum, m) => sum + estimateTokens(m.content), 0),
    completion_tokens: usage.completion_tokens ?? estimateTokens(content),
    estimated: usage.prompt_tokens == null || usage.completion_tokens == null,
    // Keep an explicit provider zero. Missing fields mean the provider did not report the count.
    ...(Number.isInteger(reads) && reads >= 0 && { cached_tokens: reads }),
    ...(Number.isInteger(writes) && writes >= 0 && { cache_write_tokens: writes }),
  };
}

/** XMage's answer when nothing happened since the last pull: not history, so it never reaches a prompt. */
const NO_EVENTS = /^No game events recorded yet\.?$/u;

/** A new history chunk as it joins what came before: none when XMage had nothing new, and without its "Turn N (X):"
 * line when the text before it already ends inside that same turn (its lines are indented under it). */
export function historyChunk(text, before = '') {
  const chunk = String(text || '').trim();
  if (!chunk || NO_EVENTS.test(chunk)) return '';
  const lastTurn = [...String(before).matchAll(/^Turn \d+ \([^)]*\):$/gmu)].at(-1)?.[0];
  const [head, ...rest] = chunk.split('\n');
  return `${lastTurn && head === lastTurn ? rest.join('\n') : chunk}\n`;
}

/** The last maxChars of the history, starting at a whole line, and at a turn's own line when one fits, so a turn's
 * lines are never shown without the turn they belong to. */
export function recentWindow(text, maxChars) {
  const all = String(text || '').trim();
  if (all.length <= maxChars) return all;
  const cut = all.slice(-maxChars);
  const turn = cut.search(/^Turn \d+ \(/mu);
  if (turn > 0) return cut.slice(turn);
  const line = cut.indexOf('\n');
  return line >= 0 ? cut.slice(line + 1) : cut;
}

/** Pulls XMage's game history and log incrementally into the record. Best-effort: evidence
 * gathering never stops a game. */
export function createEvidence(bridge, record, { keepChars = 1400, onHistory = () => {} } = {}) {
  let historyCursor;
  let logCursor;
  let events = 0;
  let logText = '';
  let recent = '';
  let rolling = '';
  let all = '';
  let hits = null;
  let lastPullAt = null;
  return {
    /** Environment 65: every combat hit this game, with its attacker (table-view.mjs), for the table summary. */
    get hits() { return (hits ??= combatHits(all)); },
    /** The last n whole turns of the game's history (a four-player round for the planner). */
    lastTurns(n) { return lastTurns(all, n); },
    get events() { return events; },
    /** When the last history call that answered was sent (ms): the bridge log covers what came after (environment 45). */
    get lastPullAt() { return lastPullAt; },
    get logText() { return logText; },
    get historyText() { return rolling; },
    /** XMage's history since the last call, for the planning call: the newest 1500 characters. */
    takeRecent(maxChars = 1500) { const out = recentWindow(recent, maxChars); recent = ''; return out; },
    /** Rolling recap of the last few turns/events for decisions and table talk (non-destructive). */
    peekRecent(maxChars = 700) { return recentWindow(rolling, maxChars); },
    async pull(atDecision) {
      let observed = '';
      const sentAt = Date.now();
      try {
        const h = await bridge.call('get_game_history', historyCursor != null ? { cursor: historyCursor } : {});
        lastPullAt = sentAt;
        if (h?.history && String(h.history).trim()) {
          record.events([{ at_decision: atDecision, event_count: h.event_count ?? null, history: h.history }]);
          const chunk = historyChunk(h.history, rolling);
          if (chunk) {
            observed = chunk;
            try { if (h.cursor == null || h.cursor !== historyCursor) onHistory(chunk); } catch { /* speech never blocks evidence */ }
            recent += historyChunk(h.history, recent);
            rolling = `${recentWindow(rolling + chunk, keepChars)}\n`;   // the window trims its last newline; without it the next turn ran on
            all += chunk;
            hits = null;
            events += h.event_count ?? 1;
          }
        }
        if (h?.cursor != null) historyCursor = h.cursor;
      } catch { /* the game may have just ended */ }
      try {
        const g = await bridge.call('get_game_log', logCursor != null ? { cursor: logCursor } : {});
        if (g?.log) { record.appendLog(g.log); logText += g.log; }
        if (g?.cursor != null) logCursor = g.cursor;
      } catch { /* same */ }
      return observed;
    },
  };
}

/** Who won, from what the loop saw live: the bridge is gone once the game ends.
 * The bridge reports player_dead when Steve dies, so a duel that ends without it was won by
 * Steve, unless XMage's log says outright that he lost or conceded. (The log runs entries
 * together with no line breaks, "Steve gained 3 lifeMage lost 1 life", so only whole
 * "... the game" phrases count; a loose "Steve ... lost" match once called a win a loss.) */
export function decideWinner({ endReason, last, lastBoard, logText, seatName = 'Steve', finalLife = null, eliminated = [] }) {
  // Four-player Commander (2026-12-21): one opponent at 0 life or gone is an elimination, not Steve's win. He wins
  // only as the last player standing; his own loss is a loss whoever is left.
  const seats = (lastBoard?.length ?? 0) > 2 || (finalLife?.length ?? 0) > 2;
  if (seats) return podWinner({ endReason, last, lastBoard, logText, seatName, finalLife, eliminated });
  // Steve vs. Steven (2026-12-18): both bridges report player_dead when either player dies, so player_dead alone can't
  // say who. Steve's first win over Steven (2026-12-18_20-36-40) was scored a loss on both seats that way, though the
  // bridge log said "Steven has lost the game. Steve has won the game". XMage's own words and life totals go first.
  const log = logText || '';
  // The seat's own name: "Steven has lost" never matches "Steve" (a space must follow the name).
  const name = String(seatName).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`${name} has won the game`, 'iu').test(log)) return 'steve';
  if (new RegExp(`${name} (has )?(lost|conceded|left) the game`, 'iu').test(log)) return 'opponent';
  const mine = (finalLife || []).find((l) => l.seat === seatName);
  if (mine && Number(mine.life) <= 0) return 'opponent';
  if (mine && (finalLife || []).some((l) => l.seat !== seatName && Number(l.life) <= 0)) return 'steve';
  const me = (lastBoard || []).find((pl) => pl.is_you);
  if (me && me.life <= 0) return 'opponent';
  if (last?.player_dead || endReason === 'player_dead') return 'opponent';
  if (endReason === 'game_over') return 'steve';
  return 'unknown';
}

function podWinner({ endReason, last, lastBoard, logText, seatName, finalLife, eliminated }) {
  const log = logText || '';
  const name = String(seatName).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`${name} has won the game`, 'iu').test(log)) return 'steve';
  if (new RegExp(`${name} (has )?(lost|conceded|left) the game`, 'iu').test(log)) return 'opponent';
  const me = (lastBoard || []).find(pl => pl.is_you);
  const mine = (finalLife || []).find(l => l.seat === seatName);
  if ((mine && Number(mine.life) <= 0) || (me && (me.life <= 0 || me.has_left))) return 'opponent';
  if (last?.player_dead || endReason === 'player_dead') return 'opponent';
  const out = new Set(eliminated.map(e => e.player));
  const others = (lastBoard || []).filter(pl => !pl.is_you).map(pl => pl.name);
  const finalOut = name => out.has(name) || (finalLife || []).some(l => l.seat === name && Number(l.life) <= 0) ||
    (lastBoard || []).some(pl => pl.name === name && (pl.has_left || pl.life <= 0));
  if (endReason === 'game_over' && others.length && others.every(finalOut)) return 'steve';
  return 'unknown';
}

/** Opponents newly out of a pod since the last board: lost (has_left from the bridge) or at 0 life. */
export function newlyEliminated(board, known = new Set()) {
  return (board || []).filter(seat => seat && !seat.is_you && !known.has(seat.name) && seatOut(seat))
    .map(seat => ({ player: seat.name, how: seat.has_left ? 'left' : 'life', life: seat.life }));
}

/** Where Steve finished in a pod: first if he won, else one place behind every opponent still in when he went out. */
export function podPlacement({ winner, players, eliminated = [] }) {
  if (!players || players <= 2) return null;
  if (winner === 'steve') return 1;
  if (winner !== 'opponent') return null;
  return players - eliminated.length;
}

/** True when the decision falls in Steve's own turn. */
function isMyTurn(p) {
  const me = (p?.board || []).find((pl) => pl.is_you);
  return Boolean(me?.is_active);
}

/**
 * Environment 38 (2026-12-18): split a planning reply's "ops" list into ops that parse and fragments that don't, so one
 * broken op no longer sinks the reply. Gemma 12B sent {"kind":"control","player":"opponent","life_total","max":0} in
 * every planning call of two games; the whole reply failed and the retry only quoted the parser's position.
 * Returns null when there is no "ops" list to read.
 */
export function salvageOps(content) {
  const text = String(content ?? '');
  const start = text.search(/"ops"\s*:\s*\[/u);
  if (start < 0) return null;
  let i = text.indexOf('[', start) + 1;
  const ops = [];
  const broken = [];
  let depth = 0;
  let from = -1;
  let inString = false;
  let escaped = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') { if (depth === 0) from = i; depth += 1; continue; }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0 && from >= 0) {
        const fragment = text.slice(from, i + 1);
        try { ops.push(JSON.parse(fragment)); } catch (e) { broken.push({ index: ops.length + broken.length, fragment, error: e.message }); }
        from = -1;
      }
      continue;
    }
    if (ch === ']' && depth === 0) break;
  }
  if (depth > 0 && from >= 0) broken.push({ index: ops.length + broken.length, fragment: text.slice(from), error: 'the op never closed' });
  return { ops, broken };
}

/** What is wrong with a fragment, in words he can act on, with the shape he probably meant. */
export function brokenOpHint(fragment) {
  const text = String(fragment ?? '');
  const hints = [];
  // Backslash-escaped quotes are the commonest break from local models (harness audit 2026-12-20: 25 replies).
  if (text.includes('\\"')) hints.push('it has backslash-escaped quotes (\\"); write plain " around every key and value');
  const bare = bareKey(text);
  if (bare) hints.push(`"${bare}" has no value: every key needs one, like "${bare}": 3`);
  if (/^life/iu.test(bare ?? '') || /"life"\s*:/u.test(text)) hints.push('a life total is its own criterion: {"kind": "life", "player": "opponent", "max": 0}');
  if (!hints.length) {
    // Where JSON.parse stopped, so the fix points at the right place.
    let at = null;
    try { JSON.parse(text); } catch (e) { at = Number(/position (\d+)/u.exec(e.message)?.[1]); }
    hints.push(Number.isFinite(at) ? `it stops being valid JSON at "${text.slice(Math.max(0, at - 25), at + 15)}"` : 'it isn\'t valid JSON');
  }
  return hints.join('; ');
}

/**
 * A string sitting where an object key should be, with no colon after it ({"op": "keep", "goal1"}). A string inside
 * a list is a value, not a key: "mid_game" in "when": ["early_game", "mid_game"] used to be named as a key with no value.
 */
function bareKey(text) {
  const stack = [];
  let prev = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const word = text.slice(i + 1, j);
      let k = j + 1;
      while (/\s/u.test(text[k] ?? '')) k++;
      if (stack.at(-1) === '{' && (prev === '{' || prev === ',') && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(word) && /[,}]/u.test(text[k] ?? '')) return word;
      prev = '"';
      i = j;
      continue;
    }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
    if (!/\s/u.test(ch)) prev = ch;
  }
  return null;
}

/** Environment 68: the numbers a repair is judged on. */
function repairStats(stage, repair, attempt) {
  const valid = ownOps(stage.r.applied).length;
  return {
    first_pass: { ops: valid + (stage.r.rejected ?? []).length, valid },
    groups: refusalGroups(stage.r).map(g => g.length),
    replaced: ownOps(repair?.applied).length,
    echoes: attempt?.echoes ?? 0,
    result: attempt?.result ?? null,
  };
}

export function planRetryText(error, rejected, { broken = [], repeat = false } = {}) {
  const lines = [];
  if (repeat) lines.push('This is the same reply that failed before. Change the part named below.');
  for (const b of broken) lines.push(`Op ${b.index + 1} isn't valid JSON: ${b.fragment.length > 220 ? `${b.fragment.slice(0, 220)}…` : b.fragment}\n  ${brokenOpHint(b.fragment)}.`);
  if (error && !broken.length) lines.push(`That didn't work: ${error}.`);
  const rest = rejected.filter(r => !r.broken);
  if (rest.length) lines.push('Some ops didn\'t work:', ...rest.map((r) => `- ${JSON.stringify(r.op)}: ${r.error}`));
  return `${lines.join('\n')}\nSend your whole answer again, fixed, as one JSON object: {"ops": [...]}.`;
}

function reconsiderText(note, coachNotes = '') {
  const head = coachNotes ? `${coachNotes}\n\n` : '';
  return `${head}Brad, your coach, asks you to reconsider${note ? `: ${note}` : '.'}\nLook at the decision again and reply with one JSON object.`;
}

function retryText(error) {
  return `That didn't work: ${error}. Look at the legal choices again and reply with one JSON object.`;
}

/** Environment 74: the same non-priority prompt in the same step with the same stack, or null for a priority window. */
export function repeatKey(p) {
  if (!p || (p.action_type === 'GAME_SELECT' && /^Play (?:spells|instants)/iu.test(String(p.message ?? '')))) return null;
  return JSON.stringify([p.context, (p.stack ?? []).map(s => [s.name, s.source_id, (s.targets ?? []).map(t => t.id)]), opportunityKey(p, false)]);
}

function opportunityKey(p, includeSequence = true) {
  return p && JSON.stringify([includeSequence ? p.game_seq : null, p.action_type, p.message, p.response_type, p.required, p.can_cancel,
    p.choices?.map(choice => [choice.id, choice.index]), p.min, p.max, p.items]);
}

/** Whether any card in view can fetch from outside the game: a wish, Karn's -2, a Lesson. */
export function reachesSideboard(p) {
  const texts = [];
  for (const pl of p?.board || []) for (const c of [...(pl.battlefield || []), ...(pl.hand || [])]) texts.push(...[].concat(c?.rules || []));
  for (const s of p?.stack || []) texts.push(...[].concat(s?.rules || []));
  return /outside the game|from your sideboard|\blearn\b/iu.test(texts.join(' '));
}

/**
 * Play one game to its end. Everything external is injected so tests can run
 * it against a fake bridge and a fake model.
 *   bridge     { call(name, args) }
 *   callModel  async ({ messages, temperature, maxTokens }) -> { content, usage }
 *   record     from createGameRecord
 */
export async function playGame(options) {
  let observation;
  try {
    return await playGameLoop(options, observer => { observation = observer; });
  } finally {
    observation?.stop();
  }
}

/** Build the situated state projection passed to recall from the current prompt and ledger. */
export function buildSituatedContext(p, { ledger, recent = '', kind = 'decision', stateRevision = null, applicability = false, triggerReason = null, format = null, matchup = null, trajectory = null } = {}) {
  const me = (p?.board || []).find((pl) => pl.is_you) || {};
  const them = (p?.board || []).filter((pl) => !pl.is_you);
  const visibleCards = [...new Set([
    ...names(me.hand),
    ...names(me.battlefield),
    ...them.flatMap((pl) => names(pl.battlefield)),
    ...((p?.stack || []).map((s) => s.name).filter(Boolean)),
    ...((p?.incoming_attackers || []).map((a) => a.name).filter(Boolean)),
    ...((p?.choices || []).map((c) => c.name).filter(Boolean)),
  ])];
  const activeEntries = (ledger?.entries || []).filter((e) => e.status === 'active');
  // The live ledger keeps an entry's level in `type`, a replay's parsed ledger in `kind`; until 2026-12-15 only `kind`
  // was read, so live games never had a strategy here. The strategy says how; the bare win goal is the fallback.
  const level = (e) => e.type ?? e.kind;
  const strategyEntry = activeEntries.find((e) => level(e) === 'strategy') || activeEntries.find((e) => level(e) === 'goal');
  const activeObjectives = activeEntries.map((e) => e.versions?.at(-1)?.text).filter(Boolean);
  const plannerScopes = { strategy: [], objective: [], plan: [], task: [], policy: [] };
  for (const e of activeEntries) {
    const t = level(e);
    if (!Object.hasOwn(plannerScopes, t)) continue;
    const v = e.versions?.at(-1);
    if (v?.text) plannerScopes[t].push({ id: e.id, text: v.text, ...(v.scope?.decisions?.length && { decisions: v.scope.decisions }) });
  }
  // The situation tags a memory's conditions are checked against (memory-applicability.mjs); null when no board was read.
  // Trajectory tags (life_falling, board_gap_growing) come from this game's history; without it they are unknown.
  const facts = boardFacts(p);
  trajectory?.observe(p);
  const moving = trajectory?.tags(p) ?? null;
  return {
    decisionType: inferDecisionType(p, kind),
    tags: facts ? [...situationTags(facts), ...(moving ?? [])] : null,
    trajectoryKnown: moving !== null,
    phase: p?.context || null,
    activeStrategy: strategyEntry?.versions?.at(-1)?.text || '',
    activeObjectives,
    plannerScopes,
    ...(triggerReason && { triggerReason }),
    ...(format && { format }),
    ...(matchup && { matchup }),
    visibleCards,
    ...(applicability && { applicability, handCards: Array.isArray(me.hand) ? names(me.hand) : null }),
    recentChanges: String(recent || '').slice(-400),
    stateRevision,
  };
}

/** The text of his active strategy and its objectives, for telling a new discovery from one already planned for. */
function activeStrategyText(ledger) {
  return (ledger?.entries || []).filter(e => e.status === 'active' && ['strategy', 'objective', 'plan', 'sequence'].includes(e.type ?? e.level))
    .map(e => e.versions?.at(-1)?.text || '').join(' ');
}

/**
 * Distinguishes actionable coaching directives/corrections (which should trigger a planner review)
 * from ordinary conversational questions (which should not unnecessarily invoke planning).
 */
export function isActionableCoaching(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  const isPureQuestion = /\?\s*$/u.test(s) && !/\b(?:don't|do not|stop|instead|try to|switch|focus on|always|never|should|cast|use|save|hold|play|remove|kill|destroy|exile|attack|block)\b/iu.test(s);
  if (isPureQuestion) return false;
  return /\b(?:don't|do not|stop|instead|try to|focus on|switch|should|next time|from now on|plan|strategy|policy|always|never|wrong|miscount|no \w+ counters|use your|cast |save |hold |play |skip |avoid |prefer |prioritize|wait for|keep )\b/iu.test(s);
}

/** Play cannot start substantive planning until setup has reached the normal game. */
export function commanderPlanningTrigger(p, { ready = false, lastReview = 0, flags = [], changed = [], viabilityReview = null, opportunities = [], coachMessages = [], eliminations = [], readShifts = [], sequences = null } = {}) {
  const player = p.board?.find(seat => seat.is_you);
  const turn = turnOf(p.context);
  const operational = Array.isArray(player?.hand) && turn > 0 &&
    !/\b(?:mulligan|starting player|bottom of (?:your|the) library)\b/iu.test(p.message || '') &&
    (ready || isPriority(p) && /\b(?:upkeep|draw|main|combat|end step|cleanup)\b/iu.test(p.context || ''));
  if (!operational) return { status: 'deferred', reason: 'requires_operational_state' };
  // Environment 93: a sequence is planned in his own main phase, with his draw and land drop known. Half of the
  // environment-90 batch's scheduled reviews ran in the opponent's turn, before he had drawn.
  if (sequences?.open) return { status: 'deferred', reason: 'step_in_progress' };
  if (!ready && sequences && !sequences.point) return { status: 'deferred', reason: 'own_main_phase' };
  if (!ready) return { status: 'triggered', reason: 'required_context_available' };
  // Environment 105: attackers are declared and only "whom" is left. Every review waits one question for the attack.
  if (requestKind(p).kind === 'attack_target') return { status: 'deferred', reason: 'attack_in_progress' };
  if (coachMessages.length) {
    return { status: 'triggered', reason: 'coach_chat', coach_messages: coachMessages.slice(0, 5) };
  }
  // Four-player Commander (2026-12-21): an opponent leaving changes every plan aimed at the table.
  if (eliminations.length) return { status: 'triggered', reason: 'pod_changed', eliminations: eliminations.slice() };
  if (sequences) {
    if (turn > lastReview && sequences.point) return { status: 'triggered', reason: 'scheduled_review' };
    if (sequences.back) return { status: 'triggered', reason: sequences.back.status === 'completed' ? 'sequence_done' : 'sequence_stopped', sequence: sequences.back };
    // While a sequence runs, a finished objective, a stale read or an opportunity waits for its end.
    if (sequences.busy) return { status: 'deferred', reason: 'sequence_running' };
    // A changed objective is worth a plan only while there is something left to play.
    if (!sequences.play) changed = changed.filter(item => item.status === 'invalidated');
  }
  // Environment 78: an opponent's board moved well past what his read of them saw (power, life, a player out).
  if (readShifts.length) return { status: 'triggered', reason: 'table_read_stale', read_shifts: readShifts.map(({ name, why }) => ({ name, why })) };
  if (changed.some(item => item.status === 'invalidated')) return { status: 'triggered', reason: 'material_state_change' };
  if (viabilityReview) return { status: 'triggered', reason: 'plan_invalidated', viability_review: viabilityReview };
  // Environment 58: a broken strategy assumption calls a reconsideration, which also shows the deck's design intent.
  if (flags.some(flag => flag.scope === 'strategy')) return { status: 'triggered', reason: 'strategy_reconsideration' };
  if (changed.some(item => item.type === 'objective' || item.type === 'task')) return { status: 'triggered', reason: 'objective_changed' };
  if (flags.length) return { status: 'triggered', reason: 'policy_or_plan_review' };
  // Environment 52: something that may change how he wins (strategic-opportunity.mjs), all pending ones in one review,
  // and only where he has priority with an empty stack, so the review sees what the move actually did.
  if (opportunities.length && isPriority(p) && !(p.stack?.length)) {
    return { status: 'triggered', reason: 'strategic_opportunity', opportunities: opportunities.map(o => ({ kind: o.kind, text: o.text })) };
  }
  if (turn > lastReview && !sequences) return { status: 'triggered', reason: 'scheduled_review' };
  return { status: 'current', reason: 'no_review_due' };
}

async function playGameLoop({
  bridge, callModel, record, mode = 'planning', temperature = 0.2, maxTokens = 300,
  log = () => {}, clock = () => performance.now(), startRetries = 150, startRetryMs = 2000, callRetryMs = 1000, planMaxTokens = 600,
  control = null, recall = null, recallKnowledge = null, rules = null, deckMemory = '', captureVisibleState = false, commander = false, format = null, sideboard = [], promptMode = 'modular',
  retrievalMode = 'hybrid', policyMode = 'filtered', knowledgeRouting = 'both', deckMemoryRevision = null, knowledgeRevisions = null,
  context = null, scheduler = 'shadow', investigateHandlers = null, pinnedPrompts = null, calibration = false, readTerminal = null, readEnding = null, seatName = 'Steve',
  matchup = null, designIntent = [], first = null, stackDelayMs = 0, deckIntel = false, deckList = null, opponentCards = [], deckId = null, deckRevision = null, tactical = null,
  activationTransactions = process.env.MAGIC_ACTIVATION_TRANSACTIONS !== 'off', sequences = false,
  obligations: obligationsOption = process.env.MAGIC_OBLIGATIONS !== 'off', loops: loopsOption = process.env.MAGIC_LOOPS !== 'off',
}, keepObserver) {
  // matchup (environment 24, archetypes.mjs): both seats' archetypes and themes, the opponent's as disclosed to Steve.
  // It opens every prompt and gates which knowledge applies. Null for games without labelled decks.
  const matchupText = matchupLine(matchup);
  // Environment 51 (bridge-interventions.mjs): every bridge result is read for what the bridge answered for Steve.
  // The records go to the game folder, never into his decision rows' choices, and his next prompt names them.
  const interventions = createInterventions({ log,
    write: record?.folder ? data => fs.writeFileSync(path.join(record.folder, INTERVENTIONS_FILE), `${JSON.stringify(data, null, 2)}\n`) : undefined });
  bridge = withShortNames(withInterventions(bridge, interventions), { cards: opponentCards });
  // After Stop (2026-12-23) the match is ended in XMage and the bridge shuts down about a second later; a call in
  // flight then fails ("Bridge processor is shut down"). That is the stop, not a bridge failure: answer it as the game's
  // end, and the loop's stop check records 'stopped'.
  // call and readChoice are covered: the loop acts on both, and a seat can be in either when the bridge goes (in game
  // 18-11-19 Steven's seat failed with call covered, so most likely in readChoice). readObservation is left alone: the observer already absorbs a failed read.
  if (control?.shouldStop) {
    const live = bridge;
    const afterStop = (error) => {
      if (control.shouldStop()) return { game_over: true, stopped_by: 'stop' };
      throw error;
    };
    bridge = { ...live, call: (...args) => live.call(...args).catch(afterStop),
      ...(live.readChoice && { readChoice: (...args) => live.readChoice(...args).catch(afterStop) }) };
  }
  const loopStartedAt = Date.now();
  // context: the run's pinned context caps (recall config, 2026-12-15); without them, the caps every earlier game used.
  const caps = contextFor(context, KNOWLEDGE_MODES.has(mode) && typeof recallKnowledge === 'function');
  // rules (D-023, optional): (p) -> { text, ids } | null, the official rules for the keywords in view. Off unless given.
  // recall (the Memory rung; the server's memory search): async (text) -> searchMemories' result, or null.
  // control (the server's runtime; absent in plain runs): onEvent(type, data), beforeDecision, coachNotes, review, shouldStop.
  // Every hook is optional, and with none the loop is exactly the benchmark loop.
  const emit = (type, data) => { try { control?.onEvent?.(type, data); } catch { /* a viewer never stops a game */ } };
  const system = pinnedPrompts?.system ?? systemPrompt(mode, { commander });
  const planningOn = PLANNING_MODES.has(mode);
  const activations = activationTransactions ? createActivationTransactions() : null;
  const memoryOn = MEMORY_MODES.has(mode) && typeof recall === 'function';
  const knowledgeOn = KNOWLEDGE_MODES.has(mode) && typeof recallKnowledge === 'function';
  if (MEMORY_MODES.has(mode) && !memoryOn && !knowledgeOn) throw new Error(`the ${mode} rung needs the memory search (play it through the server)`);
  const recalledIds = new Map();   // memory id -> times shown this game

  const recallFrame = row => ({
    n: row.n, kind: row.at_decision ? 'planning' : 'decision', at_decision: row.at_decision ?? row.n,
    turn: row.turn, context: row.context ?? null, message: row.message ?? null, rules: row.rules ?? null,
    state_revision: row.prompt_revision ?? row.state_revision ?? null,
  });

  // Memories shown at each prompt, kept so one can move under its principle (absorbRecalled).
  const shownMemories = new WeakMap();

  /**
   * Knowledge for one prompt, situated like memory (M-17). A deck memory recalled for the same prompt that is an
   * example of a recalled principle is shown under it instead of as separate advice; `absorbed` records which.
   */
  async function rememberKnowledge(row, p, situated = null) {
    if (!knowledgeOn) return '';
    try {
      const found = await recallKnowledge({ p, ledger, row, limit: caps.knowledgeNodes, ...(situated && { situated }) });
      let text = found?.rendered || '';
      const nodes = text ? (found?.nodes ?? []) : [];
      const shown = shownMemories.get(row) || [];
      const examples = new Map();
      const absorbed = [];
      for (const node of nodes) {
        for (const inst of node.instances || []) {
          const m = shown.find((x) => x.id === inst.id);
          if (!m || absorbed.some((a) => a.memory === m.id)) continue;
          examples.set(node.id, [...(examples.get(node.id) || []), m]);
          absorbed.push({ memory: m.id, node: node.id });
        }
      }
      if (absorbed.length) text = renderKnowledgeBlock(nodes, { examples, line: (m) => lessonLine(m).replace(/^- /u, '') });
      row.knowledge_recall = {
        query: found?.query ?? null, candidates: found?.candidates, matches: found?.matches,
        ...(found?.algorithm && { algorithm: found.algorithm }),
        ...(found?.lanes && { lanes: found.lanes }),
        ...(found?.filtered_out?.length && { filtered_out: found.filtered_out }),
        ...(absorbed.length && { absorbed }),
        details: found?.details ?? [], injected_text: text,
        nodes: nodes.map(({ id, revision, title, standing, principle, evidence_refs, decks, instances }) => ({
          id, revision, title, standing, principle, evidence_refs: evidence_refs?.slice(0, 6),
          ...(decks && { decks }), ...(instances?.length && { instances: instances.map((i) => i.id) }),
        })),
      };
      emit('knowledge_recall', { ...recallFrame(row), ...row.knowledge_recall });
      return text;
    } catch (e) {
      row.knowledge_recall = { error: e.message };
      emit('knowledge_recall', { ...recallFrame(row), ...row.knowledge_recall });
      return '';
    }
  }

  /** The memory block without the memories now shown under their principle (the prompt still carries their ids). */
  function absorbRecalled(row, block) {
    const absorbed = row.knowledge_recall?.absorbed;
    if (!block || !absorbed?.length) return block;
    const gone = new Map(absorbed.map((a) => [a.memory, a.node]));
    const next = renderRecall((shownMemories.get(row) || []).filter((m) => !gone.has(m.id)));
    if (row.recall) {
      row.recall.injected_text = next;
      row.recall.absorbed = absorbed;
      row.recall.selected = (row.recall.selected || []).map((d) => (gone.has(d.id)
        ? { ...d, reason: `shown as the example under principle ${gone.get(d.id)}` } : d));
    }
    return next;
  }

/** One recall for a prompt: the memories shown, and the whole search recorded on the row (for the mind screen). */
  async function remember(row, text, shown, situated = null) {
    if (!memoryOn || !text.trim()) return '';
    const t0 = clock();
    let found = null;
    try { found = await recall(text, situated ? { situated, topicLimit: situated.applicability ? shown : Math.max(8, shown) } : undefined); } catch (e) {
      row.recall = { query: text, error: e.message };
      emit('recall', { ...recallFrame(row), ...row.recall });
      return '';
    }
    // Only what the search matched: a memory joined by a link to one picked (chat's second hop) can share nothing
    // with this moment, and a prompt line is worth more here than in chat.
    const memories = recalledToShow(found, shown);
    const injected = new Set(memories.map(m => m.id));
    const block = renderRecall(memories);
    shownMemories.set(row, memories);
    for (const m of memories) recalledIds.set(m.id, (recalledIds.get(m.id) || 0) + 1);
    row.recall = {
      query: text, ms: Math.round(clock() - t0), candidates: found?.candidates ?? 0, strategy: found?.strategy ?? null,
      ...(found?.meaning ? { meaning: found.meaning } : {}),
      ...(found?.situationTags !== undefined ? { situation_tags: found.situationTags, unconditioned: found.unconditioned } : {}),
      ...(found?.algorithm != null ? { algorithm: found.algorithm } : {}),
      ...(found?.recallWeights != null ? { recall_weights: found.recallWeights } : {}),
      ...(situated?.stateRevision != null ? { state_revision: situated.stateRevision } : {}),
      ...(found?.branch != null ? { branch: found.branch } : {}),
      ...(found?.revision !== undefined ? { pinned_revision: found.revision } : {}),
      ...(found?.filteredOut?.length ? { filtered_out: found.filteredOut } : {}),
      ...(found?.laneLimits ? { lane_limits: found.laneLimits } : {}),
      retrieved: memories.map((m) => ({
        id: m.id,
        key: m.key,
        revision: m.memoryRevision ?? found?.revision ?? null,
        card_relevant: m.cardRelevant ?? true,
      })),
      shown: [...injected],
      injected_text: block,
      selected: (found?.details || []).map(detail => ({
        ...detail, injected: injected.has(detail.id),
        ...(!injected.has(detail.id) && { reason: detail.bucket === 'topic' ? 'gameplay prompt limit' : 'linked memory outside gameplay topic picks' }),
      })),
      skipped: found?.skipped || [], displaced: found?.displaced || [],
      memories: memories.map(m => ({
        id: m.id, fact: m.fact, category: m.category, source: m.lesson?.source ?? m.source_scope ?? null,
        status: m.lesson?.status ?? null, scope: m.deck_id ?? found?.deckId ?? null,
        revision: m.memoryRevision ?? found?.revision ?? null, origins: m.recallOrigins ?? null,
      })),
    };
    totals.memory.recalls += 1;
    totals.memory.shown += memories.length;
    if (found?.meaning && !found.meaning.used) {
      totals.memory.words_only = (totals.memory.words_only ?? 0) + 1;
      const why = found.meaning.reason || 'unknown';
      totals.memory.words_only_why = { ...(totals.memory.words_only_why ?? {}), [why]: (totals.memory.words_only_why?.[why] ?? 0) + 1 };
    }
    emit('recall', { ...recallFrame(row), ...row.recall });
    return block;
  }
  let fulfillStartedAt = null;
  const timedBridge = {
    readChoice: bridge.readChoice?.bind(bridge),
    readObservation: bridge.readObservation?.bind(bridge),
    call: (name, args) => { fulfillStartedAt = clock(); return bridge.call(name, args); },
  };
  const warden = createTableWarden({ bridge: timedBridge });
  // Environment 65: the rolling window keeps enough for a four-player round; each prompt still takes its own share.
  // Narration (2026-12-23): his reason rides with the history line that confirms the move, by decision number.
  const narrator = createNarrator();
  const evidence = createEvidence(bridge, record, { keepChars: Math.max(6000, caps.decisionRecentChars), onHistory: text => {
    const narration = narrator.confirmHistory(text);
    emit("speech-history", { text, ...(narration.length && { narration }) });
  } });
  /** A decision's history: a duel's share, and more for each seat past two, so a round of a pod fits. */
  const decisionRecent = p => evidence.peekRecent(Math.round(caps.decisionRecentChars * Math.max(1, (p?.board?.length ?? 2) / 2)));
  const autoRetrieval = retrievalMode !== 'active';
  const activeRetrieval = retrievalMode !== 'automatic';
  let latestPrompt = null;
  const searchDeck = deckIntel && deckList
    ? createDeckIntel({
      deck: deckList, deckId, deckRevision,
      getState: () => ({
        board: latestPrompt?.board ?? situation?.current?.board ?? [],
        hand: latestPrompt?.hand ?? situation?.current?.hand ?? [],
        stack: latestPrompt?.stack ?? situation?.current?.stack ?? [],
      }),
    })
    : null;
  const investigator = createInvestigationService({
    ...(investigateHandlers || {}),
    searchDeck: investigateHandlers?.searchDeck ?? searchDeck,
    searchDeckMemory: recall
      ? async (query, { situated } = {}) => {
        const found = await recall(query, situated ? { situated } : undefined);
        const memories = (found?.memories || []).slice(0, 4);
        return {
          ok: true,
          results: memories.map((m) => ({ id: m.id, key: m.key, fact: m.fact, category: m.category })),
          rankings: (found?.details || []).slice(0, 4).map((d, idx) => ({ id: d.id, rank: idx + 1, score: d.score })),
          source_ids: memories.map((m) => `memory:${m.id}${m.memoryRevision != null ? `@r${m.memoryRevision}` : ''}`),
          injected_text: renderRecall(memories) || 'No matching deck memories found.',
        };
      }
      : null,
    searchKnowledge: recallKnowledge
      ? async (query) => {
        const found = await recallKnowledge({ p: { message: query, choices: [] }, ledger, row: { n: 0 } });
        const nodes = found?.nodes || [];
        return {
          ok: true,
          results: nodes.map((n) => ({ id: n.id, revision: n.revision, title: n.title, standing: n.standing })),
          rankings: (found?.details || []).map((d, idx) => ({ id: d.id, rank: idx + 1, score: d.score })),
          source_ids: nodes.map((n) => `knowledge:${n.id}@r${n.revision}`),
          injected_text: found?.rendered || 'No matching domain knowledge found.',
        };
      }
      : null,
    getHistoryText: () => evidence.historyText || evidence.logText,
    clock,
  });
  let lastBoard = null;
  const eliminated = [];             // pod opponents out of the game, in order (2026-12-21)
  const pendingEliminations = [];
  let pendingPlanningChanges = [];

  const attempts = createAttempts(); // environment 34: execution attempts, kept apart from the ledger
  const viabilityLatch = createViabilityLatch(); // persistent, deduplicated plan-health review latch
  const castEvents = []; // correlated cast evidence: spell identity + instance id + targets per cast action
  let activeCastEvent = null;
  const landEntries = createLandEntries(); // environment 36: pay-life-or-enter-tapped payments
  let lastFailedPlanReply = ''; // environment 38: a planning reply identical to one that failed is named as a repeat
  const taskRows = []; // environment 33: what each scheduled decision did with his tasks, for the game's task numbers
  const totals = {
    decisions: 0, asked: 0, first_attempt_valid: 0, model_calls: 0, prompt_tokens: 0, completion_tokens: 0,
    tokens_estimated: false, think_ms: [], outcomes: {}, turns: 0,
  };
  // The Planning rung's ledger (every built rung has one).
  let strictPaymentStop = null;
  // Environment 93: sequences in place of plans and tasks. Off, the ledger and prompts are the ones before it.
  const sequencesOn = Boolean(planningOn && commander && sequences);
  let ledger = planningOn ? createLedger({ commander, sequences: sequencesOn }) : null;
  const runner = sequencesOn ? createSequenceRunner() : null;
  // Environment 96: what he owes, kept by the runtime beside the ledger. Off (MAGIC_OBLIGATIONS=off), nothing is shown or refused.
  const debts = commander && obligationsOption ? createObligations() : null;
  // Environment 98: what each lap of a loop costs and gives. Off (MAGIC_LOOPS=off), nothing is shown or refused.
  const laps = commander && loopsOption ? createLoops() : null;
  let loopInterrupt = null;
  const deckNames = Array.isArray(deckList?.cards) ? [...new Set(deckList.cards.map(c => c.name))] : null;
  const trajectory = createTrajectory();
  let passRun = { key: null, count: 0 };
  let attackRun = { turn: null, attackers: new Map() };
  const attackList = createAttackList();
  const tracksSituation = commander && typeof bridge.readObservation === 'function';
  const situation = tracksSituation ? createSituation(observation => {
    const updated = structuredClone(ledger);
    observation.planning = [
      ...reconcileCommander(updated, observation),
      ...observeCommander(updated, { board: observation.board, turn: observation.turn,
        observation: observation.observation, revision: observation.revision,
        // Temporal objectives (environment 57) read their "until" events from the turn structure here.
        clock: { turn: observation.turn, active: observation.active_player || null, phase: observation.phase ?? null, step: observation.step ?? null } }),
    ];
    pendingPlanningChanges.push(...observation.planning);
    observation.recall = 'stale';
    record.observation?.(observation);
    ledger = updated;
    emit('observation', { observation, ledger });
  }) : null;
  let warnedAboutObservation = false;
  const observer = situation ? observeWhilePlaying(bridge.readObservation, situation, {
    onError: error => {
      if (!warnedAboutObservation) log(`Seat observation unavailable: ${error.message}`);
      warnedAboutObservation = true;
    },
  }) : null;
  if (observer) keepObserver(observer);
  let lastPlannedTurn = 0;
  let planningReady = false;
  let lastPlanningAttempt;
  const refreshedReads = new Set(); // environment 78: each read triggers at most one refresh
  // Environment 79: a keep-pick (Slaughter the Strong) answered once with a list. queue: ids still to send; kept: ids
  // currently picked (XMage un-picks one picked twice); ending: the selection was finished and XMage asks to end it.
  let keepRun = null;
  // A planning call that failed waits for a new turn or a new planning change before trying again. Keyed on the board
  // revision alone, it re-ran at nearly every decision: 51 failed calls (102 model calls) in game 2026-12-17_15-26-42.
  let failedPlanning = null;
  const reviewedFlags = new Set();
  // Environment 52: his own moves since the last planning call, his reasoning beside what the runtime saw happen.
  const digest = planningOn && commander ? createPlannerDigest() : null;
  const opportunities = planningOn && commander ? createOpportunityWatch({ isLand: isLandCard }) : null;
  if (MEMORY_MODES.has(mode)) totals.memory = { recalls: 0, shown: 0, distinct: 0 };
  if (planningOn) totals.planning = { calls: 0, model_calls: 0, prompt_tokens: 0, completion_tokens: 0, think_ms_total: 0, outcomes: {} };

  /** One planning call: his ledger ops for the turn that's starting. A failed call leaves the ledger as it was. */
  async function plan(p, turn, trigger) {
    latestPrompt = p;
    const planning = totals.planning.calls + 1;
    const t0 = clock();
    const players = p.board?.length ?? 2;
    const sinceLast = evidence.takeRecent(Math.round(caps.planningRecentChars * Math.max(1, players / 2)));
    // Environment 65: in a pod the planner sees at least the last whole round, however recently it last planned
    // (a re-plan at round 6 had seen only turns 19 to 21 of 2026-12-21_22-03-20).
    const round = players > 2 ? evidence.lastTurns(players) : '';
    const recentText = round.length > sinceLast.length ? round : sinceLast;
    const feasibilityText = commander ? renderTurnFeasibility(p, { recent: recentText }) : '';
    const digestText = digest?.take() ?? '';
    // Whatever the reason for this call, pending opportunities are shown once and then cleared.
    const reviewText = opportunityText(trigger?.opportunities ?? opportunities?.pending() ?? []);
    // Environment 95: a win on the board belongs in the plan, not only in the choice after it.
    const winning = commander ? [...loopLines(p), ...untapLoopLines(p), ...lethalAttackLines(p)] : [];
    const moon = commander ? moonLine(p) : null;
    const owed = obligationLines(p);
    const prices = underwritingLines(p, { hand: true });
    const boardText = [renderBoard(p.board, { choices: p.choices }), planningStack(p), owed.length ? `=== OBLIGATIONS ===\n${owed.join('\n')}\nPlan around these first: no goal, strategy or sequence may leave a fatal one unpayable.` : '',
      prices.length ? `=== PAY LATER ===\n${prices.join('\n')}` : '', moon, winning.length ? `=== WINNING LINE ===\n${winning.join('\n')}` : ''].filter(Boolean).join('\n\n');
    let prompt = renderPlanning({ ledger, boardText, feasibilityText, recent: readableHistory(recentText, { you: p.board?.find(s => s.is_you)?.name }), turn, digest: digestText, review: reviewText,
      players, glance: tableGlance(p.board, evidence.hits, { players }).join('\n'),
      pressure: commander ? pressure(p.board, evidence.hits, { players }) : null, board: p.board,
      seats: commander ? seatFacts(p.board, evidence.hits, { players }) : null, sequence: runner ? sequenceReport(ledger, { trigger }) : [],
      sequencePoint: runner?.planningPoint(p) && hasPlay(p) && !activeSequence(ledger) ? { fetches: fetchable(p, deckList), land: (p.choices ?? []).some(c => c.action === 'land'),
        playable: [...new Set((p.choices ?? []).filter(c => c.action === 'land' || c.action === 'cast' || graveyardCast(c)).map(c => c.name))].slice(0, 12) } : null });
    // The first step of a new sequence has to be possible here (in his main phase; elsewhere it waits).
    const stepCheck = runner?.planningPoint(p) ? step => { const c = precondition(step, p); return c.status === 'cannot' ? c.text : null; } : null;
    if (trigger?.undone) prompt = `=== LAST ATTEMPT ===\n${cancelledCastLine(trigger.undone)}\n\n${prompt}`;
    if (trigger?.loop) prompt = ['=== LOOP STOPPED ===', trigger.loop, 'Plan the rest of the turn from what you have now.', '', prompt].join('\n');
    if (trigger?.transaction_regressions?.length) {
      prompt = ['=== BLOCKED EXECUTION ===', JSON.stringify(trigger.transaction_regressions),
        'The board below and current stack are authoritative. Review the affected work using the observed result. Costs already paid remain spent.',
        `Current stack: ${JSON.stringify(p.stack ?? null)}`, '', prompt].join('\n');
    }
    const row = { n: planning, turn, at_decision: totals.decisions + 1, context: p.context, prompt,
      ...(digestText && { digest: digestText }),
      ...(trigger && { trigger: { ...trigger } }),
      ...(situation && { state_revision: situation.current?.game_seq === p.game_seq ? situation.current.revision : null }),
      open_flags_before: openFlags(ledger).map((f) => f.id), attempts: [], calls: [] };
    const situatedPlan = buildSituatedContext(p, { ledger, kind: 'planning', stateRevision: row.state_revision ?? null, applicability: commander, triggerReason: trigger?.reason ?? null, format, matchup, trajectory });
    // Architectural boundary: Commander Planner receives observable state, authoritative rules, scope-aware
    // domain knowledge, and the existing intent ledger — never experiential deck memories.
    const recalledPlan = !commander && autoRetrieval ? await remember(row, planningQuery(p, ledger), caps.planningMemories, situatedPlan) : '';
    const knowledgeText = autoRetrieval ? await rememberKnowledge(row, p, situatedPlan) : '';
    const remembered = absorbRecalled(row, recalledPlan);
    const planRules = commander && rules ? (() => { try { return rules(p); } catch { return null; } })() : null;
    const sbLine = Array.isArray(sideboard) && sideboard.length
      ? `Sideboard (${sideboard.reduce((s, c) => s + (c.count || 1), 0)}): ${sideboard.map(c => `${c.count || 1}× ${c.name}`).join(', ')}`
      : '';
    if (sbLine) row.prompt = prompt = `=== SIDEBOARD / WISHBOARD ===\n${sbLine}\n\n${prompt}`;
    if (planRules?.text) {
      row.rules = planRules.ids;
      row.prompt = prompt = `=== RULES ===\nThe official rules for keywords in view:\n${planRules.text}\n\n${prompt}`;
    }
    if (remembered) row.prompt = prompt = `${remembered}\n\n${prompt}`;
    if (knowledgeText) row.prompt = prompt = `=== DOMAIN KNOWLEDGE ===\n${knowledgeText}\n\n${prompt}`;
    // Environment 58: Brew design intent, only when he forms or reconsiders a strategy (design-intent.mjs).
    const strategic = commander ? strategicPlanningReason(ledger, trigger) : null;
    const intentText = renderDesignIntent(designIntent, strategic);
    if (intentText) {
      row.design_intent = { reason: strategic, shown: designIntent.map(m => m.id), revision: deckMemoryRevision ?? null };
      row.prompt = prompt = `${intentText}\n\n${prompt}`;
    }
    if (matchupText) row.prompt = prompt = `=== MATCHUP ===\n${matchupText}\n\n${prompt}`;
    if (trigger?.eliminations?.length || eliminated.length) {
      const left = (p.board || []).filter(seat => !seat.is_you && !seatOut(seat)).map(seat => `${seat.name} (${seat.life} life)`);
      const news = (trigger?.eliminations ?? []).map(e => `${e.player} has just lost the game.`).join(' ');
      row.prompt = prompt = `=== THE TABLE ===\n${news ? news + ' ' : ''}Out: ${eliminated.map(e => e.player).join(', ') || 'nobody'}. Still in against you: ${left.join(', ') || 'nobody'}. Plans aimed at a player who is out no longer apply.\n\n${prompt}`;
    }
    const coachNotes = control?.coachNotes?.() || '';
    if (coachNotes) row.prompt = prompt = `${coachNotes}\n\n${prompt}`;
    if (trigger?.coach_messages?.length) {
      const lines = trigger.coach_messages.map((m) => `- Operator: "${String(m).slice(0, 400)}"`).join('\n');
      const coachBlock = [
        '=== OPERATOR COACHING (THIS GAME ONLY — NOT PERSISTENT MEMORY) ===',
        lines,
        'Review your active strategy, objectives, plans, tasks and policies in light of this coaching. Retire or revise any superseded entries using normal ops, or keep your existing strategy with a reason if no revision is warranted.',
      ].join('\n');
      row.prompt = prompt = `${coachBlock}\n\n${prompt}`;
    }
    const basePlanSystem = pinnedPrompts?.planning ?? planningSystemPrompt(mode, { commander, sequences: sequencesOn });
    const planSystem = searchDeck
      ? `${basePlanSystem}\nDeck intelligence is available: {"queries":[{"source":"deck","query":"..."}]} searches your authoritative starting decklist with observable zone accounting (derived tags are classifications only, not strategic relevance; query an exact card name for full Oracle text).`
      : basePlanSystem;
    const messages = [{ role: 'system', content: planSystem }, { role: 'user', content: prompt }];
    let result = null;
    let planInvestigateHops = 0;
    // Environment 68: targeted repair. stage is the first reply's applyOps result, kept uncommitted while only its
    // refused ops go back to him; an escalation (a repair that touches an accepted op) adds a third, whole-answer call.
    let stage = null;
    let maxAttempts = 2;
    const repairOn = commander;
    for (let attempt = 1; attempt <= maxAttempts && !result; attempt++) {
      const a = { n: attempt, ...(stage && { kind: 'repair' }) };
      const callStart = clock();
      let content = '';
      let lastCost = null;
      try {
        const res = await callModel({ messages, temperature, maxTokens: planMaxTokens, phase: 'planning' });
        calls.answered();
        content = res?.content ?? '';
        const usage = res?.usage || {};
        lastCost = { ...modelCallCost({ usage, messages, content, latency: clock() - callStart }), observed: observeCall({ res }) };
        row.calls.push(lastCost);
        totals.planning.prompt_tokens += lastCost.prompt_tokens;
        totals.planning.completion_tokens += lastCost.completion_tokens;
      } catch (e) {
        row.calls.push({ latency_ms: Math.round(clock() - callStart), error: e.message, observed: observeCall({ error: e }) });
        a.result = 'model_error';
        a.error = `the model call failed (${e.message})`;
        await callFailed(e);
      }
      totals.planning.model_calls += 1;
      a.raw = content;
      a.call = row.calls.length - 1;
      if (commander && row.state_revision != null && situation.current?.revision !== row.state_revision) {
        row.attempts.push({ ...a, result: 'stale_state', error: 'The visible seat state changed while planning.' });
        break;
      }
      const queries = !a.result && activeRetrieval ? parseInvestigationRequest(content) : null;
      if (queries) {
        (row.investigations ||= []);
        if (planInvestigateHops < MAX_INVESTIGATION_HOPS) {
          planInvestigateHops += 1;
          const inv = await investigator.investigate(queries, { stage: 'planner', stateRevision: row.state_revision ?? null, situated: situatedPlan, planningCall: row.n });
          row.investigations.push({
            retrieval_mode: retrievalMode, stage: 'planner', state_revision: row.state_revision ?? null,
            hop: planInvestigateHops, budget_exhausted: false, queries: inv.records,
            additional_latency_ms: lastCost?.latency_ms ?? 0,
            additional_prompt_tokens: lastCost?.prompt_tokens ?? 0,
            additional_completion_tokens: lastCost?.completion_tokens ?? 0,
          });
          messages.push({ role: 'assistant', content }, { role: 'user', content: `=== INVESTIGATION RESULTS ===\n${inv.text}\n\nNow update your ledger with one JSON object {"ops":[...]}.` });
        } else {
          row.investigations.push({
            retrieval_mode: retrievalMode, stage: 'planner', state_revision: row.state_revision ?? null,
            hop: planInvestigateHops + 1, budget_exhausted: true, queries: [],
            additional_latency_ms: lastCost?.latency_ms ?? 0,
            additional_prompt_tokens: lastCost?.prompt_tokens ?? 0,
            additional_completion_tokens: lastCost?.completion_tokens ?? 0,
          });
          messages.push({ role: 'assistant', content }, { role: 'user', content: 'Investigation budget exhausted. Reply now with one JSON object {"ops":[...]}.' });
        }
        attempt -= 1;
        continue;
      }
      if (!a.result) {
        let parsed = parseReply(content);
        if (parsed.repaired) a.repaired = parsed.repaired;
        const late = parsed.ok && Array.isArray(parsed.reply.ops) ? continuedOps(content) : [];
        if (late.length) { parsed.reply.ops.push(...late); a.continued_ops = late.length; }
        // An empty sequence is his way of saying he makes no play this turn. There is nothing to establish.
        if (runner && parsed.ok && Array.isArray(parsed.reply.ops)) parsed.reply.ops = parsed.reply.ops.filter(o => !(o?.type === 'sequence' && Array.isArray(o.steps) && !o.steps.length));
        // Environment 38: an identical reply to one that already failed is named as a repeat, and a reply whose ops
        // list holds a broken op keeps the ops that do parse.
        const same = content.trim() && (content.trim() === lastFailedPlanReply || row.attempts.some(x => x.raw?.trim() === content.trim()));
        if (same) a.repeat = true;
        let broken = [];
        if (!parsed.ok) {
          // The repaired reply's salvage, when it keeps more ops (2026-12-20_17-55-48 plan #13: 5 ops instead of 1).
          let salvage = salvageOps(content);
          for (const fix of repairJson(content)) {
            const fixed = salvageOps(fix.text);
            if (fixed && (!salvage || fixed.ops.length > salvage.ops.length)) { salvage = fixed; a.repaired = fix.repaired; }
          }
          if (salvage && !salvage.broken.length && salvage.ops.length) {
            a.parse_error = parsed.error;
            parsed = { ok: true, reply: { ops: salvage.ops } };
          } else if (salvage && salvage.broken.length && (salvage.ops.length || salvage.broken.length)) {
            broken = salvage.broken;
            a.salvaged = { kept: salvage.ops.length, broken: broken.map(b => ({ index: b.index, fragment: b.fragment.slice(0, 400), error: b.error })) };
            a.parse_error = parsed.error;
            parsed = { ok: true, reply: { ops: salvage.ops } };
          }
        }
        a.broken = broken;
        if (!parsed.ok) { a.result = 'unparseable'; a.error = parsed.error; }
        else if (!Array.isArray(parsed.reply.ops)) { a.result = 'unparseable'; a.error = 'the reply needs "ops": a list'; }
        else if (stage) {
          // The repair reply: replacements go onto the staged ledger, with the first pass's labels still resolving.
          a.parsed = parsed.reply;
          a.kind = 'repair';
          const board = commander ? p.board : situation?.current?.board ?? p.board;
          const sorted = sortRepairOps(parsed.reply.ops, stage.ops, stage.r, stage.r.labels);
          a.echoes = sorted.echoes.length;
          if (sorted.touches.length) {
            a.result = 'escalated';
            a.touches = sorted.touches.map(t => ({ op: t.op, target: t.target }));
          } else {
            const r = applyOps(stage.r.ledger, sorted.replacements, { turn, board, planning, decision: row.at_decision, priorLabels: stage.r.labels, stepCheck });
            a.applied = r.applied;
            a.rejected = [...broken.map(b => ({ op: { fragment: b.fragment.slice(0, 220) }, error: `not valid JSON: ${brokenOpHint(b.fragment)}`, broken: true })), ...r.rejected];
            a.result = a.rejected.length || ownOps(r.applied).length < stage.r.rejected.length ? 'partial' : 'ok';
            // Commit the staged first pass plus whatever the repair added; a rolled-back repair adds nothing.
            result = { ledger: r.rolled_back ? stage.r.ledger : r.ledger, applied: [...stage.r.applied, ...(r.rolled_back ? [] : r.applied)], rejected: a.rejected };
            row.repair = { ...repairStats(stage, r, a), ...provenance({ first: stage.r, repair: r.rolled_back ? { applied: [], rejected: r.rejected } : r, syntaxRepaired: stage.syntaxRepaired }) };
          }
        } else {
          a.parsed = parsed.reply;
          const board = commander ? p.board : situation?.current?.board ?? p.board;
          const r = applyOps(ledger, parsed.reply.ops, { turn, board, planning, decision: row.at_decision, stepCheck });
          a.applied = r.applied;
          a.rejected = [...broken.map(b => ({ op: { fragment: b.fragment.slice(0, 220) }, error: `not valid JSON: ${brokenOpHint(b.fragment)}`, broken: true })), ...r.rejected];
          if (!a.rejected.length) { a.result = 'ok'; result = r; }
          else if (attempt === maxAttempts && r.applied.length && !r.rolled_back) { a.result = 'partial'; result = r; }
          else a.result = 'rejected_ops';
          if (attempt === 1 && repairOn && a.result === 'rejected_ops' && canRepair({ ...r, rejected: a.rejected })) {
            stage = { r: { ...r, rejected: a.rejected }, ops: parsed.reply.ops, broken, syntaxRepaired: Boolean(a.repaired), content };
          }
        }
      }
      row.attempts.push(a);
      if (a.kind === 'repair' && !result && a.result !== 'escalated') {
        // An unusable repair reply (unparseable, no ops list, a model error): the staged first pass still commits.
        a.result = a.result ?? 'repair_failed';
        result = { ledger: stage.r.ledger, applied: stage.r.applied, rejected: stage.r.rejected };
        row.repair = { ...repairStats(stage, null, a), ...provenance({ first: stage.r, syntaxRepaired: stage.syntaxRepaired }) };
      }
      if (!result && attempt === 1 && stage) {
        messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: repairPrompt(stage.r, { broken: stage.broken }) });
      } else if (!result && attempt === 1) {
        messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: planRetryText(a.error, a.rejected || [], { broken: a.broken ?? [], repeat: a.repeat }) });
      } else if (!result && a.result === 'escalated') {
        // A repair that would change an accepted op: nothing staged commits; one whole-answer retry from the start.
        row.repair = { ...repairStats(stage, null, a), escalated: true, touches: a.touches };
        messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: `That repair would change ops that were already accepted (${a.touches.map(t => t.target).join(', ')}). Instead, send your whole answer again, fixed, as one JSON object: {"ops": [...]}.\n${planRetryText(null, stage.r.rejected, { broken: stage.broken })}` });
        stage = null;
        maxAttempts = 3;
      }
    }
    const last = row.attempts.at(-1);
    if (!result) lastFailedPlanReply = String(last?.raw ?? '').trim() || lastFailedPlanReply;
    row.outcome = !result ? 'plan_failed'
      : row.repair && !row.repair.escalated ? (last.result === 'ok' ? 'planned_after_repair' : 'partial')
        : last.result === 'partial' ? 'partial' : row.attempts.length === 1 ? 'planned' : 'planned_after_retry';
    if (result) ledger = result.ledger;
    if (result) runner?.planned(ledger, p, result.applied);
    // Environment 41: citations he put on single ops count with the reply's own.
    const parsedPlan = row.attempts.find(x => x.parsed)?.parsed;
    const opLessons = (result?.applied ?? []).flatMap(x => x.lessons ?? []);
    Object.assign(row, citedLessons([...(Array.isArray(parsedPlan?.lessons) ? parsedPlan.lessons : []), ...opLessons], row.recall?.shown));
    row.applied = result?.applied ?? [];
    row.rejected = last.rejected ?? [];
    row.ledger_after = ledger;
    const refusedSequence = row.rejected.find(r => r.op?.type === 'sequence');
    lostSequence = refusedSequence && !row.applied.some(a => a.type === 'sequence') ? { n: row.n, error: refusedSequence.error } : null;
    // Environment 39: duplicate active tasks are flagged, not merged.
    const twins = ledger.commander ? duplicateTasks(ledger) : [];
    if (twins.length) row.duplicate_tasks = twins;
    row.think_ms = Math.round(clock() - t0);
    totals.planning.calls += 1;
    totals.planning.think_ms_total += row.think_ms;
    totals.planning.outcomes[row.outcome] = (totals.planning.outcomes[row.outcome] || 0) + 1;
    record.plan(row);
    emit('plan', { row, ledger });
    log(`plan ${planning} (turn ${turn}) -> ${row.outcome}: ${row.applied.map((x) => `${x.op} ${x.id}`).join(', ') || 'no changes'}`);
    return { applied: row.applied, completed: ['planned', 'planned_after_retry', 'planned_after_repair'].includes(row.outcome) };
  }

  // Wait for the game to start: before it does, the bridge answers with an error.
  let p = null;
  if (observer) void observer.refresh();
  for (let i = 0; i <= startRetries; i++) {
    p = await bridge.call('pass_priority', {});
    if (!p?.error) break;
    if (i === startRetries) throw new Error(`the game never started: ${p.error}`);
    await sleep(startRetryMs);
  }

  // A model that stops answering ends the game instead of having it passed away for him (environment 108).
  const calls = createCallWatch({ baseMs: callRetryMs });
  const callFailed = async e => { const wait = calls.failed(e); if (wait && !control?.shouldStop?.()) await sleep(wait); };
  let bridgeErrors = 0;
  let endReason = null;
  let terminal = null;
  let bill = null;      // a payment outside a cast (a Pact's upkeep cost), from its question to the next priority stop
  let picked = null;    // the one ability he chose at the last decision (environment 110)
  let casting = null;   // his spell or ability being put together, and why he started it
  let sequence = null;
  let sequenceTransition = null;
  let suspendWatch = null;          // a suspend card he chose, until we see where it went (environment 45)
  let altCostWatch = null;          // an alternative cost he picked, until XMage accepts or cancels it (environment 46)
  let cancelled = null;             // a spell he started and passed inside, for the next priority prompt (environment 48)
  let cancelledNote = null;
  let lostSequence = null;   // a sequence the ledger refused after its retry, told at his next prompt (environment 107)
  let asidePlan = null;   // a mana plan set aside for auto-tap, told at his next prompt (environment 104)
  let lostBlock = null;   // a block the game refused after its step had closed, told at his next prompt
  const cancelCounts = new Map();
  const cancelWhy = new Map();
  const countCancel = c => {
    if (!c) return null;
    const key = `${c.turn}|${c.id ?? c.name}`;
    cancelCounts.set(key, (cancelCounts.get(key) ?? 0) + 1);
    cancelWhy.set(key, c.short ?? (c.message ? `passed at "${c.message}"` : null));
    return { ...c, times: cancelCounts.get(key) };
  };
  // Choices the game cancelled twice or more this turn, by id, for their line in LEGAL CHOICES (2026-12-21).
  const cancelledThisTurn = turn => new Map([...cancelCounts].filter(([key, times]) => key.startsWith(`${turn}|`) && times >= 2)
    .map(([key, times]) => [key.slice(String(turn).length + 1), { times, why: cancelWhy.get(key) }]));
  const suspended = new Map();      // his cards in exile that he suspended
  await evidence.pull(0);
  while (true) {
    if (p?.board) {
      lastBoard = p.board;
      for (const out of newlyEliminated(p.board, new Set(eliminated.map(e => e.player)))) {
        const entry = { ...out, turn: turnOf(p.context), decision: totals.decisions + 1 };
        eliminated.push(entry);
        pendingEliminations.push(entry);
        if (ledger?.commander) tableReadOut(ledger, out.player);
        log(`${out.player} is out of the game (${out.how === 'left' ? 'lost' : `life ${out.life}`}).`);
        emit('elimination', entry);
      }
    }
    // Stop first (2026-12-23): Stop ends the match in XMage, and that game over is the stop, not a result.
    if (control?.shouldStop?.()) { endReason = 'stopped'; break; }
    if (gameEnded(p)) {
      endReason = p.player_dead ? 'player_dead' : 'game_over';
      const final = await readTerminal?.().catch(error => { log(`Terminal evidence unavailable: ${error.message}`); return null; });
      await observer?.refresh();
      const latest = situation?.current;
      const life = board => (board ?? []).flatMap(player => Number.isFinite(player.life) ? [{ seat: player.name, life: player.life }] : []);
      // The terminal reply can reuse the last pending action's sequence and board. Only END_GAME_INFO supplies final life.
      terminal = { game_seq: p.game_seq ?? null, life: final?.life ?? [],
        ...(final && { source: final.source, game_id: final.game_id }),
        last_observation: latest?.observation ?? null, last_observed_life: life(latest?.board ?? lastBoard) };
      activations?.reconcile(latest ? { ...latest, stack: latest.stack_observed ? latest.stack : null } : p,
        totals.decisions, { terminal: true });
      for (const item of activations?.takeReceipts() ?? []) record.receipt({ type: 'activation_transaction', ...item });
      const pulledBefore = evidence.lastPullAt;
      const history = await evidence.pull(totals.decisions);
      // The bridge exits about a second after GAME_OVER, so the pull above usually fails and END_GAME_INFO never comes.
      // What happened since the last pull that answered is read from the bridge's log (environment 45).
      if (evidence.lastPullAt === pulledBefore && pulledBefore != null && readEnding) {
        const ending = await readEnding(pulledBefore).catch(error => { log(`Bridge log ending unavailable: ${error.message}`); return null; });
        if (ending?.interventions?.length) interventions.mergeLog(ending.interventions);
        if (ending) {
          terminal.ending = ending;
          if (!terminal.life.length && ending.life.length) terminal.final_life = { source: 'bridge_log', life: ending.life };
          if (ending.events.length) {
            record.events([{ at_decision: totals.decisions, source: 'bridge_log', event_count: ending.events.length, history: `  After the last decision (from the bridge's log):\n${ending.events.map(e => `    - ${e}`).join('\n')}` }]);
            record.appendLog(`\n[After the last decision, from the bridge's log]\n${ending.events.join('\n')}\n`);
          }
        } else terminal.ending = { status: 'unrecorded', reason: 'the bridge exited before answering, and its log had nothing after the last pull' };
      }
      observeCommander(ledger, { board: latest?.board ?? lastBoard, history, turn: totals.turns, decision: totals.decisions });
      break;
    }
    // The bridge's loop guard ran out of recovery: the game is stalled, not won or lost (environment 51).
    if (interventions.stalled) { endReason = 'stalled'; log('The bridge reported the game stalled: the same prompts kept returning after it answered them.'); break; }
    if (totals.decisions >= MAX_DECISIONS) { endReason = 'decision_cap'; break; }
    if (control?.shouldStop?.()) { endReason = 'stopped'; break; }
    if (calls.gone) { endReason = 'model_unreachable'; log(`The model stopped answering: ${calls.error}`); break; }
    if (p?.error && !p.action_pending) {
      if (++bridgeErrors > 10) { endReason = 'bridge_errors'; break; }
      log(`bridge error: ${p.error}`);
      await sleep(1000);
      p = await bridge.call('pass_priority', {});
      continue;
    }
    bridgeErrors = 0;
    if (!p?.action_pending) { p = await bridge.call('pass_priority', {}); continue; }
    if (observer) {
      await observer.refresh();
      if (situation.current?.game_seq > p.game_seq && bridge.readChoice) {
        p = await bridge.readChoice();
        if (!p?.action_pending) { p = await bridge.call('pass_priority', {}); continue; }
      }
      if (Array.isArray(p.board)) p = { ...p, board: seatBoard(p.board) };
    }
    if (casting && !isPriority(p)) p = { ...p, casting };
    bill = billInProgress(bill, p);
    if (bill) p = { ...p, bill };
    if (debts) {
      for (const item of debts.observe(p, { n: totals.decisions + 1, logText: evidence.logText })) record.receipt({ type: 'obligation', ...item });
      p = { ...p, obligations: debts.open(), lands_played: landsPlayed(p, evidence.logText), ...(deckNames && { deck_names: deckNames }) };
    }
    if (laps) {
      for (const item of laps.observe(p, { n: totals.decisions + 1, ledger })) record.receipt({ type: 'loop', ...item });
      p = { ...p, loops: laps.view, ...(deckNames && { deck_names: deckNames }) };
      loopInterrupt = laps.takeInterrupt() ?? loopInterrupt;
    }
    let activationPosition = p;
    if (activations?.awaiting() && isPriority(p) && !Array.isArray(p.stack)) {
      const observedPosition = situation?.current;
      if (observedPosition?.game_seq === p.game_seq && observedPosition.stack_observed) {
        activationPosition = { ...p, board: observedPosition.board, stack: observedPosition.stack, observation: observedPosition.observation };
      } else if (bridge.readObservation) {
        const snapshot = await bridge.readObservation().catch(() => null);
        if (snapshot?.available && snapshot.game_seq === p.game_seq && Array.isArray(snapshot.players) && Array.isArray(snapshot.stack)) {
          activationPosition = { ...p, board: snapshot.players, stack: snapshot.stack };
        }
      }
    }
    const regressions = (activations?.reconcile(activationPosition, totals.decisions + 1) ?? [])
      .map(receipt => activationRegression(receipt, sequence, ledger)).filter(Boolean);
    const brokenLine = regressions.find(receipt => receipt.dependencies.some(ref => ref.type === 'sequence'));
    if (brokenLine) {
      sequenceTransition = { event: 'invalidated', reason: brokenLine.reason, previous: sequence, transaction: brokenLine.id };
      sequence = null;
    }
    if (sequence) {
      const observed = observeSequence(sequence, p);
      sequence = observed.line;
      if (observed.transition) sequenceTransition = observed.transition;
    }
    // Environment 93: what the last step came to, and whether the next one can still run, before anything is planned.
    const sequenceEvents = runner?.observe(ledger, p, { n: totals.decisions + 1, logText: evidence.logText }) ?? [];
    for (const item of sequenceEvents) record.receipt({ type: 'sequence_step', ...item });
    emit('pending', { p, n: totals.decisions + 1, ledger, recent: evidence.peekRecent() });
    // Autonomous pause holds the next choice Steve actually has to make, before any planning for it.
    if (control?.beforeOpportunity && !onlyPass(p)) {
      const held = await control.beforeOpportunity({ n: totals.decisions + 1, shouldStop: control.shouldStop });
      if (control.shouldStop?.()) { endReason = 'stopped'; break; }
      if (held && bridge.readChoice) {
        const current = await bridge.readChoice().catch(() => null);
        if (control.shouldStop?.()) { endReason = 'stopped'; break; }
        if (current && (current.game_over || current.player_dead || !current.action_pending || opportunityKey(current) !== opportunityKey(p))) {
          p = current;
          continue;
        }
      }
    }
    opportunities?.observe(p.board);
    for (const done of digest?.settle({ n: totals.decisions + 1, p }) ?? []) {
      if (done.changes.length) opportunities?.discovery(done, activeStrategyText(ledger));
    }

    const before = { board: p.board, turn: turnOf(p.context), decision: totals.decisions + 1 };
    const observed = observeCommander(ledger, before);
    let planningChanges = [];
    let planningTrigger;
    // Environment 35: while a spell or ability is being put together, the board is between zones (Solitude off the
    // hand, Ketramose half-exiled as its evoke cost). Game 2026-12-18_03-09 #84 planned there and read "Solitude is no
    // longer available". Flags and planning wait for the next priority stop.
    const midCast = Boolean(casting) && !isPriority(p);
    if (planningOn && midCast) {
      if (commander) pendingPlanningChanges.push(...observed);
      planningTrigger = commander ? { status: 'deferred', reason: 'spell_in_progress' } : undefined;
    } else if (planningOn) {
      if (commander) pendingPlanningChanges.push(...observed);
      const turnNow = turnOf(p.context);
      const mine = Boolean(p.board?.find(s => s.is_you)?.is_active) || /YOUR_MAIN/u.test(p.context ?? '');
      if (turnNow) observed.push(...expireTurnPolicies(ledger, turnNow, { ownTurn: mine }));
      if (runner && turnNow && mine) observed.push(...expireHolds(ledger, turnNow, { decision: totals.decisions + 1 }));
      if (p.board) {
        observed.push(...closeSpentHolds(ledger, p.board, { turn: turnNow, decision: totals.decisions + 1 }));
        raiseFlags(ledger, p.board, { turn: turnNow, decision: totals.decisions + 1 });
        raisePolicyReviewFlags(ledger, { tags: situationTags(boardFacts(p)), turn: turnNow, decision: totals.decisions + 1 });
        if (commander) {
          assessStrategyAssumptions(ledger, { board: p.board, turn: turnNow, decision: totals.decisions + 1 });
          for (const c of assessLedgerPremises(ledger, p.board, { context: p.context })) {
            raiseContradictionFlag(ledger, {
              planId: c.entry.parent || c.entry.id, entryId: c.entry.id,
              premise: c.assessment.premise, reason: c.assessment.reason,
              evidenceKey: c.assessment.evidence_key, ruleRef: c.assessment.rule_ref,
              turn: turnNow, decision: totals.decisions + 1,
            });
          }
          for (const task of (ledger.entries ?? []).filter(e => e.type === 'task' && e.status === 'active')) {
            const win = windowStatus(task.versions?.at(-1)?.window, p.context);
            if (win.closed) {
              raiseMissedWindowFlag(ledger, {
                planId: task.parent || task.id, entryId: task.id,
                window: task.versions.at(-1).window, phaseLabel: win.phase,
                turn: turnNow, decision: totals.decisions + 1,
              });
            }
          }
        }
      }
      const flags = commander ? openFlags(ledger).filter(flag => !reviewedFlags.has(flag.id)) : [];
      const pendingCoach = control?.peekCoachPlanning?.() ?? [];
      planningTrigger = commander ? commanderPlanningTrigger(p, {
        ready: planningReady, lastReview: lastPlannedTurn, flags, changed: pendingPlanningChanges,
        viabilityReview: viabilityLatch.pending, opportunities: opportunities?.due(turnNow) ?? [],
        coachMessages: pendingCoach, eliminations: pendingEliminations,
        readShifts: planningReady ? readShift(p.board, ledger.table ?? {}).filter(shift => !refreshedReads.has(shift.key)) : [],
        ...(runner && { sequences: { point: runner.planningPoint(p), open: Boolean(runner.open), back: runner.returning(ledger, p),
          busy: Boolean(activeSequence(ledger)) && mine, play: hasPlay(p) } }),
      }) : undefined;
      if (planningTrigger?.reason === 'table_read_stale') for (const shift of readShift(p.board, ledger.table ?? {})) refreshedReads.add(shift.key);
      if (planningTrigger?.reason === 'pod_changed') pendingEliminations.length = 0;
      if (regressions.length && isPriority(p)) {
        planningTrigger = { ...planningTrigger, status: 'triggered', reason: 'transaction_regression',
          transaction_regressions: regressions };
      }
      // A loop that only drains, or a win that just ended, goes back to the planner with the numbers.
      if (loopInterrupt && isPriority(p) && mine) {
        planningTrigger = { ...planningTrigger, status: 'triggered', reason: regressions.length ? planningTrigger.reason : loopInterrupt.reason, loop: loopInterrupt.text };
        loopInterrupt = null;
      }
      const revision = situation?.current?.game_seq === p.game_seq ? situation?.current?.revision ?? null : null;
      const attemptKey = JSON.stringify([revision ?? p.context, turnNow, planningTrigger?.reason, flags.map(flag => flag.id), regressions.map(tx => tx.id)]);
      if (planningTrigger) planningTrigger = { ...planningTrigger, state_revision: revision };
      const sameFailure = failedPlanning && failedPlanning.turn === turnNow && failedPlanning.reason === planningTrigger?.reason &&
        failedPlanning.pending === pendingPlanningChanges.length;
      const shouldPlan = regressions.length || (commander ? planningTrigger.status === 'triggered' && attemptKey !== lastPlanningAttempt && !sameFailure
        : turnNow && turnNow > lastPlannedTurn);
      if (sameFailure && planningTrigger?.status === 'triggered') planningTrigger.waiting = 'failed_this_turn';
      if (planningTrigger?.status === 'triggered' && !shouldPlan) planningTrigger.status = 'incomplete';
      if (shouldPlan) {
        lastPlanningAttempt = attemptKey;
        if (!commander) lastPlannedTurn = turnNow;
        if (planningTrigger?.sequence) runner.returned(ledger, p);
        const pendingCount = pendingPlanningChanges.length;
        // Planning comes before this window's own look at what became of the last cast.
        const undone = cancelled ?? (casting && isPriority(p) ? silentCancel(casting, p, evidence.logText.slice(casting.logOffset ?? evidence.logText.length)) : null) ?? cancelledNote;
        const { applied, completed } = await plan(p, turnNow, undone ? { ...planningTrigger, undone } : planningTrigger);
        // Environment 35: strategy changes per turn, with his reasons, for review (observational).
        for (const c of (applied ?? []).filter(c => c.type === 'strategy' && c.op === 'establish')) {
          totals.strategy_changes ??= { count: 0, by_turn: {}, why: [] };
          totals.strategy_changes.count += 1;
          totals.strategy_changes.by_turn[turnNow] = (totals.strategy_changes.by_turn[turnNow] ?? 0) + 1;
          if (c.why) totals.strategy_changes.why.push({ turn: turnNow, id: c.id, why: c.why });
        }
        if (commander) {
          planningTrigger.status = completed ? 'completed' : 'incomplete';
          failedPlanning = completed ? null : { turn: turnNow, reason: planningTrigger.reason, pending: pendingPlanningChanges.length };
          if (completed) {
            planningReady = true;
            clearViabilityReview(viabilityLatch);
            if (!runner || runner.planningPoint(p)) lastPlannedTurn = turnNow;
            for (const flag of flags) reviewedFlags.add(flag.id);
            if (planningTrigger.reason === 'coach_chat') control?.consumeCoachPlanning?.(planningTrigger.coach_messages?.length ?? 0);
            opportunities?.reviewed(turnNow, { opportunity: planningTrigger.reason === 'strategic_opportunity' });
            pendingPlanningChanges.splice(0, pendingCount);
          } else if (planningTrigger.reason === 'strategic_opportunity' && applied?.length) {
            // The opportunity was already shown and acted on; don't replay the exact same trigger next turn.
            opportunities?.reviewed(turnNow, { opportunity: true });
          } else if (planningTrigger.reason === 'coach_chat' && applied?.length) {
            control?.consumeCoachPlanning?.(planningTrigger.coach_messages?.length ?? 0);
          }
        }
        if (commander) planningChanges = applied.filter(change => change.ending).map(({ id, ending }) => {
          const entry = ledger.entries.find(item => item.id === id);
          return { id, type: entry.type, text: entry.versions.at(-1).text, ...ending };
        });
        observed.push(...observeCommander(ledger, before));
      }
    }

    warden.startDecision();
    const t0 = clock();
    fulfillStartedAt = null;
    const turn = turnOf(p.context);
    let basedOn = situation?.current?.game_seq === p.game_seq ? situation?.current : null;
    if (turn) totals.turns = Math.max(totals.turns, turn);
    const row = {
      n: totals.decisions + 1, turn, context: p.context, action_type: p.action_type, message: p.message,
      response_type: p.response_type, required: p.required ?? null, can_cancel: p.can_cancel ?? null,
      ...(p.yes_label || p.no_label || p.detail ? { yes_label: p.yes_label ?? null, no_label: p.no_label ?? null, detail: p.detail ?? null } : {}),
      pass_legal: passIsLegal(p), choices: p.choices || [], attempts: [], calls: [],
      ...(planningTrigger && { planning_trigger: planningTrigger }),
      ...(situation && { state_revision: basedOn?.revision ?? null, observation: basedOn?.observation ?? null }),
      ...(p.incoming_attackers?.length && { incoming_attackers: p.incoming_attackers }),
      ...(captureVisibleState && { visible_state: {
        board: p.board ?? null, stack: p.stack ?? null, combat: p.combat ?? null,
        incoming_attackers: p.incoming_attackers ?? null, min: p.min ?? null, max: p.max ?? null,
      } }),
      ...(p.items ? { items: p.items, total_min: p.total_min ?? null, total_max: p.total_max ?? null } : {}),
    };
    if (sequenceTransition) row.sequence_transition = sequenceTransition;
    if (sequenceEvents.length) row.sequence_events = sequenceEvents;
    if (runner && activeSequence(ledger)) row.sequence = { id: activeSequence(ledger).id, step: activeSequence(ledger).progress?.cursor ?? 0, open: Boolean(runner.open) };
    // The Planner's Table read (Brad, 2026-12-21): what he knew, believed and intended before this decision, frozen
    // here as a copy. Later reads never rewrite it, so a postgame look at #138 shows #138's own mind.
    if (commander && p.board?.length) {
      const seats = p.board.length;
      row.table_read = structuredClone({
        turn, seats: seatFacts(p.board, evidence.hits, { players: seats }),
        pressure: pressure(p.board, evidence.hits, { players: seats }),
        // Choices whose cost taps or sacrifices his creatures (Station, crew), read from this decision's own options.
        spends: (p.choices ?? []).filter(c => SPENDS_CREATURES.test([c.description, ...(c.playable_abilities ?? [])].filter(Boolean).join(' '))).map(c => String(c.id ?? c.index)),
        read: Object.fromEntries(Object.entries(ledger?.table ?? {}).map(([name, r]) => [name, { assessment: r.assessment ?? null, intent: r.intent ?? null, out: Boolean(r.out) }])),
      });
    }
    // Keep the actual decision context. A reconsideration may replace it with a newly observed position.
    function captureAuditBefore() {
      row.audit ??= { execution: [] };
      row.audit.before = {
        observation: basedOn?.observation ?? null, revision: basedOn?.revision ?? null,
        turn: basedOn?.turn ?? null, active_player: basedOn?.active_player ?? null,
        priority_player: basedOn?.priority_player ?? null, phase: basedOn?.phase ?? null, step: basedOn?.step ?? null,
        context: p.context, board: Array.isArray(p.board) ? seatBoard(p.board) : null,
        stack: structuredClone(p.stack ?? null), combat: structuredClone(p.combat ?? null),
        ledger: planningOn ? structuredClone(ledger) : null,
      };
    }
    function captureExecution(actor, r, attempt = null, move = null, reply = null) {
      if (move && activations) {
        activations.accepted(p, move, r, row.n, activationDependencies(p, move, reply, sequence, ledger));
      }
      if (runner && move?.args && r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) && r.fetched?.action_taken !== 'bridge_intervened_loop') {
        const begun = runner.moved(ledger, p, move.args, { n: row.n, by: actor, logOffset: evidence.logText.length });
        if (begun) { (row.sequence_events ||= []).push(begun); record.receipt({ type: 'sequence_step', ...begun }); }
      }
      if (!row.audit) return;
      const response = r.fetched;
      const error = r.decision === 'ACCEPT' ? bridgeRejected(response) : null;
      const beforeSeq = basedOn?.game_seq ?? p.game_seq;
      const newer = Number.isSafeInteger(response?.game_seq) && Number.isSafeInteger(beforeSeq) && response.game_seq > beforeSeq;
      row.audit.execution.push({
        actor, attempt, receipt: r.receipt?.id ?? null, warden: r.decision,
        authorized: r.decision === 'ACCEPT' ? r.receipt?.claim ?? null : null,
        bridge: r.decision !== 'ACCEPT' ? null : error
          ? { status: 'rejected', error } : response ? {
            status: 'accepted', gameSeq: response.game_seq ?? null, message: response.message ?? null,
            context: response.context ?? null, board: newer && Array.isArray(response.board) ? seatBoard(response.board) : null,
            stack: newer ? response.stack ?? null : null, combat: newer ? response.combat ?? null : null,
            gameOver: response.game_over === true || response.player_dead === true,
          } : null,
      });
    }
    if (commander) captureAuditBefore();
    let next = null;
    // The shadow scheduler & WireSteve policy trace: resolved against live decision + pinned versions.
    // Environment 34: move open execution attempts along with what the game shows now, before scheduling.
    const tracking = scheduler === 'shadow' && planningOn;
    // Environment 36: "pay life or enter tapped" payments followed to his next untap (land-entries.mjs).
    narrator.expire(turn);
    const attacked = narrator.confirmCombat(p.combat);
    if (attacked.length) emit('speech-history', { text: '', narration: attacked });
    const landClosed = observeLandEntries(landEntries, { ...p, n: row.n });
    if (landClosed.length) row.land_entries_closed = landClosed.map(x => ({ id: x.id, land: x.land, status: x.status }));
    const closedNow = tracking ? observeAttempts(attempts, { p, logText: evidence.logText, ledger, n: row.n, priority: isPriority(p) }) : [];
    if (closedNow.length) {
      row.execution_closed = closedNow.map(attemptBrief);
      if (commander && p.board) {
        const assessments = [];
        for (const closedAttempt of closedNow) {
          const oa = assessExecutionOutcome({ attempt: closedAttempt, ledger, board: p.board });
          if (!oa) continue;
          closedAttempt.outcome_assessment = oa;
          assessments.push(oa);
          if (oa.planner_review === 'requested') {
            raiseContradictionFlag(ledger, {
              planId: oa.plan_id ?? oa.task_id, entryId: oa.task_id,
              premise: oa.premise || oa.expected_effect, reason: oa.reason || oa.observed_state,
              evidenceKey: oa.evidence_key, ruleRef: oa.rule_ref,
              turn, decision: row.n,
            });
          }
        }
        if (assessments.length) row.outcome_assessments = assessments;
      }
    }
    const schedule = tracking && !onlyPass(p)
      ? scheduleTasks(ledger, p, { inProgress: inProgress(attempts), usedAt: usedThisTurn(attempts, turn) }) : null;
    if (schedule) row.schedule = schedule;
    const resolveTrace = () => (commander && planningOn && !onlyPass(p)
      ? resolvePolicies(ledger, p, {
        situationCurrent: basedOn ?? situation?.current ?? null,
        stateRevision: basedOn?.revision ?? row.state_revision ?? null,
        observation: basedOn?.observation ?? row.observation ?? null,
        snapshotId: basedOn?.snapshot_id ?? null,
        gameSeq: p.game_seq ?? basedOn?.game_seq ?? null,
        policyMode,
        knowledgeRouting,
        deckMemoryRevision,
        knowledgeRevisions,
      })
      : null);
    const startPolicy = clock();
    const initialTrace = resolveTrace();
    if (initialTrace) {
      row.policy_trace = initialTrace;
      row.diagnostic_timing = { policy_ms: clock() - startPolicy };
    }

    // Back at a priority stop, the spell is on the stack or was cancelled: either way, it's done being put together.
    // Where the suspend card he chose went: exile means suspended, not cast (environment 45).
    if (suspendWatch && suspendWatch.chosen_at !== row.n) {
      const outcome = settleSuspend(suspendWatch, p);
      if (outcome) {
        row.suspend = suspendRecord(suspendWatch, outcome);
        if (outcome === 'suspended') suspended.set(suspendWatch.id, suspendWatch);
        suspendWatch = null;
      } else if (++suspendWatch.waited > 6) suspendWatch = null;
    }
    // What XMage did with the alternative cost he picked (environment 46), once back at a priority stop.
    if (altCostWatch && altCostWatch.chosen_at !== row.n && isPriority(p)) {
      row.alt_cost_result = altCostResult(altCostWatch, p, evidence.logText);
      altCostWatch = null;
    }
    if (isPriority(p)) {
      if (casting && !cancelled) cancelled = countCancel(silentCancel(casting, p, evidence.logText.slice(casting.logOffset ?? evidence.logText.length), { n: row.n, turn: row.turn }));
      casting = null;
      // Environment 120: kept until he is asked something. Found in a window the runtime passed for him, it was thrown away, and
      // his Mana Leak was gone without a word (2026-12-31_21-09-15 #29-#30).
      cancelledNote = cancelled ?? cancelledNote;
      if (cancelled) row.cancelled_cast = cancelled;
      cancelled = null;
      if (cancelledNote && row.turn > cancelledNote.turn + 1) cancelledNote = null;
    }
    // A keep run lasts only through its own selection.
    if (keepRun && !keepPick(p) && !(p.action_type === 'GAME_ASK' && /^Creature selection$/iu.test(String(p.message ?? '')))) keepRun = null;
    const fixed = runner && !keepRun ? runner.answer(ledger, p) : null;
    const fixedMove = fixed ? validateReply({ choice: fixed.choice }, p) : null;
    if (fixedMove?.ok) {
      // Environment 93: an answer the open step of his sequence already gives.
      const r = await warden.act('table_runtime', fixedMove.verb, fixedMove.args, fixed.why);
      captureExecution('runtime', r, null, fixedMove);
      record.receipt(r.receipt);
      row.outcome = 'sequence_step';
      row.decided_by = 'runtime';
      row.runtime_move = { verb: fixedMove.verb, args: fixedMove.args, why: fixed.why, sequence: fixed.sequence, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      if (next) runner.auto(); else runner.refused();
      if (!next && bridge.readChoice) next = await bridge.readChoice().catch(() => null);
      row.first_attempt_valid = null;
    } else if (onlyManaForBill(p) != null) {
      // Environment 109: one of these abilities can pay the bill and the rest can't, so there is nothing to ask.
      const move = { verb: 'mtg_choose', args: { choice: onlyManaForBill(p) } };
      const why = `The only mana here that can pay ${p.bill.cost} for ${p.bill.name}.`;
      const r = await warden.act('table_runtime', move.verb, move.args, why);
      captureExecution('runtime', r, null, move);
      record.receipt(r.receipt);
      row.outcome = 'bill_mana';
      row.decided_by = 'runtime';
      row.runtime_move = { ...move, why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      if (next) noteManaChoice(bill, p, move.args);
      else if (bridge.readChoice) next = await bridge.readChoice().catch(() => null);
      row.first_attempt_valid = null;
    } else if (onlyAnswer({ ...p, casting }, picked?.n === row.n - 1 ? picked : null)) {
      // Environment 110: one of the answers is the ability he just chose, or the only cost his mana can pay.
      const only = onlyAnswer({ ...p, casting }, picked?.n === row.n - 1 ? picked : null);
      const move = { verb: 'mtg_choose', args: { choice: only.choice } };
      const r = await warden.act('table_runtime', move.verb, move.args, only.why);
      captureExecution('runtime', r, null, move);
      record.receipt(r.receipt);
      row.outcome = 'only_answer';
      row.decided_by = 'runtime';
      row.runtime_move = { ...move, why: only.why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      const alt = next ? altCostPick(p, only.choice, { n: row.n, spell: casting?.name, logOffset: evidence.logText.length }) : null;
      if (alt) {
        altCostWatch = alt;
        row.alt_cost = { cost: alt.cost, label: alt.label };
        if (casting) casting.cost = alt.cost;
      }
      if (!next && bridge.readChoice) next = await bridge.readChoice().catch(() => null);
      row.first_attempt_valid = null;
    } else if (onlyPass(p)) {
      const current = situation?.current?.game_seq > p.game_seq && bridge.readChoice ? await bridge.readChoice() : p;
        if (opportunityKey(current) !== opportunityKey(p) || !current?.action_pending) {
        row.outcome = 'situation_superseded';
        row.decided_by = null;
        next = current;
      } else {
        // Give live/streamed viewers a moment to see opponent spells or triggers on the stack before auto-passing.
        if (stackDelayMs > 0 && p.stack?.length && !control?.shouldStop?.()) await sleep(stackDelayMs);
        const r = await warden.act('table_runtime', 'mtg_pass', {}, 'Passing is the only legal option.');
        captureExecution('runtime', r);
        record.receipt(r.receipt);
        row.outcome = 'auto_passed';
        row.decided_by = 'auto';
        next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      }
      row.first_attempt_valid = null;
    } else if (attackList.next(p)) {
      // Environment 108: he named these attackers together; the game stopped in between to ask whom one of them attacks.
      const move = validateReply(attackList.next(p), p);
      const why = `The rest of Steve's attack: ${attackList.next(p).attackers}.`;
      if (!move.ok) attackList.drop();
      else {
        const r = await warden.act('table_runtime', move.verb, move.args, why);
        captureExecution('runtime', r, null, move);
        record.receipt(r.receipt);
        next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
        row.runtime_move = { verb: move.verb, args: move.args, why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
        if (!next) attackList.drop();
      }
      row.outcome = next ? 'attack_continues' : 'attack_continue_failed';
      row.decided_by = 'runtime';
      row.first_attempt_valid = null;
    } else if (startingPick(p, seatName, first)) {
      // Environment 107: the loser of the last game chooses, and Steve won it.
      const move = validateReply({ choice: startingPick(p, seatName, first) }, p);
      const why = `${first} lost the last game, so ${first} starts.`;
      const r = await warden.act('table_runtime', move.verb, move.args, why);
      captureExecution('runtime', r, null, move);
      record.receipt(r.receipt);
      row.outcome = 'loser_starts';
      row.decided_by = 'runtime';
      row.runtime_move = { verb: move.verb, args: move.args, why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      row.first_attempt_valid = null;
    } else if (dividedPick(p)?.done && passIsLegal(p)) {
      // Environment 92: every point is assigned, so nothing is left to pick. XMage reads "no" here as done and divides it.
      const move = validateReply({ choice: 'no' }, p);
      const why = `All ${dividedPick(p).amount} ${dividedPick(p).unit} assigned; finishing the selection.`;
      const r = await warden.act('table_runtime', move.verb, move.args, why);
      captureExecution('runtime', r, null, move);
      record.receipt(r.receipt);
      row.outcome = 'divided_targets_done';
      row.decided_by = 'runtime';
      row.runtime_move = { verb: move.verb, args: move.args, why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
      next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
      row.first_attempt_valid = null;
    } else if (keepRun?.fromList && (keepPick(p) || (p.action_type === 'GAME_ASK' && /^Creature selection$/iu.test(String(p.message ?? ''))))) {
      // Environment 79: the rest of his keep list, one pick at a time, then finish and end the selection.
      let move;
      let why;
      if (keepPick(p)) {
        const offered = new Set((p.choices ?? []).map(c => String(c.id ?? c.index)));
        while (keepRun.queue.length && !offered.has(keepRun.queue[0])) keepRun.queue.shift();
        if (keepRun.queue.length) {
          const id = keepRun.queue.shift();
          move = validateReply({ choice: id }, p);
          why = `Keeping ${id}, from Steve's keep list.`;
          if (move.ok) keepRun.kept.push(id);
        } else {
          move = validateReply({ choice: 'no' }, p);
          why = `Steve's keep list is picked (${keepRun.kept.join(', ') || 'none'}); finishing the selection.`;
          keepRun.ending = true;
        }
      } else {
        move = validateReply({ choice: keepRun.ending ? 'yes' : 'no' }, p);
        why = keepRun.ending ? 'Ending the selection with Steve\'s keep list.' : 'Continuing the selection: Steve\'s keep list is not finished.';
        if (keepRun.ending) keepRun = null;
      }
      if (!move?.ok) {
        keepRun = null;
        row.outcome = 'keep_queue_failed';
        row.decided_by = 'runtime';
        row.keep_error = move?.error ?? 'no move';
      } else {
        const r = await warden.act('table_runtime', move.verb, move.args, why);
        captureExecution('runtime', r, null, move);
        record.receipt(r.receipt);
        row.outcome = 'keep_queue';
        row.decided_by = 'runtime';
        row.runtime_move = { verb: move.verb, args: move.args, why, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
        next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
        if (!next) keepRun = null;
      }
      row.first_attempt_valid = null;
    } else {
      totals.asked += 1;
      // Coaching only: the runtime may hold here (pause, step) before Steve is asked.
      if (control?.beforeDecision) {
        await control.beforeDecision({ p, n: row.n, turn: row.turn, shouldStop: control.shouldStop });
        if (control.shouldStop?.()) { endReason = 'stopped'; break; }
      }
      async function decisionPrompt() {
        if (commander) captureAuditBefore();
        if (situation) row.prompt_revision = basedOn?.revision ?? null;
        const startPolicy = clock();
        const activeTrace = resolveTrace();
        if (activeTrace) {
          row.policy_trace = activeTrace;
          row.diagnostic_timing = { ...row.diagnostic_timing, policy_ms: clock() - startPolicy };
        }
        // Environment 66: his table read rides with the ledger, so the executor sees his beliefs and intents.
        const ledgerText = planningOn
          ? [policyMode === 'filtered' && activeTrace ? renderFilteredLedger(ledger, activeTrace) : renderLedger(ledger),
            commander ? tableReadText(ledger, p.board) : ''].filter(Boolean).join('\n')
          : '';
        const paymentGuidance = commander ? protectedManaGuidance(p, activeTrace) : null;
        const landHolds = planningOn ? landDropHolds(ledger, (p.choices ?? []).filter(c => c.action === 'land').map(c => c.id)) : [];
        let prompt = renderDecision(withSuspends(p, suspended), { recent: decisionRecent(p), hits: evidence.hits, pressure: commander ? pressure(p.board, evidence.hits, { players: p.board?.length }) : null, feasibility: commander, paymentGuidance, landHolds, cancelledChoices: cancelledThisTurn(row.turn), repeatPasses: passRun.key && passRun.key === repeatKey(p) ? passRun.count : 0,
          attackNow: attackList.now(),
          declaredAttackers: attackRun.turn === row.turn ? [...attackRun.attackers.values()] : null,
          attackWhy: attackRun.turn === row.turn ? attackRun.why ?? null : null,
          intents: commander && ledger?.table ? Object.fromEntries(Object.entries(ledger.table).filter(([, r]) => r.intent && !r.out).map(([who, r]) => [who, r.intent.intent])) : null,
          keepPicked: keepRun?.kept ?? null });
        const pendingActivations = activations?.guidance(p);
        if (pendingActivations) prompt = `=== PENDING ACTIVATIONS ===\n${pendingActivations}\n\n${prompt}`;
        if (activations?.isTargeting(p) && planningOn) {
          prompt += '\nIf this exact return is required by active ledger work, optionally include "transaction_for":["task1"] using the affected entry IDs.';
        }
        if (tactical) {
          row.tactical = reviewTactics(p, tactical, { line: sequence, transition: sequenceTransition });
          const tactics = tacticalPrompt(row.tactical, tactical, p);
          if (tactics) prompt = `${tactics}\n\n${prompt}`;
          if (sequenceTransition) row.sequence_transition = sequenceTransition;
        }
        // Environment 80: a decision explains only the keywords it can act on or face (rules.mjs actionTexts).
        const rulesFound = rules ? (() => { try { return rules(p, { scope: 'action' }); } catch { return null; } })() : null;
        if (rulesFound?.text) {
          row.rules = rulesFound.ids;
          prompt = `=== RULES ===\nThe official rules for keywords in view:\n${rulesFound.text}\n\n${prompt}`;
        }
        // Environment 80: a decision lists the sideboard only when a card in view can reach it ("outside the game").
        if (Array.isArray(sideboard) && sideboard.length && reachesSideboard(p)) {
          const sbTotal = sideboard.reduce((s, c) => s + (c.count || 1), 0);
          prompt = `=== SIDEBOARD / WISHBOARD ===\nSideboard (${sbTotal}): ${sideboard.map(c => `${c.count || 1}× ${c.name}`).join(', ')}\n\n${prompt}`;
        }
        const typeLines = creatureTypeLines(p, deckList);
        if (typeLines?.length) {
          row.creature_type = typeLines;
          prompt = `=== CREATURE TYPE ===\n${typeLines.join('\n')}\n\n${prompt}`;
        }
        const paying = paymentLines(p, casting ?? bill);
        if (paying.length) {
          row.paying = paying;
          prompt = `=== PAYING ===\n${paying.join('\n')}\n\n${prompt}`;
        }
        if (cancelledNote && isPriority(p)) {
          prompt = `=== LAST ATTEMPT ===\n${cancelledCastLine(cancelledNote)}\n\n${prompt}`;
          cancelledNote = null;
        }
        if (lostSequence) {
          prompt = `=== YOUR SEQUENCE WASN'T SAVED ===\n${lostSequence.error}\nNothing is planned step by step for now, so choose each play from the board.\n\n${prompt}`;
          row.told_sequence_refused = lostSequence.n;
          lostSequence = null;
        }
        if (asidePlan) {
          prompt = `=== LAST PAYMENT ===\n${asidePlanLine(asidePlan)}\n\n${prompt}`;
          row.told_plan_set_aside = asidePlan.n;
          asidePlan = null;
        }
        if (lostBlock) {
          prompt = `=== LAST ATTEMPT ===\n${lostBlockLine(lostBlock)}\n\n${prompt}`;
          row.told_block_not_declared = lostBlock.n;
          lostBlock = null;
        }
        const bridgeActed = interventions.untold();
        if (bridgeActed.length) {
          // External actions that changed his game, kept by id; never his choices and never scored as his.
          row.bridge_acted = bridgeActed.map(r => ({ id: r.id, actor: 'bridge', reason_code: r.reason_code, response_sent: r.response_sent,
            outcome: r.outcome, turn: r.turn ?? null, line: interventionLine(r) }));
          prompt = `${interventionNote(bridgeActed)}\n\n${prompt}`;
          emit('bridge_intervention', { records: bridgeActed });
        }
        if (casting) {
          const { manaSources, initialMana, ...context } = casting;
          row.casting = context;
          prompt = `=== IN PROGRESS ===\n${castingLine(casting)}\n\n${prompt}`;
        }
        let hasMemories = false;
        let hasKnowledge = false;
        const situatedDec = buildSituatedContext(p, { ledger, recent: decisionRecent(p), kind: 'decision', stateRevision: row.state_revision ?? null, applicability: commander, format, matchup, trajectory });
        // Environment 77 (Brad, 2026-12-23): the keep-or-mulligan question gets no recalled lessons. In the replay of 43
        // recorded mulligans, the harness alone was right on 93/96 (Gemma) and 95/96 (Terra); every belief set lowered both.
        // Bottoming cards after a mulligan still recalls.
        const mulliganAsk = requestKind(p).kind === 'mulligan';
        if (mulliganAsk && autoRetrieval) row.recall_skipped = 'mulligan_question';
        const recalledDec = autoRetrieval && !mulliganAsk ? await remember(row, decisionQuery(p), caps.decisionMemories, situatedDec) : '';
        const injectDecisionKnowledge = autoRetrieval && knowledgeRouting !== 'planner_only';
        const knowledgeText = injectDecisionKnowledge ? await rememberKnowledge(row, p, situatedDec) : '';
        const remembered = absorbRecalled(row, recalledDec);
        // A memory folded under its principle is still in the prompt, so the lesson-citing instructions stay.
        if (recalledDec) hasMemories = true;
        if (remembered) prompt = `=== RECALLED LESSONS ===\n${remembered}\n\n${prompt}`;
        if (knowledgeText) { hasKnowledge = true; prompt = `=== DOMAIN KNOWLEDGE ===\n${knowledgeText}\n\n${prompt}`; }
        if (matchupText) prompt = `=== MATCHUP ===\n${matchupText}\n\n${prompt}`;
        // Environment 33: where each task stands, from the schedule that ran in shadow. The exact lines are kept on the row
        // so the Planner replay shows what he saw.
        if (runner) {
          const lines = sequenceLines(ledger, p, runner.open);
          if (lines.length) { row.sequence_shown = lines; prompt = `=== SEQUENCE ===\n${lines.join('\n')}\n\n${prompt}`; }
        }
        const tracker = schedule ? trackerLines(schedule, ledger, activeTrace, attemptLines(attempts, closedNow)) : [];
        if (schedule) row.schedule.tracker = tracker;
        if (tracker.length) prompt = `=== TASK TRACKER ===\n${tracker.join('\n')}\n\n${prompt}`;
        // Plan health evaluation + persistent deduplicated viability review latch (independent of task completion).
        if (planningOn && commander) {
          const healthReport = updatePlanHealth(viabilityLatch, evaluatePlanHealth(ledger, p, { schedule }), { decision: row.n });
          if (row.policy_trace) row.policy_trace.plan_health = healthReport;
        }
        // Reactive opportunity detection: link active hold policies to live opponent spells on the stack.
        const reactiveOpps = planningOn ? detectReactiveOpportunities({ ledger, p, choices: p.choices }) : [];
        if (reactiveOpps.length) {
          if (row.policy_trace) row.policy_trace.reactive_opportunities = reactiveOpps;
          if (schedule) row.schedule.reactive_opportunities = reactiveOpps;
          const oppLines = reactiveOpportunityLines(reactiveOpps);
          if (oppLines.length) prompt = `=== REACTIVE OPPORTUNITIES ===\n${oppLines.join('\n')}\n\n${prompt}`;
        }
        // Environment 35: a defend commitment rechecked when the combat window arrives.
        const recheck = planningOn ? defendRecheck(ledger, p) : [];
        if (recheck.length) {
          row.defend_recheck = recheck;
          prompt = `=== COMMITMENTS RECHECKED ===\n${recheck.join('\n')}\n\n${prompt}`;
        }
        if (planningOn) {
          // Only the active ledger goes in; its full history stays in plans.jsonl.
          row.ledger_tokens = ledgerTokens(ledgerText);
          prompt = `=== ${runner ? 'GOALS & SEQUENCE' : 'GOALS & PLANS'} ===\n${ledgerText}\n\n${prompt}`;
          if (commander && p.board) {
            const contradictions = assessLedgerPremises(ledger, p.board, { context: p.context });
            if (contradictions.length) {
              row.premise_contradictions = contradictions.map((c) => ({ entry: c.entry.id, ...c.assessment }));
              const warnLines = contradictions.map((c) =>
                `- ${c.entry.id}: ${c.assessment.reason} (${c.assessment.board_evidence}; ${c.assessment.rule_ref})`);
              prompt = `=== PREMISE CONTRADICTION (TRUTH OVER STRATEGY) ===\nAn active plan/task relies on a premise contradicted by the board and rules. Strategic authority does NOT override game rules — do not follow the contradicted premise; play truthfully and request reconsideration:\n${warnLines.join('\n')}\n\n${prompt}`;
            }
          }
        }
        // Coaching only: Brad's recent coaching this game, recorded on the row.
        const coachNotes = control?.coachNotes?.() || '';
        if (coachNotes) {
          row.coach_notes = coachNotes;
          prompt = `=== COACHING ===\n${coachNotes}\n\n${prompt}`;
        }
        return { prompt, hasMemories, hasKnowledge };
      }
      const built = await decisionPrompt();
      row.prompt = built.prompt;
      const assembled = assembleDecisionSystemPrompt(p, {
        mode, commander, planningOn,
        hasMemories: built.hasMemories, hasKnowledge: built.hasKnowledge,
        investigationOn: activeRetrieval, promptMode, pinnedPrompts, sequences: sequencesOn,
      });
      const estimatedUserTokens = estimateTokens(row.prompt);
      row.prompt_meta = {
        ...assembled.meta,
        estimated_user_tokens: estimatedUserTokens,
        estimated_total_prompt_tokens: assembled.meta.estimated_system_tokens + estimatedUserTokens,
        measured_prompt_tokens: null,
      };
      if (commander) row.initial_system_prompt = assembled.system;
      let messages = [{ role: 'system', content: assembled.system }, { role: 'user', content: row.prompt }];
      let moved = null;
      let failures = 0;
      let reconsideredState = false;
      let superseded = false;
      let brad = null;          // Brad's own move, when he takes over this decision (coaching)
      let decisionInvestigateHops = 0;
      const paymentStop = JSON.stringify([p.context, p.action_type, p.message]);
      if (strictPaymentStop !== paymentStop) strictPaymentStop = null;

      function notePayment(attempt, reply, validated, execution) {
        if (!hasPayment(reply) && !execution) return;
        const payment = { requested: paymentFields(reply), validated: validated?.ok && hasPayment(validated.args) ? paymentFields(validated.args) : null,
          ...(validated?.plan_set_aside && { set_aside: validated.plan_set_aside }),
          authorized: null, transmitted: null, observed: null, ...execution };
        attempt.payment = payment;
        (row.delegated_payments ||= []).push({ ...payment, attempt: attempt.n ?? null, choice: reply.choice });
      }

      function validateMove(reply, { operator = false } = {}) {
        reply = withoutLoneAutoTap(reply);
        // A plan strict payment can't carry is told to leave the plan out, so the next reply may (Elvish Archdruid, #104 of
        // 2026-12-31_18-39-04). One that comes up short is still held to strict payment.
        if (hasPayment(reply)) strictPaymentStop = checkPayment(reply, p).kind === 'unsupported' ? null : paymentStop;
        const cast = strictPaymentStop && reply.auto_tap !== false ? castChoice(p, reply.choice) : null;
        if (cast) {
          // A strict payment that failed is never swapped for auto-tap when strict payment can actually cover the cast.
          // If strict sources cannot cover it (e.g. needs Ornithopter of Paradise or a multi-ability land), allow normal
          // auto-tap instead of deadlocking a legal spell.
          const cost = cast.mana_cost ?? cast.cost ?? null;
          const working = cost ? planFromSources(cost, p.board) : null;
          if (working) {
            const usable = strictSources(p.board);
            return { ok: false, error: `Keep strict mana payment on this decision, or pass. A plan that pays ${cast.name}: "mana_plan": "${working.plan.join(',')}", "auto_tap": false.${usable.length ? ` Sources strict payment can use now: ${describeSources(usable)}.` : ''}` };
          }
        }
        const move = validateReply(reply, p);
        if (!operator && move.ok && move.passed) {
          const payment = requiredManaPickerChoice(p);
          if (payment != null) return { ok: false, error: `Passing skips this mana source and leaves the spell unpaid. Choose "${payment}" to continue the cast` };
        }
        const duplicate = move.ok && activations?.guard(p, move, row.n);
        return duplicate ? { ok: false, error: duplicate, duplicate: true } : move;
      }

      async function revalidate(reply, a) {
        if (!observer) return null;
        await observer.refresh();
        const current = bridge.readChoice ? await bridge.readChoice() : p;
        const sameOpportunity = current?.action_pending && opportunityKey(current) === opportunityKey(p);
        const premises = Array.isArray(reply.depends_on) ? reply.depends_on.filter(id =>
          typeof id === 'string' && /^(?:p\d+|life|stack|combat)$/u.test(id)).slice(0, 8) : [];
        const freshness = situation.freshness(basedOn, { premises, serves: reply.serves });
        a.revalidation = { ...freshness, current_revision: situation.current?.revision ?? null,
          legality: sameOpportunity ? (validateReply(reply, { ...current, casting: p.casting, bill: p.bill, obligations: p.obligations, lands_played: p.lands_played, loops: p.loops, deck_names: p.deck_names }).ok ? 'legal' : 'illegal') : 'opportunity_changed' };
        if (a.revalidation.legality !== 'legal') return { current };
        if (freshness.status === 'stale') return { current, reconsider: true };
        return null;
      }

      for (let attempt = 1; !moved && !brad && !superseded && failures < 2; attempt++) {
        if (calibration) row.calibration_system = messages[0].content;
        const a = { n: attempt, ...(situation && { state_revision: basedOn?.revision ?? null, observation: basedOn?.observation ?? null }) };
        const callStart = clock();
        let content = '';
        let lastCost = null;
        try {
          const res = await callModel({ messages, temperature, maxTokens });
          calls.answered();
          content = res?.content ?? '';
          const usage = res?.usage || {};
          lastCost = { ...modelCallCost({ usage, messages, content, latency: clock() - callStart }), observed: observeCall({ res }) };
          row.calls.push(lastCost);
          if (attempt === 1 && row.prompt_meta && usage.prompt_tokens != null) {
            row.prompt_meta.measured_prompt_tokens = usage.prompt_tokens;
          }
          totals.model_calls += 1;
          totals.prompt_tokens += lastCost.prompt_tokens;
          totals.completion_tokens += lastCost.completion_tokens;
          if (lastCost.estimated) totals.tokens_estimated = true;
        } catch (e) {
          row.calls.push({ latency_ms: Math.round(clock() - callStart), error: e.message, observed: observeCall({ error: e }) });
          totals.model_calls += 1;
          a.result = 'model_error';
          a.error = `the model call failed (${e.message})`;
          await callFailed(e);
        }
        a.raw = content;
        a.call = row.calls.length - 1;
        const queries = !a.result && activeRetrieval ? parseInvestigationRequest(content) : null;
        if (queries) {
          (row.investigations ||= []);
          const originRev = basedOn?.revision ?? null;
          if (observer) await observer.refresh();
          const revChanged = situation && situation.current?.game_seq === p.game_seq && situation.current.revision !== originRev;
          if (revChanged) {
            basedOn = situation.current;
            p = { ...p, board: seatBoard(situation.current.board) };
          }
          if (decisionInvestigateHops < MAX_INVESTIGATION_HOPS) {
            decisionInvestigateHops += 1;
            const situatedDec = buildSituatedContext(p, { ledger, recent: decisionRecent(p), kind: 'decision', stateRevision: basedOn?.revision ?? null, applicability: commander, trajectory });
            const inv = await investigator.investigate(queries, { stage: 'executor', stateRevision: originRev, situated: situatedDec });
            row.investigations.push({
              retrieval_mode: retrievalMode, stage: 'executor', state_revision: originRev,
              state_changed_during_investigation: Boolean(revChanged),
              hop: decisionInvestigateHops, budget_exhausted: false, queries: inv.records,
              additional_latency_ms: lastCost?.latency_ms ?? 0,
              additional_prompt_tokens: lastCost?.prompt_tokens ?? 0,
              additional_completion_tokens: lastCost?.completion_tokens ?? 0,
            });
            const refreshNote = revChanged ? `\n\n[State updated to revision ${basedOn?.revision ?? '?'}]\n${(await decisionPrompt()).prompt}` : '';
            messages.push({ role: 'assistant', content }, { role: 'user', content: `=== INVESTIGATION RESULTS ===\n${inv.text}${refreshNote}\n\nNow answer with your action JSON.` });
          } else {
            row.investigations.push({
              retrieval_mode: retrievalMode, stage: 'executor', state_revision: originRev,
              state_changed_during_investigation: Boolean(revChanged),
              hop: decisionInvestigateHops + 1, budget_exhausted: true, queries: [],
              additional_latency_ms: lastCost?.latency_ms ?? 0,
              additional_prompt_tokens: lastCost?.prompt_tokens ?? 0,
              additional_completion_tokens: lastCost?.completion_tokens ?? 0,
            });
            messages.push({ role: 'assistant', content }, { role: 'user', content: 'Investigation budget exhausted. Answer now with your action JSON.' });
          }
          attempt -= 1;
          continue;
        }
        let note = null;

        if (!a.result) {
          const parsed = parseReply(content);
          if (parsed.repaired) a.repaired = parsed.repaired;
          if (!parsed.ok) {
            a.result = 'unparseable';
            a.error = parsed.error;
          } else {
            a.parsed = parsed.reply;
            const validationStart = clock();
            const v = validateMove(parsed.reply);
            if (commander) a.validation_ms = clock() - validationStart;
            if (!v.ok) {
              a.result = v.duplicate ? 'duplicate_activation' : 'illegal';
              a.error = v.error;
              if ((v.loop || v.piece) && laps) record.receipt({ type: 'loop', ...laps.refused(v, { n: row.n }) });
              if (v.obligation && debts) {
                debts.totals.refused += 1;
                record.receipt({ type: 'obligation', event: 'refused', n: row.n, turn: row.turn, choice: String(parsed.reply?.choice ?? ''), evidence: v.error });
              }
              notePayment(a, parsed.reply, v);
            } else {
              a.move = { verb: v.verb, args: v.args };
              // Counted apart from a clean payment: our limit, not a repaired reply (model bench).
              if (v.plan_set_aside) a.plan_set_aside = v.plan_set_aside;
              let changed = await revalidate(parsed.reply, a);
              // Coaching only: Brad sees the legal proposal before it goes in.
              const verdict = !changed && control?.review ? await control.review({ p, row, attempt: a, move: a.move, why: v.why }) : null;
              if (verdict?.action === 'approve') changed = await revalidate(parsed.reply, a);
              if (changed?.reconsider && !reconsideredState) {
                a.result = 'situation_reconsider';
                reconsideredState = true;
                p = { ...changed.current, casting: p.casting, bill: p.bill, obligations: p.obligations, lands_played: p.lands_played, loops: p.loops, deck_names: p.deck_names, board: seatBoard(changed.current.board ?? situation.current.board) };
              } else if (changed) {
                a.result = 'situation_superseded';
                superseded = true;
                next = changed.current;
              } else if (verdict?.action === 'reconsider') {
                a.result = 'reconsider';
                note = verdict.note || '';
                (row.coaching ||= []).push({ kind: 'reconsider', at_attempt: attempt, proposed: a.move, note });
              } else if (verdict?.action === 'override') {
                a.result = 'overridden';
                brad = verdict;
                (row.coaching ||= []).push({ kind: 'override', at_attempt: attempt, proposed: a.move, chosen: verdict.reply });
              } else {
                if (verdict?.action === 'approve') (row.coaching ||= []).push({ kind: 'approve', at_attempt: attempt });
                const r = await warden.act('steve', v.verb, v.args, v.why);
                captureExecution('steve', r, attempt, v, parsed.reply);
                notePayment(a, parsed.reply, v, r.payment);
                if (a.payment) r.receipt.delegated_payment = a.payment;
                record.receipt(r.receipt);
                a.warden = r.decision;
                if (r.decision !== 'ACCEPT') {
                  a.result = 'warden_denied';
                  a.error = `the Warden refused it: ${r.feedback?.reason || r.decision}`;
                } else {
                  const rejected = bridgeRejected(r.fetched);
                  if (rejected) {
                    a.result = 'bridge_rejected';
                    a.error = `the game refused it: ${rejected}`;
                    // XMage closes declare-blockers when it refuses a block, so a retry can't reach it (harness audit
                    // 2026-12-20: five retries "superseded", no block declared, nothing said). Stop asking, record
                    // that no block was declared, and tell him at the next prompt.
                    if (v.args?.blockers != null && bridge.readChoice) {
                      await observer?.refresh?.();
                      const current = await bridge.readChoice();
                      if (!current?.action_pending || opportunityKey(current) !== opportunityKey(p)) {
                        superseded = true;
                        next = current;
                        row.block_not_declared = { blockers: v.args.blockers, error: rejected };
                        lostBlock = { blockers: v.args.blockers, error: rejected, n: row.n };
                      }
                    }
                  } else {
                    a.result = 'ok';
                    moved = { passed: v.passed, next: r.fetched };
                    if (v.plan_set_aside) asidePlan = { ...v.plan_set_aside, n: row.n };
                    // Environment 79: a keep list starts a run; a single keep-pick choice still counts toward what's kept.
                    if (v.keep) keepRun = { fromList: true, queue: v.keep.slice(1), kept: [v.keep[0]], ending: false };
                    else if (keepPick(p) && !v.passed && v.args?.choice != null) {
                      keepRun ??= { fromList: false, queue: [], kept: [], ending: false };
                      const id = String(v.args.choice);
                      keepRun.kept = keepRun.kept.includes(id) ? keepRun.kept.filter(x => x !== id) : [...keepRun.kept, id];
                    }
                  }
                }
              }
            }
          }
        }
        if (a.parsed && !a.payment && hasPayment(a.parsed)) {
          notePayment(a, a.parsed, a.move ? { ok: true, args: a.move.args } : null);
        }
        const nonFailures = ['ok', 'reconsider', 'overridden', 'situation_reconsider', 'situation_superseded'];
        const failed = !nonFailures.includes(a.result);
        // A repeat of the same failed answer is worth knowing: low temperature doesn't guarantee a new one.
        const lastFailed = [...row.attempts].reverse().find(x => !nonFailures.includes(x.result));
        if (failures === 1 && lastFailed && content.trim() && content.trim() === String(lastFailed.raw || '').trim()) a.repeated_first = true;
        row.attempts.push(a);
        if (failed) failures += 1;
        if (a.result === 'situation_reconsider') {
          basedOn = situation.current?.game_seq === p.game_seq ? situation.current : null;
          const refreshed = await decisionPrompt();
          a.reconsider_prompt = refreshed.prompt;
          const refreshedSystem = assembleDecisionSystemPrompt(p, {
            mode, commander, planningOn,
            hasMemories: refreshed.hasMemories, hasKnowledge: refreshed.hasKnowledge,
            investigationOn: activeRetrieval, promptMode, pinnedPrompts, sequences: sequencesOn,
          });
          messages = [{ role: 'system', content: refreshedSystem.system },
            { role: 'user', content: `A premise of your earlier move changed. Evaluate this updated situation.\n\n${refreshed.prompt}` }];
        } else if (!moved && !brad && failed && failures === 1) {
          messages.push({ role: 'assistant', content: content || '(no reply)' }, { role: 'user', content: retryText(a.error) });
        } else if (a.result === 'reconsider') {
          const latestCoach = control?.coachNotes?.() || '';
          messages.push({ role: 'assistant', content }, { role: 'user', content: reconsiderText(note, latestCoach) });
        }
      }
      // Coaching only: after two failures Brad may pick the move instead of the runtime.
      if (!moved && !brad && !superseded && control?.review) {
        const verdict = await control.review({ p, row, attempt: null, move: null, why: '' });
        if (verdict?.action === 'override') {
          brad = verdict;
          (row.coaching ||= []).push({ kind: 'override', at_attempt: null, proposed: null, chosen: verdict.reply });
        }
      }

      const VALID = ['ok', 'reconsider', 'overridden', 'situation_reconsider'];
      row.first_attempt_valid = VALID.includes(row.attempts[0]?.result);
      if (row.first_attempt_valid) totals.first_attempt_valid += 1;
      let bradMoved = null;
      if (!moved && !superseded && observer && bridge.readChoice) {
        const current = await bridge.readChoice();
        if (!current?.action_pending || opportunityKey(current) !== opportunityKey(p)) {
          brad = null;
          superseded = true;
          next = current;
        }
      }
      if (brad) {
        // Brad's move goes through the same Warden, under his own name.
        const v = validateMove(brad.reply, { operator: true });
        if (v.ok) {
          const r = await warden.act('brad', v.verb, v.args, brad.why || 'Brad picked this move.');
          captureExecution('brad', r, null, v, brad.reply);
          const paymentAttempt = {};
          notePayment(paymentAttempt, brad.reply, v, r.payment);
          if (paymentAttempt.payment) r.receipt.delegated_payment = paymentAttempt.payment;
          record.receipt(r.receipt);
          const rejected = r.decision !== 'ACCEPT' ? (r.feedback?.reason || r.decision) : bridgeRejected(r.fetched);
          row.brad_move = { verb: v.verb, args: v.args, warden: r.decision, error: rejected || null };
          if (!rejected) bradMoved = { passed: v.passed, next: r.fetched };
        } else row.brad_move = { error: v.error };
      }
      if (bradMoved) {
        row.outcome = bradMoved.passed ? 'brad_passed' : 'brad_chose';
        row.decided_by = 'brad';
        next = bradMoved.next;
        if (next?.action_taken !== 'bridge_intervened_loop') {
          casting = startedCasting(p, { args: row.brad_move.args }, brad.why, 'brad', row.n) ?? casting;
          if (casting && casting.logOffset == null) casting.logOffset = evidence.logText.length;
        }
        suspendWatch = watchSuspend(p, row.brad_move.args?.choice, { n: row.n, turn }) ?? suspendWatch;
        altCostWatch = altCostPick(p, row.brad_move.args?.choice, { n: row.n, spell: casting?.name, logOffset: evidence.logText.length }) ?? altCostWatch;
        if (altCostWatch?.chosen_at === row.n) row.alt_cost = { cost: altCostWatch.cost, label: altCostWatch.label };
        if (altCostWatch?.chosen_at === row.n && casting) casting.cost = altCostWatch.cost;
        if (next?.action_taken !== 'bridge_intervened_loop') noteManaChoice(casting ?? bill, p, row.brad_move.args);
        if (bradMoved.passed) cancelled = countCancel(targetCancel(casting, p, { n: row.n, turn })) ?? cancelled;
      } else if (moved) {
        strictPaymentStop = null;
        const first = failures === 0;
        row.outcome = moved.passed ? (first ? 'passed' : 'passed_after_retry') : (first ? 'chose' : 'chose_after_retry');
        row.decided_by = 'steve';
        // Environment 51: the loop guard answered this prompt itself and never sent his move. The answer is the
        // bridge's; his move stays on the row as what he asked for, and the outcome says it was not carried out.
        if (moved.next?.action_taken === 'bridge_intervened_loop') {
          row.outcome = 'bridge_intervened';
          row.decided_by = 'bridge';
        }
        next = moved.next;
        const ok = row.attempts.find((x) => x.result === 'ok');
        if (digest && ok) {
          const picked = String(ok.move?.args?.choice ?? '');
          const choice = (p.choices || []).find(c => String(c.id) === picked) ?? (p.choices || []).find(c => String(c.index) === picked) ?? null;
          digest.note({ n: row.n, turn, p, choice, why: ok.parsed?.why ?? '' });
        }
        if (row.decided_by === 'steve') {
          if (!moved.passed) narrator.intend({ decision: row.n, turn, p, args: ok?.move?.args, why: ok?.parsed?.why });
          casting = startedCasting(p, ok?.move, ok?.parsed?.why, 'steve', row.n) ?? casting;
          picked = pickedAbility(p, ok?.move?.args?.choice, row.n);
          if (casting && casting.logOffset == null) casting.logOffset = evidence.logText.length;
        }
        suspendWatch = watchSuspend(p, ok?.move?.args?.choice, { n: row.n, turn }) ?? suspendWatch;
        altCostWatch = altCostPick(p, ok?.move?.args?.choice, { n: row.n, spell: casting?.name, logOffset: evidence.logText.length }) ?? altCostWatch;
        if (altCostWatch?.chosen_at === row.n) row.alt_cost = { cost: altCostWatch.cost, label: altCostWatch.label };
        if (altCostWatch?.chosen_at === row.n && casting) casting.cost = altCostWatch.cost;
        if (row.decided_by === 'steve') noteManaChoice(casting ?? bill, p, ok?.move?.args);
        if (moved.passed) cancelled = countCancel(targetCancel(casting, p, { n: row.n, turn })) ?? cancelled;
        Object.assign(row, citedLessons(ok?.parsed?.lessons, row.recall?.shown));
        if (planningOn) {
          const rawExc = ok?.parsed?.exception_request ?? ok?.parsed?.override ?? null;
          const exceptionAudit = rawExc && row.policy_trace
            ? verifyExceptionRequest(rawExc, {
              ledger, policyTrace: row.policy_trace, p, move: ok.move,
              situationCurrent: basedOn ?? situation?.current ?? null,
            })
            : null;
          if (exceptionAudit && row.policy_trace) row.policy_trace.exception_audit = exceptionAudit;
          if (row.policy_trace) {
            const compliance = auditPolicyCompliance({
              ledger, policyTrace: row.policy_trace, p, reply: ok?.parsed ?? {}, move: ok.move, exceptionAudit,
            });
            row.policy_trace.compliance = compliance;
            row.policy_compliance = compliance;
            if (row.policy_trace.reactive_opportunities?.length) {
              recordReactiveResponse(row.policy_trace.reactive_opportunities, ok.move);
            }
          }
          row.plan_check = row.policy_trace
            ? checkAdherence(ledger, p, ok.move, { policyTrace: row.policy_trace, exceptionAudit })
            : checkAdherence(ledger, p, ok.move);
          Object.assign(row, checkServes(ledger, ok.parsed?.serves, row.plan_check, ok.move));
        }
        if (schedule) row.schedule.outcome = scheduleOutcome(schedule, ok.move, ok.parsed?.serves ?? null, ok.parsed?.defer ?? null);
        // His defer, kept even when no task was ready (the schedule only records it beside ready tasks).
        if (deferReason(ok.parsed?.defer)) row.defer = deferReason(ok.parsed.defer);
      } else if (superseded) {
        row.outcome = 'situation_superseded';
        row.decided_by = null;
      } else {
        const fb = fallbackMove(p);
        const numeric = isNumericDecision(p);
        const lastError = row.brad_move?.error || row.attempts.at(-1)?.error || 'no usable answer';
        const stopNumeric = (reason, after) => {
          row.outcome = 'numeric_recovery_stopped';
          row.decided_by = 'runtime';
          endReason = row.outcome;
          const pending = choice => choice && ({ game_seq: choice.game_seq, context: choice.context,
            action_type: choice.action_type, message: choice.message, min: choice.min, max: choice.max,
            total_min: choice.total_min, total_max: choice.total_max, items: choice.items });
          record.receipt({ type: 'runtime_diagnostic', principal: 'table_runtime', decision: 'HOLD',
            n: row.n, reason, last_error: lastError, pending: pending(p), next_pending: pending(after), fallback: row.runtime_move ?? null });
        };
        if (!fb) {
          if (numeric) stopNumeric('XMage supplied no usable numeric fallback.');
          else {
            row.outcome = 'payment_held';
            row.decided_by = 'runtime';
            endReason = row.outcome;
          }
        } else if (activations?.guard(p, fb, row.n)) {
          row.outcome = 'duplicate_activation_held';
          row.decided_by = 'runtime';
          endReason = row.outcome;
        } else if (strictPaymentStop && castChoice(p, fb.args.choice)) {
          row.outcome = 'strict_payment_held';
          row.decided_by = 'runtime';
          endReason = 'stopped';
        } else {
          const r = await warden.act('table_runtime', fb.verb, fb.args, `Steve failed twice (${lastError}); keeping the game moving.`);
          captureExecution('runtime', r, null, fb);
          record.receipt(r.receipt);
          strictPaymentStop = null;
          row.outcome = fb.label;
          row.decided_by = 'runtime';
          row.runtime_move = { verb: fb.verb, args: fb.args, warden: r.decision, bridge_error: bridgeRejected(r.fetched) };
          next = r.decision === 'ACCEPT' && !bridgeRejected(r.fetched) ? r.fetched : null;
          if (next) noteManaChoice(casting ?? bill, p, fb.args);
          if (numeric) {
            // A rejection or the same pending numeric opportunity is a stop, never an implicit pass.
            const current = next && !gameEnded(next) && !next.action_pending && bridge.readChoice
              ? await bridge.readChoice().catch(() => null) : next;
            if (!current || bridgeRejected(current)) stopNumeric('Numeric fallback was refused or its progress could not be confirmed.', current);
            else if (current.action_pending && opportunityKey(current, false) === opportunityKey(p, false) &&
              current.context === p.context && JSON.stringify(current.stack ?? []) === JSON.stringify(p.stack ?? [])) {
              stopNumeric('Numeric fallback returned the same pending choice.', current);
            } else next = current;
          }
        }
      }
    }

    row.think_ms = Math.round((fulfillStartedAt ?? clock()) - t0);
    if (row.decided_by !== 'auto') totals.think_ms.push(row.think_ms);
    totals.decisions += 1;
    // Environment 47 (Brad): evidence, not doctrine. Each decision that offered a land play records what was offered,
    // what was played, and which of his own holds named an offered land; the scorecard counts unused drops per turn.
    const offeredLands = (p.choices ?? []).filter(c => c.action === 'land');
    if (offeredLands.length) {
      const moveArgs = row.decided_by === 'brad' ? row.brad_move?.args : [...(row.attempts ?? [])].reverse().find(x => x.move)?.move?.args;
      const playedLand = offeredLands.find(c => String(c.id) === String(moveArgs?.choice ?? ''));
      const holds = planningOn ? landDropHolds(ledger, offeredLands.map(c => c.id)) : [];
      row.land_drop = { offered: offeredLands.map(c => String(c.id)), played: playedLand ? String(playedLand.id) : null,
        held_by: holds.map(h => ({ policy: h.id, cards: h.cards.map(c => String(c.id)), actions_source: h.actions_source })) };
    }
    const landEntry = landEntryChoice(p);
    if (landEntry && (row.decided_by === 'steve' || row.decided_by === 'brad')) {
      const args = row.decided_by === 'brad' ? row.brad_move?.args : row.attempts.find(x => x.result === 'ok')?.move?.args;
      const said = /No additional currently known spells become castable/u.test(row.prompt ?? '');
      const item = recordLandEntry(landEntries, { entry: landEntry, paid: String(args?.choice ?? '').toLowerCase() === 'yes', n: row.n, p, prompt_said_none: said });
      row.land_entry = { id: item.id, land: item.land, paid: item.paid, prompt_said_none: said };
    }
    if (tracking) {
      // Environment 34: a move that takes a task starts an attempt; a follow-up while one is being built joins it.
      const args = row.decided_by === 'brad' ? row.brad_move?.args : row.decided_by === 'steve' ? row.attempts.find(x => x.result === 'ok')?.move?.args : null;
      const choice = args?.choice ?? null;
      const passed = /passed/u.test(row.outcome ?? '');
      if (isPriority(p) && choice != null && !passed && schedule?.tasks) {
        const took = scheduleOutcome(schedule, { verb: 'mtg_choose', args: { choice } });
        const serves = row.decided_by === 'steve' ? row.attempts.find(x => x.result === 'ok')?.parsed?.serves ?? null : null;
        const claimed = took?.kind !== 'took_ready' && serves ? ledger.entries.find(e => e.id === String(serves) && e.type === 'task' && e.versions.at(-1).uses) : null;
        const picked = (p.choices ?? []).find(c => String(c.id) === String(choice));
        const task = took?.kind === 'took_ready' ? ledger.entries.find(e => e.id === took.task) : claimed && picked?.action === 'activate' ? claimed : null;
        if (task) {
          const a = startAttempt(attempts, { task, choice, p, n: row.n, turn, by: row.decided_by, logOffset: evidence.logText.length, serves });
          row.execution = { ...attemptBrief(a), step: 'start' };
        }
      } else if (!isPriority(p) && attempts.building && (row.decided_by === 'steve' || row.decided_by === 'brad')) {
        const a = followUp(attempts, { n: row.n, p, choice, outcome: row.outcome });
        if (a) row.execution = { ...attemptBrief(a), step: a.steps.at(-1).kind };
      }
    }
    if (row.schedule) taskRows.push({ schedule: { outcome: row.schedule.outcome ?? null }, decided_by: row.decided_by, serves: row.serves ?? null });
    totals.outcomes[row.outcome] = (totals.outcomes[row.outcome] || 0) + 1;
    if (commander) {
      const history = await evidence.pull(row.n);
      // Correlate cast events from the chosen move, stack, target prompts, and engine history.
      const finalMove = row.attempts?.findLast(a => a.result === 'ok')?.move ?? row.runtime_move ?? null;
      const chosenId = finalMove?.verb === 'mtg_choose' ? String(finalMove.args?.choice ?? '') : null;
      const chosenObj = chosenId ? (p.choices ?? []).find(c => String(c.id ?? c.index) === chosenId) : null;
      if (isPriority(p) && chosenObj?.action === 'cast') {
        activeCastEvent = {
          action_id: `cast_${row.n}`,
          decision: row.n,
          card_id: chosenObj.id != null ? String(chosenObj.id) : null,
          card_name: chosenObj.name ?? null,
          spell_name: null,
          targets: [],
          source: 'decision_loop',
        };
        castEvents.push(activeCastEvent);
      } else if (activeCastEvent && p.action_type === 'GAME_TARGET' && chosenObj) {
        activeCastEvent.targets.push({
          id: chosenObj.id != null ? String(chosenObj.id) : null,
          name: chosenObj.name ?? null,
        });
      }
      if (activeCastEvent && history) {
        const prefix = `${seatName} cast `;
        const castLine = history.split('\n').map(t => t.trim().replace(/^-\s*/u, '')).find(t => t.startsWith(prefix));
        if (castLine && !activeCastEvent.spell_name) {
          activeCastEvent.spell_name = castLine.slice(prefix.length).trim();
          activeCastEvent.line = castLine;
        }
      }
      const completed = observeCommander(ledger, { board: p.board, history, turn, decision: row.n, castEvents });
      pendingPlanningChanges.push(...completed);
      const changes = [...observed, ...planningChanges, ...completed];
      if (changes.length) row.planning_evidence = changes;
    }
    if (tacticalIncludes(tactical, 'sequence') && !runner) {
      if (row.sequence_transition) sequenceTransition = null;
      const reply = row.decided_by === 'steve' ? row.attempts.findLast(attempt => attempt.result === 'ok')?.parsed : null;
      if (reply && Object.hasOwn(reply, 'line')) {
        const update = acceptSequence(reply.line, p, row.n);
        row.sequence_update = update;
        if (!update.error) sequence = update.line;
        else sequenceTransition = { event: 'update refused', reason: update.error };
      }
    }
    const activationReceipts = activations?.takeReceipts() ?? [];
    if (activationReceipts.length) {
      row.activation_transactions = activationReceipts;
      for (const item of activationReceipts) record.receipt({ type: 'activation_transaction', ...item });
    }
    // Environment 69: consecutive passes of the same prompt, so the next copy can say passing isn't ending it.
    // Environment 74: only a prompt that comes straight back in the same step with the same stack, and never a
    // priority window ("Play instants and activated abilities"), which recurs every step as the game moves on. In
    // 2026-12-22_00-37-24 the note fired through Y'shtola's whole turn (#250-#259), and at #430 it pushed him into
    // growing her commander with Tyrite Sanctum.
    { const key = repeatKey(p); passRun = row.outcome === 'passed' && key ? { key, count: passRun.key === key ? passRun.count + 1 : 1 } : { key: null, count: 0 }; }
    // Environment 108: what is left of an attack he named in one answer, whoever sent the last part of it.
    if (next) attackList.answered(p, row.decided_by === 'brad' ? row.brad_move?.args : row.decided_by === 'steve' ? row.attempts?.findLast(x => x.move)?.move?.args : row.runtime_move?.args);
    else attackList.drop();
    // Environment 70: the attackers he declared this turn, for the "whom to attack" prompt that follows.
    {
      // Environment 74: a multi-attacker answer comes as {"attackers": "p6,p156"}, not {"choice": ...}.
      const args = row.outcome?.startsWith('chose') ? row.attempts?.findLast(x => x.move)?.move?.args : null;
      const picked = args ? String(args.attackers ?? args.choice ?? '').split(/[,\s]+/u).filter(Boolean) : [];
      const attackers = (row.choices ?? []).filter(c => c.choice_type === 'attacker');
      if (attackers.length && picked.length) {
        if (attackRun.turn !== row.turn) attackRun = { turn: row.turn, attackers: new Map() };
        attackRun.why = row.attempts?.findLast(x => x.move)?.parsed?.why ?? null;   // environment 113
        for (const c of picked.includes('all') ? attackers : attackers.filter(c => picked.includes(String(c.id)))) attackRun.attackers.set(String(c.id), { id: c.id, name: c.name });
      }
    }
    if (debts) {
      const sent = row.decided_by === 'brad' ? row.brad_move?.args : row.decided_by === 'steve' ? row.attempts.at(-1)?.move?.args : row.runtime_move?.args;
      for (const item of debts.answered(p, sent, { n: row.n })) record.receipt({ type: 'obligation', ...item });
      if (p.lands_played) row.lands_played = p.lands_played;
      if (p.obligations?.length) row.obligations = p.obligations;   // whole, so a replay judges the same debts
    }
    if (laps) {
      const steve = row.decided_by === 'steve';
      const sent = row.decided_by === 'brad' ? row.brad_move?.args : steve ? row.attempts.at(-1)?.move?.args : row.runtime_move?.args;
      const reply = steve ? row.attempts.at(-1)?.parsed ?? null : null;
      const purpose = steve ? loopRefusal(p, { ...reply, choice: sent?.choice }, ledger)?.purpose : null;
      if (purpose) record.receipt({ type: 'loop', ...laps.allow(purpose, { n: row.n }) });
      for (const item of laps.answered(p, sent, { n: row.n, ledger, reply })) record.receipt({ type: 'loop', ...item });
    }
    record.decision(row);
    emit('decision', { row, totals, ledger });
    log(`#${row.n} ${row.context || ''} | ${row.message || row.action_type} -> ${row.outcome}${row.attempts.at(-1)?.move ? ` ${JSON.stringify(row.attempts.at(-1).move.args)}` : ''}`);

    if (!commander) await evidence.pull(row.n);
    if (endReason) break;
    p = next ?? await bridge.call('pass_priority', {});
  }

  const winner = ['stalled', 'model_unreachable'].includes(endReason) ? null : decideWinner({ endReason, last: p, lastBoard, seatName, finalLife: terminal?.final_life?.life ?? null, eliminated,
    logText: `${evidence.logText}${terminal?.ending?.events?.length ? `\n${terminal.ending.events.join('\n')}` : ''}` });
  if (['game_over', 'player_dead'].includes(endReason)) finishCommanderGoal(ledger, { winner, turn: totals.turns, decision: totals.decisions, endReason });
  if ((lastBoard?.length ?? 0) > 2) totals.pod = { players: lastBoard.length, eliminated, placement: podPlacement({ winner, players: lastBoard.length, eliminated }) };
  finishLandEntries(landEntries);
  if (landEntries.list.length) totals.land_entries = landEntryMetrics(landEntries);
  if (debts) {
    for (const item of debts.finish({ winner, n: totals.decisions })) record.receipt({ type: 'obligation', ...item });
    totals.obligations = { ...debts.totals };
  }
  if (laps) totals.loops = { ...laps.totals };
  if (runner) totals.sequences = structuredClone(runner.totals);
  if (taskRows.length || attempts.list.length) totals.tasks = { ...taskMetrics(taskRows, ledger), ...attemptMetrics(attempts) };
  if (totals.memory) {
    totals.memory.distinct = recalledIds.size;
    totals.memory.recalled = Object.fromEntries(recalledIds);
  }
  // Every record the bridge logged during the game, in case a result never carried it (game 2026-12-20_01-21-54:
  // two mana cancels waited in the outbox because choose_action wakeups did not drain it).
  if (readEnding) {
    // A reader that throws before returning a promise (a bridge URL it can't parse) is caught the same way.
    const logged = await Promise.resolve().then(() => readEnding(loopStartedAt)).catch(error => { log(`Bridge interventions not read from the log: ${error.message}`); return null; });
    if (logged?.interventions?.length) interventions.mergeLog(logged.interventions);
  }
  const acted = interventions.list();
  if (acted.length) totals.bridge_interventions = { count: acted.length, stalled: interventions.stalled,
    by_reason: acted.reduce((m, r) => ({ ...m, [r.reason_code]: (m[r.reason_code] ?? 0) + 1 }), {}) };
  return { endReason, ...(endReason === 'model_unreachable' && { modelError: calls.error }), last: p, totals, winner, events: evidence.events, ledger, ...(attempts.list.length && { attempts: attempts.list }), ...(terminal && { terminal }) };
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
    runtime_interventions: (totals.outcomes.invalid_fallback || 0) + (totals.outcomes.runtime_forced || 0) + (totals.outcomes.numeric_recovery_stopped || 0),
    auto_passed: totals.outcomes.auto_passed || 0,
  };
}

// ---- CLI ---------------------------------------------------------------------------

function parseCli(argv) {
  const opts = { mode: 'planning', temperature: 0.2, maxTokens: 300, opponent: 'cpu', deck: 'boros-aggro', bridge: 'http://localhost:19000/mcp',
    opponentDeck: null, fileTo: null, fileOnly: null, server: 'http://127.0.0.1:3740', runMode: 'benchmark' };
  for (let i = 0; i < argv.length; i++) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (k === '--mode') { opts.mode = v; i++; }
    else if (k === '--temperature') { opts.temperature = Number(v); i++; }
    else if (k === '--max-tokens') { opts.maxTokens = Number(v); i++; }
    else if (k === '--opponent') { opts.opponent = v; i++; }
    else if (k === '--opponent-deck') { opts.opponentDeck = v; i++; }
    else if (k === '--deck') { opts.deck = v; i++; }
    else if (k === '--bridge') { opts.bridge = v; i++; }
    else if (k === '--server') { opts.server = v.replace(/\/+$/u, ''); i++; }
    else if (k === '--run-mode') { opts.runMode = v; i++; }
    else if (k === '--tactical') {
      if (v !== 'off' && !tacticalMode(v)) throw new Error('--tactical must be both, sequence, valuation or off');
      opts.tactical = tacticalMode(v) ?? 'off'; i++;
    }
    else if (k === '--file-to') { opts.fileTo = v.replace(/\/+$/u, ''); opts.server = opts.fileTo; i++; }
    else if (k === '--file-only') { opts.fileOnly = v; i++; }
    else throw new Error(`unknown option ${k}`);
  }
  if (!MODES.includes(opts.mode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);
  if (!Number.isFinite(opts.temperature)) throw new Error('--temperature must be a number');
  return opts;
}

async function api(server, route, body) {
  let res;
  try {
    res = await fetch(`${server}${route}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  } catch (e) {
    throw new Error(`Magic Steve's web server isn't answering at ${server} (${e.cause?.code || e.message}); start it first`);
  }
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || `${route} failed`);
  return data;
}

/** Asks Magic Steve's web server to run the postgame and save the game for review. */
async function fileGame(server, id) {
  const body = await api(server, `/api/magic/games/${id}/file`, {});
  return `filed as conversation #${body.exchangeId} (${body.learning?.label ?? 'filed'})`;
}

/** The command line is a client of the server's table runtime: every game, batch or coached, runs the same code there. */
async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.fileOnly) {
    // File a game that was saved but not filed (Steve was asleep, or the server was down).
    console.log(await fileGame(opts.server, opts.fileOnly));
    return;
  }
  const started = await api(opts.server, '/api/magic/games', {
    mode: opts.mode, run_mode: opts.runMode, temperature: opts.temperature, max_tokens: opts.maxTokens, opponent: opts.opponent,
    opponent_deck: opts.opponentDeck, deck: opts.deck, bridge: opts.bridge, file: Boolean(opts.fileTo),
    tactical_review: opts.tactical,
  });
  const { id } = started.game;
  console.log(`Game ${id}: Steve (${opts.deck}) vs ${opts.opponent}, mode ${opts.mode}, ${opts.runMode}, temperature ${opts.temperature}, model ${started.game.model}`);
  let seen = 0;
  for (;;) {
    await sleep(2000);
    const table = await api(opts.server, '/api/magic/state');
    if (table.game?.id !== id) throw new Error('the server started another game');
    for (const d of (table.decisions || []).filter((x) => x.n > seen)) {
      console.log(`#${d.n} ${d.context || ''} | ${d.message} -> ${d.outcome} ${d.move}`);
      seen = d.n;
    }
    const g = table.game;
    if (g.status === 'failed') throw new Error(g.error);
    if (g.status !== 'finished' || (opts.fileTo && !g.filed)) continue;
    const t = table.totals || {};
    const after = !opts.fileTo ? '' : g.filed.ok === false ? ` not filed (${g.filed.error}); later: play.mjs --file-only ${id}.`
      : ` filed as conversation #${g.filed.exchangeId}.`;
    console.log(`Game over (${g.result.end_reason}): winner ${g.result.winner}. ${t.decisions} decisions, ${t.model_calls} model calls, ${g.result.events} history events.${after} Saved to ${path.join('data', 'magic', 'games', id)}`);
    return;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
