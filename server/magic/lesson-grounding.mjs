import fs from 'node:fs';
import path from 'node:path';
import { openingHandFeasibility } from './decide.mjs';
import { refsInTurn } from './evidence.mjs';
import { describeMove, GAME_ID } from './file-game.mjs';
import { inferDecisionType } from '../knowledge-context.mjs';
import { gameMatchup } from './archetypes.mjs';

/** Checked inputs from the recorded seat, without the executor's explanation. */
export function lessonEvidence(game, directory) {
  const records = new Map();
  if (!GAME_ID.test(game ?? '')) return records;
  const file = path.join(directory, game, 'decisions.jsonl');
  if (!fs.existsSync(file)) return records;
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    const own = row.visible_state?.board?.find(seat => seat.is_you === true);
    if (!own || !Number.isSafeInteger(row.n)) continue;
    const facts = {};
    const move = describeMove(row);
    if (row.attempts?.some(attempt => attempt.result === 'ok') || (row.brad_move?.args && !row.brad_move.error)) {
      facts.move = move;
    }
    if (Number.isFinite(own.life)) facts.own_life = own.life;
    if (Array.isArray(own.battlefield)) facts.own_permanents = own.battlefield.length;
    const hand = own.hand;
    if (Array.isArray(hand) && (own.hand_size == null || own.hand_size === hand.length)) {
      facts.hand_size = hand.length;
      if (/mulligan/iu.test(row.message)) {
        const opening = openingHandFeasibility(hand, own.commanders ?? own.command_zone);
        facts.lands_in_hand = opening.lands.length;
        for (const color of 'WUBRGC') {
          if (opening.knownMana.includes(color)) facts['first_land.' + color] = true;
          else if (opening.landSourcesComplete) facts['first_land.' + color] = false;
        }
      }
    }
    const principles = (row.knowledge_recall?.nodes ?? [])
      .filter(node => node.id != null && Number.isSafeInteger(node.revision))
      .map(node => `${node.id}@r${node.revision}`);
    const { board, stack, combat } = row.visible_state;
    records.set(row.n, {
      n: row.n, observation: row.observation ?? null, message: row.message, context: row.context,
      decisionType: inferDecisionType(row), facts, principles,
      evidence: {
        board: board.map(seat => ({
          player: seat.name, isYou: seat.is_you === true, life: seat.life,
          battlefield: seat.battlefield?.map(({ id, name, power, toughness, tapped, attachments, attached_to }) =>
            ({ id, name, power, toughness, tapped, attachments, attachedTo: attached_to })),
        })),
        stack, combat, move, decidedBy: row.decided_by, outcome: row.outcome,
      },
    });
  }
  // The game's matchup (environment 24): a lesson learned here says which opponent archetype it was learned against.
  try { records.matchup = gameMatchup(JSON.parse(fs.readFileSync(path.join(directory, game, 'meta.json'), 'utf8'))); } catch { records.matchup = null; }
  return records;
}

/** A verified premise supports an experiment. It never proves the resulting strategy. */
export function checkGameLesson(item, game, records) {
  const lesson = item.learning;
  const fail = reason => ({ reason });
  const meaningful = text => typeof text === 'string' && text.trim().length > 0 && text.length <= 500;
  if (!lesson || ![lesson.when, lesson.decisionEffect, lesson.reviseIf].every(meaningful)) {
    return fail('Supply an applicable situation, a decision implication, and evidence that would change the lesson.');
  }
  if (!Array.isArray(lesson.checks) || !lesson.checks.length || lesson.checks.length > 4) {
    return fail('Supply one to four verifiable board premises.');
  }
  const cited = new Set(item.evidence.flatMap(({ turn, quote }) =>
    refsInTurn({ content: turn.text, decisions: turn.kind === 'coach' ? turn.decisions : [] }, quote)));
  const checks = [];
  for (const claim of lesson.checks) {
    if (!claim || !Number.isSafeInteger(claim.decision) || !cited.has(claim.decision)) {
      return fail('The checked decision must be anchored in a cited decision line or coaching turn.');
    }
    const record = records.get(claim.decision);
    if (typeof claim.field !== 'string' || !Object.hasOwn(record?.facts ?? {}, claim.field)) {
      return fail(`Decision #${claim.decision} did not establish the requested board fact.`);
    }
    const observed = record.facts[claim.field];
    if (observed !== claim.expected) {
      return fail(`Decision #${record.n} contradicts ${claim.field}: recorded ${observed}, claimed ${claim.expected}.`);
    }
    checks.push({ decision: record.n, observation: record.observation, field: claim.field, observed });
  }
  const principles = lesson.principles ?? [];
  const shownPrinciples = new Set(checks.flatMap(check => records.get(check.decision).principles));
  if (!Array.isArray(principles) || principles.length > 4 || principles.some(ref => !shownPrinciples.has(ref))) {
    return fail('A principle reference must identify a revision shown at a checked decision.');
  }
  return {
    grounding: { kind: 'game_premises', game, checks, principles: [...new Set(principles)],
      decisionTypes: [...new Set(checks.map(check => records.get(check.decision).decisionType))], when: lesson.when.trim(),
      decisionEffect: lesson.decisionEffect.trim(), reviseIf: lesson.reviseIf.trim(),
      // Against whom it was learned, from the record (the actual deck), and how far Steve says it reaches: "matchup"
      // (this opponent archetype only, the default) or "any". Recall gates on it against what Steve is told.
      ...(records.matchup?.opponent?.actual && { against: { archetype: records.matchup.opponent.actual.archetype ?? null,
        themes: records.matchup.opponent.actual.themes ?? [], reach: lesson.against === 'any' ? 'any' : 'matchup' } }) },
  };
}

/**
 * A lesson from the moment-by-moment postgame (2026-12-22): it cites one key moment (computed from the decision records by
 * moments.mjs) and quotes Steve's reflection on that moment. The moment is the checked premise, so there are no board
 * field checks to run and no model screen: a moment marked for Brad's review (a harness gap or a failed game) can't be cited.
 * The grounding keeps kind "game_premises", so approval, recall and consolidation treat it like any checked game lesson.
 */
export function checkMomentLesson(item, game, moments, records = null) {
  const lesson = item.learning;
  const fail = reason => ({ reason });
  const meaningful = text => typeof text === 'string' && text.trim().length > 0 && text.length <= 500;
  if (!lesson || ![lesson.when, lesson.decisionEffect, lesson.reviseIf].every(meaningful)) {
    return fail('Supply an applicable situation, a decision implication, and evidence that would change the lesson.');
  }
  const id = String(lesson.moment ?? '').trim();
  const moment = moments.get(id);
  if (!moment) return fail(`Cite one key moment from this game in learning.moment; "${id || 'none'}" is not one.`);
  if (moment.needs_review) return fail(`Moment ${id} is marked (${moment.flags.map(f => f.gap ?? f.kind).join(', ')}) and waits for Brad's review.`);
  if (!item.evidence.some(({ turn }) => turn.kind === 'reflection' && (turn.moments ?? []).includes(id))) {
    return fail(`A lesson from moment ${id} must quote Steve's reflection on it.`);
  }
  return {
    grounding: { kind: 'game_premises', source: 'moment', game, checks: [], principles: [], decisionTypes: [],
      moment: { id, kind: moment.kind, grade: moment.grade ?? null, summary: moment.summary, decisions: moment.decisions },
      when: lesson.when.trim(), decisionEffect: lesson.decisionEffect.trim(), reviseIf: lesson.reviseIf.trim(),
      review: { model: null, reason: `Grounded in key moment ${id} (${moment.kind}${moment.grade ? `, ${moment.grade}` : ''}), computed from the decision records, and Steve's reflection on it.` },
      ...(records?.matchup?.opponent?.actual && { against: { archetype: records.matchup.opponent.actual.archetype ?? null,
        themes: records.matchup.opponent.actual.themes ?? [], reach: lesson.against === 'any' ? 'any' : 'matchup' } }) },
  };
}
