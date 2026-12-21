import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deckCover, listDecks, parseDeck, readDeckDetail, resolveDeckPath } from '../server/magic/decks.mjs';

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
    assert.equal(decks[0].cover, null, 'a deck of only lands has no cover');
    assert.equal(decks[1].cover, 'Lightning Bolt');
    assert.equal(decks[1].count, 4);

    assert.ok(resolveDeckPath('Burn', { roots })?.endsWith('/Burn.dck'));
    assert.equal(resolveDeckPath('C:/Windows/win.ini', { roots }), null);
    assert.equal(readDeckDetail('Burn', { roots }).mainCount, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a deck\'s cover is its most-played spell, never a land', () => {
  assert.equal(deckCover(parseDeck('20 Mountain\n4 Sacred Foundry\n3 Shock\n4 Boros Charm\n4 Lightning Helix\n')), 'Boros Charm');
  assert.equal(deckCover(parseDeck('10 Snow-Covered Island\n4 Steam Vents\n')), null);
});


test('card art waits out Scryfall\'s "slow down", and only a card that doesn\'t exist is remembered as missing', async (t) => {
  // A scratch copy of server/, so the art lands in a temp data/ folder and never in Steve's.
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-art-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  const { cardArt, cardInfo } = await import(pathToFileURL(path.join(root, 'server', 'magic', 'card-art.mjs')).href);
  const image = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  const calls = {};
  const fetchImpl = async (url) => {
    const name = new URL(url).searchParams.get('exact');
    calls[name] = (calls[name] || 0) + 1;
    if (name === 'Busy Card' && calls[name] === 1) return new Response('', { status: 429, headers: { 'retry-after': '0' } });
    if (name === 'Flaky Card' && calls[name] === 1) return new Response('', { status: 503 });
    if (name === 'Not A Card') return new Response('', { status: 404 });
    return image();
  };
  assert.ok(await cardArt('Busy Card', { fetchImpl }), 'a 429 is waited out and retried');
  assert.equal(calls['Busy Card'], 2);
  assert.equal(await cardArt('Flaky Card', { fetchImpl }), null, 'a failing Scryfall gives no art this time');
  assert.ok(await cardArt('Flaky Card', { fetchImpl }), '...and is asked again next time');
  assert.equal(await cardArt('Not A Card', { fetchImpl }), null);
  assert.equal(await cardArt('Not A Card', { fetchImpl }), null);
  assert.equal(calls['Not A Card'], 1, 'a card that does not exist is asked about once');
  const seenUrls = [];
  const tokenFetch = async (url) => {
    seenUrls.push(String(url));
    if (String(url).includes('/cards/search?')) {
      return new Response(JSON.stringify({
        data: [{ name: 'Orc Army', image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/orc-army.jpg' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return image();
  };
  assert.ok(await cardArt('Orc Army Token', { fetchImpl: tokenFetch }), 'tokens fetch art via Scryfall token search');
  assert.ok(seenUrls[0].includes('/cards/search?') && seenUrls[0].includes('is%3Atoken'));
  assert.equal(seenUrls[1], 'https://cards.scryfall.io/art_crop/orc-army.jpg');
  assert.ok(fs.existsSync(path.join(root, 'data', 'magic', 'art')), 'art is kept in the copy\'s own data folder');

  // This was the shape of Scryfall's first Demon result for Ob Nixilis's token.
  const oldKey = createHash('sha256').update('demon token').digest('hex').slice(0, 20);
  const oldFile = path.join(root, 'data', 'magic', 'art', oldKey);
  fs.writeFileSync(oldFile + '.jpg', 'wrong cached side');
  fs.writeFileSync(oldFile + '.json', JSON.stringify({ name: 'Angel // Demon', power: '4', toughness: '4' }));
  const angel = { name: 'Angel', type_line: 'Token Creature — Angel', power: '4', toughness: '4',
    oracle_text: 'Flying', image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/front/angel.jpg' } };
  const demon = { name: 'Demon', type_line: 'Token Creature — Demon', power: '5', toughness: '5',
    oracle_text: 'Flying', image_uris: { art_crop: 'https://cards.scryfall.io/art_crop/back/demon.jpg' } };
  const faceRequests = [];
  const fetchFaces = async url => {
    faceRequests.push(String(url));
    return String(url).includes('/cards/search?')
      ? Response.json({ data: [{ name: 'Angel // Demon', card_faces: [angel, demon] }] })
      : image();
  };
  const demonFile = await cardArt('Demon Token', { fetchImpl: fetchFaces });
  assert.ok(demonFile);
  assert.notEqual(demonFile, oldFile + '.jpg');
  assert.equal(faceRequests[1], demon.image_uris.art_crop);
  assert.deepEqual(await cardInfo('Demon Token', { fetchImpl: fetchFaces, catalog: () => null }), {
    name: 'Demon', mana_cost: '', type_line: 'Token Creature — Demon', oracle_text: 'Flying', power: '5', toughness: '5',
  });
  assert.ok(!faceRequests.includes(angel.image_uris.art_crop), 'the old Angel art is never fetched for the Demon');
});

test('cleanDeckDisplayName and deckSignatureCards format Modern archetype names and top spells', async () => {
  const { cleanDeckDisplayName, deckSignatureCards } = await import('../server/magic/decks.mjs');
  assert.equal(cleanDeckDisplayName('Boros-Energy'), 'Boros Energy');
  assert.equal(cleanDeckDisplayName('Death-S-Shadow'), "Death's Shadow");
  assert.equal(cleanDeckDisplayName('4-5c-Omnath'), '4-5c Omnath');
  assert.equal(cleanDeckDisplayName("Anthony Eason's Red Deck Wins (5-0) Top 8"), 'Red Deck Wins');
  assert.equal(cleanDeckDisplayName('2014 GP Prague - Burn by Jane Doe'), 'Burn');
  assert.deepEqual(deckSignatureCards({
    main: [
      { name: 'Mountain', count: 20 },
      { name: 'Monastery Swiftspear', count: 4 },
      { name: 'Lightning Bolt', count: 4 },
      { name: 'Eidolon of the Great Revel', count: 3 },
      { name: 'Lava Spike', count: 2 },
    ],
  }, 3), ['Monastery Swiftspear', 'Lightning Bolt', 'Eidolon of the Great Revel']);
});

test('a stock list that files its commander in the main deck loads as 99 plus that commander (2026-12-20)', async () => {
  const { stockCommanderList, stockDeckText } = await import('../server/magic/decks.mjs');
  const filler = Array.from({ length: 96 }, (_, i) => `1 [CMM:${i + 1}] Filler ${i}`);
  const text = ['1 [CMM:2] Kozilek, the Great Distortion', '1 [CMM:708] Omarthis, Ghostfire Initiate', ...filler, '1 [CMM:704] Zhulodok, Void Gorger', '1 [MH3:298] Worn Powerstone', ''].join('\n');
  const raw = parseDeck(text);
  assert.equal(raw.mainCount, 100);
  const listed = stockCommanderList(raw, { name: 'Eldrazi Unbound (C)' });
  assert.equal(listed.commander, 'Zhulodok, Void Gorger', 'the face commander, not Kozilek');
  assert.equal(listed.main.reduce((n, c) => n + c.count, 0), 99);
  const moved = parseDeck(stockDeckText(text, listed.commander));
  assert.deepEqual([moved.mainCount, moved.sideCount, moved.sideboard[0].name, moved.sideboard[0].set], [99, 1, 'Zhulodok, Void Gorger', 'CMM:704']);
  assert.equal(stockCommanderList(raw, { name: 'Unknown deck' }), null, 'no table entry and no catalog: left out, not guessed');
  const catalog = {};
  const byName = (_c, name) => ({ 'Kozilek, the Great Distortion': { name, identity: '', commander: true } }[name] ?? { name, identity: '', commander: false });
  assert.equal(stockCommanderList(raw, { name: 'Unknown deck', catalog, byName }).commander, 'Kozilek, the Great Distortion', 'one eligible card of full identity is used');
  const asWritten = parseDeck([...filler.slice(0, 99 - 96), ...filler, 'SB: 1 [CMM:704] Zhulodok, Void Gorger'].join('\n'));
  assert.equal(stockCommanderList(asWritten, {}).moved, false);
  assert.equal(stockCommanderList(parseDeck(filler.join('\n')), { name: 'Eldrazi Unbound (C)' }), null, 'a short list stays out');
});
