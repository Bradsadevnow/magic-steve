import test from 'node:test';
import assert from 'node:assert/strict';
import { SteveDock } from '../public/js/steve-dock.js';

// A tiny fake page: three channel buttons with dots, three panes, the fold and the unread badge.
function page() {
  const make = (extra = {}) => {
    const listeners = {};
    const attrs = {};
    const classes = new Set(extra.classes || []);
    return { hidden: false, dataset: {}, title: '', focused: false, ...extra,
      classList: { toggle: (c, on) => (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c), contains: c => classes.has(c), add: c => classes.add(c) },
      setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: k => attrs[k],
      addEventListener: (type, fn) => { listeners[type] = fn; }, click(event = {}) { listeners.click?.(event); },
      focus() { this.focused = true; } };
  };
  const channels = ['chat', 'workshop', 'talk'];
  const buttons = channels.map(name => { const dot = make({ hidden: true }); const b = make({ dataset: { channel: name } }); b.dot = dot; b.querySelector = () => dot; return b; });
  const panes = channels.map(name => make({ dataset: { channelPane: name } }));
  const ids = { 'dock-fold': make(), 'dock-unread': make({ hidden: true }), 'chat-input': make(), 'workshop-chat-input': make(), 'table-talk-input': make() };
  const document = { getElementById: id => ids[id] ?? null,
    querySelectorAll: sel => sel === '[data-channel]' ? buttons : sel === '[data-channel-pane]' ? panes : [] };
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  const body = make();
  return { document, storage, body, buttons, panes, ids, store, make };
}
const shown = p => p.panes.find(pane => !pane.hidden).dataset.channelPane;

test('the dock switches channels, lights dots for the ones you are not watching, and folds', () => {
  const p = page();
  const dock = new SteveDock(p.document, { storage: p.storage, body: p.body });
  assert.equal(shown(p), 'chat', 'Chat is the first channel');

  dock.notify('chat');
  assert.equal(p.buttons[0].dot.hidden, true, 'no dot on the channel you are reading');
  dock.notify('workshop');
  assert.equal(p.buttons[1].dot.hidden, false);
  assert.equal(p.ids['dock-unread'].hidden, false);
  p.buttons[1].click();
  assert.equal(shown(p), 'workshop');
  assert.equal(p.buttons[1].dot.hidden, true, 'opening a channel reads it');
  assert.equal(p.ids['dock-unread'].hidden, true);
  assert.equal(p.ids['workshop-chat-input'].focused, true);
  assert.equal(p.store.get('steve.dock.channel'), 'workshop');

  p.ids['dock-fold'].click();
  assert.equal(p.body.classList.contains('dock-folded'), true);
  dock.notify('workshop');
  assert.equal(p.ids['dock-unread'].hidden, false, 'folded, even the current channel shows new lines');
  p.ids['dock-fold'].click();
  assert.equal(p.body.classList.contains('dock-folded'), false);
  assert.equal(p.ids['dock-unread'].hidden, true);
  assert.equal(p.store.get('steve.dock.folded'), '0');
});

test('a talk-through opens the dock and takes over until it is put away', () => {
  const p = page();
  const dock = new SteveDock(p.document, { storage: p.storage, body: p.body });
  dock.talk(true);
  assert.equal(p.buttons[2].hidden, false);
  assert.equal(shown(p), 'talk');
  assert.equal(p.ids['table-talk-input'].focused, true);
  assert.equal(p.body.classList.contains('shell-dock-open'), true, 'the Table keeps the dock away until now');
  dock.talk(false);
  assert.equal(p.buttons[2].hidden, true);
  assert.equal(shown(p), 'chat', 'back to where you were');
  assert.equal(p.body.classList.contains('shell-dock-open'), false);
  assert.notEqual(p.store.get('steve.dock.channel'), 'talk', 'a talk-through is never the remembered channel');
});

test('the dock remembers being folded and its channel across reloads', () => {
  const p = page();
  p.store.set('steve.dock.folded', '1');
  p.store.set('steve.dock.channel', 'workshop');
  new SteveDock(p.document, { storage: p.storage, body: p.body });
  assert.equal(p.body.classList.contains('dock-folded'), true);
  assert.equal(shown(p), 'workshop');
});

test('the nav rail Steve face folds and opens him, and carries the unread dot', () => {
  const p = page();
  p.ids['rail-steve'] = { ...p.ids['dock-fold'] };
  const listeners = {};
  const attrs = {};
  Object.assign(p.ids['rail-steve'], { title: '', addEventListener: (type, fn) => { listeners[type] = fn; }, click() { listeners.click?.(); },
    setAttribute: (k, v) => { attrs[k] = v; } });
  p.ids['rail-unread'] = { hidden: true };
  const dock = new SteveDock(p.document, { storage: p.storage, body: p.body });
  p.ids['rail-steve'].click();
  assert.equal(p.body.classList.contains('dock-folded'), true);
  assert.equal(attrs['aria-expanded'], 'false');
  assert.equal(p.ids['rail-steve'].title, 'Open Steve');
  dock.notify('chat');
  assert.equal(p.ids['rail-unread'].hidden, false);
  p.ids['rail-steve'].click();
  assert.equal(p.body.classList.contains('dock-folded'), false);
  assert.equal(p.ids['rail-unread'].hidden, true);
});

test('the size pill picks split, side or hidden, and Steve reopens at the last size', () => {
  const p = page();
  const sizes = ['split', 'side', 'hidden'].map(size => {
    const listeners = {}; const attrs = {}; const classes = new Set();
    return { dataset: { dockSize: size }, attrs, classes, addEventListener: (type, fn) => { listeners[type] = fn; }, click() { listeners.click?.(); },
      setAttribute: (k, v) => { attrs[k] = v; }, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  });
  const all = p.document.querySelectorAll;
  p.document.querySelectorAll = sel => sel === '[data-dock-size]' ? sizes : all(sel);
  const active = () => sizes.filter(b => b.classes.has('active')).map(b => b.dataset.dockSize);
  const dock = new SteveDock(p.document, { storage: p.storage, body: p.body });
  assert.deepEqual(active(), ['side']);
  sizes[0].click();
  assert.equal(p.body.classList.contains('dock-split'), true);
  assert.equal(p.store.get('steve.dock.size'), 'split');
  assert.deepEqual(active(), ['split']);
  sizes[2].click();
  assert.equal(p.body.classList.contains('dock-folded'), true);
  assert.deepEqual(active(), ['hidden']);
  p.ids['dock-fold'].click();
  assert.equal(p.body.classList.contains('dock-folded'), false);
  assert.deepEqual(active(), ['split'], 'his face reopens him at the last size');
  sizes[1].click();
  assert.equal(p.body.classList.contains('dock-split'), false);
  assert.equal(dock.size, 'side');
});
