import test from 'node:test';
import assert from 'node:assert/strict';
import { DecisionFeedback } from '../public/js/decision-feedback.js';

class Element {
  constructor(tag) {
    this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; this.textContent = '';
    this.classList = { toggle() {} };
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  fire(type) { return this.listeners[type]?.({ preventDefault() {} }); }
}
const all = root => [root, ...root.children.flatMap(all)];
const button = (root, label) => all(root).find(n => n.tag === 'button' && n.textContent === label);
const tag = (root, name) => all(root).find(n => n.tag === name);
const row = (n, extra = {}) => ({ n, turn: 3, message: 'Choose a spell', move: `Move ${n}`, why: `Reason ${n}`, decided_by: 'steve', ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(options = {}) {
  const root = new Element('div'); const writes = [];
  const editor = new DecisionFeedback({ createElement: tag => new Element(tag) }, root, {
    load: async () => null, save: async data => writes.push(data), ...options,
  });
  return { editor, root, writes };
}

test('focusing a note holds the decision before any text is entered', async () => {
  const { editor, root } = setup();
  editor.update('game-a', [row(1)]); await tick();
  tag(root, 'textarea').fire('focus');
  editor.update('game-a', [row(2)]);
  assert.equal(editor.target.decision.n, 1);
});

test('save keeps game identity even when a new match uses the same decision number', async () => {
  const { editor, root, writes } = setup();
  editor.update('game-a', [row(1)]); await tick();
  button(root, '4 Sharp').fire('click');
  button(root, 'good read').fire('click');
  const note = tag(root, 'textarea'); note.value = 'Great target'; note.fire('input');
  editor.update('game-a', [row(2)]);
  editor.update('game-b', [row(1, { move: 'Different move' })]);
  assert.equal(tag(root, 'textarea'), note, 'the input DOM and focus survive updates');
  assert.equal(editor.target.game, 'game-a');
  assert.equal(editor.target.decision.why, 'Reason 1');
  assert.match(editor.status.textContent, /Holding #1.*Play has moved on/);
  await tag(root, 'form').fire('submit');
  assert.deepEqual(writes, [{ game: 'game-a', n: 1, score: 4, tags: ['good_read'], note: 'Great target',
    better_play: '', decided_by: 'steve', move: 'Move 1' }]);
  assert.equal(editor.target.game, 'game-b');
  assert.equal(editor.target.decision.move, 'Different move');
});

test('a failed save preserves the draft; retry writes it once, and dismiss resumes following', async () => {
  let fail = true; const writes = [];
  const { editor, root } = setup({ save: async data => { if (fail) throw new Error('offline'); writes.push(data); } });
  editor.update('game-a', [row(7)]); await tick();
  button(root, '0 Blunder').fire('click');
  tag(root, 'textarea').value = 'Keep my note';
  editor.update('game-a', [row(8)]);
  await tag(root, 'form').fire('submit');
  assert.match(editor.message.textContent, /offline.*still here/);
  assert.equal(editor.held, true);
  assert.equal(tag(root, 'textarea').value, 'Keep my note');
  fail = false;
  await tag(root, 'form').fire('submit');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].n, 7);
  assert.equal(writes[0].score, 0);
  assert.equal(editor.target.decision.n, 8);
  tag(root, 'textarea').fire('focus');
  editor.update('game-a', [row(9)]);
  button(root, 'Dismiss').fire('click'); await tick();
  assert.equal(editor.target.decision.n, 9);
});

test('history opens the same editor with saved fields and cannot replace an unfinished draft', async () => {
  const { editor, root, writes } = setup({ load: async (game, n) => n === 3
    ? { score: 1, tags: ['bad_block'], note: 'Old note', better_play: 'Two blockers' } : null });
  editor.update('game-a', [row(9)]); await tick();
  editor.open('game-a', row(3)); await tick();
  assert.equal(tag(root, 'textarea').value, 'Old note');
  assert.equal(tag(root, 'input').value, 'Two blockers');
  assert.equal(button(root, '1 Weak')['aria-pressed'], 'true');
  assert.equal(button(root, 'bad block')['aria-pressed'], 'true');
  editor.open('game-a', row(4));
  assert.equal(editor.target.decision.n, 3);
  assert.match(editor.message.textContent, /Save or dismiss/);
  await tag(root, 'form').fire('submit');
  assert.equal(writes[0].n, 3);
  assert.equal(writes[0].score, 1, 'saving a note does not silently reset the rating to 2');
});

test('late score loads cannot overwrite a different game or decision', async () => {
  const pending = [];
  const { editor, root } = setup({ load: (game, n) => new Promise(resolve => pending.push({ game, n, resolve })) });
  editor.update('game-a', [row(1)]);
  editor.update('game-b', [row(1)]);
  pending[1].resolve({ score: 3, note: 'New game' }); await tick();
  pending[0].resolve({ score: 0, note: 'Old game' }); await tick();
  assert.equal(tag(root, 'textarea').value, 'New game');
  assert.equal(editor.target.game, 'game-b');
});

test('unrated moves require an explicit rating, automatic moves do not displace the last reviewable move', async () => {
  const { editor, root, writes } = setup();
  editor.update('game-a', [row(1), row(2, { decided_by: 'auto' }), row(3, { decided_by: 'runtime' })]); await tick();
  assert.equal(editor.target.decision.n, 1);
  await tag(root, 'form').fire('submit');
  assert.equal(writes.length, 0);
  assert.match(editor.message.textContent, /Choose a rating/);
  editor.update(null);
  assert.equal(editor.target.game, 'game-a', 'disconnect or empty state preserves the draft');
  button(root, 'Dismiss').fire('click');
  assert.equal(editor.target, null);
});

test('saving twice while a request is pending cannot duplicate feedback', async () => {
  let complete; let calls = 0;
  const { editor, root } = setup({ save: () => { calls++; return new Promise(resolve => { complete = resolve; }); } });
  editor.update('game-a', [row(1)]); await tick();
  button(root, '2 Fine').fire('click');
  const form = tag(root, 'form');
  const saving = form.fire('submit');
  await form.fire('submit');
  assert.equal(calls, 1);
  complete(); await saving;
});

test('a reconsidered or overridden proposal cannot write a rating for the recorded decision', async () => {
  const { editor, root, writes } = setup();
  const proposal = { n: 7, attempt: 1, describe: 'Cast A', why: 'Reason A' };
  editor.update('game-a', [], proposal);
  button(root, '1 Weak').fire('click');
  tag(root, 'textarea').value = 'About A only';
  await tag(root, 'form').fire('submit');
  assert.equal(writes.length, 0, 'the proposal has yet to be played');
  editor.update('game-a', [], { ...proposal, attempt: 2, describe: 'Cast B' });
  assert.ok(all(root).some(node => node.textContent === '→ Cast A'));
  assert.match(editor.status.textContent, /Proposal replaced/);
  editor.update('game-a', [row(7, { attempt: 1, decided_by: 'brad', move: 'Cast B' })]);
  await tag(root, 'form').fire('submit');
  assert.equal(writes.length, 0);
  assert.equal(tag(root, 'textarea').value, 'About A only');
});

test('an approved proposal saves its explicit draft after the exact attempt is recorded', async () => {
  const { editor, root, writes } = setup();
  editor.update('game-a', [], { n: 7, attempt: 2, describe: 'Cast B' });
  button(root, '4 Sharp').fire('click');
  tag(root, 'textarea').value = 'About B only';
  editor.update('game-a', [row(7, { attempt: 2, move: 'Cast B' })]);
  editor.update('game-b', [row(7, { attempt: 2, move: 'Cast C' })]);
  await tag(root, 'form').fire('submit');
  assert.deepEqual(writes, [{ game: 'game-a', n: 7, score: 4, tags: [], note: 'About B only',
    better_play: '', decided_by: 'steve', move: 'Cast B' }]);
});
