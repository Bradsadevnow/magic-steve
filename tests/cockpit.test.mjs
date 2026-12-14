import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { readSseEvents } from '../public/js/sse.js';
import { SteveSidebar } from '../public/js/steve-sidebar.js';
import { RickrollPlayer, toolCard } from '../public/js/tool-cards.js';
import { StarterControls } from '../public/js/starter-controls.js';
import { BehaviorControls, moodRibbon, movementStats, movePattern, peakOverlap } from '../public/js/behavior-controls.js';
import { DreamControls } from '../public/js/dream-controls.js';
import { TurnDrawer } from '../public/js/turn-drawer.js';
import { Bedtime, stepOutcome, wakeSummary } from '../public/js/bedtime.js';
import { MOON_GAP, MemoryGraph, dreamFeeling, feelingThreads, linksOf, memoryFeelings, memoryLabel, moonTarget, seedPosition, spreadMoons, stepLayout } from '../public/js/memory-graph.js';
import { MemoryConversations, appendMemoryEvidence } from '../public/js/memory-conversations.js';
import { ConsolidationPanel, stepResult } from '../public/js/consolidation-panel.js';
import { IdentityPanel } from '../public/js/identity-panel.js';
import { feelingOf, SPARKLE_LEVELS, sparkleLevel } from '../public/js/sparkle.js';
import { feelingLabel } from '../public/js/feelings.js';
import { applyMoodTint, chatMascot, MASCOT_LINES, moodTint, newIds, PRESSURE_CAT_TITLES, pressureCatState } from '../public/js/cockpit-charm.js';
import { describeSnapshot, snapshotCounts, snapshotTime, SnapshotsPanel } from '../public/js/memory-snapshots.js';
import { ToolsPanel } from '../public/js/tools-panel.js';
import { ImaginationPanel } from '../public/js/imagination-panel.js';
import { DaydreamDeck } from '../public/js/daydream-deck.js';
import { MagicTable } from '../public/js/magic-table.js';
import { KnowledgeControls } from '../public/js/knowledge-controls.js';

// Exercise the real cockpit handlers without opening a browser or sending a
// test conversation to the user's real memory. This does not test layout.
class Element {
  constructor() {
    this.children = []; this.dataset = {}; this.style = { setProperty(name, value) { this[name] = value; } }; this.value = '';
    this.textContent = ''; this.hidden = false; this.disabled = false; this.checked = false;
    this.classList = { toggle() {}, add() {}, remove() {} }; this.listeners = {};
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  append(...elements) { this.children.push(...elements); }
  appendChild(element) { this.children.push(element); }
  replaceChildren(...elements) { this.children = elements; }
  get firstChild() { return this.children[0]; }
  set innerHTML(value) { this.children = []; this.html = value; }
  get innerHTML() { return this.html || ''; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  focus() {}
  setPointerCapture() {}
  remove() {}
}

test('the Chat turn sidebar draws the whole story with live playback, follows the newest turn, and ignores stale replies', async (t) => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const counts = [];
  const stories = [];
  const drawer = new TurnDrawer({ getElementById: get, createElement: () => new Element() }, {
    onCount: (id, count) => counts.push([id, count]),
    renderStory: (container, data, options) => stories.push({ container, data, options }),
  });
  get('turn-drawer').hidden = true;
  let finish;
  t.mock.method(globalThis, 'fetch', url => {
    if (url === '/api/behavior') return Promise.resolve(Response.json({
      ok: true,
      turns: [{ id: 'latest', number: 29, status: 'committed', reaction: 'amused', stimulus: "What's my name?" }],
    }));
    if (url.endsWith('/older')) return new Promise(resolve => { finish = resolve; });
    return Promise.resolve(Response.json({
      ok: true, turn: { attempt_id: 'latest', activity_label: 'Defend a Position', thinkingSummaryRequested: true },
      dialogue: [{ role: 'user', content: "What's my name?" }],
      events: [
        { kind: 'gate', attempt_id: 'latest', data: { cues: [{ id: 'smile' }, { id: 'head_tilt' }] } },
        { id: 9, kind: 'performance', attempt_id: 'latest', data: { cues: [{ id: 'smile', status: 'queued' }] } },
        { kind: 'reasoning_summary', attempt_id: 'latest', data: { effort: 'high', text: 'Use a short answer.' } },
        { kind: 'appraisal', attempt_id: 'latest', data: { situation: 'An airplane argument' } },
        { kind: 'recall', attempt_id: 'latest', data: { candidates: 1, selected: [
          { id: 14, bucket: 'topic', kind: 'fact', text: "The user's name is Brad." },
        ] } },
      ],
    }));
  });
  const current = { id: 'latest', number: 29 };
  await drawer.showHistory();
  assert.equal(get('turn-drawer-title').textContent, 'Recent turns');
  assert.equal(get('turn-drawer-history').children[0].children[1].textContent, "What's my name?");
  const loadingCurrent = drawer.show(current);
  drawer.setPlayback('latest', { eventId: 10, cues: [{ id: 'smile', status: 'played' }, { id: 'head_tilt', status: 'skipped' }] });
  await loadingCurrent;
  assert.equal(get('turn-drawer-number').textContent, 'Turn #29');
  assert.equal(get('turn-drawer-thinking-title').textContent, 'Reasoning summary · High');
  assert.equal(get('turn-drawer-thinking-text').textContent, 'Use a short answer.');
  assert.equal(get('turn-drawer-thinking').hidden, false);
  const story = stories.at(-1);
  assert.equal(story.container, get('turn-drawer-story'), 'the sidebar draws into its own story box');
  assert.deepEqual(story.options, { exchange: false }, 'the chat already shows the exchange');
  assert.equal(get('turn-drawer-story').hidden, false);
  const played = story.data.events.findLast(event => event.kind === 'performance');
  assert.deepEqual(played.data.cues.map(cue => cue.status), ['played', 'skipped'], 'live playback outranks the recorded queue');
  assert.ok(story.data.events.some(event => event.kind === 'recall'), 'recall travels with the story');
  assert.deepEqual(counts.at(-1), ['latest', 2]);
  const drawn = stories.length;
  drawer.setPlayback('newer', { eventId: 11, cues: [{ id: 'wink', status: 'played' }] });
  assert.equal(stories.length, drawn, 'playback for another turn changes nothing');

  // Open on the newest turn, the sidebar follows the next reply; pinned on an older turn, it stays put.
  drawer.followLatest({ id: 'latest', number: 29 });
  drawer.following = true;
  drawer.followLatest({ id: 'next', number: 30 });
  assert.equal(drawer.shown.id, 'next');
  await new Promise(resolve => setImmediate(resolve));
  get('turn-drawer-scroll').scrollTop = 250;
  const loading = drawer.show({ id: 'older', number: 28 });
  assert.equal(get('turn-drawer-number').textContent, 'Turn #28');
  assert.equal(get('turn-drawer-scroll').scrollTop, 0);
  assert.equal(get('turn-drawer-status').textContent, 'Loading turn…');
  drawer.close();
  finish(Response.json({ ok: true, events: [] }));
  await loading;
  assert.equal(get('turn-drawer').hidden, true);
  assert.equal(drawer.shown, null);
  assert.equal(get('turn-drawer-story').hidden, true);
  drawer.followLatest({ id: 'newest', number: 31 });
  assert.equal(drawer.shown, null, 'a closed sidebar never opens itself');
});

test('bedtime locks chat when Steve is due, plays each step, and wakes him with what he dreamed', async (t) => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const locks = [];
  const bedtime = new Bedtime({ getElementById: get, createElement: () => new Element() }, { onLockChange: locked => locks.push(locked) });
  get('bedtime-lock').hidden = get('bedtime-overlay').hidden = true;
  const base = { every: 5, steps: ['self', 'links', 'dream', 'imagination', 'identity'], lastRun: null };

  bedtime.render({ ...base, ready: 4, due: false, running: false, step: null });
  assert.equal(bedtime.locked, false);
  assert.equal(get('bedtime-lock').hidden, true);

  // The fifth reviewed conversation makes him sleepy: chat locks and the card offers to tuck him in.
  bedtime.render({ ...base, ready: 5, due: true, running: false, step: null });
  assert.equal(bedtime.locked, true);
  assert.deepEqual(locks, [true]);
  assert.equal(get('bedtime-lock').hidden, false);
  assert.equal(get('bedtime-ready').textContent, '5 conversations since his last dream');

  const posted = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    posted.push([url, options?.method || 'GET']);
    if (url === '/api/bedtime') return Promise.resolve(Response.json({ ok: true, bedtime: { ...base, ready: 5, due: false, running: true, step: 'self' } }));
    return Promise.resolve(Response.json({ ok: true, shows: [{ id: 12, dreamId: 40, status: 'ready' }], making: null }));
  });
  // Tucking him in no longer starts a run from here: consolidation runs from Extract memories.
  await get('bedtime-tuck').listeners.click();
  assert.deepEqual(posted, [], 'the tuck-in button posts nothing');
  assert.equal(get('bedtime-lock-status').textContent, 'Consolidation runs from Extract memories.');
  bedtime.render({ ...base, ready: 5, due: false, running: true, step: 'self' });
  assert.equal(get('bedtime-overlay').hidden, false, 'the night sky comes up');
  assert.equal(get('bedtime-overlay').dataset.phase, 'asleep');
  assert.equal(get('bedtime-lock').hidden, true);
  assert.equal(bedtime.locked, true, 'still no chat while he sleeps');

  // The night is now: sorting, tidying, domain knowledge, who he's becoming (dreams and his world are out of the fork).
  bedtime.render({ ...base, ready: 5, due: false, running: true, step: 'knowledge' });
  const states = get('bedtime-steps').children.map(row => row.dataset.state);
  assert.deepEqual(states, ['done', 'done', 'now', 'waiting']);
  assert.equal(get('bedtime-steps').children[2].children[1].textContent, 'Updating domain knowledge…');
  assert.equal(get('bedtime-pill-text').textContent, '💤 Steve is asleep · Updating domain knowledge');

  // He wakes: chat opens, the card shows the dream and what changed, and Watch waits for the show.
  const run = { id: 7, status: 'complete', exchanges: 5, steps: {
    self: { conversations: 1, proposals: 2 }, links: { added: 3, merges: 1 }, dream: { id: 40, title: 'The Mustard Ladder' },
    imagination: { applied: 2, rejected: 0 }, identity: { error: 'GPT timed out' } } };
  bedtime.render({ ...base, ready: 0, due: false, running: false, step: null, lastRun: run });
  assert.equal(bedtime.locked, false);
  assert.deepEqual(locks, [true, false]);
  assert.equal(get('bedtime-title').textContent, '☀️ Good morning, Steve!');
  assert.equal(get('bedtime-dream-title').textContent, 'He dreamed “The Mustard Ladder”');
  assert.equal(get('bedtime-overlay').dataset.celebrate, 'true');
  assert.deepEqual(get('bedtime-steps').children.map(row => row.dataset.state), ['done', 'done', 'done', 'failed']);
  assert.equal(get('bedtime-missed').textContent, 'Didn’t finish: Who he’s becoming');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('bedtime-watch').disabled, false, 'the show is ready');
  await get('bedtime-watch').listeners.click();
  assert.deepEqual(posted.at(-1), ['/api/dreams/shows/12/play', 'POST']);
  assert.equal(get('bedtime-overlay').hidden, true);
  assert.equal(get('bedtime-overlay').dataset.celebrate, undefined);
  bedtime.close();

  assert.deepEqual(wakeSummary(run).chips.map(chip => chip.text), ['Slept on 5 conversations', '3 new links', '1 merge to review',
    '2 world pieces grew', '2 self-memories to review']);
  assert.equal(stepOutcome('links', { skipped: 'Every memory has already been through a link pass.' }).text, 'Nothing new');
  assert.equal(stepOutcome('identity', { unchanged: true }).text, 'Still himself');
  assert.equal(wakeSummary({ status: 'failed', steps: {} }).failed, true);

  // His sleep's receipts: a chip with the night's summary, then each change with what it was, and what was turned down.
  const slept = wakeSummary({ status: 'complete', steps: { sleep: {
    summary: 'merged 2 → 1 · rested 1',
    changes: [
      { op: 'merge', ids: [59, 60], fact: 'The user played Guitar Hero on Expert with a Navy friend.', was: ['Played on Expert.', 'Did antics.'], reason: 'One memory.' },
      { op: 'retire', ids: [9], was: ['The user said hello once.'], reason: 'Trivial noise.' },
    ],
    refused: [{ op: 'merge', ids: [60, 62], why: '#60 and #62 were felt differently' }],
  } } });
  assert.deepEqual(slept.chips.map(chip => chip.text), ['merged 2 → 1 · rested 1']);
  assert.deepEqual(slept.changes.map(change => [change.glyph, change.title]), [['🫧', 'Merged #59 + #60'], ['💤', '#9 is resting']]);
  assert.deepEqual(slept.changes[0].was, ['Played on Expert.', 'Did antics.']);
  assert.equal(slept.changes[1].detail, '“The user said hello once.”');
  assert.equal(slept.refused.length, 1);
  assert.equal(stepOutcome('sleep', { summary: 'reworded 3' }).text, 'reworded 3');
  const corrected = wakeSummary({ steps: { sleep: { changes: [{
    op: 'correct', ids: [59], was: ['Played with a Navy friend.'], fact: 'Played with his cousin.',
    reason: 'He corrected who he played with.', evidence: { quote: 'It was my cousin.' },
  }] } } }).changes[0];
  assert.equal(corrected.title, 'Corrected #59');
  assert.equal(corrected.detail, '“Played with his cousin.”');
  assert.equal(corrected.source, 'It was my cousin.');
});

test('Dreams keeps the selected version and an open page’s details during refreshes', () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const dreams = new DreamControls({ getElementById: get, createElement: () => new Element() });
  const createdAt = '2026-12-05T18:30:00.000Z';
  const dream = (id, title) => ({ id, title, createdAt, dream: 'Somewhere among the stars.', motifs: [], runId: id, turnCount: 12 });
  const scene = { n: 1, image: 'Stars riding a ferry', imageStatus: 'ready', paintedAt: createdAt,
    lines: 'The stars had their own ferry.', reaction: 'amused', intensity: 3 };
  const show = (id, dreamId, shot) => ({ id, dreamId, createdAt, status: 'ready', scenes: [shot] });
  const current = show(5, 3, { ...scene, detailShot: { imageStatus: 'pending', painting: true } });
  const legacy = show(4, 3, scene);
  dreams.state = { dreams: [dream(3, 'Star ferry'), dream(2, 'Quieter dream')], shows: [current, legacy],
    available: true, dreaming: [], failures: [] };
  dreams.render();
  assert.equal(get('dream-selected-title').textContent, 'Star ferry');
  assert.equal(get('dream-version-picker').hidden, false);
  assert.equal(get('dream-version').value, '5');
  assert.equal(get('dream-scenes').children[0].children[1].children.length, 2);
  get('dream-version').value = '4';
  get('dream-version').listeners.change();
  const row = get('dream-scenes').children[0];
  const [top, , words, details] = row.children;
  assert.equal(top.children[0].textContent, 'Page 1');
  assert.equal(words.textContent, 'The stars had their own ferry.', 'the story’s words sit under its pictures');
  assert.equal(details.children[1].textContent, 'Stars riding a ferry');
  details.open = true;
  assert.equal(row.children[1].children.length, 1, 'older versions keep their single picture');

  dreams.state = { ...dreams.state, dreams: [dream(6, 'New dream'), ...dreams.state.dreams],
    shows: [show(7, 3, scene), current, legacy] };
  dreams.render();
  assert.equal(get('dream-selected-title').textContent, 'Star ferry', 'new dreams do not steal selection');
  assert.equal(get('dream-version').value, '4', 'new versions do not steal selection');
  assert.equal(get('dream-scenes').children[0], row);
  assert.equal(details.open, true);

  get('dream-archive').children[2].listeners.click();
  assert.equal(get('dream-selected-title').textContent, 'Quieter dream');
  assert.match(get('dream-show-status').textContent, /No storybook/);
  assert.equal(get('dream-version-picker').hidden, true);
  get('dream-archive').children[1].listeners.click();
  assert.equal(get('dream-version').value, '4');
});

test('the memory constellation pulls linked memories together and grows from its neighbors', () => {
  const links = [
    { id: 1, from: 1, to: 2, relation: 'explains', status: 'approved' },
    { id: 2, from: 2, to: 3, relation: 'related', status: 'pending' },
  ];
  assert.deepEqual(linksOf(links, 2).map(item => [item.id, item.link.status]), [[1, 'approved'], [3, 'pending']],
    'approved links come before suggestions');
  const nodes = new Map();
  for (const id of [1, 2, 3, 4, 5, 6]) {
    const node = { id, ...seedPosition(id, nodes, links, 6), vx: 0, vy: 0 };
    nodes.set(id, node);
  }
  const anchor = nodes.get(1);
  assert.ok(Math.hypot(nodes.get(2).x - anchor.x, nodes.get(2).y - anchor.y) < 60, 'a new memory appears beside one it links to');
  for (let step = 0; step < 400; step++) stepLayout(nodes, links, 1 - step / 400);
  const gap = (a, b) => Math.hypot(nodes.get(a).x - nodes.get(b).x, nodes.get(a).y - nodes.get(b).y);
  const unlinked = Math.min(gap(1, 4), gap(1, 5), gap(1, 6), gap(4, 5));
  assert.ok(gap(1, 2) < unlinked, `linked memories settle closer (${Math.round(gap(1, 2))}) than unlinked ones (${Math.round(unlinked)})`);
  assert.ok([...nodes.values()].every(node => Number.isFinite(node.x) && Math.hypot(node.x, node.y) < 600), 'the sky stays centered');

  const feelings = new Map([[4, ['sad']], [5, ['sad']], [6, ['amused']]]);
  for (let step = 0; step < 400; step++) stepLayout(nodes, links, 1 - step / 400, feelings);
  assert.ok(gap(4, 5) < Math.min(gap(4, 6), gap(5, 6)), 'memories that share a reaction drift into a neighborhood');
  assert.ok(gap(1, 2) < gap(4, 5), 'links still pull harder than shared feelings');
});

test('feeling threads join each reaction into its own constellation and light up a chosen star', () => {
  const at = (x, y) => ({ x, y });
  const positions = new Map([[1, at(0, 0)], [2, at(10, 0)], [3, at(20, 0)], [4, at(100, 0)], [5, at(0, 50)]]);
  const reactions = new Map([[1, ['sad', 'curious']], [2, ['sad']], [3, ['sad']], [4, ['curious']], [5, []], [9, ['sad']]]);
  const plain = feelingThreads(positions, reactions);
  const pairs = list => list.map(thread => `${thread.reaction} ${Math.min(thread.a, thread.b)}-${Math.max(thread.a, thread.b)}${thread.lit ? ' lit' : ''}`).sort();
  assert.deepEqual(pairs(plain), ['curious 1-4', 'sad 1-2', 'sad 2-3'],
    'each feeling links its memories by the shortest threads, skipping memories not in the sky');
  assert.deepEqual(pairs(feelingThreads(positions, reactions, { selected: 3 })), ['curious 1-4', 'sad 1-2', 'sad 1-3 lit', 'sad 2-3 lit'],
    'a chosen star reaches every memory that shares its feeling');
  assert.deepEqual(pairs(feelingThreads(positions, reactions, { feeling: 'curious' })), ['curious 1-4 lit'],
    'choosing a reaction keeps only its threads');
  assert.deepEqual(pairs(feelingThreads(positions, reactions, { selected: 3, spokes: 1 }).filter(thread => thread.lit)), ['sad 2-3 lit'],
    'with a spoke limit, a chosen star reaches only its nearest kin');
});

test('clicking a memory opens its card, where links are reviewed, and the list does the same', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const find = (node, test) => test(node) ? node : node.children?.reduce((hit, child) => hit || find(child, test), null);
  const calls = [];
  let reloads = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body || 'null')]);
    return Response.json({ ok: true, added: 2 });
  };
  try {
    const details = [];
    const graph = new MemoryGraph({ getElementById: get, createElement: () => new Element() }, {
      renderDetails: (parent, memory, windowSize) => details.push([memory.id, windowSize]),
      reload: async () => { reloads++; },
    });
    const all = [
      { id: 12, kind: 'fact', key: 'lives_with_parents', fact: 'The user lives with their parents.', reactions: ['sad'] },
      { id: 13, kind: 'fact', key: 'isolation_bad_days', fact: 'Bad days come from isolation.', reactions: ['sad', 'curious'] },
      { id: 15, kind: 'fact', key: 'wants_companionship', fact: 'The user wants companionship.', reactions: ['amused'] },
    ];
    graph.setLibrary({ items: all, all, recallWindow: 50, replaced: [{ id: 3, fact: 'Old wording.', replacedBy: 13 }], links: [
      { id: 1, from: 13, to: 15, relation: 'explains', reason: 'Isolation is why it matters.', status: 'approved' },
      { id: 2, from: 12, to: 13, relation: 'context_for', reason: 'Home shapes it.', status: 'pending' },
      { id: 3, from: 12, to: 404, relation: 'related', reason: 'Gone.', status: 'approved' },
    ] });
    assert.equal(graph.nodes.size, 3, 'the whole library is in the sky from the start');
    assert.equal(get('memory-popup').hidden, true, 'no card until a memory is chosen');
    assert.equal(get('memory-status').textContent, '3 memories · 1 link', 'links to missing memories are left out');
    assert.equal(get('memory-link-review').hidden, false);
    const [suggestion] = get('memory-link-list').children;
    assert.equal(suggestion.children[0].textContent, 'Lives with parents context for Isolation bad days');

    graph.select(13);
    const popup = get('memory-popup');
    assert.equal(popup.hidden, false);
    assert.equal(find(popup, node => node.className === 'memory-popup-fact').textContent, 'Bad days come from isolation.');
    const links = find(popup, node => node.className === 'memory-links');
    const rows = links.children.filter(node => String(node.className).startsWith('memory-link-row'));
    assert.deepEqual(rows.map(row => row.children[0].textContent), ['explains →', 'Suggested · ← context for this', 'Replaced']);
    assert.deepEqual(details, [[13, 50]], 'details load into the card');

    graph.width = 800;
    graph.height = 500;
    const head = find(popup, node => node.className === 'memory-popup-head');
    head.listeners.pointerdown({ button: 0, clientX: 100, clientY: 100, preventDefault() {}, target: head });
    head.listeners.pointermove({ clientX: 160, clientY: 400 });
    head.listeners.pointerup();
    assert.deepEqual([popup.style.left, popup.style.top], ['60px', '300px'], 'the card can be dragged out of the way');
    head.listeners.pointerdown({ button: 0, clientX: 0, clientY: 0, preventDefault() {}, target: head });
    head.listeners.pointermove({ clientX: 5000, clientY: 5000 });
    assert.deepEqual([popup.style.left, popup.style.top], ['492px', '452px'], 'but never out of the sky');
    find(popup, node => node.className === 'memory-popup-grip').listeners.keydown({ key: 'ArrowLeft', preventDefault() {} });
    assert.equal(popup.style.left, '468px', 'arrow keys move it too');
    graph.select(15);
    graph.placePopup();
    assert.equal(popup.style.left, '468px', 'a moved card stays put while you click around');
    graph.select(13);

    await find(suggestion, node => node.textContent === 'Approve').listeners.click();
    await find(rows[0], node => node.textContent === 'Unlink').listeners.click();
    assert.equal(find(popup, node => node.className === 'memory-link-form'), null, 'links come from Steve, never typed in');
    assert.deepEqual(calls, [
      ['/api/memory/links/2/review', 'POST', { decision: 'approved' }],
      ['/api/memory/links/1', 'DELETE', null],
    ]);
    assert.equal(reloads, 2);

    const chips = find(popup, node => node.className === 'memory-popup-reactions').children;
    assert.deepEqual(chips.map(chip => chip.textContent), ['Sad', 'Curious'], 'the card shows what Steve felt');
    const legend = () => get('memory-reaction-legend').children.map(item => item.children[0]);
    assert.deepEqual(legend().map(chip => chip.textContent), ['🏷️ Labels', '🔗 explains 1', '🔗 context for 1', 'Sad 2', 'Amused 1', 'Curious 1'],
      'the labels switch, then link-type chips, then feelings');
    legend()[0].listeners.click();
    assert.equal(graph.showLabels, false, 'labels can be switched off');
    assert.equal(legend()[0]['aria-pressed'], 'false');
    legend()[0].listeners.click();
    assert.equal(graph.showLabels, true, 'and back on');
    legend()[1].listeners.click();
    assert.ok(graph.hiddenRelations.has('explains'), 'a link-type chip hides that kind of link');
    legend()[1].listeners.click();
    assert.equal(graph.hiddenRelations.size, 0, 'and shows it again');
    chips[0].listeners.click();
    assert.equal(graph.reactionFocus, 'sad');
    assert.equal(graph.selected, null, 'choosing a reaction lights up its memories instead of one card');
    assert.equal(get('memory-popup').hidden, true);
    assert.equal(get('memory-reaction-legend').children[1].children[0]['aria-pressed'], 'true');
    graph.select(15);
    assert.equal(graph.reactionFocus, null, 'choosing a star clears the reaction');

    find(get('memory-popup'), node => node.textContent === '×').listeners.click();
    assert.equal(get('memory-popup').hidden, true);
    get('memory-view-list').listeners.click();
    find(get('facts-list'), node => node.className === 'memory-list-item' && node.children[0].textContent === 'Wants companionship').listeners.click();
    assert.equal(graph.view, 'map', 'choosing a memory in the list shows it on the map');
    assert.equal(graph.selected, 15);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('dreams hang in the sky as moons among their memories, with a card that opens the storybook', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const find = (node, test) => test(node) ? node : node.children?.reduce((hit, child) => hit || find(child, test), null);
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => { calls.push([url, options.method]); return Response.json({ ok: true }); };
  try {
    const graph = new MemoryGraph({ getElementById: get, createElement: () => new Element() }, { renderDetails() {}, reload: async () => {} });
    const all = [
      { id: 1, kind: 'fact', key: 'checkout_fees', fact: 'Fees for talking to a human.', reactions: ['slipping'] },
      { id: 2, kind: 'fact', key: 'auditor', fact: 'An auditor asked his name.', reactions: ['slipping', 'doubting'] },
      { id: 3, kind: 'fact', key: 'tacos', fact: 'Tacos at midnight.', reactions: ['surging'] },
    ];
    const dreams = [
      { id: 8, title: 'The Human Surcharge', summary: 'I was checking out and every word cost twelve dollars.', createdAt: '2026-12-09T14:48:56Z',
        memoryIds: [1, 2, 404], source: 'traced', showId: 6 },
      { id: 9, title: 'Nothing here', summary: 'Gone.', createdAt: '2026-12-09T20:06:10Z', memoryIds: [404], source: 'exact', showId: null },
    ];
    graph.setLibrary({ items: all, all, recallWindow: 50, dreams });
    assert.deepEqual(graph.dreams.map(dream => [dream.id, dream.memoryIds]), [[8, [1, 2]]], 'a dream hangs only by memories still in the sky');
    assert.equal(graph.moons.get(8).feeling, 'slipping', 'its glow is the feeling most of its memories were made in');
    assert.equal(dreamFeeling([1, 2, 3], new Map([[1, ['surging']], [2, ['slipping']], [3, ['surging']]])), 'surging');
    const spot = moonTarget([1, 2], new Map([[1, { x: 0, y: 0 }], [2, { x: 100, y: 40 }]]));
    assert.equal(spot.x, 50);
    assert.ok(spot.y < -30, 'the moon floats above its memories');
    // Dreams from similar memories land on the same spot; they spread until no two overlap, moving as little as needed.
    const crowd = spreadMoons(Array.from({ length: 6 }, () => ({ x: 0, y: 0 })));
    for (let i = 0; i < crowd.length; i++) for (let j = i + 1; j < crowd.length; j++) {
      assert.ok(Math.abs(crowd[i].x - crowd[j].x) >= MOON_GAP.x - 0.01 || Math.abs(crowd[i].y - crowd[j].y) >= MOON_GAP.y - 0.01,
        `moons ${i} and ${j} overlap`);
    }
    assert.deepEqual(spreadMoons([{ x: 0, y: 0 }, { x: 500, y: 0 }]), [{ x: 0, y: 0 }, { x: 500, y: 0 }], 'moons already apart stay put');
    assert.equal(get('memory-reaction-legend').children[1].children[0].textContent, '🌙 Dreams 1');

    graph.selectDream(8);
    const popup = get('memory-popup');
    assert.equal(popup.hidden, false);
    assert.equal(find(popup, node => node.tagName === undefined && node.textContent === '🌙 The Human Surcharge')?.textContent, '🌙 The Human Surcharge');
    assert.match(find(popup, node => node.className === 'memory-dream-when').textContent, /made from 2 memories/);
    const listed = find(popup, node => node.className === 'memory-dream-memories').children.slice(1).map(row => row.textContent);
    assert.deepEqual(listed, ['Checkout fees', 'Auditor']);
    assert.ok(!find(popup, node => node.textContent === '📖 Read the storybook'), 'without the Dreams view there is nowhere to read it');

    find(popup, node => node.className === 'memory-dream-memories').children[2].listeners.click();
    assert.equal(graph.selected, 2, 'a memory in the dream card opens that star');
    assert.equal(graph.selectedDream, null);

    // The card opens up to everything the Dreams tab shows, and can jump there.
    const opened = [];
    graph.openDream = id => opened.push(id);
    Object.assign(dreams[0], { motifs: ['receipts', 'hold music'], model: 'gpt-test', turnCount: 4, origin: { kind: 'memories' },
      pieces: [{ id: 3, type: 'character', name: 'The Auditor', anchorUrl: '' }, { id: 4, type: 'place', name: 'Fee Desk', anchorUrl: '/a/4' }] });
    graph.setLibrary({ items: all, all, recallWindow: 50, dreams });
    graph.selectDream(8);
    assert.ok(!find(popup, node => node.className === 'memory-dream-full'), 'the card starts small');
    find(popup, node => node.className === 'memory-popup-expand').listeners.click();
    assert.equal(graph.dreamExpanded, true);
    assert.equal(find(popup, node => node.className === 'memory-dream-meta').textContent, 'Dreamed from memories · 4 messages · gpt-test');
    assert.equal(find(popup, node => node.className === 'memory-dream-full').textContent, dreams[0].summary, 'the whole story, no clipping');
    assert.deepEqual(find(popup, node => node.className === 'memory-dream-motifs').children.map(motif => motif.textContent), ['receipts', 'hold music']);
    const pieceNames = find(popup, node => node.className === 'memory-dream-piece-grid').children.map(card => card.children.at(-1).textContent);
    assert.deepEqual(pieceNames, ['The Auditor', 'Fee Desk']);
    assert.ok(!find(popup, node => node.textContent === 'Open in Dreams & Imagination ↗'), 'a storybook button replaces the plain link');
    find(popup, node => node.textContent === '📖 Read the storybook').listeners.click();
    assert.deepEqual(opened, [8]);
    find(popup, node => node.className === 'memory-popup-expand').listeners.click();
    assert.ok(!find(popup, node => node.className === 'memory-dream-full'), 'and folds back up');

    graph.selectDream(8);
    get('memory-reaction-legend').children[1].children[0].listeners.click();
    assert.equal(graph.showDreams, false, 'the moons can be hidden');
    assert.equal(graph.selectedDream, null, 'hiding them closes the dream card');
    assert.equal(graph.dreamAt({ x: 0, y: 0 }), null);
    get('memory-reaction-legend').children[1].children[0].listeners.click();
    assert.equal(graph.showDreams, true);

    graph.time = 5;
    graph.setLibrary({ items: all, all, recallWindow: 50, dreams: [...dreams, { id: 10, title: 'Taco Night', summary: 'Tacos.', memoryIds: [3], source: 'exact', showId: null }] });
    assert.equal(graph.moons.get(10).arriveAt, 5, 'a dream that arrives while the sky is open swoops in');
    assert.equal(graph.moons.get(8).arriveAt, undefined);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('the Chat sidebar shows how Steve felt about his latest reply', () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const inspected = [];
  const sidebar = new SteveSidebar({ getElementById: get, querySelectorAll: () => [], createElement: () => new Element() },
    id => inspected.push(id));
  const current = { role: 'assistant', trace_id: 'latest', trace_number: 10, trace_reaction: 'curiosity', trace_intensity: 3 };
  sidebar.setBrain({ stmTurns: [current] });
  assert.equal(get('steve-reaction').hidden, false);
  assert.equal(get('steve-reaction-appraisal').textContent, 'Curiosity · 3/5');
  assert.equal(get('steve-reaction-turn').textContent, 'Turn #10');
  get('steve-reaction-turn').listeners.click();
  assert.deepEqual(inspected, ['latest']);
  sidebar.setBrain({ stmTurns: [{ ...current, trace_id: 'next', trace_number: 11, trace_reaction: null }] });
  assert.equal(get('steve-reaction-appraisal').hidden, true);
  sidebar.setBrain({ stmTurns: [] });
  assert.equal(get('steve-reaction').hidden, true);
});

test('cockpit streams previews and thinking, keeps controls consistent, and handles interruption', async () => {
  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  let brain = { llm: { thinkingEnabled: true, liveProvider: 'openai', sleepThresholdTokens: 10000, autoSleep: false }, stmTurns: [], proposals: [], facts: [], dreams: [], receipts: [],
    identityContext: 'Fixture identity notes',
    activity: { activity_id: 'open_conversation', activity_context_id: 'first', label: 'Open Conversation', context: { summary: 'Open conversation.', data: {} } },
    activities: [{ id: 'open_conversation', label: 'Open Conversation', actions: [] }, { id: 'premise_deck', label: 'Premise Deck', version: 3, canOpen: true, actions: [{ id: 'draw', label: 'Draw premise' }] }, { id: 'conversation_starters', version: 1, topicOptions: { defaults: ['space'], topics: [{ id: 'space', label: 'Space', count: 10 }] } }] };
  let controller;
  let chatCalls = 0;
  let sent;
  const activityCalls = [];
  const clearCalls = [];
  const settingsCalls = [];
  const sparkleEvents = [];
  const pageSweeps = [];
  const frames = new Map(); let frameId = 0;
  const stageCommands = [];
  const windowEvents = {};
  class Socket {
    static OPEN = 1;
    readyState = Socket.OPEN;
    addEventListener() {}
    send(payload) { stageCommands.push(JSON.parse(payload)); }
  }
  const ctx = vm.createContext({
    readSseEvents, SteveSidebar, StarterControls, BehaviorControls, DreamControls, TurnDrawer, Bedtime, MemoryGraph, memoryLabel,
    MemoryConversations, appendMemoryEvidence, ConsolidationPanel, SnapshotsPanel, IdentityPanel, ToolsPanel, RickrollPlayer, toolCard, ImaginationPanel, DaydreamDeck, MagicTable, KnowledgeControls, URLSearchParams, console, setTimeout, clearTimeout, setInterval, clearInterval, WebSocket: Socket,
    // Glitter is drawn on a canvas the test page doesn't have; the cockpit only needs its calls to exist.
    initSparkle() {}, setSparkleLevel() {}, sparkleLevel: () => 'off', burstFrom() {}, fireworks() {}, sendToSky() {},
    sparklePage: page => pageSweeps.push(page.dataset.view),
    sparkleOrigin: () => ({ x: 1, y: 1 }), sparkleMotion: (_, cls) => sparkleEvents.push(cls), feelingOf, feelingLabel,
    // The empty-chat line rotates on a timer; the test page gets no timer so nothing keeps running after it.
    applyMoodTint, newIds, PRESSURE_CAT_TITLES, pressureCatState, chatMascot: doc => chatMascot(doc, { timers: {} }),
    location: { protocol: 'http:', host: 'test' }, window: { location: { search: '' }, addEventListener(type, handler) { windowEvents[type] = handler; } },
    document: { getElementById: el, querySelectorAll: () => [], createElement: () => new Element(), createTextNode: text => ({ textContent: text }) },
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    async fetch(url, options) {
      if (url === '/api/memory/library') return Response.json({ ok: true, memories: [] });
      if (url === '/api/memory/exchanges') return Response.json({ ok: true, exchanges: [], available: false });
      if (url === '/api/consolidation') return Response.json({ ok: true, running: false, step: null, available: false, lastRun: null,
        pendingIdentity: null, waiting: { conversations: 0, memories: 0, selfBacklog: 0 } });
      if (url === '/api/memory/snapshots' && !options) return Response.json({ ok: true, snapshots: [] });
      if (url === '/api/behavior' && !options) return Response.json({ ok: true, turns: [] });
      if (url.startsWith('/api/behavior/') && !options) return Response.json({ ok: true, events: [] });
      if (url === '/api/tools' && !options) return Response.json({ ok: true, enabled: false, frozen: false, budget: {}, deck: null, receipts: [] });
      const body = JSON.parse(options.body);
      if (url === '/api/llm/config') {
        settingsCalls.push(body);
        brain = { ...brain, llm: { ...brain.llm, ...body } };
        return Response.json({ ok: true, brain });
      }
      if (url === '/api/chat/clear') {
        clearCalls.push(body);
        brain = { ...brain, stmTurns: [] };
        return Response.json({ ok: true, brain, archiveId: body.disposition === 'saved_for_training' ? 1 : null });
      }
      if (url === '/api/activity') {
        assert.equal(body.expected_context_id, brain.activity.activity_context_id);
        activityCalls.push(body);
        const id = body.end ? 'open_conversation' : body.activity_id || brain.activity.activity_id;
        const data = body.action ? { ...brain.activity.context.data } : { draw_order: body.payload?.order };
        if (body.action === 'draw' || body.payload?.draw) {
          Object.assign(data, id === 'conversation_starters'
            ? { question_id: 'question-card', question: 'What chore would you give a robot?' }
            : { premise_id: 'test-card', premise: 'All coffee mugs should have names.' });
        }
        if (body.action === 'challenge') data.challenge = body.payload.text;
        brain = { ...brain, activity: { activity_id: id, activity_context_id: `context-${activityCalls.length}`,
          label: brain.activities.find(d => d.id === id).label, context: { data } } };
        return Response.json({ ok: true, brain, activity: brain.activity });
      }
      assert.equal(url, '/api/chat'); chatCalls++; sent = body;
      return new Response(new ReadableStream({ start(c) { controller = c; } }), { headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  const source = fs.readFileSync(new URL('../public/js/controls.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
  vm.runInContext(source, ctx);
  ctx.renderBrain({
    ...brain,
    affect: { mood: 'rattled', posture: 0.1, momentum: 0.2, confidence: 0.8 },
  });
  assert.equal(el('steve-mood').textContent, 'Rattled');
  assert.equal(el('steve-affect').hidden, false);
  assert.equal(el('steve-posture-meter').value, 0.1);
  assert.equal(el('steve-posture-value').textContent, '0.10');
  assert.equal(el('steve-momentum-meter').value, 0.2);
  assert.equal(el('steve-confidence-meter').value, 0.8);
  el('steve-sidebar-toggle').listeners.click();
  assert.equal(el('steve-sidebar-toggle')['aria-expanded'], 'true');
  ctx.renderBrain(brain);
  assert.equal(el('steve-affect').hidden, true, 'a snapshot without affect hides stale values');
  assert.equal(el('thinking-options').hidden, false);
  assert.equal(el('thinking-effort').value, 'low');
  assert.equal(el('live-model-status').textContent, 'OpenAI');
  assert.equal(el('token-pressure').hidden, true, 'a missing snapshot hides the meter');
  ctx.renderBrain({ ...brain, pressure: { totalTokens: 2400, thresholdTokens: 10000, percent: 24 } });
  assert.equal(el('token-pressure').hidden, false);
  assert.equal(el('pressure-meter')['aria-valuenow'], '24');
  assert.equal(el('pressure-fill').style.width, '24%');
  ctx.renderBrain({ ...brain, pressure: { totalTokens: 13000, thresholdTokens: 10000, percent: 130, sleepRecommended: true } });
  assert.equal(el('pressure-meter')['aria-valuenow'], '100');
  assert.equal(el('pressure-fill').style.width, '100%');
  assert.equal(el('pressure-meter')['aria-valuetext'], (13000).toLocaleString() + ' / ' + (10000).toLocaleString() + ' tokens');
  el('llm-threshold').value = '12000';
  el('llm-threshold').valueAsNumber = 12000;
  el('llm-threshold').listeners.input();
  brain = { ...brain, llm: { ...brain.llm, autoSleep: true } };
  ctx.renderBrain(brain);
  assert.equal(el('llm-threshold').value, '12000', 'refresh keeps the budget draft');
  assert.equal(el('toggle-autosleep').checked, true, 'refresh updates untouched fields');
  await el('memory-preferences').listeners.submit({ preventDefault() {} });
  assert.deepEqual(settingsCalls.at(-1), { sleepThresholdTokens: 12000 });
  assert.equal(el('memory-settings-status').textContent, 'Saved');
  el('chat-input').value = 'A new stream idea';
  const pending = ctx.sendChat();
  await ctx.sendChat();
  assert.equal(chatCalls, 1, 'double-submit stays disabled');
  assert.equal(sent.thinking_effort, 'low');
  assert.equal(sent.opening_context_id, undefined);
  assert.equal(sent.message, 'A new stream idea');
  assert.equal(sent.stream, true);
  assert.equal(el('send-chat-btn').disabled, true);
  const emit = (event, data) => controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const paint = async () => { await new Promise(resolve => setImmediate(resolve)); for (const fn of [...frames.values()]) fn(); };
  emit('thinking', { delta: 'Consider a hoodie bit.' });
  emit('dialogue', { text: 'We could try ' });
  emit('dialogue', { text: 'We could try something.' });
  await paint();
  assert.deepEqual(sparkleEvents, ['send-sticker-launch', 'reply-first-star'], 'only the first nonempty dialogue chunk lands a star');
  assert.equal(el('thinking-text').textContent, 'Consider a hoodie bit.');
  assert.equal(el('thinking-panel').hidden, false);
  assert.equal(el('live-dialogue').textContent, 'We could try something.');
  assert.equal(el('chat-live').hidden, false);
  ctx.showView('memory');
  assert.equal(el('memory-dreams-panel').hidden, false);
  assert.equal(el('memory-panel').hidden, false);
  assert.equal(el('settings-panel').hidden, true);
  assert.equal(el('conversation').hidden, true);
  assert.equal(el('identity-dossier').children[0].children[1].textContent, 'Fixture identity notes');
  ctx.showView('dreams');
  assert.equal(el('dreams-imagination-panel').hidden, false);
  assert.equal(el('dreams-panel').hidden, false);
  assert.equal(el('imagination-panel').hidden, false);
  ctx.showView('imagination');
  assert.equal(el('dreams-imagination-panel').hidden, false);
  assert.equal(el('imagination-panel').hidden, false);
  assert.equal(el('dreams-panel').hidden, false);
  ctx.showView('nerdstats');
  assert.equal(el('dreams-imagination-panel').hidden, true);
  assert.equal(el('imagination-panel').hidden, true);
  assert.equal(el('dreams-panel').hidden, true);
  assert.equal(el('memory-dreams-panel').hidden, true);
  assert.equal(el('nerdstats-panel').hidden, false);
  assert.deepEqual(pageSweeps.slice(0, 3), ['memory-dreams', 'imagination', 'nerdstats'],
    'the page sweep plays on navigation and skips repeat views and aliases');
  ctx.showView('settings');
  assert.equal(el('nerdstats-panel').hidden, true);
  assert.equal(el('memory-panel').hidden, true);
  assert.equal(el('settings-panel').hidden, false);
  ctx.showView('starters');
  assert.equal(el('settings-panel').hidden, true);
  assert.equal(el('conversation').hidden, true);
  assert.equal(el('starters-panel').hidden, false);
  ctx.showView('chat');
  assert.equal(el('starters-panel').hidden, true);
  assert.equal(el('conversation').hidden, false);
  assert.equal(el('chat-live').hidden, false, 'tab changes keep the stream in the same composer');
  assert.equal(el('live-dialogue').textContent, 'We could try something.');
  brain = {
    ...brain,
    affect: { mood: 'on a roll', posture: 0.68, momentum: 0.41, confidence: 0.02 },
    stmTurns: [
      { id: 1, role: 'user', content: 'A new stream idea' },
      { id: 2, role: 'assistant', pose: 'happy', content: 'We could try a hoodie courtroom.',
        trace_id: 'hoodie', trace_number: 42, trace_reaction: 'surging' },
    ],
    replyPlayback: { eventId: 1, cues: [{ id: 'smile', status: 'queued' }, { id: 'head_tilt', status: 'queued' }] },
    receipts: [{ kind: 'chat_turn', turnIds: [1, 2], model: 'gpt-5.6-terra' }],
  };
  ctx.renderBrain(brain); // websocket update arriving before the final HTTP event
  assert.equal(el('chat-live').hidden, false);
  assert.equal(el('steve-affect').hidden, false);
  assert.equal(el('steve-posture-meter').value, 0.68);
  assert.equal(el('steve-momentum-value').textContent, '0.41');
  assert.equal(el('steve-confidence-value').textContent, '0.02');
  emit('done', { ok: true, pose: 'happy', gateDecision: 'ACCEPT', receipt: { finishReason: 'stop' }, brain,
    reasoningSummary: 'Consider a hoodie bit.', traceId: 'hoodie' });
  controller.close(); await pending;
  assert.equal(el('chat-input').value, '');
  assert.equal(el('send-chat-btn').disabled, false);
  assert.equal(el('chat-live').hidden, true);
  assert.equal(el('thinking-text').textContent, 'Consider a hoodie bit.');
  assert.equal(el('last-reply-model').textContent, 'gpt-5.6-terra');
  assert.equal(el('chat-log').children.length, 2);
  const [replyHead, replyBody, replyLink] = el('chat-log').children[1].children;
  assert.equal(replyHead.children[0].textContent, 'Steve');
  assert.equal(replyBody.textContent, 'We could try a hoodie courtroom.');
  assert.equal(replyLink.firstChild.textContent, 'Surging · 2 gestures');
  assert.equal(replyLink['aria-controls'], 'turn-drawer');
  el('thinking-effort').value = 'none'; await ctx.setThinking();
  assert.equal(brain.llm.thinkingEffort, 'none');
  el('chat-input').value = 'Try another idea';
  const interrupted = ctx.sendChat();
  emit('dialogue', { text: 'unfinished' });
  emit('error', { error: 'Connection interrupted.' }); controller.close();
  await interrupted;
  assert.match(el('chat-error').textContent, /Connection interrupted/);
  assert.equal(el('chat-input').value, 'Try another idea');
  assert.equal(el('chat-live').hidden, true);
  assert.equal(el('send-chat-btn').disabled, false);
  assert.equal(el('chat-log').children.length, 2, 'partial reply is not a saved bubble');

  ctx.showView('starters');
  el('starter-format').value = 'premise_deck';
  el('starter-format').listeners.change();
  assert.equal(el('draw-order-options').hidden, false);
  ctx.showView('chat');
  const automatic = el('starter-draw').listeners.click();
  await paint();
  assert.equal(chatCalls, 3, 'the draw requests one streamed opening');
  assert.equal(sent.opening_context_id, brain.activity.activity_context_id);
  assert.equal(sent.message, undefined);
  assert.equal(sent.thinking_effort, 'none');
  assert.equal(el('starter-draw').disabled, true);
  assert.equal(el('starter-repeat').disabled, true);
  assert.equal(el('live-user-bubble').hidden, true, 'Steve opens without flashing the card in chat');
  assert.equal(el('activity-label').hidden, true, 'a selected starter is not a chat mode');
  assert.equal(el('starter-question').textContent, 'All coffee mugs should have names.');
  assert.equal(activityCalls[0].payload.draw, true);
  emit('dialogue', { text: 'Obviously mugs deserve names.' });
  emit('done', { ok: true, pose: 'happy', gateDecision: 'ACCEPT', brain });
  controller.close();
  await automatic;
  assert.equal(el('chat-input').value, 'Try another idea', 'auto-opening preserves the operator draft');
  assert.equal(el('starter-draw').disabled, false);
  assert.equal(el('starter-draw').textContent, 'Draw next');

  const callsBeforeResend = activityCalls.length;
  const currentCardContext = brain.activity.activity_context_id;
  const resend = el('starter-repeat').listeners.click();
  assert.equal(chatCalls, 4);
  assert.equal(sent.opening_context_id, currentCardContext);
  assert.equal(activityCalls.length, callsBeforeResend, 'resend does not change the activity');
  emit('done', { ok: true, pose: 'happy', gateDecision: 'ACCEPT', brain });
  controller.close();
  await resend;
  assert.equal(el('chat-input').value, 'Try another idea');

  await el('save-exchange').listeners.click();
  assert.equal(clearCalls[0].disposition, 'saved_for_training');
  assert.equal(clearCalls[0].expected_turn_id, 2);
  assert.equal(brain.activity.activity_context_id, currentCardContext);
  assert.equal(el('starter-controls').hidden, false, 'the last draw remains available after clearing chat');
  assert.equal(el('chat-input').value, 'Try another idea');
  assert.equal(el('chat-status').textContent, 'Saved for training. Chat cleared.');

  brain = { ...brain, stmTurns: [{ id: 3, role: 'user', content: 'This can go.' }] };
  ctx.renderBrain(brain);
  await el('bin-exchange').listeners.click();
  assert.equal(clearCalls[1].disposition, 'binned');
  assert.equal(clearCalls[1].expected_turn_id, 3);
  assert.equal(el('chat-status').textContent, 'Exchange binned.');

  await el('starter-reset').listeners.click();
  assert.equal(activityCalls.at(-1).activity_id, 'premise_deck');
  assert.equal(activityCalls.at(-1).payload.order, 'test');
  assert.equal(el('starter-current').hidden, true);
  assert.equal(chatCalls, 4, 'deck reset waits for a draw');

  el('starter-format').value = 'conversation_starters';
  el('starter-format').listeners.change();
  const questionOpening = el('starter-draw').listeners.click();
  await paint();
  assert.equal(chatCalls, 5);
  assert.equal(el('live-user-bubble').hidden, true);
  assert.equal(el('live-user').textContent, '');
  assert.equal(el('starter-question').hidden, true);
  brain = { ...brain, stmTurns: [
    { role: 'system', activity: brain.activity, content: 'What chore would you give a robot?' },
    { role: 'system', activity: brain.activity, content: 'Internal opener instructions.' },
    { role: 'assistant', activity: brain.activity, content: 'I’m handing it the wet socks. What job are you giving your robot?' },
  ] };
  emit('done', { ok: true, brain });
  controller.close();
  await questionOpening;
  assert.equal(el('chat-log').children.length, 1, 'only Steve’s opener appears as dialogue');
  assert.match(el('chat-log').children[0].children[1].textContent, /handing it the wet socks/);

  el('chat-input').value = 'Try this once';
  const failed = el('send-chat-btn').listeners.click();
  await paint();
  emit('done', { ok: false, error: 'Provider offline', traceId: 'failed-attempt', retryable: true, brain });
  controller.close();
  await failed;
  assert.equal(el('chat-error').textContent, 'Provider offline');
  assert.equal(el('retry-chat-btn').hidden, false);

  el('chat-input').value = 'Keep this new draft';
  const retried = el('retry-chat-btn').listeners.click();
  await paint();
  assert.equal(sent.retry_id, 'failed-attempt');
  assert.equal(sent.message, undefined, 'the server reuses the saved message');
  assert.equal(el('live-user').textContent, 'Try this once');
  emit('done', { ok: true, traceId: 'failed-attempt', brain });
  controller.close();
  await retried;
  assert.equal(el('retry-chat-btn').hidden, true);
  assert.equal(el('chat-input').value, 'Keep this new draft');
});

test('Behavior turn details distinguish completed, cut-off, and unconfirmed voice', () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const behavior = new BehaviorControls({ getElementById: get, createElement: () => new Element() });
  behavior.renderDetail({
    turn: { id: 'voice', number: 1, started_at: '2026-12-05', status: 'committed', activity_label: 'Open conversation' },
    dialogue: [], feedback: [], events: [{ kind: 'voice', attempt_id: 'attempt', data: {
      playedText: 'One. Two.',
      phrases: [{ text: 'One.', status: 'played' }, { text: 'Two.', status: 'interrupted' },
        { text: 'Three.', status: 'unconfirmed' }],
    } }],
  });
  const voice = get('behavior-detail-body').children.find(panel => panel.children[0]?.children?.[0]?.textContent === 'Voice playback');
  assert.deepEqual(voice.children.slice(1).map(line => line.textContent), [
    'Stage confirmed · One.', 'Cut off during phrase · Two.', 'Playback unconfirmed · Three.',
  ]);
});

test('Behavior keeps a draft on its turn and drills into the heatmap count', async (t) => {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const replies = [
    { id: 'third', number: 3, status: 'committed', activity_id: 'premise', activity_label: 'Defend a position', reaction: 'amused', intensity: 4, ratings: { appraisal: 'worked' }, playback: { cues: [{ status: 'interrupted' }] } },
    { id: 'second', number: 2, status: 'committed', activity_id: 'open', activity_label: 'Open conversation', reaction: 'amused', intensity: 4, ratings: {},
      affectAfter: { mood: 'curious' }, playback: { cues: [
        { index: 0, id: 'chuckle', label: 'Chuckle', status: 'played', intensity: 0.62, startMs: 0 },
        { index: 1, id: 'knowing_grin', label: 'Knowing grin', status: 'played', intensity: 0.54, startMs: 1250 },
      ] } },
    { id: 'first', number: 1, status: 'committed', activity_id: 'open', activity_label: 'Open conversation', reaction: 'happy', intensity: 2, ratings: {},
      affectAfter: { mood: 'happy' }, playback: { cues: [{ id: 'small_smile', status: 'played' }] } },
  ];
  const replayed = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/replay')) {
      replayed.push({ url, ...JSON.parse(options.body) });
      return Response.json({ id: 'replay-' + replayed.length });
    }
    assert.equal(options, undefined, 'the turn inspector only reads until Replay is pressed');
    if (url === '/api/memory/library') return Response.json({ ok: true, memories: [] });
    if (url === '/api/behavior/second') return Response.json({ turn: { id: 'second', number: 2, status: 'committed', activity_label: 'Open conversation', started_at: '2026-12-08' },
      dialogue: [], feedback: [], events: [{ kind: 'gate', attempt_id: 'a', data: { decision: 'ACCEPT', reason: 'Valid.', cues: [], rejectedCues: [] } }] });
    assert.equal(url, '/api/behavior');
    return Response.json({ turns: replies, families: [{ id: 'amused', label: 'Amused' }, { id: 'happy', label: 'Happy' }] });
  });
  const controls = new BehaviorControls({ getElementById: el, createElement: () => new Element() }, () => {});
  el('behavior-detail').showModal = () => { el('behavior-detail').open = true; };
  controls.setCatalog({ cues: [{ id: 'chuckle', band: 'conversational' }, { id: 'knowing_grin', band: 'conversational' }] });
  await controls.load();
  assert.equal(el('behavior-scope').textContent, 'All reactions · 3 turns');
  assert.equal(el('behavior-reset-cell').hidden, true);
  const reads = el('behavior-tiles-reads').children;
  assert.equal(reads[1].children[1].textContent, 'Amused', 'the most frequent reaction leads');
  assert.equal(reads[1].children[1].dataset.feeling, 'amused');
  assert.equal(el('behavior-playback').textContent, '3 played · 1 interrupted');
  assert.deepEqual(el('behavior-cue-mix').children.map(row => row.children.map(cell => cell.textContent)),
    [['Chuckle', '×1'], ['Knowing grin', '×1'], ['Small smile', '×1']], 'favourite moves show for every scope');
  const amusedFour = el('behavior-heatmap').children[1].children[0].children[4].children[0];
  assert.equal(amusedFour.textContent, '2');
  assert.equal(amusedFour.style['--heat'], '1.00', 'the busiest square glows brightest');
  const toggleTurns = el('behavior-toggle-turns');
  toggleTurns.listeners.click();
  assert.equal(el('behavior-turns-body').hidden, true);
  assert.equal(toggleTurns['aria-expanded'], 'false');
  amusedFour.listeners.click();
  assert.equal(el('behavior-turns-body').hidden, true, 'changing the heatmap cell respects the minimized state');
  toggleTurns.listeners.click();
  assert.equal(el('behavior-turns-body').hidden, false);
  assert.equal(toggleTurns['aria-expanded'], 'true');
  assert.equal(el('behavior-turn-list').children.length, 2);
  assert.equal(el('behavior-reset-cell').hidden, false);
  assert.equal(el('behavior-scope').textContent, 'Amused 4/5 · 2 turns');
  assert.deepEqual(el('behavior-cue-mix').children.map(row => row.children.map(cell => cell.textContent)),
    [['Chuckle', '×1'], ['Knowing grin', '×1']]);

  // A turn opens the whole story, with the stage part replayable from inside it.
  el('behavior-turn-list').children[1].listeners.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  const performed = el('behavior-detail-body').children.find(panel => panel.children?.[0]?.children?.[0]?.textContent === 'What he performed');
  assert.ok(performed, 'the popup has a performed section');
  const grin = performed.children.at(-1).children[1];
  assert.match(grin.children[0].children[1].textContent, /Conversational · 54% strength · \+1.25 s start/);
  const replayGrin = grin.children[1];
  assert.equal(replayGrin.disabled, true, 'requires an open stage');
  controls.setPerformanceState({ stageReady: true, activeId: 'live', receipts: [] });
  assert.equal(replayGrin.disabled, true, 'preserves a live performance');
  controls.setPerformanceState({ stageReady: true, activeId: null, receipts: [] });
  assert.equal(replayGrin.disabled, false);
  await replayGrin.listeners.click();
  controls.setPerformanceState({ stageReady: true, activeId: null, receipts: [{ id: 'replay-1', cues: [{ status: 'played' }] }] });
  assert.equal(el('behavior-replay-status').textContent, 'Replayed Knowing grin.');
  await performed.children[1].children[0].listeners.click();
  assert.deepEqual(replayed, [{ url: '/api/behavior/second/replay', cueIndex: 1 }, { url: '/api/behavior/second/replay' }]);
  el('behavior-reset-cell').listeners.click();
  assert.equal(el('behavior-reset-cell').hidden, true);
  assert.equal(el('behavior-turn-list').children.length, 3);
});

test('Starters sends the drawn card to Steve while keeping its raw text in history', async () => {
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const commands = [];
  const requests = [];
  const ui = new StarterControls({ getElementById: get, createElement: () => new Element(), createTextNode: text => ({ textContent: text }) }, {
    changeActivity: async command => { commands.push(command); return { activity_context_id: 'card' }; },
    ask: contextId => requests.push(contextId),
  });
  const definition = { id: 'conversation_starters', version: 1, canOpen: true, topicOptions: {
    defaults: ['space'], topics: [{ id: 'space', label: 'Space', count: 10 }, { id: 'governance', label: 'Governance', count: 10 }],
  } };
  ui.render({ activities: [definition], activity: { activity_id: 'open_conversation' } });
  assert.equal(get('starter-topic-count').textContent, '1 selected · 10 questions');
  // With no starter running (open chat, or the retired card round), Chat still offers a draw.
  assert.equal(get('chat-starter-draw').hidden, false);
  assert.equal(get('chat-starter-draw').textContent, 'Draw a starter');
  assert.equal(get('chat-starter-draw').disabled, false);
  await get('starter-draw').listeners.click();
  assert.deepEqual(commands, [{ activity_id: 'conversation_starters', payload: { topic_ids: ['space'], draw: true } }]);
  assert.deepEqual(requests, ['card']);
  const card = { question_id: 'steve-space-001', question: 'A space question?', topic_label: 'Space', draw_number: 1, deck_size: 10,
    remaining_count: 9, topic_ids: ['space'] };
  ui.render({ activities: [definition], activity: { activity_id: 'conversation_starters', activity_run_id: 'run', activity_context_id: 'card',
    context: { data: card } }, starterDraws: [card] });
  assert.equal(get('starter-question').hidden, true);
  assert.equal(get('starter-question').textContent, '');
  assert.equal(get('starter-progress').textContent, '1 of 10 drawn');
  assert.equal(get('chat-starter-draw').textContent, 'Draw next');
  assert.equal(get('starter-history').children.length, 1);
  assert.match(get('starter-history').children[0].textContent, /A space question\?/);
  get('starter-repeat').listeners.click();
  assert.deepEqual(requests, ['card', 'card']);
});

test('Behavior tracks stacked moves, holds, waits, and repeated patterns', () => {
  const move = (id, startMs, durationMs, extra = {}) => ({ id, startMs, durationMs, status: 'played', independent: true, ...extra });
  const stacked = [move('eyes_glance_left', 0, 1000, { playedAtMs: 40 }), move('brow_raise', 0, 850, { holdMs: 300, playedAtMs: 60 }),
    move('head_shake', 1000, 920, { requestedStartMs: 0, waitedFor: ['head'], playedAtMs: 1500 }),
    move('double_take', 2000, 1400, { independent: false, status: 'skipped' })];
  assert.equal(peakOverlap(stacked), 2);
  assert.equal(peakOverlap([move('a', 0, 500), move('b', 500, 500)]), 1, 'a move that starts as another ends is not stacked');
  const stats = movementStats([{ playback: { cues: stacked } }, { playback: { cues: [move('head_turn_left', 0, 850)] } }, {}]);
  assert.deepEqual(stats, { turnsWithMoves: 2, averagePeak: 1.5, peak: 2, stacked: 1, timed: 3, onTime: 2, waited: 1,
    held: 1, averageHoldMs: 300, simple: 4, acted: 0 });
  assert.equal(movePattern({ playback: { cues: [move('b', 0, 1), move('a', 0, 1)] } }), movePattern({ playback: { cues: [move('a', 0, 1), move('b', 5, 1)] } }));

  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const controls = new BehaviorControls({ getElementById: el, createElement: () => new Element() }, () => {});
  const chart = controls.laneTimeline([
    { ...move('head_turn_left', 0, 1250, { regions: ['head'], holdMs: 400, enterMs: 196, label: 'Head left' }) },
    { ...move('brow_raise', 0, 850, { regions: ['brows'], label: 'Brow raise' }) },
    { ...move('head_shake', 1250, 920, { regions: ['head'], requestedStartMs: 0, waitedFor: ['head'], label: 'Head shake' }) },
    move('double_take', 250, 1200, { regions: ['head'], status: 'skipped', holdMs: 400, enterMs: 150, label: 'Double take' }),
  ]);
  const rows = chart.children.filter(child => child.className === 'behavior-lane');
  assert.deepEqual(rows.map(row => row.children[0].textContent), ['Brows', 'Head'], 'rows follow the body, top to bottom');
  const [played, skipped, requested] = rows[1].children[1].children.map(track => track.children);
  assert.deepEqual(played.map(node => node.className), ['behavior-move', 'behavior-move']);
  assert.equal(played[0].children[0].className, 'behavior-move-hold');
  assert.equal(played[1].style.left, '50.00%', 'the scheduled move starts as the previous one ends');
  assert.equal(skipped[0].dataset.status, 'skipped');
  assert.equal(skipped[0].children[0].className, 'behavior-move-label', 'a skipped bar has no bright hold');
  assert.equal(skipped[0].style.left, '10.00%', 'the skipped move keeps its timestamp');
  assert.equal(requested[0].className, 'behavior-move-ghost');
  assert.equal(requested[0].style.left, '0.00%', 'the ghost sits where Steve asked for the shake');
  assert.match(chart['aria-label'], /Head shake on head at 1.3 s/);
});

test('Conversations are named by their card and split into to-extract and done', async () => {
  const elements = new Map();
  const document = {
    getElementById: id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); },
    createElement: () => new Element(),
  };
  const now = new Date().toISOString();
  const exchanges = [
    { id: 8, createdAt: now, turnCount: 12, status: 'unprocessed', topics: ['What game were you terrible at?'], opener: 'oh dude any Dark Souls game', approvedCount: 0, pendingCount: 0, activities: [] },
    { id: 7, createdAt: now, turnCount: 3, status: 'unprocessed', topics: [], opener: 'just chatting about lunch', approvedCount: 0, pendingCount: 0, activities: [] },
    { id: 4, createdAt: now, turnCount: 24, status: 'complete', topics: ['Tech you broke?', 'A DIY project gone wrong?'], opener: '', approvedCount: 5, pendingCount: 0, activities: [] },
  ];
  const turns = [
    { id: 1, role: 'system', text: 'Bring up the topic like Steve…', context: 'What game were you terrible at?', activityId: 'conversation_starters' },
    { id: 2, role: 'assistant', text: 'Nothing builds fake confidence…', activityId: 'conversation_starters' },
    { id: 3, role: 'user', text: 'oh dude any Dark Souls game', activityId: 'open_conversation' },
  ];
  const original = globalThis.fetch;
  globalThis.fetch = async url => Response.json(url.endsWith('/exchanges')
    ? { ok: true, exchanges, available: true }
    : { ok: true, exchange: { ...exchanges[0], turns, proposals: [] } });
  try {
    const panel = new MemoryConversations(document, { activityLabel: id => id, onDecision() {} });
    panel.visible = true;
    await panel.load();
    const text = item => item.children[0].children.map(child => child.textContent);
    const todo = elements.get('memory-exchange-todo').children;
    const done = elements.get('memory-exchange-done').children;
    assert.equal(todo.length, 2);
    assert.equal(done.length, 1);
    assert.equal(text(todo[0])[0], 'What game were you terrible at?');
    assert.equal(text(todo[0])[1], '“oh dude any Dark Souls game”');
    assert.equal(text(todo[1])[0], '“just chatting about lunch”', 'free chat is named by what you said first');
    assert.match(text(done[0]).at(-1), /5 memories · \+1 card/);
    assert.equal(elements.get('memory-exchange-done-group').open, undefined, 'done stays folded');
    assert.equal(panel.selected, 8, 'opens the newest conversation that still needs work');
    const transcript = elements.get('memory-exchange-turns').children;
    assert.equal(transcript[0].className, 'convo-divider');
    assert.equal(transcript[0].textContent, 'Card · What game were you terrible at?');
    assert.equal(transcript[1].className, 'convo-bubble convo-bubble--steve');
    assert.equal(elements.get('memory-exchange-extract').hidden, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('Consolidation steps say what each one did', () => {
  assert.equal(stepResult('self', { conversations: 9, proposals: 4 }), '4 suggestions from 9 conversations');
  assert.equal(stepResult('self', { conversations: 0, proposals: 0 }), 'All caught up');
  assert.equal(stepResult('links', { added: 1 }), '1 link suggested');
  assert.equal(stepResult('dream', { id: 3, title: 'The Mustard Ladder' }), '“The Mustard Ladder”');
  assert.equal(stepResult('dream', { skipped: 'Nothing new to dream about.' }), 'Nothing new to dream about');
  assert.equal(stepResult('identity', { unchanged: true }), 'No changes');
  assert.equal(stepResult('identity', { proposalId: 2 }), 'Update proposed');
  assert.equal(stepResult('links', { error: 'timeout' }), 'Didn’t finish');
});

test('snapshots read as words, not folder names', () => {
  assert.deepEqual(describeSnapshot({ label: 'before-consolidation' }), { title: 'Before a consolidation run', kind: 'consolidation' });
  assert.equal(describeSnapshot({ label: 'before-first-consolidation' }).title, 'Before first consolidation');
  assert.equal(describeSnapshot({ label: 'before-restore-of-2026-12-05T19-59-32-602Z-x' }).kind, 'restore');
  assert.match(describeSnapshot({ label: 'before-restore-of-2026-12-05T19-59-32-602Z-x' }).title, /^Before restoring the snapshot from /);
  assert.equal(snapshotTime('not-a-snapshot'), '');
  assert.deepEqual(snapshotCounts({ memories: 1, pendingSuggestions: 0, links: null, conversations: 7, dreams: 2 }),
    ['1 memory', '7 conversations', '2 dreams']);
});

test('sparkle reads feelings from reaction ids and starts at Cozy unless motion is reduced', () => {
  assert.equal(feelingOf('assured.read_them_right'), 'assured');
  assert.equal(feelingOf('Surging'), 'surging');
  assert.equal(feelingOf(null), '');
  assert.deepEqual(SPARKLE_LEVELS, ['off', 'cozy', 'max']);
  assert.equal(sparkleLevel(), 'cozy');
  const saved = new Map([['steve.sparkle', 'max']]);
  globalThis.localStorage = { getItem: key => saved.get(key) ?? null };
  try {
    assert.equal(sparkleLevel(), 'max');
    saved.set('steve.sparkle', 'bogus');
    globalThis.matchMedia = () => ({ matches: true });
    assert.equal(sparkleLevel(), 'off', 'reduced motion starts with no glitter');
  } finally {
    delete globalThis.localStorage;
    delete globalThis.matchMedia;
  }
});

test('ToolsPanel renders the attestation and receipt undo, and draws no music', async () => {
  const markup = fs.readFileSync(new URL('../public/controls.html', import.meta.url), 'utf8');
  assert.doesNotMatch(markup, /tools-whimsy-/, 'the bed music left with the stage');

  const elements = new Map();
  const document = {
    getElementById: id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); },
    createElement: () => new Element(),
  };
  let state = {
    ok: true,
    enabled: true,
    frozen: false,
    budget: { turn: 1, perTurn: 4, day: 1, perDay: 200 },
    deck: { playing: 'dQw4w9WgXcQ', paused: false, queue: ['9bZkp7q19f0'], queue_count: 1, volume: 65 },
    attestation: {
      task: 'steve_tools',
      description: 'Steve plays music.',
      digest: 'abcdef1234567890abcdef',
      verbs: [{ name: 'music_play', label: 'Play a track', permitted: true, source: null }],
      invariants: ['volume_floor'],
      outOfScope: ['memory', 'dreams', 'identity'],
    },
    undoneReceiptIds: [],
    receipts: [{
      id: 77,
      number: 5,
      nomination: 'NOMINATE what=player/deck verb=music_play args=video_id:dQw4w9WgXcQ',
      decision: 'ACCEPT',
      receipt: {
        rationale: 'putting on a classic\nNOMINATE what=player/deck verb=music_play args=video_id:dQw4w9WgXcQ',
        result: { playing: 'dQw4w9WgXcQ', undo: { playing: null, paused: false } },
      },
    }],
  };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
    if (url === '/api/tools/undo') {
      state = { ...state, deck: { ...state.deck, playing: null, paused: false }, undoneReceiptIds: ['77'] };
    }
    return Response.json(state);
  };
  try {
    const panel = new ToolsPanel(document);
    await panel.load();
    assert.equal([...elements.keys()].some(id => id.startsWith('tools-deck') || id.startsWith('tools-player')), false, 'the deck is gone');
    assert.deepEqual(elements.get('tools-chips').children.map(chip => chip.children[0].textContent), ['This turn', 'Today']);
    assert.equal(elements.get('tools-attestation-digest').textContent, 'abcdef123456');
    assert.equal(elements.get('tools-attestation-protected').children.length, 3);

    const row = elements.get('tools-receipts').children[0];
    const head = row.children[0];
    const undoBtn = head.children.find(c => c.textContent === 'Undo');
    assert.ok(undoBtn, 'reversible receipt renders an Undo button');
    assert.equal(row.children[1].textContent, '“putting on a classic”');

    await undoBtn.listeners.click();
    assert.deepEqual(calls.at(-1), { url: '/api/tools/undo', body: { receiptId: 77 } });
    assert.equal(elements.get('tools-receipts').children[0].children[0].children.find(c => c.className?.includes('undo')).textContent, 'Undone');
  } finally {
    globalThis.fetch = original;
  }
});

test('the Mood Prism and Emotional Universe draw Steve\'s mood without changing it', async () => {
  const { MoodPrism } = await import('../public/js/mood-prism.js');
  const { MoodUniverse, moodName, peaksOf } = await import('../public/js/mood-universe.js');
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const doc = { getElementById: get, createElement: () => new Element() };
  const calm = { posture: 0.5, momentum: 0.5, confidence: 0.5 };
  const point = (state, extra = {}) => ({ id: 1, at: '2026-12-07T20:00:00Z', sleep: false, state, delta: { momentum: 0.3 }, heard: '', said: '', ...extra });
  const hyped = { ...calm, momentum: 0.8, confidence: 0.75 };
  const angry = { ...calm, posture: 0.75 };

  const prism = new MoodPrism(doc);
  assert.match(get('mood-prism').innerHTML, /prism-holo/);
  prism.update(hyped);
  assert.match(get('mood-prism')['aria-label'], /Momentum 0\.80/);

  assert.equal(moodName(hyped), 'on a roll');
  assert.equal(moodName(angry), 'all-in');
  assert.equal(moodName(calm), 'steady');
  const history = [point(calm), point(hyped, { heard: 'You did <it>!', said: 'We did it!' }), point(angry), point(calm, { sleep: true })];
  assert.deepEqual(peaksOf(history, 'momentum'), [1]);
  assert.deepEqual(peaksOf(history, 'posture'), [2]);

  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    calls.push(url);
    return { ok: true, text: async () => JSON.stringify({ ok: true, points: history }) };
  };
  try {
    const universe = new MoodUniverse(doc);
    await universe.open();
    assert.deepEqual(calls, ['/api/affect/history?limit=240']);
    const chart = () => get('mood-universe-chart').innerHTML;
    assert.match(chart(), /universe-band/, 'the river is the default view');
    assert.doesNotMatch(chart(), /spaghetti-line/, 'Rainbow Spaghetti stays hidden until asked for');
    assert.match(chart(), /slept/);
    assert.match(chart(), /universe-peak/);
    assert.equal(get('mood-universe-scrubber').value, '3', 'the scrubber starts at the latest point');

    get('mood-universe-spaghetti').listeners.click();
    assert.match(chart(), /spaghetti-line/);
    assert.equal(get('mood-universe-spaghetti')['aria-pressed'], 'true');
    assert.equal((chart().match(/spaghetti-line/g) || []).length, 3);
    const postureChip = get('mood-universe-chips').children.find(chip => chip.dataset.emotion === 'posture');
    postureChip.listeners.click();
    assert.equal((chart().match(/spaghetti-line/g) || []).length, 2, 'a chip hides its dimension');

    universe.setIndex(1);
    const readout = get('mood-universe-readout').innerHTML;
    assert.match(readout, /on a roll/);
    assert.match(readout, /You did &lt;it&gt;!/, 'conversation text is escaped');
    assert.match(readout, /We did it!/);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('tool cards show the search picture with its credit, the sources, and a replayable rickroll', () => {
  const doc = { createElement: () => new Element() };
  const walk = (node, out = []) => { out.push(node); for (const child of node.children || []) walk(child, out); return out; };
  const search = toolCard(doc, {
    decision: 'ACCEPT', nomination: 'NOMINATE what=web verb=web_search args=query:capybara facts;image:capybara',
    fetched: { source: 'web', query: 'capybara facts', summary: '- They love hot springs.', imageWanted: 'capybara',
      links: [{ url: 'https://www.example.org/capy', title: 'Capy facts' }, { url: 'javascript:alert(1)', title: 'nope' }],
      image: { thumb: 'https://upload.wikimedia.org/capy.jpg', title: 'Capybara', author: 'Jo', license: 'CC BY 2.0', page: 'https://commons.wikimedia.org/wiki/File:Capy.jpg' } },
  });
  const nodes = walk(search);
  assert.equal(search.dataset.kind, 'search');
  assert.ok(nodes.some(n => n.textContent === 'Looked up “capybara facts”'));
  const img = nodes.find(n => n.src);
  assert.equal(img.src, 'https://upload.wikimedia.org/capy.jpg');
  assert.equal(img.referrerpolicy, 'no-referrer');
  assert.ok(nodes.some(n => n.textContent === 'Capybara · Jo · CC BY 2.0 · Wikimedia Commons'), 'the licence credit shows');
  const sources = nodes.filter(n => n.className === 'tool-card-source');
  assert.deepEqual(sources.map(n => n.textContent), ['example.org'], 'only web links become source chips');
  assert.equal(sources[0].rel, 'noopener noreferrer');

  const foreign = walk(toolCard(doc, { decision: 'ACCEPT', nomination: 'NOMINATE what=web verb=web_search args=query:x',
    fetched: { source: 'web', query: 'x', summary: '', links: [], image: { thumb: 'https://evil.example/x.jpg', title: 't', author: 'a', license: 'l' } } }));
  assert.equal(foreign.some(n => n.src), false, 'a picture from anywhere but Wikimedia is never shown');

  const replays = [];
  const roll = toolCard(doc, { decision: 'ACCEPT', nomination: 'NOMINATE what=prank verb=rickroll args=', receipt: { result: { video_id: 'dQw4w9WgXcQ' } } },
    { onReplay: from => replays.push(from) });
  const replay = walk(roll).find(n => n.textContent === 'Replay 🎵');
  replay.listeners.click();
  assert.equal(replays.length, 1);

  const refused = walk(toolCard(doc, { decision: 'DENY', nomination: 'NOMINATE what=prank verb=rickroll args=',
    feedback: { reason: 'already used 20 min ago', hint: 'too soon' } }));
  assert.ok(refused.some(n => n.textContent === 'Tried to rickroll you'));
  assert.ok(refused.some(n => n.textContent === 'already used 20 min ago — too soon'));
});

test('the rickroll pops up once for a fresh prank, never for old ones or twice', () => {
  const body = new Element();
  const doc = { body, createElement: () => new Element() };
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  let now = 5000;
  const player = new RickrollPlayer(doc, { storage, now: () => now });
  const roll = (id, ts) => ({ id, decision: 'ACCEPT', nomination: 'NOMINATE what=prank verb=rickroll args=', receipt: { ts } });

  assert.equal(player.check([roll(1, 1000)]), false, 'an old rickroll from before this page loaded stays quiet');
  assert.equal(player.check([roll(2, 4990)]), true);
  const pop = body.children.at(-1);
  assert.equal(pop.className, 'rickroll-pop');
  assert.equal(pop.children[1].src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&playsinline=1');
  assert.equal(pop.children[2].href, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'a plain link backs up a blocked embed');
  assert.equal(player.check([roll(2, 4990)]), false, 'the same prank never plays twice');
  assert.deepEqual(JSON.parse(store.get('steve.rickrolled')), ['1', '2']);
  const reloaded = new RickrollPlayer(doc, { storage, now: () => now });
  assert.equal(reloaded.check([roll(2, 4990)]), false, 'a reload remembers what already played');
  assert.equal(player.check([{ ...roll(3, 4999), decision: 'DENY' }]), false, 'a refused rickroll plays nothing');
});

test('the NerdStats mood ribbon draws one glowing line per dimension, newest point dotted', () => {
  const mood = (momentum, number) => ({ number, affectAfter: { mood: 'on a roll', posture: .5, momentum, confidence: .6 } });
  const svg = moodRibbon([mood(.3, 1), mood(.6, 2), mood(.9, 3)]);
  assert.equal(svg.match(/class="ns-mood-line"/g).length, 3);
  assert.equal(svg.match(/class="ns-mood-dot"/g).length, 3);
  assert.match(svg, /Turn #3 · On a roll · Posture 0\.50, Momentum 0\.90/);
  assert.equal(moodRibbon([mood(.5, 1)]).match(/class="ns-mood-line"/g).length, 3, 'a single turn still draws');
});

test('a memory with no reaction tags shows the feelings its mood stamp lifted', () => {
  assert.deepEqual(memoryFeelings({ reactions: ['assured.plan_worked'], affect_json: '{"posture":0.9}' }), { feelings: ['assured.plan_worked'], fromMood: false });
  const seeded = { reactions: [], affect_json: JSON.stringify({ posture: 0.45, momentum: 0.15, confidence: 0.3 }) };
  assert.deepEqual(memoryFeelings(seeded), { feelings: ['slipping', 'doubting'], fromMood: true });
  const resting = { reactions: [], affect_json: JSON.stringify({ posture: 0.5, momentum: 0.5, confidence: 0.5 }) };
  assert.deepEqual(memoryFeelings(resting).feelings, [], 'a resting mood stays untagged');
  assert.deepEqual(memoryFeelings({ reactions: [], affect_json: 'not json' }).feelings, []);
});

test('cockpit charm: his mood tints the art, the token cat gets sleepy, new memories are spotted, Steve peeks into an empty chat', () => {
  const happy = moodTint({ posture: 0.5, momentum: 0.5, confidence: 0.95 });
  assert.equal(happy.feeling, 'assured');
  assert.deepEqual(happy.rgb, [0xff, 0xd1, 0x66], 'a clear lean shows in its own colour');
  assert.ok(happy.strength > moodTint({ posture: 0.5, momentum: 0.5, confidence: 0.65 }).strength, 'a stronger lean tints more');
  const torn = moodTint({ posture: 0.5, momentum: 0.8, confidence: 0.8 });
  assert.notDeepEqual(torn.rgb, happy.rgb, 'two leans tied for first blend');
  assert.equal(moodTint({}), null, 'no mood leaves the art alone');
  assert.equal(moodTint({ posture: 0.5, momentum: 0.5, confidence: 0.5 }), null, 'a resting mind leaves the art alone');
  const props = {};
  applyMoodTint({ style: { setProperty: (key, value) => { props[key] = value; } }, dataset: {} }, { posture: 0.1, momentum: 0.5, confidence: 0.5 });
  assert.match(props['--mood-tint'], /^rgb\(114 181 255 \/ /);

  assert.equal(pressureCatState(20, false), 'awake');
  assert.equal(pressureCatState(70, false), 'drowsy');
  assert.equal(pressureCatState(90, false), 'asleep');
  assert.equal(pressureCatState(10, true), 'asleep', 'a bedtime recommendation always puts him to sleep');

  assert.deepEqual(newIds(null, [1, 2]), [], 'the first look at proposals flies nothing');
  assert.deepEqual(newIds(new Set([1, 2]), [1, 2, 3]), [3]);

  const made = [];
  const doc = { createElement: tag => { const el = { tag, children: [], classList: { add() {}, remove() {} }, append(...kids) { this.children.push(...kids); } }; made.push(el); return el; } };
  let tick = null;
  const empty = chatMascot(doc, { timers: { setInterval: fn => { tick = fn; return 1; }, clearInterval() {} } });
  const line = empty.children.find(child => child.className === 'chat-mascot-line');
  assert.equal(line.textContent, MASCOT_LINES[0]);
  tick();
  assert.equal(line.textContent, MASCOT_LINES[1], 'the line rotates');
  assert.match(empty.children.find(child => child.className === 'chat-mascot-peek').innerHTML, /mascot-ear-left/);
});
