import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { readSseEvents } from '../public/js/sse.js';
import { SteveSidebar } from '../public/js/steve-sidebar.js';
import { toolCard } from '../public/js/tool-cards.js';
import { BehaviorControls, moodRibbon, movementStats, movePattern, peakOverlap } from '../public/js/behavior-controls.js';
import { TurnDrawer } from '../public/js/turn-drawer.js';
import { MOON_GAP, MemoryGraph, dreamFeeling, feelingThreads, linksOf, memoryFeelings, memoryLabel, moonTarget, seedPosition, spreadMoons, stepLayout } from '../public/js/memory-graph.js';
import { MemoryConversations, appendMemoryEvidence } from '../public/js/memory-conversations.js';
import { ConsolidationPanel, stepResult } from '../public/js/consolidation-panel.js';
import { IdentityPanel } from '../public/js/identity-panel.js';
import { feelingOf, SPARKLE_LEVELS, sparkleLevel } from '../public/js/sparkle.js';
import { feelingLabel } from '../public/js/feelings.js';
import { applyMoodTint, chatMascot, MASCOT_LINES, moodTint, newIds, PRESSURE_CAT_TITLES, pressureCatState } from '../public/js/cockpit-charm.js';
import { describeSnapshot, snapshotCounts, snapshotTime, SnapshotsPanel } from '../public/js/memory-snapshots.js';
import { ToolsPanel } from '../public/js/tools-panel.js';
import { MagicTable, buildCombatMap, classifyPermanent, readContext, settingPills, stackTargets } from '../public/js/magic-table.js';
import { findOpenGameTable, plannerBoardPacket, readBoardReplay, tableReplayHref } from '../public/js/table-replay.js';
import { drawPodBoard } from '../public/js/pod-board.js';
import { podSample } from '../public/js/pod-sample.js';
import { renderBoard } from '../server/magic/decide.mjs';
import { LiveRecall } from '../public/js/live-recall.js';
import { DecisionFeedback } from '../public/js/decision-feedback.js';
import { renderChatMarkdown } from '../public/js/chat-markdown.js';
import { KnowledgeControls } from '../public/js/knowledge-controls.js';
import { SteveDock } from '../public/js/steve-dock.js';
import { MindView } from '../public/js/mind-view.js';
import { MagicStats } from '../public/js/magic-stats.js';
import { TrackRecords } from '../public/js/track-records.js';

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
  prepend(...elements) { this.children.unshift(...elements); }
  insertBefore(element, ref) {
    const i = this.children.indexOf(ref);
    if (i === -1) this.children.push(element);
    else this.children.splice(i, 0, element);
    return element;
  }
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

test('Live Recall separates planning from decisions and keeps a selected prompt available', () => {
  const list = new Element();
  const picker = new Element();
  const recall = new LiveRecall({ createElement: () => new Element() }, list, picker);
  const planning = { n: 1, kind: 'planning', at_decision: 1, turn: 1,
    memories: [{ id: 3, fact: 'Plan the next land drop.' }] };
  const decision = { n: 1, kind: 'decision', at_decision: 1, turn: 1, message: 'Choose a land',
    algorithm: 'situated', state_revision: 7,
    filtered_out: [{ id: 12, category: 'mulligan', reason: 'mulligan_only' }],
    memories: [{ id: 9, fact: 'Lead with Forest.', scope: 'precon:elves',
      origins: { quotes: [{ turn: 12, text: 'We need green mana on turn one.' }] } }],
    selected: [{ id: 9, score: 0.82, matchedWords: ['forest'],
      situatedFactors: {
        semantic: { raw: 0.7, weighted: 0.14 },
        card: { raw: 1, weighted: 0.25 },
        decision: { raw: 0.75, weighted: 0.113 },
        objective: { raw: 0.5, weighted: 0.075 },
        confidence: { raw: 0.9, weighted: 0.09 },
        provenance: { raw: 1, weighted: 0.1 },
        trackRecord: { raw: 0.5, weighted: 0.025 },
      } }] };
  const knowledge = { n: 1, kind: 'decision', at_decision: 1,
    nodes: [{ id: 4, title: 'Mana development', principle: 'Make early land drops.' }] };
  const text = node => [node.textContent, ...node.children.map(text)].join(' ');
  recall.update('game1', [planning, decision], [knowledge]);
  assert.deepEqual(picker.children.map(option => option.value), ['', 'decision:1', 'planning:1']);
  assert.match(text(list), /Decision #1.*Deck memory.*Lead with Forest.*Card 1 → \+0\.25.*forest.*Turn #12.*green mana.*Algorithm situated.*State revision 7.*mulligan_only.*Shared Magic knowledge.*Mana development/);
  assert.doesNotMatch(text(list), /Plan the next land drop/);
  picker.value = 'planning:1';
  picker.listeners.change();
  const panel = list.children[0];
  recall.update('game1', [{ ...decision, n: 2, at_decision: 2 }], []);
  assert.equal(list.children[0], panel);
  assert.match(text(list), /Planning #1 before decision #1.*Plan the next land drop/);
  recall.update('game2', [], []);
  assert.equal(picker.value, '');
  assert.doesNotMatch(text(list), /Plan the next land drop/);
});

test('renderChatMarkdown turns LaTeX arrows and JSON-mangled carriage returns into Unicode arrows without breaking bold', () => {
  const doc = {
    createElement: tag => Object.assign(new Element(), { tag }),
    createTextNode: text => Object.assign(new Element(), { tag: '#text', textContent: text }),
  };
  const node = renderChatMarkdown(doc, '**In short: Ramp $\rightarrow$ Draw $\\rightarrow$ Build $\right' + 'arrow$ Overwhelm.**');
  const strong = node.children[0]?.children[0];
  assert.equal(strong?.tag, 'strong');
  const text = n => (n.textContent ?? '') + (n.children ?? []).map(text).join('');
  assert.equal(text(node), 'In short: Ramp → Draw → Build → Overwhelm.');
});

test('DecisionFeedback targets the current proposal in the decision window before falling back to completed moves', () => {
  const root = Object.assign(new Element(), { tag: 'div' });
  const doc = {
    createElement: tag => Object.assign(new Element(), { tag, setAttribute() {} }),
  };
  const fb = new DecisionFeedback(doc, root, { load: async () => null, save: async () => {} });
  fb.update(
    'game1',
    [{ n: 215, turn: 13, message: 'Old decision', move: 'no', decided_by: 'steve' }],
    { n: 216, attempt: 1, describe: 'Activate Timberwatch Elf', why: 'Pump Lathril.' },
    { turn: 13, message: 'Play instants and activated abilities' },
  );
  assert.equal(fb.latest.decision.n, 216);
  assert.equal(fb.latest.decision.isCurrentProposal, true);
  assert.match(fb.status.textContent, /Proposed decision #216/);
  fb.update('game1', [{ n: 216, turn: 13, message: 'Play instants and activated abilities', move: 'p112', decided_by: 'steve' }], null, null);
  assert.equal(fb.latest.decision.n, 216);
  assert.equal(fb.latest.decision.isCurrentProposal, undefined);
  assert.match(fb.status.textContent, /Latest completed move/);
});

test('MagicTable Coach & Score screen hosts proposal, decision, and chat in two columns and hides the side dock', () => {
  const els = new Map();
  const make = id => {
    const el = Object.assign(new Element(), { id, setAttribute() {} });
    els.set(id, el);
    return el;
  };
  for (const id of [
    'table-panel', 'table-screen-game', 'table-screen-mind', 'table-screen-coach',
    'table-screen-setup', 'table-screen-memory', 'table-coach-left', 'table-coach-right',
    'table-decision', 'table-proposal', 'table-chat-log', 'table-chat-form', 'table-chat-hint',
    'steve-dock', 'table-screen-btn-game', 'table-screen-btn-coach',
    'table-pause', 'table-step', 'table-resume', 'table-stop', 'table-review', 'table-approve', 'table-override',
  ]) make(id);
  const dockChatCard = make('dock-chat-card');
  dockChatCard.append(els.get('table-decision'), els.get('table-proposal'), els.get('table-chat-log'), els.get('table-chat-form'), els.get('table-chat-hint'));
  const doc = {
    getElementById: id => els.get(id) ?? null,
    querySelector: sel => (sel === '.dock-pane--table .table-chat' ? dockChatCard : null),
    createElement: tag => Object.assign(new Element(), { tag, setAttribute() {} }),
  };
  const plannerModes = [];
  const table = new MagicTable(doc, { onPlannerDock: available => plannerModes.push(available) });
  table.setScreen('coach');
  assert.equal(els.get('table-screen-coach').hidden, false);
  assert.equal(els.get('steve-dock').hidden, true);
  assert.equal(els.get('table-coach-left').children[0], els.get('table-proposal'));
  assert.equal(els.get('table-coach-left').children[1], els.get('table-decision'));
  assert.equal(els.get('table-coach-right').children[0], els.get('table-chat-log'));
  assert.equal(els.get('table-coach-right').children[1], els.get('table-chat-form'));

  table.setScreen('game');
  assert.equal(els.get('table-screen-coach').hidden, true);
  assert.equal(els.get('steve-dock').hidden, true, 'Game Table hides the side dock for full-width board');
  assert.equal(dockChatCard.children[0], els.get('table-decision'));
  assert.equal(dockChatCard.children[1], els.get('table-proposal'));

  table.setScreen('mind');
  assert.equal(els.get('steve-dock').hidden, false);

  // Another page is showing while the Table sits on Game: the dock (chat for every page) stays.
  table.setScreen('game');
  els.get('table-panel').hidden = true;
  table.syncCoachHost();
  assert.equal(els.get('steve-dock').hidden, false, 'leaving the Table brings the dock back');
  els.get('table-panel').hidden = false;
  table.syncCoachHost();
  assert.equal(els.get('steve-dock').hidden, true, 'and the Game Table puts it away again');
  table.table = { active: true, game: { id: 'live' } };
  table.syncTableDock();
  assert.equal(els.get('steve-dock').hidden, false, 'an active Game Table can dock the Planner');
  assert.equal(plannerModes.at(-1), true);
  table.table.active = false;
  table.syncTableDock();
  assert.equal(plannerModes.at(-1), true, 'the finished board can keep the final plan beside it');
  table.setScreen('coach');
  assert.equal(plannerModes.at(-1), false);
  table.table = { podPreview: 'attack', game: { id: 'sample' } };
  table.setScreen('game');
  assert.equal(plannerModes.at(-1), true, 'the sample can also dock the Planner');
  table.boardReplay = {};
  table.syncTableDock();
  assert.equal(plannerModes.at(-1), false, 'archived board replay retains its full-width layout');
});

test('Mind & Scoring renders Commander endings with evidence and the associated decision', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.ledger = new Element();
  table.ledgerBody = new Element();
  const ending = { status: 'completed', verification: 'confirmed', decision: 8, why: 'The cast was recorded.',
    evidence: [{ source: 'engine_history', line: 'Steve cast Elvish Mystic' }] };
  table.drawLedger({ commander: true, entries: [
    { id: 'goal1', type: 'goal', status: 'active', versions: [{ v: 1, text: 'Win the current game' }] },
    { id: 'task1', parent: 'goal1', type: 'task', status: 'completed', versions: [{ v: 1, text: 'Cast Mystic' }], ending },
  ] });
  const text = node => typeof node === 'string' ? node : [node.textContent, ...node.children.map(text)].join(' ');
  assert.match(text(table.ledgerBody), /Completed · confirmed · decision #8.*Steve cast Elvish Mystic/);
});

test('the Table assigns multiple blockers to a named attacker and moves a blocker between assignments', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  const p = {
    choices: [{ id: 'p5', name: 'Elvish Mystic', choice_type: 'blocker' }, { id: 'p6', name: 'Lys Alana Scarblade', choice_type: 'blocker' }],
    incoming_attackers: [{ id: 'p1', name: 'Abomination of Llanowar', rules: ['Menace'] }, { id: 'p2', name: 'Rhys the Exiled' }],
  };
  table.table = { pending: p };
  table.picked = new Set();
  const controls = table.drawBlockChoices(p, p.choices, {});
  const [abomination, rhys] = controls.children;
  assert.match(abomination.children[0].textContent, /Abomination of Llanowar.*Menace/);
  assert.equal(abomination.children[1].children[1].textContent, 'Elvish Mystic');
  abomination.children[1].children[0].listeners.change();
  assert.equal(table.pickReply(), null);
  abomination.children[2].children[0].listeners.change();
  assert.deepEqual(table.pickReply(), { blockers: 'p5:p1,p6:p1' });
  rhys.children[1].children[0].listeners.change();
  assert.deepEqual([...table.picked], ['p6:p1', 'p5:p2']);
  assert.equal(table.pickReply(), null);
});

test('the stack slides into a left rail while it holds anything, with ability, owner and target', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.middle = new Element();
  table.stackRail = new Element();
  table.tableGame = new Element();
  table.picked = new Set();
  const ability = 'Tap four untapped creatures you control: Destroy target artifact or enchantment.';
  table.drawMiddle({ stack: [{
    name: 'Nullmage Shepherd', source_card: 'Nullmage Shepherd', ability_text: ability, rules: [ability],
    owner: 'Mage', targets: [{ name: 'Prowess of the Fair' }],
  }, {
    name: 'Putrefy', rules: ['Destroy target artifact or creature.'],
  }] });
  assert.equal(table.tableGame.dataset.stack, 'open');
  assert.equal(table.stackRail['aria-hidden'], 'false');
  assert.equal(table.middle.children.length, 0, 'nothing pops up in the middle strip');
  assert.equal(table.stackRail.children[0].textContent, '⚡ Stack · 2 pending');
  const entries = table.stackRail.children[1].children;
  const [trigger, spell] = entries.map(item => item.children[0]);
  assert.equal(trigger.title, `Nullmage Shepherd\nAbility: ${ability}\nOwner: Mage\nTargets: Prowess of the Fair`);
  assert.equal(spell.title, 'Putrefy\nDestroy target artifact or creature.');
  assert.equal(entries[0].children[1].children[0].textContent, '✦ Next to resolve');
  assert.equal(entries[1].children[1].children[0].textContent, '2 · Then');
  const targetBox = entries[0].children[1].children.at(-1);
  assert.equal(targetBox.children[0].textContent, '🎯 Prowess of the Fair', 'with no board drawn, a target shows as a pill');
  assert.equal(entries[1].children[1].children.at(-1).children[0].textContent, 'No target');

  table.drawMiddle({ stack: [] });
  assert.equal(table.tableGame.dataset.stack, 'closed', 'an empty stack slides the rail away');
  assert.equal(table.stackRail['aria-hidden'], 'true');
  assert.equal(table.stackRail.children.length, 2, 'the old entries stay while the rail slides out');
  table.drawMiddle(null);
  assert.equal(table.tableGame.dataset.stack, 'closed');

  table.boardReplay = { game: 'g', n: 1 };
  table.drawMiddle({ board: [] });
  assert.equal(table.tableGame.dataset.stack, 'open', 'a recording without a stack says so in the rail');
  assert.equal(table.stackRail.children[1].textContent, 'Stack unavailable in this recording');
});

test('stack targets: cards by id, players by name, and hands under attack', () => {
  const board = [
    { name: 'Steve', is_you: true, battlefield: [{ id: 'p7', name: 'Tarmogoyf' }], hand: [{ id: 'p9', name: 'Fatal Push' }] },
    { name: 'Mage', battlefield: [{ id: 'p30', name: 'Skateboard' }] },
  ];
  const stack = [
    { name: 'Thoughtseize', owner: 'Steve', rules: ['Target player reveals their hand. You choose a nonland card from it. That player discards that card. You lose 2 life.'],
      targets: [{ name: 'Mage', id: 'p1' }] },
    { name: 'Lightning Bolt', owner: 'Mage', rules: ['Lightning Bolt deals 3 damage to any target.'],
      targets: [{ name: 'Tarmogoyf (4/5) (yours)', id: 'p7' }, { name: 'Tarmogoyf (4/5) (yours)', id: 'p7' }] },
    { name: 'Fireblast', owner: 'Mage', rules: ['Fireblast deals 4 damage to any target.'], targets: [{ name: 'Steve (you)', id: 'p2' }] },
    { name: 'Raven\'s Crime', owner: 'Mage', rules: ['Each opponent discards a card.'], targets: [] },
  ];
  const t = stackTargets(stack, board);
  assert.deepEqual(t.cards.get('p7'), [{ index: 1, source: 'Lightning Bolt' }], 'a target listed twice by one item counts once');
  assert.deepEqual(t.players.get('Mage'), [{ index: 0, source: 'Thoughtseize' }]);
  assert.deepEqual(t.players.get('Steve'), [{ index: 2, source: 'Fireblast' }], '"Steve (you)" is Steve');
  assert.deepEqual(t.hands.get('Mage'), [{ index: 0, source: 'Thoughtseize' }], 'Thoughtseize attacks the hand');
  assert.deepEqual(t.hands.get('Steve'), [{ index: 3, source: 'Raven\'s Crime' }], 'each opponent of its owner');
  assert.equal(t.hands.has('Mage') && t.hands.get('Mage').some(e => e.index === 3), false, 'not its owner');
  assert.equal(t.cards.has('p30'), false);

  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.targets = t;
  const chips = table.targetChips(stack[1]);
  assert.equal(chips.children.length, 1);
  assert.equal(chips.children[0].children[1].textContent, 'Tarmogoyf', 'a card target is an art chip with its board name');
  assert.equal(table.targetChips(stack[0]).children[0].textContent, '🎯 Mage');

  const lit = [];
  const node = { classList: { toggle: (cls, on) => lit.push([cls, on]) } };
  table.gameEl = { querySelectorAll: selector => (selector === '[data-target-of~="s1"]' ? [node] : []) };
  table.lightTargets(1, true);
  table.lightTargets(1, false);
  assert.deepEqual(lit, [['is-hot', true], ['is-hot', false]], 'hovering a stack item brightens its targets');
});

test('Steve reads each exiled card with its id and rules, and casts from exile are choices on the board', () => {
  const cauldronFood = { id: 'p88', name: 'Zabaz, the Glimmerwasp', rules: ['Modular 1', '{R}: Destroy target artifact you control.'] };
  const text = renderBoard([{ name: 'Steve', is_you: true, battlefield: [] }, { name: 'Mage', battlefield: [], exile: [cauldronFood] }]);
  assert.match(text, /^ Exile \(1\):$/mu);
  assert.match(text, /^  p88 Zabaz, the Glimmerwasp(?: \{1\})? — Modular 1 \/ \{R\}: Destroy target artifact you control\.$/mu);
  assert.doesNotMatch(text, /Exile: /u, 'no bare list of names');

  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.table = { pending: { choices: [{ id: 'p61', name: 'Return Upon the Tide' }] }, proposal: { choice: 'x' } };
  table.picked = new Set();
  table.choiceIds = () => new Set(['p61']);
  const root = new Element();
  table.drawSide(root, { name: 'Steve', life: 20, library_size: 40, exile: [{ id: 'p61', name: 'Foretell: Return Upon the Tide' }], hand: [] }, true, null);
  const field = root.children.find(n => n.className === 'table-row table-battlefield');
  const card = field.children.find(n => n.className.includes('table-type-group--exile')).children[1].children[0];
  assert.ok(card.className.includes('is-choice'), 'a card offered from exile is pickable');
});

test('the turn banner uses the observed phase and priority, with an honest legacy fallback', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.turnBanner = new Element();
  const pending = { context: 'T4 Precombat Main (Steve) YOUR_MAIN' };
  assert.deepEqual(readContext(pending.context), { turn: 4, phase: 'Precombat Main', player: 'Steve' });
  assert.deepEqual(readContext('T3 Declare Blockers'), { turn: 3, phase: 'Declare Blockers', player: '' });
  table.drawTurn({ active: true, pending, seat_state: { turn: 5, active_player: 'Mage', phase: 'Combat', step: 'Declare Blockers', priority_player: 'Steve' } });
  assert.deepEqual(table.turnBanner.children.map(n => n.children.map(c => c.textContent)),
    [['Turn 5', 'Mage’s turn'], ['Phase / step', 'Combat · Declare Blockers'], ['Priority', 'Steve']]);
  table.drawTurn({ active: true, pending });
  assert.equal(table.turnBanner.children[0].children[1].textContent, 'Steve’s turn');
  assert.equal(table.turnBanner.children[2].children[1].textContent, 'Not reported', 'a decision request is not proof of priority');
});

test('combat arrows connect the recorded cards and clear without a combat panel', () => {
  const table = new MagicTable({
    getElementById: () => null, createElement: () => new Element(), createElementNS: () => new Element(),
  });
  table.middle = new Element();
  const paths = new Element();
  const rect = (left, top, width, height) => ({ left, top, width, height, bottom: top + height });
  const anchor = (key, id, x, y) => ({ dataset: { [key]: id }, getBoundingClientRect: () => rect(x, y, 40, 30) });
  const cards = [
    anchor('permanentId', 'a1', 100, 100), anchor('permanentId', 'a3', 200, 200),
    anchor('permanentId', 'b1', 160, 200), anchor('permanentId', 'b2', 250, 200),
  ];
  table.combatOverlay = new Element();
  Object.assign(table.combatOverlay, {
    querySelector: () => paths, getBoundingClientRect: () => rect(10, 30, 400, 260),
    parentElement: { querySelectorAll: selector => selector === '[data-permanent-id]'
      ? cards : [anchor('defender', 'Wrenn and Six', 200, 100)] },
  });
  const combat = [
    { attackers: [{ id: 'a1', name: 'Attacker' }],
      blockers: [{ id: 'b1', name: 'Elf' }, { id: 'b2', name: 'Elf' }], defending: 'Steve', blocked: true },
    { attackers: [{ id: 'a2', name: 'Second attacker' }], blocked: true, defending: 'Mage' },
    { attackers: [{ id: 'a3', name: 'Third attacker' }], blocked: false, defending: 'Wrenn and Six' },
    { attackers: [{ id: 'a4', name: 'Fourth attacker' }], blocked: false, defending: 'Mage' },
  ];
  const map = buildCombatMap({ combat });
  assert.equal(map.byId.get('a2').blocked, true);
  assert.equal(map.byName.has('Elf'), false, 'a same-name permanent outside the group must stay out of combat');
  assert.deepEqual(map.arrows, [
    { kind: 'block', from: 'b1', to: 'a1' }, { kind: 'block', from: 'b2', to: 'a1' },
    { kind: 'attack', from: 'a3', defender: 'Wrenn and Six' }, { kind: 'attack', from: 'a4', defender: 'Mage' },
  ]);
  table.combatArrows = map.arrows;
  table.drawCombatArrows();
  assert.deepEqual(paths.children.map(path => path['marker-end']), [
    'url(#table-block-tip)', 'url(#table-block-tip)', 'url(#table-attack-tip)',
  ]);
  assert.equal(paths.children[0].d, 'M 170 170 C 170 137, 110 137, 110 104');
  assert.notEqual(paths.children[0].d, paths.children[1].d);
  table.drawMiddle({ stack: [], combat });
  assert.equal(table.middle.children.length, 0, 'the middle strip stays empty; the stack has its own rail');
  table.combatArrows = buildCombatMap({ combat: [], incoming_attackers: combat[0].attackers }).arrows;
  table.drawCombatArrows();
  assert.equal(paths.children.length, 0, 'empty observed combat clears the overlay');
  const legacy = buildCombatMap({ incoming_attackers: combat[0].attackers });
  assert.equal(legacy.byId.get('a1').blockersUnreported, true);
  assert.deepEqual(legacy.arrows, []);
});

test('the Game Table draws the pinned Planner position and ignores stale fetches and live boards', async () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  const game = '2026-12-17_20-12-45_knowledge';
  const ref = n => readBoardReplay(new URL(tableReplayHref(game, n), 'http://localhost').search);
  assert.deepEqual(ref(42), { game, n: 42 });
  assert.equal(readBoardReplay('?replay=wrong:42'), null);
  table.root = new Element();
  for (const key of ['replayBanner', 'replayMessage', 'replayPlannerLink', 'status', 'emptyEl', 'gameEl']) table[key] = new Element();
  table.setScreen = () => {};
  const drawn = [];
  table.drawBoard = view => drawn.push(view);
  let resolveFirst;
  const early = { board: [{ name: 'Mage', life: 18 }], stack: [{ name: 'Fatal Push' }], combat: [], observation: 'O139' };
  const later = { board: [{ name: 'Mage', life: 8 }], stack: [], combat: [], observation: 'O389' };
  table.api = async url => {
    const n = Number(new URL(url, 'http://localhost').searchParams.get('n'));
    if (n === 42) return new Promise(resolve => { resolveFirst = resolve; });
    return { ok: true, frame: { n, before: n === 115 ? later : { board: null } } };
  };
  const first = table.openBoardReplay(ref(42));
  await table.openBoardReplay(ref(115));
  resolveFirst({ ok: true, frame: { n: 42, before: early } });
  await first;
  const live = { game: { id: 'live' }, seat_board: [{ name: 'Mage', life: 20 }] };
  table.render(live);
  assert.deepEqual(drawn.map(view => view.seat_board), [later.board]);
  assert.equal(drawn[0].seat_state, later);
  assert.match(table.replayMessage.textContent, /O389/);
  assert.match((await table.post('stop')).error, /Return to the live game/);
  await table.openBoardReplay(ref(116));
  assert.equal(table.gameEl.hidden, true);
  assert.match(table.replayMessage.textContent, /Board unavailable/);
  let restored;
  table.render = view => { restored = view; };
  table.leaveBoardReplay();
  assert.equal(restored, live);
  assert.equal(table.replayBanner.hidden, true);
});

test('Planner sends its existing frame only to a targeted idle Game Table', async () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  const messages = [];
  table.channel = { postMessage: message => messages.push(message) };
  table.root = new Element();
  table.screen = 'mind';
  table.table = { active: false };
  table.plannerTableId = 'game-table';
  table.plannerFocusedAt = 10;
  table.renderBoardReplay = () => {};
  table.api = () => assert.fail('A Planner push should reuse the snapshot already loaded');
  const find = { type: 'planner-board-find', request: 'probe' };
  table.receivePlannerBoard(find);
  assert.deepEqual(messages, []);
  table.screen = 'game';
  table.receivePlannerBoard(find);
  assert.deepEqual(messages.pop(), { type: 'planner-board-offer', request: 'probe', target: 'game-table', focusedAt: 10 });

  const before = { board: [{ name: 'Mage', life: 18 }], stack: [{ name: 'Fatal Push' }] };
  const packet = plannerBoardPacket('2026-12-17_20-12-45_knowledge', { n: 42, before, execution: [{}] });
  const push = { type: 'planner-board', target: 'game-table', request: 'probe', ...packet };
  table.receivePlannerBoard(push);
  assert.equal(table.boardReplay, undefined, 'a following update requires an explicit initial send');
  table.receivePlannerBoard({ ...push, activate: true, target: 'another-table' });
  assert.equal(table.boardReplay, undefined);
  table.receivePlannerBoard({ ...push, activate: true });
  assert.equal(table.boardReplay.frame.before, before);
  assert.equal(table.boardReplay.frame.execution, undefined);
  assert.equal(messages.pop().type, 'planner-board-ack');
  table.receivePlannerBoard({ ...push, frame: { n: 43, before } });
  assert.equal(table.boardReplay.n, 43);
  table.replayLiveTable = { active: true };
  table.receivePlannerBoard({ ...push, activate: true });
  assert.equal(table.boardReplay.n, 43, 'a live game does not accept a replay push');

  const channel = new EventTarget();
  channel.postMessage = ({ request }) => {
    for (const [target, focusedAt] of [['older', 1], ['current', 10]]) {
      channel.dispatchEvent(new MessageEvent('message', { data: { type: 'planner-board-offer', request, target, focusedAt } }));
    }
  };
  assert.equal(await findOpenGameTable(channel, 'probe', 1), 'current');
});

test('history exposes Prompt & Raw and Talk it through without 0-4 rating buttons, and a late save cannot contaminate the next game scores', async () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.historyList = new Element(); table.scores = {}; table.scoreGameId = 'new-game';
  const d = { n: 1, move: 'Cast an Elf', why: 'Develop mana', decided_by: 'steve' };
  table.table = { game: { id: 'new-game' }, decisions: [d] };
  const talked = [];
  table.openTalk = async (...args) => talked.push(args);
  table.drawHistory([d]);
  const btns = table.historyList.children[0].children.find(n => n.className === 'table-history-actions').children;
  assert.equal(btns.length, 2);
  assert.match(btns[0].textContent, /Prompt & Raw/);
  assert.match(btns[1].textContent, /Talk it through/);
  await btns[1].listeners.click();
  assert.deepEqual(talked, [['new-game', 1]]);
  table.api = async () => ({ ok: true, entry: { n: 1, score: 0 }, scores: { 1: { n: 1, score: 0 } } });
  await table.saveScore({ game: 'old-game', n: 1, score: 0 });
  assert.deepEqual(table.scores, {}, 'old game feedback stays out of the current game cache');
});

test('Commander Table shows public zone presence on the battlefield and only displays supplied counters', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.table = { pending: { choices: [] } };
  table.picked = new Set();
  const root = new Element();
  table.drawSide(root, { name: 'Mage', life: 40, library_size: 92, commanders: ['Lathril'], commander_tax: 0 }, false, 'Lathril');
  const field = root.children.find(node => node.className === 'table-row table-battlefield');
  const resourcesBand = root.children.find(node => node.className.includes('table-resources-band'));
  const cmdGroup = resourcesBand.children.find(node => node.className.includes('table-type-group--command'));
  const cmdrCard = cmdGroup.children[1].children[0];
  assert.ok(cmdrCard.className.includes('is-commander-zone'));
  assert.ok(cmdrCard.children.some(n => n.textContent === '👑 Cmdr'));
  assert.ok(!field.children.some(node => node.className.includes('table-type-group--command')), 'command zone stays anchored to resources, not battlefield');
  assert.ok(!field.children.some(node => node.className.includes('table-type-group--creature')), 'command zone card stays out of Creatures');
  table.drawSide(root, { name: 'Mage', life: 38, library_size: 90, battlefield: [{ name: 'Lathril', power: 2, toughness: 3 }] }, false, 'Lathril');
  const castField = root.children.find(node => node.className === 'table-row table-battlefield');
  const castResources = root.children.find(node => node.className.includes('table-resources-band'));
  const castCmdGroup = castResources.children.find(node => node.className.includes('table-type-group--command'));
  assert.ok(castCmdGroup.children[1].children[0].children[0].textContent.includes('Lathril · on battlefield'));
  const castCreatures = castField.children.find(node => node.className.includes('table-type-group--creature'));
  assert.ok(castCreatures.children[1].children[0].className.includes('is-commander-zone'), 'battlefield commander also gets commander badge');
  table.drawSide(root, { name: 'Steve', life: 40, library_size: 92, commanders: ['Lathril'], hand: [{ id: 'h1', name: 'Sol Ring' }] }, true, 'Lathril');
  const handBand = root.children.find(node => node.className.includes('table-hand-band'));
  assert.ok(handBand.children.some(node => node.className.includes('table-type-group--command')), 'Steve command zone is anchored to Hand');
  assert.ok(handBand.children.some(node => node.className === 'table-hand-group'));
  table.drawSide(root, { name: 'Mage', life: 20, library_size: 50 }, false);
  assert.equal(root.children.find(node => node.className === 'table-row table-battlefield').children.length, 0);
});

test('Table highlights combat attackers/blockers, card state flags, and exile/library drawers', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.table = { pending: { choices: [] } };
  table.picked = new Set();
  const combatMap = buildCombatMap({
    combat: [{ attackers: [{ id: 'a1', name: 'Llanowar Tribe' }], blockers: [{ id: 'b1', name: 'Timberwatch Elf' }], defending: 'Steve' }],
  });
  const root = new Element();
  table.drawSide(root, {
    name: 'Mage',
    life: 18,
    library_size: 79,
    exile: [{ name: 'Sol Ring' }],
    battlefield: [{
      id: 'a1', name: 'Llanowar Tribe', power: 5, toughness: 5, base_power: 3, base_toughness: 3,
      summoning_sick: true, counters: { '+1/+1': 2 }, attachments: [{ name: 'Skullclamp' }],
    }],
  }, false, null, combatMap);
  const head = root.children.find(n => n.className === 'table-side-head');
  assert.ok(!head.children.some(n => n.className === 'table-zone-drawer' && n.children[0].textContent === '✨ 1'), 'exile is a zone now, not a pill');
  assert.ok(head.children.some(n => n.className === 'table-zone-drawer' && n.children[0].textContent === '📚 79'));
  const field = root.children.find(n => n.className === 'table-row table-battlefield');
  const exile = field.children.find(n => n.className === 'table-type-group table-type-group--exile');
  assert.equal(exile.children[0].textContent, '✨ Exile (1)');
  assert.equal(exile.children[1].children[0].children[1].textContent, 'Sol Ring', 'exiled cards are drawn with art');
  const attackerCard = field.children[0].children[1].children[0];
  assert.ok(attackerCard.className.includes('is-attacker'));
  assert.ok(attackerCard.children.some(n => n.className === 'mtg-card-combat is-attacker' && n.textContent === '⚔ → Steve'));
  const flags = attackerCard.children.find(n => n.className === 'mtg-card-flags');
  assert.equal(flags.textContent, '💤 · +1/+1 ×2 · 🔗1 · +2/+2');

  const myRoot = new Element();
  table.drawSide(myRoot, {
    name: 'Steve', life: 38, library_size: 76,
    battlefield: [{ id: 'b1', name: 'Timberwatch Elf', power: 1, toughness: 2 }],
  }, true, null, combatMap);
  const myField = myRoot.children.find(n => n.className === 'table-row table-battlefield');
  const blockerCard = myField.children[0].children[1].children[0];
  assert.ok(blockerCard.className.includes('is-blocker'));
  assert.ok(blockerCard.children.some(n => n.className === 'mtg-card-combat is-blocker' && n.textContent === '🛡 Llanowar Tribe'));
});

test('Table groups a cross-controller Aura with its exact host and preserves both card IDs', () => {
  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.table = { proposal: {}, pending: { choices: [{ id: 'p3' }, { id: 'p4' }, { id: 'p5' }] } };
  table.picked = new Set();
  const battlefield = [
    { id: 'p2', name: 'Elf Token', power: 1, toughness: 1 },
    { id: 'p3', name: 'Elf Token', power: 1, toughness: 1, attachments: [{ id: 'p4', name: 'Vow of Flight' }] },
    { id: 'p6', name: 'Elf Token', power: 1, toughness: 1 },
  ];
  const aura = { id: 'p4', name: 'Vow of Flight', card_types: ['Enchantment'], rules: ['Enchant creature'] };
  const unattached = { id: 'p5', name: 'Rancor', type: 'Enchantment — Aura', attached_to_id: 'p99' };
  const steve = { name: 'Steve', is_you: true, life: 20, battlefield };
  const mage = { name: 'Mage', life: 20, battlefield: [aura, unattached] };
  const auras = table.groupAuras([steve, mage]);
  const ours = new Element();
  const theirs = new Element();
  table.drawSide(ours, steve, true, null, null, auras);
  table.drawSide(theirs, mage, false, null, null, auras);
  const field = root => root.children.find(node => node.className === 'table-row table-battlefield');
  const [otherElves, group] = field(ours).children[0].children[1].children;
  assert.match(otherElves.className, /is-stacked/);
  assert.equal(group.className, 'table-aura-group');
  assert.equal(group.children[0].dataset.permanentId, 'p3');
  const auraCard = group.children[1].children[0];
  assert.equal(auraCard.dataset.permanentId, 'p4');
  assert.match(auraCard.className, /is-choice/);
  assert.match(auraCard.title, /Controlled by Mage/);
  assert.deepEqual(field(theirs).children[0].children[1].children.map(node => node.dataset.permanentId), ['p5']);

  const moved = { ...aura, attached_to_id: 'p2' };
  assert.equal(table.groupAuras([steve, { ...mage, battlefield: [moved] }]).hosts.get('p4'), 'p2');
});

test('pod samples show three fixed opponent seats, focus in place and keep the stack order visible', async () => {
  const recorded = podSample();
  const crowded = podSample('pod-crowded');
  assert.deepEqual(recorded.seat_board.map(seat => seat.name), ['GolgariMage', 'DemonMage', 'JundMage', 'Steve']);
  assert.equal(recorded.seat_state.combat[0].defending, 'DemonMage');
  assert.equal(recorded.seat_state.stack[0].source_id, 'p8');
  assert.ok(crowded.seat_board.every(seat => seat.battlefield.length >= 15));
  assert.ok(crowded.seat_board.filter(seat => !seat.is_you).every(seat => !seat.hand));

  const table = new MagicTable({ getElementById: () => null, createElement: () => new Element() });
  table.render = (sample, options) => {
    assert.equal(sample.podPreview, 'attack');
    assert.equal(options.fromSample, true);
  };
  assert.equal(await table.loadSample('pod'), true);
  const root = new Element();
  root.ownerDocument = { createElement: tag => Object.assign(new Element(), { tagName: tag.toUpperCase() }) };
  const combat = buildCombatMap(crowded.seat_state);
  let nextSample = null;
  let redraws = 0;
  drawPodBoard(root, crowded, {
    combat, auras: table.groupAuras(crowded.seat_board), targets: stackTargets(crowded.seat_state.stack, crowded.seat_board),
    isLand: card => card.card_types?.includes('Land'), renderCards: () => [], renderCard: () => new Element(),
    highlight() {}, onSample: value => { nextSample = value; }, onLayout: () => { redraws++; },
  });
  const [toolbar, away, stack, home] = root.children;
  const heads = away.children.slice(0, 3);
  assert.deepEqual(heads.map(head => head.dataset.defender), ['GolgariMage', 'DemonMage', 'JundMage']);
  assert.equal(home.children[0].dataset.defender, 'Steve');
  assert.equal(heads[2].dataset.priority, 'true');
  heads[0].listeners.click();
  assert.equal(root.dataset.focus, 'GolgariMage');
  assert.equal(heads[0]['aria-pressed'], 'true');
  assert.equal(away.children[3].dataset.featured, 'true');
  assert.equal(away.children[4].dataset.featured, 'false');
  heads[0].listeners.click();
  assert.equal(root.dataset.focus, '');
  assert.equal(away.children[4].dataset.featured, 'true');
  assert.equal(redraws, 3);
  assert.match(stack.children[1].children[0].textContent, /Goblin Bombardment/);
  assert.match(stack.children[1].children[1].textContent, /JundMage → Beast Whisperer/);
  assert.equal(stack.children[2].children[1].children.length, 3);
  toolbar.children[1].children[0].listeners.click();
  assert.equal(nextSample, 'attack');
});

test('classifyPermanent assigns one primary display group from card types without duplicating', () => {
  assert.equal(classifyPermanent({ name: 'Solemn Simulacrum', card_types: ['Artifact', 'Creature'], power: 2, toughness: 2 }), 'creature');
  assert.equal(classifyPermanent({ name: 'Courser of Kruphix', type: 'Enchantment Creature — Centaur', power: 2, toughness: 4 }), 'creature');
  assert.equal(classifyPermanent({ name: 'Dryad Arbor', is_land: true, type: 'Land Creature — Forest Dryad', power: 1, toughness: 1 }), 'land');
  assert.equal(classifyPermanent({ name: 'Arcane Signet', type: 'Artifact' }), 'artifact');
  // Mind Stone taps for mana and has no power, but XMage says it's an Artifact (2026-12-19_23-42-03).
  assert.equal(classifyPermanent({ name: 'Mind Stone', card_types: ['Artifact'], rules: ['{T}: Add {C}.', '{1}, {T}, Sacrifice Mind Stone: Draw a card.'] }), 'artifact');
  assert.equal(classifyPermanent({ name: 'Wastes', card_types: ['Land'], rules: ['{T}: Add {C}.'] }), 'land');
  assert.equal(classifyPermanent({ name: 'Sol Ring', rules: ['{T}: Add {C}{C}.'] }), 'land', 'with no types reported, a mana source is still guessed as a land');
  assert.equal(classifyPermanent({ name: 'Prowess of the Fair', type: 'Kindred Enchantment — Elf' }), 'enchantment');
  assert.equal(classifyPermanent({ name: 'Tyvar Kell', type: 'Legendary Planeswalker — Tyvar' }), 'planeswalker');
});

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
    activities: [{ id: 'open_conversation', label: 'Open Conversation', actions: [] }] };
  let controller;
  let chatCalls = 0;
  let sent;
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
    readSseEvents, SteveSidebar, BehaviorControls, TurnDrawer, MemoryGraph, memoryLabel,
    MemoryConversations, appendMemoryEvidence, ConsolidationPanel, SnapshotsPanel, IdentityPanel, ToolsPanel, toolCard, MagicTable, KnowledgeControls, SteveDock, MagicStats, HarnessLab: class { load() {} }, TrackRecords, Workshop: class {}, URLSearchParams, console, setTimeout, clearTimeout, setInterval, clearInterval, WebSocket: Socket,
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
  el('steve-sidebar-toggle').listeners.click();
  assert.equal(el('steve-sidebar-toggle')['aria-expanded'], 'true');
  ctx.renderBrain(brain);
  assert.equal(el('thinking-options').hidden, false);
  assert.equal(el('thinking-effort').value, 'low');
  assert.equal(el('live-model-status').textContent, '✨ OpenAI (follows table)');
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
  assert.equal(el('conversation').hidden, false, 'chat lives in the Steve dock, beside every tab');
  assert.equal(el('identity-dossier').children[0].children[1].textContent, 'Fixture identity notes');
  ctx.showView('nerdstats');
  assert.equal(el('memory-dreams-panel').hidden, true);
  assert.equal(el('nerdstats-panel').hidden, false);
  assert.deepEqual(pageSweeps.slice(0, 3), ['table', 'memory-dreams', 'nerdstats'],
    'the page sweep plays on navigation and skips repeat views and aliases');
  ctx.showView('settings');
  assert.equal(el('nerdstats-panel').hidden, true);
  assert.equal(el('memory-panel').hidden, true);
  assert.equal(el('settings-panel').hidden, false);
  ctx.showView('chat');
  assert.equal(el('settings-panel').hidden, false, 'Chat is no tab: it brings the dock forward and keeps the page');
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

  await el('save-exchange').listeners.click();
  assert.equal(clearCalls[0].disposition, 'saved_for_training');
  assert.equal(clearCalls[0].expected_turn_id, 2);
  assert.equal(el('chat-input').value, 'Try another idea');
  assert.equal(el('chat-status').textContent, 'Saved for training. Chat cleared.');

  brain = { ...brain, stmTurns: [{ id: 3, role: 'user', content: 'This can go.' }] };
  ctx.renderBrain(brain);
  await el('bin-exchange').listeners.click();
  assert.equal(clearCalls[1].disposition, 'binned');
  assert.equal(clearCalls[1].expected_turn_id, 3);
  assert.equal(el('chat-status').textContent, 'Exchange binned.');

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
    assert.equal(elements.get('memory-exchange-again').hidden, true, 'nothing to extract again before the first run');
    panel.detail = { ...panel.detail, status: 'pending' };
    panel.updateButtons();
    assert.equal(elements.get('memory-exchange-again').hidden, false, 'a finished run can be extracted again');
    assert.equal(elements.get('memory-exchange-extract').hidden, true);
  } finally {
    globalThis.fetch = original;
  }
});

test('Deck Memory shows the extraction report even when no proposals survive', () => {
  const elements = new Map();
  const document = {
    getElementById: id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); },
    createElement: () => new Element(),
  };
  const panel = new MemoryConversations(document, { activityLabel: id => id, onDecision() {} });
  const exchange = { id: 60, createdAt: new Date().toISOString(), turnCount: 0, status: 'complete',
    topics: [], activities: [], turns: [], proposals: [] };
  panel.exchanges = [exchange];
  panel.setDetail({ ...exchange, extractionDiagnostics: { model: 'fixture', notes: [], candidates: [
    { fact: 'The carrier mattered.', decisions: [42], status: 'rejected', reasons: ['The cited decision did not establish that.'] },
  ] } });
  const [report] = panel.proposals.children;
  assert.equal(panel.proposalsBox.hidden, false);
  assert.equal(report.open, true);
  assert.match(report.children[0].textContent, /1 candidate · 1 rejected/);
  assert.deepEqual(report.children.at(-1).children.map(child => child.textContent),
    ['Rejected · #42', 'The carrier mattered.', 'The cited decision did not establish that.']);
  panel.setDetail({ ...exchange, extractionDiagnostics: { model: 'fixture', notes: [], candidates: [] } });
  assert.match(panel.proposals.children[0].children.at(-1).textContent, /proposed no lessons/);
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

test('tool cards show Magic rules lookups and match suggestions', () => {
  const doc = { createElement: () => new Element() };
  const walk = (node, out = []) => { out.push(node); for (const child of node.children || []) walk(child, out); return out; };
  const rules = toolCard(doc, {
    decision: 'ACCEPT', nomination: 'NOMINATE what=rules verb=rules_lookup args=query:ward',
    fetched: { source: 'rules', query: 'ward', entries: [{ id: '702.21', text: 'Ward is a triggered ability.' }] },
  });
  const nodes = walk(rules);
  assert.equal(rules.dataset.kind, 'rules');
  assert.ok(nodes.some(n => n.textContent === 'Checked the rules on “ward”'));

  const setups = [];
  const match = toolCard(doc, {
    decision: 'ACCEPT', nomination: 'NOMINATE what=table verb=suggest_match args=deck:elven-empire',
    fetched: { source: 'match', deck: { id: 'elven-empire', name: 'Elven Empire' }, opponent: { id: 'elven-empire', name: 'Elven Empire' }, run: 'coaching' },
  }, { onSetup: pick => setups.push(pick) });
  const setupBtn = walk(match).find(n => n.textContent === '✨ Set it up at the Table');
  assert.ok(setupBtn, 'suggest_match renders a setup button');
  setupBtn.listeners.click({ currentTarget: setupBtn });
  assert.equal(setups.length, 1);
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


test('ThoughtRoute opens the archived decision and resolves the memory at that game’s pinned revision', async () => {
  const root = new Element();
  const liveGrid = new Element();
  const deckPin = { deck_id: 'elves', branch: 'main', revision: 129 };
  const requests = [];
  const mind = new MindView({ createElement: () => new Element() }, { root, liveGrid }, async url => {
    requests.push(url);
    if (url.includes('history')) return { memoryPin: deckPin, decisions: [{ n: 3, message: 'Mulligan?' }], recalls: [
      { n: 3, kind: 'decision', pinned_revision: 129, skipped: [{ id: 136, rawRank: 5, reason: 'slots' }] },
    ] };
    return { memory: { fact: 'Mulligan one-land hands without development.', source_turn_ids: '[1097]' } };
  });
  await mind.openRecorded('opening', 3, 136);
  mind.update('live-game', [{ n: 50 }]);
  assert.equal(mind.selected, 3);
  assert.equal(liveGrid.hidden, true);
  assert.equal(requests[0], '/api/magic/history?id=opening');
  assert.equal(requests[1], '/api/magic/memory-source?deck=elves&branch=main&revision=129&id=136');
  const text = node => node?.children ? [node.textContent, ...node.children.map(text)].join(' ') : String(node ?? '');
  assert.match(text(root), /Mulligan one-land hands without development.*129.*Raw relevance rank.*5.*Skipped.*slots.*turn record 1097/su);
});

test('what Chalice of the Void is set to shows on the Table and in Steve\'s board, zero included', () => {
  // Game 2026-12-17_16-15-21: Mage's Chalice entered with X = 0. The bridge sends counters only when there are some.
  const chalice = { id: 'p33', name: 'Chalice of the Void', card_types: ['Artifact'], tapped: false, rules: [
    '{this} enters with X charge counters on it.',
    'Whenever a player casts a spell with mana value equal to the number of charge counters on {this}, counter that spell.'] };
  const vial = { id: 'p40', name: 'Aether Vial', card_types: ['Artifact'], counters: { charge: 3 }, rules: [
    '{T}: You may put a creature card with mana value equal to the number of charge counters on {this} from your hand onto the battlefield.'] };
  const marwyn = { id: 'p5', name: 'Marwyn, the Nurturer', rules: ['Whenever another Elf you control enters, put a +1/+1 counter on {this}.'] };
  assert.deepEqual(settingPills(chalice).map(p => p.text), ['X = 0']);
  assert.deepEqual(settingPills({ ...chalice, counters: { charge: 2 } }).map(p => p.text), ['X = 2']);
  assert.deepEqual(settingPills(vial).map(p => p.text), ['charge 3']);
  assert.deepEqual(settingPills(marwyn), [], 'a counter the card only adds is not a setting');
  const text = renderBoard([{ name: 'Steve', is_you: true, battlefield: [marwyn] }, { name: 'Mage', battlefield: [chalice] }]);
  assert.match(text, /counters \{"charge":0\}\] p33 Chalice of the Void/u);
  assert.doesNotMatch(text, /counters \{"\+1\/\+1":0\}/u);
});

test('Steve winning sets off the celebration once per game, never for a loss, and never in the way', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = new Map();
  globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  t.after(() => { delete globalThis.localStorage; });
  const listening = new Map();
  const fakeDoc = {
    getElementById: () => null, createElement: () => new Element(),
    addEventListener: (type, fn) => listening.set(type, fn), removeEventListener: (type) => listening.delete(type),
  };
  const table = new MagicTable(fakeDoc);
  table.gameEl = new Element();
  table.topline = new Element();
  table.me = new Element();
  const won = { id: 'g1', status: 'finished', result: { winner: 'steve', end_reason: 'player_dead',
    totals: { turns: 8, asked: 77, prompt_tokens: 1000, completion_tokens: 200, planning: { prompt_tokens: 300, completion_tokens: 34 } },
    ledger: { entries: [{ type: 'objective', status: 'completed' }, { type: 'objective', status: 'failed' }, { type: 'objective', status: 'completed' }] } } };
  const board = [{ name: 'Steve', is_you: true, life: 13 }, { name: 'Mage', life: 0 }];

  table.celebrate({ game: { ...won, result: { ...won.result, winner: 'opponent' } }, seat_board: board });
  assert.equal(table.gameEl.children.length, 0, 'a loss stays quiet');

  table.celebrate({ game: won, seat_board: board });
  const banner = table.gameEl.children.find(n => n.className === 'table-victory');
  assert.ok(banner, 'the banner drops in');
  assert.equal(banner.children[1].textContent, '✨ STEVE WINS! ✨');
  assert.equal(banner.children[2].textContent, 'Turn 8 · ❤ 13 to 0 · player dead');
  assert.equal(table.topline.children[0].textContent, '👑 Steve won');
  assert.ok(saved.has('steve.victory.g1'), 'remembered, so a reload does not fire it again');
  const report = banner.children.find(n => n.className === 'table-victory-report');
  const [grid, bill] = report.children;
  assert.deepEqual(grid.children.map(c => [c.children[2].textContent, c.children[1].textContent]),
    [['turns played', '8'], ['decisions made', '77'], ['objectives completed', '2'], ['tokens counted', '1,534']],
    'without animation frames the numbers land at once; only completed objectives count');
  assert.deepEqual(bill.children.map(n => n.textContent), ['TOTAL COST OF ABSOLUTE DOMINATION:', '💸 $check your provider for further details']);

  t.mock.timers.tick(700);
  assert.deepEqual([...listening.keys()].sort(), ['keydown', 'pointerdown'], 'any click or key ends it, without catching it');
  table.celebrate({ game: won, seat_board: board });
  assert.equal(table.gameEl.children.filter(n => n.className === 'table-victory').length, 1, 'once per game');

  table.celebrate({ game: { id: 'g2', status: 'running' }, seat_board: board });
  assert.equal(listening.size, 0, 'a new game clears it');
  assert.equal(table.endVictory, null);

  const fresh = new MagicTable(fakeDoc);
  fresh.gameEl = new Element();
  fresh.topline = new Element();
  fresh.celebrate({ game: won, seat_board: board });
  assert.equal(fresh.gameEl.children.length, 0, 'a reloaded page does not celebrate an old win again');
  assert.equal(fresh.topline.children[0].textContent, '👑 Steve won', 'but keeps the crown');
});

test('a plan ending with no cards behind its evidence still draws (2026-12-24: a met life goal crashed the live table)', () => {
  const node = () => ({ children: [], textContent: '', className: '', append(...c) { this.children.push(...c); } });
  const had = globalThis.document;
  globalThis.document = { createElement: node };
  try {
    const line = proof => MagicTable.prototype.endingDetail.call({}, { status: 'completed', verification: 'board', evidence: [proof] }).children.at(-1).textContent;
    assert.equal(line({ source: 'visible_board', life: 9 }), 'Visible board: life 9');
    assert.equal(line({ source: 'visible_board', holds: false }), 'Visible board: no longer true');
    assert.equal(line({ source: 'visible_board', cards: [{ name: 'Doran' }], observation: 'O4' }), 'Visible board: Doran · O4');
    assert.equal(line({ source: 'turn_structure', event: 'end_of_turn' }), 'Reached: end of turn');
    assert.equal(line({ source: 'correlated_cast', card_name: 'Tarmogoyf' }), 'Cast: Tarmogoyf');
  } finally { if (had === undefined) delete globalThis.document; else globalThis.document = had; }
});
