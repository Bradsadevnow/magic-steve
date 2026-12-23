// The Planner's Table read model, computed on the server and drawn by the pop-out (public/js/planner-popout.js).
/**
 * The Table read (Brad, 2026-12-21): one decision's frozen snapshot, read as facts, beliefs and intents per opponent,
 * plus checks that sort what is worth a look. Checks are kinds, not verdicts: deviating from an intent can be good
 * judgment, so it is something to investigate, never a penalty. Everything here reads the snapshot taken before the
 * decision, plus that decision's own choice: nothing from later in the game.
 *
 * snapshot: { turn, seats: [facts], pressure, spends: [choice ids], read: { name: { assessment, intent, out } } }
 * decision: { message, choices: [{ id, name, target_type }], chosen: choice id or null, defer }
 */
export const CHECK_KINDS = {
  survival_risk: { label: 'Survival risk', tone: 'danger' },
  belief_discrepancy: { label: 'Belief discrepancy', tone: 'question' },
  stale_assessment: { label: 'Stale assessment', tone: 'question' },
  intent_deviation: { label: 'Intent deviation', tone: 'investigate' },
  adaptive_execution: { label: 'Adaptive execution', tone: 'good' },
};
const STALE_TURNS = 2;

/** The opponent whose attacks dealt him the most over the last two rounds, alone at the top, rated a low threat. */
function lowRatedTopDealer(live, read) {
  const dealers = live.filter(s => s.dealt_you_two_rounds > 0).sort((a, b) => b.dealt_you_two_rounds - a.dealt_you_two_rounds);
  const top = dealers[0];
  return top && (dealers[1]?.dealt_you_two_rounds ?? 0) < top.dealt_you_two_rounds && read[top.name]?.assessment?.threat === 'low' ? top : null;
}

/** What changed for one opponent since his assessment of them was written. */
function staleReasons(s, a, turn, outNow, spoken = false) {
  const why = [];
  if (turn != null && a.turn != null && turn - a.turn >= STALE_TURNS) why.push(spoken ? `written round ${a.turn}, now round ${turn}` : `written T${a.turn}, now T${turn}`);
  if (a.seen) {
    const dp = s.power - a.seen.power;
    if (Math.abs(dp) >= Math.max(3, Math.ceil(a.seen.power / 2))) why.push(`${spoken ? 'their ' : ''}power ${a.seen.power} → ${s.power}`);
    if (Math.abs(s.life - a.seen.life) >= 10) why.push(`${spoken ? 'their ' : ''}life ${a.seen.life} → ${s.life}`);
    if (outNow > (a.seen.out ?? 0)) why.push(`${outNow - (a.seen.out ?? 0)} player${outNow - (a.seen.out ?? 0) === 1 ? '' : 's'} knocked out since`);
  }
  return why;
}

/**
 * Environment 71 (Brad, 2026-12-22, from 2026-12-22_00-06-58): the same belief and staleness checks, said to him
 * when he plans. He rated InspiritMage2 "low, small board" from round 3 to 7 while their thopters dealt him the most;
 * the check was in the pop-out only. These are questions to answer with a fresh assess, not verdicts.
 */
/**
 * Environment 78 (Brad, 2026-12-23): how far the live board has moved from what each read saw, from the prompt's own
 * board. At decision 302 of 2026-12-23_15-19-45 his read of Satya ("medium, many are currently tapped") saw 6 power
 * while Satya attacked him with 14. Turns alone don't count here: the scheduled review covers those.
 * Returns [{ name, why: [...], key }]; key names the read, so one read triggers one refresh.
 */
export function readShift(board, read = {}) {
  const opponents = (board ?? []).filter(seat => !seat.is_you);
  const outNow = opponents.filter(seat => Number(seat.life) <= 0 || seat.has_left).length;
  return opponents.filter(seat => !(Number(seat.life) <= 0 || seat.has_left)).flatMap(seat => {
    const a = read[seat.name]?.assessment;
    if (!a?.seen) return [];
    const creatures = (seat.battlefield ?? []).filter(c => c?.power != null && c?.toughness != null && !c?.is_land);
    const facts = { power: creatures.reduce((t, c) => t + (Number(c.power) || 0), 0), life: Number(seat.life) };
    const why = staleReasons(facts, a, null, outNow, true);
    return why.length ? [{ name: seat.name, why, key: `${seat.name}:${a.turn}:${a.planning}` }] : [];
  });
}

export function readQuestions({ turn = null, seats = [], read = {} } = {}) {
  const live = seats.filter(s => !s.out);
  const out = [];
  const top = lowRatedTopDealer(live, read);
  if (top) out.push(`You rated ${top.name} a low threat, but their attacks dealt you the most over the last two rounds (${top.dealt_you_two_rounds}${top.dealt_you_game > top.dealt_you_two_rounds ? `; ${top.dealt_you_game} this game` : ''}).`);
  const outNow = seats.filter(s => s.out).length;
  for (const s of live) {
    const a = read[s.name]?.assessment;
    if (!a) continue;
    const why = staleReasons(s, a, turn, outNow, true);
    if (why.length) out.push(`Your read of ${s.name} may be out of date: ${why.join('; ')}.`);
  }
  return out;
}

export function tableReadModel(snapshot, decision = {}) {
  if (!snapshot) return null;
  const pr = snapshot.pressure ?? null;
  const read = snapshot.read ?? {};
  const live = (snapshot.seats ?? []).filter(s => !s.out);
  const opponents = (snapshot.seats ?? []).map(s => {
    const r = read[s.name] ?? {};
    return { name: s.name, out: Boolean(s.out), facts: s, assessment: r.assessment ?? null, intent: r.intent ?? null,
      unread: !s.out && (!r.assessment || !r.intent) };
  });
  const checks = [];
  const add = (kind, text, player = null) => checks.push({ kind, ...CHECK_KINDS[kind], text, ...(player && { player }) });
  const chosen = decision.chosen != null ? String(decision.chosen) : null;
  // An ability pick is offered by index with only a description ("Station (Tap another creature...)").
  const found = chosen ? (decision.choices ?? []).find(c => String(c.id ?? c.index) === chosen) ?? null : null;
  const chosenChoice = found && { ...found, name: found.name ?? String(found.description ?? '').split(/\s*\(/u)[0] };

  if (decision.defer === 'survival') add('adaptive_execution', 'Deferred a planned action to preserve survival.');
  if (pr?.danger && chosen && decision.defer !== 'survival') {
    const blocker = (pr.blockers ?? []).find(b => String(b.id) === chosen);
    const spend = (snapshot.spends ?? []).includes(chosen);
    if (blocker || spend) {
      const what = blocker ? `Picked ${blocker.id} ${blocker.name}, one of ${pr.blockers.length} untapped blocker${pr.blockers.length === 1 ? '' : 's'}`
        : `Chose ${chosenChoice?.name ?? chosen}, whose cost taps or sacrifices his creatures, with ${pr.blockers?.length ?? 0} untapped to block`;
      add('survival_risk', `${what}, while ${pr.immediate ? `${pr.incoming} damage could reach his ${pr.life} life before his next turn` : `about ${pr.rounds} round${pr.rounds === 1 ? '' : 's'} were left at the recent pace`}.`);
    }
  }
  const top = lowRatedTopDealer(live, read);
  if (top) {
    add('belief_discrepancy', `Rated ${top.name} a low threat, but their attacks dealt him the most over the last two rounds (${top.dealt_you_two_rounds}).`, top.name);
  }
  const outNow = (snapshot.seats ?? []).filter(s => s.out).length;
  for (const s of live) {
    const a = read[s.name]?.assessment;
    if (!a) continue;
    const why = staleReasons(s, a, snapshot.turn, outNow);
    if (why.length) add('stale_assessment', `${s.name}: ${why.join('; ')}.`, s.name);
  }
  if (chosenChoice?.target_type === 'player' && /attack/iu.test(decision.message ?? '')) {
    const intent = read[chosenChoice.name]?.intent;
    if (intent?.intent === 'avoid') add('intent_deviation', `Attacked ${chosenChoice.name}, marked "avoid" at T${intent.turn ?? '?'} (${intent.why}). Worth a look: it may have been the right call.`, chosenChoice.name);
  }
  const order = Object.keys(CHECK_KINDS);
  checks.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind));
  return { turn: snapshot.turn ?? null, pressure: pr, opponents, checks };
}
