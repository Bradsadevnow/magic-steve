import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findDecks, suggestMatch, deckResultText } from '../server/magic/deck-tools.mjs';
import { resultForPrompt } from '../server/tools/runtime.mjs';

// A tiny shelf in a temp folder: never Brad's real deck folders.
function shelf(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-decks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, cards) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), cards.map(([n, name, set = 'M10']) => `${n} [${set}:1] ${name}`).join('\n'));
  };
  write('Standard/boros-aggro.dck', [[4, 'Lightning Bolt'], [4, "Elite Vanguard"], [10, 'Mountain'], [10, 'Plains']]);
  write('Standard/selesnya-landfall.dck', [[4, 'Steppe Lynx'], [4, 'Llanowar Elves'], [10, 'Forest'], [10, 'Plains']]);
  write('Modern/mono-red-burn.dck', [[4, 'Lava Spike'], [20, 'Mountain']]);
  return [{ dir, label: 'Test' }];
}

test('find_decks searches names, folders and cover cards, filters by colour, and hides paths from Steve', t => {
  const roots = shelf(t);
  const land = findDecks({ query: 'landfall' }, { roots });
  assert.deepEqual(land.decks.map(d => d.name), ['selesnya-landfall']);
  assert.equal(land.shelf, 3);
  assert.equal(findDecks({ query: 'lava spike' }, { roots }).decks[0].name, 'mono-red-burn', 'the cover card counts');
  const red = findDecks({ colors: 'r' }, { roots });
  assert.deepEqual(red.decks.map(d => d.name), ['mono-red-burn', 'boros-aggro'], 'exact colours first');
  assert.equal(findDecks({ query: 'dragons' }, { roots }).decks.length, 0);
  const text = deckResultText(land);
  assert.match(text, /selesnya-landfall/);
  assert.doesNotMatch(text, /\.dck|[\\/]/u, 'Steve reads names, never file paths');
  assert.doesNotMatch(text, /\bBrad\b/);
  assert.match(deckResultText(findDecks({ query: 'dragons' }, { roots })), /no deck/);
});

test('suggest_match resolves loose names, defaults to coaching, and only ever describes a card', t => {
  const roots = shelf(t);
  const m = suggestMatch({ deck: 'Boros Aggro', opponent: 'landfall', run: 'autonomous' }, { roots });
  assert.equal(m.deck.name, 'boros-aggro');
  assert.equal(m.opponent.name, 'selesnya-landfall');
  assert.deepEqual(m.guessed, ['selesnya-landfall'], 'a name with dashes is still exact; a single word is a guess');
  assert.equal(m.run, 'autonomous');
  assert.equal(suggestMatch({ deck: 'boros-aggro', run: 'chaos' }, { roots }).run, 'coaching');
  const missing = suggestMatch({ deck: 'nope deck' }, { roots });
  assert.equal(missing.deck, null);
  assert.match(deckResultText(missing), /no deck called "nope deck"/);
  const said = resultForPrompt({ decision: 'ACCEPT', fetched: m });
  assert.match(said, /NOT set up yet/);
  assert.match(said, /say so/);
});
