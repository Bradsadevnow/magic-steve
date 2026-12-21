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

test('the Planner shows one audit view through reconnects and pinned replay', async t => {
  const node = () => ({
    dataset: {}, style: { setProperty() {} }, children: [], listeners: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelector() { return null; },
    setAttribute() {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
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
    document: { getElementById: () => root, createElement: node },
    location: { protocol: 'http:', host: 'localhost', search: '' },
    history: { replaceState() {} },
    WebSocket: Socket,
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const table = (id, n, ledger = id === 'game1' ? turn2 : turn1, controls = { can_pause: true, paused: false }) =>
    ({ active: true, game: { id, status: 'running', run_mode: 'autonomous' }, decisions: [{ n }], ledger, controls });
  let initial;
  const calls = [];
  const transport = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (options?.method === 'POST') {
      const { game_id: id } = JSON.parse(options.body);
      const paused = url.endsWith('/pause');
      transport.push([url, id]);
      return Promise.resolve(Response.json({ ok: true, ...table(id, 9, turn2, { can_pause: true, paused }) }));
    }
    if (url.endsWith('/state')) return new Promise(resolve => { initial = resolve; });
    if (url.endsWith('/recent')) return Promise.resolve(Response.json({ ok: true, games: [] }));
    const query = new URL(url, 'http://localhost').searchParams;
    const game = query.get('id');
    const pinned = query.get('n');
    calls.push({ game, pinned });
    const latest = game === 'game1' ? 9 : 10;
    const n = pinned ? Number(pinned) : latest;
    return Promise.resolve(Response.json({ ok: true,
      timeline: [
        { n: 6, turn: 1, message: 'Play a land', flags: [] },
        { n: 7, turn: 2, message: 'Pass', move: 'passed', routine: true, flags: [] },
        { n: 8, turn: 2, message: 'Pass', move: 'passed', routine: true, flags: [] },
        { n: latest, turn: 2, message: 'Play a card', flags: ['Strategy change'] },
      ],
      frame: { n, context: 'Combat', before: {}, ledger: game === 'game1' && !pinned ? turn2 : turn1,
        execution: [], coaching: [], attempts: [], planning: [], changes: [], payments: [], events: [] },
    }));
  });
  let scheduled;
  t.mock.method(globalThis, 'setTimeout', callback => { scheduled = callback; return 1; });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await import('../public/js/planner-popout.js');
  const contents = n => [n?.textContent, ...(n?.children ?? []).map(contents)].join(' ');
  const find = (n, predicate) => predicate(n) ? n : n.children?.filter(child => child && typeof child === 'object')
    .map(child => find(child, predicate)).find(Boolean);
  sockets[0].receive({ type: 'init', magic: table('game1', 9) });
  initial(Response.json({ ok: true, ...table('old-game', 1) }));
  await settle();
  assert.match(contents(root), /Rebuild with tokens/);
  const overview = () => contents(find(root, item => item.className === 'pp-overview-host'));
  const frame = () => contents(find(root, item => item.className?.includes('pp-audit-frame')));
  assert.match(overview(), /Active plan.*Live game.*Rebuild with tokens/);
  const timeline = find(root, item => item.className?.includes('pp-audit-timeline'));
  assert.match(contents(timeline), /Turn 2.*#9.*2 routine passes.*#8.*#7.*Turn 1.*#6/);
  assert.ok(!calls.some(call => call.game === 'old-game'));

  const pause = find(root, item => item.textContent === '⏸ Pause');
  const resume = find(root, item => item.textContent === '▶ Resume');
  const pausePane = find(root, item => item.className === 'pp-pause-controls');
  assert.equal(pause.hidden, false);
  assert.equal(resume.hidden, true);
  await pause.listeners.click();
  assert.deepEqual(transport.at(-1), ['/api/magic/pause', 'game1']);
  assert.match(contents(pausePane), /Pausing at next decision/);
  sockets[0].receive({ type: 'magic_update', table: table('game1', 9, turn2, { can_pause: true, paused: true, paused_at: 10 }) });
  assert.match(contents(pausePane), /Paused at #10/);
  assert.equal(resume.hidden, false);
  await resume.listeners.click();
  assert.deepEqual(transport.at(-1), ['/api/magic/resume', 'game1']);
  assert.equal(pause.hidden, false);

  find(root, item => item.dataset?.decision === 8).listeners.click();
  await settle();
  assert.match(contents(root), /#8 · Decision/);
  assert.match(frame(), /Go wide/);
  assert.doesNotMatch(frame(), /Rebuild with tokens/);
  assert.match(overview(), /Rebuild with tokens/);
  sockets[0].receive({ type: 'magic_update', table: table('game1', 9, {
    revision: turn2.revision + 1, entries: turn2.entries.map(item => item.id === 'strategy2'
      ? { ...item, versions: [{ text: 'Pressure with tokens now' }] } : item),
  }) });
  assert.match(overview(), /Pressure with tokens now/);
  assert.match(frame(), /Go wide/);

  sockets[0].listeners.close();
  scheduled();
  sockets[1].receive({ type: 'init', magic: table('game2', 10) });
  await settle();
  assert.equal(calls.at(-1).game, 'game1', 'reconnect preserves the pinned game');
  assert.equal(pausePane.hidden, true, 'a different game in replay cannot control the live game');
  find(root, item => item.textContent === '● Live').listeners.click();
  await settle();
  assert.deepEqual(calls.at(-1), { game: 'game2', pinned: null });
  assert.match(contents(root), /#10 · Decision/);
});
