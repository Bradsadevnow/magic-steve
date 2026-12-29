import test from 'node:test';
import { loadRules } from '../server/magic/rules.mjs';   // rules are on by default when built (2026-12-20)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCommanderRuns } from '../server/magic/commander-runs.mjs';

test('Commander batch pins both lists, stops at a game boundary, and persists its result', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-commander-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deck = { id: 'elf', deckId: 'workshop:elf', name: 'Elven Empire', version: 1, draft: { commander: 'Lathril' } };
  const input = { steve: 'elf-v1', opponent: 'mirror', count: 2, provider: 'local', temperature: 0.2 };
  let game;
  let finish;
  let launches = 0;
  let currentRevision = 0;
  const deps = {
    directory: () => root,
    workshop: { commanderChoices: () => [], resolveCommander: () => deck },
    pinPilot: async provider => ({ provider, model: 'Test Gemma', thinking: true, maxTokens: 4096 }),
    snapshotKnowledge: () => [{ id: 'elves', revision: 2 }],
    readDeckMemory: args => {
      assert.deepEqual(args, { deckId: 'workshop:elf', branch: 'main' });
      return { revision: currentRevision };
    },
    prepare: () => {
      const file = path.join(root, 'elf.dck');
      fs.writeFileSync(file, 'Elf deck');
      return file;
    },
    magic: {
      current: () => game,
      async start(input, table) {
        launches++;
        assert.deepEqual(table.library, [{ id: 'elves', revision: 2 }]);
        assert.equal(table.files.deck.sha256, table.files.opponent.sha256);
        assert.equal(table.pilot.model, 'Test Gemma');
        if (input.run_mode === 'coaching') {
          assert.equal(input.file, !input.calibration);
          return table;
        }
        assert.equal(input.run_mode, 'benchmark');
        assert.equal(input.file, false);
        assert.equal(table.emptyMemory, false);
        assert.equal(table.pinnedRevision, 4);
        game = { id: 'test-game', busy: true, done: new Promise(resolve => {
          finish = () => {
            Object.assign(game, { busy: false, status: 'finished',
              result: { end_reason: 'player_dead', winner: 'opponent', events: 1 },
              totals: { decisions: 5, completion_tokens: 20, planning: { prompt_tokens: 12 } } });
            resolve();
          };
        }) };
      },
    },
  };
  const runs = createCommanderRuns(deps);
  const untrained = await runs.deal(input);
  assert.equal(untrained.emptyMemory, true);
  assert.equal(untrained.pinnedRevision, 0);
  currentRevision = 4;
  const run = await runs.start({ ...input, run: 'benchmark', memory: 'empty', memory_branch: 'old-experiment', memory_revision: 1 });
  currentRevision = 5;
  await assert.rejects(runs.deal(input), /busy/);
  runs.stop();
  assert.equal(runs.list()[0].status, 'stopping');
  finish();
  for (let i = 0; i < 20 && runs.busy(); i++) await delay(10);
  const [stored] = createCommanderRuns(deps).list();
  assert.equal(stored.id, run.id);
  assert.equal(stored.status, 'stopped');
  assert.equal(launches, 2);
  assert.deepEqual(stored.setup, { format: 'commander', ...input, opponent_pilot: 'xmage', run: 'benchmark', rules: Boolean(loadRules()), shared: true, deck_memory: 'latest', review: true, tactical_review: 'both' });
  assert.equal(stored.settings.tactical_review, 'both');
  assert.deepEqual(stored.settings.deck_memory, { mode: 'pinned', deck_id: 'workshop:elf', branch: 'main', revision: 4 });
  assert.deepEqual(stored.settings.knowledge_revisions, [{ id: 'elves', revision: 2 }]);
  assert.equal(stored.games.length, 1);
  assert.equal(stored.games[0].status, 'completed');
  assert.equal(stored.games[0].decision_tokens, 20);
  assert.equal(stored.games[0].planning_tokens, 12);
  assert.ok(stored.settings.recall_config, 'pinned recall_config is recorded on run settings');
  assert.equal(stored.settings.recall_config.algorithm, 'situated');

  // deck_memory "empty" plays without the deck's memory although it has revision 5 (2026-12-15).
  const empty = await runs.deal({ ...input, deck_memory: 'empty' });
  assert.equal(empty.emptyMemory, true);
  assert.equal(empty.pinnedRevision, 0);
  await runs.deal({ ...input, calibration: true });
  assert.equal((await runs.deal(input)).pinnedRevision, 5, 'latest stays the default');
});

test('a batch reads one knowledge snapshot for every game, so learning mid-batch can\'t change an arm (M-17)', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-commander-freeze-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deck = { id: 'precon-elf', deckId: 'stock:elven-empire', name: 'Elven Empire', version: 'stock', draft: { commander: 'Lathril' } };
  let revision = 2;
  let snapshots = 0;
  let memoryRevision = 3;
  const recallConfig = { promptMode: 'modular', context: { decisionMemories: 4 } };
  const seen = [];
  let game = null;
  const runs = createCommanderRuns({
    directory: () => root,
    workshop: { commanderChoices: () => [], resolveCommander: () => deck,
      openStock: () => ({ id: 'elf' }) },
    pinPilot: async provider => ({ provider, model: 'Test', thinking: false, maxTokens: 4096 }),
    snapshotKnowledge: () => { snapshots++; return [{ id: 'k_pressure', revision }]; },
    readDeckMemory: ({ deckId }) => {
      assert.equal(deckId, 'workshop:elf');
      return { revision: memoryRevision };
    },
    getRecallConfig: () => recallConfig,
    prepare: () => { const file = path.join(root, 'elf.dck'); fs.writeFileSync(file, 'Elf deck'); return file; },
    magic: {
      current: () => game,
      async start(input, table) {
        assert.equal(input.run_mode, 'autonomous');
        assert.equal(input.file, true, 'file each completed practice game');
        assert.equal(table.deck.deckId, 'workshop:elf');
        assert.equal(table.deck.version, 'stock');
        assert.equal(table.opponent, table.deck);
        assert.equal(table.pinnedRevision, 3);
        assert.equal(table.recallConfig.context.decisionMemories, 4);
        assert.ok(table.pinnedPrompts.planning);
        seen.push(table);
        revision += 1;   // a reviewed practice game teaches knowledge while the batch runs
        memoryRevision += 1;
        recallConfig.context.decisionMemories += 1;
        game = { id: `g${seen.length}`, busy: false, status: 'finished', done: Promise.resolve(),
          filed: { ok: true, exchangeId: seen.length },
          result: { end_reason: 'player_dead', winner: 'opponent', events: 1 }, totals: { decisions: 1 } };
      },
    },
  });
  const run = await runs.start({ steve: 'elf-v1', opponent: 'mirror', count: 2, run: 'autonomous', provider: 'local', temperature: 0.2 });
  for (let i = 0; i < 300 && runs.busy(); i++) await delay(10);   // the batch rests 1.1 s between games
  assert.deepEqual(seen.map(table => table.library.map(n => n.revision)), [[2], [2]], 'both games read the original revision');
  assert.equal(seen[0].pinnedPrompts, seen[1].pinnedPrompts);
  assert.match(run.settings.prompt_sha256, /^[a-f0-9]{64}$/u);
  assert.equal(snapshots, 1);
  assert.deepEqual(runs.list()[0].games.map(({ filed }) => filed.exchangeId), [1, 2]);
});

test('a four-player pod pins two more stock decks, never Steve\'s or the chosen opponent\'s, and names every bot', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-commander-pod-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const decks = {
    elves: { id: 'elves', deckId: 'workshop:elves', name: 'Elven Empire', version: 1, draft: { commander: 'Lathril, Blade of the Elves' } },
    prossh: { id: 'p', name: 'Power Hungry', version: 'stock', draft: { commander: 'Prossh, Skyraider of Kher' } },
    ob: { id: 'o', name: 'Sworn to Darkness', version: 'stock', draft: { commander: 'Ob Nixilis, Captive Kingpin' } },
    meren: { id: 'm', name: 'Devour for Power', version: 'stock', draft: { commander: 'The Gitrog Monster' } },
  };
  const choices = Object.keys(decks).map(ref => ({ ref, source: 'stock' }));
  let seated = null;
  const runs = createCommanderRuns({
    directory: () => root, random: () => 0,
    workshop: { commanderChoices: () => choices, resolveCommander: ref => decks[ref] },
    pinPilot: async provider => ({ provider, model: 'Test Gemma', thinking: false, maxTokens: 4096 }),
    snapshotKnowledge: () => [], readDeckMemory: () => ({ revision: 0 }),
    prepare: deck => { const file = path.join(root, `${deck.id}.dck`); fs.writeFileSync(file, deck.name); return file; },
    magic: { current: () => null, async start(input, table) { seated = { input, table }; return table; } },
  });
  await runs.deal({ steve: 'elves', opponent: 'prossh', provider: 'local', pod: true });
  const { table } = seated;
  assert.deepEqual(table.pod.map(p => p.deck.name), ['Sworn to Darkness', 'Devour for Power'], 'random picks skip the seated decks');
  assert.deepEqual([table.opponentName, ...table.pod.map(p => p.name)], ['ProsshMage1', 'ObMage2', 'GitrogMage3']);
  assert.ok(table.pod.every(p => fs.existsSync(p.file)), 'each bot list is frozen to a file');
  await assert.rejects(runs.deal({ steve: 'elves', opponent: 'prossh', provider: 'local', pod: true, opponent_pilot: 'steven' }), /XMage bots only/u);
  await runs.deal({ steve: 'elves', opponent: 'prossh', provider: 'local' });
  assert.equal(seated.table.pod, undefined, 'a duel is still a duel');
});

// Gauntlet (2026-12-23, Brad: Jund against eight Modern decks, two out of three): each opponent in turn, a match ends
// at a majority, interrupted games are replayed but don't score, and every match is pinned before the first game.
function gauntletDeps(root, script) {
  const decks = Object.fromEntries(['jund', 'scales', 'tempo', 'burn'].map(id =>
    [id, { id, deckId: `workshop:${id}`, name: id[0].toUpperCase() + id.slice(1), version: 1, draft: { commander: '', format: 'modern' } }]));
  const played = [];
  let game = null;
  return { played, deps: {
    directory: () => root, pause: async () => {},
    workshop: { deckChoices: () => [], resolveDeck: ref => decks[ref] },
    pinPilot: async provider => ({ provider, model: 'Test Gemma', thinking: false, maxTokens: 4096 }),
    snapshotKnowledge: () => [],
    readDeckMemory: () => ({ revision: 7 }),
    prepare: deck => { const file = path.join(root, deck.id + '.dck'); fs.writeFileSync(file, deck.id); return file; },
    magic: {
      current: () => game,
      async start(input, table) {
        assert.equal(input.file, false, 'benchmark games are never filed');
        assert.equal(table.emptyMemory, true, 'deck memory empty');
        const outcome = script.shift();
        played.push(`${table.deck.id === 'jund' ? '' : table.deck.id + '>'}${table.opponent.id}:${outcome}`);
        if (outcome === 'broke' || outcome === 'no launch') {
          game = { id: `g${played.length}`, busy: false, status: 'failed', error: 'no reply', totals: { decisions: outcome === 'broke' ? 465 : 0 }, done: Promise.resolve() };
          return;
        }
        const result = outcome === 'dead' ? { end_reason: 'model_unreachable', winner: null, events: 1, model_error: 'Your API key has expired.' } : outcome === 'stalled' ? { end_reason: 'stalled', winner: 'unknown', events: 1 }
          : { end_reason: outcome === 'win' ? 'game_over' : 'player_dead', winner: outcome === 'win' ? 'steve' : 'opponent', events: 1 };
        game = { id: `g${played.length}`, busy: false, status: 'finished', result, totals: { decisions: 3 }, done: Promise.resolve() };
      },
    },
  } };
}

test('a gauntlet plays each opponent best of three, stops a match at two wins, and replays an interrupted game', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-gauntlet-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // scales: win, win (2-0, no third game). tempo: loss, stalled (replayed), win, loss (1-2). burn: win, loss, win (2-1).
  const { played, deps } = gauntletDeps(root, ['win', 'win', 'loss', 'stalled', 'win', 'loss', 'win', 'loss', 'win']);
  const runs = createCommanderRuns(deps);
  const run = await runs.start({ format: 'modern', steve: 'jund', opponents: ['scales', 'tempo', 'burn'], best_of: 3,
    run: 'benchmark', deck_memory: 'empty', provider: 'local', temperature: 0.2, count: 10 });
  assert.equal(run.setup.best_of, 3);
  assert.deepEqual(run.setup.opponents, ['scales', 'tempo', 'burn']);
  for (let i = 0; i < 100 && runs.busy(); i++) await delay(50);
  assert.deepEqual(played, ['scales:win', 'scales:win', 'tempo:loss', 'tempo:stalled', 'tempo:win', 'tempo:loss', 'burn:win', 'burn:loss', 'burn:win']);
  const [stored] = createCommanderRuns(deps).list();
  assert.equal(stored.status, 'finished');
  assert.deepEqual(stored.matches.map(m => [m.ref, m.steve, m.opponent, m.status, m.games.length]),
    [['scales', 2, 0, 'won', 2], ['tempo', 1, 2, 'lost', 4], ['burn', 2, 1, 'won', 3]]);
  assert.equal(stored.games[3].status, 'interrupted');
  assert.equal(stored.games[3].opponent, 'tempo');
  assert.deepEqual(stored.settings.seats.opponents.map(s => s.name), ['Scales', 'Tempo', 'Burn']);
  assert.equal(stored.settings.deck_memory.mode, 'empty');
});

test('a game that breaks under way is replayed and the run goes on; a failed launch or two breaks in a row stop it', async t => {
  const go = async script => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-gauntlet-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { played, deps } = gauntletDeps(root, script);
    const runs = createCommanderRuns(deps);
    await runs.start({ format: 'modern', steve: 'jund', opponents: ['scales', 'tempo'], best_of: 3, run: 'benchmark', deck_memory: 'empty', provider: 'local', temperature: 0.2, count: 10 });
    for (let i = 0; i < 100 && runs.busy(); i++) await delay(50);
    return { played, stored: createCommanderRuns(deps).list()[0] };
  };
  const kept = await go(['win', 'broke', 'win', 'win', 'broke', 'win']);
  assert.equal(kept.stored.status, 'finished');
  assert.deepEqual(kept.stored.matches.map(m => [m.steve, m.status, m.games.length]), [[2, 'won', 3], [2, 'won', 3]]);
  assert.equal((await go(['win', 'broke', 'broke', 'win'])).stored.status, 'interrupted');
  // A model that stops answering (2026-12-29): one such game is replayed and scores nothing, two in a row stop the run and say why.
  const blip = await go(['win', 'dead', 'win', 'win', 'dead', 'win']);
  assert.equal(blip.stored.status, 'finished');
  assert.deepEqual(blip.stored.matches.map(m => [m.steve, m.opponent, m.status]), [[2, 0, 'won'], [2, 0, 'won']]);
  const gone = await go(['win', 'dead', 'dead', 'win']);
  assert.equal(gone.stored.status, 'interrupted');
  assert.equal(gone.played.length, 3);
  assert.match(gone.stored.error, /stopped answering in two games in a row: Your API key has expired/u);
  const launch = await go(['no launch', 'win']);
  assert.equal(launch.stored.status, 'interrupted');
  assert.equal(launch.played.length, 1);
});

test('a gauntlet refuses an even match length, a pod and the mirror', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-gauntlet-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs = createCommanderRuns(gauntletDeps(root, []).deps);
  const base = { format: 'modern', steve: 'jund', opponents: ['scales'], run: 'benchmark', provider: 'local', temperature: 0.2, count: 1 };
  await assert.rejects(runs.start({ ...base, best_of: 2 }), /best of 1, 3, 5 or 7/);
  await assert.rejects(runs.start({ ...base, format: 'commander', pod: true }), /pods/);
  await assert.rejects(runs.start({ ...base, opponents: ['mirror'] }), /mirror/);
  assert.equal(runs.busy(), false);
});

// Pairings (2026-12-23, Brad): a roulette is many Steve decks against one, a matrix every pair, and either can play a
// fixed number of games a pairing or repeat until stopped.
test('a roulette plays each of Steve\'s decks against the one opponent, and a matrix plays every pair in order', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-roulette-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = { format: 'modern', run: 'benchmark', deck_memory: 'empty', provider: 'local', temperature: 0.2 };
  const roulette = gauntletDeps(root, ['win', 'loss', 'stalled', 'win']);
  let runs = createCommanderRuns(roulette.deps);
  const run = await runs.start({ ...base, steves: ['jund', 'burn', 'scales'], opponents: ['tempo'], best_of: 1 });
  assert.equal(run.setup.steve, null);
  assert.deepEqual(run.setup.steves, ['jund', 'burn', 'scales']);
  assert.equal(run.setup.count, 3);
  for (let i = 0; i < 100 && runs.busy(); i++) await delay(20);
  assert.deepEqual(roulette.played, ['tempo:win', 'burn>tempo:loss', 'scales>tempo:stalled', 'scales>tempo:win']);
  let [stored] = createCommanderRuns(roulette.deps).list();
  assert.deepEqual(stored.matches.map(m => [m.steve_ref, m.ref, m.steve, m.opponent, m.status]),
    [['jund', 'tempo', 1, 0, 'won'], ['burn', 'tempo', 0, 1, 'lost'], ['scales', 'tempo', 1, 0, 'won']]);
  assert.deepEqual(stored.settings.seats.steves.map(s => s.name), ['Jund', 'Burn', 'Scales']);
  assert.deepEqual(stored.games.map(g => g.steve_deck), ['jund', 'burn', 'scales', 'scales']);

  const matrix = gauntletDeps(root, ['win', 'loss', 'loss', 'loss', 'win', 'win', 'loss', 'win']);
  runs = createCommanderRuns(matrix.deps);
  await runs.start({ ...base, steves: ['jund', 'burn'], opponents: ['tempo', 'scales'], games: 2 });
  for (let i = 0; i < 100 && runs.busy(); i++) await delay(20);
  assert.deepEqual(matrix.played, ['tempo:win', 'tempo:loss', 'scales:loss', 'scales:loss', 'burn>tempo:win', 'burn>tempo:win', 'burn>scales:loss', 'burn>scales:win']);
  [stored] = createCommanderRuns(matrix.deps).list().filter(r => r.setup.games);
  assert.equal(stored.setup.games, 2);
  assert.equal(stored.setup.best_of, undefined);
  assert.deepEqual(stored.matches.map(m => [m.steve, m.opponent, m.status]), [[1, 1, 'played'], [0, 2, 'played'], [2, 0, 'played'], [1, 1, 'played']]);
});

test('a repeating run starts its pairings over until stopped, and a run refuses too many pairings', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-repeat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { played, deps } = gauntletDeps(root, Array(50).fill('win'));
  deps.pause = () => delay(1); // the fake games settle in microtasks; let the test's timers run between them
  const runs = createCommanderRuns(deps);
  const base = { format: 'modern', run: 'benchmark', deck_memory: 'empty', provider: 'local', temperature: 0.2 };
  await assert.rejects(runs.start({ ...base, steves: Array.from({ length: 13 }, (_, i) => 's' + i), opponents: Array.from({ length: 12 }, (_, i) => 'o' + i) }), /144 pairings/);
  await assert.rejects(runs.start({ ...base, steves: ['jund'], opponents: ['tempo'], games: 0 }), /1 to 100 games/);
  await runs.start({ ...base, steves: ['jund', 'burn'], opponents: ['tempo'], best_of: 1, repeat: true });
  for (let i = 0; i < 200 && played.length < 5; i++) await delay(5);
  runs.stop();
  for (let i = 0; i < 100 && runs.busy(); i++) await delay(20);
  const [stored] = createCommanderRuns(deps).list();
  assert.equal(stored.status, 'stopped');
  assert.ok(stored.round >= 3, 'played into a third round');
  assert.deepEqual(stored.matches.slice(0, 4).map(m => [m.steve_ref, m.round]), [['jund', 1], ['burn', 1], ['jund', 2], ['burn', 2]]);
  assert.equal(stored.games.find(g => g.round === 2)?.steve_deck, 'jund');
});
