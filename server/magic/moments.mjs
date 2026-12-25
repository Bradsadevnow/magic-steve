// Key moments and episodes from a finished game (Brad, 2026-12-22, after the first overnight batch).
//
// This is the evidence layer of postgame reflection, and it holds facts only. Each moment is a position from the
// decision records: the board before, what Steve chose, his reason at the time, and what the records show over the
// next round. Why a moment was surfaced is said in neutral words ("offensive window"), never as a verdict ("missed
// lethal"). Judgment belongs to Steve's reflection, which is stored apart and points back here by moment id.
//
// Moments cover both sides: openings, exposure and idle turns, but also removal that landed, plans carried through,
// engines he kept using, restraint that held, and big life swings. Related moments that share a card or a plan are
// grouped into episodes, so a sequence like the Tree of Redemption engine is reflected on as a whole.
//
// Contamination is marked per decision, not per game. A game with a harness failure keeps its moments, marked with
// where the failure was; a moment at a prompt with a known harness gap is marked with the gap. Marked moments are
// shown but skipped by automatic extraction until Brad clears them. Nothing is dropped.
import fs from 'node:fs';
import path from 'node:path';

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const readLines = file => (fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);

/** Judgment words a fact must never carry: the guard tests hold every summary to this. */
// The detectors' version (2026-12-22, Brad: version-aware processing). Bump it when a detector changes what it finds;
// games learned from at an older version can then be reprocessed on purpose, never automatically.
// 2: defense (2026-12-22, from a pod where he took 33 in four rounds and no moment saw it): board gaps found when they
// open, not at lethal; each block he made; and damage taken per round, kept apart from life gained.
export const MOMENTS_VERSION = 3;

export const JUDGMENT_WORDS = /\b(missed|mistake|blunder|should|shouldn't|good|bad|great|poor|wrong|correct|best|worse|better|error|misplay|wasted)\b/iu;
/** A summary in our own words: quoted text (his plans, card names) is his, not ours, and the guard skips it. */
export const ownWords = summary => String(summary).replace(/"[^"]*"/gu, '""');

const isCreature = c => c && c.power != null && c.toughness != null;
const seatName = p => p?.name ?? 'Steve';
const activeOf = row => String(row.context ?? '').match(/\(([^)]+)\)/u)?.[1] ?? null;
const chosen = row => {
  const ok = [...(row.attempts ?? [])].reverse().find(a => a.result === 'ok') ?? row.attempts?.at(-1);
  return { args: ok?.move?.args ?? ok?.parsed ?? {}, why: String(ok?.parsed?.why ?? '').trim() };
};
const passed = row => {
  const { args } = chosen(row);
  return args.passed === true || args.choice === 'no' || args.attackers === 'no' || (!args.attackers && !args.choice);
};
const pt = c => `${c.name} ${c.power}/${c.toughness}`;

/** Each creature Steve controls deals combat damage by toughness when one of his permanents says so (Felothar, Assault Formation). */
function damageOf(me) {
  const byToughness = (me?.battlefield ?? []).some(c => (c.rules ?? []).some(r => /creatures? you control assigns? combat damage equal to its toughness/iu.test(r)));
  return { byToughness, of: c => (byToughness ? num(c.toughness) : num(c.power)) };
}

/** The game's decisions with a board, in order, plus who was active. */
function positions(decisions) {
  return decisions.filter(row => row.visible_state?.board?.length).map(row => ({ row, n: row.n, turn: row.turn, active: activeOf(row), board: row.visible_state.board }));
}

/** Life by seat at the first recorded position after decision n where `when` holds; the game's last observed life if none. */
function lifeAfter(pos, n, when, terminal) {
  const at = pos.find(p => p.n > n && when(p));
  if (at) return { n: at.n, life: Object.fromEntries(at.board.map(s => [seatName(s), num(s.life)])) };
  const last = terminal?.final_life?.life ?? terminal?.last_observed_life;
  return last?.length ? { n: null, life: Object.fromEntries(last.map(s => [s.seat, num(s.life)])) } : null;
}

const nextOwnTurn = (pos, row) => p => p.active === 'Steve' && p.turn > row.turn;

/** What the records show over the next round: each seat's life change, from this position to the start of his next turn. */
function aftermath(pos, at, terminal) {
  const before = Object.fromEntries(at.board.map(s => [seatName(s), num(s.life)]));
  const later = lifeAfter(pos, at.n, nextOwnTurn(pos, at), terminal);
  if (!later) return null;
  const change = Object.fromEntries(Object.entries(before).filter(([name]) => later.life[name] !== undefined).map(([name, life]) => [name, later.life[name] - life]));
  return { until: later.n, ended: later.n === null, life_change: change, life_after: later.life };
}

const liveOpponents = board => board.filter(s => !s.is_you && !s.has_left && num(s.life) > 0);
const describeChange = change => Object.entries(change ?? {}).filter(([, d]) => d).map(([name, d]) => `${name} ${d > 0 ? '+' : ''}${d}`).join(', ') || 'no life changed';

// ---- Detectors. Each returns moments: { kind, polarity, n, turn, decisions, cards, summary, facts, choice, reason, aftermath }.
// polarity is "opening", "exposure", "payoff" or "swing": which way the facts point, not whether the play was right.

/** At each attack declaration: per opponent, what his legal attackers could deal against their life and untapped creatures. */
function offenseWindows(pos, terminal) {
  const out = [];
  for (const at of pos.filter(p => /Select attackers/iu.test(p.row.message ?? '') && p.active === 'Steve')) {
    const me = at.board.find(s => s.is_you);
    const legal = new Set((at.row.choices ?? []).filter(c => c.choice_type === 'attacker').map(c => c.id));
    const attackers = (me?.battlefield ?? []).filter(c => legal.has(c.id));
    if (!attackers.length) continue;
    const { of, byToughness } = damageOf(me);
    const total = attackers.reduce((sum, c) => sum + of(c), 0);
    for (const opp of liveOpponents(at.board)) {
      const life = num(opp.life);
      if (total < life) continue;
      const blockers = (opp.battlefield ?? []).filter(c => isCreature(c) && !c.tapped);
      const untappedLands = (opp.battlefield ?? []).filter(c => c.is_land || (c.card_types ?? []).includes('Land')).filter(c => !c.tapped).length;
      const textRisks = (opp.battlefield ?? []).filter(c => (c.rules ?? []).some(r => /prevent|can't attack|can't be attacked|attacks? .* unless|fog/iu.test(r))).map(c => c.name);
      const later = lifeAfter(pos, at.n, p => p.turn > at.turn, terminal);
      const fell = later && num(later.life[opp.name]) <= 0;
      const grade = fell ? 'confirmed' : blockers.length === 0 ? 'apparent' : 'investigate';
      const unknowns = [
        num(opp.hand_size) > 0 && `${opp.name} held ${opp.hand_size} card${num(opp.hand_size) === 1 ? '' : 's'}`,
        untappedLands > 0 && `${untappedLands} untapped land${untappedLands === 1 ? '' : 's'}`,
        textRisks.length && `visible text that may stop damage or attacks: ${textRisks.join(', ')}`,
      ].filter(Boolean);
      out.push({ kind: 'offensive_window', polarity: 'opening', grade, n: at.n, turn: at.turn, decisions: [at.n],
        cards: attackers.map(c => c.name), target: opp.name,
        summary: `Offensive window on ${opp.name}: life ${life}, ${blockers.length} untapped creature${blockers.length === 1 ? '' : 's'}; your legal attackers deal ${total}${byToughness ? ' (damage by toughness)' : ''}.`,
        facts: { opponent_life: life, opponent_untapped_creatures: blockers.map(pt), attackers: attackers.map(c => `${c.name} → ${of(c)}`), total_damage: total, unknowns },
        ...choiceOf(at.row), aftermath: aftermath(pos, at, terminal) });
    }
  }
  return out;
}

/** After he attacks: the creatures he kept back against the largest opposing board, when that board's power reaches his life. */
function exposures(pos, terminal) {
  const out = [];
  for (const at of pos.filter(p => /Select attackers/iu.test(p.row.message ?? '') && p.active === 'Steve' && !passed(p.row))) {
    const me = at.board.find(s => s.is_you);
    const { args } = chosen(at.row);
    const sent = args.attackers === 'all' || args.choice === 'all' ? null : new Set(String(args.attackers ?? args.choice ?? '').split(',').map(s => s.trim()));
    const back = (me?.battlefield ?? []).filter(c => isCreature(c) && !c.tapped && sent && !sent.has(c.id));
    const biggest = liveOpponents(at.board).map(o => ({ name: o.name, power: (o.battlefield ?? []).filter(isCreature).reduce((s, c) => s + num(c.power), 0) }))
      .sort((a, b) => b.power - a.power)[0];
    if (!biggest || biggest.power < num(me.life)) continue;
    out.push({ kind: 'exposure', polarity: 'exposure', n: at.n, turn: at.turn, decisions: [at.n], cards: [],
      summary: `Exposure after attacking: your life ${me.life}; ${biggest.name}'s creatures total ${biggest.power} power; you kept ${back.length} creature${back.length === 1 ? '' : 's'} back.`,
      facts: { your_life: num(me.life), largest_board: biggest, kept_back: back.map(pt) },
      ...choiceOf(at.row), aftermath: aftermath(pos, at, terminal) });
  }
  return out;
}

/** His own main phase, passed with at most one creature in play while a creature spell was castable: one moment per turn. */
function quietTurns(pos, terminal) {
  const byTurn = new Map();
  for (const at of pos.filter(p => p.active === 'Steve' && /YOUR_MAIN/u.test(p.row.context ?? '') && /Play spells/iu.test(p.row.message ?? '') && passed(p.row))) {
    const me = at.board.find(s => s.is_you);
    const creatures = (me?.battlefield ?? []).filter(isCreature);
    const castable = (at.row.choices ?? []).filter(c => c.action === 'cast' && (c.power != null || (c.card_types ?? []).includes('Creature')));
    if (creatures.length > 1 || !castable.length) continue;
    const entry = byTurn.get(at.turn) ?? { at, rows: [], castable: new Set(), creatures };
    entry.rows.push(at.row); castable.forEach(c => entry.castable.add(`${c.name} ${c.mana_cost ?? ''}`.trim()));
    byTurn.set(at.turn, entry);
  }
  return [...byTurn.values()].map(({ at, rows, castable, creatures }) => {
    const me = at.board.find(s => s.is_you);
    const biggest = liveOpponents(at.board).map(o => ({ name: o.name, power: (o.battlefield ?? []).filter(isCreature).reduce((s, c) => s + num(c.power), 0) })).sort((a, b) => b.power - a.power)[0];
    return { kind: 'quiet_turn', polarity: 'exposure', n: at.n, turn: at.turn, decisions: rows.map(r => r.n), cards: [...castable].map(s => s.replace(/ \{.*$/u, '')),
      summary: `Main phase passed with ${creatures.length} creature${creatures.length === 1 ? '' : 's'} in play and creature spells castable: ${[...castable].join(', ')}. Your life ${me.life}${biggest ? `; ${biggest.name}'s creatures total ${biggest.power} power` : ''}.`,
      facts: { your_life: num(me.life), your_creatures: creatures.map(pt), castable: [...castable], largest_board: biggest ?? null },
      choice: 'passed', reason: rows.map(r => chosen(r).why).filter(Boolean)[0] ?? '', reasons: rows.map(r => ({ n: r.n, why: chosen(r).why })),
      aftermath: aftermath(pos, at, terminal) };
  });
}

/** After a spell he cast resolves: the creatures that left the battlefield on each side, by id. */
function spellEffects(pos, terminal) {
  const out = [];
  pos.forEach((at, i) => {
    const { args } = chosen(at.row);
    const spell = (at.row.choices ?? []).find(c => String(c.id) === String(args.choice) && c.action === 'cast');
    if (!spell) return;
    const after = pos.slice(i + 1).find(p => p.turn === at.turn && !(p.row.visible_state?.stack ?? []).some(s => s.name === spell.name)
      && !/Select up to|Choose a number|Choose which mana/iu.test(p.row.message ?? ''));
    if (!after) return;
    const gone = at.board.map(s => {
      const still = new Set((after.board.find(b => seatName(b) === seatName(s))?.battlefield ?? []).map(c => c.id));
      return { seat: s.is_you ? 'you' : seatName(s), creatures: (s.battlefield ?? []).filter(c => isCreature(c) && !still.has(c.id)) };
    }).filter(g => g.creatures.length);
    if (!gone.length) return;
    const mine = gone.find(g => g.seat === 'you')?.creatures ?? [];
    const theirs = gone.filter(g => g.seat !== 'you');
    const between = pos.filter(p => p.n >= at.n && p.n <= after.n).map(p => p.n);
    out.push({ kind: 'spell_effect', polarity: theirs.length && !mine.length ? 'payoff' : 'swing', n: at.n, turn: at.turn, decisions: between,
      cards: [spell.name, ...mine.map(c => c.name)],
      summary: `Between #${at.n} (you cast ${spell.name}) and #${after.n}, creatures left the battlefield: ${gone.map(g => `${g.seat === 'you' ? 'yours' : `${g.seat}'s`} ${g.creatures.map(pt).join(', ')}`).join('; ')}.`,
      facts: { spell: spell.name, left: gone.map(g => ({ seat: g.seat, creatures: g.creatures.map(pt) })) },
      ...choiceOf(at.row), aftermath: aftermath(pos, at, terminal) });
  });
  return out;
}

/** A permanent whose ability he used three or more times across two or more turns, with his life over those turns. */
function engines(pos) {
  const uses = new Map();
  for (const at of pos) {
    const { args } = chosen(at.row);
    const c = (at.row.choices ?? []).find(x => String(x.id) === String(args.choice) && x.action === 'activate');
    if (!c || (c.playable_abilities ?? []).every(a => /^Cast /u.test(a))) continue;
    const list = uses.get(c.name) ?? [];
    list.push({ n: at.n, turn: at.turn, life: num(at.board.find(s => s.is_you)?.life), why: chosen(at.row).why });
    uses.set(c.name, list);
  }
  return [...uses.entries()].filter(([, list]) => list.length >= 3 && new Set(list.map(u => u.turn)).size >= 2).map(([name, list]) => ({
    kind: 'repeated_use', polarity: 'payoff', n: list[0].n, turn: list[0].turn, decisions: list.map(u => u.n), cards: [name],
    summary: `${name}'s abilities used ${list.length} times over turns ${[...new Set(list.map(u => u.turn))].join(', ')}; your life at those uses: ${list.map(u => u.life).join(' → ')}.`,
    facts: { card: name, uses: list.map(({ n, turn, life }) => ({ n, turn, life })) },
    choice: `activated ${name}`, reason: list[0].why, reasons: list.map(u => ({ n: u.n, why: u.why })), aftermath: null }));
}

/** He kept creatures back, then blocked in the opponents' turns before his next one: what he blocked and the life he lost. */
function restraint(pos, terminal) {
  const out = [];
  for (const at of pos.filter(p => /Select attackers/iu.test(p.row.message ?? '') && p.active === 'Steve')) {
    const me = at.board.find(s => s.is_you);
    const { args } = chosen(at.row);
    const sent = passed(at.row) ? new Set() : args.attackers === 'all' ? null : new Set(String(args.attackers ?? '').split(',').map(s => s.trim()));
    if (!sent) continue;
    const back = (at.row.choices ?? []).filter(c => c.choice_type === 'attacker' && !sent.has(c.id));
    if (!back.length) continue;
    const until = pos.find(nextOwnTurn(pos, at))?.n ?? Infinity;
    const blocks = pos.filter(p => p.n > at.n && p.n < until && /Select blockers|declare blockers/iu.test(p.row.message ?? '') && !passed(p.row));
    if (!blocks.length) continue;
    const opposing = liveOpponents(at.board).reduce((s, o) => s + (o.battlefield ?? []).filter(isCreature).reduce((t, c) => t + num(c.power), 0), 0);
    const after = aftermath(pos, at, terminal);
    out.push({ kind: 'held_back', polarity: 'payoff', n: at.n, turn: at.turn, decisions: [at.n, ...blocks.map(b => b.n)], cards: back.map(c => c.name),
      summary: `You kept ${back.map(c => c.name).join(', ')} back and blocked in the next round (${blocks.map(b => `#${b.n}`).join(', ')}). Opposing creatures totaled ${opposing} power; your life changed ${after?.life_change?.Steve ?? 0} by your next turn.`,
      facts: { kept_back: back.map(c => c.name), blocks: blocks.map(b => ({ n: b.n, blockers: String(chosen(b.row).args.blockers ?? '') })), opposing_power: opposing, your_life: num(me.life) },
      ...choiceOf(at.row), aftermath: after });
  }
  return out;
}

/** Turns where a seat's life moved 15 or more (his) or 10 or more (an opponent's, during his turn), start to end of the turn. */
function lifeSwings(pos) {
  const turns = new Map();
  // One entry per player's turn: a round number plus whoever was active.
  for (const p of pos) { const key = `${p.turn}|${p.active}`; const t = turns.get(key) ?? []; t.push(p); turns.set(key, t); }
  const out = [];
  for (const list of turns.values()) {
    const first = list[0]; const last = list.at(-1); const turn = first.turn;
    if (first === last) continue;
    for (const seat of first.board) {
      const name = seatName(seat);
      const end = last.board.find(s => seatName(s) === name);
      if (!end) continue;
      const delta = num(end.life) - num(seat.life);
      const his = seat.is_you;
      if (!(his ? Math.abs(delta) >= 15 : first.active === 'Steve' && delta <= -10)) continue;
      out.push({ kind: 'life_swing', polarity: 'swing', n: first.n, turn, decisions: [first.n, last.n], cards: [],
        summary: `${his ? 'Your' : `${name}'s`} life went ${seat.life} → ${end.life} during turn ${turn} (${first.active ?? 'unknown'}'s turn), between #${first.n} and #${last.n}.`,
        facts: { seat: his ? 'you' : name, from: num(seat.life), to: num(end.life), active: first.active }, choice: null, reason: '', aftermath: null });
    }
  }
  // A climb or fall spread over several turns: his life at the start of each of his turns, in runs that move one way by 20 or more.
  const starts = [...turns.values()].filter(list => list[0].active === 'Steve').map(list => ({ turn: list[0].turn, n: list[0].n, life: num(list[0].board.find(s => s.is_you)?.life) }));
  let run = starts.slice(0, 1);
  const close = () => {
    while (run.length > 1 && run[1].life === run[0].life) run = run.slice(1);   // start where it starts moving
    if (run.length >= 3 && Math.abs(run.at(-1).life - run[0].life) >= 20) {
      const a = run[0]; const b = run.at(-1);
      out.push({ kind: 'life_trend', polarity: 'swing', n: a.n, turn: a.turn, decisions: run.map(r => r.n), cards: [],
        summary: `Your life at the start of your turns ${run.map(r => r.turn).join(', ')}: ${run.map(r => r.life).join(' → ')}.`,
        facts: { from: a.life, to: b.life, turns: run.map(({ turn, life }) => ({ turn, life })) }, choice: null, reason: '', aftermath: null });
    }
  };
  for (const st of starts.slice(1)) {
    const dir = Math.sign(run.at(-1).life - run[0].life);
    const step = Math.sign(st.life - run.at(-1).life);
    if (run.length === 1 || dir === 0 || step === 0 || step === dir) run.push(st);
    else { close(); run = [run.at(-1), st]; }
  }
  close();
  return out;
}

// ---- Defense (moments version 2). A threat is followed while it builds, not only once it can kill him.

const creaturesOf = seat => (seat?.battlefield ?? []).filter(isCreature);
const powerOf = list => list.reduce((s, c) => s + num(c.power), 0);
/** Behind on board, by the knowledge library's own thresholds (knowledge-context.mjs situationTags): 4 power or 3 bodies. */
const behind = (mine, theirs) => powerOf(theirs) - powerOf(mine) >= 4 || theirs.length - mine.length >= 3;
const firstOfTurns = pos => {
  const out = [];
  for (const p of pos) if (p.active === 'Steve' && !out.some(o => o.turn === p.turn)) out.push(p);
  return out;
};


// ---- What he had and did (2026-12-22, Brad: "Include hand, available mana, legal opportunities, active plans and
// executed decisions. GPT correctly refused to speculate about alternatives without that information.")

const cardName = card => card?.name ?? null;
const cancelledName = i => /<font[^>]*>([^<]+)<\/font>/u.exec(String(i?.message ?? ''))?.[1] ?? null;

/** His side at one decision: the cards in hand (castable ones marked by the bridge's own playable flag) and untapped lands. */
function yoursAt(p) {
  const me = p?.board?.find(s => s.is_you);
  const hand = Array.isArray(me?.hand) ? me.hand : [];
  const lands = (me?.battlefield ?? []).filter(c => c.is_land || (c.card_types ?? []).includes('Land'));
  return {
    hand: hand.map(cardName).filter(Boolean),
    castable: hand.filter(c => c.playable).map(cardName).filter(Boolean),
    untapped_lands: lands.filter(c => !c.tapped).length,
    lands: lands.length,
  };
}

// The bridge's own words for a play. A commander in the command zone is offered as action "activate" with the ability
// "Cast Felothar the Steadfast": calling that "activated Felothar" made GPT judge his commander cast a low-impact
// activation (2026-12-22).
const playLabel = c => {
  const ability = (c.playable_abilities ?? []).find(a => typeof a === 'string' && a.trim());
  if (c.action === 'activate' && ability) return /^cast /iu.test(ability) ? `cast ${c.name} from the command zone` : `activate ${c.name}: ${ability}`;
  return `${c.action === 'land' ? 'play' : c.action ?? 'choose'} ${c.name}`;
};
const pastTense = label => label.replace(/^play /u, 'played ').replace(/^activate /u, 'activated ').replace(/^choose /u, 'chose ');

/** What he chose at one decision, in words: "played Command Tower", "cast Orzhov Signet", "passed". */
function chosenAt(row) {
  const args = row.attempts?.at(-1)?.move?.args ?? {};
  const id = args.choice ?? args.id ?? null;
  if (id == null || id === 'pass' || id === 'no' || id === false) return 'passed';
  const choice = (row.choices ?? []).find(c => c.id === id || String(c.index) === String(id));
  if (!choice?.name) return null;  // a payment or target step inside a cast, not a play of its own
  return `${pastTense(playLabel(choice))}`;
}

/** His active strategy, plans and tasks as of a turn, from the planner's ledger. */
function plansAt(plans, turn) {
  const row = [...(plans ?? [])].filter(r => num(r.turn) <= turn && r.ledger_after).at(-1);
  return (row?.ledger_after?.entries ?? []).filter(e => e.status === 'active' && ['strategy', 'plan', 'task', 'sequence'].includes(e.type ?? e.kind))
    .map(e => `${e.type ?? e.kind}: ${e.versions?.at(-1)?.text ?? ''}`).filter(line => !line.endsWith(': '));
}

/**
 * One of his turns: what he held and could do at its first main-phase decision, every play he was offered across his
 * own decisions that turn, what he did at each, casts the bridge cancelled, and his active plans.
 */
function turnRecord(pos, turn, { plans = [], interventions = [], seats = 1 } = {}) {
  const own = pos.filter(p => p.turn === turn && p.active === 'Steve' && p.row.decided_by === 'steve');
  const first = own.find(p => (p.row.choices ?? []).some(c => ['land', 'cast'].includes(c.action))) ?? own[0];
  const offered = [...new Set(own.flatMap(p => (p.row.choices ?? []).filter(c => ['land', 'cast', 'activate'].includes(c.action))
    .map(playLabel)))];
  const did = own.map(p => chosenAt(p.row)).filter(Boolean);
  const cancelled = (interventions ?? []).filter(i => /mana/iu.test(i.reason_code ?? '') && Math.ceil(num(i.turn) / seats) === turn)
    .map(cancelledName).filter(Boolean);
  return { ...(first ? yoursAt(first.board ? { board: first.board } : null) : {}), offered, did, ...(cancelled.length && { cancelled }), plans: plansAt(plans, turn) };
}

/** The table at the start of one of his turns, in a few words: his life and creatures, and each opponent's creatures. */
function tableAt(pos, turn) {
  const at = firstOfTurns(pos).find(p => p.turn === turn);
  if (!at) return null;
  const me = at.board.find(s => s.is_you);
  const mine = creaturesOf(me);
  const them = liveOpponents(at.board).map(s => `${s.name} ${creaturesOf(s).length} (power ${powerOf(creaturesOf(s))})`);
  return `life ${num(me?.life)}; your creatures ${mine.length} (power ${powerOf(mine)}); theirs: ${them.join(', ') || 'none'}`;
}

/**
 * Plans and the life trend carry the same turn records as a board gap (2026-12-22): without them Steve said he "would
 * repeat" passing to build mana, because nothing in the moment showed the board or his hand.
 */
function withTurns(m, pos, context) {
  const own = new Set(firstOfTurns(pos).map(p => p.turn));
  let turns = [];
  if (m.kind === 'plan_outcome' && m.facts?.set != null) {
    const last = m.facts.closed ?? Math.max(...own);
    turns = [...own].filter(t => t >= m.facts.set && t <= last);
  } else if (m.kind === 'life_trend') {
    turns = [...new Set(m.decisions.map(n => pos.find(p => p.n === n)?.turn).filter(t => own.has(t)))];
  } else return m;
  if (!turns.length) return m;
  return { ...m, facts: { ...m.facts, turns: turns.sort((a, b) => a - b).map(turn => ({ turn, table: tableAt(pos, turn), your_turn: turnRecord(pos, turn, context) })) } };
}

/**
 * At the start of each of his turns, his board against each opponent's. A run of his turns behind one opponent's board is
 * one moment, from the turn the gap opened, with the counts turn by turn and the life he had. Lethal is a fact on a row
 * ("their power reaches your life"), never the trigger.
 */
function boardGaps(pos, context = {}) {
  const starts = firstOfTurns(pos);
  const runs = new Map();
  const out = [];
  const close = name => {
    const rows = runs.get(name);
    runs.delete(name);
    if (!rows?.length) return;
    const line = key => rows.map(r => r[key]).join(' → ');
    out.push({ kind: 'board_gap', polarity: 'exposure', opponent: name, n: rows[0].n, turn: rows[0].turn, decisions: rows.map(r => r.n), cards: [],
      summary: `Board gap with ${name} from turn ${rows[0].turn}${rows.length > 1 ? ` to ${rows.at(-1).turn}` : ''}: their creatures ${line('their_creatures')} (power ${line('their_power')}); yours ${line('your_creatures')} (power ${line('your_power')}). Your life ${line('your_life')}.`,
      facts: { opponent: name, turns: rows.map(({ n, ...row }) => row) }, choice: null, reason: '', aftermath: null });
  };
  for (const at of starts) {
    const me = at.board.find(s => s.is_you);
    const mine = creaturesOf(me);
    const open = new Set();
    for (const opp of liveOpponents(at.board)) {
      const theirs = creaturesOf(opp);
      if (!behind(mine, theirs)) continue;
      open.add(opp.name);
      const rows = runs.get(opp.name) ?? [];
      rows.push({ n: at.n, turn: at.turn, your_life: num(me?.life), your_creatures: mine.length, your_power: powerOf(mine),
        their_creatures: theirs.length, their_power: powerOf(theirs), their_power_reaches_your_life: powerOf(theirs) >= num(me?.life),
        your_turn: turnRecord(pos, at.turn, context) });
      runs.set(opp.name, rows);
    }
    for (const name of [...runs.keys()]) if (!open.has(name)) close(name);
  }
  for (const name of [...runs.keys()]) close(name);
  return out;
}

/** Life lines from the event deltas: who was active, in which step, and each "Steve lost/gained N life". */
function lifeEvents(events) {
  const out = [];
  for (const e of events ?? []) {
    let active = null; let step = null;
    for (const line of String(e.history ?? '').split('\n')) {
      const turn = /^Turn \d+ \(([^)]+)\):/u.exec(line);
      if (turn) { active = turn[1]; continue; }
      const head = /^ {2}(\S[^:]*):$/u.exec(line);
      if (head) { step = head[1]; continue; }
      const life = /- Steve (lost|gained) (\d+) life/u.exec(line);
      if (life) out.push({ n: num(e.at_decision), active, step, delta: life[1] === 'lost' ? -num(life[2]) : num(life[2]) });
    }
  }
  return out;
}

/**
 * Each block he declared: the attackers in that combat, his life, the blockers he had, what blocked what, and the life he
 * lost in that combat's damage. Attackers are those the engine listed for the combat; it does not say whom each attacked.
 */
function blocks(pos, events, terminal) {
  const lines = lifeEvents(events);
  const out = [];
  for (const at of pos.filter(p => /Select blockers/iu.test(p.row.message ?? '') && p.row.decided_by === 'steve')) {
    const me = at.board.find(s => s.is_you);
    const attackers = (at.row.incoming_attackers ?? at.row.visible_state?.incoming_attackers ?? []).filter(isCreature);
    const options = (at.row.choices ?? []).filter(c => c.choice_type === 'blocker');
    const { args } = chosen(at.row);
    const nameOf = id => [...options, ...attackers, ...creaturesOf(me)].find(c => String(c.id) === String(id))?.name ?? id;
    const pairs = String(args.blockers ?? '').split(',').map(s => s.trim()).filter(Boolean)
      .map(pair => pair.split(':')).map(([b, a]) => `${nameOf(b)} → ${nameOf(a)}`);
    const next = pos.find(p => p.n > at.n && p.active !== at.active)?.n ?? Infinity;
    const lost = -lines.filter(l => l.n > at.n && l.n <= next && l.active === at.active && /combat damage/iu.test(l.step ?? '') && l.delta < 0)
      .reduce((s, l) => s + l.delta, 0);
    out.push({ kind: 'under_attack', polarity: 'exposure', opponent: at.active, n: at.n, turn: at.turn, decisions: [at.n], cards: options.map(c => c.name),
      summary: `Blocks on ${at.active}'s turn: ${attackers.length} attacker${attackers.length === 1 ? '' : 's'} in the combat (power ${powerOf(attackers)}), your life ${num(me?.life)}, ${options.length} possible blocker${options.length === 1 ? '' : 's'}. You declared ${pairs.length ? pairs.join(', ') : 'no blocks'}; you lost ${lost} life in that combat's damage.`,
      facts: { attacking_player: at.active, attackers: attackers.map(pt), your_life: num(me?.life), blockers_available: options.map(c => c.name), blocks: pairs, combat_life_lost: lost },
      ...choiceOf(at.row), aftermath: aftermath(pos, at, terminal) });
  }
  return out;
}

/**
 * Damage he took in each round (his turn to his next), apart from life he gained, by the seat whose turn it was. A round
 * is a moment when the damage taken reaches a quarter of his starting life (10 in Commander), whatever lifegain did.
 */
function roundDamage(pos, events) {
  const lines = lifeEvents(events);
  if (!lines.length) return [];
  const starts = firstOfTurns(pos);
  const startLife = num(starts[0]?.board.find(s => s.is_you)?.life) || 40;
  const out = [];
  starts.forEach((at, i) => {
    const until = starts[i + 1]?.n ?? Infinity;
    const round = lines.filter(l => l.n > at.n && l.n <= until);
    const taken = -round.filter(l => l.delta < 0).reduce((s, l) => s + l.delta, 0);
    if (taken < startLife / 4) return;
    const gained = round.filter(l => l.delta > 0).reduce((s, l) => s + l.delta, 0);
    const bySeat = {};
    for (const l of round.filter(x => x.delta < 0)) {
      const seat = bySeat[l.active ?? 'unknown'] ??= { combat: 0, other: 0 };
      seat[/combat damage/iu.test(l.step ?? '') ? 'combat' : 'other'] -= l.delta;
    }
    const top = Object.entries(bySeat).sort((a, b) => (b[1].combat + b[1].other) - (a[1].combat + a[1].other));
    out.push({ kind: 'damage_taken', polarity: 'exposure', opponent: top[0]?.[0] ?? null, n: at.n, turn: at.turn, decisions: [at.n], cards: [],
      summary: `Round from your turn ${at.turn}: you took ${taken} damage and gained ${gained} life (net ${gained - taken}). By whose turn it was: ${top.map(([name, d]) => `${name} ${d.combat} in combat${d.other ? `, ${d.other} other` : ''}`).join('; ')}.`,
      facts: { taken, gained, net: gained - taken, by_seat: bySeat, start_life: startLife }, choice: null, reason: '', aftermath: null });
  });
  return out;
}

/**
 * A permanent of his that stops creatures from attacking (Ensnaring Bridge and kin, 2026-12-22 from the Urza Tron grind):
 * for each opponent turn it was in play, his hand size, which of that opponent's creatures could attack under it and which
 * were held back, and the life he lost that turn. A hand-size rule is evaluated; any other "can't attack" text is quoted.
 * One moment per lock card, its turns in order. The payoff here is damage that never happened, which no life swing shows.
 */
function attackLocks(pos) {
  const HAND_RULE = /power greater than the number of cards in your hand can't attack/iu;
  const turns = [];
  for (const p of pos) {
    const last = turns.at(-1);
    if (last && last.turn === p.turn && last.active === p.active) continue;
    turns.push(p);
  }
  const byCard = new Map();
  turns.forEach((p, i) => {
    if (!p.active || p.active === 'Steve') return;
    const me = p.board.find(s => s.is_you);
    const opp = p.board.find(s => seatName(s) === p.active);
    if (!me || !opp) return;
    const next = turns.slice(i + 1).find(t => !(t.turn === p.turn && t.active === p.active));
    const lost = next ? num(me.life) - num(next.board.find(s => s.is_you)?.life) : null;
    for (const lock of (me.battlefield ?? []).filter(c => (c.rules ?? []).some(r => /can't attack/iu.test(r)))) {
      const text = lock.rules.find(r => /can't attack/iu.test(r));
      const creatures = (opp.battlefield ?? []).filter(isCreature);
      const hand = num(me.hand_size);
      const evaluated = HAND_RULE.test(text);
      const row = { turn: p.turn, n: p.n, opponent: p.active, hand: me.hand_size ?? null, life: num(me.life), lost,
        could_attack: evaluated ? creatures.filter(c => num(c.power) <= hand).map(pt) : creatures.map(pt),
        held_back: evaluated ? creatures.filter(c => num(c.power) > hand).map(pt) : [] };
      const entry = byCard.get(lock.name) ?? { lock, text, evaluated, rows: [] };
      entry.rows.push(row);
      byCard.set(lock.name, entry);
    }
  });
  return [...byCard.values()].map(({ lock, text, evaluated, rows }) => ({
    kind: 'attack_lock', polarity: 'payoff', n: rows[0].n, turn: rows[0].turn, decisions: rows.map(r => r.n), cards: [lock.name],
    summary: `${lock.name} ("${text}") was on your battlefield for ${rows.length} opponent turn${rows.length === 1 ? '' : 's'}. ${rows.map(r =>
      `Turn ${r.turn}: your hand ${r.hand ?? '?'}, life ${r.life}; ${evaluated ? `could attack: ${r.could_attack.join(', ') || 'none'}; held back: ${r.held_back.join(', ') || 'none'}` : `their creatures: ${r.could_attack.join(', ') || 'none'}`}; life lost that turn: ${r.lost ?? '?'}.`).join(' ')}`,
    facts: { card: lock.name, text, evaluated, turns: rows }, choice: null, reason: '', aftermath: null }));
}

/** Plan entries that closed (completed, achieved, failed, abandoned), with the decisions that said they served them. */
function planOutcomes(plans, decisions) {
  const ledger = plans.at(-1)?.ledger_after?.entries ?? [];
  // A plan completed within a turn of being set (cast a Signet, cast the commander) is routine; one that took two or more
  // turns is the story, and so is any plan that failed or was dropped after its first turn.
  const span = e => (e.closed_turn != null && e.established_turn != null ? e.closed_turn - e.established_turn : 0);
  return ledger.filter(e => ['completed', 'achieved', 'failed', 'abandoned', 'invalidated'].includes(e.status) && e.type !== 'goal'
    && (['completed', 'achieved'].includes(e.status) ? span(e) >= 2 : span(e) >= 1)).map(e => {
    const served = decisions.filter(d => d.serves === e.id).map(d => d.n);
    const text = e.versions?.at(-1)?.text ?? '';
    return { kind: 'plan_outcome', polarity: ['completed', 'achieved'].includes(e.status) ? 'payoff' : 'swing', n: served[0] ?? null,
      turn: e.established_turn, decisions: served, cards: (e.versions?.at(-1)?.cards ?? []).map(c => c.name), plan: e.id,
      summary: `${e.type} ${e.id} "${text}" was set on turn ${e.established_turn ?? '?'} and marked ${e.status} on turn ${e.closed_turn ?? '?'}; ${served.length} decision${served.length === 1 ? '' : 's'} named it as served.`,
      facts: { id: e.id, type: e.type, text, status: e.status, set: e.established_turn, closed: e.closed_turn, versions: (e.versions ?? []).map(v => v.text) },
      choice: null, reason: e.versions?.at(-1)?.why ?? '', aftermath: null };
  }).filter(m => m.decisions.length || m.facts.status !== 'completed');
}

function choiceOf(row) {
  const { args, why } = chosen(row);
  const name = id => row.choices?.find(c => String(c.id ?? c.index) === String(id))?.name ?? id;
  const choice = passed(row) ? 'passed' : args.attackers ? (args.attackers === 'all' ? 'attacked with everything' : `attacked with ${String(args.attackers).split(',').map(s => name(s.trim())).join(', ')}`)
    : args.choice !== undefined ? `chose ${name(args.choice)}` : args.amount !== undefined ? `chose ${args.amount}` : 'answered';
  return { choice, reason: why };
}

// ---- Harness marks.

const GAPS = [
  { gap: 'command_zone_question', before: 75, test: row => /to the command zone or leave it/iu.test(row.message ?? '') },
  { gap: 'keep_total_power_pick', before: 75, test: row => /total power \d+ or less/iu.test(row.message ?? '') },
  { gap: 'choose_number_sweep', before: 75, test: row => /^Choose a number .*\(source:/iu.test(row.message ?? '') },
];

/** Marks on each moment: a known harness gap at one of its decisions, a failed payment that turn, or a game that failed. */
function marks({ meta, result, decisions, interventions }) {
  const env = num(meta?.env_version);
  const gapAt = new Map();
  for (const row of decisions) for (const g of GAPS) if (env < g.before && g.test(row)) gapAt.set(row.n, g.gap);
  // The bridge counts XMage turns (every seat's turn); decisions count rounds. Round = ceil(turn / seats).
  const seats = decisions.find(row => row.visible_state?.board?.length)?.visible_state.board.length || 1;
  const paymentTurns = new Set((interventions ?? []).filter(i => /mana/iu.test(i.reason_code ?? '')).map(i => Math.ceil(num(i.turn) / seats)));
  // A loss normally ends "player_dead". It is a harness failure when the winner is unknown, or when he "died" with life above 0
  // and the bridge's ending shows no loss (2026-12-22 02-04-10: an hour of XMage silence, then dead at 34 life).
  const finalLife = (result?.terminal?.final_life?.life ?? result?.terminal?.last_observed_life ?? []).find(s => s.seat === 'Steve')?.life;
  const failed = !['steve', 'opponent'].includes(result?.winner)
    || (result?.winner === 'opponent' && num(finalLife) > 0 && !(result?.terminal?.ending?.events ?? []).some(e => /^Steve (has )?lost the game/u.test(e)));
  const lastN = decisions.at(-1)?.n ?? null;
  return { gapAt, paymentTurns, game: failed ? { reason: `${result?.end_reason ?? 'unknown end'}, winner ${result?.winner ?? 'unknown'}`, at: lastN } : null };
}

function markMoment(m, mk) {
  const flags = [];
  for (const n of m.decisions) if (mk.gapAt.has(n)) flags.push({ kind: 'harness_gap', gap: mk.gapAt.get(n), n });
  // A cancelled cast is a note, not a reason to skip the moment (2026-12-22): moments v3 state which casts the bridge
  // cancelled, so a reflection can set them apart from his own choices. Six of eleven moments in the Felothar pod game,
  // his plans and his turn-7 blocks among them, were never reflected on because one cast that round failed.
  if (mk.paymentTurns.has(m.turn)) flags.push({ kind: 'harness_gap', gap: 'payment_failed_this_turn', turn: m.turn, note: true });
  if (mk.game) flags.push({ kind: 'game_failure', reason: mk.game.reason, at: mk.game.at, outcome_excluded: true });
  return { ...m, flags, needs_review: flags.some(f => !f.note) };
}

// ---- Episodes: moments sharing one of his cards or a plan, across two or more turns.

function episodes(moments, ownCards) {
  const groups = new Map();
  for (const m of moments) {
    // A moment belongs to a card's episode when it involves the card, or its plan text names it. Attackers in an attack
    // moment don't count: the commander attacks in most of them, and that ties unrelated moments together (2026-12-22).
    if (['offensive_window', 'exposure', 'board_gap', 'under_attack', 'damage_taken'].includes(m.kind)) {
      if (m.opponent && m.kind !== 'offensive_window' && m.kind !== 'exposure') { const g = groups.get(`seat:${m.opponent}`) ?? []; g.push(m); groups.set(`seat:${m.opponent}`, g); }
      if (m.plan) { const g = groups.get(`plan:${m.plan}`) ?? []; g.push(m); groups.set(`plan:${m.plan}`, g); } continue; }
    const named = [...ownCards].filter(name => m.summary.includes(name));
    for (const card of new Set([...(m.cards ?? []), ...named])) { const g = groups.get(`card:${card}`) ?? []; g.push(m); groups.set(`card:${card}`, g); }
    if (m.plan) { const g = groups.get(`plan:${m.plan}`) ?? []; g.push(m); groups.set(`plan:${m.plan}`, g); }
  }
  const out = [];
  for (const [key, list] of groups) {
    const turns = [...new Set(list.map(m => m.turn).filter(t => t != null))].sort((a, b) => a - b);
    if (list.length < 2 || turns.length < 2) continue;
    const decisions = [...new Set(list.flatMap(m => m.decisions))].sort((a, b) => a - b);
    const [kind, seatOrName] = key.split(/:(.*)/su);
    const name = kind === 'seat' ? `${seatOrName}'s side of the table` : seatOrName;
    out.push({ id: `e${out.length + 1}`, by: kind, name, turns, moments: list.map(m => m.id), decisions,
      summary: `${name}: ${list.length} moments over turns ${turns.join(', ')} (${[...new Set(list.map(m => m.kind))].join(', ')}).` });
  }
  const merged = new Map();
  for (const e of out) {
    const key = e.moments.join(',');
    const twin = merged.get(key);
    if (twin) { twin.name = `${twin.name} + ${e.name}`; twin.summary = twin.summary.replace(/^[^:]+:/u, `${twin.name}:`); } else merged.set(key, e);
  }
  return [...merged.values()].sort((a, b) => b.moments.length - a.moments.length).map((e, i) => ({ ...e, id: `e${i + 1}` }));
}

/** Moments and episodes from one game's records. Pure: give it the parsed files. */
export function momentsFromRecords({ meta = {}, result = {}, decisions = [], plans = [], interventions = [], events = [] } = {}) {
  const pos = positions(decisions);
  const terminal = result?.terminal;
  const turnContext = { plans, interventions, seats: decisions.find(row => row.visible_state?.board?.length)?.visible_state.board.length || 1 };
  const found = [
    ...offenseWindows(pos, terminal), ...exposures(pos, terminal), ...quietTurns(pos, terminal), ...spellEffects(pos, terminal),
    ...engines(pos), ...attackLocks(pos), ...restraint(pos, terminal), ...lifeSwings(pos), ...planOutcomes(plans, decisions),
    ...boardGaps(pos, turnContext),
    ...blocks(pos, events, terminal), ...roundDamage(pos, events),
  ].map(m => withTurns(m, pos, turnContext)).map(m => (['under_attack', 'damage_taken'].includes(m.kind) && m.n != null
    ? { ...m, facts: { ...m.facts, yours: yoursAt(pos.find(p => p.n === m.n)) } } : m))
   .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || (a.n ?? 0) - (b.n ?? 0));
  const mk = marks({ meta, result, decisions, interventions });
  const moments = found.map((m, i) => markMoment({ id: `m${i + 1}`, ...m }, mk));
  const ownCards = new Set(pos.flatMap(p => (p.board.find(s => s.is_you)?.battlefield ?? []).filter(c => !c.is_land && !(c.card_types ?? []).includes('Land')).map(c => c.name)));
  return {
    game: meta.id ?? null, env_version: meta.env_version ?? null, version: MOMENTS_VERSION,
    game_failure: mk.game,
    outcome: mk.game ? null : result?.winner ?? null,
    moments, episodes: episodes(moments, ownCards),
  };
}

/** Moments for a game folder. Reads only. */
export function gameMoments(dir) {
  return momentsFromRecords({
    meta: readJson(path.join(dir, 'meta.json'), {}),
    result: readJson(path.join(dir, 'result.json'), {}),
    decisions: readLines(path.join(dir, 'decisions.jsonl')),
    plans: readLines(path.join(dir, 'plans.jsonl')),
    interventions: readJson(path.join(dir, 'bridge-interventions.json'), {}).interventions ?? [],
    events: readLines(path.join(dir, 'events.jsonl')),
  });
}
