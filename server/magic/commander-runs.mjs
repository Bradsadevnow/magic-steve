import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { COMMANDER_POD_GAME, FORMAT_SPECS, workshopDeckFile } from './workshop.mjs';
import { loadRules } from './rules.mjs';
import { getDeckMemoryRevision } from '../deck-memory.mjs';
import { getMagicRecallConfig } from '../memory.mjs';
import { ENV_VERSION, parseReply, pinCommanderPrompts } from './decide.mjs';
import { playerCard } from './player-memory.mjs';
import { DEFAULT_TACTICAL_REVIEW, tacticalMode } from './tactical-sequence.mjs';
import { guestName } from './human-seat.mjs';
import { BEST_OF, createSeatMatch, starts, voidReason } from './seat-match.mjs';
import { addLine, spoken } from './seat-talk.mjs';

/** What Windows answers when another program (antivirus, a backup) has the file open for a moment. */
const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY']);
const SAVE_TRIES = 120;

const modes = new Set(['coaching', 'autonomous', 'benchmark']);

/** An XMage player name for a pod bot: letters from its commander's first word, then "Mage" (unique by seat number). */
export function botName(deck, seatNumber) {
  const word = (String(deck?.draft?.commander || deck?.name || '').split(/[\s,]+/u).find(w => w && !/^(?:the|a|an)$/iu.test(w)) ?? '')
    .replace(/[^A-Za-z]/gu, '').slice(0, 10);
  return (word ? word + 'Mage' : 'Mage') + seatNumber;
}

export function createCommanderRuns({ magic, workshop, directory, pinPilot, snapshotKnowledge, random = Math.random,
  prepare = workshopDeckFile, readDeckMemory = getDeckMemoryRevision, getRecallConfig = getMagicRecallConfig, pause = delay,
  rename = fs.renameSync, saveRetryMs = 500, onMatch = () => {}, memories = null, episodes = null }) {
  let active = null;
  let opening = false;
  let openingCalibration = false;
  let table = null;   // the seats' match, kept after it ends so both can read how it went
  const heard = { steve: null, guest: null };   // the last game each seat was told the ending of
  let talking = null;      // the newest match's run: its talk stays open after the last game
  let seatKeys = {};   // { steve, guest } for the chairs an agent sits in
  let social = null;   // what the two players of the newest match remember about each other: { of, seats, happened }
  let story = null;    // what the newest match's episode file is told besides its lines: { meant, asides }
  const talkHeard = { steve: 0, guest: 0 };   // the last line each seat's command printed
  const runDir = () => path.join(directory(), 'commander-runs');
  const busy = () => opening || Boolean(active) || Boolean(magic.current()?.busy);

  // Runs whose newest state is still only in memory because the last save was blocked.
  const unsaved = new Map();

  /**
   * Save the run. A blocked save of a run that is already on disk never stops the games: on 2026-12-24 one refused
   * rename ended a 64-pairing matrix after 82 games. It is retried in the background, and every later write tries again.
   * A run that has never been saved, or any other error such as a full disk, still throws.
   */
  function write(run) {
    try {
      save(run);
      unsaved.delete(run.id);
    } catch (err) {
      if (!LOCKED.has(err.code) || !fs.existsSync(path.join(runDir(), run.id + '.json'))) throw err;
      const waiting = unsaved.has(run.id);
      unsaved.set(run.id, { run, tries: SAVE_TRIES });
      if (!waiting) {
        console.warn(`[magic] run ${run.id.slice(0, 8)}: save blocked (${err.code}), retrying while the games go on`);
        retrySave(run.id);
      }
    }
  }

  function retrySave(id) {
    setTimeout(() => {
      const entry = unsaved.get(id);
      if (!entry) return;
      try {
        save(entry.run);
        unsaved.delete(id);
      } catch (err) {
        if (LOCKED.has(err.code) && --entry.tries > 0) return retrySave(id);
        unsaved.delete(id);   // the next write starts over
        console.error(`[magic] run ${id.slice(0, 8)}: still could not save: ${err.message}`);
      }
    }, saveRetryMs).unref();
  }

  function save(run) {
    const dir = runDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, run.id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(run, null, 2) + '\n');
    rename(file + '.tmp', file);
  }

  function list() {
    const dir = runDir();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(name => name.endsWith('.json')).flatMap(name => {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (run.id === active?.id) return [active];
        if (unsaved.has(run.id)) return [unsaved.get(run.id).run];
        return [run.status === 'running' || run.status === 'stopping' ? { ...run, status: 'interrupted' } : run];
      } catch { return []; }
    }).sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, 12);
  }

  async function pin(input, batch) {
    const count = batch ? Number(input.count) : 1;
    const temperature = Number(input.temperature ?? 0.2);
    const run = input.run ?? (batch ? 'autonomous' : 'coaching');
    const calibration = input.calibration === true;
    const file = !calibration && run !== 'benchmark';
    if (calibration && (batch || run !== 'coaching')) throw new Error('Calibration requires Deal One in Coaching mode.');
    if (!modes.has(run)) throw new Error('Choose a valid game mode.');
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('Choose a game count from 1 to 100.');
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('Temperature must be between 0 and 2.');
    const format = input.format === 'modern' ? 'modern' : 'commander';
    const formatSpec = FORMAT_SPECS[format];
    const choices = workshop.deckChoices ? workshop.deckChoices(format) : workshop.commanderChoices();
    let steve = workshop.resolveDeck ? workshop.resolveDeck(input.steve, choices, format) : workshop.resolveCommander(input.steve, choices);
    let opponent = input.opponent === 'mirror' ? steve : (workshop.resolveDeck ? workshop.resolveDeck(input.opponent, choices, format) : workshop.resolveCommander(input.opponent, choices));
    // Four-player Commander (2026-12-21): the chosen opponent plus two more XMage bots, named in pod_opponents or dealt
    // at random from the stock Commander decks, never Steve's deck or a deck already seated.
    const pod = input.pod === true && format === 'commander';
    // Brad's own seat (2026-12-24) is dealt from the Table, one game at a time.
    const brad = input.opponent_pilot === 'brad';
    if (brad && (batch || pod || run !== 'benchmark')) throw new Error('A game against you is a single duel, dealt from the Table.');
    // An agent answers one question at a time, by hand: never a batch, and only across from a seat that waits for it.
    if (input.provider === 'agent' && !brad) throw new Error('An agent can only play Steve in a single duel against the other chair.');
    const guest = brad ? guestName(input.opponent_name) : null;
    if (pod && input.opponent_pilot === 'steven') throw new Error('A four-player pod seats XMage bots only.');
    let podDecks = [];
    if (pod) {
      const taken = new Set([input.steve, input.opponent].filter(Boolean));
      const asked = (Array.isArray(input.pod_opponents) ? input.pod_opponents : []).filter(Boolean).slice(0, 2);
      const pool = choices.filter(c => c.source === 'stock' && !taken.has(c.ref) && !asked.includes(c.ref));
      const refs = [...asked];
      while (refs.length < 2 && pool.length) refs.push(pool.splice(Math.floor(random() * pool.length), 1)[0].ref);
      if (refs.length < 2) throw new Error('A four-player pod needs two more Commander decks to seat.');
      podDecks = refs.map(ref => ({ ref, deck: workshop.resolveDeck ? workshop.resolveDeck(ref, choices, format) : workshop.resolveCommander(ref, choices) }));
    }
    const pilot = await pinPilot(input.provider, input.model, input.thinking);
    // The other chair's own brain (2026-12-30, Brad: Gemma against GPT). Without one it plays on Steve's, as it always did.
    const across = input.opponent_pilot === 'steven' && input.opponent_brain ? input.opponent_brain : null;
    if (across && !['local', 'openai'].includes(across.provider)) throw new Error('The other chair needs a local model or GPT.');
    const acrossPilot = across ? await pinPilot(across.provider, across.model, across.thinking) : null;
    if (acrossPilot && pilot.provider === 'local' && acrossPilot.provider === 'local' && pilot.model !== acrossPilot.model) throw new Error('Unsloth keeps one local model loaded at a time, so two different local models can\'t share a table.');
    // On by default (2026-12-20): Brad wants built features running, not parked behind switches nobody flips. Rules on the Table ran in 1 of 145 games.
    const rulesData = input.rules === false ? null : loadRules();
    if (input.rules === true && !rulesData) throw new Error('Build the rules index in Workshop or turn off Rules on the Table.');
    const rules = Boolean(rulesData);
    const shared = input.shared !== false;
    const library = shared ? structuredClone(snapshotKnowledge()) : [];
    if (file && steve.deckId?.startsWith('stock:')) {
      // Keep playing the stock list, but give its game archive a Workshop deck the operator can open.
      const { id } = workshop.openStock(input.steve, { format });
      steve = { ...steve, id, deckId: `workshop:${id}` };
      if (input.opponent === 'mirror') opponent = steve;
    }
    const memoryBranch = 'main';
    // deck_memory "empty" plays without the deck's memory even when it has some (2026-12-15: seeded vs play-to-learn arms).
    const emptyChosen = input.deck_memory === 'empty';
    const pinnedRevision = steve.deckId && !emptyChosen ? readDeckMemory({ deckId: steve.deckId, branch: memoryBranch }).revision : 0;
    const memoryMode = pinnedRevision > 0 ? 'pinned' : 'empty';
    // His memory is his deck's, read and never written. Leaving it out means none, like the Steven of before.
    const acrossRevision = across?.deck_memory === 'latest' && opponent.deckId ? readDeckMemory({ deckId: opponent.deckId, branch: memoryBranch }).revision : 0;
    const acrossSeat = across && { pilot: acrossPilot, emptyMemory: !(acrossRevision > 0), pinnedRevision: acrossRevision, library: across.shared === true ? structuredClone(snapshotKnowledge()) : [] };
    const recallConfig = structuredClone(input.recall_config ?? getRecallConfig());
    const promptMode = input.prompt_mode ?? recallConfig?.promptMode ?? 'modular';
    const retrievalMode = input.retrieval_mode ?? recallConfig?.retrievalMode ?? 'hybrid';
    // On by default (2026-12-20): Brad wants built features running, not parked behind switches nobody flips. Filtered ran in 0 of 95 games.
    const policyMode = input.policy_mode ?? 'filtered';
    const knowledgeRouting = input.knowledge_routing ?? recallConfig?.knowledgeRouting ?? 'both';
    const freezeFile = deck => {
      const file = prepare(deck, path.join(directory(), 'workshop-lists'));
      return { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
    };
    const files = { deck: freezeFile(steve), opponent: freezeFile(opponent), pod: podDecks.map(p => freezeFile(p.deck)) };
    const podSeats = podDecks.map((p, i) => ({ ...p, file: files.pod[i], name: botName(p.deck, i + 2) }));
    // Environment 93: sequences unless a run (or MAGIC_SEQUENCES=off) asks for the older plan-and-task ledger.
    const sequences = input.sequences !== false && process.env.MAGIC_SEQUENCES !== 'off';
    const pinnedPrompts = pinCommanderPrompts({ sequences });
    const promptSha = createHash('sha256').update(JSON.stringify(pinnedPrompts)).digest('hex');
    const seat = (deck, file, ref) => ({
      ref, id: deck.id, name: deck.name, commander: deck.draft.commander, version: deck.version, sha256: file.sha256,
    });
    // Steve vs. Steven (2026-12-18): the opponent seat is a second instance of Steve's loop instead of XMage's AI.
    const opponentPilot = brad ? 'brad' : input.opponent_pilot === 'steven' ? 'steven' : 'xmage';
    const tactical = tacticalMode(input.tactical_review ?? DEFAULT_TACTICAL_REVIEW) ?? 'off';
    const setup = { format, steve: input.steve, opponent: input.opponent, opponent_pilot: opponentPilot, ...(guest && guest !== 'Brad' && { opponent_name: guest }),
      ...(across && { opponent_brain: { provider: acrossPilot.provider, model: acrossPilot.model, deck_memory: across.deck_memory === 'latest' ? 'latest' : 'empty', shared: across.shared === true } }),
      ...(pod && { pod: true, pod_opponents: podSeats.map(p => p.ref) }), provider: pilot.provider, count, run, temperature, rules, shared,
      deck_memory: emptyChosen ? 'empty' : 'latest', review: input.review !== false,
      tactical_review: tactical,
      ...(input.sequences === false && { sequences: false }), ...(input.model != null && { model: pilot.model }), ...(input.thinking != null && { thinking: structuredClone(input.thinking) }) };
    return {
      setup,
      settings: {
        seats: { steve: seat(steve, files.deck, setup.steve), opponent: seat(opponent, files.opponent, setup.opponent),
          ...(pod && { pod: podSeats.map(p => ({ ...seat(p.deck, p.file, p.ref), player: p.name })) }) },
        format: pod ? COMMANDER_POD_GAME : formatSpec.gameType, players: pod ? 4 : 2, game_format: format, starting_life: formatSpec.startingLife, opponent_pilot: { steven: 'Steven', brad: guest }[opponentPilot] ?? 'XMage',
        env_version: ENV_VERSION,
        prompt_sha256: promptSha, prompt_library_version: pinnedPrompts.library.version,
        inference_endpoint: pilot.endpoint ?? null,
        model: pilot.model, provider: pilot.provider, temperature: pilot.provider === 'local' ? temperature : null,
        thinking: pilot.thinking, max_tokens: pilot.maxTokens,
        deck_memory: { mode: memoryMode, deck_id: steve.deckId ?? null, branch: memoryBranch, revision: pinnedRevision },
        ...(acrossSeat && { opponent_brain: { provider: acrossPilot.provider, model: acrossPilot.model, inference_endpoint: acrossPilot.endpoint ?? null, temperature: acrossPilot.provider === 'local' ? temperature : null,
          thinking: acrossPilot.thinking, max_tokens: acrossPilot.maxTokens, deck_memory: { mode: acrossSeat.emptyMemory ? 'empty' : 'pinned', deck_id: opponent.deckId ?? null, branch: memoryBranch, revision: acrossRevision },
          knowledge_revisions: acrossSeat.library.map(({ id, revision }) => ({ id, revision })) } }),
        recall_config: recallConfig,
        prompt_mode: promptMode,
        retrieval_mode: retrievalMode,
        policy_mode: policyMode,
        sequences,
        tactical_review: tactical,
        knowledge_routing: knowledgeRouting,
        knowledge_revisions: library.map(({ id, revision }) => ({ id, revision })),
        rules: rules ? { effective: rulesData.effective } : null,
      },
      input: { mode: 'knowledge', run_mode: run, launch: true, file, rules, temperature, ...(opponentPilot !== 'xmage' && { opponent: opponentPilot }), ...(guest && guest !== 'Brad' && { opponent_name: guest }),
        tactical_review: tactical,
        calibration, paused: calibration || input.paused === true, review: calibration || input.review !== false },
      table: { format, deck: steve, opponent, files, ...(pod && { pod: podSeats.map(p => ({ deck: p.deck, file: p.file.file, name: p.name })), opponentName: botName(opponent, 1) }), pilot, ...(acrossSeat && { across: acrossSeat }), rulesData, library, emptyMemory: memoryMode === 'empty', memoryBranch, pinnedRevision, recallConfig, promptMode, retrievalMode, policyMode, knowledgeRouting, pinnedPrompts, promptSha, sequences },
    };
  }

  async function deal(input) {
    if (busy()) throw new Error('The Table is busy.');
    opening = true;
    openingCalibration = input.calibration === true;
    try {
      const match = await pin(input, false);
      return await magic.start(match.input, match.table);
    } finally { openingCalibration = false; opening = false; }
  }

  const INCOMPLETE_ENDS = ['stopped', 'decision_cap', 'bridge_errors', 'numeric_recovery_stopped', 'stalled', 'model_unreachable', 'seat_failed'];

  /** One game of a run: plays it, records it in run.games, and returns the record plus whether the run must halt. */
  async function playOne(run, match, extra = {}, first = null) {
    await magic.start(match.input, { ...match.table, batchId: run.id, ...(first && { first }) });
    const game = magic.current();
    run.current = game.id;
    if (run.kind === 'seats') table.playing(game.id);
    write(run);
    await game.done;
    // One seat's failure stops the other's loop too, so its own ending reads "stopped". The match block says what really broke.
    const broken = game.match?.status === 'incomplete' && game.match.failure_kind !== 'stopped' ? game.match.failure_kind : null;
    const end = broken ? broken === 'model' ? 'model_unreachable' : 'seat_failed' : game.result?.end_reason;
    const completed = game.status === 'finished' && Boolean(game.result?.winner) && Boolean(game.result?.events) &&
      !INCOMPLETE_ENDS.includes(end);
    const usage = totals => (totals?.prompt_tokens ?? 0) + (totals?.completion_tokens ?? 0);
    const record = { id: game.id, ...extra, status: completed ? 'completed' : 'interrupted',
      winner: completed ? game.result.winner : null, end: end ?? null, error: game.error,
      ...(game.filed && { filed: game.filed }),
      decisions: game.totals?.decisions ?? null, decision_tokens: usage(game.totals), planning_tokens: usage(game.totals?.planning),
      ...(game.steven && { opponent_decisions: game.steven.totals?.decisions ?? null, opponent_tokens: usage(game.steven.totals) + usage(game.steven.totals?.planning) }) };
    run.games.push(record);
    run.current = null;
    write(run);
    // A launch failure usually affects every remaining game, so the run stops and keeps the trace. A game that broke after
    // it was under way (2026-12-26_09-38-16, decision 465) is recorded and the run goes on, unless the next breaks too.
    const broke = game.status === 'failed';
    const previous = run.games.at(-2);
    // A model that stopped answering gets one more game, in case it was an outage; twice in a row ends the run.
    const gone = end === 'model_unreachable' && previous?.end === end;
    if (gone) run.error = `The model stopped answering in two games in a row: ${game.result?.model_error ?? game.match?.reason ?? 'no reply'}`;
    const halt = gone || end === 'numeric_recovery_stopped' || (broke && (!(record.decisions > 0) || previous?.status === 'interrupted'));
    return { record, halt };
  }

  async function finishRun(run, work) {
    try {
      await work();
      if (['running', 'stopping'].includes(run.status)) run.status = run.status === 'stopping' ? 'stopped' : 'finished';
    } catch (err) {
      run.status = 'interrupted';
      run.error = err.message;
    } finally {
      run.finished_at = new Date().toISOString();
      try { write(run); } finally { active = null; }
    }
  }

  function playBatch(run, match) {
    return finishRun(run, async () => {
      for (let i = 0; i < run.setup.count && run.status === 'running'; i++) {
        const { halt } = await playOne(run, match);
        if (halt) { run.status = 'interrupted'; break; }
        if (i + 1 < run.setup.count && run.status === 'running') await pause(1100);
      }
    });
  }

  /**
   * Pairings (2026-12-23, Brad): every multi-deck run is a list of (Steve deck, opponent deck) pairings, played in
   * order. A gauntlet is one Steve deck against many, a roulette many against one, a matrix every pair. Each pairing is
   * either best of N (it ends once a side has a majority of N; only completed games count, an interrupted one is
   * replayed, up to 2N games, after which it is left undecided) or a fixed number of games. With repeat, the list starts
   * over until Stop, each round adding fresh scores tagged with its round.
   */
  async function playPairing(run, match, score, index) {
    const bestOf = run.setup.best_of ?? null;
    const need = bestOf ? Math.floor(bestOf / 2) + 1 : Infinity;
    const limit = bestOf ? 2 * bestOf : run.setup.games;
    score.status = 'playing';
    write(run);
    while (run.status === 'running' && score.steve < need && score.opponent < need && score.games.length < limit) {
      if (run.games.length) await pause(1100);
      const { record, halt } = await playOne(run, match, { steve_deck: score.steve_ref, opponent: score.ref, match: index + 1, ...(score.round > 1 && { round: score.round }) });
      score.games.push(record.id);
      if (record.winner === 'steve') score.steve++;
      else if (record.winner === 'opponent') score.opponent++;
      write(run);
      if (halt) { run.status = 'interrupted'; break; }
    }
    score.status = !bestOf ? (score.games.length >= limit ? 'played' : 'undecided')
      : score.steve >= need ? 'won' : score.opponent >= need ? 'lost' : 'undecided';
    write(run);
  }

  function playPairings(run, matches) {
    const fresh = round => matches.map(({ score }) => ({ ...score, steve: 0, opponent: 0, games: [], status: 'pending', round }));
    return finishRun(run, async () => {
      for (let round = 1; run.status === 'running'; round++) {
        if (round > 1) { run.round = round; run.matches.push(...fresh(round)); write(run); }
        const offset = run.matches.length - matches.length;
        for (const [index, { match }] of matches.entries()) {
          if (run.status !== 'running') break;
          await playPairing(run, match, run.matches[offset + index], index);
        }
        if (!run.setup.repeat) break;
      }
    });
  }

  async function start(input) {
    if (busy()) throw new Error('The Table is busy.');
    opening = true;
    try {
      if ((Array.isArray(input.opponents) && input.opponents.length) || (Array.isArray(input.steves) && input.steves.length)) return await startPairings(input);
      const match = await pin(input, true);
      const run = { id: randomUUID(), status: 'running', started_at: new Date().toISOString(), current: null,
        setup: match.setup, settings: match.settings, games: [] };
      write(run);
      active = run;
      void playBatch(run, match).catch(console.error);
      return run;
    } finally { opening = false; }
  }

  async function startPairings(input) {
    const list = (many, one) => [...new Set((Array.isArray(many) && many.length ? many : [one]).filter(ref => typeof ref === 'string' && ref))];
    const steves = list(input.steves, input.steve);
    const refs = list(input.opponents, input.opponent);
    const bestOf = input.games != null && input.best_of == null ? null : Number(input.best_of ?? 3);
    const games = bestOf ? null : Number(input.games);
    if (!steves.length || steves.length > 30) throw new Error('Choose from 1 to 30 decks for Steve.');
    if (!refs.length || refs.length > 30) throw new Error('Choose from 1 to 30 opponents.');
    if (steves.length * refs.length > 144) throw new Error('A run holds at most 144 pairings.');
    if (bestOf != null && ![1, 3, 5, 7].includes(bestOf)) throw new Error('A pairing is best of 1, 3, 5 or 7.');
    if (games != null && (!Number.isInteger(games) || games < 1 || games > 100)) throw new Error('Choose from 1 to 100 games a pairing.');
    if (input.pod === true && input.format !== 'modern') throw new Error('A multi-deck run plays duels, not four-player pods.');
    if (refs.includes('mirror') || steves.includes('mirror')) throw new Error('Leave the mirror out of a multi-deck run.');
    // Every pairing is pinned up front (decks, model, prompts, knowledge), so the run is one fixed experiment.
    const matches = [];
    for (const steve of steves) for (const ref of refs) {
      const match = await pin({ ...input, pod: false, steve, opponent: ref, count: bestOf ?? games }, true);
      matches.push({ match, score: { ref, name: match.settings.seats.opponent.name, steve_ref: steve, steve_name: match.settings.seats.steve.name,
        steve: 0, opponent: 0, games: [], status: 'pending', round: 1 } });
    }
    const first = matches[0].match;
    const seatsOf = key => [...new Map(matches.map(m => [m.match.settings.seats[key].ref, m.match.settings.seats[key]])).values()];
    const run = { id: randomUUID(), status: 'running', started_at: new Date().toISOString(), current: null, round: 1,
      setup: { ...first.setup, steve: steves.length === 1 ? steves[0] : null, steves, opponent: null, opponents: refs,
        ...(bestOf ? { best_of: bestOf } : { games }), repeat: input.repeat === true, count: matches.length * (bestOf ?? games) },
      settings: { ...first.settings, seats: { steve: first.settings.seats.steve, steves: seatsOf('steve'), opponents: seatsOf('opponent') } },
      matches: matches.map(m => ({ ...m.score })), games: [] };
    write(run);
    active = run;
    void playPairings(run, matches).catch(console.error);
    return run;
  }

  /**
   * A match for two seats (seat-match.mjs): deal, score, and deal again until one has the majority. It is saved like any
   * other run, so the Table's Bench lists it. Void games stay in the record with the reason and are played again.
   */
  async function startMatch(input) {
    if (busy()) throw new Error('The Table is busy.');
    const bestOf = Number(input.best_of ?? 1);
    if (!BEST_OF.includes(bestOf)) throw new Error('A match is best of 1, 3, 5 or 7.');
    if (!['brad', 'steven'].includes(input.opponent_pilot)) throw new Error('A match needs someone in the chair across from Steve.');
    const twin = input.opponent_pilot === 'steven';   // Steve's reasoning in both chairs, so nobody has to sit down
    opening = true;
    try {
      const pinned = await pin({ ...input, run: 'benchmark' }, false);
      const { steve, opponent } = pinned.settings.seats;
      const guest = twin ? 'Steven' : pinned.setup.opponent_name ?? 'Brad';
      const players = { steve: playerCard(input.players?.steve), guest: playerCard(input.players?.guest) };
      if (players.steve && players.guest && players.steve.id === players.guest.id) throw new Error('One player can’t hold two chairs. Pick somebody else for one of them.');
      if (guest === 'Brad' && players.guest) players.guest.memory = 'off';   // a person remembers for themselves
      const agent = pinned.setup.provider === 'agent';
      const score = { ref: opponent.ref, name: opponent.name, steve_ref: steve.ref, steve_name: steve.name, steve: 0, opponent: 0, games: [], status: 'playing', round: 1 };
      const run = { id: randomUUID(), kind: 'seats', status: 'running', started_at: new Date().toISOString(), current: null,
        ...(players.steve && players.guest && { players }), setup: { ...pinned.setup, best_of: bestOf, count: bestOf, steves: [steve.ref], opponents: [opponent.ref] },
        settings: { ...pinned.settings, seats: { ...pinned.settings.seats, steves: [steve], opponents: [opponent] } },
        matches: [score], games: [], notes: [], talk: [] };
      const seats = createSeatMatch({ id: run.id, bestOf, onChange: () => { try { onMatch(); } catch { /* a viewer never stops a match */ } },
        // Brad just pressed Deal, so he is here for the first game. After that his page asks him, as an agent is asked.
        seats: { steve: { name: 'Steve', plays: pinned.settings.model, deck: steve.name, auto: !agent }, guest: { name: guest, deck: opponent.name, here: guest === 'Brad', ...(twin && { auto: true, plays: pinned.settings.opponent_brain?.model ?? pinned.settings.model }) } } });
      write(run);
      active = run;
      table = seats;
      talking = run;
      social = null;
      const told = story = { meant: [], asides: [] };
      if (memories && run.players) {
        const happened = [], names = { steve: 'Steve', guest }, format = pinned.setup.format === 'modern' ? 'Modern' : 'Commander';
        const heard = who => [...happened, ...run.talk.map(l => ({ type: 'talk', line: l.n, player: names[l.seat], text: l.text, round: l.round, game: bestOf > 1 ? l.number : null })), ...told.meant.filter(m => names[m.seat] === who).map(m => ({ type: 'intent', ...m }))];
        social = { of: names, happened, seats: memories.open({ game: run.id, label: `${bestOf > 1 ? `a best of ${bestOf}` : 'a duel'} of ${format}`, seats: ['steve', 'guest'].map(s => ({ seat: names[s], player: players[s] })), history: heard,
          onBack: ({ seat, note, because }) => told.asides.push({ type: 'came_back', at: new Date().toISOString(), seat, note, because }), onSaved: ({ seat, notes }) => told.asides.push({ type: 'looked_back', at: new Date().toISOString(), seat, notes }) }) };
        // Read with every question by a brain that goes through the reasoning. An agent playing direct is told when it sits down.
        const { seats: notes } = social;
        pinned.table.social = { steve: () => notes.recall('Steve'), ...(twin && { guest: () => notes.recall(guest) }),
          heard: line => void notes.notice({ text: line.text, kind: 'log', turn: `${run.current}/${line.turn ?? 0}/${line.active ?? ''}` }) };
      }
      // A key for each chair an agent has to come and sit in. Kept here only, never in the run's file or a view.
      seatKeys = Object.fromEntries([agent && 'steve', !twin && guest !== 'Brad' && 'guest'].filter(Boolean).map(s => [s, randomBytes(18).toString('base64url')]));
      Object.assign(talkHeard, { steve: 0, guest: 0 });
      const looking = social;
      void finishRun(run, () => playSeats(run, pinned, seats, score)).catch(console.error).finally(() => {
        seats.over(run.error ?? null);
        if (!looking || !seats.decided()) return;
        // The brains this server calls look back by themselves; an agent is asked by its own command (seat-client.mjs).
        const back = (seat, pilot) => looking.seats.reflect(looking.of[seat], pilot.call, { result: matchResult(seat), parse: text => parseReply(text).reply, log: m => console.log(`[memory] ${m}`) });
        void Promise.all([!agent && back('steve', pinned.table.pilot), twin && back('guest', pinned.table.across?.pilot ?? pinned.table.pilot)]).finally(() => tell(run, looking, told));
      });
      return run;
    } finally { opening = false; }
  }

  async function playSeats(run, pinned, seats, score) {
    let broken = 0;
    while (run.status === 'running' && !seats.decided()) {
      if (!await seats.seated() || run.status !== 'running') break;
      const { record } = await playOne(run, pinned, { steve_deck: score.steve_ref, opponent: score.ref, match: 1 }, starts(seats.view().games));
      const quiet = magic.current()?.quiet ?? null;
      if (social) {
        // The last blow lands after both seats stopped listening, so it comes from the end of the game's own log.
        const lines = [...magic.current()?.publicLines ?? [], ...(magic.current()?.result?.terminal?.ending?.events ?? []).map(text => ({ text, at: new Date().toISOString() }))];
        for (const l of lines) social.happened.push({ type: 'log', n: social.happened.length + 1, ...l, game: run.setup.best_of > 1 ? seats.view().number : null });
      }
      const why = voidReason(record, quiet);
      if (why) Object.assign(record, { status: 'interrupted', winner: null, void: why, ...(quiet && { quiet }) });
      seats.scored({ id: record.id, winner: record.winner, why, quiet, error: record.error });
      score.games.push(record.id);
      if (record.winner === 'steve') score.steve++;
      else if (record.winner === 'opponent') score.opponent++;
      write(run);
      if (why === 'stopped') { run.status = 'stopped'; break; }
      // One broken game is dealt again. Two in a row means the table itself needs a look.
      broken = why === 'broken' || why === 'no_winner' ? broken + 1 : 0;
      if (broken >= 2) { run.status = 'interrupted'; run.error = `Two games in a row broke: ${record.error ?? magic.current()?.result?.model_error ?? record.end ?? 'no winner'}`; }
    }
    score.status = seats.decided() ? (score.steve > score.opponent ? 'won' : 'lost') : 'undecided';
  }

  /** A seat says it has read how a game ended, or that it is ready for the next one. */
  function checkIn({ seat, heard: game = null, ready = false, talk = null } = {}) {
    if (!(seat in heard)) throw new Error('Say which seat is checking in: steve or guest.');
    if (Number.isInteger(talk) && talking) talkHeard[seat] = Math.max(talkHeard[seat], Math.min(talk, talking.talk.length));
    if (game != null) heard[seat] = String(game);
    if (ready === true) table?.checkIn(seat);
    return matchView();
  }

  /** An agent's word that something in the game or its prompts looked wrong. It changes no score. */
  function note({ seat, text } = {}) {
    if (!(seat in heard)) throw new Error('Say which seat is flagging: steve or guest.');
    const said = String(text ?? '').trim().slice(0, 1000);
    if (!said) throw new Error('Say what looked wrong.');
    if (active?.kind !== 'seats') throw new Error('There is no match to flag.');
    active.notes.push({ at: new Date().toISOString(), seat, game: active.current, text: said });
    write(active);
    return { flagged: active.notes.length };
  }

  /** The finished match as an episode file (episode.mjs), lines and private notes in the order they came. */
  function tell(run, looking, told) {
    if (!episodes || !looking) return;
    const { of, happened } = looking, stamp = e => e.at ?? '';
    const events = [...happened, ...run.talk.map(l => ({ type: 'talk', at: l.at, line: l.n, player: of[l.seat], text: l.text, round: l.round, game: run.setup.best_of > 1 ? l.number : null })), ...told.asides].sort((a, b) => stamp(a).localeCompare(stamp(b)));
    const score = run.matches[0], brains = { steve: run.settings.model, guest: run.settings.opponent_brain?.model ?? null };
    episodes.write({ id: run.id, kind: `${run.setup.best_of > 1 ? `a best of ${run.setup.best_of}` : 'a duel'} of ${run.setup.format === 'modern' ? 'Modern' : 'Commander'}`, format: run.setup.format, started_at: run.started_at, finished_at: run.finished_at ?? new Date().toISOString(),
      events: [...told.meant.map(m => ({ type: 'intent', ...m })), ...events], result: { winner: score.steve === score.opponent ? null : of[score.steve > score.opponent ? 'steve' : 'guest'], score: { [of.steve]: score.steve, [of.guest]: score.opponent } },
      cast: ['steve', 'guest'].map(s => ({ seat: of[s], id: run.players[s].id, name: run.players[s].name, app: run.players[s].app ?? null, model: brains[s], deck: s === 'steve' ? score.steve_name : score.name, commander: null })) });
  }

  /**
   * One seat says something to the other (seat-talk.mjs). It works between games and after the match, so both can say gg.
   * `intent` is what they meant by it. It is never put in the run or a view: only that seat's own look back sees it.
   */
  function say({ seat, text, intent = null } = {}) {
    if (!(seat in heard)) throw new Error('Say which seat is talking: steve or guest.');
    if (!talking) throw new Error('There is no match to talk in.');
    const match = table.view();
    if (talking.setup.provider !== 'agent') throw new Error('Steve is on his own brain in this match, and it can\'t hear the table.');
    const meant = intent == null || !String(intent).trim() ? null : spoken(intent);
    const line = addLine(talking.talk, { seat, name: match.seats[seat].name, text, game: match.current, number: match.number, round: match.current ? magic.across?.snapshot?.().seat?.turn ?? null : null });
    if (meant) story.meant.push({ seat, line: line.n, text: meant, at: line.at });
    void social?.seats.notice({ who: social.of[seat], text: line.text, turn: `${line.game}/${line.round}` });
    write(talking);
    try { onMatch(); } catch { /* a viewer never stops a match */ }
    return { said: line };
  }

  function matchResult(seat) {
    const m = table?.view(), other = seat === 'steve' ? 'guest' : 'steve';
    return m?.phase !== 'over' ? '' : m.score[seat] === m.score[other] ? 'The match stopped with nobody ahead.' : `The match is over. You ${m.score[seat] > m.score[other] ? 'won' : 'lost'} it, ${m.score[seat]} to ${m.score[other]}.`;
  }
  /**
   * What one seat's agent remembers about the other player and, once the match is over, what it may keep from it. `remember`
   * saves. The reasoning's own seat gets no `recall` here, because its prompts carry it already.
   */
  function memory({ seat, remember } = {}) {
    if (!(seat in heard)) throw new Error('Say which seat is looking back: steve or guest.');
    const who = social?.of[seat], over = table?.view().phase === 'over', agent = seat === 'steve' ? talking?.setup.provider === 'agent' : who !== 'Brad' && who !== 'Steven';
    const direct = social && agent && seat === 'guest';
    if (remember === undefined) return { recall: direct ? social.seats.first(who) : '', back: direct ? social.seats.back(who) : [], question: social && agent && over ? social.seats.question(who, { result: matchResult(seat) }) : null };
    if (!social || !agent) throw new Error('Nobody at that chair keeps memories.');
    if (!over) throw new Error('Look back once the match is over.');
    const out = social.seats.remember(who, remember, { result: matchResult(seat) });
    tell(talking, social, story);
    return out;
  }

  /** `talk` is the newest lines, or null when nobody in Steve's chair can hear them. */
  const matchView = () => ({ match: table?.view() ?? null, heard: { ...heard }, talk: talking?.setup.provider === 'agent' ? talking.talk.slice(-80) : null, talk_heard: { ...talkHeard } });

  /** Which chair a key opens, for mcp-seat.mjs. The newest match's keys still work once it is over, to read how it ended. */
  const seatOf = key => Object.keys(seatKeys).find(s => seatKeys[s] === key) ?? null;

  function stop() {
    if (!active) throw new Error('There is no active batch.');
    active.status = 'stopping';
    write(active);
    // Between games nobody is playing, so a match waiting for a seat ends now.
    if (active.kind === 'seats' && !active.current && table?.view().phase === 'waiting') table.over('Stopped.');
    return active;
  }

  /**
   * What to export for one run (2026-12-23, Brad: logs travel to the review machine on a flash drive): the run file and
   * every game folder it recorded that still exists, as names relative to the games directory.
   */
  function exportFiles(id) {
    if (!/^[0-9a-f-]{36}$/u.test(String(id))) throw new Error('Choose a run to export.');
    const file = path.join(runDir(), id + '.json');
    if (!fs.existsSync(file)) throw new Error('That run is not on this machine.');
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    const games = run.games.map(g => g.id).filter(g => /^[\w.-]+$/u.test(g) && fs.existsSync(path.join(directory(), g)));
    return { cwd: directory(), names: [path.join('commander-runs', id + '.json'), ...games], label: `run-${run.started_at.slice(0, 16).replace(/[:T]/gu, '-')}-${id.slice(0, 8)}` };
  }

  return { deal, start, startMatch, seatKeys: () => ({ ...seatKeys }), seatOf, checkIn, note, say, memory, matchView, stop, list, busy, exportFiles, isActive: () => Boolean(active) || opening,
    isCalibrating() {
      const game = magic.current();
      return openingCalibration || Boolean(game?.busy && game.opts?.calibration);
    } };
}
