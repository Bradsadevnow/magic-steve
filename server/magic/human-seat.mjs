/**
 * Brad's chair (2026-12-24): the seat across the table from Steve, played by clicking on the Table (/stream.html).
 *
 * It sits on its own bridge, exactly where Steven's loop sits in Steve vs. Steven, so it only ever holds what Brad's
 * player may see. It reads the seat's pending decision, passes the windows where there is nothing to decide, publishes
 * the rest, and sends Brad's answer. It never calls pass_priority: that tool answers a pending window by itself.
 */
import { decodeEntities } from './entities.mjs';
import { startingPick } from './seat-match.mjs';
import { createAttackList } from './split-attack.mjs';
import { cancelledCastLine, historyChunk, gameEnded, silentCancel } from './play.mjs';
import { isCancel } from './mode-choice.mjs';
import { requestKind } from './request-kind.mjs';

/** The turn strip on the Play page, in order. */
export const PHASES = ['Upkeep', 'Main', 'Combat', 'Main 2', 'End'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** "T11 Combat/Declare Blockers (Steve) ..." as { turn, step, active, phase }, phase being its place on the strip. */
export function momentOf(context) {
  const m = /^T(\d+)\s*([^(]*)\(([^)]*)\)/u.exec(String(context ?? ''));
  if (!m) return { turn: null, step: '', active: '', phase: null };
  const step = m[2].split('/').at(-1).trim();
  const phase = /^(Upkeep|Draw|Untap)$/u.test(step) ? 'Upkeep' : /^Precombat/u.test(step) ? 'Main' : /^Postcombat/u.test(step) ? 'Main 2'
    : /^(End Turn|Cleanup)$/u.test(step) ? 'End' : step ? 'Combat' : null;
  return { turn: Number(m[1]), step, active: m[3].trim(), phase };
}

const isPriority = p => p.action_type === 'GAME_SELECT';
const offers = (p, type) => (p.choices ?? []).some(c => c.choice_type === type);

/**
 * Whether Brad is asked at this prompt, or null when it is passed for him. Anything that isn't a plain priority window
 * is always his (mulligans, targets, modes, attacks, blocks). `prefs`: every (stop at every window), stops (phases he
 * always stops in), skip_turn (he pressed End turn on this turn).
 */
export function stopReason(p, { name = 'Brad', every = false, stops = [], skip_turn = null } = {}) {
  if (!isPriority(p)) return 'question';
  const at = momentOf(p.context);
  const mine = at.active === name;
  const skipping = mine && skip_turn === at.turn;
  if (offers(p, 'attacker')) return skipping ? null : 'attack';
  if (offers(p, 'blocker')) return 'block';
  if (every) return 'every';
  const stack = p.stack ?? [];
  const playable = (p.choices ?? []).length > 0;
  if (stack.length) return playable && stack[0].owner !== name ? 'respond' : null;
  if (skipping) return null;
  if (stops.includes(at.phase)) return 'stop';
  if (!playable) return null;
  if (mine) return at.phase === 'Main' || at.phase === 'Main 2' ? 'main' : at.step === 'Declare Blockers' ? 'combat' : null;
  if (at.step === 'Declare Attackers' || at.step === 'Declare Blockers') return p.combat?.length ? 'combat' : null;
  // On Steve's end step, only a card he could flash in or cast is worth asking about.
  return at.step === 'End Turn' && p.choices.some(c => c.action === 'cast') ? 'end' : null;
}

/** The mana a player has made and not spent yet, as a count. */
const floating = board => Object.values((board ?? []).find(s => s.is_you)?.mana_pool ?? {}).reduce((t, n) => t + (Number(n) || 0), 0);

/**
 * Where he is asked although nothing says he has to be (2027-01-01): he just tapped something for mana by hand, or he has mana
 * floating on his own main phase. Passing for him there would throw the mana away.
 */
export function manaStop(p, { name = 'Brad', tapped = false, board = null } = {}) {
  if (!isPriority(p) || offers(p, 'attacker') || offers(p, 'blocker')) return null;
  const at = momentOf(p.context), main = at.active === name && /^Main/u.test(at.phase ?? '') && !(p.stack ?? []).length;
  return main && (tapped || floating(board)) ? 'main' : tapped ? (p.stack ?? []).length ? 'respond' : 'stop' : null;
}

/** Brad's answer as the bridge's choose_action arguments. The page only offers what the prompt holds; this checks it. */
export function answerArgs(reply, p) {
  if (!reply || typeof reply !== 'object') throw new Error('Pick something first.');
  const ids = new Set((p.choices ?? []).flatMap(c => [c.id, c.index]).filter(x => x != null).map(String));
  const whole = n => Number.isSafeInteger(n) && n >= 0;
  if (reply.attackers != null) {
    const list = String(reply.attackers).split(',').filter(Boolean);
    if (!offers(p, 'attacker') || !list.length || !list.every(id => ids.has(id))) throw new Error('Those creatures can’t attack now.');
    return { attackers: list.join(',') };
  }
  if (reply.blockers != null) {
    const pairs = String(reply.blockers).split(',').filter(Boolean).map(x => x.split(':'));
    // At a full table some attackers go at somebody else, so the whole combat counts only when nothing said which are ours.
    const coming = new Set((p.incoming_attackers?.length ? p.incoming_attackers : (p.combat ?? []).flatMap(g => g.attackers ?? [])).map(a => String(a.id)));
    if (!offers(p, 'blocker') || !pairs.length || !pairs.every(([b, a]) => ids.has(b) && coming.has(a))) throw new Error('Those blocks can’t be made now.');
    return { blockers: pairs.map(x => x.join(':')).join(',') };
  }
  if (reply.amounts != null) {
    if (!Array.isArray(reply.amounts) || reply.amounts.length !== (p.items ?? []).length || !reply.amounts.every(whole)) throw new Error('Give one whole number for each.');
    return { amounts: reply.amounts };
  }
  if (reply.amount != null) {
    if (!whole(reply.amount) || reply.amount < (p.min ?? 0) || (p.max != null && reply.amount > p.max)) throw new Error('That number is out of range.');
    return { amount: reply.amount };
  }
  if (reply.pile != null) {
    if (![1, 2].includes(reply.pile)) throw new Error('Pick one of the two piles.');
    return { pile: reply.pile };
  }
  if (reply.text != null) {
    if (p.action_type !== 'GAME_CHOOSE_CHOICE' || !/^[A-Za-z][A-Za-z' -]{1,30}$/u.test(reply.text)) throw new Error('That isn’t a name the game can take.');
    return { text: reply.text };
  }
  // One of his own permanents, tapped for mana before he plays anything. The bridge knows what can make mana right now.
  if (reply.tap != null) {
    if (!isPriority(p) || offers(p, 'attacker') || offers(p, 'blocker') || !/^p\d+$/u.test(reply.tap)) throw new Error('You can tap for mana when you could play something.');
    return { choice: `tap:${reply.tap}` };
  }
  // "cancel" is a word of its own for an agent. Its number moved as modes were picked, and Codex cancelled a Wrath by it (2027-01-01).
  const leave = (p.choices ?? []).find(isCancel);
  if (leave && reply.typed && String(leave.index) === String(reply.choice)) throw new Error(`${leave.index} is Cancel here, because the list is numbered again after each pick. Say "play cancel" if you want to call the spell off.`);
  const choice = String(reply.choice === 'cancel' && leave ? leave.index : reply.choice ?? '');
  // A long list (creature types) shows only the likely ones: any other name goes to the game as text.
  if (p.action_type === 'GAME_CHOOSE_CHOICE' && !['yes', 'no'].includes(choice) && !ids.has(choice) && /^[A-Za-z][A-Za-z' -]{2,30}$/u.test(choice)) return { text: choice };
  if (choice !== 'yes' && choice !== 'no' && !ids.has(choice)) throw new Error('That isn’t one of the choices any more.');
  if (reply.mana_plan != null) {
    if (!/^p\d+(:(\d+|[WUBRGC]))?(,p\d+(:(\d+|[WUBRGC]))?)*$/u.test(reply.mana_plan)) throw new Error('Pick the lands to pay with.');
    return { choice, mana_plan: reply.mana_plan };
  }
  return { choice };
}

/**
 * createHumanSeat({ bridge, name, prefs, onChange, onMove })
 *   prefs     { every, stops } shared with the runtime, so they last from game to game
 *   onChange  called whenever what Brad sees has changed
 *   number    gives each question its number; the runtime's never repeat, so a late answer can't reach the next game
 *   onLog     called with each new piece of this seat's own history
 *   onMove    called with each answer sent, his own and the automatic passes, for the game folder
 */
/** The name in the chair: Brad, or the agent playing it (2026-12-27). XMage names are letters, and Steve's are taken. */
export function guestName(value) {
  if (value == null || value === '') return 'Brad';
  const name = String(value).trim();
  if (!/^[A-Za-z]{3,14}$/u.test(name) || /^steven?$/iu.test(name)) throw new Error('Name the other seat with 3 to 14 letters, and not Steve.');
  return name;
}

export function createHumanSeat({ bridge, name = 'Brad', prefs = {}, onChange = () => {}, onMove = () => {}, onLog = () => {}, number = null, first = null, pollMs = 350, beatMs = 900, startMs = 120000 }) {
  const attackList = createAttackList();
  let prompt = null;      // { id, why, p }: what Brad is being asked now
  let waiter = null;
  let nextId = 0;
  let skipTurn = null;
  let table = null;       // the last get_game_state from Brad's own seat
  let snapshotId = null;
  let error = null;       // why his last answer was refused
  let casting = null;     // the card he just played, until the game shows what became of it
  let sending = false;
  let tapped = false;     // he made mana by hand, and hasn't been asked again since
  let over = false;
  let log = '';
  let historyCursor;
  const changed = () => { try { onChange(); } catch { /* a viewer never stops a game */ } };

  // One look at a time (2026-12-27): the watcher and a new question read the history with the same cursor, and the page
  // showed one Grist activation twice.
  let looking = null;
  const look = () => looking ??= lookOnce().finally(() => { looking = null; });
  async function lookOnce() {
    const state = await bridge.call('get_game_state', snapshotId == null ? {} : { snapshot_id: snapshotId }, { timeout: 2000 }).catch(() => null);
    if (!state?.available || state.unchanged || !Array.isArray(state.players)) return false;
    snapshotId = state.snapshot_id ?? null;
    table = state;
    const h = await bridge.call('get_game_history', historyCursor != null ? { cursor: historyCursor } : {}, { timeout: 2000 }).catch(() => null);
    if (h?.cursor != null) historyCursor = h.cursor;
    if (h?.history) { const chunk = historyChunk(h.history, log); log = (log + chunk).slice(-12000); if (chunk) onLog(chunk); }
    changed();
    return true;
  }
  async function watch() {
    while (!over) { await look(); await sleep(pollMs); }
  }

  /**
   * The bridge can cancel a spell halfway (it ran out of mana) and hand priority back as if nothing happened. Claude's
   * Cultivate vanished that way (table bb07, 2026-12-30). Returns what to tell the player, or null.
   */
  async function calledOff(p) {
    if (!casting || !isPriority(p)) return null;
    const started = casting;
    casting = null;
    await look();
    await look();   // the first may have been under way before the cancel
    const since = log.startsWith(started.log) ? log.slice(started.log.length) : log.slice(-600);
    const gone = !(p.choices ?? []).some(c => String(c.id) === String(started.id)) ? ` ${started.name} isn't on offer right now.` : '';
    if (started.action !== 'cast') {
      const said = /spell cancelled[^\n]*/iu.exec(since)?.[0];
      return said ? `You started activating ${started.id} ${started.name} and the game cancelled it. The game log says: "${said.trim()}"${gone}` : null;
    }
    const facts = silentCancel(started, { ...p, board: table?.players ?? p.board }, since);
    if (facts && started.left) return `${started.left} So ${started.id} ${started.name} was not cast, and it is back where it was.${gone}`;
    return facts ? cancelledCastLine(facts) + gone : null;
  }

  /** The creature a "whom to attack?" is about: XMage's question doesn't name it. */
  function attackerAsked(p) {
    if (requestKind(p).kind !== 'attack_target') return null;
    const id = attackList.asking();
    const card = id && (table?.players ?? p.board ?? []).flatMap(s => s.battlefield ?? []).find(c => String(c.id) === id);
    return id ? `This asks whom ${id}${card ? ` ${card.name}` : ''} attacks.` : 'This asks whom all your attackers attack.';
  }

  /** Reads the pending decision, waiting while it is Steve's move. Null once the game is over. */
  async function waitForPrompt() {
    let failedSince = null;
    while (!over) {
      try {
        const p = await bridge.call('get_action_choices', {}, { timeout: 5000 });
        if (gameEnded(p)) return null;
        if (p?.action_pending) return p;
        failedSince = p?.error ? failedSince ?? Date.now() : null;
      } catch (e) {
        failedSince ??= Date.now();
        if (Date.now() - failedSince > (table ? 10000 : startMs)) throw new Error(`Your seat lost the bridge: ${e.message}`);
      }
      await sleep(pollMs);
    }
    return null;
  }

  function ask(p, why) {
    prompt = { id: number ? number() : ++nextId, why, p, asked_at: Date.now() };
    changed();
    return new Promise(resolve => { waiter = resolve; });
  }

  async function run() {
    void watch();
    try {
      let p = await waitForPrompt();
      while (p && !over) {
        const starter = startingPick(p, name, first);
        const rest = attackList.next(p);   // attackers named together, after "whom?" for the one before
        let why = starter || rest ? null : stopReason(p, { name, ...prefs, skip_turn: skipTurn });
        if (!why && !starter && !rest && isPriority(p)) {
          if (tapped || table) await look();   // the pool as it is now
          why = manaStop(p, { name, tapped, board: table?.players ?? p.board });
        }
        if (isPriority(p)) tapped = false;
        let args = rest ?? { choice: starter ?? 'no' };
        error = await calledOff(p) ?? error;
        if (why) {
          await look();
          args = await ask(p, why);
          if (over || !args) break;
        } else if ((p.stack ?? []).some(s => s.owner !== name) || (momentOf(p.context).step === 'Declare Attackers' && momentOf(p.context).active !== name)) {
          await look();
          await sleep(beatMs);   // nothing to answer it with, but Brad still gets to see it
        }
        sending = true;
        // The bridge keeps a used-up mana plan until a selection says auto_tap: true, and with one kept it takes a card's
        // first ability without asking (Grist's +1, twice, 2026-12-27). Steve's side does the same in table-boundary.mjs.
        const wire = isPriority(p) && args.choice != null && !['yes', 'no'].includes(args.choice) && args.mana_plan == null && !/^tap:/u.test(args.choice) ? { ...args, auto_tap: true } : args;
        const sent = await bridge.call('choose_action', wire).catch(e => {
          if (over) return null;
          throw new Error(`Your seat lost the bridge: ${e.message}`);
        });
        sending = false;
        prompt = null;
        if (!sent) break;
        const refused = sent.error ? String(sent.error) : sent.success === false ? sent.message || 'The game refused that.' : null;
        try { onMove({ at: new Date().toISOString(), context: p.context, message: p.message, auto: !why, args, ...(refused && { refused }) }); } catch { /* best effort */ }
        // A refusal stays up through the windows passed for him: an illegal block was refused, combat moved on, and nobody said.
        error = why ? refused : refused ?? error;
        if (why && !refused && /^tap:/u.test(args.choice ?? '')) tapped = true;
        if (refused) attackList.drop(); else attackList.answered(p, args);
        const played = why && !refused && isPriority(p) ? (p.choices ?? []).find(c => ['cast', 'activate'].includes(c.action) && [c.id, c.index].some(k => k != null && String(k) === args.choice)) : null;
        // He called it off himself: say that, and don't send him looking for what went wrong.
        if (why && !refused && casting && !isPriority(p)) {
          const quit = (p.choices ?? []).some(c => isCancel(c) && String(c.index) === String(args.choice)) ? 'You chose Cancel.' : args.choice === 'no' ? `You answered no to "${decodeEntities(String(p.message ?? '')).trim()}".` : null;
          casting = { ...casting, left: quit };
        }
        if (played?.id != null) {
          // Only a card still where it was got cancelled. Four Rift Bolts suspended to exile were called cancelled (2026-12-31).
          const mine = (p.board ?? table?.players ?? []).find(s => s.is_you);
          const zone = ['hand', 'exile', 'command_zone'].find(z => mine?.[z]?.some(c => String(c?.id) === String(played.id)));
          casting = { id: played.id, name: played.name, action: played.action, log, ...(zone && { zone }) };
        }
        if (gameEnded(sent)) break;
        changed();
        // A refusal can carry a half-built copy of the prompt, so the pending decision is read again.
        p = !refused && sent.action_pending ? sent : await waitForPrompt();
      }
    } finally {
      prompt = null;
      sending = false;
      await look();
      over = true;
      changed();
    }
  }

  return {
    run,
    /** The game ended or was stopped: let go of whatever the seat was waiting for. */
    finish() { over = true; const w = waiter; waiter = null; prompt = null; w?.(null); changed(); },
    act(id, reply) {
      if (!prompt || !waiter || prompt.id !== id) throw new Error('That moment has passed.');
      const args = answerArgs(reply, prompt.p);
      // A round holds both players' turns, so pressed on the other's turn this used to skip his own next one (Codex, 2026-12-29).
      const at = momentOf(prompt.p.context);
      if (reply.end_turn === true && at.active === name) skipTurn = at.turn;
      const w = waiter;
      waiter = null;
      sending = true;
      error = null;
      changed();
      w(args);
    },
    /** When the open question was asked, or null: how a match tells that this chair went quiet. */
    askedAt: () => (waiter && prompt?.asked_at) || null,
    concede: () => bridge.call('concede', {}, { timeout: 10000 }),
    /** Everything the page may show. All of it came through Brad's own seat. */
    view() {
      const p = prompt?.p;
      const at = momentOf(p?.context);
      const board = table?.players ?? p?.board ?? null;
      return {
        name, over, sending, error,
        turn: table?.turn ?? at.turn, active: table?.active_player || at.active,
        phase: momentOf(`T0 ${table?.phase ?? ''}/${table?.step ?? ''} ()`).phase ?? at.phase, step: table?.step ?? at.step,
        board, stack: p?.stack ?? table?.stack ?? [], combat: p?.combat ?? table?.combat ?? [], log,
        prompt: p && !sending ? { id: prompt.id, why: prompt.why, action_type: p.action_type, response_type: p.response_type, message: decodeEntities(p.message ?? ''),
          detail: p.detail ?? null, yes_label: p.yes_label ?? null, no_label: p.no_label ?? null, note: [attackerAsked(p), p.note].filter(Boolean).join(' ') || null, respond_with: p.respond_with ?? null,
          choices: p.choices ?? [], revealed: p.revealed ?? [], looked_at: p.looked_at ?? [], incoming: p.incoming_attackers ?? [], your_hand: p.your_hand ?? null, required: p.required ?? null, can_cancel: p.can_cancel ?? null,
          min: p.min ?? null, max: p.max ?? null, total_min: p.total_min ?? null, total_max: p.total_max ?? null, items: p.items ?? null,
          pile1: p.pile1 ?? null, pile2: p.pile2 ?? null } : null,
      };
    },
  };
}
