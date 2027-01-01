/**
 * A table of two to four equal chairs (2026-12-30, stage 2 of four open chairs).
 *
 * No chair is Steve's. Each player has a bridge that holds only their hand, a brain, a plan, a record and a private key,
 * and runs the same loop a duel does (play.mjs). XMage's own AI can fill any chair that is left. The duels, matches and
 * batches in runtime.mjs and commander-runs.mjs don't come through here.
 *
 * What the seats share is only this file's watch over them. A seat whose brain or loop fails gets two more tries. After that,
 * or when a question goes unanswered too long, it concedes and the others play on. A game that lost a seat that way keeps
 * its winner and is marked `counts: false`.
 */
import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createBridge } from './bridge.mjs';
import { bridgeLogFile, readBridgeEnding } from './bridge-ending.mjs';
import { buildMatchup } from './archetypes.mjs';
import { ENV_VERSION, parseReply, renderDecision } from './decide.mjs';
import { seatTable as openSeats } from './launch.mjs';
import { classifyFailure } from './pair.mjs';
import { createHumanSeat, PHASES } from './human-seat.mjs';
import { finishTotals, playGame as defaultPlay } from './play.mjs';
import { renderLedger } from './plans.mjs';
import { createGameRecord, gamesDir } from './record.mjs';
import { rulesBlock } from './rules.mjs';
import { AGENT_QUIET_MS } from './seat-match.mjs';
import { addLine, spoken } from './seat-talk.mjs';
import { createPublicLog, createTableEvents, publicBoard, publicStack } from './table-events.mjs';
import { BEEF_OFFER, createBeefLedger } from './beef-ledger.mjs';
import { createPacts, PACT_OFFER } from './table-pacts.mjs';
import { ASIDES_A_TURN, asidePrompt, named, saidIn, talkBlock, weave } from './table-voice.mjs';
import { tacticalMode } from './tactical-sequence.mjs';
import { COMMANDER_POD_GAME, FORMAT_SPECS } from './workshop.mjs';

export const tablesDir = () => path.join(path.dirname(gamesDir()), 'tables');
export const TRIES = 3;
const ENDS = new Set(['game_over', 'player_dead']);
const wait = ms => new Promise(r => setTimeout(r, ms));
const save = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/**
 * A bridge leaves about a second after its game ends, so the next call finds it shut down or gone. If its log says the game
 * was over, that is the end of the game; anything else is a real failure.
 */
export function endingBridge(bridge, { over }) {
  const read = async error => {
    if (/processor is shut down/iu.test(error.message) || await over().catch(() => false)) return { game_over: true, ended_by: 'bridge_closed' };
    throw error;
  };
  return { ...bridge, call: (...a) => bridge.call(...a).catch(read), ...(bridge.readChoice && { readChoice: (...a) => bridge.readChoice(...a).catch(read) }) };
}

/**
 * An agent playing direct, or a person: no prompts, no planner. The seat's own view goes out and its moves come back, the
 * way the chair across from Steve works in a duel. Resolves in the shape play.mjs returns, where "steve" is this seat.
 */
export async function playDirect({ bridge, name, record, control, number, onSeat = () => {}, prefs = { every: false, stops: [] }, readEnding = async () => null }) {
  let last = null, moves = 0;
  const own = { ...bridge, call: async (...a) => { const r = await bridge.call(...a); if (r?.game_over || r?.player_dead) last = r; return r; } };
  const seat = createHumanSeat({ bridge: own, name, number, prefs, onLog: text => control.onEvent('speech-history', { text }), onChange: () => control.onEvent('direct', seat.view()),
    onMove: row => { moves++; fs.appendFileSync(path.join(record.folder, 'moves.jsonl'), `${JSON.stringify(row)}\n`); } });
  onSeat(seat);
  await seat.run();
  const saw = Boolean(seat.view().board);
  const endReason = control.shouldStop() ? 'stopped' : last?.player_dead && !last.game_over ? 'player_dead' : 'game_over';
  const said = endReason === 'game_over' ? (await readEnding())?.events ?? [] : [];
  const won = said.some(e => e.replace(/\.$/u, '').endsWith(`${name} has won the game`)), lost = endReason === 'player_dead' || said.some(e => e.includes(`${name} has lost the game`));
  return { endReason, winner: won ? 'steve' : lost ? 'opponent' : 'unknown', events: moves || (saw ? 1 : 0), ledger: null, totals: { moves, think_ms: [], outcomes: {} } };
}

/** Who finished where. `outs` lists the players in the order they left; the winner is first. The game
 * ends on the last player's death, which nobody may be left to see, so one player missing beside a winner came second. */
export function standings({ names, winner = null, outs = [] }) {
  const gone = [...new Set(outs)].filter(n => names.includes(n) && n !== winner);
  const place = new Map(gone.map((n, i) => [n, names.length - i]));
  const missing = names.filter(n => n !== winner && !place.has(n));
  if (winner) place.set(winner, 1);
  if (winner && missing.length === 1) place.set(missing[0], 2);
  return names.map(name => ({ name, place: place.get(name) ?? null }));
}

/** The dealer's name when they talk without a chair. */
export const DM = 'Brad';

const labelOf = (n, format) => `${{ 2: 'a duel', 3: 'a three-player game', 4: 'a pod' }[n] ?? 'a game'} of ${format === 'modern' ? 'Modern' : 'Commander'}`;

export function createTables({
  dir = null, openTable = openSeats, play = defaultPlay, bridgeFactory = (url, opts) => createBridge({ url, ...opts }), log = () => {},
  onUpdate = () => {}, busyElsewhere = () => null,
  memories = null, episodes = null, quietMs = AGENT_QUIET_MS, stallMs = 20 * 60 * 1000, retryMs = 5000, tickMs = 5000, asideMs = 60 * 1000, readEnding = readBridgeEnding,
} = {}) {
  let table = null, questions = Date.now();   // question numbers never repeat, so a late answer can't reach another game
  const changed = () => { try { onUpdate(view(null)); } catch { /* a viewer never stops a game */ } };

  function seatOf(t, key) {
    if (key == null || key === '') return null;
    if (key === t.operatorKey) return 'operator';
    const seat = t.seats.find(s => s.key === key);
    if (!seat) throw new Error('That key doesn’t open a seat at this table.');
    return seat.name;
  }

  /** When this seat's open question was asked, or null. */
  const openSince = s => s.askedAt ?? s.direct?.askedAt() ?? null;
  /** An agent has longer to sit down than to answer: somebody has to paste its invite first. */
  const limitFor = s => s.chair.person ? Infinity : s.chair.agent && !s.met ? quietMs * 3 : quietMs;   // nobody times a person

  const roundNow = t => t.seats.filter(s => s.state).sort((a, b) => b.seenAt - a.seenAt)[0]?.state ?? null;
  const stillIn = t => t.chairs.map(c => c.name).filter(n => !t.outs.includes(n));
  const turnKey = t => { const at = roundNow(t); return `${at?.turn ?? 0}/${at?.active_player ?? ''}`; };
  /** A seat whose brain this server calls, so somebody has to ask it whether it wants to talk. */
  const voiced = (t, s) => t.setup.talk && !s.chair.agent && !s.chair.person && !s.givenUp;   // a brain that failed isn't called again

  /**
   * One player says something. `intent` is what they meant by it, and nobody else is ever shown that. A model that is spoken
   * to by name is owed a chance to answer, unless the line itself came from such a chance: two models would never stop.
   */
  function say(t, s, { text, intent = null, aside = false }) {
    if (!t.setup.talk) throw new Error('Table talk is off at this table.');
    const meant = intent == null || !String(intent).trim() ? null : spoken(intent);
    const line = addLine(t.talk, { seat: s.name, name: s.name, text, game: t.id, round: roundNow(t)?.turn ?? null });
    if (s.dm) line.dm = true;
    t.events.emit('talk', { line: line.n, player: s.name, text: line.text, round: line.round, ...(s.dm && { dm: true }) }, { audience: 'public' });
    if (meant) { s.intents.push({ n: line.n, text: meant }); t.events.emit('intent', { line: line.n, text: meant }, { audience: 'private', to: s.name }); }
    if (!aside) for (const name of named(line.text, t.seats.filter(o => o !== s && voiced(t, o)).map(o => o.name))) t.seats.find(o => o.name === name).owed ??= s.dm ? 'dm' : 'named';
    void t.social?.notice({ who: s.name, text: line.text, turn: turnKey(t) });
    changed();
    speakUp(t);
    return line;
  }
  /** A model's own words. A retry of the same answer doesn't say them twice, and trouble here never reaches the game. */
  function heardFrom(t, s, content, aside = false) {
    try {
      const said = saidIn(parseReply(content).reply);
      if (said && t.talk.findLast(l => l.seat === s.name)?.text !== said.text) say(t, s, { ...said, aside });
    } catch (e) { log(`${s.name}'s words were lost: ${e.message}`); }
  }
  /** What a model wrote in its Beef Ledger beside an answer. Like its words, trouble here never reaches the game. */
  function beefFrom(t, s, content) {
    if (!t.beef) return;
    try { const { beef } = parseReply(content).reply ?? {}; if (beef && typeof beef === 'object') t.beef.write(s.name, beef, { round: roundNow(t)?.turn ?? null }); } catch (e) { log(`${s.name}'s Beef Ledger: ${e.message}`); }
  }
  /** A deal a model offered or shook on beside an answer. One that isn't allowed is told with its next question. */
  function pactFrom(t, s, content, aside = false) {
    if (!t.pacts) return;
    try { const { deal } = parseReply(content).reply ?? {}; if (deal && typeof deal === 'object' && (deal.with ?? deal.player)) { s.aside = aside; t.pacts.tried(s.name, deal); } } catch (e) { log(`${s.name}'s deal: ${e.message}`); } finally { s.aside = false; }
  }
  /** Gives everybody who is owed a word their chance, once they aren't busy with a question of their own. */
  function speakUp(t) {
    for (const s of t.seats) if (s.owed && !s.speaking && !openSince(s) && voiced(t, s) && (t.busy || s.owed === 'over')) s.speaking = aside(t, s).finally(() => { s.speaking = null; });
  }
  async function aside(t, s) {
    const why = s.owed, key = turnKey(t), at = roundNow(t);
    s.owed = null;
    if (s.asides?.key !== key) s.asides = { key, n: 0 };
    if (why === 'named' && s.asides.n >= ASIDES_A_TURN) return;
    if (why !== 'dm') s.asides.n++;   // somebody typed it, so it can't run away
    const upTo = t.talk.length;
    let timer;
    try {
      const messages = asidePrompt({ name: s.name, why, board: view(null).table?.id === t.id ? view(null).table.board : [], turn: at?.turn, active: at?.active_player, result: t.result, block: [t.social?.recall(s.name), t.beef?.block(s.name), why !== 'over' && t.pacts?.block(s.name), talkBlock(t.talk, s.name, { ...s, refs: Boolean(t.beef) }), t.beef && why !== 'over' && BEEF_OFFER, t.pacts && why === 'named' && stillIn(t).length > 2 && PACT_OFFER].filter(Boolean).join('\n\n') });
      const res = await Promise.race([s.chair.pilot.call({ messages, temperature: t.setup.temperature }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), asideMs); })]);
      s.heard = Math.max(s.heard, upTo);
      t.events.emit('aside', { seat: s.name, why, usage: res?.usage ?? null });
      beefFrom(t, s, res?.content ?? '');
      heardFrom(t, s, res?.content ?? '', true);
      if (why === 'named') pactFrom(t, s, res?.content ?? '', true);
    } catch (e) { t.events.emit('aside', { seat: s.name, why, error: e.message }); } finally { clearTimeout(timer); }
  }

  /** What one viewer may see: anybody without a key, one player with theirs, or the operator. */
  function view(key = null, { since = 0 } = {}) {
    if (!table) return { active: false, table: null };
    const t = table, who = seatOf(t, key), names = t.chairs.map(c => c.name);
    const watching = t.seats.filter(s => s.board).map(s => ({ name: s.name, at: s.seenAt, board: s.board, out: t.outs.includes(s.name) }));
    const newest = t.seats.filter(s => s.board).sort((a, b) => b.seenAt - a.seenAt)[0];
    const priv = s => ({ name: s.name, talk_heard: s.heard, intents: s.intents, ...(t.beef && { beef: t.beef.rows(s.name) }), hand: s.board?.find(p => p.is_you)?.hand ?? [], plan: s.ledger ? renderLedger(s.ledger) : '',
      asked: s.pending ? renderDecision(s.pending) : null, last: s.last, thinking: Boolean(openSince(s)), ...(s.direct && { seat: s.direct.view() }), ...(s.chair.person && { prefs: s.prefs }), ...(s.chair.pilot.mailbox && s.chair.harness === 'reasoning' && { ask: s.chair.pilot.mailbox.pending() }) });
    return {
      active: t.busy, as: who,
      table: { id: t.id, started_at: t.startedAt, status: t.status, starting: t.starting, format: t.format, error: t.error, result: t.result, turn: newest?.state?.turn ?? null, phase: newest?.state?.phase ?? null,
        step: newest?.state?.step ?? null, active_player: newest?.state?.active_player ?? null, board: publicBoard(watching, names),
        stack: publicStack(newest?.state?.stack), combat: newest?.state?.combat ?? [],
        beef: Boolean(t.beef), deals: t.pacts?.list() ?? null,
        talk: t.setup.talk ? t.talk.slice(-80).map(({ n, name, round, text, dm }) => ({ n, name, round, text, ...(dm && { dm }) })) : null, dm: t.dm?.name ?? null,
        chairs: t.chairs.map(c => { const s = t.seats.find(x => x.name === c.name); return { name: c.name, plays: c.plays, deck: c.deck.name, commander: c.deck.draft?.commander ?? null, bot: Boolean(c.bot), ...(c.person && { person: true }), ...(c.agent && { agent: true, seated: Boolean(s?.met) }), status: s?.status ?? (t.result?.winner === c.name ? 'won' : t.outs.includes(c.name) ? 'out' : t.status) }; }) },
      events: t.events.since(who, since),
      ...(who && who !== 'operator' && { you: priv(t.seats.find(s => s.name === who)) }),
      ...(who === 'operator' && { seats: t.seats.map(s => ({ ...priv(s), status: s.status, tries: s.tries, incidents: s.incidents, totals: s.totals, record: s.record?.folder ?? null })) }),
    };
  }

  /** One seat's whole game, tries and all. Never throws: a seat's trouble is its own. */
  async function runSeat(t, s, url) {
    const others = t.chairs.filter(c => c.name !== s.name), began = Date.now();
    const logFile = bridgeLogFile(new URL(url).port);
    // A seat waits for everybody else's turn, so its call may be open far longer than a duel's half hour.
    const raw = bridgeFactory(url, { timeoutMs: 12 * 60 * 60 * 1000 });
    const bridge = endingBridge(raw, { over: async () => Boolean((await readEnding(logFile, { since: began }))?.game_over) });
    s.concede = () => raw.call('concede', {}, { timeout: 10000 }).then(() => true, () => false);
    const matchup = buildMatchup({ format: t.format, deck: s.chair.deck, opponent: others[0].deck, pod: others.length > 1 ? others.map(o => ({ player: o.name, deck: o.deck })) : null });
    const pilot = s.chair.pilot;
    const prompts = t.setup.pinnedPrompts && { ...t.setup.pinnedPrompts, system: t.setup.pinnedPrompts.system.replaceAll(/\bSteve\b/gu, s.name) };
    // The clock runs on this seat's own question, and giving up on it answers the call so the loop can end.
    const callModel = async args => {
      s.askedAt = Date.now(); changed();
      let let_go;
      const gone = new Promise((_, reject) => { let_go = reject; });
      gone.catch(() => {});
      s.drop = reason => let_go(new Error(reason));
      // The prompt library is written to Steve. Each player is told their own name; an opponent called Steve keeps theirs.
      const messages = (args.messages ?? []).map(m => typeof m.content === 'string' ? { ...m, content: m.content.replaceAll('You are Steve', `You are ${s.name}`) } : m);
      // Talk is read with every question. The offer to speak comes when there is something new to answer or a new turn, not every time.
      const again = messages.some(m => m.role === 'assistant'), planning = args.phase === 'planning', key = turnKey(t);
      if (t.setup.talk && !again) {
        s.talking = { block: talkBlock(t.talk, s.name, { ...s, refs: Boolean(t.beef) }), offer: !planning && (s.offered !== key || t.talk.some(l => l.seat !== s.name && l.n > s.heard)) };
        if (!planning) { s.heard = t.talk.length; s.owed = null; if (s.talking.offer) s.offered = key; }
      }
      // The Beef Ledger is read with every question, like the table read. It is offered when planning, and whenever talking is.
      // It is offered as well when the game did something to the two of them that the entry doesn't know of yet.
      if (t.beef && !again) { const due = t.beef.due(s.name)?.key ?? null; s.beefing = { block: t.beef.block(s.name), offer: planning || (t.setup.talk ? s.talking?.offer : s.beefKey !== key) || Boolean(due && due !== s.due) }; s.due = due; }
      if (!planning) s.beefKey = key;
      const offer = t.setup.talk && s.talking?.offer, more = [s.beefing?.offer && BEEF_OFFER, offer && t.pacts && stillIn(t).length > 2 && PACT_OFFER].filter(Boolean).join('\n\n');
      const block = [t.social?.recall(s.name), s.beefing?.block, t.pacts?.block(s.name), t.setup.talk && s.talking?.block].filter(Boolean).join('\n\n');
      const call = Promise.resolve().then(() => pilot.call({ ...args, messages: weave(messages, { block, offer, more }) }));
      call.catch(() => {});
      try {
        const res = await Promise.race([call, gone]);
        beefFrom(t, s, res?.content ?? '');
        // Nobody is offered a word while planning. One that is said anyway is still heard (ClaudeCode's was lost, 2026-12-31).
        if (t.setup.talk) { heardFrom(t, s, res?.content ?? ''); pactFrom(t, s, res?.content ?? ''); }
        return res;
      } finally { s.askedAt = null; s.drop = null; t.activeAt = Date.now(); }
    };
    const control = {
      shouldStop: () => t.stopping || s.givenUp || s.conceded,
      onEvent(type, data) {
        if (type === 'observation') { const o = data.observation; Object.assign(s, { board: o.board, seenAt: Date.now(), ledger: data.ledger, state: { turn: o.turn, phase: o.phase, step: o.step, active_player: o.active_player, stack: o.stack, combat: o.combat } }); }
        if (type === 'pending') { s.pending = data.p; s.ledger = data.ledger; }
        if (type === 'decision') {
          const { row } = data;
          Object.assign(s, { totals: data.totals, ledger: data.ledger, pending: null });
          t.activeAt = Date.now();
          const reply = row.attempts?.findLast(a => a.parsed)?.parsed;
          s.last = { n: row.n, turn: row.turn, asked: row.message, outcome: row.outcome, why: reply?.why ?? null, by: row.decided_by === 'steve' ? s.name : row.decided_by };   // the loop calls its own seat "steve"
          t.events.emit('decision', s.last, { audience: 'private', to: s.name });
        }
        if (type === 'plan') { s.ledger = data.ledger; t.events.emit('plan', { decision: data.row?.n ?? null, think: data.row?.parsed?.think ?? data.row?.think ?? null }, { audience: 'private', to: s.name }); }
        if (type === 'elimination') left(t, data.player);
        if (type === 'speech-history') t.publicLog.hear(s.name, data.text);
        // An agent playing direct has no ledger or observations: its seat's own view is all there is.
        if (type === 'direct') {
          if (data.board) Object.assign(s, { board: data.board, seenAt: Date.now(), state: { turn: data.turn, phase: data.phase, step: data.step, active_player: data.active, stack: data.stack, combat: data.combat } });
          for (const p of data.board ?? []) if ((p.has_left || p.has_lost) && p.name !== s.name) left(t, p.name);
        }
        changed();
      },
    };
    for (s.tries = 1; ; s.tries++) {
      s.record = createGameRecord({ env_version: ENV_VERSION, scheduler: 'shadow', mode: 'knowledge', run_mode: 'benchmark', table: { id: t.id, seat: s.name, chairs: t.chairs.map(c => c.name), try: s.tries, ...(s.tries > 1 && { continues: s.first }) },
        player: s.name, opponent: 'table', deck: s.chair.deck.name, opponent_deck: others.map(o => o.deck.name).join(', '), provider: pilot.provider, model: pilot.model, inference_endpoint: pilot.endpoint ?? null,
        max_tokens: pilot.maxTokens, thinking: pilot.thinking ?? false, temperature: t.setup.temperature,
        matchup, ...(t.social?.recall(s.name) && { social_memory: t.social.recall(s.name) }), sequences: t.setup.sequences, policy_mode: 'filtered', bridge: url, ...t.bridge,
        ...(prompts && { system_prompt_sha: createHash('sha256').update(prompts.system).digest('hex').slice(0, 12) }) }, { dir: path.join(t.folder, 'seats', s.name) });
      s.first ??= s.record.id;
      let res = null, error = null;
      try {
        res = s.chair.harness === 'direct' ? await playDirect({ bridge, name: s.name, record: s.record, control, prefs: s.prefs, number: () => ++questions, readEnding: () => readEnding(logFile, { since: began }),
          onSeat: seat => { s.direct = seat; s.drop = () => seat.finish(); } }) : await play({
          bridge, callModel, record: s.record, mode: 'knowledge', temperature: t.setup.temperature, maxTokens: pilot.maxTokens, log: m => log(`${s.name}: ${m}`), control, seatName: s.name,
          captureVisibleState: true, commander: true, format: t.format, sideboard: s.chair.deck.draft?.sideboard ?? [], deckList: s.chair.deck.draft ?? null, matchup, deckIntel: false,
          opponentCards: others.flatMap(o => [...(o.deck.draft?.cards ?? []), ...(o.deck.draft?.commander ? [{ name: o.deck.draft.commander, count: 1 }] : [])]),
          promptMode: t.setup.promptMode, retrievalMode: t.setup.retrievalMode, policyMode: 'filtered', context: t.setup.recallConfig?.context ?? null, scheduler: 'shadow',
          sequences: t.setup.sequences, pinnedPrompts: prompts, tactical: tacticalMode(t.setup.tactical), deckId: s.chair.deck.deckId ?? s.chair.deck.id ?? null, deckRevision: s.chair.deck.version ?? null,
          rules: t.setup.rulesData ? (p, options) => rulesBlock(t.setup.rulesData, p, options) : null,
          readEnding: since => readEnding(logFile, { since }),
        });
      } catch (e) { error = e; }
      // A game that is over before XMage recorded anything is an older bridge answering, never a result.
      if (res && !res.events && res.endReason === 'game_over') error = new Error(`${s.name}'s bridge answered for a game that was already over.`);
      const kind = classifyFailure({ error, endReason: error ? null : res?.endReason });
      if (!kind || s.givenUp || s.conceded || t.stopping) return finishSeat(t, s, { res, error, kind: s.givenUp ? s.incidents.at(-1)?.kind : kind });
      const reason = error?.message ?? res.modelError ?? `it ended with ${res.endReason}`;
      save(path.join(s.record.folder, 'failed.json'), { failed_at: new Date().toISOString(), error: reason, kind, try: s.tries });
      // A bridge that is gone can't be tried again. Anything else can.
      const there = kind !== 'bridge' || await raw.call('get_action_choices', {}, { timeout: 5000 }).then(() => true, () => false);
      if (there && s.tries < TRIES) {
        t.events.emit('retry', { seat: s.name, kind, reason, next: s.tries + 1 });
        t.publicLog.restart(s.name);
        changed();
        await wait(retryMs);
        if (!t.stopping && !s.givenUp) continue;
      }
      if (!s.givenUp && !t.stopping) await giveUp(t, s, kind, reason);
      return finishSeat(t, s, { res, error, kind });
    }
  }

  /** The seat can't go on: it concedes, the others play on, and the game is marked. */
  async function giveUp(t, s, kind, reason) {
    if (s.givenUp || s.done || s.conceded) return;
    s.givenUp = true;
    const incident = { seat: s.name, kind, reason, at: new Date().toISOString() };
    s.incidents.push(incident);
    t.incidents.push(incident);
    t.events.emit('incident', incident);
    t.events.emit('left', { player: s.name, text: `${s.name} can’t go on and leaves the game.` }, { audience: 'public' });
    log(`${s.name} is out: ${kind}, ${reason}`);
    incident.conceded = await s.concede();
    s.drop?.(`${s.name} left the game.`);
    left(t, s.name);
    changed();
  }
  function left(t, name) {
    if (t.outs.includes(name) || !t.chairs.some(c => c.name === name)) return;
    t.outs.push(name);
    t.beef?.left(name);
    t.events.emit('out', { player: name, text: `${name} is out of the game.` }, { audience: 'public' });
    const s = t.seats.find(x => x.name === name);
    if (s && voiced(t, s)) { s.owed = 'out'; speakUp(t); }
  }

  function finishSeat(t, s, { res, error, kind }) {
    s.done = true;
    s.pending = null;
    t.publicLog.left(s.name);
    if (s.direct) s.board = s.direct.view().board ?? s.board;
    s.chair.pilot.mailbox?.cancel(`${s.name}’s game is over.`);
    if (res?.endReason === 'player_dead' || res?.winner === 'opponent' && !t.stopping) left(t, s.name);
    s.status = s.givenUp ? 'gave up' : t.stopping ? 'stopped' : res?.winner === 'steve' ? 'won' : t.outs.includes(s.name) ? 'out' : 'finished';
    s.won = !t.stopping && !s.givenUp && !kind && res?.winner === 'steve';   // the loop calls its own seat "steve"
    s.res = res;
    s.error = error?.message ?? null;
    s.totals = res?.totals ?? s.totals;
    s.ledger = res?.ledger ?? s.ledger;
    changed();
  }

  async function run(t) {
    let opened = null;
    const watch = setInterval(() => {
      if (t.stopping || t.status !== 'playing') return;
      speakUp(t);
      for (const s of t.seats) if (!s.done && !s.givenUp && openSince(s) && Date.now() - openSince(s) >= limitFor(s)) void giveUp(t, s, 'quiet', `a question went unanswered for ${Math.round(limitFor(s) / 60000)} minutes`);
      // Somebody thinking is not a stall; the clock above is for them.
      if (t.seats.some(s => !s.done && openSince(s))) t.activeAt = Date.now();
      else if (Date.now() - t.activeAt >= stallMs) { t.error = `Nothing happened for ${Math.round(stallMs / 60000)} minutes, so the table was closed.`; void stop(t.operatorKey); }
    }, tickMs);
    try {
      opened = await openTable({ chairs: t.chairs.map(c => ({ name: c.name, deckFile: c.deckFile, bot: Boolean(c.bot) })), deckType: FORMAT_SPECS[t.format].deckType,
        gameType: t.chairs.length > 2 ? COMMANDER_POD_GAME : FORMAT_SPECS[t.format].gameType, log: m => { t.starting = m; t.events.emit('setup', { text: m }); changed(); } });
      t.opened = opened;
      t.bridge = opened.bridge ?? {};
      if (!t.stopping) {
        t.status = 'playing';
        t.activeAt = Date.now();
        for (const s of t.seats) s.status = 'playing';
        t.events.emit('started', { text: `${t.chairs.map(c => c.name).join(', ')} sit down to play.` }, { audience: 'public' });
        changed();
        await Promise.all(t.seats.map(s => runSeat(t, s, opened.seats.find(x => x.name === s.name).url).catch(error => finishSeat(t, s, { res: null, error, kind: 'harness' }))));
      }
    } catch (e) { t.error = e.message; } finally {
      clearInterval(watch);
      // A record that can't be written never leaves the table locked.
      try { settle(t); } catch (e) { t.status = 'failed'; t.error ??= `The result couldn’t be saved: ${e.message}`; log(t.error); }
      try { await opened?.close(); } catch (e) { log(`Closing the table: ${e.message}`); }
      t.busy = false;
      changed();
    }
    // The models may have a last word, once nothing is waiting on them.
    if (t.result?.winner) await Promise.all(t.seats.filter(s => voiced(t, s)).map(async s => { await s.speaking; s.owed = 'over'; await aside(t, s); }));
    // Then each looks back on the others, once everything has been said (player-memory.mjs).
    if (t.social && t.result?.winner) await Promise.all(t.seats.filter(s => !s.chair.agent && !s.chair.person && !s.givenUp).map(s => t.social.reflect(s.name, s.chair.pilot.call, { result: resultFor(t, s), beef: t.beef?.closing(s.name), parse: text => parseReply(text).reply, log })));
    tell(t);
  }

  /** The finished game as an episode file (episode.mjs), from the record on disk, which keeps every event. */
  function tell(t) {
    if (!episodes || t.busy || !t.result?.winner) return;
    let events = [];
    try { events = fs.readFileSync(path.join(t.folder, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { log(`The episode file couldn't be written: ${e.message}`); return; }
    t.finishedAt ??= new Date().toISOString();
    episodes.write({ id: t.id, kind: labelOf(t.chairs.length, t.format), format: t.format, started_at: t.startedAt, finished_at: t.finishedAt, events,
      cast: t.chairs.map(c => ({ seat: c.name, id: c.player?.id ?? null, name: c.player?.name ?? c.name, app: c.player?.app ?? null, model: c.pilot?.model ?? null, deck: c.deck.name, commander: c.deck.draft?.commander ?? null, ...(c.person && { person: true }), ...(c.bot && { bot: true }) })),
      result: { winner: t.result.winner, score: null, standings: t.result.standings } });
  }

  const resultFor = (t, s) => (t.result?.winner ? `The game is over. ${t.result.winner === s.name ? 'You won.' : `${t.result.winner} won.`}` : t.busy && t.outs.includes(s.name) ? 'You are out, and the others are still playing.' : 'The game is over, with no winner.');
  /** What an agent's own seat remembers, and what it may keep from this game. Its chair stays open for that until the next deal. */
  function memory(key, { remember } = {}) {
    const t = table, s = seatFor(key), beef = t.beef && s.chair.agent ? t.beef.block(s.name) : '', more = { beef, due: beef ? t.beef.due(s.name) : null, deals: t.busy && !s.done ? t.pacts?.block(s.name) ?? '' : '' }, off = { recall: '', question: null, ...more };
    if (!t.social || !s.chair.agent) return off;
    const over = !t.busy || s.done || t.outs.includes(s.name);
    if (remember === undefined) return { recall: t.social.first(s.name), back: t.social.back(s.name), ...more, question: over ? t.social.question(s.name, { result: resultFor(t, s), beef: t.beef?.closing(s.name) }) : null };
    if (!over) throw new Error('Look back once your game is over.');
    const out = t.social.remember(s.name, remember, { result: resultFor(t, s) });
    tell(t);
    return out;
  }

  /** The table's one result, and each seat's own. */
  function settle(t) {
    const names = t.chairs.map(c => c.name), claims = t.seats.filter(s => s.won).map(s => s.name);
    // A bot has no loop to say it won: it did when every other chair is out.
    const alone = names.filter(n => !t.outs.includes(n));
    const winner = t.stopping || t.status !== 'playing' ? null : claims.length === 1 ? claims[0] : !claims.length && alone.length === 1 ? alone[0] : null;
    if (winner) for (const s of t.seats) { if (s.name === winner) s.status = 'won'; else if (s.status === 'finished') s.status = 'out'; }
    const placed = standings({ names, winner, outs: t.outs });
    t.result = { winner, standings: placed, complete: Boolean(winner), counts: Boolean(winner) && !t.incidents.length, ...(claims.length > 1 && { disputed: claims }),
      reason: winner ? null : t.error ?? (t.stopping ? 'stopped' : 'nobody was seen to win') };
    t.status = t.stopping ? 'stopped' : winner ? 'finished' : 'failed';
    if (!winner) t.error ??= t.stopping ? null : 'The game ended without a winner anybody saw.';
    for (const s of t.seats) {
      if (!s.record) continue;
      const block = { id: t.id, seat: s.name, winner, place: placed.find(p => p.name === s.name).place, counts: t.result.counts, tries: s.tries, ...(s.incidents.length && { incidents: s.incidents }) };
      if (!s.res) { save(path.join(s.record.folder, 'failed.json'), { failed_at: new Date().toISOString(), error: s.error ?? 'unknown', table: block }); continue; }
      s.record.finish({ end_reason: s.res.endReason, winner: winner ? winner === s.name ? 'steve' : 'opponent' : null, events: s.res.events, table: block, totals: finishTotals(s.res.totals), ...(s.res.ledger && { ledger: s.res.ledger }) });
    }
    save(path.join(t.folder, 'table.json'), { ...summary(t), finished_at: new Date().toISOString(), result: t.result, incidents: t.incidents,
      seats: t.seats.map(s => ({ name: s.name, status: s.status, end: s.res?.endReason ?? null, tries: s.tries, record: s.record ? path.relative(t.folder, s.record.folder).replaceAll('\\', '/') : null, error: s.error ?? null })) });
    t.events.emit('ended', { ...t.result, text: winner ? `${winner} wins the game.` : 'The game ended with no winner.' }, { audience: 'public' });
  }
  const summary = t => ({ id: t.id, started_at: t.startedAt, env_version: ENV_VERSION, format: t.format, chairs: t.chairs.map(c => ({ name: c.name, plays: c.plays, bot: Boolean(c.bot), deck: c.deck.name, deck_id: c.deck.deckId ?? c.deck.id ?? null, version: c.deck.version ?? null,
    commander: c.deck.draft?.commander ?? null, ...(c.player && { player: { id: c.player.id, name: c.player.name, memory: c.player.memory } }), ...(c.pilot && { provider: c.pilot.provider, model: c.pilot.model }) })), ...(t.bridge && { bridge: t.bridge }) });

  /** Deals a table that table-deal.mjs has pinned. Resolves at once with the keys; `done` resolves when the game is over. */
  function start({ chairs, format = 'commander', setup = {} }) {
    const elsewhere = busyElsewhere();
    if (table?.busy || elsewhere) throw new Error(elsewhere || 'A table is already being played.');
    const id = `${new Date().toISOString().replace(/[:.]/gu, '-').replace('T', '_').slice(0, 19)}_table_${randomBytes(2).toString('hex')}`;
    const folder = path.join(dir ?? tablesDir(), id), names = chairs.map(c => c.name), key = () => randomBytes(18).toString('base64url');
    fs.mkdirSync(folder, { recursive: true });
    const events = createTableEvents({ names, write: e => fs.appendFileSync(path.join(folder, 'events.jsonl'), `${JSON.stringify(e)}\n`) });
    const t = table = { id, folder, format, chairs, setup: { temperature: 0.2, sequences: true, talk: true, ...setup }, events, talk: [], startedAt: new Date().toISOString(), status: 'starting', starting: null, busy: true, stopping: false, error: null, result: null,
      operatorKey: key(), outs: [], incidents: [], activeAt: Date.now(), bridge: null, opened: null,
      publicLog: createPublicLog({ names, publish: line => { events.emit('log', line, { audience: 'public' }); void t.social?.notice({ text: line.text, kind: 'log', turn: `${line.turn ?? 0}/${line.active ?? ''}` }); } }),
      seats: chairs.filter(c => !c.bot).map(chair => ({ name: chair.name, chair, key: key(), status: 'starting', tries: 0, incidents: [], board: null, seenAt: 0, state: null, pending: null, ledger: null, last: null, totals: null, askedAt: null, prefs: { every: false, stops: [] }, givenUp: false, conceded: false, met: false, direct: null, done: false, won: false, heard: 0, intents: [], owed: null, speaking: null, offered: null, concede: async () => false })) };
    // Each player only ever looks back on what its own seat was shown.
    // Whoever deals and doesn't play is the DM (2027-01-01, Brad): a voice at the table without a chair.
    if (!chairs.some(c => c.person || c.name.toLowerCase() === DM.toLowerCase())) t.dm = { name: DM, dm: true, intents: [] };
    if (memories && chairs.some(c => c.player)) t.social = memories.open({ game: id, label: labelOf(chairs.length, format), seats: [...chairs.map(c => ({ seat: c.name, player: c.player ?? null })), ...(t.dm ? [{ seat: DM, player: { id: DM.toLowerCase(), name: DM, app: null, memory: 'off' } }] : [])], history: seat => t.events.since(seat),
      onBack: ({ seat, id, note, because }) => events.emit('came_back', { seat, id, note, because }), onSaved: ({ seat, notes, tended }) => events.emit('looked_back', { seat, notes, ...(tended && { tended }) }) });
    // Commander only. A person keeps their own grudges, so the others write about them and their chair has no ledger.
    if (format === 'commander' && t.setup.beef !== false) t.beef = createBeefLedger({ players: names, dm: t.dm?.name ?? null, history: seat => t.events.since(seat), notes: seat => t.social?.notes(seat) ?? [],
      onEntry: ({ seat, ...e }) => { events.emit('beef', e, { audience: 'private', to: seat }); changed(); } });
    // Three or four players who can talk can also make deals, within the cap (table-pacts.mjs).
    if (format === 'commander' && chairs.length > 2 && t.setup.talk) t.pacts = createPacts({ players: t.seats.map(s => s.name), seated: () => stillIn(t), now: () => { const at = roundNow(t); return { turn: at?.turn, active: at?.active_player }; },
      say: (name, text) => { const s = t.seats.find(x => x.name === name); return say(t, s, { text, aside: Boolean(s.aside) }); },
      onChange: ({ n, from, to, terms, state, start }) => events.emit('deal', { deal: n, from, to, terms, state, round: start.turn || null }, { audience: 'public' }) });
    save(path.join(folder, 'table.json'), summary(t));   // never the keys
    changed();
    t.done = run(t);
    return { id, folder, operator_key: t.operatorKey, keys: Object.fromEntries(t.seats.map(s => [s.name, s.key])), done: t.done };
  }

  async function stop(key) {
    if (!table?.busy) throw new Error('No table is being played.');
    if (seatOf(table, key) !== 'operator') throw new Error('Only whoever dealt the table can stop it.');
    const t = table;
    t.stopping = true;
    for (const s of t.seats) s.drop?.('The table was stopped.');
    await t.opened?.endMatch().catch(() => {});
    changed();
  }

  /** The seat a key opens, for a move. Asking for its question is how an agent sits down. */
  function seatFor(key) {
    if (!table) throw new Error('No table has been dealt.');
    const who = seatOf(table, key), s = table.seats.find(x => x.name === who);
    if (!s?.chair.agent && !s?.chair.person) throw new Error('That key doesn’t open a seat anybody plays by hand.');
    s.met = true;
    return s;
  }
  /** A move, an answer to a prompt, where a person wants to be asked, a concession, or a note for the operator. */
  async function act(key, { id, reply, content, prefs, concede, flag, say: words, intent, heard, beef, deal } = {}) {
    const t = table;
    if (t?.dm && words != null && seatOf(t, key) === 'operator') return void say(t, t.dm, { text: words });
    const s = seatFor(key);
    if (flag != null) {
      const text = String(flag).trim().slice(0, 600);
      if (!text) throw new Error('Say what looked wrong.');
      t.events.emit('flag', { seat: s.name, text, turn: s.state?.turn ?? null });
      return;
    }
    // Talking and reading are open to a player who is out, and after the game. Neither touches the question.
    if (heard != null) { if (Number.isInteger(heard)) s.heard = Math.max(s.heard, Math.min(heard, t.talk.length)); if (words == null) return; }
    if (words != null) return void say(t, s, { text: words, intent });
    if (beef != null) {
      if (!t.beef || !s.chair.agent) throw new Error('There is no Beef Ledger at this chair.');
      const { refused } = t.beef.write(s.name, beef, { round: roundNow(t)?.turn ?? null });
      if (refused.length) throw new Error(`Your Beef Ledger wasn't changed. ${refused.join(' ')}`);
      return;
    }
    if (s.done || !t.busy) throw new Error('Your game is over.');
    if (deal != null) {
      if (!t.pacts) throw new Error('There are no deals at this table.');
      t.pacts.propose(s.name, deal);
      return changed();
    }
    if (prefs) {
      if (typeof prefs.every === 'boolean') s.prefs.every = prefs.every;
      if (Array.isArray(prefs.stops)) s.prefs.stops = PHASES.filter(x => prefs.stops.includes(x));
      return changed();
    }
    t.activeAt = Date.now();
    if (concede === true) {
      if (!await s.concede()) throw new Error('The game didn’t take that. Try again.');
      s.conceded = true;
      left(t, s.name);
      s.drop?.(`${s.name} conceded.`);
    } else if (s.chair.harness === 'direct') {
      if (!s.direct) throw new Error('The table is still opening.');
      s.direct.act(id, reply);
    } else s.chair.pilot.mailbox.answer(id, content);
    changed();
  }

  /** What was said in the last games, newest first. Only what was said out loud. */
  function talkHistory({ games = 12 } = {}) {
    const root = dir ?? tablesDir(), out = [];
    const folders = fs.existsSync(root) ? fs.readdirSync(root).filter(f => /_table_[0-9a-f]{4}$/u.test(f)).sort().reverse() : [];
    for (const id of folders) {
      if (out.length >= games) break;
      try {
        const lines = fs.readFileSync(path.join(root, id, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"type":"talk"')).map(l => JSON.parse(l)).filter(e => e.type === 'talk' && e.audience === 'public');
        if (!lines.length) continue;
        const about = JSON.parse(fs.readFileSync(path.join(root, id, 'table.json'), 'utf8'));
        out.push({ id, started_at: about.started_at, players: about.chairs.map(c => c.name), winner: about.result?.winner ?? null, lines: lines.map(e => ({ n: e.line, name: e.player, round: e.round, text: e.text })) });
      } catch { /* a table being written, or a damaged one */ }
    }
    return out;
  }

  /** The agent whose chair a key opens, or null: never the operator, a person or a model this server calls. */
  const agentSeat = key => (key && table?.seats.find(s => s.key === key && s.chair.agent)?.name) || null;

  return { start, stop, view, act, memory, talkHistory, agentSeat, sit: key => { if (seatOf(table, key) !== 'operator') try { seatFor(key); } catch { /* a model's chair sits by itself */ } }, busy: () => Boolean(table?.busy), done: () => table?.done ?? null };
}
