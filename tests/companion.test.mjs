import test from 'node:test';
import assert from 'node:assert/strict';
import { companionIn, deckFileText } from '../server/magic/workshop.mjs';
import { playable } from '../server/magic/catalog.mjs';
import { named } from '../public/js/play-prompt.js';

const card = (name, keywords = []) => [name.toLowerCase(), { name, keywords }];
const catalog = { byName: new Map([card("Be'lakor, the Dark Master", ['Flying']), card('Gyruda, Doom of Depths', ['Companion', 'Mill']), card('Tymna the Weaver', ['Partner'])]) };
const list = (...names) => ({ sideCount: names.length, sideboard: names.map(name => ({ name, count: 1 })) });

test('a companion beside the commander is kept, and a lone legend or a partner is not one', () => {
  const lead = "Be'lakor, the Dark Master", gyruda = 'Gyruda, Doom of Depths';
  assert.equal(companionIn(list(lead, gyruda), lead, catalog), gyruda);
  assert.equal(companionIn(list(gyruda, lead), lead, catalog), gyruda);
  assert.equal(companionIn(list(gyruda), gyruda, catalog), null, 'alone there, Gyruda is the commander');
  assert.equal(companionIn(list(lead, 'Tymna the Weaver'), lead, catalog), null);
});

test('the file for the table carries the companion beside the commander', () => {
  const at = (name, number) => [name.toLowerCase(), { set: 'TST', number, name }], printings = new Map([at('Swamp', 1), at("Be'lakor, the Dark Master", 2), at('Gyruda, Doom of Depths', 3)]);
  const text = deckFileText({ name: 'Demons', draft: { commander: "Be'lakor, the Dark Master", cards: [{ name: 'Swamp', count: 99 }], sideboard: [{ name: 'Gyruda, Doom of Depths', count: 1 }] } }, printings);
  assert.match(text, /\nSB: 1 \[TST:2\] Be'lakor, the Dark Master\nSB: 1 \[TST:3\] Gyruda, Doom of Depths\n/u);
});

test('a companion waiting outside the game is offered by name', () => {
  const c = named({ id: 'p9', name: 'Not on the board shown: Companion — Your starting deck contains only cards with even mana values.' });
  assert.deepEqual([c.id, c.name, c.companion], ['p9', 'Gyruda, Doom of Depths', true]);
  assert.equal(named({ name: 'Not on the board shown: Companion — Something newer.' }).name, 'Your companion');
  const other = { id: 'p1', name: 'Not on the board shown: Play Wastes' };
  assert.equal(named(other), other);
});

test('a name with an accent is found the way XMage writes it', () => {
  assert.equal(playable(new Set(['Seance Board']), 'Séance Board'), true);
  assert.equal(playable(new Set(['Jotun Grunt']), 'Séance Board'), false);
  const text = deckFileText({ name: 'x', draft: { cards: [{ name: 'Séance Board', count: 1 }] } }, new Map([['seance board', { set: 'DSC', number: 40, name: 'Seance Board' }]]));
  assert.match(text, /1 \[DSC:40\] Seance Board/u);
});
