import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOps, createLedger, observeCommander } from '../server/magic/plans.mjs';
import { ledgerDiff, ledgerFeed, plannerModel } from '../public/js/planner-feed.js';

const board = [{ is_you: true, name: 'Steve', hand: [], battlefield: [] }];
const turn1 = applyOps(createLedger({ commander: true }), [
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Go wide' },
  { op: 'establish', type: 'objective', for: 'strategy1', text: 'Three creatures', criteria: [{ kind: 'control', type: 'creature', count: 3 }] },
  { op: 'establish', type: 'plan', for: 'objective1', text: 'Ramp, then engines' },
  { op: 'establish', type: 'task', for: 'plan1', text: 'Cast Wood Elves', criteria: [{ kind: 'cast', name: 'Wood Elves' }] },
  { op: 'establish', type: 'policy', text: 'Save removal', kind: 'open', scope: { decisions: ['target'] }, when: ['early_game'] },
], { turn: 1, board, planning: 1 }).ledger;
const afterCast = structuredClone(turn1);
observeCommander(afterCast, { board, history: 'Steve cast Wood Elves', turn: 2, decision: 8 });
const turn2 = applyOps(afterCast, [
  { op: 'revise', id: 'plan1', text: 'Ramp into Huntmaster', why: 'drew it' },
  { op: 'abandon', id: 'strategy1', why: 'They wiped the board' },
  { op: 'establish', type: 'strategy', for: 'goal1', text: 'Rebuild with tokens', why: 'board is empty' },
], { turn: 2, board, planning: 2 }).ledger;

test('the planner pop-out shows the live tree and shelves of what got done and dropped', () => {
  const m = plannerModel(turn2, [{ n: 9, schedule: { tasks: [] } }]);
  assert.deepEqual(m.tree.map(e => `${e.id}:${e.depth}`), ['goal1:0', 'strategy2:1', 'policy1:0']);
  assert.deepEqual(m.done.map(e => e.id), ['task1']);
  assert.equal(m.done[0].why, 'The recorded evidence meets the criteria.');
  assert.deepEqual(m.dropped.map(e => e.id).sort(), ['objective1', 'plan1', 'strategy1'], 'abandoning a strategy drops what hung off it');
  assert.equal(m.dropped.find(e => e.id === 'strategy1').why, 'They wiped the board');
});

test('the feed reads newest first, his closes before his new entries within a turn', () => {
  const feed = ledgerFeed(turn2);
  assert.equal(feed[0].turn, 2);
  const t2 = feed.filter(f => f.turn === 2).map(f => `${f.id} ${f.op}`);
  assert.ok(t2.indexOf('strategy2 established') < t2.indexOf('strategy1 abandoned'), 'newest first: the new strategy above the one it replaced');
  assert.ok(t2.indexOf('task1 completed') < t2.indexOf('plan1 revised'), 'engine evidence has its own position in the feed');
  assert.equal(feed.find(f => f.id === 'plan1' && f.op === 'revised').text, 'Ramp into Huntmaster');
  assert.equal(feed.find(f => f.id === 'plan1' && f.op === 'established').text, 'Ramp, then engines', 'an establish row keeps the words it was born with');
});

test('a ledger update is diffed into the changes the window animates', () => {
  assert.deepEqual(ledgerDiff(turn1, turn2), { added: ['strategy2'], completed: ['task1'], dropped: ['strategy1', 'objective1', 'plan1'], revised: [] });
  const revisedOnly = applyOps(turn1, [{ op: 'revise', id: 'plan1', text: 'Ramp into Huntmaster', why: 'drew it' }], { turn: 2, board, planning: 2 }).ledger;
  assert.deepEqual(ledgerDiff(turn1, revisedOnly).revised, ['plan1']);
  assert.deepEqual(ledgerDiff(null, turn2), { added: [], completed: [], dropped: [], revised: [] }, 'the first look at a game animates nothing');
});

test('the Planner catches up from the initial snapshot when its socket reconnects', async t => {
  const node = () => ({
    dataset: {}, style: { setProperty() {} }, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelector() { return null; },
  });
  const root = node();
  const sockets = [];
  class Socket {
    listeners = {};
    constructor() { sockets.push(this); }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    receive(message) { this.listeners.message({ data: JSON.stringify(message) }); }
  }
  const globals = {
    document: { documentElement: node(), getElementById: () => root, createElement: node, addEventListener() {} },
    location: { protocol: 'http:', host: 'localhost' },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame() {},
    addEventListener() {},
    WebSocket: Socket,
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  let initial;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { initial = resolve; }));
  await import('../public/js/planner-popout.js');
  const table = ledger => ({ active: true, game: { id: 'game1', status: 'running' }, ledger });
  const contents = n => [n.textContent, ...n.children.map(contents)].join(' ');
  sockets[0].receive({ type: 'init', magic: table(turn2) });
  initial(Response.json({ ok: true, ...table(turn1) }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(contents(root), /Rebuild with tokens/);

  let reconnect;
  const timer = t.mock.method(globalThis, 'setTimeout', callback => { reconnect = callback; });
  sockets[0].listeners.close();
  assert.match(contents(root), /Reconnecting/);
  timer.mock.restore();
  reconnect();
  sockets[1].receive({ type: 'init', magic: { ...table(turn1), game: { id: 'game2', status: 'running' } } });
  assert.match(contents(root), /Go wide/);
  assert.doesNotMatch(contents(root), /Reconnecting|Rebuild with tokens/);
});
