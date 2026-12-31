// What a deck is called, and what Steve is told about the one across from him (environment 24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DECK_THEMES, THEMES, buildMatchup, deckLabels, matchupLine, normalizeArchetype } from '../server/magic/archetypes.mjs';

const tron = { name: 'Urza Tron', deckId: 'workshop:tron', source: { kind: 'metagame_seed', strategy: 'Ramp' } };
const energy = { name: 'Boros Energy', deckId: 'workshop:energy', source: { kind: 'metagame_seed', strategy: 'Aggro' } };
const modern = buildMatchup({ format: 'modern', deck: tron, opponent: energy });
const unknownOpp = buildMatchup({ format: 'modern', deck: tron, opponent: energy, disclose: false });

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
});

test('every curated deck theme is a known theme', () => {
  assert.ok(Object.keys(DECK_THEMES).length >= 50, 'the 50 seeded Modern decks are curated');
  for (const [deck, themes] of Object.entries(DECK_THEMES)) {
    for (const theme of themes) assert.ok(THEMES.includes(theme), `${deck}: ${theme}`);
  }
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
