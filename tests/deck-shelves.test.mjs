import assert from 'node:assert/strict';
import test from 'node:test';
import { deckShelves, shelfName } from '../public/js/deck-shelves.js';

test('decks stand on shelves: starred, your own, by kind, unsaved, precons, each by name and only once', () => {
  const d = (ref, name, more = {}) => ({ ref, name, source: 'workshop', version: 1, ...more });
  const all = [d('p', 'Sliver Swarm (WUBRG)', { source: 'stock', version: undefined }), d('n', "Brad's Neriv"), d('x', 'zurgo', { version: undefined }), d('a', "Brad's Azusa"), d('r', 'Urza Tron', { archetype: 'ramp' }), d('k', 'Burn', { archetype: 'aggro' }), d('s', 'Jund', { archetype: 'midrange' }), d('w', 'Odd', { archetype: 'stax' })];
  assert.deepEqual(deckShelves(all, ['s', 'gone']).map(s => [s.id, s.decks.map(x => x.ref).join('')]), [['star', 's'], ['mine', 'an'], ['aggro', 'k'], ['ramp', 'r'], ['stax', 'w'], ['draft', 'x'], ['precon', 'p']]);
  assert.deepEqual(deckShelves([]), []); assert.equal(shelfName('Sliver Swarm (WUBRG)'), 'Sliver Swarm'); assert.equal(shelfName('Kithkin (2008)'), 'Kithkin (2008)');
});
