// Tuning after a pod game where Steve was overrun (Brad, 2026-12-22): defense moments that follow a threat while it
// builds, meaning search that says when it can't run, and memories that come up only where their conditions hold.
// Synthetic games and sandbox databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JUDGMENT_WORDS, MOMENTS_VERSION, momentsFromRecords, ownWords } from '../server/magic/moments.mjs';
import { checkApplicability, describeApplicability, normalizeApplicability } from '../server/memory-applicability.mjs';
import { momentText, overBudget, pickForReflection } from '../server/magic/reflection.mjs';

const creature = (name, power, toughness = power, extra = {}) => ({ id: `p${name}`, name, power: String(power), toughness: String(toughness), card_types: ['Creature'], ...extra });
const seat = (name, life, battlefield = [], extra = {}) => ({ name, life, battlefield, hand_size: 2, ...extra });
const row = (n, turn, active, message, board, extra = {}) => ({ n, turn, context: `T${turn} Precombat Main (${active})`, message, decided_by: 'steve',
  visible_state: { board }, attempts: [{ result: 'ok', parsed: { choice: 'no', why: 'hold' }, move: { args: { choice: 'no' } } }], ...extra });
const events = (n, active, lines) => ({ at_decision: n, event_count: lines.length, history: `Turn ${n} (${active}):\n  Combat Damage:\n${lines.map(l => `    - ${l}`).join('\n')}\n` });

// Four rounds in a pod: Edgar's board grows while Steve's stays empty; Edgar's attacks get through; Steve gains life too.
function overrun() {
  const me = (life, bf = []) => seat('Steve', life, bf, { is_you: true });
  const edgar = n => seat('EdgarMage2', 40, Array.from({ length: n }, (_, i) => creature(`Vampire${i}`, 2)));
  const quiet = seat('SaheeliMage1', 40, []);
  const decisions = [
    row(1, 3, 'Steve', 'Play spells and abilities', [me(40), edgar(2), quiet]),
    row(2, 4, 'Steve', 'Play spells and abilities', [me(36), edgar(4), quiet]),
    row(3, 5, 'Steve', 'Play spells and abilities', [me(30), edgar(6), quiet]),
    row(4, 5, 'EdgarMage2', 'Select blockers', [me(30, [creature('Felothar the Steadfast', 0, 5)]), edgar(8), quiet], {
      context: 'T5 Combat/Declare Blockers (EdgarMage2)', choices: [{ id: 'pFelothar the Steadfast', name: 'Felothar the Steadfast', choice_type: 'blocker' }],
      incoming_attackers: [creature('Vampire0', 2), creature('Vampire1', 2), creature('Vampire2', 2)],
      attempts: [{ result: 'ok', parsed: { why: 'block the biggest' }, move: { args: { blockers: 'pFelothar the Steadfast:pVampire0' } } }] }),
    row(5, 6, 'Steve', 'Play spells and abilities', [me(25, [creature('Felothar the Steadfast', 0, 5)]), edgar(8), quiet]),
  ];
  // An event delta is logged at the decision that follows it: the combat after the block at #4 shows up at #5.
  const evs = [
    events(3, 'EdgarMage2', ['Steve lost 2 life', 'Steve lost 4 life']),
    events(5, 'EdgarMage2', ['Steve lost 6 life', 'Steve lost 6 life', 'Steve lost 4 life', 'Steve gained 3 life']),
  ];
  return momentsFromRecords({ meta: { id: 'g', env_version: 75 }, result: { winner: 'opponent', end_reason: 'player_dead', terminal: { final_life: { life: [{ seat: 'Steve', life: 0 }] }, ending: { events: ['Steve lost the game'] } } },
    decisions, events: evs });
}

test('a board gap is found when it opens and followed turn by turn, long before lethal', () => {
  const found = overrun();
  assert.equal(found.version, MOMENTS_VERSION);
  const gap = found.moments.find(m => m.kind === 'board_gap');
  assert.ok(gap, 'the gap is a moment');
  assert.equal(gap.turn, 3, 'it opens at 4 power ahead (the library\'s behind-on-board line) with Steve at 40, not at lethal');
  assert.deepEqual(gap.facts.turns.map(t => [t.turn, t.their_creatures, t.your_creatures]), [[3, 2, 0], [4, 4, 0], [5, 6, 0], [6, 8, 1]]);
  assert.equal(gap.facts.turns.some(t => t.their_power_reaches_your_life), false, 'lethal is a fact on a row, never the trigger');
  assert.doesNotMatch(ownWords(gap.summary), JUDGMENT_WORDS);
  assert.ok(!found.moments.some(m => m.kind === 'board_gap' && m.opponent === 'SaheeliMage1'), 'an empty board is no gap');
});

test('each block he makes is a moment: the attackers, what blocked what, and what that combat cost', () => {
  const block = overrun().moments.find(m => m.kind === 'under_attack');
  assert.equal(block.opponent, 'EdgarMage2');
  assert.deepEqual(block.facts.blocks, ['Felothar the Steadfast → Vampire0']);
  assert.equal(block.facts.attackers.length, 3);
  assert.equal(block.facts.combat_life_lost, 16);
  assert.match(block.summary, /You declared Felothar the Steadfast → Vampire0; you lost 16 life/u);
});

test('damage taken is counted apart from life gained, so lifegain cannot hide a round of punishment', () => {
  const rounds = overrun().moments.filter(m => m.kind === 'damage_taken');
  assert.equal(rounds.length, 1, 'only the round that reached a quarter of his starting life');
  assert.deepEqual([rounds[0].facts.taken, rounds[0].facts.gained, rounds[0].facts.net], [16, 3, -13]);
  assert.deepEqual(rounds[0].facts.by_seat, { EdgarMage2: { combat: 16, other: 0 } });
});

test('defense moments against one seat are one episode', () => {
  const [episode] = overrun().episodes;
  assert.equal(episode.name, "EdgarMage2's side of the table");
  assert.deepEqual([...new Set(episode.moments.map(id => overrun().moments.find(m => m.id === id).kind))].sort(), ['board_gap', 'damage_taken', 'under_attack']);
});

test('conditions come from a fixed vocabulary; unknown words are dropped and listed, never guessed', () => {
  const dropped = [];
  assert.deepEqual(normalizeApplicability({ all: ['early game', 'when sad'], none: ['early_game', 'behind_on_board'], decision_types: ['mulligan', 'vibes'] }, dropped),
    { all: ['early_game'], none: ['behind_on_board'], decision_types: ['mulligan'] });
  assert.deepEqual(dropped, ['when_sad', 'vibes']);
  assert.equal(normalizeApplicability({}), null);
  assert.equal(normalizeApplicability('not json'), null);
  assert.equal(describeApplicability({ all: ['mana_short'], none: ['early_game'] }), 'when mana short · not when early game');
});

test('the same turns named in prose, different conditions: each memory comes up only where it applies', () => {
  const develop = { all: ['early_game'] };                       // "Develop mana during turns 1–3"
  const recover = { all: ['mana_short'], none: ['early_game'] };  // "If you failed to develop mana during turns 1–3, recover"
  const turn2 = { tags: ['early_game'], decisionType: 'priority' };
  const turn6Short = { tags: ['mid_game', 'mana_short'], decisionType: 'priority' };
  assert.equal(checkApplicability(develop, turn2).ok, true);
  assert.equal(checkApplicability(recover, turn2).ok, false);
  assert.equal(checkApplicability(develop, turn6Short).ok, false);
  assert.equal(checkApplicability(recover, turn6Short).ok, true);
  assert.deepEqual(checkApplicability(develop, { tags: null, decisionType: 'priority' }), { ok: false, reason: 'situation_unknown', detail: 'board not read' }, 'unknown never means any');
  assert.equal(checkApplicability({ decision_types: ['declare_blockers'] }, { tags: [], decisionType: 'priority' }).reason, 'not_applicable');
  assert.equal(checkApplicability({ decision_types: ['declare_blockers'] }, { tags: [], decisionType: 'planning' }).ok, true, 'a plan looks ahead to every decision');
  assert.deepEqual(checkApplicability(null, turn2), { ok: true, unconditioned: true });
});

function sandbox(t, { model = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-applies-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  for (const f of ['sse.js', 'card-mentions.js']) fs.copyFileSync(path.resolve('public/js', f), path.join(root, 'public/js', f));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  // The sandbox's server resolves packages (sqlite-vec, the embedding library) from the repo's node_modules.
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  if (model) fs.cpSync(model, path.join(root, 'data', 'embedding-model'), { recursive: true });
  let cleanup = null;
  t.after(() => {
    try { cleanup?.(); } catch { /* ignore */ }
    fs.unlinkSync(path.join(root, 'node_modules'));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { root, load: rel => import(pathToFileURL(path.join(root, 'server', rel)).href), onCleanup: fn => { cleanup = fn; } };
}

test('recall filters by conditions before ranking, records why, and keeps conditions through snapshots and merges', async t => {
  const { load, onCleanup } = sandbox(t);
  const memory = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  const { getDeckMemoryRevision } = await load('deck-memory.mjs');
  memory.initMemoryStore();
  onCleanup(() => memory.closeMemoryStore());
  const deckId = 'workshop:abzan';
  const admit = (key, fact, applicability) => memory.admitFact({ key, fact, category: 'game_plan', provenance: 'steve_self', deckId, memoryBranch: 'main', applicability });
  const develop = admit('develop_mana', 'Steve believes developing mana comes first in the opening turns.', { all: ['early_game'] });
  const recover = admit('recover_mana', 'Steve believes a slow mana start calls for recovery before threats.', { all: ['mana_short'], none: ['early_game'] });
  const open = admit('any_time', 'Steve believes Felothar wins through toughness.', null);
  const recall = tags => searchMemories('mana', null, null, null, { deckId, memoryBranch: 'main', situated: { decisionType: 'priority', tags, visibleCards: [] } });
  const early = recall(['early_game']);
  assert.ok(early.filteredOut.some(f => f.id === recover.id && f.reason === 'not_applicable' && f.detail === 'needs mana_short'));
  assert.ok(!early.filteredOut.some(f => f.id === develop.id));
  assert.equal(early.unconditioned, 1, 'the unconditioned memory is counted');
  const short = recall(['mid_game', 'mana_short']);
  assert.ok(short.filteredOut.some(f => f.id === develop.id && f.detail === 'needs early_game'));
  assert.ok(recall(['early_game', 'mana_short']).filteredOut.some(f => f.id === recover.id && f.detail === 'not when early_game'), 'the none list bites');
  const unread = recall(null);
  assert.deepEqual(unread.filteredOut.filter(f => f.reason === 'situation_unknown').map(f => f.id).sort(), [develop.id, recover.id].sort());
  assert.equal(early.meaning.used, false);
  assert.match(early.meaning.reason, /no query embedding|embedding model missing|vector search unavailable/u, 'the fallback to words says why');

  const { items } = getDeckMemoryRevision({ deckId });
  assert.deepEqual(JSON.parse(items.find(i => i.fact_id === develop.id).applicability_json), { all: ['early_game'], none: [], decision_types: [] }, 'a pinned revision keeps conditions');
  assert.throws(() => memory.mergeMemoryRows(memory.getDb(), [develop.id, recover.id], 'merged'), /apply in different situations/u);
  assert.ok(open.id);
});

test('a tactic that names no card comes up wherever its conditions hold; one that names a card still needs that card in view', async t => {
  const { load, onCleanup } = sandbox(t);
  const memory = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  memory.initMemoryStore();
  onCleanup(() => memory.closeMemoryStore());
  const deckId = 'workshop:abzan';
  const admit = (key, fact, applicability, cardNames = []) => memory.admitFact({ key, fact, category: 'tactics', provenance: 'steve_self', deckId, memoryBranch: 'main', applicability, cardNames });
  // The Felothar lesson #463 as it should have been saved: no card in its wording, so no card tag.
  const snowball = admit('cheap_blockers', 'When life is falling and opponents go wide, deploy the cheap blockers first.', { all: ['behind_on_board', 'life_falling'] });
  const grazer = admit('grazer_early', 'Steve believes Arboreal Grazer is a fine early blocker.', { all: ['behind_on_board'] }, ['Arboreal Grazer']);
  const bare = admit('bare_tactic', 'Steve believes holding blockers back is usually right.', null);
  const recall = tags => searchMemories('blockers', null, null, null, { deckId, memoryBranch: 'main', situated: { decisionType: 'priority', tags, visibleCards: ['Felothar the Steadfast'], applicability: true }, recallConfig: { algorithm: 'situated' } });
  const falling = recall(['behind_on_board', 'life_falling']);
  const out = id => falling.filteredOut.find(f => f.id === id)?.reason;
  assert.equal(out(snowball.id), undefined, 'the situation alone brings it up');
  assert.equal(out(grazer.id), 'no_visible_entity_match', 'a card lesson still waits for its card');
  assert.equal(out(bare.id), 'no_visible_entity_match', 'with no conditions and no card, unknown never means any');
  assert.equal(recall(['behind_on_board']).filteredOut.find(f => f.id === snowball.id)?.reason, 'not_applicable', 'its conditions still gate it');
});

test('legends are found by the short names they go by, and only their own wording tags a lesson', async () => {
  const { cardMatcher } = await import('../public/js/card-mentions.js');
  const m = cardMatcher(['Felothar the Steadfast', 'Baldin, Century Herdmaster', 'Wall of Limbs', 'Kaalia of the Vast', 'Ob Nixilis, the Hate-Twisted', 'Ob Nixilis, Unshackled']);
  assert.deepEqual(m.names("Felothar's sacrifice ability and Baldin's attack"), ['Felothar the Steadfast', 'Baldin, Century Herdmaster']);
  assert.deepEqual(m.names('Kaalia swings'), [], '"X of the Y" is not a title');
  assert.deepEqual(m.names('Ob Nixilis arrives'), [], 'a short name two cards share names neither');
  const src = fs.readFileSync(new URL('../server/memory-extraction.mjs', import.meta.url), 'utf8');
  assert.match(src, /item\.cardNames = matcher\.names\(item\.fact\);/u, 'quotes never add card tags');
});

test('meaning search reports itself: off without the model, then on and finding a memory that shares no words with the question', async t => {
  const off = sandbox(t);
  const offMemory = await off.load('memory.mjs');
  const offRecall = await off.load('memory-recall.mjs');
  offMemory.initMemoryStore();
  off.onCleanup(() => offMemory.closeMemoryStore());
  offMemory.admitFact({ key: 'k', fact: 'Steve believes walls hold the ground.', category: 'tactics', provenance: 'steve_self' });
  const status = offRecall.memoryIndexStatus();
  assert.equal(status.ready, false);
  assert.match(status.reason ?? '', /embedding model is not in data\/embedding-model|Vector search is not available/u);

  const model = [path.resolve('data/embedding-model'), path.resolve('../../data/embedding-model')].find(dir => fs.existsSync(dir));
  if (!model) { t.skip('NO EMBEDDING MODEL on this machine: semantic recall is unproven here'); return; }
  const on = sandbox(t, { model });
  const memory = await on.load('memory.mjs');
  const recallMod = await on.load('memory-recall.mjs');
  memory.initMemoryStore();
  on.onCleanup(() => memory.closeMemoryStore());
  if (!memory.hasVectorSearch()) { t.skip('NO VECTOR SEARCH in this SQLite build: semantic recall is unproven here'); return; }
  const deckId = 'workshop:abzan';
  const admit = (key, fact) => memory.admitFact({ key, fact, category: 'tactics', provenance: 'steve_self', deckId, memoryBranch: 'main' });
  const defend = admit('defend', 'When opponents field far more creatures than you, keep blockers home and stabilize before racing.');
  const ramp = admit('ramp', 'Sol Ring and signets accelerate into the commander a turn early.');
  const draw = admit('draw', 'Wall of Omens and Wall of Blossoms replace themselves with a card.');
  await recallMod.refreshMemoryIndex();
  assert.equal(recallMod.memoryIndexStatus().ready, true, 'every memory indexed');
  const question = 'A huge army of hostile monsters is swarming toward me';
  const vector = await recallMod.prepareMemoryQuery(question);
  assert.ok(vector, 'the question was embedded');
  const found = recallMod.searchMemories(question, null, vector, null, { deckId, memoryBranch: 'main', situated: { decisionType: 'declare_blockers', tags: ['behind_on_board'], visibleCards: [] } });
  assert.equal(found.meaning.used, true);
  assert.equal(found.meaning.unindexed, 0);
  const sim = id => found.details.find(d => d.id === id)?.similarity ?? -1;
  assert.ok(sim(defend.id) > sim(ramp.id) && sim(defend.id) > sim(draw.id),
    `the defense memory is closest in meaning with no shared words (${sim(defend.id)} vs ${sim(ramp.id)}, ${sim(draw.id)})`);
});

test('support only adds evidence; different conditions become their own suggestion, refused once stale', async t => {
  const { load, onCleanup } = sandbox(t);
  const memory = await load('memory.mjs');
  const { stageProposals, getMemoryExchange } = await load('memory-extraction.mjs');
  memory.initMemoryStore();
  onCleanup(() => memory.closeMemoryStore());
  const d = memory.getDb();
  const deckId = 'workshop:abzan';
  const plan = memory.admitFact({ key: 'develop_board', fact: 'Steve believes the plan is to develop a wall of defenders.', category: 'game_plan',
    provenance: 'steve_self', deckId, memoryBranch: 'main', applicability: { all: ['early_game'], decision_types: ['planning'] } });
  const exchange = Number(d.prepare(`INSERT INTO training_exchanges (session_id, source_turn_ids, activity_refs_json, turns_json, created_at, deck_id, memory_branch)
    VALUES ('workshop:abzan:main', '[]', '[]', '[]', ?, ?, 'main')`).run(new Date().toISOString(), deckId).lastInsertRowid);
  d.prepare("INSERT INTO memory_extractions (exchange_id, run_token, started_at) VALUES (?, 't', 0)").run(exchange);
  const conditionsOf = id => JSON.parse(d.prepare('SELECT applicability_json FROM ltm_facts WHERE id = ?').get(id).applicability_json ?? 'null');
  const early = { all: ['early_game'], none: [], decision_types: ['planning'] };
  stageProposals(d, exchange, [{ about: 'steve', key: 'develop_board', fact: plan.fact, category: 'game_plan', action: 'support', targetId: plan.id,
    applicability: { all: ['behind_on_board'], none: [], decision_types: ['planning'] }, evidence: [] }], { deckId, memoryBranch: 'main' });
  const staged = getMemoryExchange(exchange).proposals;
  assert.deepEqual(staged.map(p => p.action), ['support', 'conditions'], 'the condition change is split off');
  const [support, change] = staged;
  assert.equal(support.applicability, null, 'the support carries no conditions');
  assert.equal(support.targetAppliesText, 'when early game · at planning');
  assert.equal(change.appliesText, 'when behind on board · at planning');
  assert.equal(memory.reviewProposal(support.id, 'approved').ok, true);
  assert.deepEqual(conditionsOf(plan.id), early, 'approving support left the conditions alone');

  // The conditions change while the suggestion waits: approving it is refused, not applied over the new ones.
  d.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(JSON.stringify({ all: ['mid_game'], none: [], decision_types: [] }), plan.id);
  assert.equal(memory.reviewProposal(change.id, 'approved').ok, false);
  d.prepare('UPDATE ltm_facts SET applicability_json = ? WHERE id = ?').run(JSON.stringify(early), plan.id);
  assert.equal(memory.reviewProposal(change.id, 'approved').ok, true);
  assert.deepEqual(conditionsOf(plan.id), { all: ['behind_on_board'], none: [], decision_types: ['planning'] }, 'the reviewed change applied');

  // A correction keeps its target's conditions, whatever it was suggested with.
  stageProposals(d, exchange, [{ about: 'steve', key: 'develop_board', fact: 'Steve believes the plan is a wall of defenders that draws cards.', category: 'game_plan',
    action: 'correction', targetId: plan.id, applicability: { all: ['behind_on_board'], none: [], decision_types: ['planning'] }, evidence: [] }], { deckId, memoryBranch: 'main' });
  const correction = getMemoryExchange(exchange).proposals.find(p => p.action === 'correction');
  const fixed = memory.reviewProposal(correction.id, 'approved');
  assert.equal(fixed.ok, true);
  assert.deepEqual(conditionsOf(fixed.admittedFact.id), { all: ['behind_on_board'], none: [], decision_types: ['planning'] });
});

test('trajectory tags fire on a falling life total long before low life, and are unknown without the game\'s history', async () => {
  const { createTrajectory } = await import('../server/magic/trajectory.mjs');
  const t = createTrajectory();
  const seat = (name, life, power, you = false) => ({ name, life, is_you: you, battlefield: power ? [{ name: 'Body', power: String(power), card_types: ['Creature'] }] : [] });
  const at = (turn, life, lead) => ({ context: `T${turn} Precombat Main (Steve)`, board: [seat('Steve', life, 0, true), seat('EdgarMage2', 40, lead)] });
  const seen = [[1, 40, 0], [3, 36, 4], [5, 27, 9], [7, 18, 14]].map(([turn, life, lead]) => { t.observe(at(turn, life, lead)); return t.tags(at(turn, life, lead)); });
  assert.deepEqual(seen, [[], [], ['life_falling', 'board_gap_growing'], ['life_falling', 'board_gap_growing']], '27 life is a warning; 12 is too late');
  assert.equal(createTrajectory().tags(at(5, 27, 9)), null, 'no history is unknown, not "not falling"');
  assert.equal(checkApplicability({ all: ['life_falling'] }, { tags: ['mid_game'], trajectoryKnown: false }).reason, 'situation_unknown');
  assert.equal(checkApplicability({ all: ['life_falling'] }, { tags: ['mid_game', 'life_falling'], trajectoryKnown: true }).ok, true);
  assert.deepEqual(normalizeApplicability({ all: ['life_falling', 'board_gap_growing'] }).all, ['life_falling', 'board_gap_growing']);
});

test('a board gap shows what he held, could cast, was offered and did each turn, his plans, and casts the bridge cancelled', () => {
  const me = (life, hand) => seat('Steve', life, [{ name: 'Forest', card_types: ['Land'], is_land: true }, { name: 'Plains', card_types: ['Land'], is_land: true, tapped: true }],
    { is_you: true, hand: hand.map(([name, playable]) => ({ name, playable })) });
  const edgar = n => seat('EdgarMage2', 40, Array.from({ length: n }, (_, i) => creature(`Vampire${i}`, 2)));
  const main = (n, turn, hand, choices, choice) => row(n, turn, 'Steve', 'Play spells and abilities', [me(40 - turn, hand), edgar(turn)],
    { choices, attempts: [{ result: 'ok', parsed: {}, move: { args: { choice } } }] });
  const decisions = [
    main(1, 3, [['Arboreal Grazer', true], ['Zetalpa', false]], [{ id: 'g', name: 'Arboreal Grazer', action: 'cast' }], 'pass'),
    main(2, 4, [['Arboreal Grazer', true]], [{ id: 'g', name: 'Arboreal Grazer', action: 'cast' }, { id: 'f', name: 'Forest', action: 'land' }], 'f'),
    main(3, 4, [['Arboreal Grazer', true]], [{ id: 'g', name: 'Arboreal Grazer', action: 'cast' }, { id: 'x', action: 'cast' }], 'x'),
    // A commander is offered as "activate" with the ability "Cast …": that is a cast from the command zone.
    main(4, 4, [], [{ id: 'c', name: 'Felothar the Steadfast', action: 'activate', playable_abilities: ['Cast Felothar the Steadfast'] }], 'c'),
  ];
  const plans = [{ turn: 3, ledger_after: { entries: [{ type: 'plan', status: 'active', versions: [{ text: 'Wait for enough mana to cast Felothar.' }] }] } }];
  const interventions = [{ turn: 8, reason_code: 'mana_no_source', message: "Pay {1}<font color='#B0C4DE'>Arboreal Grazer</font>" }];
  const found = momentsFromRecords({ meta: { id: 'g' }, result: { winner: 'opponent', end_reason: 'player_dead', terminal: { ending: { events: ['Steve lost the game'] }, final_life: { life: [{ seat: 'Steve', life: 0 }] } } },
    decisions, plans, interventions });
  const gap = found.moments.find(m => m.kind === 'board_gap');
  const [t3, t4] = gap.facts.turns.map(t => t.your_turn);
  assert.deepEqual([t3.hand, t3.castable, t3.untapped_lands, t3.lands], [['Arboreal Grazer', 'Zetalpa'], ['Arboreal Grazer'], 1, 2]);
  assert.deepEqual(t3.offered, ['cast Arboreal Grazer']);
  assert.deepEqual(t3.did, ['passed'], 'he passed with a castable creature in hand');
  assert.deepEqual(t3.plans, ['plan: Wait for enough mana to cast Felothar.']);
  assert.deepEqual(t4.did, ['played Forest', 'cast Felothar the Steadfast from the command zone'], 'a payment step with no card name is not a play; a commander cast is a cast');
  assert.deepEqual(t4.cancelled, ['Arboreal Grazer'], 'XMage turn 8 of a two-seat game is round 4');
  const text = momentText(gap);
  assert.match(text, /Your turn 3: hand Arboreal Grazer, Zetalpa \(castable: Arboreal Grazer\); 1 of 2 lands untapped\. offered cast Arboreal Grazer\. you passed\./u);
  assert.match(text, /the bridge cancelled Arboreal Grazer \(no mana source\)/u);
});

test('a cancelled cast is a note on the moment, not a reason to leave it out of reflection', () => {
  const marked = { moments: [{ id: 'm1', kind: 'board_gap', turn: 5, decisions: [1], summary: 'Board gap.', flags: [{ kind: 'harness_gap', gap: 'payment_failed_this_turn', turn: 5, note: true }], needs_review: false }], episodes: [] };
  assert.deepEqual(pickForReflection(marked).map(u => u.id), ['m1']);
  assert.match(momentText(marked.moments[0]), /Harness note: the bridge cancelled at least one of your casts/u);
});

test('reflection takes every usable unit within the budget and lists the rest as over budget, plans ahead of the life trend', () => {
  const moments = Array.from({ length: 15 }, (_, i) => ({ id: `m${i + 1}`, kind: i === 14 ? 'plan_outcome' : 'life_trend', turn: i + 1, decisions: [i + 1], summary: '', flags: [], needs_review: false }));
  const found = { moments, episodes: [] };
  const units = pickForReflection(found);
  assert.equal(units.length, 12, 'the default budget');
  assert.equal(units[0].id, 'm15', 'his plan comes first');
  assert.deepEqual(overBudget(found).map(u => u.unit), ['m12', 'm13', 'm14']);
  assert.equal(pickForReflection(found, 20).length, 15);
});

test('a plan that ran across several turns shows the table and his turn on each of them', () => {
  const me = life => seat('Steve', life, [], { is_you: true, hand: [{ name: 'Arboreal Grazer', playable: true }] });
  const decisions = [3, 4, 5].map((turn, i) => row(i + 1, turn, 'Steve', 'Play spells and abilities', [me(40 - i * 9), seat('EdgarMage2', 40, [creature('Vampire', 2 + i * 3)])],
    { choices: [{ id: 'g', name: 'Arboreal Grazer', action: 'cast' }], attempts: [{ result: 'ok', parsed: {}, move: { args: { choice: 'pass' } } }], serves: 'task1' }));
  const task = status => ({ id: 'task1', type: 'task', status, established_turn: 3, closed_turn: status === 'active' ? null : 5, versions: [{ text: 'Pass turn to accumulate mana.' }] });
  const plans = [{ turn: 3, ledger_after: { entries: [task('active')] } }, { turn: 6, ledger_after: { entries: [task('completed')] } }];
  const found = momentsFromRecords({ meta: { id: 'g' }, result: { winner: 'opponent', end_reason: 'player_dead', terminal: { ending: { events: ['Steve lost the game'] }, final_life: { life: [{ seat: 'Steve', life: 0 }] } } }, decisions, plans });
  const plan = found.moments.find(m => m.kind === 'plan_outcome');
  assert.deepEqual(plan.facts.turns.map(t => t.turn), [3, 4, 5]);
  assert.equal(plan.facts.turns[2].table, 'life 22; your creatures 0 (power 0); theirs: EdgarMage2 1 (power 8)');
  assert.match(momentText(plan), /Your turn 5 \(life 22; .*\): hand Arboreal Grazer \(castable: Arboreal Grazer\).* you passed\. your plans: task: Pass turn to accumulate mana\./u);
});
