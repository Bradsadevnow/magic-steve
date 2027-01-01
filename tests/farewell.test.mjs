// What became of a card that left (2027-01-01): exile, blink and a shuffle leave no line in XMage's log, so the board tells.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blame, createFarewell, diedIn } from '../public/js/farewell.js';

const card = (id, name, more = {}) => ({ id, name, ...more });
const player = (name, battlefield, more = {}) => ({ name, battlefield, graveyard: [], exile: [], command_zone: [], hand_size: 3, ...more });
const bee = card('p1', 'Ms. Bumbleflower'), tithe = card('p2', 'Smothering Tithe'), owl = card('p3', 'Nadir Kraken');
/** One look, then the next. What the second one says. */
const after = (a, b) => { const f = createFarewell(); f.see({ id: 'g', turn: 9, ...a }, 1000); return f.see({ id: 'g', turn: 9, ...b }, 2000).map(x => ({ ...x, ids: x.ids[0], turn: undefined, at: undefined })); };
const pick = (x, ...keys) => keys.map(k => x[k]);

test('a board wipe names the card that did it, and where each thing went', () => {
  const wipe = { id: 's1', name: 'Austere Command', owner: 'Codex', rules: ['Choose two — Destroy all artifacts; or destroy all creatures.'] };
  const out = after({ board: [player('Brad', [bee, owl]), player('Codex', [])], stack: [wipe] },
    { board: [player('Brad', [], { graveyard: [owl], command_zone: [bee] }), player('Codex', [])], events: [{ n: 5, type: 'log', turn: 9, text: 'Nadir Kraken [abc] was destroyed (Brad)' }] });
  assert.deepEqual(out.map(x => pick(x, 'n', 'who', 'how')), [['Ms. Bumbleflower', 'Brad', 'command'], ['Nadir Kraken', 'Brad', 'died']]);
  assert.ok(out.every(x => x.by.n === 'Austere Command' && x.by.who === 'Codex' && x.by.sure));
  assert.deepEqual(blame(out[0].by, 'Brad'), ['Codex’s', 'Austere Command', '']);
});

test('exile, a bounce, a theft and a token that is simply gone', () => {
  const swords = { id: 's', name: 'Swords to Plowshares', owner: 'GPT', rules: ['Exile target creature.'], targets: [{ id: 'p1', name: 'Ms. Bumbleflower' }] };
  const start = { board: [player('Brad', [bee, card('t1', 'Treasure Token', { token: true })]), player('GPT', [])], stack: [swords] };
  assert.deepEqual(after(start, { board: [player('Brad', [card('t1', 'Treasure Token', { token: true })], { exile: [bee] }), player('GPT', [])] }).map(x => pick(x, 'how', 'zone')), [['exiled', 'exile']]);
  assert.equal(after(start, { board: [player('Brad', [card('t1', 'Treasure Token', { token: true })], { hand_size: 4 }), player('GPT', [])] })[0].how, 'bounced');
  const took = after(start, { board: [player('Brad', [card('t1', 'Treasure Token', { token: true })]), player('GPT', [bee])] })[0]; assert.deepEqual(pick(took, 'how', 'to'), ['taken', 'GPT']);
  assert.deepEqual(after(start, { board: [player('Brad', [bee]), player('GPT', [])], stack: [swords] }).map(x => x.how), ['gone']);
});

test('a blink says it went and came back, whether or not anybody saw it gone', () => {
  const shift = { id: 's', name: 'Cloudshift', owner: 'Brad', rules: ['Exile target creature you control, then return that card to the battlefield under your control.'], targets: [{ id: 'p1' }] };
  const here = { board: [player('Brad', [bee])], stack: [shift] };
  assert.deepEqual(after(here, { board: [player('Brad', [bee])] }).map(x => pick(x, 'n', 'how')), [['Ms. Bumbleflower', 'blinked']]);
  assert.deepEqual(after(here, { board: [player('Brad', [bee])], events: [{ n: 2, type: 'log', turn: 9, text: 'A spell was countered' }] }), [], 'a countered blink did nothing');
  const f = createFarewell(); f.see({ id: 'g', ...here }, 0); assert.equal(f.see({ id: 'g', board: [player('Brad', [], { exile: [bee] })] }, 500)[0].how, 'exiled'); assert.equal(f.see({ id: 'g', board: [player('Brad', [bee])] }, 900)[0].how, 'back');
});

test('a card turned into another says what it became', () => {
  const warp = { id: 's', name: 'Chaos Warp', owner: 'Codex', rules: ['The owner of target permanent shuffles it into their library, then reveals the top card.'], targets: [{ id: 'p2' }] };
  const [x] = after({ board: [player('Brad', [tithe])], stack: [warp] }, { board: [player('Brad', [card('p9', 'Sol Ring')])] });
  assert.deepEqual(pick(x, 'n', 'how', 'became'), ['Smothering Tithe', 'tucked', 'Sol Ring']);
});

test('what it can’t know it doesn’t claim', () => {
  const on = { board: [player('Brad', [owl])] }, off = { board: [player('Brad', [], { graveyard: [owl] })] };
  assert.equal(after(on, { ...off, phase: 'Combat Combat Damage' })[0].by, 'combat'); assert.equal(after(on, off)[0].how, 'lost', 'nothing says it was destroyed');
  const [x] = after(on, { ...off, events: [{ n: 3, type: 'log', turn: 9, text: "Brad activated Seal of Doom's ability" }] });
  assert.deepEqual(x.by, { n: 'Seal of Doom', who: 'Brad', sure: false }); assert.deepEqual(blame(x.by, 'Brad').slice(0, 2), ['Right after your', 'Seal of Doom']);
  assert.equal(after(on, off)[0].by, null);
  assert.equal(after(on, { ...off, events: [{ n: 3, type: 'log', turn: 9, text: 'Brad sacrificed Nadir Kraken' }] })[0].how, 'sacrificed');
});

test('the first look, a new game and a player who left say nothing', () => {
  const f = createFarewell(), a = { id: 'g', board: [player('Brad', [bee])] };
  assert.deepEqual(f.see(a), []); assert.deepEqual(f.see({ id: 'h', board: [player('Brad', [])] }), []);
  assert.deepEqual(after(a, { board: [player('Brad', [], { has_lost: true })] }), []);
  assert.deepEqual(diedIn('Sol Ring [abc] was destroyed (GPT)'), ['Sol Ring', 'GPT']);
});
