import assert from 'node:assert/strict';
import test from 'node:test';
import { accountCardZones, createDeckIntel, deriveFunctionTags, normalizeDeckQuery } from '../server/magic/deck-intel.mjs';
import { createInvestigationService } from '../server/magic/investigate.mjs';

const makeCatalog = (cards) => {
  const byName = new Map(cards.map((c) => [c.name.toLowerCase(), c]));
  return { cards, byName };
};

const CATALOG = makeCatalog([
  { name: 'Crucible of Worlds', cost: '{3}', type: 'Artifact', text: 'You may play lands from your graveyard.' },
  { name: 'Hearthhull, the Worldseed', cost: '{1}{B}{R}{G}', type: 'Legendary Artifact — Spacecraft', text: 'STATION 2+: {1}, {T}, Sacrifice a land: Draw two cards.' },
  { name: 'Sol Ring', cost: '{1}', type: 'Artifact', text: '{T}: Add {C}{C}.' },
  { name: 'Worldly Tutor', cost: '{G}', type: 'Instant', text: 'Search your library for a creature card, reveal it, then shuffle and put it on top.' },
]);

test('deck intelligence separates authoritative facts, runtime-grounded zones, and derived tags', () => {
  assert.deepEqual(deriveFunctionTags('You may play lands from your graveyard.'), ['land_recursion']);
  const board = [
    { is_you: true, name: 'Steve', battlefield: [], graveyard: [{ id: 'g1', name: 'Sol Ring' }], exile: [], hand: [] },
    { is_you: false, name: 'Mage', battlefield: [], graveyard: [], exile: [] },
  ];
  const searchDeck = createDeckIntel({
    deck: { commander: 'Hearthhull, the Worldseed', mainboard: [{ name: 'Crucible of Worlds', count: 1 }, { name: 'Sol Ring', count: 1 }] },
    deckId: 'world-shaper',
    deckRevision: 'v4',
    catalog: CATALOG,
    getState: () => ({ board, hand: [], stack: [] }),
  });

  const byRole = searchDeck('land recursion', { planningCall: 3 });
  assert.equal(byRole.ok, true);
  assert.equal(byRole.result_id, 'deck-q1');
  assert.equal(byRole.deck_id, 'world-shaper');
  assert.equal(byRole.deck_revision, 'v4');
  assert.equal(byRole.planning_call, 3);
  assert.equal(byRole.results[0].authoritative.name, 'Crucible of Worlds');
  assert.equal(byRole.results[0].runtime_grounded.remaining_in_library, 1);
  assert.equal(byRole.results[0].runtime_grounded.observability, 'complete');
  assert.deepEqual(byRole.results[0].derived.function_tags, ['land_recursion']);
  assert.match(byRole.injected_text, /Oracle \(authoritative\):/);
  assert.match(byRole.injected_text, /derived tags: land_recursion/);

  const exact = searchDeck('Crucible of Worlds', { planningCall: 4 });
  assert.equal(exact.result_id, 'deck-q2');
  assert.equal(exact.results[0].authoritative.oracle_text, 'You may play lands from your graveyard.');
});

test('zone accounting ignores tokens/copies, handles stolen cards by owner, and reports unknown on partial observability', () => {
  // Tokens and copies do not consume deck membership.
  const tokenBoard = [
    { is_you: true, name: 'Steve', battlefield: [{ name: 'Sol Ring', is_token: true }, { name: 'Sol Ring', is_copy: true }], graveyard: [], exile: [], hand: [] },
  ];
  assert.equal(accountCardZones('Sol Ring', 1, tokenBoard).remaining_in_library, 1);

  // Stolen card with owner='Steve' counts under your ownership on opponent's battlefield.
  const stolenBoard = [
    { is_you: true, name: 'Steve', battlefield: [], graveyard: [], exile: [], hand: [] },
    { is_you: false, name: 'Mage', battlefield: [{ name: 'Sol Ring', owner: 'Steve' }], graveyard: [], exile: [] },
  ];
  const stolen = accountCardZones('Sol Ring', 1, stolenBoard);
  assert.equal(stolen.remaining_in_library, 0);
  assert.equal(stolen.visible_zones.opponent_battlefield, 1);

  // Card on your battlefield owned by opponent does not consume your starting copy.
  const borrowedBoard = [
    { is_you: true, name: 'Steve', battlefield: [{ name: 'Sol Ring', owner: 'Mage' }], graveyard: [], exile: [], hand: [] },
    { is_you: false, name: 'Mage', battlefield: [], graveyard: [], exile: [] },
  ];
  assert.equal(accountCardZones('Sol Ring', 1, borrowedBoard).remaining_in_library, 1);

  // Opponent matching card without owner field is ambiguous -> unknown with grounded bounds.
  const ambiguousBoard = [
    { is_you: true, name: 'Steve', battlefield: [], graveyard: [], exile: [], hand: [] },
    { is_you: false, name: 'Mage', battlefield: [{ name: 'Sol Ring' }], graveyard: [], exile: [] },
  ];
  const amb = accountCardZones('Sol Ring', 1, ambiguousBoard);
  assert.equal(amb.remaining_in_library, 'unknown');
  assert.deepEqual(amb.bounds, { min: 0, max: 1 });
  assert.equal(amb.observability, 'partial');

  // Face-down exile makes accounting incomplete -> unknown with grounded bounds.
  const faceDownBoard = [
    { is_you: true, name: 'Steve', battlefield: [], graveyard: [], exile: [{ face_down: true }], hand: [] },
  ];
  const fd = accountCardZones('Crucible of Worlds', 1, faceDownBoard);
  assert.equal(fd.remaining_in_library, 'unknown');
  assert.deepEqual(fd.bounds, { min: 0, max: 1 });
  assert.match(fd.accounting_notes[0], /face-down/i);

  // More observed copies than starting deck -> outside-deck note, unknown remaining.
  const outsideBoard = [
    { is_you: true, name: 'Steve', battlefield: [{ name: 'Sol Ring' }], graveyard: [{ name: 'Sol Ring' }], exile: [], hand: [] },
  ];
  const out = accountCardZones('Sol Ring', 1, outsideBoard);
  assert.equal(out.remaining_in_library, 'unknown');
  assert.deepEqual(out.bounds, { min: 0, max: 0 });
  assert.match(out.accounting_notes[0], /outside-deck/i);
});

test('investigate service preserves deck provenance, never caches live deck counts, and respects disabled toggle', async () => {
  let state = { board: [{ is_you: true, name: 'Steve', battlefield: [], graveyard: [], exile: [], hand: [] }] };
  const searchDeck = createDeckIntel({
    deck: [{ name: 'Sol Ring', count: 1 }],
    deckId: 'd1',
    deckRevision: 'r2',
    catalog: CATALOG,
    getState: () => state,
  });
  const svc = createInvestigationService({ searchDeck });

  const first = await svc.investigate([{ source: 'deck', query: 'Sol Ring' }], { stage: 'planner', stateRevision: 10, planningCall: 1 });
  assert.equal(first.records[0].result_id, 'deck-q1');
  assert.equal(first.records[0].deck_id, 'd1');
  assert.equal(first.records[0].deck_revision, 'r2');
  assert.equal(first.records[0].planning_call, 1);
  assert.equal(first.records[0].results[0].runtime_grounded.remaining_in_library, 1);

  // Move Sol Ring to graveyard: next query must reflect live state (no stale cache).
  state = { board: [{ is_you: true, name: 'Steve', battlefield: [], graveyard: [{ name: 'Sol Ring' }], exile: [], hand: [] }] };
  const second = await svc.investigate([{ source: 'deck', query: 'Sol Ring' }], { stage: 'planner', stateRevision: 15, planningCall: 2 });
  assert.equal(second.records[0].cache_hit, false);
  assert.equal(second.records[0].result_id, 'deck-q2');
  assert.equal(second.records[0].results[0].runtime_grounded.remaining_in_library, 0);

  // Disabled toggle returns explicit error.
  const disabled = createInvestigationService({});
  const off = await disabled.investigate([{ source: 'deck', query: 'Sol Ring' }], { stage: 'planner' });
  assert.equal(off.records[0].ok, false);
  assert.match(off.records[0].error, /disabled/i);
});

test('natural-language queries normalize filler, detect context entities, rank by intent, and record provenance', () => {
  const board = [
    {
      is_you: true,
      name: 'Steve',
      battlefield: [{ name: 'Hearthhull, the Worldseed' }, { name: 'Crucible of Worlds' }],
      graveyard: [],
      exile: [],
      hand: [{ name: 'Demonic Tutor' }],
    },
  ];
  const extendedCatalog = makeCatalog([
    ...CATALOG.cards,
    { name: 'Ramunap Excavator', cost: '{2}{G}', type: 'Creature — Naga Cleric', text: 'You may play lands from your graveyard.' },
    { name: 'Demonic Tutor', cost: '{1}{B}', type: 'Sorcery', text: 'Search your library for a card, put that card into your hand, then shuffle.' },
  ]);
  const searchDeck = createDeckIntel({
    deck: {
      commander: 'Hearthhull, the Worldseed',
      mainboard: [
        { name: 'Demonic Tutor', count: 1 },
        { name: 'Crucible of Worlds', count: 1 },
        { name: 'Ramunap Excavator', count: 1 },
      ],
    },
    deckId: 'world-shaper',
    deckRevision: 'v4',
    catalog: extendedCatalog,
    getState: () => ({ board, hand: [], stack: [] }),
  });

  // Tutor-target intent: strips filler, tags Hearthhull + Demonic Tutor as context entities, ranks Ramunap (in library) above Crucible (on board), keeps Crucible visible!
  const tutor = searchDeck('Find best Demonic Tutor targets for land recursion with Hearthhull, the Worldseed', { planningCall: 10 });
  assert.equal(tutor.query_normalization.intent, 'tutor_target');
  assert.deepEqual(tutor.query_normalization.context_entities.sort(), ['Demonic Tutor', 'Hearthhull, the Worldseed']);
  assert.equal(tutor.query_normalization.normalized_terms.includes('land'), true);
  assert.equal(tutor.query_normalization.normalized_terms.includes('recursion'), true);
  assert.equal(tutor.query_normalization.normalized_terms.includes('best'), false);
  const names = tutor.results.map((r) => r.authoritative.name);
  assert.equal(names[0], 'Ramunap Excavator');
  assert.equal(names.includes('Crucible of Worlds'), true, 'visible cards are never universally excluded');
  assert.equal(names.includes('Demonic Tutor'), false, 'context entity is not echoed when real targets exist');
  assert.equal(names.includes('Hearthhull, the Worldseed'), false, 'context entity is not echoed when real targets exist');
  assert.equal(tutor.results[0].ranking_provenance.library_adjustment > 0, true);
  assert.equal(tutor.results[1].ranking_provenance.library_adjustment < 0, true);

  // Synergy intent: does NOT penalize visible permanents.
  const synergy = searchDeck('synergy for land recursion');
  assert.equal(synergy.query_normalization.intent, 'synergy');
  for (const r of synergy.results) assert.equal(r.ranking_provenance.library_adjustment, 0);

  // Direct normalizeDeckQuery keeps numeric thresholds.
  const normRes = normalizeDeckQuery('find cards for station 8+ creatures', [], false);
  assert.equal(normRes.normalized_terms.includes('8+'), true);
  assert.equal(normRes.normalized_terms.includes('station'), true);
});
