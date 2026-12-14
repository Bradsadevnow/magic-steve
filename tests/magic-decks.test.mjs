import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listDecks, parseDeck, readDeckDetail, resolveDeckPath } from '../server/magic/decks.mjs';

test('parseDeck parses maindeck and sideboard counts', () => {
  const parsed = parseDeck('NAME: Test\n4 [FDN:721] Boros Charm\n9 Mountain\nSB: 2 [TDC:203] Abrade\n');
  assert.equal(parsed.mainCount, 13);
  assert.equal(parsed.sideCount, 2);
  assert.equal(parsed.main[0].name, 'Boros Charm');
  assert.equal(parsed.sideboard[0].name, 'Abrade');
});

test('listDecks and resolveDeckPath discover decks and block outside paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-decks-'));
  try {
    const steveDir = path.join(dir, 'steve');
    const sampleDir = path.join(dir, 'sample', 'Modern');
    fs.mkdirSync(steveDir, { recursive: true });
    fs.mkdirSync(sampleDir, { recursive: true });
    fs.writeFileSync(path.join(steveDir, 'boros-aggro.dck'), '4 Mountain\n');
    fs.writeFileSync(path.join(sampleDir, 'Burn.dck'), '4 Lightning Bolt\n');

    const roots = [{ label: 'Steve Decks', dir: steveDir }, { label: 'Sample Decks', dir: path.join(dir, 'sample') }];
    const decks = listDecks({ roots });
    assert.equal(decks.length, 2);
    assert.equal(decks[0].name, 'boros-aggro');
    assert.equal(decks[0].colors, 'R');
    assert.equal(decks[1].category, 'Modern');

    assert.ok(resolveDeckPath('Burn', { roots })?.endsWith('/Burn.dck'));
    assert.equal(resolveDeckPath('C:/Windows/win.ini', { roots }), null);
    assert.equal(readDeckDetail('Burn', { roots }).mainCount, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
