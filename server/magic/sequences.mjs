// Environment 93 (Brad, 2026-12-25): sequences, on top of a transaction layer.
//   Sequence      the steps he means to take, in order (steps.mjs reads them; plans.mjs stores them).
//   Transaction   one step, from the choice that starts it until the game shows what came of it.
//   Receipt       what the game showed: done, failed, or unclear. Unclear is never read as done.
//   Precondition  can the next step still run, checked again at every priority stop.
//   Exception     anything else: the sequence stops and the decision goes back to Steve.
// Steve picks each step's opening move himself. The answers that step already fixes (which ability, the land to find,
// the target he named) are given for him, and nothing else is. An opponent's action doesn't stop a sequence; the next
// step is just checked again. Finishing a sequence never completes its objective: only the board does that.
import { graveyardCast } from './action-kinds.mjs';
import { loopRefusal } from './loops.mjs';
import { obligationRefusal } from './obligations.mjs';
import { requestKind } from './request-kind.mjs';
import { landTypes, nonbasicOverride } from './static-facts.mjs';
import { abilityMatches } from './scheduler.mjs';
import { closeSequence } from './plans.mjs';
import { describeStep, hasSpellFace, isLoop, isPermanentCard, locate, mySeat, recordFailure, RULES_TEXT, sameCard, TYPE_LINE, ZONES } from './steps.mjs';

/** Planning calls a finished or stopped sequence may cause in one turn; the scheduled one is not counted. */
export const MAX_RETURNS = 3;

const norm = s => String(s ?? '').trim().toLowerCase();
const turnOf = p => Number(/^T(\d+)\b/u.exec(p?.context ?? '')?.[1]) || null;
const isPriority = p => requestKind(p).kind === 'priority';
const phaseOf = p => {
  const c = String(p?.context ?? '');
  if (/postcombat main/iu.test(c)) return 'main2';
  if (/precombat main/iu.test(c)) return 'main1';
  if (/combat/iu.test(c)) return 'combat';
  if (/end|cleanup/iu.test(c)) return 'end';
  return 'beginning';
};
const ownTurn = p => /YOUR_MAIN/u.test(p?.context ?? '') || Boolean(mySeat(p?.board)?.is_active)
  || Boolean(mySeat(p?.board)?.name) && new RegExp(`\\(${mySeat(p.board).name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\)`, 'u').test(p?.context ?? '');
const inMyMain = p => ownTurn(p) && ['main1', 'main2'].includes(phaseOf(p));
const stack = p => (Array.isArray(p?.stack) ? p.stack : []);
const mineOnStack = (p, name) => stack(p).filter(e => (e?.is_you || !e?.owner || e.owner === mySeat(p.board)?.name) && sameCard(e?.name, name)).length;
const countNamed = (p, name, zones) => zones.reduce((n, z) => n + (Array.isArray(mySeat(p.board)?.[z]) ? mySeat(p.board)[z] : []).filter(c => sameCard(c.name, name)).length, 0);
const visibleIds = p => ZONES.flatMap(z => (Array.isArray(mySeat(p?.board)?.[z]) ? mySeat(p.board)[z] : []).map(c => String(c.id)));

export const activeSequence = ledger => (ledger?.entries ?? []).find(e => e.type === 'sequence' && e.status === 'active') ?? null;
export const stepsOf = entry => entry?.versions?.at(-1)?.steps ?? [];
export const progressOf = entry => (entry.progress ??= { cursor: 0, steps: stepsOf(entry).map(() => ({ status: 'waiting' })) });

/** Something worth planning again for: a land or a spell he is being offered in his own main phase. */
export function hasPlay(p) {
  return inMyMain(p) && (p.choices ?? []).some(c => c.action === 'land' || c.action === 'cast' || graveyardCast(c));
}

/**
 * The fetchlands he could use this turn and the lands of his own deck each can still find: a card he can see every copy
 * of is left out. Without this he played the fetchland and left the crack out of the sequence (12-fetch Mardu, live).
 */
export function fetchable(p, deck = null) {
  // Under Blood Moon a fetchland only taps for mana (2026-12-25_20-52-09 planned the crack twice, under his own).
  if (nonbasicOverride(p.board)) return [];
  const lands = [...(p.choices ?? []).filter(c => c.action === 'land'), ...(mySeat(p.board)?.battlefield ?? []).filter(c => !c.tapped)];
  const out = [];
  for (const name of new Set(lands.map(c => c.name))) {
    const m = /\{T\}[^:]*Sacrifice[^:]*: Search your library for an? ([^.,]*?) card\b/iu.exec(RULES_TEXT(name));
    if (!m) continue;
    const words = m[1].split(/,?\s+or\s+|,\s*|\s+/u).map(w => w.replace(/^an?$/iu, '')).filter(w => /^(?:basic|plains|island|swamp|mountain|forest)$/iu.test(w));
    const finds = (deck?.cards ?? []).filter(c => {
      const type = TYPE_LINE(c.name);
      if (!/\bLand\b/u.test(type) || !words.length) return false;
      const hit = /^basic$/iu.test(words[0]) ? /\bBasic\b/u.test(type) : words.some(w => new RegExp(`\\b${w}\\b`, 'iu').test(type));
      return hit && countNamed(p, c.name, ZONES) < Number(c.count ?? c.qty ?? 1);
    }).map(c => c.name);
    out.push({ name, kind: m[1], down: !(p.choices ?? []).some(c => c.action === 'land' && c.name === name), finds: [...new Set(finds)] });
  }
  return out;
}

/**
 * "Fetch a Forest" names a land type as much as a card: Overgrown Tomb is a Forest (Brad, 2026-12-25: take the duals when
 * possible). Any other name is that card alone.
 */
export const fetchFits = (wanted, name) => sameCard(name, wanted)
  || (/^(?:plains|island|swamp|mountain|forest)$/iu.test(norm(wanted)) && landTypes({ name }).some(t => norm(t) === norm(wanted)));

/** The offered choices that start this step. */
const SEARCH = /\bsearch(?:es)?\b/iu;
// "Search for a Mountain or Plains" is Arid Mesa's one ability in his own words (2026-12-25_18-49-23 #4).
const sameSearch = (offered, wanted) => SEARCH.test(typeof offered === 'string' ? offered : JSON.stringify(offered)) && SEARCH.test(wanted);

function openers(step, p) {
  const wanted = c => (step.id ? String(c.id) === String(step.id) : sameCard(c.name, step.card));
  const list = (p.choices ?? []).filter(wanted);
  if (step.do === 'play') return list.filter(c => c.action === 'land');
  if (step.do === 'cast') return list.filter(c => c.action === 'cast' || graveyardCast(c));
  if (step.do === 'activate') {
    return list.filter(c => c.action === 'activate' && !(c.playable_abilities?.length === 1 && graveyardCast(c))
      && (!step.ability || !c.playable_abilities?.length || c.playable_abilities.some(a => abilityMatches(a, step.ability) || sameSearch(a, step.ability))));
  }
  return [];
}

/**
 * Can this step run now? { status: 'ready', choices } | { status: 'waiting', text } | { status: 'cannot', reason, text }.
 * "cannot" is only ever said where the step should have been possible: his own main phase, with nothing on the stack.
 */
export function precondition(step, p) {
  const when = step.when ?? 'now';
  const phase = phaseOf(p);
  const kind = requestKind(p).kind;
  if (step.do === 'attack') {
    if (kind === 'attackers') return { status: 'ready', choices: [], text: 'choose these attackers now' };
    // Environment 105: XMage asks whom they attack when there is a planeswalker (or more than one opponent). Same step.
    if (kind === 'attack_target') {
      const t = step.target;
      const named = t ? (p.choices ?? []).filter(c => (t.id ? String(c.id) === String(t.id) : sameCard(c.name, t.name) && !(t.player && c.target_type !== 'player'))) : [];
      return { status: 'ready', choices: named.map(c => String(c.id ?? c.index)), text: 'choose whom it attacks now' };
    }
    if (ownTurn(p) && ['main2', 'end'].includes(phase)) return { status: 'cannot', reason: 'combat_passed', text: 'combat is over this turn.' };
    return { status: 'waiting', text: ownTurn(p) && phase === 'main1' && isPriority(p) ? 'pass priority to move to combat' : 'comes in your combat' };
  }
  if (step.do === 'block') {
    if (kind === 'blockers') return { status: 'ready', choices: [], text: 'choose these blocks now' };
    return { status: 'waiting', text: "comes when an opponent attacks you" };
  }
  if (!isPriority(p)) return { status: 'waiting', text: 'comes after the current choice' };
  const found = openers(step, p);
  if (when === 'opponent_turn' && ownTurn(p)) return { status: 'waiting', text: "comes on the opponent's turn" };
  if (when === 'after_combat' && ownTurn(p) && ['main1', 'combat', 'beginning'].includes(phase)) return { status: 'waiting', text: 'comes after combat' };
  if (when === 'combat' && ownTurn(p) && phase !== 'combat') {
    return phase === 'main1' || phase === 'beginning' ? { status: 'waiting', text: 'comes in combat' } : { status: 'cannot', reason: 'combat_passed', text: 'combat is over this turn.' };
  }
  // Environment 96: a step that would make a debt he can't pay is refused at the cast, so the sequence stops here instead.
  const owes = step.do === 'cast' && found.length ? found.map(c => obligationRefusal(p, c.id ?? c.index)) : [];
  if (owes.length && owes.every(Boolean)) return { status: 'cannot', reason: 'unpayable_debt', text: owes[0] };
  const drains = step.do === 'activate' ? found.map(c => loopRefusal(p, { choice: c.id ?? c.index })?.error) : [];
  if (drains.length && drains.every(Boolean)) return { status: 'cannot', reason: 'draining_loop', text: drains[0] };
  if (found.length) return { status: 'ready', choices: found.map(c => String(c.id ?? c.index)) };
  if (step.do === 'fetch') return { status: 'cannot', reason: 'no_search', text: `no search is waiting for ${step.card}.` };
  if (!inMyMain(p) || stack(p).length || when === 'opponent_turn') return { status: 'waiting', text: stack(p).length ? 'waits for the stack to clear' : 'waits for your main phase' };
  const zones = step.do === 'play' ? ['hand'] : step.do === 'cast' ? ['hand', 'graveyard', 'exile', 'command_zone'] : ['battlefield', 'hand', 'graveyard'];
  const here = step.id ? zones.includes(locate(p.board, step.id)?.zone) : countNamed(p, step.card, zones) > 0;
  if (!here) return { status: 'cannot', reason: 'card_gone', text: `${step.card} is no longer where you could ${step.do} it.` };
  const why = { play: 'you have no land drop left', cast: 'not enough mana for it, no legal target, or something stops it', activate: 'its cost can\'t be paid, it is tapped or summoning sick, or it has no legal target' }[step.do];
  return { status: 'cannot', reason: 'not_offered', text: `XMage doesn't offer it now (${why}).` };
}

/** What the game shows of a started step. null while it is still happening. */
export function settle(tx, p, logText = '') {
  const { step } = tx;
  const since = String(logText).slice(tx.log_offset ?? 0);
  const at = tx.card_id ? locate(p.board, tx.card_id) : null;
  const waiting = mineOnStack(p, step.card) > tx.stack_before;
  if (step.do === 'play') {
    if (at?.zone === 'battlefield' || (!at && countNamed(p, step.card, ['battlefield']) > tx.on_field)) return { status: 'done', text: `${step.card} is on your battlefield.` };
    if (at?.zone === 'hand') return { status: 'failed', reason: 'cancelled', text: `${step.card} is still in your hand.` };
    return { status: 'unclear', reason: 'not_seen', text: `${step.card} left your hand, but it isn't on your battlefield.` };
  }
  if (waiting) { tx.seen_on_stack = true; return null; }
  if (tx.changed) return { status: 'changed', reason: 'changed', text: tx.changed };
  const countered = /\bcountered\b/iu.test(since) && tx.seen_on_stack;
  if (step.do === 'cast') {
    if (at?.zone === 'battlefield' || (!at && countNamed(p, step.card, ['battlefield']) > tx.on_field)) return { status: 'done', text: `${step.card} is on your battlefield.` };
    if (at?.zone === tx.from && tx.seen_on_stack && tx.from !== 'graveyard') return { status: 'unclear', reason: 'returned', text: `${step.card} was on the stack and is back in your ${tx.from.replace('_', ' ')}.` };
    if (at && at.zone === tx.from) return { status: 'failed', reason: 'cancelled', text: `the cast didn't go through: ${step.card} is still in your ${tx.from.replace('_', ' ')}.` };
    if (countered) return { status: 'unclear', reason: 'maybe_countered', text: `${step.card} left the stack while the game logged a counter.` };
    if (tx.seen_on_field) return { status: 'done', text: `${step.card} entered the battlefield and has left it again.` };
    // Evoke sacrifices the creature, and a few spells shuffle themselves away: both are the spell doing what it says.
    if (at?.zone === 'graveyard' && tx.seen_on_stack && /\bevoke\b/iu.test(RULES_TEXT(step.card))) return { status: 'done', text: `${step.card} resolved and is in your graveyard (it can be evoked).` };
    if (!at && tx.seen_on_stack && /shuffle [^.]*\binto (?:its|their) owner'?s'? library/iu.test(RULES_TEXT(step.card))) return { status: 'done', text: `${step.card} resolved and was shuffled into your library.` };
    if (at && isPermanentCard(step.card) && !(at.zone === 'exile' && hasSpellFace(step.card))) return { status: 'unclear', reason: 'left_play', text: `${step.card} is in your ${at.zone.replace('_', ' ')}, not on your battlefield.` };
    if (at) return { status: 'done', text: `${step.card} left the stack for your ${at.zone.replace('_', ' ')}.` };
    return { status: 'unclear', reason: 'not_seen', text: `${step.card} is in none of the zones you can see.` };
  }
  // activate
  const logged = norm(since).includes(`activated ${norm(step.card)}'s ability`);
  if (countered) return { status: 'unclear', reason: 'maybe_countered', text: `${step.card}'s ability left the stack while the game logged a counter.` };
  if (tx.seen_on_stack || logged) return { status: 'done', text: `${step.card}'s ability ${tx.seen_on_stack ? 'left the stack' : 'was activated'}.` };
  if (at && at.zone !== tx.from) return { status: 'done', text: `${step.card} moved to your ${at.zone.replace('_', ' ')} for it.` };
  if (at?.card?.tapped && !tx.was_tapped) return { status: 'done', text: `${step.card} is tapped for it.` };
  return { status: 'failed', reason: 'cancelled', text: `the activation didn't go through.` };
}

/** Did a search find it? Compared with what he had when the step before it started. */
function settleFetch(step, tx, p) {
  const now = countNamed(p, step.card, ['battlefield', 'hand']);
  if (now > tx.had_target) return { status: 'done', text: `you have ${step.card}.` };
  if (tx.fetch_picked && fetchFits(step.card, tx.fetch_picked)) return { status: 'done', text: `you took ${tx.fetch_picked}, which is a ${step.card}.` };
  if (tx.fetch_note) return { status: tx.fetch_picked ? 'changed' : 'failed', reason: tx.fetch_picked ? 'changed' : 'not_found', text: tx.fetch_note };
  return { status: 'unclear', reason: 'not_seen', text: `the search ended and ${step.card} isn't on your battlefield or in your hand.` };
}

/** The runner for one seat's game. Progress lives on the ledger entry; the open transaction and known cards live here. */
export function createSequenceRunner() {
  let tx = null;
  let txSeq = 0;
  let known = new Set();
  let blocksDone = null;
  const totals = { established: 0, completed: 0, stopped: {}, steps_done: 0, receipts: { done: 0, failed: 0, unclear: 0, changed: 0 }, auto_answers: 0, locked_turns: 0, returns: 0 };
  const state = ledger => (ledger.sequence_state ??= { locked_turn: null, returns: { turn: null, count: 0 }, waiting: null });

  function stop(ledger, entry, status, reason, text, { n, turn }) {
    const progress = progressOf(entry);
    entry.stop = { reason, text, step: progress.cursor, turn, n };
    const closed = closeSequence(ledger, entry.id, status, text, { turn, decision: n });
    if (status === 'completed') totals.completed += 1; else totals.stopped[reason] = (totals.stopped[reason] ?? 0) + 1;
    tx = null;
    const s = state(ledger);
    s.waiting = { id: entry.id, status, reason, text, turn };
    return { event: status === 'completed' ? 'completed' : 'stopped', sequence: entry.id, reason, text, n, step: progress.cursor, closed: closed.map(c => c.id) };
  }

  function fail(ledger, entry, step, receipt, where) {
    const events = [];
    const row = recordFailure(ledger, step, { reason: receipt.reason, text: receipt.text, turn: where.turn, n: where.n });
    progressOf(entry).steps[progressOf(entry).cursor] = { status: receipt.status === 'unclear' ? 'unclear' : 'failed', text: receipt.text, n: where.n };
    events.push(stop(ledger, entry, 'failed', receipt.reason, `${describeStep(step)}: ${receipt.text}`, where));
    if (isLoop(row)) {
      const s = state(ledger);
      if (s.locked_turn !== where.turn) totals.locked_turns += 1;
      s.locked_turn = where.turn;
      s.waiting = null;
      events.push({ event: 'loop_guard', sequence: entry.id, step: describeStep(step), reason: receipt.reason, n: where.n,
        text: `${describeStep(step)} failed ${row.this_turn >= 2 ? `${row.this_turn} times this turn` : `${row.count} times this game`} for the same reason. No more sequences this turn.` });
    }
    return events;
  }

  function advance(entry, receipt, n, step) {
    const progress = progressOf(entry);
    progress.steps[progress.cursor] = { status: 'done', text: receipt.text, n };
    progress.cursor += 1;
    totals.steps_done += 1;
    return { event: 'receipt', sequence: entry.id, step: describeStep(step), status: 'done', text: receipt.text, n };
  }

  /** Read the position before anything else is decided. Returns this decision's receipts and closures. */
  function observe(ledger, p, { n, logText = '' }) {
    const turn = turnOf(p);
    const events = [];
    let entry = activeSequence(ledger);
    if (tx && (!entry || entry.id !== tx.sequence)) tx = null;
    if (!entry) { if (!known.size) visibleIds(p).forEach(id => known.add(id)); return events; }
    const where = { n, turn };
    const progress = progressOf(entry);
    const steps = stepsOf(entry);
    const count = receipt => { totals.receipts[receipt.status] = (totals.receipts[receipt.status] ?? 0) + 1; return receipt; };

    // A prompt between priority stops (a legend-rule choice) can show the permanent before it leaves again.
    if (tx && n > tx.started_at) {
      if (tx.step.do === 'cast' && tx.card_id && tx.from !== 'battlefield' && locate(p.board, tx.card_id)?.zone === 'battlefield') tx.seen_on_field = true;
    }
    if (tx && isPriority(p) && n > tx.started_at) {
      const step = steps[progress.cursor];
      const receipt = settle(tx, p, logText);
      if (!receipt) return events; // on the stack: nothing to judge yet
      count(receipt);
      const open = tx;
      const next = steps[progress.cursor + 1];
      if (receipt.status !== 'done') {
        events.push({ event: 'receipt', sequence: entry.id, step: describeStep(step), status: receipt.status, reason: receipt.reason, text: receipt.text, n });
        if (receipt.status === 'changed') { progress.steps[progress.cursor] = { status: 'changed', text: receipt.text, n }; events.push(stop(ledger, entry, 'abandoned', 'changed', receipt.text, where)); } else events.push(...fail(ledger, entry, step, receipt, where));
        return events;
      }
      events.push(advance(entry, receipt, n, step));
      tx = null;
      if (next?.do === 'fetch') {
        const found = count(settleFetch(next, open, p));
        events.push({ event: 'receipt', sequence: entry.id, step: describeStep(next), status: found.status, ...(found.reason && { reason: found.reason }), text: found.text, n });
        if (found.status === 'done') { events.pop(); events.push(advance(entry, found, n, next)); visibleIds(p).forEach(id => known.add(id)); }
        else if (found.status === 'changed') { progress.steps[progress.cursor] = { status: 'changed', text: found.text, n }; events.push(stop(ledger, entry, 'abandoned', 'changed', found.text, where)); return events; }
        else { events.push(...fail(ledger, entry, next, found, where)); return events; }
      }
    }
    if (tx) return events;
    // Attacks and blocks are one declaration: accepted, then judged when the game moves past it.
    const pending = steps[progress.cursor];
    if (blocksDone && blocksDone.sequence === entry.id && requestKind(p).kind !== blocksDone.kind
      // Environment 105: "whom to attack" is part of the declaration. Settling before it ended the sequence, and a planning
      // call ran in the middle of the attack (2026-12-27_16-00-05 #90).
      && !(blocksDone.kind === 'attackers' && requestKind(p).kind === 'attack_target')) {
      const done = blocksDone;
      blocksDone = null;
      // Environment 94: one declaration covers every attack (or block) step in a row. Settling only the first left the
      // others "missed" once combat ended, though the creatures had attacked.
      const first = pending === steps[done.cursor] ? pending.do : null;
      for (let pending = steps[progress.cursor]; first && pending?.do === first; pending = steps[progress.cursor]) {
        const wanted = pending.cards ?? [];
        const all = wanted.some(c => c.name === 'all');
        const hit = all ? done.ids.size > 0 : wanted.some(c => (c.id ? done.ids.has(String(c.id)) : [...done.ids].some(id => sameCard(locate(p.board, id)?.card.name ?? done.names.get(id), c.name))));
        if (hit) { const r = count({ status: 'done', text: `${pending.do === 'attack' ? 'the attack' : 'the block'} was declared.` }); events.push(advance(entry, r, n, pending)); }
        else {
          const r = count({ status: 'changed', text: `you declared ${done.ids.size ? 'something else' : `no ${pending.do === 'attack' ? 'attack' : 'block'}`} instead of "${describeStep(pending)}".` });
          progress.steps[progress.cursor] = { status: 'changed', text: r.text, n };
          events.push(stop(ledger, entry, 'abandoned', 'changed', r.text, where));
          return events;
        }
      }
    }

    if (progress.cursor >= steps.length) {
      events.push(stop(ledger, entry, 'completed', 'completed', `All ${steps.length} steps are done. That does not complete ${entry.parent?.startsWith('objective') ? entry.parent : 'an objective'}: only the board can.`, where));
      return events;
    }
    const seat = `${turn}:${ownTurn(p) ? 'me' : 'them'}`;
    if (progress.seat !== seat) {
      const before = progress.seat;
      progress.seat = seat;
      const step = steps[progress.cursor];
      const forThem = step.do === 'block' || step.when === 'opponent_turn';
      if (before && before.endsWith(':me') && !ownTurn(p) && !forThem) {
        events.push(stop(ledger, entry, 'abandoned', 'turn_ended', `Your turn ended before: ${steps.slice(progress.cursor).map(describeStep).join(', ')}.`, where));
        return events;
      }
      if (before && before.endsWith(':them') && ownTurn(p) && forThem) {
        events.push(stop(ledger, entry, 'abandoned', 'window_passed', `The opponent's turn ended before: ${describeStep(step)}.`, where));
        return events;
      }
    }
    const news = visibleIds(p).filter(id => !known.has(id));
    const drawn = news.map(id => locate(p.board, id)).filter(x => x?.zone === 'hand').map(x => x.card.name);
    news.forEach(id => known.add(id));
    if (drawn.length && ownTurn(p) && progress.cursor > 0) {
      events.push(stop(ledger, entry, 'invalidated', 'new_cards', `You have a new card (${drawn.join(', ')}). Steps left: ${steps.slice(progress.cursor).map(describeStep).join(', ')}.`, where));
      return events;
    }
    const check = precondition(steps[progress.cursor], p);
    if (check.status === 'cannot') {
      events.push(...fail(ledger, entry, steps[progress.cursor], { status: 'failed', reason: check.reason, text: check.text }, where));
    }
    return events;
  }

  /** An answer the open step already fixes, or null when Steve decides. */
  function answer(ledger, p) {
    const entry = activeSequence(ledger);
    if (!tx || !entry || tx.sequence !== entry.id || tx.hands_off) return null;
    const steps = stepsOf(entry);
    const step = tx.step;
    const next = steps[progressOf(entry).cursor + 1];
    const choices = p.choices ?? [];
    const key = c => String(c.id ?? c.index);
    const give = (choice, why) => ({ choice, why, sequence: entry.id, step: describeStep(step) });
    if (isPriority(p)) {
      // His own search is the only thing on the stack: letting it resolve is part of the step.
      if (next?.do === 'fetch' && stack(p).length === 1 && mineOnStack(p, step.card) === 1) return give('no', `Letting ${step.card} resolve, to ${describeStep(next)}.`);
      return null;
    }
    if (/^choose spell or ability to play/iu.test(p.message ?? '') || p.action_type === 'GAME_CHOOSE_ABILITY' && /ability/iu.test(p.message ?? '')) {
      const text = c => String(c.description ?? c.name ?? '');
      const wanted = step.do === 'cast' ? choices.filter(c => /^cast\b/iu.test(text(c)))
        : step.ability ? choices.filter(c => abilityMatches(text(c), step.ability))
          : next?.do === 'fetch' ? choices.filter(c => /search your library/iu.test(text(c))) : [];
      const only = wanted.length === 1 ? wanted[0] : choices.length === 1 ? choices[0] : null;
      return only ? give(key(only), `${describeStep(step)}: the ability this step names.`) : null;
    }
    if (p.action_type !== 'GAME_TARGET') return null;
    if (choices.length && choices.every(c => c.target_type === 'card') && next?.do === 'fetch' && !tx.fetch_answered && /^select (?!.*\b(?:discard|sacrifice|graveyard|exile)\b)/iu.test(p.message ?? '')) {
      tx.fetch_answered = true;
      const fits = choices.filter(c => fetchFits(next.card, c.name));
      const hit = fits.find(c => sameCard(c.name, next.card));
      // A dual of the named type is on offer too: which one is worth it is his to weigh, and either finishes the step.
      if (fits.some(c => !sameCard(c.name, next.card))) return null;
      if (hit) return give(key(hit), `${describeStep(next)}, as the sequence says.`);
      tx.fetch_note = `${next.card} wasn't among the cards the search offered.`;
      return null;
    }
    if (!step.target || tx.targeted) return null;
    // Only for this step's own spell or ability, never for a trigger that happens to ask in the middle of it.
    const top = stack(p).filter(e => sameCard(e?.name, step.card));
    if (top.length !== 1 || /\((?:to sacrifice|to discard)\)/iu.test(p.message ?? '')) return null;
    const t = step.target;
    const hits = choices.filter(c => (t.you ? c.is_you : t.id ? String(c.id) === String(t.id) : sameCard(c.name, t.name) && !(t.player && c.target_type !== 'player')));
    tx.targeted = true;
    if (hits.length === 1) return give(key(hits[0]), `${describeStep(step)}: the target this step names.`);
    return null;
  }

  /** A move was accepted. Starts the next step's transaction when it is that step's opening move. */
  function moved(ledger, p, args, { n, by, logOffset = 0 }) {
    const entry = activeSequence(ledger);
    if (!entry || !args) return null;
    const progress = progressOf(entry);
    const step = stepsOf(entry)[progress.cursor];
    if (!step) return null;
    const kind = requestKind(p).kind;
    if ((step.do === 'attack' && kind === 'attackers') || (step.do === 'block' && kind === 'blockers')) {
      if (!blocksDone || blocksDone.sequence !== entry.id || blocksDone.cursor !== progress.cursor) blocksDone = { sequence: entry.id, cursor: progress.cursor, kind, ids: new Set(), names: new Map() };
      const raw = step.do === 'attack' ? args.attackers ?? args.choice : args.blockers ?? args.choice;
      const list = String(raw ?? '').toLowerCase() === 'all' ? (p.choices ?? []).filter(c => c.choice_type === 'attacker' && c.id !== 'all').map(c => String(c.id))
        : String(raw ?? '').split(',').map(x => x.split(':')[0].trim()).filter(x => /^p\d+$/iu.test(x));
      for (const id of list) { blocksDone.ids.add(id); blocksDone.names.set(id, locate(p.board, id)?.card.name ?? (p.choices ?? []).find(c => String(c.id) === id)?.name); }
      return null;
    }
    if (tx) {
      if (p.action_type === 'GAME_TARGET' && tx.fetch_answered && !tx.fetch_picked && by !== 'runtime') {
        const got = (p.choices ?? []).find(c => String(c.id ?? c.index) === String(args.choice));
        if (got) { tx.fetch_picked = got.name; tx.fetch_note = `${tx.fetch_note ?? ''} You took ${got.name}.`.trim(); }
      }
      return null;
    }
    if (!isPriority(p) || args.choice == null || !openers(step, p).some(c => String(c.id ?? c.index) === String(args.choice))) return null;
    const card = (p.choices ?? []).find(c => String(c.id ?? c.index) === String(args.choice));
    const at = locate(p.board, card.id);
    const next = stepsOf(entry)[progress.cursor + 1];
    tx = { id: `t${++txSeq}`, sequence: entry.id, step, started_at: n, by, card_id: card.id != null ? String(card.id) : null, from: at?.zone ?? 'hand', was_tapped: Boolean(at?.card?.tapped),
      stack_before: mineOnStack(p, step.card), on_field: countNamed(p, step.card, ['battlefield']), had_target: next?.do === 'fetch' ? countNamed(p, next.card, ['battlefield', 'hand']) : 0, log_offset: logOffset };
    progress.steps[progress.cursor] = { status: 'running', n };
    return { event: 'started', id: tx.id, sequence: entry.id, step: describeStep(step), by, n };
  }

  return {
    observe, answer, moved, totals,
    get open() { return tx; },
    auto() { totals.auto_answers += 1; },
    /** The table refused a filled-in answer: the rest of this step's choices are Steve's, so it is never sent twice. */
    refused() { if (tx) tx.hands_off = true; },
    /** After a planning call: what he can see now is what the plan was made with. */
    planned(ledger, p, applied = []) {
      totals.established += applied.filter(a => a.op === 'establish' && a.type === 'sequence').length;
      known = new Set(visibleIds(p));
      blocksDone = null;
      if (ledger.sequence_state) ledger.sequence_state.waiting = null;
    },
    /** A finished or stopped sequence asks for the planner, at a safe point and only while there is something to play. */
    returning(ledger, p) {
      const s = ledger?.sequence_state;
      const turn = turnOf(p);
      if (!s?.waiting || activeSequence(ledger)) return null;
      if (s.waiting.turn !== turn || s.locked_turn === turn || (s.returns.turn === turn && s.returns.count >= MAX_RETURNS)) return null;
      if (!isPriority(p) || stack(p).length || !hasPlay(p)) return null;
      return { sequence: s.waiting.id, status: s.waiting.status, reason: s.waiting.reason, text: s.waiting.text };
    },
    returned(ledger, p) {
      const s = state(ledger);
      const turn = turnOf(p);
      s.returns = { turn, count: s.returns.turn === turn ? s.returns.count + 1 : 1 };
      totals.returns += 1;
    },
    /** Planning in his own main phase, where his draw and his land drop are both known. */
    planningPoint: p => inMyMain(p) && isPriority(p) && !stack(p).length,
  };
}

const MARK = { done: '✓', running: '⏳', failed: '✗', unclear: '?', changed: '↷', waiting: '·' };

/** The SEQUENCE block of a decision prompt: the next step first, with the choice that starts it. */
export function sequenceLines(ledger, p, open = null) {
  const s = ledger?.sequence_state;
  const entry = activeSequence(ledger);
  if (!entry) {
    if (s?.locked_turn != null && s.locked_turn === turnOf(p)) return ['No sequence for the rest of this turn: the same step kept failing. Choose one play at a time from what the board shows.', ...failureLines(ledger, { turn: turnOf(p) })];
    return [];
  }
  const progress = progressOf(entry);
  const steps = stepsOf(entry);
  const at = progress.cursor;
  const lines = [`${entry.id}: ${entry.versions.at(-1).text} (${at} of ${steps.length} steps done)`];
  const step = steps[at];
  if (!step) return lines;
  const next = steps[at + 1];
  if (open) lines.push(`⏳ under way: ${at + 1}. ${describeStep(step)}. Finish its choices${step.do === 'cast' || step.do === 'activate' ? ', or let it resolve' : ''}.`);
  else {
    const check = precondition(step, p);
    const rides = next?.do === 'fetch' ? `, which also does ${at + 2}. ${describeStep(next)}` : '';
    lines.push(check.status === 'ready'
      ? `▶ next: ${at + 1}. ${describeStep(step)}${check.choices.length ? ` → ${check.choices.map(id => `"${id}"`).join(' or ')}` : ` (${check.text})`}${rides}`
      : `⏸ next: ${at + 1}. ${describeStep(step)} (${check.text})`);
  }
  steps.forEach((x, i) => { if (i !== at) lines.push(`${MARK[progress.steps[i]?.status] ?? '·'} ${i + 1}. ${describeStep(x)}${progress.steps[i]?.status === 'done' ? ' (the game showed it)' : ''}`); });
  lines.push('The next step is your plan, not an order: choose something else when the board gives you a better reason. The sequence waits and is checked again.');
  return lines;
}

export function failureLines(ledger, { turn = null, limit = 6 } = {}) {
  return (ledger?.step_failures ?? []).filter(f => turn == null || f.turn === turn).slice(-limit)
    .map(f => `✗ ${f.step}: failed ${f.count === 1 ? 'once' : `${f.count} times`}${f.count > f.this_turn || turn == null ? ` (last in round ${f.turn})` : ' this turn'}: ${f.text}`);
}

/** What the planner is told: how the last sequence went, step by step, and every failure this game. */
export function sequenceReport(ledger, { trigger = null } = {}) {
  const out = [];
  const last = (ledger?.entries ?? []).filter(e => e.type === 'sequence').at(-1);
  if (last && (last.status !== 'active' || progressOf(last).cursor > 0)) {
    const progress = progressOf(last);
    out.push(`${last.id} "${last.versions.at(-1).text}": ${last.status === 'active' ? 'still running' : last.stop?.reason === 'completed' ? 'every step done' : `stopped. ${last.stop?.text ?? last.ending?.why ?? ''}`}`);
    stepsOf(last).forEach((s, i) => out.push(`  ${MARK[progress.steps[i]?.status] ?? '·'} ${i + 1}. ${describeStep(s)}${progress.steps[i]?.text ? `: ${progress.steps[i].text}` : ' (not started)'}`));
    if (last.stop?.reason === 'completed') out.push('Finished steps are not a finished objective. Check your objectives against the board, and plan what is still worth playing this turn.');
    else if (trigger?.reason === 'sequence_stopped') out.push('Plan from the board as it is now. Costs already paid stay paid. Keep the steps that still make sense, in a new sequence.');
  }
  const failures = failureLines(ledger);
  if (failures.length) out.push('Steps that have failed this game (a new sequence does not clear this):', ...failures);
  return out;
}
