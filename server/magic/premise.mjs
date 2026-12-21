/**
 * Premise grounding and outcome assessment (2026-12-17):
 *   Checkpoint 1 — Premise grounding at planner admission (supported | contradicted | unverified)
 *   Checkpoint 2 — Situated feasibility against live board & rules for the executor
 *   Checkpoint 3 — Outcome reconciliation separating execution result from expected effect
 *
 * Conservative by design: only establish `contradicted` when card text, board state, and
 * authoritative CR rules affirmatively conflict. Hidden info, unconfirmed threats, and
 * conditional multi-step plans (e.g. removing indestructible first) remain `unverified` or `supported`.
 */

import { reportedAttackRestriction } from './static-facts.mjs';

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/gu, ' ').trim();

function cardRulesText(card) {
  if (!card) return '';
  const parts = [];
  if (Array.isArray(card.rules)) parts.push(...card.rules);
  if (typeof card.oracle_text === 'string') parts.push(card.oracle_text);
  if (Array.isArray(card.keywords)) parts.push(...card.keywords);
  return parts.join(' ').trim();
}

function allBoardCards(board) {
  const out = [];
  for (const player of board || []) {
    const side = player.is_you ? 'you' : 'opponent';
    for (const c of player.battlefield || []) out.push({ ...c, _side: side, _zone: 'battlefield', _player: player.name });
    for (const c of player.hand || []) out.push({ ...c, _side: side, _zone: 'hand', _player: player.name });
  }
  return out;
}

function hasKeyword(card, kw) {
  const text = cardRulesText(card);
  const re = new RegExp(`\\b${kw}\\b`, 'iu');
  if (!re.test(text)) return false;
  // Ignore negation phrases like "loses indestructible" or "doesn't have indestructible"
  const negRe = new RegExp(`\\b(?:loses?|lose|without|doesn't have|cannot have|can't have)\\s+${kw}\\b`, 'iu');
  return !negRe.test(text);
}

function extractProtectionQualities(card) {
  const text = cardRulesText(card);
  const quals = [];
  const re = /\bprotection from ([a-z]+(?: or [a-z]+)*)/giu;
  for (const m of text.matchAll(re)) {
    for (const q of m[1].split(/\s+or\s+/iu)) quals.push(q.trim().toLowerCase());
  }
  return quals;
}

function cardColors(card) {
  const mana = String(card?.mana_cost || '').toUpperCase();
  const colors = new Set();
  if (mana.includes('{W}') || card?.colors?.includes('W')) colors.add('white');
  if (mana.includes('{U}') || card?.colors?.includes('U')) colors.add('blue');
  if (mana.includes('{B}') || card?.colors?.includes('B')) colors.add('black');
  if (mana.includes('{R}') || card?.colors?.includes('R')) colors.add('red');
  if (mana.includes('{G}') || card?.colors?.includes('G')) colors.add('green');
  return colors;
}

function cardTypes(card) {
  const types = new Set((card?.card_types || card?.types || []).map(t => String(t).toLowerCase()));
  const typeLine = String(card?.type_line || card?.type || '').toLowerCase();
  for (const t of ['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'planeswalker', 'land']) {
    if (typeLine.includes(t)) types.add(t);
  }
  return types;
}

/**
 * Determine whether the proposed entry is conditional on removing a blocking keyword first
 * (e.g. `after` a prerequisite task that strips indestructible, or Shadowspear/Dress Down sequencing).
 */
function hasKeywordRemovalPrerequisite({ text = '', why = '', after = [], ledger = null }) {
  const combined = `${text} ${why}`.toLowerCase();
  if (/\b(?:lose|loses|remove|strip)s?\s+(?:indestructible|hexproof|shroud|protection)\b/iu.test(combined)) {
    return true;
  }
  if (Array.isArray(after) && after.length && ledger?.entries) {
    for (const depId of after) {
      const dep = ledger.entries.find(e => e.id === depId);
      const depText = dep?.versions?.at(-1)?.text?.toLowerCase() || '';
      if (/\b(?:lose|loses|remove|strip)s?\s+(?:indestructible|hexproof|shroud|protection)\b|shadowspear|dress down/iu.test(depText)) {
        return true;
      }
    }
  }
  return false;
}

function ruleCitation(rulesData, keyword, fallback) {
  if (rulesData?.rules) {
    const entry = Object.values(rulesData.rules).find(r => norm(r?.name) === norm(keyword) || norm(r?.text).startsWith(`"${norm(keyword)}"`));
    if (entry?.id && rulesData.rules[entry.children?.[0]]?.text) {
      const sub = rulesData.rules[entry.children[0]];
      return `${sub.id}: ${sub.text}`;
    }
  }
  return fallback;
}

function findSourceCard({ uses, cards, text, why, allCards }) {
  if (uses?.card) {
    const byId = allCards.find(c => uses.card.id && c.id === uses.card.id);
    if (byId) return byId;
    const byName = allCards.find(c => norm(c.name) === norm(uses.card.name));
    if (byName) return byName;
  }
  for (const ref of cards || []) {
    const match = allCards.find(c => (ref.id && c.id === ref.id) || norm(c.name) === norm(ref.name));
    if (match && match._side === 'you') return match;
  }
  const combined = norm(`${text} ${why}`);
  // Match any card Steve owns whose name appears in the plan/task text.
  return allCards.find(c => c._side === 'you' && c.name && combined.includes(norm(c.name))) || null;
}

function findTargetCard({ criteria, parentCriteria, text, why, allCards }) {
  const allCrit = [...(criteria || []), ...(parentCriteria || [])];
  for (const cr of allCrit) {
    if (cr?.kind === 'control' && cr.name) {
      const match = allCards.find(c => c._zone === 'battlefield' && norm(c.name) === norm(cr.name) &&
        (cr.player === 'opponent' ? c._side === 'opponent' : cr.player === 'you' ? c._side === 'you' : true));
      if (match) return { card: match, intendsRemoval: cr.max === 0 };
    }
  }
  const combined = norm(`${text} ${why}`);
  for (const c of allCards.filter(x => x._zone === 'battlefield')) {
    if (c.name && combined.includes(norm(c.name))) {
      const firstWord = norm(c.name.split(',')[0]);
      if (combined.includes(norm(c.name)) || (firstWord.length >= 5 && combined.includes(firstWord))) {
        const intendsRemoval = /\b(?:destroy|kill|remove|fatal push|eliminate|clear|without)\b/iu.test(combined);
        return { card: c, intendsRemoval };
      }
    }
  }
  // Also match by first word before comma (e.g. "Ketramose" for "Ketramose, the New Dawn").
  for (const c of allCards.filter(x => x._zone === 'battlefield')) {
    const short = norm(String(c.name || '').split(',')[0]);
    if (short.length >= 5 && combined.includes(short)) {
      const intendsRemoval = /\b(?:destroy|kill|remove|fatal push|eliminate|clear|without)\b/iu.test(combined);
      return { card: c, intendsRemoval };
    }
  }
  return { card: null, intendsRemoval: false };
}

/**
 * Assess whether a proposed or active intent's causal premise is `supported`, `contradicted`, or `unverified`.
 */
export function assessPremise({
  text = '', why = '', criteria = [], parentCriteria = [], after = [], uses = null, cards = [],
  board = [], ledger = null, rulesData = null, context = '',
} = {}) {
  const combinedText = `${text} ${why} ${uses?.ability || ''}`;
  if (/\b(?:declare blockers|combat damage|end combat)\b/iu.test(String(context || ''))) {
    const grantsFlying = /\bflying\b/iu.test(combinedText);
    const isFutureCombat = /\b(?:next combat|next turn|future combat)\b/iu.test(combinedText);
    const intendsBypassBlocker = !isFutureCombat && /\b(?:evade|bypass|over|unblock|unblocked|get past|lethal over)\b.*\bblocker|\bblocked\b.*\b(?:evade|flying|unblock)|\bflying\b.*\b(?:blocked|evade|blocker)/iu.test(combinedText);
    if (grantsFlying && intendsBypassBlocker) {
      const ruleRef = ruleCitation(rulesData, 'Declare Blockers', '509.1b / 702.9b: Once a creature has been blocked, granting it flying does not make it unblocked or remove its blockers.');
      return {
        status: 'contradicted',
        premise: text || 'Grant flying to bypass an already-declared blocker',
        card_text: uses?.card ? `${uses.card}: ${uses.ability || 'grant flying'}` : 'Flying evasion after blockers',
        board_evidence: `Phase is ${context} (blockers already declared)`,
        rule_ref: ruleRef,
        reason: 'Once a creature is already blocked, granting it flying does not un-block it or bypass declared blockers.',
        evidence_key: `post_blockers_flying:${uses?.card || 'attacker'}`,
      };
    }
  }
  if (!Array.isArray(board) || !board.length) {
    return { status: 'unverified', premise: text || 'No board state available', reason: 'Board state unavailable.' };
  }
  if (hasKeywordRemovalPrerequisite({ text, why, after, ledger })) {
    return {
      status: 'unverified',
      premise: text,
      reason: 'Conditional plan includes a prerequisite to remove the blocking ability first.',
    };
  }

  const allCards = allBoardCards(board);
  // An explicit attack with a known creature can be checked against XMage's current restriction.
  // Conditional or future lines can depend on a different board.
  const attack = /^attack with (.+)$/iu.exec(norm(text));
  if (attack && !after?.length && !/\b(?:after|once|when|until|if|next|future)\b/iu.test(combinedText)) {
    const attackers = allCards.filter(c => c._side === 'you' && c._zone === 'battlefield' && c.name
      && (attack[1] === norm(c.name) || ['.', ',', ' and ', ' to '].some(suffix => attack[1].startsWith(norm(c.name) + suffix))));
    if (attackers.length === 1) {
      const [attacker] = attackers;
      const restriction = reportedAttackRestriction(attacker);
      if (restriction) return {
        status: 'contradicted',
        premise: text,
        board_evidence: `${attacker.id ?? ''} ${attacker.name}: ${restriction}`.trim(),
        rule_ref: '508.1c: A declaration of attackers must obey attack restrictions.',
        reason: `${attacker.name} ${restriction.replace(/^C/u, 'c')} on this board.`,
        evidence_key: `${attacker.id ?? attacker.name}:attack:${restriction}`,
      };
    }
  }
  const source = findSourceCard({ uses, cards, text, why, allCards });
  const { card: target, intendsRemoval } = findTargetCard({ criteria, parentCriteria, text, why, allCards });
  if (!source || !target) {
    return { status: 'unverified', premise: text, reason: 'No contradicted source-target interaction established.' };
  }

  const sourceText = cardRulesText(source);
  const targetText = cardRulesText(target);
  const targetsWord = /\btarget\b/iu.test(sourceText);
  // Exiling a source as part of its own effect (for example unearth) says nothing about the target.
  const isExile = /\bexile (?:up to (?:one|two|three|X|\d+) )?target\b/iu.test(sourceText);
  const isDestroy = /\bdestroy\b/iu.test(sourceText) && !isExile;
  const isDamageOnly = /\bdeals?\s+(?:\d+|X)\s+damage\b/iu.test(sourceText) && !isExile && !/\b-\d+\/-\d+\b/iu.test(sourceText);

  // 1. Destroy / lethal-damage removal vs Indestructible
  if ((isDestroy || (isDamageOnly && intendsRemoval)) && intendsRemoval && hasKeyword(target, 'indestructible')) {
    const ruleRef = ruleCitation(rulesData, 'Indestructible', '702.12b: A permanent with indestructible can\'t be destroyed.');
    return {
      status: 'contradicted',
      premise: `Use ${source.name} to remove/destroy ${target.name}`,
      card_text: sourceText || source.name,
      board_evidence: `${target.id ? `${target.id} ` : ''}${target.name} (${target._side}) has Indestructible`,
      rule_ref: ruleRef,
      reason: `${target.name} has Indestructible, so ${source.name} (${isDestroy ? 'destroy' : 'damage'}) cannot destroy it.`,
      target_id: target.id ?? null,
      target_name: target.name,
      source_name: source.name,
      evidence_key: `${target.id || target.name}:indestructible:${source.name}`,
    };
  }

  // 2. Targeting an opponent's Hexproof permanent, or any Shroud permanent
  if (targetsWord && ((target._side === 'opponent' && hasKeyword(target, 'hexproof')) || hasKeyword(target, 'shroud'))) {
    const kw = hasKeyword(target, 'shroud') ? 'Shroud' : 'Hexproof';
    const ruleRef = ruleCitation(rulesData, kw, kw === 'Shroud'
      ? '702.18a: Shroud means this permanent or player can\'t be the target of spells or abilities.'
      : '702.11b: Hexproof means this permanent can\'t be the target of spells or abilities your opponents control.');
    return {
      status: 'contradicted',
      premise: `Target ${target.name} with ${source.name}`,
      card_text: sourceText || source.name,
      board_evidence: `${target.id ? `${target.id} ` : ''}${target.name} (${target._side}) has ${kw}`,
      rule_ref: ruleRef,
      reason: `${target.name} has ${kw}, so ${source.name} cannot target it.`,
      target_id: target.id ?? null,
      target_name: target.name,
      source_name: source.name,
      evidence_key: `${target.id || target.name}:${kw.toLowerCase()}:${source.name}`,
    };
  }

  // 3. Protection from a clear matching color or card type of the source
  const protQuals = extractProtectionQualities(target);
  if (protQuals.length && (targetsWord || isDamageOnly)) {
    const colors = cardColors(source);
    const types = cardTypes(source);
    const matched = protQuals.find(q => colors.has(q) || types.has(q));
    if (matched) {
      const ruleRef = ruleCitation(rulesData, 'Protection', '702.16b: A permanent with protection can\'t be targeted or dealt damage by anything with the stated quality.');
      return {
        status: 'contradicted',
        premise: `Affect ${target.name} with ${source.name}`,
        card_text: sourceText || source.name,
        board_evidence: `${target.id ? `${target.id} ` : ''}${target.name} (${target._side}) has Protection from ${matched}`,
        rule_ref: ruleRef,
        reason: `${target.name} has Protection from ${matched}, which prevents ${source.name}.`,
        target_id: target.id ?? null,
        target_name: target.name,
        source_name: source.name,
        evidence_key: `${target.id || target.name}:protection-${matched}:${source.name}`,
      };
    }
  }

  // Exile / -X/-X / valid targeting on non-protected permanents is supported when removal is intended.
  if (isExile && intendsRemoval) {
    return {
      status: 'supported',
      premise: `Use ${source.name} (exile) to remove ${target.name}`,
      reason: `${source.name} exiles rather than destroys, which is not prevented by ${targetText ? 'target abilities' : 'indestructible'}.`,
      target_id: target.id ?? null,
      target_name: target.name,
      source_name: source.name,
    };
  }

  return { status: 'unverified', premise: text, reason: 'No contradiction established.' };
}

/**
 * Checkpoint 2: Re-evaluate all active/proposed plans and tasks against the current board.
 * Returns contradicted entries so the executor sees non-authoritative warnings and the planner can review.
 */
export function assessLedgerPremises(ledger, board, { rulesData = null, context = '' } = {}) {
  if (!ledger?.entries?.length || !Array.isArray(board) || !board.length) return [];
  const byId = new Map(ledger.entries.map(e => [e.id, e]));
  const out = [];
  for (const entry of ledger.entries) {
    if (!['active', 'proposed'].includes(entry.status)) continue;
    if (!['plan', 'task', 'objective'].includes(entry.type)) continue;
    const v = entry.versions?.at(-1);
    if (!v) continue;
    const parent = entry.parent ? byId.get(entry.parent) : null;
    const grandParent = parent?.parent ? byId.get(parent.parent) : null;
    const parentCriteria = parent?.versions?.at(-1)?.criteria || grandParent?.versions?.at(-1)?.criteria || [];
    const assessment = assessPremise({
      text: v.text,
      why: v.why,
      criteria: v.criteria,
      parentCriteria,
      after: v.after,
      uses: v.uses,
      cards: v.cards,
      board,
      ledger,
      rulesData,
      context,
    });
    if (assessment.status === 'contradicted') {
      out.push({ entry, version: v.v, assessment });
    }
  }
  return out;
}

/**
 * Checkpoint 3: Separate execution result from outcome assessment when an attempt leaves the stack
 * without achieving its task's criteria.
 */
export function assessExecutionOutcome({ attempt, ledger, board, rulesData = null } = {}) {
  if (!attempt || !ledger?.entries?.length) return null;
  if (attempt.outcome === 'effect_observed' || attempt.outcome === 'canceled') return null;

  const task = ledger.entries.find(e => e.id === attempt.task);
  const taskV = task?.versions?.at(-1);
  if (!taskV) return null;
  const plan = task.parent ? ledger.entries.find(e => e.id === task.parent) : null;
  const planV = plan?.versions?.at(-1);
  const objective = plan?.parent ? ledger.entries.find(e => e.id === plan.parent) : null;
  const objV = objective?.versions?.at(-1);

  const criteria = [...(taskV.criteria || []), ...(objV?.criteria || [])];
  const removalTarget = criteria.find(c => c.kind === 'control' && c.max === 0 && c.name);
  const allCards = allBoardCards(board);
  const targetStillThere = removalTarget
    ? allCards.find(c => c._zone === 'battlefield' && norm(c.name) === norm(removalTarget.name) &&
        (removalTarget.player === 'opponent' ? c._side === 'opponent' : removalTarget.player === 'you' ? c._side === 'you' : true))
    : null;

  const premiseAssessment = assessPremise({
    text: taskV.text,
    why: taskV.why,
    criteria: taskV.criteria,
    parentCriteria: objV?.criteria || [],
    after: taskV.after,
    uses: taskV.uses,
    cards: taskV.cards,
    board,
    ledger,
    rulesData,
  });

  if (!targetStillThere && premiseAssessment.status !== 'contradicted') return null;

  return {
    execution_result: attempt.outcome,
    expected_effect: removalTarget ? `${removalTarget.name} removed` : taskV.text,
    observed_state: targetStillThere ? `${targetStillThere.name} remains on ${targetStillThere._side} battlefield` : 'task criteria not met',
    premise_assessment: premiseAssessment.status,
    ...(premiseAssessment.status === 'contradicted' && {
      premise: premiseAssessment.premise,
      rule_ref: premiseAssessment.rule_ref,
      board_evidence: premiseAssessment.board_evidence,
      reason: premiseAssessment.reason,
      evidence_key: premiseAssessment.evidence_key,
    }),
    planner_review: 'requested',
    plan_id: plan?.id ?? null,
    task_id: task.id,
  };
}
