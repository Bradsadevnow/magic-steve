/**
 * The situation a piece of domain knowledge is recalled in, or learned from (M-17, Brad 2026-12-15: "ensure that the
 * domain knowledge is contextual as well using the system we already designed").
 *
 * One vocabulary for both sides: the decision type memory recall already gates on, plus plain facts read off the board
 * (life, creatures, power, hand, lands, stack, attackers) turned into tags such as `opponent_low_life` or
 * `behind_on_board`. Recall checks a principle's "Applies when" against today's tags; learning stamps each cited
 * decision with the tags it was made under, so a principle's conditions come from real situations.
 *
 * Pure: no database, no files. Boards arrive as XMage seats ({ is_you, life, hand | hand_size, battlefield }).
 */
import { isLandCard } from './magic/decide.mjs';
import { scopeSituation } from './knowledge-scope.mjs';

/**
 * Infer the situated decision type from XMage's prompt or the call kind (shared with memory recall).
 *
 * Environment 24: XMage asks nearly everything through GAME_SELECT, so the action type alone typed casting as "choice"
 * and modes, X values, targets and library picks as "priority" (game 2026-12-17_15-26-42: 36 "Play spells and
 * abilities" as choice, 11 modes, 7 X values and 15 bottom-of-library picks as priority). The message says which it is.
 * Bottoming cards for a London mulligan ("Select a card (1 more) to put on the bottom of your library") is part of the
 * mulligan; later library picks (scry, Karn, ordering) are "library".
 */
export function inferDecisionType(p, kind) {
  if (kind === 'planning') return 'planning';
  const at = String(p?.action_type || '').toUpperCase();
  const msg = String(p?.message || '').toLowerCase();
  if (at === 'GAME_MULLIGAN' || msg.includes('mulligan')) return 'mulligan';
  if (/\(\d+ more\) to put on the bottom of your library/u.test(msg)) return 'mulligan';
  if (at === 'GAME_DECLARE_BLOCKERS' || msg.includes('select blockers')) return 'declare_blockers';
  if (at === 'GAME_DECLARE_ATTACKERS' || msg.includes('select attackers') || /\bto attack\b/u.test(msg)) return 'declare_attackers';
  if (/announce the value for \{x/u.test(msg) || at.includes('X_VALUE')) return 'x_value';
  if (/\bchoose mode\b/u.test(msg)) return 'mode';
  if (/\b(play spells|play instants|activated abilities|choose spell or ability)\b/u.test(msg)) return 'priority';
  if (/\b(discard)\b/u.test(msg)) return 'discard';
  if (/\b(library|scry|surveil|search)\b/u.test(msg)) return 'library';
  // XMage sends card picks ("Select a land card") and the starting player through GAME_TARGET too: only a prompt that
  // says "target" or asks for a player (not the starting player) is targeting.
  if (msg.includes('starting player')) return 'choice';
  if (/\btarget\b|^select an? player\b/u.test(msg)) return 'target';
  if (at.includes('COMBAT')) return 'combat';
  if (['GAME_SELECT', 'GAME_ASK', 'GAME_CHOOSE_CHOICE', 'GAME_TARGET', 'GAME_CHOOSE_TARGET'].includes(at)) return 'choice';
  return 'priority';
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const creatures = (cards = []) => cards.filter((c) => c && !isLandCard(c) && c.power != null && c.power !== '');

/** The game turn: the prompt's own, or "T8" at the front of XMage's context line. */
export function turnOf(p) {
  if (Number.isInteger(p?.turn)) return p.turn;
  const m = /^T(\d+)/u.exec(String(p?.context || ''));
  return m ? Number(m[1]) : null;
}

/** Plain numbers off the board at this moment. Unknown parts stay null rather than guessing. */
export function boardFacts(p = {}) {
  const board = Array.isArray(p.board) ? p.board : [];
  const me = board.find((s) => s?.is_you);
  const them = board.filter((s) => s && !s.is_you);
  if (!me) return null;
  const mine = creatures(me.battlefield);
  const theirs = them.flatMap((s) => creatures(s.battlefield));
  const lands = (me.battlefield || []).filter(isLandCard);
  const hand = Array.isArray(me.hand) ? me.hand.length : (Number.isFinite(Number(me.hand_size)) ? Number(me.hand_size) : null);
  const oppLife = them.length ? Math.min(...them.map((s) => num(s.life))) : null;
  return {
    turn: turnOf(p),
    my_life: num(me.life),
    opp_life: oppLife,
    my_creatures: mine.length,
    opp_creatures: theirs.length,
    my_power: mine.reduce((sum, c) => sum + num(c.power), 0),
    opp_power: theirs.reduce((sum, c) => sum + num(c.power), 0),
    hand,
    lands: lands.length,
    untapped_lands: lands.filter((c) => !c.tapped).length,
    stack: Array.isArray(p.stack) ? p.stack.length : 0,
    attackers: Array.isArray(p.incoming_attackers) ? p.incoming_attackers.length : 0,
  };
}

/** Every tag situationTags can produce: the vocabulary of a memory's conditions too (memory-applicability.mjs). */
export const SITUATION_TAGS = Object.freeze(['early_game', 'mid_game', 'late_game', 'opponent_low_life', 'low_life',
  'opponent_raw_lethal_pressure', 'ahead_on_board', 'behind_on_board', 'wide_board', 'opponent_wide', 'opponent_open',
  'empty_hand', 'full_hand', 'mana_short', 'mana_rich', 'facing_attack', 'stack_active']);

/**
 * Situation tags: the facts a principle's conditions talk about. Thresholds are for Commander at 40 life and are
 * deliberately coarse; a tag is a hint for ranking, never a rule.
 */
export function situationTags(facts) {
  if (!facts) return [];
  const tags = new Set();
  const t = facts.turn;
  if (Number.isInteger(t)) tags.add(t <= 3 ? 'early_game' : t >= 8 ? 'late_game' : 'mid_game');
  if (facts.opp_life != null && facts.opp_life <= 12) tags.add('opponent_low_life');
  if (facts.my_life <= 12) tags.add('low_life');
  if (facts.my_life > 0 && facts.opp_power >= facts.my_life) tags.add('opponent_raw_lethal_pressure');
  const powerGap = facts.my_power - facts.opp_power;
  const bodyGap = facts.my_creatures - facts.opp_creatures;
  if (powerGap >= 4 || bodyGap >= 3) tags.add('ahead_on_board');
  if (powerGap <= -4 || bodyGap <= -3) tags.add('behind_on_board');
  if (facts.my_creatures >= 5) tags.add('wide_board');
  if (facts.opp_creatures >= 5) tags.add('opponent_wide');
  if (facts.opp_creatures === 0) tags.add('opponent_open');
  if (facts.hand != null && facts.hand <= 1) tags.add('empty_hand');
  if (facts.hand != null && facts.hand >= 6) tags.add('full_hand');
  if (Number.isInteger(t) && t >= 3 && facts.lands < Math.min(t, 6) - 1) tags.add('mana_short');
  if (facts.lands >= 7) tags.add('mana_rich');
  if (facts.attackers > 0) tags.add('facing_attack');
  if (facts.stack > 0) tags.add('stack_active');
  return [...tags];
}

/** How each tag shows up in a principle's own words ("Applies when …", the principle, its exceptions). */
export const TAG_PHRASES = Object.freeze({
  early_game: /\b(early|opening turns?|first (few )?turns|turns? [1-3]\b)/iu,
  mid_game: /\bmid[- ]?game\b/iu,
  late_game: /\b(late[- ]?game|late in the game|long game|stall(ed)?)\b/iu,
  // "Low life" alone is ambiguous: it counts for the opponent only when the opponent is named.
  opponent_low_life: /\b(opponents?'?s? (is |are )?(at |on )?low( life)?|opponents?'?s? life is low|lethal|close (out )?the game|finish(ing)? (the game|them|the opponent))\b/iu,
  low_life: /\b(you('re| are) (at |on )?low( life)?|(at|on) low life|your life is low|low on life|under pressure|in danger|dying)\b/iu,
  opponent_raw_lethal_pressure: /\b(lethal pressure|lethal[- ]scale|overwhelming (board|pressure)|opposing lethal|survive the next attack)\b/iu,
  ahead_on_board: /\b(ahead|board advantage|winning the board|larger board|more attackers|developed (creature )?board)\b/iu,
  behind_on_board: /\b(behind|losing the board|outclassed|bigger blockers|stabiliz)/iu,
  wide_board: /\b(wide|go[- ]wide|swarm|many (small )?creatures|several creatures|tokens)\b/iu,
  opponent_wide: /\b(opponent('s)? (is )?wide|many (opposing )?blockers|crowded board)\b/iu,
  opponent_open: /\b(no blockers|open board|empty board|defenses are limited|few(er)? blockers|limited (blockers|defenses))\b/iu,
  empty_hand: /\b(empty hand|out of cards|top[- ]?deck|few cards in hand|hellbent)\b/iu,
  full_hand: /\b(full hand|many cards in hand|card advantage lead)\b/iu,
  mana_short: /\b(short on mana|mana[- ]screw|missing land|few lands|stuck on lands?)\b/iu,
  mana_rich: /\b(plenty of mana|extra mana|mana[- ]rich|flood(ed)?|excess mana)\b/iu,
  // "Blocking" is his own; "block"/"blocks" usually means the opponent's blockers ("cannot profitably block").
  facing_attack: /\b(being attacked|under attack|incoming attack(ers)?|counter-?attack|crack[- ]back|blocking|declare blockers)\b/iu,
  stack_active: /\b(on the stack|in response|respond(ing)?|instant speed)\b/iu,
});

/** The tags a principle's text speaks to. */
export function textTags(text) {
  const s = String(text || '');
  return Object.entries(TAG_PHRASES).filter(([, re]) => re.test(s)).map(([tag]) => tag);
}

/**
 * Which decisions a topic speaks to (1 = made for it, lower = still useful). A topic missing for a decision type
 * scores 0.4. `gate` lists the only decision types a topic may appear at (opening-hand principles at a mulligan).
 */
export const TOPIC_DECISIONS = Object.freeze({
  opening_hand: { mulligan: 1, gate: ['mulligan'] },
  mana_curve: { mulligan: 0.8, priority: 0.9, planning: 0.8, choice: 0.6 },
  tempo: { priority: 0.9, planning: 0.8, declare_attackers: 0.6, choice: 0.6 },
  sequencing: { priority: 1, choice: 0.8, planning: 0.7 },
  card_advantage: { priority: 0.8, choice: 0.8, planning: 0.7 },
  damage_efficiency: { declare_attackers: 0.9, choice: 0.8, combat: 0.8, priority: 0.6 },
  win_conditions: { planning: 1, declare_attackers: 0.8, priority: 0.6 },
  threat_preservation: { declare_attackers: 0.9, declare_blockers: 0.9, combat: 0.9, priority: 0.6 },
  reach: { declare_attackers: 0.8, choice: 0.8, priority: 0.7, planning: 0.7 },
  resource_commitment: { priority: 0.9, planning: 0.8, declare_attackers: 0.6 },
  racing: { declare_attackers: 1, declare_blockers: 0.9, combat: 0.9, planning: 0.7 },
  role_assessment: { planning: 1, priority: 0.5 },
  threat_answer_balance: { priority: 0.8, choice: 0.8, planning: 0.8 },
  value_trades: { declare_blockers: 0.9, declare_attackers: 0.8, combat: 0.8, choice: 0.7 },
  curve_top_end: { priority: 0.8, planning: 0.8, mulligan: 0.6 },
  stabilizing: { declare_blockers: 1, combat: 0.8, planning: 0.8, priority: 0.6 },
  combo_requirements: { planning: 1, priority: 0.8, mulligan: 0.6 },
  combo_protection: { priority: 0.9, choice: 0.8, planning: 0.8 },
  combo_sequencing: { priority: 1, choice: 0.8, planning: 0.7 },
  resource_conservation: { priority: 0.9, choice: 0.8, planning: 0.7 },
  board_control: { choice: 0.9, priority: 0.8, declare_blockers: 0.8, planning: 0.7 },
  card_selection: { choice: 0.9, priority: 0.7 },
  win_con_protection: { priority: 0.9, choice: 0.8, planning: 0.8 },
  threat_prioritization: { choice: 1, priority: 0.8, declare_blockers: 0.8 },
});

/** A topic's fit at this decision, and whether it may appear at all (the same gate memory recall uses). */
export function topicFit(topic, decisionType) {
  const row = TOPIC_DECISIONS[String(topic || '').toLowerCase()];
  if (!decisionType) return { ok: true, fit: 0.5 };
  if (!row) return { ok: decisionType !== 'mulligan', fit: 0.4, ...(decisionType === 'mulligan' && { reason: 'not_a_mulligan_topic' }) };
  if (row.gate && !row.gate.includes(decisionType)) return { ok: false, fit: 0, reason: `${topic}_only_at_${row.gate.join('_')}` };
  // At a mulligan only topics that name it come through: combat and removal principles are noise there.
  if (decisionType === 'mulligan' && row.mulligan == null) return { ok: false, fit: 0, reason: 'not_a_mulligan_topic' };
  return { ok: true, fit: row[decisionType] ?? 0.4 };
}

/** The archetype his active strategy describes, or null when it doesn't say (Workshop decks store none). */
export function strategyArchetype(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return null;
  if (/\b(combo|infinite|loop|assemble)\b/u.test(s)) return 'combo';
  // "Control ten creatures" is an objective, not a control deck: only control-deck phrasing counts.
  if (/\b(control (deck|role|plan|game)|play (the )?control|counter ?spells?|counter (their|every)|answer (their|every)|removal[- ]heavy|wrath|sweep(er)?s?)\b/u.test(s)) return 'control';
  if (/\b(combat|attack|aggress|swarm|go[- ]wide|pressure|race|beat ?down|damage)\b/u.test(s)) return 'aggro';
  if (/\b(value|grind|midrange|out[- ]?value|attrition|card advantage)\b/u.test(s)) return 'midrange';
  return null;
}

/** The situation a principle is checked against: the situated context memory recall gets, plus board facts and tags. */
export function knowledgeSituation(p, situated = {}) {
  const facts = boardFacts(p);
  const decisionType = situated?.decisionType ?? inferDecisionType(p);
  return {
    decisionType,
    phase: situated?.phase ?? p?.context ?? null,
    activeStrategy: situated?.activeStrategy || '',
    activeObjectives: situated?.activeObjectives || [],
    // Environment 24: the game's matchup says what he is playing; his strategy's wording is the fallback for games
    // with no labelled deck (the strategy says how he means to win; objectives only break the tie when it doesn't).
    archetype: situated?.matchup?.steve?.archetype
      ?? strategyArchetype(situated?.activeStrategy) ?? strategyArchetype((situated?.activeObjectives || []).join(' ')),
    ...(situated?.matchup && { matchup: situated.matchup }),
    // What the scope gate checks (knowledge-scope.mjs): format, both archetypes and themes as disclosed, deck, phases.
    scope: scopeSituation({ matchup: situated?.matchup ?? null, format: situated?.format ?? null, decisionType, facts }),
    ...(situated?.plannerScopes && { plannerScopes: situated.plannerScopes }),
    ...(situated?.triggerReason && { triggerReason: situated.triggerReason }),
    ...(situated?.format && { format: situated.format }),
    facts,
    tags: situationTags(facts),
  };
}

/** What a recorded decision's situation was, for the evidence a principle is learned from. Small enough to keep on a ref. */
export function recordedSituation(row) {
  if (!row) return null;
  const vs = row.visible_state || {};
  const p = { action_type: row.action_type, message: row.message, context: row.context, turn: row.turn, board: vs.board, stack: vs.stack, incoming_attackers: vs.incoming_attackers };
  const facts = boardFacts(p);
  return { decision_type: inferDecisionType(p), turn: turnOf(p), tags: situationTags(facts) };
}

/** The knowledge factors' weights (recall config `knowledgeWeights`), all 1 by default like memory's. */
export const DEFAULT_KNOWLEDGE_WEIGHTS = Object.freeze({
  semantic: 1, decision: 1, objective: 1, conditions: 1, archetype: 1, standing: 1, evidence: 1,
});

/**
 * The prompt block. `examples` (node id -> memories) puts a deck memory under the principle it is an example of, so
 * the two aren't shown as separate advice (M-17); it keeps its [m…] id so he can still cite it.
 */
export function renderKnowledgeBlock(nodes = [], { examples = null, line = (m) => m.fact } = {}) {
  if (!nodes.length) return '';
  const lines = ['Domain knowledge you have learned:'];
  for (const n of nodes) {
    const idPrefix = n.id != null ? `${String(n.id).startsWith('k') ? n.id : `k${n.id}`}@r${n.revision} · ` : '';
    const tag = `${idPrefix}${n.standing.toUpperCase()} · r${n.revision}`;
    lines.push(`- [${tag}] ${n.title}: ${n.principle}`);
    if (n.conditions) lines.push(`  Applies when: ${n.conditions}`);
    if (n.exceptions?.length) lines.push(`  Exceptions: ${n.exceptions.join('; ')}`);
    // Both sides stay in view (2026-12-14): a contested principle says what backs it and what went against it.
    const t = n.tension;
    if (t?.contradicting) {
      lines.push(`  Evidence: ${t.supporting} for, ${t.contradicting} against${t.reason ? `. Against: ${t.reason}` : ''}. Weigh both; neither side is settled.`);
    }
    for (const m of examples?.get?.(n.id) || []) lines.push(`  Your example with this deck: [m${m.id}] ${line(m)}`);
  }
  return lines.join('\n');
}
