import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRules, lookupRule, keywordsIn, rulesBlock } from '../server/magic/rules.mjs';
import { slimCard, tagIndex, searchCards, cardByName } from '../server/magic/catalog.mjs';
import { cardSearch, rulesLookup, cardResultText } from '../server/magic/card-tools.mjs';
import { cardInfo } from '../server/magic/card-art.mjs';
import { resultForPrompt } from '../server/tools/runtime.mjs';
import { conditionKey } from '../server/magic/summarize.mjs';
import { magicStats } from '../server/magic/stats.mjs';

// A cut-down Comprehensive Rules in Wizards' shape: a contents list that repeats the headings, then the rules, the glossary, credits.
const RULES_TXT = '﻿Magic: The Gathering Comprehensive Rules\r\n\r\nThese rules are effective as of November 6, 2026.\r\n\r\nContents\r\n\r\n1. Game Concepts\r\n7. Additional Rules\r\nGlossary\r\nCredits\r\n\r\n'
  + [
    '1. Game Concepts', '100. General',
    '100.1. These Magic rules apply to any Magic game with two or more players.',
    '100.1a A two-player game is a game that begins with only two players.',
    'Example: A long example that belongs to 100.1a.',
    '7. Additional Rules', '701. Keyword Actions',
    '701.1. Most actions described in a card’s rules text use the standard English definitions.',
    '701.2. Destroy', '701.2a To destroy a permanent, move it from the battlefield to its owner’s graveyard.',
    '701.22. Scry', '701.22a To “scry N” means to look at the top N cards of your library.',
    '702. Keyword Abilities',
    '702.1. Most abilities describe exactly what they do in the card’s rules text.',
    '702.6. Equip', '702.6a Equip is an activated ability of Equipment cards. “Equip [cost]” means “[Cost]: Attach this permanent to target creature you control. Activate only as a sorcery.”',
    '702.6b For more information about Equipment, see rule 301, “Artifacts.”',
    '702.9. Flying', '702.9a Flying is an evasion ability.', '702.9b A creature with flying can’t be blocked except by creatures with flying and/or reach.',
    'Glossary', 'Any Target\r\nA spell or ability may require “any target.” See rule 115.4.', 'Target\r\nA preselected object or player a spell or ability will affect.',
    'Credits', 'Magic: The Gathering Original Game Design: Richard Garfield',
  ].join('\r\n\r\n');

test('the rules parse past the contents list into numbered rules, a glossary and a keyword index', () => {
  const d = parseRules(RULES_TXT);
  assert.equal(d.effective, 'November 6, 2026');
  assert.equal(d.rules['702.6'].title, 'Equip');
  assert.equal(d.rules['702.6a'].parent, '702.6');
  assert.equal(d.rules['702.6'].parent, '702');
  assert.deepEqual(d.rules['702.6'].children, ['702.6a', '702.6b']);
  assert.deepEqual(d.rules['100.1a'].examples, ['A long example that belongs to 100.1a.']);
  assert.equal(d.glossary.Target, 'A preselected object or player a spell or ability will affect.');
  assert.ok(!('Credits' in d.glossary) && !Object.keys(d.glossary).some(k => k.includes('Garfield')));
  assert.deepEqual(Object.keys(d.keywords).sort(), ['destroy', 'equip', 'flying', 'scry']);
  assert.equal(lookupRule(d, 'EQUIP').id, '702.6');
  assert.equal(lookupRule(d, 'rule 702.9b').lines[0], '702.9b A creature with flying can’t be blocked except by creatures with flying and/or reach.');
  assert.equal(lookupRule(d, 'any target').title, 'Any Target');
  assert.equal(lookupRule(d, 'banding'), null);
  // Keyword actions too plain to explain ("destroy") are left out; whole words only.
  assert.deepEqual(keywordsIn(d, ['Destroy target creature. Scry 1.', 'Flying', 'Equip {2}', 'Overflying']).map(k => k.name), ['Scry', 'Equip', 'Flying']);
});

test('the RULES block explains the keywords in view and what a target is, and is absent with nothing to explain', () => {
  const d = parseRules(RULES_TXT);
  const p = { message: 'Select a target for Shock', board: [{ is_you: true, battlefield: [{ name: 'Bonesplitter', rules: ['Equip {1}'] }], hand: [{ name: 'Shock', rules: ['Shock deals 2 damage to any target.'] }] },
    { battlefield: [{ name: 'Wind Drake', rules: ['Flying'] }] }] };
  const b = rulesBlock(d, p);
  assert.deepEqual(b.ids, ['702.6', '702.9', 'glossary:Target', 'glossary:Any Target']);
  assert.match(b.text, /^Equip \(702\.6a\): Equip is an activated ability/m);
  assert.match(b.text, /^Flying \(702\.9a, 702\.9b\): Flying is an evasion ability\. A creature with flying can’t be blocked/m, 'a short first rule brings the next one');
  assert.equal(rulesBlock(d, { message: 'Play spells?', board: [{ is_you: true, battlefield: [{ name: 'Grizzly Bears', rules: [] }] }] }), null);
  assert.equal(rulesBlock(null, p), null);
});

test('environment 80: a decision explains the keywords it can act on or face, not those of hand cards it can\'t play', () => {
  const d = parseRules(RULES_TXT);
  const board = [{ is_you: true, battlefield: [], hand: [{ id: 'p1', name: 'Bonesplitter', rules: ['Equip {1}'] }, { id: 'p2', name: 'Wind Drake', rules: ['Flying'] }] },
    { battlefield: [] }];
  const p = { message: 'Play spells', board, choices: [{ id: 'p2', name: 'Wind Drake', action: 'cast' }] };
  assert.deepEqual(rulesBlock(d, p).ids, ['702.6', '702.9'], 'the planner\'s view still covers the whole hand');
  assert.deepEqual(rulesBlock(d, p, { scope: 'action' }).ids, ['702.9'], 'Equip on a hand card that is not a choice is left out');
  const theirs = { ...p, choices: [], board: [board[0], { battlefield: [{ id: 'p9', name: 'Bonesplitter', rules: ['Equip {1}'] }] }] };
  assert.deepEqual(rulesBlock(d, theirs, { scope: 'action' }).ids, ['702.6'], 'what is on the battlefield is in view');
});

const RAW = [
  { object: 'card', name: 'Puresteel Paladin', oracle_id: 'o1', layout: 'normal', mana_cost: '{W}{W}', cmc: 2, colors: ['W'], color_identity: ['W'], type_line: 'Creature — Human Knight',
    oracle_text: 'Whenever an Equipment you control enters, you may draw a card.', keywords: ['Metalcraft'], power: '2', toughness: '2', rarity: 'rare',
    legalities: { modern: 'legal', commander: 'legal', standard: 'not_legal' }, edhrec_rank: 591, image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/p.jpg' } },
  { object: 'card', name: 'Bonesplitter', oracle_id: 'o2', layout: 'normal', mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], type_line: 'Artifact — Equipment',
    oracle_text: 'Equipped creature gets +2/+0.\nEquip {1}', keywords: ['Equip'], rarity: 'common', legalities: { modern: 'legal', commander: 'legal' }, edhrec_rank: 900 },
  { object: 'card', name: 'Akiri, Line-Slinger', oracle_id: 'o3', layout: 'normal', mana_cost: '{R}{W}', cmc: 2, colors: ['R', 'W'], color_identity: ['W', 'R'], type_line: 'Legendary Creature — Kor Soldier Ally',
    oracle_text: 'First strike, vigilance\nAkiri gets +1/+0 for each artifact you control.\nPartner', keywords: ['First strike', 'Vigilance', 'Partner'], power: '0', toughness: '4', rarity: 'rare',
    legalities: { commander: 'legal', legacy: 'legal' }, edhrec_rank: 3000 },
  { object: 'card', name: 'Delver of Secrets // Insectile Aberration', oracle_id: 'o4', layout: 'transform', cmc: 1, color_identity: ['U'], legalities: { modern: 'legal' },
    card_faces: [{ name: 'Delver of Secrets', mana_cost: '{U}', type_line: 'Creature — Human Wizard', oracle_text: 'At the beginning of your upkeep, look at the top card of your library.', colors: ['U'], power: '1', toughness: '1', image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/d.jpg' } },
      { name: 'Insectile Aberration', mana_cost: '', type_line: 'Creature — Human Insect', oracle_text: 'Flying', colors: ['U'], power: '3', toughness: '2' }] },
  { object: 'card', name: 'Not In XMage Yet', oracle_id: 'o5', layout: 'normal', mana_cost: '{R}', cmc: 1, colors: ['R'], color_identity: ['R'], type_line: 'Artifact — Equipment', oracle_text: 'Equip {R}', legalities: {} },
  { object: 'card', name: 'Goblin Token', oracle_id: 'o6', layout: 'token', type_line: 'Token Creature — Goblin', legalities: {} },
];
const TAGS = [
  { id: 't1', label: 'removal', type: 'oracle', parent_ids: [], taggings: [] },
  { id: 't2', label: 'synergy-equipment', type: 'oracle', parent_ids: [], taggings: [{ oracle_id: 'o1' }, { oracle_id: 'o3' }] },
  { id: 't3', label: 'cycle-som-knights', type: 'oracle', parent_ids: [], taggings: [{ oracle_id: 'o1' }] },
];

function catalog() {
  const xmage = new Set(['Puresteel Paladin', 'Bonesplitter', 'Akiri, Line-Slinger', 'Delver of Secrets']);
  const cards = RAW.map(raw => slimCard(raw, { xmage, tags: tagIndex(TAGS) })).filter(Boolean);
  const data = { cards, byName: new Map() };
  for (const c of cards) { data.byName.set(c.name.toLowerCase(), c); if (c.front) data.byName.set(c.front.toLowerCase(), c); }
  return data;
}

test('the catalog slims Scryfall cards, marks XMage and commanders, keeps useful tags, and drops tokens', () => {
  const d = catalog();
  assert.equal(d.cards.length, 5, 'the token is gone');
  const paladin = cardByName(d, 'puresteel paladin');
  assert.deepEqual([paladin.cost, paladin.mv, paladin.identity, paladin.pt, paladin.xmage, paladin.commander], ['{W}{W}', 2, 'W', '2/2', true, false]);
  assert.deepEqual(paladin.legal, ['modern', 'commander']);
  assert.deepEqual(paladin.tags, ['synergy-equipment'], 'trivia tags (cycles) are left out');
  assert.equal(cardByName(d, 'Akiri, Line-Slinger').identity, 'WR', 'colours in WUBRG order');
  assert.equal(cardByName(d, 'Akiri, Line-Slinger').commander, true);
  const delver = cardByName(d, 'Delver of Secrets');
  assert.equal(delver.name, 'Delver of Secrets // Insectile Aberration', 'found by its front face');
  assert.equal(delver.xmage, true, 'XMage names double-faced cards by the front');
  assert.equal(delver.art, 'https://cards.scryfall.io/art_crop/d.jpg');
  assert.equal(cardByName(d, 'Not In XMage Yet').xmage, false);
});

test('card search fits the deck’s colours, filters by type, format, mana and commander, and skips what XMage can’t play', () => {
  const d = catalog();
  const names = opts => searchCards(d, opts).cards.map(c => c.name);
  assert.deepEqual(names({ query: 'equipment', colors: 'RW' }), ['Bonesplitter', 'Puresteel Paladin', 'Akiri, Line-Slinger'], 'type line beats tags; then most-played first; XMage only');
  assert.deepEqual(names({ query: 'equipment', colors: 'R' }), ['Bonesplitter'], 'colourless fits every deck; W is outside R');
  assert.deepEqual(names({ query: 'equipment', colors: 'R', xmageOnly: false }), ['Bonesplitter', 'Not In XMage Yet']);
  assert.deepEqual(names({ type: 'creature', format: 'modern' }), ['Puresteel Paladin', 'Delver of Secrets // Insectile Aberration']);
  assert.deepEqual(names({ commander: true }), ['Akiri, Line-Slinger']);
  assert.deepEqual(names({ query: 'equipment', maxMv: 1 }), ['Bonesplitter']);
  assert.deepEqual(names({ query: 'bonesplitter equip' }), ['Bonesplitter']);
  assert.deepEqual(names({ query: 'nothing like this' }), []);
});

test('the chat tools read built files only, say so when they are missing, and hand Steve plain text', () => {
  const d = catalog();
  const found = cardSearch({ query: 'equipment', colors: 'RW', commander: 'yes', mv: '3' }, { load: () => d });
  assert.deepEqual(found.cards.map(c => c.name), ['Akiri, Line-Slinger']);
  assert.equal(found.mv, 3);
  const text = resultForPrompt({ decision: 'ACCEPT', fetched: found });
  assert.match(text, /^TOOL RESULT \(search_cards\) for "equipment", colors RW, mana value ≤ 3, can be a commander/);
  assert.match(text, /- Akiri, Line-Slinger \{R\}\{W\} · Legendary Creature — Kor Soldier Ally 0\/4 · First strike, vigilance \/ Akiri/);
  assert.doesNotMatch(text, /\bBrad\b|https?:/);
  assert.match(cardResultText(cardSearch({}, { load: () => null })), /isn't built/);
  const rules = parseRules(RULES_TXT);
  const r = rulesLookup({ query: 'equip' }, { load: () => rules });
  assert.match(cardResultText(r), /Comprehensive Rules \(effective November 6, 2026\), 702\.6 Equip:\n702\.6a Equip is/);
  assert.match(cardResultText(rulesLookup({ query: 'banding' }, { load: () => rules })), /nothing in the Comprehensive Rules matches "banding"/);
  assert.match(cardResultText(rulesLookup({ query: 'x' }, { load: () => null })), /aren't built/);
});

test('the Table hover reads the catalog first and never asks Scryfall for a card it knows', async () => {
  const d = catalog();
  let asked = 0;
  const info = await cardInfo('Delver of Secrets', { catalog: () => d, fetchImpl: async () => { asked += 1; throw new Error('no network'); } });
  assert.equal(asked, 0);
  assert.equal(info.name, 'Delver of Secrets // Insectile Aberration');
  assert.equal(info.oracle_text, 'At the beginning of your upkeep, look at the top card of your library.\n—\nFlying');
  assert.deepEqual([info.power, info.toughness], ['1', '1']);
});

test('games with the RULES block pool apart from games without it, in the summary and in Stats', () => {
  const meta = { env_version: 3, mode: 'knowledge', temperature: 0.2, opponent: 'cpu', model: 'gemma' };
  assert.notEqual(conditionKey(meta), conditionKey({ ...meta, rules: { on: true, effective: 'November 6, 2026' } }));
  assert.equal(conditionKey(meta), conditionKey({ ...meta, rules: undefined }), 'games from before the switch read as off');
  const games = [{ meta, result: { winner: 'Steve' }, decisions: [] }, { meta: { ...meta, rules: { on: true } }, result: { winner: 'Steve' }, decisions: [] }];
  const rungs = magicStats({ games, scores: [], decks: [] }).by_rung.map(r => r.rung ?? r.name ?? r.key).sort();
  assert.deepEqual(rungs, ['knowledge', 'knowledge + rules']);
});
