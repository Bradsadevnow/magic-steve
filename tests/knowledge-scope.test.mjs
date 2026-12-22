// Environment 24 (Brad, 2026-12-17): knowledge is injected only where it applies. A lesson's scope (format, own and
// opponent archetypes and themes, deck, phase, decision type) is checked before any scoring; an unknown opponent
// archetype never means "any"; an applicable lesson still has to clear a minimum score.
//
// These fixtures are a synthetic library passed straight to recall. Nothing here touches Steve's knowledge store: the
// one database test runs on a temporary copy of the server with its own empty data folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { knowledgeSituation, inferDecisionType } from '../server/knowledge-context.mjs';
import { recallKnowledge } from '../server/knowledge-recall.mjs';
import { describeScope, normalizeScope, scopeFromEvidence, scopeGate, scopeSituation, situationPhases, widerThanEvidence } from '../server/knowledge-scope.mjs';
import { buildMatchup, deckLabels, evidenceMatchup, matchupLine, normalizeArchetype } from '../server/magic/archetypes.mjs';

const tron = { name: 'Urza Tron', deckId: 'workshop:tron', source: { kind: 'metagame_seed', strategy: 'Ramp' } };
const energy = { name: 'Boros Energy', deckId: 'workshop:energy', source: { kind: 'metagame_seed', strategy: 'Aggro' } };
const modern = buildMatchup({ format: 'modern', deck: tron, opponent: energy });
const unknownOpp = buildMatchup({ format: 'modern', deck: tron, opponent: energy, disclose: false });

const seat = (over) => ({ is_you: true, name: 'Steve', life: 20, hand_size: 5, battlefield: [{ id: 'l1', name: "Urza's Mine" }], ...over });
const priorityPrompt = { action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T3 Precombat Main (Steve)',
  board: [seat(), { is_you: false, name: 'Mage', life: 18, hand_size: 4, battlefield: [] }] };
const blockPrompt = { ...priorityPrompt, message: 'Select blockers', context: 'T4 Declare Blockers (Mage)' };
const bottomPrompt = { ...priorityPrompt, message: 'Select a card (1 more) to put on the bottom of your library', context: 'T1 (Steve)' };

const node = (id, scope = {}, over = {}) => ({
  id, domain: 'mtg', buckets: ['fundamentals'], topic: 'sequencing', title: id, principle: 'Spend your mana in the order that keeps options open.',
  conditions: '', exceptions: [], standing: 'hypothesis', revision: 1, evidence_refs: [], tension: { supporting: 1, contradicting: 0 },
  scope: normalizeScope(scope), ...over,
});

const library = [
  node('f_fundamental', { format: 'modern' }),
  node('f_as_ramp', { format: 'modern', as: ['ramp'] }),
  node('f_as_control', { format: 'modern', as: ['control'] }),
  node('f_vs_aggro', { format: 'modern', against: ['aggro'] }),
  node('f_vs_combo', { format: 'modern', against: ['combo'] }),
  node('f_ramp_vs_aggro', { format: 'modern', as: ['ramp'], against: ['aggro'] }),
  node('f_commander_only', { format: 'commander' }),
  node('f_this_deck', { format: 'modern', as: ['ramp'], deck_id: 'workshop:tron' }),
  node('f_other_deck', { format: 'modern', as: ['ramp'], deck_id: 'workshop:eldrazi-ramp' }),
  node('f_vs_tokens', { format: 'modern', against_themes: ['tokens'] }),
  node('f_vs_graveyard', { format: 'modern', against_themes: ['graveyard'] }),
  node('f_my_artifacts', { format: 'modern', as_themes: ['artifacts'] }),
  node('f_combat_only', { format: 'modern', phases: ['combat'] }),
  node('f_mulligan_only', { format: 'modern', decision_types: ['mulligan'] }),
  // On topic for this matchup, but contested, mostly contradicted, and its conditions don't hold: under the floor.
  node('f_weak', { format: 'modern', against: ['aggro'] }, { standing: 'contested', topic: 'misc',
    conditions: 'when you are far behind on board and at low life', tension: { supporting: 0, contradicting: 6 } }),
];

function recallAt(prompt, matchup, extra = {}) {
  const situated = knowledgeSituation(prompt, { matchup, format: matchup?.format ?? null, ...extra });
  return recallKnowledge({ domain: 'mtg', situation: '', cards: [], limit: 20, situated }, { library });
}
const ids = (found) => found.nodes.map((n) => n.id).sort();
const reasons = (found) => Object.fromEntries(found.filtered_out.map((f) => [f.id, f.reason]));

test('deck labels and the matchup line: archetype from the seed, themes curated, unknown never guessed', () => {
  assert.deepEqual(deckLabels(tron), { archetype: 'ramp', themes: ['big_mana', 'artifacts', 'lands'], source: 'seed' });
  assert.equal(normalizeArchetype('Toolbox'), 'midrange');
  assert.equal(normalizeArchetype('Sligh'), null, 'a word outside the list is unknown, not a guess');
  assert.equal(deckLabels({ name: 'Brad brew' }).archetype, null);
  assert.equal(matchupLine(modern), 'This is a Modern game: two players, 20 life each. You are playing Ramp (Urza Tron; themes: big mana, artifacts, lands) against Aggro (Boros Energy; themes: energy, tokens).');
  assert.equal(modern.opponent.disclosure, 'given');
  assert.deepEqual(modern.opponent.actual.archetype, modern.opponent.disclosed.archetype, 'today Steve is told the truth');
  assert.equal(unknownOpp.opponent.actual.archetype, 'aggro', 'the record keeps the actual deck');
  assert.equal(unknownOpp.opponent.disclosed.archetype, null, '…beside what Steve was told');
  assert.match(matchupLine(unknownOpp), /against an opponent whose deck you have not been told/u);
  assert.deepEqual(evidenceMatchup(modern), { format: 'modern', as: 'ramp', against: 'aggro', as_themes: ['big_mana', 'artifacts', 'lands'], against_themes: ['energy', 'tokens'] });
});

test('decisions are typed by what XMage asks, so phase and decision gates can trust them', () => {
  assert.equal(inferDecisionType(priorityPrompt), 'priority', 'casting at priority, not "choice"');
  assert.equal(inferDecisionType(bottomPrompt), 'mulligan', 'bottoming for a London mulligan is the mulligan');
  assert.equal(inferDecisionType({ action_type: 'GAME_SELECT', message: 'Select cards to PUT on the BOTTOM of your library' }), 'library');
  assert.equal(inferDecisionType({ action_type: 'GAME_SELECT', message: 'Choose mode (selected 0 of 2, min 1)' }), 'mode');
  assert.equal(inferDecisionType({ action_type: 'GAME_GET_AMOUNT', message: 'Announce the value for {X} (source: Chalice)' }), 'x_value');
  assert.equal(inferDecisionType({ action_type: 'GAME_TARGET', message: 'Select a player (create tokens)' }), 'target');
  assert.equal(inferDecisionType({ action_type: 'GAME_TARGET', message: 'Select a land card' }), 'choice');
  assert.deepEqual(situationPhases('mulligan'), ['opening_hand']);
  assert.deepEqual(situationPhases('declare_blockers', { my_life: 20, opp_life: 20, opp_power: 3 }), ['combat']);
  assert.deepEqual(situationPhases('declare_blockers', { my_life: 6, opp_life: 20, opp_power: 3 }).sort(), ['combat', 'end_game']);
  assert.deepEqual(situationPhases('priority', { my_life: 20, opp_life: 20, opp_power: 0 }), ['development']);
});

test('Ramp vs Aggro at priority: own archetype, opponent archetype, format, deck, themes and phase each filter', () => {
  const found = recallAt(priorityPrompt, modern);
  assert.deepEqual(ids(found), ['f_as_ramp', 'f_fundamental', 'f_my_artifacts', 'f_ramp_vs_aggro', 'f_this_deck', 'f_vs_aggro', 'f_vs_tokens']);
  assert.deepEqual(reasons(found), {
    f_as_control: 'not_your_archetype',
    f_vs_combo: 'not_this_opponent_archetype',
    f_commander_only: 'format_commander_only',
    f_other_deck: 'other_deck',
    f_vs_graveyard: 'not_this_opponent_themes',
    f_combat_only: 'other_phase',
    f_mulligan_only: 'other_decision_type',
    f_weak: 'below_min_score',
  });
  const weak = found.filtered_out.find((f) => f.id === 'f_weak');
  assert.ok(weak.score < weak.min_score, 'applicable, but under the floor');
  assert.equal(found.query.min_score, 3.01, '0.43 of the seven factors at weight 1');
  // The matchup lesson ranks above the fundamental: it is aimed at this game.
  const rank = Object.fromEntries(found.details.map((d) => [d.id, d.rank]));
  assert.ok(rank.f_ramp_vs_aggro < rank.f_fundamental);
  assert.equal(found.details.find((d) => d.id === 'f_ramp_vs_aggro').factors.archetype.raw, 0.85);
  assert.equal(found.details.find((d) => d.id === 'f_fundamental').factors.archetype.raw, 0.55);
});

test('an unknown opponent gets opponent-independent knowledge only, never every matchup lesson', () => {
  const found = recallAt(priorityPrompt, unknownOpp);
  assert.deepEqual(ids(found), ['f_as_ramp', 'f_fundamental', 'f_my_artifacts', 'f_this_deck']);
  const why = reasons(found);
  assert.equal(why.f_vs_aggro, 'opponent_archetype_unknown');
  assert.equal(why.f_ramp_vs_aggro, 'opponent_archetype_unknown');
  assert.equal(why.f_vs_combo, 'opponent_archetype_unknown');
  assert.equal(why.f_vs_tokens, 'opponent_themes_unknown');
  assert.equal(why.f_weak, 'opponent_archetype_unknown', 'gated before it is ever scored');
});

test('phase and decision type: combat lessons at blocks, mulligan lessons at bottoming, Commander lessons in Commander', () => {
  const blocks = recallAt(blockPrompt, modern);
  assert.ok(ids(blocks).includes('f_combat_only'));
  assert.equal(reasons(blocks).f_mulligan_only, 'other_decision_type');
  const bottom = recallAt(bottomPrompt, modern);
  assert.ok(ids(bottom).includes('f_mulligan_only'), 'the lesson about bottoming reaches the bottoming decision');
  assert.equal(reasons(bottom).f_combat_only, 'other_phase');
  const commander = buildMatchup({ format: 'commander', deck: tron, opponent: energy });
  const cmd = recallAt(priorityPrompt, commander);
  assert.ok(ids(cmd).includes('f_commander_only'));
  assert.equal(reasons(cmd).f_fundamental, 'format_modern_only');
  // Planning plans the whole turn: no phase gate, but the decision-type gate holds.
  const planning = recallAt(priorityPrompt, modern, { decisionType: 'planning' });
  assert.ok(ids(planning).includes('f_combat_only'));
  assert.equal(reasons(planning).f_mulligan_only, 'other_decision_type');
});

test('the gate on its own: every dimension and its reason', () => {
  const sit = knowledgeSituation(priorityPrompt, { matchup: modern, format: 'modern' }).scope;
  assert.deepEqual(scopeGate({}, sit), { ok: true });
  assert.deepEqual(scopeGate({ as: ['ramp', 'combo'] }, sit), { ok: true }, 'any of several archetypes');
  assert.equal(scopeGate({ against: ['aggro'] }, { ...sit, against: null }).reason, 'opponent_archetype_unknown');
  assert.equal(scopeGate({ as: ['ramp'] }, { ...sit, as: null }).reason, 'your_archetype_unknown');
  assert.equal(scopeGate({ format: 'modern' }, { ...sit, format: null }).reason, 'format_unknown');
  assert.equal(describeScope({ as: ['ramp'], against: ['aggro'], against_themes: ['tokens'], phases: ['combat'] }), 'Ramp vs Aggro · their tokens · combat');
});

test('extraction scopes: the game fills in the archetypes, Steve only says how far a lesson reaches', () => {
  const refs = [
    { ref: 'decision:g1:5', deck: 'workshop:tron', matchup: evidenceMatchup(modern) },
    { ref: 'decision:g1:9', deck: 'workshop:tron', matchup: evidenceMatchup(modern) },
  ];
  assert.deepEqual(scopeFromEvidence(refs, { reach: 'matchup', themes: { against: ['tokens', 'graveyard'] }, phases: ['combat'] }),
    normalizeScope({ format: 'modern', as: ['ramp'], against: ['aggro'], against_themes: ['tokens'], phases: ['combat'] }),
    'a theme the cited games never had is dropped');
  assert.deepEqual(scopeFromEvidence(refs, { reach: 'mine' }).against, [], '"mine": any opponent');
  assert.deepEqual(scopeFromEvidence(refs, { reach: 'theirs' }).as, [], '"theirs": any archetype of his');
  assert.equal(scopeFromEvidence(refs, { deck_only: true }).deck_id, 'workshop:tron');
  assert.deepEqual(scopeFromEvidence(refs, { reach: 'nonsense' }).as, ['ramp'], 'an unknown reach is the narrowest');
  // Wider than the evidence stays a hypothesis.
  assert.equal(widerThanEvidence(scopeFromEvidence(refs, { reach: 'matchup' }), refs), null);
  assert.match(widerThanEvidence(scopeFromEvidence(refs, { reach: 'mine' }), refs), /any opponent/u);
  assert.match(widerThanEvidence(scopeFromEvidence(refs, { reach: 'theirs' }), refs), /any archetype of yours/u);
  const control = buildMatchup({ format: 'modern', deck: tron, opponent: { name: 'Esper Control', source: { strategy: 'Control' } } });
  assert.equal(widerThanEvidence(scopeFromEvidence([...refs, { ref: 'decision:g2:4', matchup: evidenceMatchup(control) }], { reach: 'mine' }),
    [...refs, { ref: 'decision:g2:4', matchup: evidenceMatchup(control) }]), null, 'two opponent archetypes back "any opponent"');
});

test('a scope is stored, revised and reverted with its lesson (temporary database)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-scope-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const load = (rel) => import(pathToFileURL(path.join(root, 'server', rel)).href);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  t.after(() => { try { closeMemoryStore(); } catch { /* closed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const { applyKnowledgeOp, listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const db = initMemoryStore();
  ensureMtgDomain({ db });
  const n = applyKnowledgeOp({ op: 'establish', domain: 'mtg', topic: 'tempo', title: 'Block early', principle: 'Against aggro, a blocker before Tron.',
    scope: { format: 'modern', as: ['ramp'], against: ['aggro'], phases: ['development'], nonsense: 1 }, reason: 'r', evidence_refs: ['e1'] }, { db });
  assert.deepEqual(n.scope, normalizeScope({ format: 'modern', as: ['ramp'], against: ['aggro'], phases: ['development'] }));
  applyKnowledgeOp({ op: 'refine', node_id: n.id, scope: { format: 'modern', as: ['ramp'], against: [] }, reason: 'wider', evidence_refs: ['e2'] }, { db });
  assert.deepEqual(listKnowledge({ domain: 'mtg' }, { db })[0].scope.against, []);
  applyKnowledgeOp({ op: 'reinforce', node_id: n.id, reason: 'again', evidence_refs: ['e3'] }, { db });
  assert.deepEqual(listKnowledge({ domain: 'mtg' }, { db })[0].scope.as, ['ramp'], 'other ops keep the scope');
  applyKnowledgeOp({ op: 'revert', node_id: n.id, target_revision: 1, reason: 'back' }, { db });
  assert.deepEqual(listKnowledge({ domain: 'mtg' }, { db })[0].scope.against, ['aggro'], 'revert restores it');
});

test('admission writes the scope itself and holds a lesson wider than its games as a hypothesis', async () => {
  const { holdWideLessons, withScope } = await import('../server/knowledge-admission.mjs');
  const refs = [{ ref: 'decision:g1:5', authority: 'authoritative_record', deck: 'workshop:tron', matchup: evidenceMatchup(modern) }];
  const made = withScope({ op: 'establish', title: 'x', reach: 'everyone', phases: ['combat', 'bogus'], scope: { as: ['combo'] } }, refs);
  assert.deepEqual(made.scope, normalizeScope({ format: 'modern', phases: ['combat'] }), "the model's own scope is ignored; reach decides");
  assert.equal(made.reach, undefined);
  assert.equal(withScope({ op: 'refine', node_id: 'k', principle: 'p' }, refs, { evidence_refs: [] }).scope, undefined, 'a refinement keeps its scope unless it names one');
  const held = holdWideLessons({ ...made, standing: 'supported' }, refs);
  assert.equal(held.op.standing, 'hypothesis');
  assert.match(held.held, /any archetype of yours/u);
  const coached = holdWideLessons({ ...made, standing: 'supported' }, [...refs, { ref: 'score:1', authority: 'human_rating' }]);
  assert.equal(coached.op.standing, 'supported', "Brad's rating lifts it");
  const narrow = withScope({ op: 'establish', title: 'y' }, refs);
  assert.deepEqual(narrow.scope.as, ['ramp'], 'no reach given: the narrowest, this matchup');
  assert.equal(holdWideLessons({ ...narrow, standing: 'supported' }, refs).held, undefined);
});

test('a deck-memory lesson records which opponent archetype it was learned against, and how far it reaches', async () => {
  const { checkMomentLesson, lessonEvidence } = await import('../server/magic/lesson-grounding.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-lesson-'));
  const game = '2026-12-17_18-00-00_knowledge';
  fs.mkdirSync(path.join(dir, game));
  fs.writeFileSync(path.join(dir, game, 'meta.json'), JSON.stringify({ matchup: modern }));
  fs.writeFileSync(path.join(dir, game, 'decisions.jsonl'), `${JSON.stringify({ n: 4, message: 'Select blockers', visible_state: { board: [seat({ life: 9 })] } })}\n`);
  try {
    const records = lessonEvidence(game, dir);
    const moments = new Map([['m1', { id: 'm1', kind: 'exposure', grade: 'apparent', decisions: [4], needs_review: false, flags: [] }]]);
    const item = (against) => ({ evidence: [{ turn: { kind: 'reflection', moments: ['m1'] }, quote: 'blocked the Ajani token' }],
      learning: { moment: 'm1', when: 'facing early tokens', decisionEffect: 'block', reviseIf: 'they have reach', ...(against && { against }) } });
    assert.deepEqual(checkMomentLesson(item(), game, moments, records).grounding.against, { archetype: 'aggro', themes: ['energy', 'tokens'], reach: 'matchup' });
    assert.equal(checkMomentLesson(item('any'), game, moments, records).grounding.against.reach, 'any');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the cockpit names scopes and gate reasons in plain words, matching the server', async () => {
  const { gateReason, scopeText, ARCHETYPE_ORDER } = await import('../public/js/archetype-chips.js');
  const { ARCHETYPES } = await import('../server/magic/archetypes.mjs');
  assert.deepEqual([...ARCHETYPE_ORDER], [...ARCHETYPES], 'one archetype list on both sides');
  assert.equal(scopeText(normalizeScope({ format: 'modern', as: ['ramp'], against: ['aggro'], against_themes: ['tokens'], phases: ['end_game'] })),
    'Ramp vs Aggro · their tokens · Modern · end game');
  assert.equal(gateReason('opponent_archetype_unknown'), "opponent's archetype unknown");
  assert.equal(gateReason('something_new'), 'something new');
});

test('every curated deck theme is a known theme', async () => {
  const { DECK_THEMES, THEMES } = await import('../server/magic/archetypes.mjs');
  assert.ok(Object.keys(DECK_THEMES).length >= 50, 'the 50 seeded Modern decks are curated');
  for (const [deck, themes] of Object.entries(DECK_THEMES)) {
    for (const theme of themes) assert.ok(THEMES.includes(theme), `${deck}: ${theme}`);
  }
});

test('an empty library still records the situation it was checked against', async () => {
  const { recallKnowledge } = await import('../server/knowledge-recall.mjs');
  const scope = scopeSituation({ matchup: buildMatchup({ format: 'modern', deck: { name: 'Jund', source: { kind: 'metagame_seed', strategy: 'Midrange' } }, opponent: { name: 'Hammer Time', source: { kind: 'metagame_seed', strategy: 'Aggro' } } }), format: 'modern', decisionType: 'mulligan', facts: {} });
  const found = await recallKnowledge({ domain: 'mtg', situation: 'Mulligan down to 6 cards?', situated: { decisionType: 'mulligan', format: 'modern', archetype: 'midrange', scope } }, { library: [] });
  assert.equal(found.nodes.length, 0);
  assert.equal(found.rendered || '', '');
  assert.equal(found.query.decision_type, 'mulligan');
  assert.equal(found.query.scope.as, 'midrange');
  assert.equal(found.query.scope.against, 'aggro');
  assert.ok(found.query.min_score > 0);
});

test('no gameplay prompt calls Steve a Commander player; the matchup line states the format', async () => {
  const { pinCommanderPrompts, assembleDecisionSystemPrompt } = await import('../server/magic/decide.mjs');
  const pinned = pinCommanderPrompts();
  const decision = assembleDecisionSystemPrompt({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', choices: [] }, { commander: true, pinnedPrompts: pinned });
  for (const text of [pinned.system, pinned.planning, decision.prompt ?? decision.system ?? JSON.stringify(decision)]) {
    assert.doesNotMatch(text, /Commander player|<Commander Name>/u);
  }
  const commander = buildMatchup({ format: 'commander', deck: { name: 'Elven Empire' }, opponent: { name: 'Mage' } });
  assert.match(matchupLine(commander), /^This is a Commander game: 40 life each/u);
});
