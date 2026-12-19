// The shared card pool (2026-12-19, Workshop Stage 1): catalog, XMage support, format legality and deck rules are
// separate layers, and the Workshop, Brew lookup and Steve's card search all read them through card-pool.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogRevision, copyLimit, poolSearch, poolStatus } from '../server/magic/card-pool.mjs';
import { cardSearch, cardResultText } from '../server/magic/card-tools.mjs';
import { checkDraft, editDraft } from '../server/magic/workshop.mjs';

const card = fields => ({ cost: '', mv: 1, colors: '', keywords: [], tags: [], commander: false, xmage: true,
  legal: ['modern', 'commander'], identity: '', type: 'Instant', text: '', ...fields });
const cards = [
  card({ name: 'Atraxa Example', identity: 'WUBG', type: 'Legendary Creature — Angel', commander: true, legal: ['commander'], text: 'Flying' }),
  card({ name: 'Bolt Example', identity: 'R', text: 'Deal 3 damage to any target.' }),
  card({ name: 'Ponder Example', identity: 'U', text: 'Draw a card.' }),
  card({ name: 'Unbuilt Example', identity: 'U', xmage: false, text: 'Draw a card.' }),
  card({ name: 'Unknown Example', identity: 'U', xmage: null, text: 'Draw a card.' }),
  card({ name: 'Sol Example', identity: '', type: 'Artifact', legal: ['commander'], text: '{T}: Add {C}{C}.' }),
  card({ name: 'Island', identity: 'U', type: 'Basic Land — Island' }),
  card({ name: 'Rats Example', identity: 'B', type: 'Creature', text: 'A deck can have any number of cards named Rats Example.' }),
  card({ name: 'Dwarves Example', identity: 'R', type: 'Creature', text: 'A deck can have up to seven cards named Dwarves Example.' }),
];
const data = { built_at: '2026-12-14T02:41:25.611Z', scryfall_updated: '2026-12-13', cards,
  byName: new Map(cards.map(c => [c.name.toLowerCase(), c])) };

test('each layer refuses for its own reason, in order', () => {
  const modern = { format: 'modern' };
  assert.equal(poolStatus(data, 'Invented Card', modern).refusedBy, 'catalog');
  assert.deepEqual([poolStatus(data, 'Unbuilt Example', modern).refusedBy, poolStatus(data, 'Unbuilt Example', modern).reason],
    ['xmage', 'XMage does not implement it']);
  assert.equal(poolStatus(data, 'Unknown Example', modern).refusedBy, 'xmage', 'unknown support is not support');
  assert.deepEqual([poolStatus(data, 'Sol Example', modern).refusedBy, poolStatus(data, 'Sol Example', modern).reason],
    ['format', 'it is not legal in Modern']);
  assert.equal(poolStatus(data, 'Bolt Example', { format: 'modern', count: 5 }).reason, '5 copies is over its copy limit of 4');
  assert.equal(poolStatus(data, 'Bolt Example', { format: 'modern', count: 4 }).eligible, true);
  const atraxa = { format: 'commander', commander: 'Atraxa Example' };
  assert.equal(poolStatus(data, 'Bolt Example', atraxa).reason, "it is outside Atraxa Example's color identity");
  assert.equal(poolStatus(data, 'Atraxa Example', atraxa).reason, 'it is already the commander');
  assert.equal(poolStatus(data, 'Ponder Example', { ...atraxa, count: 2 }).reason, '2 copies is over its copy limit of 1');
  assert.equal(poolStatus(data, 'Sol Example', atraxa).eligible, true, 'colorless fits any identity');
  assert.equal(poolStatus(data, 'Bolt Example', { format: 'commander', asCommander: true }).reason, 'it cannot be a commander');
  // A refusal on an earlier layer still answers the later ones where it can.
  assert.equal(poolStatus(data, 'Unbuilt Example', modern).layers.format.ok, true);
  assert.equal(poolStatus(data, 'Bolt Example', atraxa).catalog_revision, '2026-12-14T02:41:25.611Z (Scryfall 2026-12-13)');
});

test('copy limits read printed exceptions', () => {
  assert.equal(copyLimit(data.byName.get('island'), 'modern'), 99);
  assert.equal(copyLimit(data.byName.get('rats example'), 'commander'), 99);
  assert.equal(copyLimit(data.byName.get('dwarves example'), 'modern'), 7);
  assert.equal(catalogRevision({}), null);
});

test('a pool search keeps to the format, the engine and the commander identity, and leaves the commander out', () => {
  const names = found => found.cards.map(c => c.name).sort();
  assert.deepEqual(names(poolSearch(data, { format: 'modern', query: 'draw' })), ['Ponder Example']);
  assert.deepEqual(names(poolSearch(data, { format: 'commander', commander: 'Atraxa Example' })),
    ['Island', 'Ponder Example', 'Rats Example', 'Sol Example']);
  assert.equal(poolSearch(data, { format: 'commander', commander: 'Atraxa Example' }).total, 4);
  // Asked colors narrow inside the identity and never widen past it.
  assert.deepEqual(names(poolSearch(data, { format: 'commander', commander: 'Atraxa Example', colors: 'UR' })), ['Island', 'Ponder Example', 'Sol Example']);
  // Looking for a new commander isn't bounded by the current one.
  assert.deepEqual(names(poolSearch(data, { format: 'commander', commander: 'Atraxa Example', canCommand: true })), ['Atraxa Example']);
});

test('Steve\'s card search and Brew\'s lookup read the same pool and say which one', () => {
  const general = cardSearch({ query: 'damage', format: 'modern' }, { load: () => data });
  assert.deepEqual(general.cards.map(c => c.name), ['Bolt Example']);
  const brew = cardSearch({ query: 'damage', format: 'modern' }, { load: () => data, deck: { format: 'commander', commander: 'Atraxa Example' } });
  assert.equal(brew.cards.length, 0, 'the open deck\'s format and identity win over what was asked');
  assert.match(cardResultText(brew), /no card XMage can play matches "damage", Commander \(inside Atraxa Example's color identity WUBG\)/u);
  assert.equal(brew.pool.catalog_revision, catalogRevision(data));
});

test('the Workshop checks and edits refuse by layer', () => {
  const checks = checkDraft({ format: 'commander', commander: 'Atraxa Example',
    cards: [{ name: 'Bolt Example', count: 1 }, { name: 'Unbuilt Example', count: 1 }, { name: 'Island', count: 97 }] }, data);
  assert.deepEqual(checks.issues, ["Bolt Example: it is outside Atraxa Example's color identity.", 'Unbuilt Example: XMage does not implement it.']);
  const draft = { format: 'modern', commander: '', cards: [] };
  assert.throws(() => editDraft(draft, [{ action: 'add', name: 'Sol Example' }], data), /No playable Modern card matched Sol Example: it is not legal in Modern\./u);
  assert.throws(() => editDraft(draft, [{ action: 'add', name: 'Unknown Example' }], data), /XMage support is unknown/u);
  assert.equal(editDraft(draft, [{ action: 'add', name: 'Bolt Example', count: 4 }], data).changes[0], '+4 Bolt Example');
});

test('search finds cards by what they do, and an exact name comes first', async () => {
  const { searchCards, readQuery } = await import('../server/magic/catalog.mjs');
  const fn = fields => card({ ...fields });
  const many = [
    fn({ name: 'Burnished Example', identity: '', type: 'Artifact Creature', text: 'Sacrifice it: search for basics.', tags: ['ramp'], edhrec_rank: 1 }),
    fn({ name: 'Shock Example', identity: 'R', text: 'Deal 2 damage to any target.', tags: ['burn', 'removal'], edhrec_rank: 5 }),
    fn({ name: 'Wrath Example', identity: 'W', type: 'Sorcery', text: 'Destroy all creatures.', tags: ['sweeper', 'removal'], edhrec_rank: 9 }),
    fn({ name: 'Bog Example', identity: '', type: 'Land', text: 'Exile target player\'s graveyard.', tags: ['hate-graveyard'], edhrec_rank: 3 }),
    fn({ name: 'Boots Example', identity: '', type: 'Artifact — Equipment', text: 'Equipped creature has hexproof.', tags: ['protection'], edhrec_rank: 2 }),
    fn({ name: 'Lightning Example', identity: 'R', text: 'Deal 3 damage to any target.', tags: ['burn'], edhrec_rank: 4 }),
  ];
  const d = { cards: many, byName: new Map(many.map(c => [c.name.toLowerCase(), c])) };
  const names = query => searchCards(d, { query }).cards.map(c => c.name);
  assert.deepEqual(names('burn'), ['Lightning Example', 'Shock Example'], 'by the burn tag; "Burnished" is only a name fragment');
  assert.deepEqual(names('board wipe'), ['Wrath Example']);
  assert.deepEqual(names('graveyard hate'), ['Bog Example']);
  assert.deepEqual(names('protection'), ['Boots Example']);
  assert.deepEqual(names('ramp'), ['Burnished Example']);
  assert.equal(names('Shock Example')[0], 'Shock Example', 'an exact name comes first');
  // A card named like a common word comes first without hiding the cards that do the thing.
  const sac = [...many, fn({ name: 'Sacrifice', identity: 'B', type: 'Instant', text: 'As an additional cost, sacrifice a creature.', edhrec_rank: 99 }),
    fn({ name: 'Seer Example', identity: 'B', type: 'Creature', text: 'Sacrifice a creature: Scry 1.', edhrec_rank: 7 })];
  const sd = { cards: sac, byName: new Map(sac.map(c => [c.name.toLowerCase(), c])) };
  assert.deepEqual(searchCards(sd, { query: 'sacrifice' }).cards.map(c => c.name), ['Sacrifice', 'Burnished Example', 'Seer Example']);
  assert.deepEqual(searchCards(sd, { query: 'sacrifice', type: 'creature' }).cards.map(c => c.name), ['Burnished Example', 'Seer Example']);
  assert.deepEqual(names('cheap burn'), ['Lightning Example', 'Shock Example'], 'filler words are ignored');
  assert.deepEqual(names('hate-graveyard'), ['Bog Example'], 'a tag name works as a query');
  assert.deepEqual(readQuery(d, 'sac_fodder').concepts[0].tags, ['death trigger-self', 'leaves body behind', 'recursion-self', 'multiple bodies'], 'sac fodder is a function');
  assert.deepEqual(searchCards(d, { query: '1-drop burn' }).cards.map(c => c.name), ['Lightning Example', 'Shock Example'], '"1-drop" means mana value 1');
  assert.deepEqual(searchCards(d, { query: '2 drop burn' }).cards.map(c => c.name), [], 'no burn costs 2 here');
  assert.deepEqual(readQuery(d, 'cheap board wipe for white').concepts.map(c => c.phrase), ['board wipe']);
});
