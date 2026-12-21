// Steve's memory constellation. Every memory is a star and every link a glittering thread.
// A gentle physics layout pulls linked memories together, so the sky grows into its own shape
// as Steve learns. Click a star to light up its links and open its card.
import { MOOD_COLORS, feelingOf, liftedFeelings } from './feelings.js';

export const RELATIONS = {
  explains: { label: 'explains', color: '#8042cb' },
  context_for: { label: 'context for', color: '#2d5bc7' },
  related: { label: 'related to', color: '#237a46' },
};
// Each star glows in the colour of the feeling Steve had when the memory was made.
export const REACTION_COLORS = Object.fromEntries(Object.entries(MOOD_COLORS).map(([id, [color]]) => [id, color]));
const UNTAGGED_COLOR = '#ffa5dc';
const reactionColor = id => REACTION_COLORS[feelingOf(id)] || UNTAGGED_COLOR;

const parseJson = value => { try { return typeof value === 'string' ? JSON.parse(value) : value ?? null; } catch { return null; } };

/**
 * The feelings a star shows: the reactions Steve had in the chats it came from. A memory with no
 * chat behind it (a seeded one) shows the emotions its mood stamp lifted most. A merged memory
 * keeps every tag its originals had: all their reactions plus the feelings of every mood stamp.
 * `fromMood` is true when the feelings come only from mood stamps.
 */
export function memoryFeelings(memory) {
  const reactions = memory?.reactions || [];
  const extra = parseJson(memory?.moods_json);
  const merged = Array.isArray(extra) && extra.length > 0;
  if (reactions.length && !merged) return { feelings: reactions, fromMood: false };
  const stamps = [parseJson(memory?.affect_json), ...(merged ? extra : [])];
  // The feelings most of the originals carried come first.
  const fromStamps = stamps.flatMap(mood => liftedFeelings(mood));
  const count = feeling => fromStamps.filter(item => item === feeling).length;
  const seen = new Set(reactions.map(feelingOf));
  const ordered = [...new Set(fromStamps)].sort((a, b) => count(b) - count(a) || fromStamps.indexOf(a) - fromStamps.indexOf(b));
  const feelings = [...reactions, ...ordered.filter(feeling => !seen.has(feeling))];
  return { feelings, fromMood: !reactions.length };
}
const REPLACED_COLOR = '#f6c780';
// A suggested merge rings its memories in this glittery pink.
const MERGE_COLOR = '#ff9fe0';
const LABEL_ALL_UNDER = 24;
// A chosen star reaches this many of its nearest kin per feeling.
const FEELING_SPOKES = 6;
const LABEL_LIMIT = 30;
const MAX_GLITTER = 500;
// Dreams hang in the sky as moons among the memories they were made from (Brad, 2026-12-09).
const DREAM_THREAD = '#cbb8ff';
const DREAMS_KEY = 'steve.sky.dreams';
// Labels can be switched off for a clean sky; the hovered and chosen ones still show (Brad, 2026-12-10).
const LABELS_KEY = 'steve.sky.labels';
// Which kinds of link the sky hides (Brad, 2026-12-09: with every memory linked, ~500 links lit at once was too bright).
const RELATIONS_KEY = 'steve.sky.hiddenRelations';
const MOON_LIFT = 78;
const DREAM_CARD_KEY = 'steve.sky.dreamCard';
const PIECE_ICONS = { place: '🏰', character: '🎭', artifact: '✨' };
const ARRIVAL_SECONDS = 1.8;

/**
 * Where a dream's moon hangs: a little above the middle of its memories. (It used to hang above the highest one,
 * which for a dream whose memories span the sky is the sky's ceiling, so moons crowded up there. Brad, 2026-12-10.)
 */
export function moonTarget(memoryIds, nodes) {
  const points = memoryIds.map(id => nodes.get(id)).filter(Boolean);
  if (!points.length) return null;
  const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const y = points.reduce((sum, p) => sum + p.y, 0) / points.length - MOON_LIFT;
  return { x, y };
}

// Moons keep at least this far apart (in sky units), wider than tall because their labels are.
export const MOON_GAP = { x: 190, y: 64 };

/**
 * Pushes moons apart until none overlap, each moving as little as it can. Dreams made from similar memories
 * would otherwise land on the same spot. Deterministic: the same moons always settle the same way.
 */
export function spreadMoons(points, gap = MOON_GAP, rounds = 60) {
  const placed = points.map(point => ({ ...point }));
  for (let round = 0; round < rounds; round++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = gap.x - Math.abs(dx);
        const overlapY = gap.y - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        // Slide along whichever way is the shorter way out, splitting the move between both moons.
        if (overlapY / gap.y < overlapX / gap.x) {
          const push = (overlapY / 2 + 0.5) * (dy < 0 || (dy === 0 && i % 2) ? -1 : 1);
          a.y -= push; b.y += push;
        } else {
          const push = (overlapX / 2 + 0.5) * (dx < 0 || (dx === 0 && i % 2) ? -1 : 1);
          a.x -= push; b.x += push;
        }
      }
    }
    if (!moved) break;
  }
  return placed;
}

/** Whether two screen rectangles overlap (with a little breathing room). */
const rectsTouch = (a, b, pad = 4) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

/** The feeling most of a dream's memories were made in, for its glow. */
export function dreamFeeling(memoryIds, reactions) {
  const counts = new Map();
  for (const id of memoryIds) {
    const primary = (reactions.get(id) || [])[0];
    if (primary) counts.set(primary, (counts.get(primary) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

export function memoryLabel(value) {
  return String(value).replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
}

export function memoryTitle(memory) {
  return memory.kind === 'episode' ? memory.category : memoryLabel(memory.key);
}

const clip = text => (text.length > LABEL_LIMIT ? `${text.slice(0, LABEL_LIMIT - 1).trimEnd()}…` : text);
const statusRank = link => (link.status === 'approved' ? 0 : 1);

// A steady pseudo-random number in [0, 1) for each seed, so stars keep their places between visits.
function hash(seed) {
  const value = Math.sin(Number(seed) * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

/** Memories linked to one memory, approved links first. */
export function linksOf(links, id) {
  return links.filter(link => link.from === id || link.to === id)
    .map(link => ({ id: link.from === id ? link.to : link.from, link }))
    .sort((a, b) => statusRank(a.link) - statusRank(b.link) || a.id - b.id);
}

/**
 * Colored threads between memories that share a reaction. Each feeling is drawn as its own
 * constellation: the shortest set of threads that joins all of its memories. A chosen star
 * also reaches out to memories that share one of its feelings (its nearest `spokes` per feeling); those threads are lit.
 */
export function feelingThreads(positions, reactions, { selected = null, feeling = null, spokes = Infinity } = {}) {
  const groups = new Map();
  for (const [id, tags] of reactions) {
    if (!positions.has(id)) continue;
    for (const reaction of new Set(tags)) {
      if (feeling && reaction !== feeling) continue;
      groups.set(reaction, [...(groups.get(reaction) || []), id]);
    }
  }
  const threads = new Map();
  const add = (a, b, reaction, lit) => {
    const key = `${Math.min(a, b)}:${Math.max(a, b)}:${reaction}`;
    const known = threads.get(key);
    if (known) known.lit ||= lit;
    else threads.set(key, { a, b, reaction, lit });
  };
  const gap = (a, b) => Math.hypot(positions.get(a).x - positions.get(b).x, positions.get(a).y - positions.get(b).y);
  for (const [reaction, members] of groups) {
    // Prim's algorithm: grow from one memory, always adding the closest one not yet joined.
    const nearest = new Map(members.slice(1).map(id => [id, { from: members[0], d: gap(members[0], id) }]));
    while (nearest.size) {
      let to = null;
      for (const [id, best] of nearest) if (to == null || best.d < nearest.get(to).d) to = id;
      const { from } = nearest.get(to);
      nearest.delete(to);
      add(from, to, reaction, Boolean(feeling) || from === selected || to === selected);
      for (const [id, best] of nearest) {
        const d = gap(to, id);
        if (d < best.d) nearest.set(id, { from: to, d });
      }
    }
  }
  if (selected != null && positions.has(selected)) {
    for (const reaction of new Set(reactions.get(selected) || [])) {
      const kin = (groups.get(reaction) || []).filter(id => id !== selected).sort((a, b) => gap(selected, a) - gap(selected, b));
      for (const id of kin.slice(0, spokes)) add(selected, id, reaction, true);
    }
  }
  return [...threads.values()];
}

// Memories about the user gather on the left, Steve's own on the right; links still bridge the two.
export const SIDE_X = { user: -330, steve: 330 };
export const STEVE_CORE = '#ffd98a';

/** Seed a position for a new star: beside a star it links to, or on the outskirts of its own side. */
export function seedPosition(id, positions, links, count, side = null) {
  const anchor = linksOf(links, id).map(item => positions.get(item.id)).find(Boolean);
  const angle = hash(id) * Math.PI * 2;
  const centerX = side ? (SIDE_X[side] ?? 0) : 0;
  if (anchor && !side) return { x: anchor.x + Math.cos(angle) * 40, y: anchor.y + Math.sin(angle) * 40 };
  const radius = 40 + Math.sqrt(count) * 22 * (0.6 + hash(id + 9) * 0.4);
  return { x: centerX + Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/**
 * The layout's forces. Tuned on Steve's real memory (Brad, 2026-12-09): once every memory had links, 410 stars packed
 * into two tight balls whose glows piled into white. Exported so a headless run can measure spacing.
 */
export const LAYOUT = { repel: 5200, repelCap: 9, repelRange: 400, linkRest: 80, sidePull: 0.02, liftPull: 0.004 };

/**
 * One step of the layout. Stars push each other apart, links pull like springs, and a soft
 * gravity keeps the whole sky centered. Memories that share a reaction drift gently toward
 * each other, much more weakly than links pull, so emotional neighborhoods form without
 * overriding the shape the links give. `heat` cools toward zero as the layout settles.
 */
export function stepLayout(nodes, links, heat, reactions = new Map(), sides = new Map()) {
  const list = [...nodes.values()];
  const centers = new Map();
  // Feelings cluster within each side, never across it.
  const feelingKey = (node, reaction) => `${sides.get(node.id) || ''}:${reaction}`;
  for (const node of list) {
    for (const reaction of reactions.get(node.id) || []) {
      const center = centers.get(feelingKey(node, reaction)) || { x: 0, y: 0, n: 0 };
      center.x += node.x;
      center.y += node.y;
      center.n++;
      centers.set(feelingKey(node, reaction), center);
    }
  }
  for (const node of list) {
    (reactions.get(node.id) || []).slice(0, 2).forEach((reaction, rank) => {
      const center = centers.get(feelingKey(node, reaction));
      if (center.n < 2) return;
      const pull = (rank ? 0.002 : 0.006) * heat;
      node.vx += (center.x / center.n - node.x) * pull;
      node.vy += (center.y / center.n - node.y) * pull;
    });
  }
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (sides.size && sides.get(a.id) !== sides.get(b.id)) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) {
        dx = hash(a.id + b.id) - 0.5;
        dy = hash(a.id * 3 + b.id) - 0.5;
        d2 = 1;
      }
      if (d2 > LAYOUT.repelRange * LAYOUT.repelRange) continue;
      const push = Math.min(LAYOUT.repelCap, LAYOUT.repel / d2) * heat;
      const d = Math.sqrt(d2);
      a.vx -= dx / d * push; a.vy -= dy / d * push;
      b.vx += dx / d * push; b.vy += dy / d * push;
    }
  }
  for (const link of links) {
    const a = nodes.get(link.from);
    const b = nodes.get(link.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    const approved = link.status === 'approved';
    // A link between sides is a long, loose bridge, so the two sides keep their shape.
    const bridge = sides.size && sides.get(link.from) !== sides.get(link.to);
    if (bridge) continue; // Bridges are drawn, not felt: each constellation keeps its own shape.
    const pull = (d - (approved ? LAYOUT.linkRest : LAYOUT.linkRest * 1.45)) * (approved ? 0.07 : 0.025) * heat;
    a.vx += dx / d * pull; a.vy += dy / d * pull;
    b.vx -= dx / d * pull; b.vy -= dy / d * pull;
  }
  for (const node of list) {
    // Each side has its own center; links across still pull, so bridges lean toward the middle.
    const side = sides.get(node.id);
    node.vx -= (node.x - (side ? (SIDE_X[side] ?? 0) : 0)) * (side ? LAYOUT.sidePull : LAYOUT.liftPull) * heat;
    node.vy -= node.y * LAYOUT.liftPull * heat;
    if (node.pinned) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx *= 0.82;
    node.vy *= 0.82;
    node.x += node.vx;
    node.y += node.vy;
  }
}

export class MemoryGraph {
  constructor(document, { renderDetails, reload, openDream = null, storage = globalThis.localStorage }) {
    this.document = document;
    this.renderDetails = renderDetails;
    this.reload = reload;
    this.openDream = openDream;
    this.storage = storage;
    // A moon's card can open up to show everything the Dreams tab shows; the choice is remembered.
    try { this.dreamExpanded = storage?.getItem(DREAM_CARD_KEY) === 'open'; } catch { this.dreamExpanded = false; }
    this.items = [];
    this.all = [];
    this.links = [];
    this.merges = [];
    this.replaced = [];
    this.retired = [];
    this.showResting = false;
    this.view = 'map';
    this.selected = null;
    this.reactionFocus = null;
    this.hover = null;
    this.visible = false;
    this.nodes = new Map();
    this.sides = new Map();
    this.reactions = new Map(); // Until the library loads, the sky can still draw.
    this.dreams = [];
    this.moons = new Map();
    this.selectedDream = null;
    this.hoverDream = null;
    try { this.showDreams = globalThis.localStorage?.getItem(DREAMS_KEY) !== 'off'; } catch { this.showDreams = true; }
    try { this.showLabels = globalThis.localStorage?.getItem(LABELS_KEY) !== 'off'; } catch { this.showLabels = true; }
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(RELATIONS_KEY) || '[]');
      this.hiddenRelations = new Set(Array.isArray(saved) ? saved.filter(relation => relation in RELATIONS) : []);
    } catch { this.hiddenRelations = new Set(); }
    this.matching = new Set();
    this.scope = { deckId: null, branch: 'main' };
    this.heat = 1;
    this.glitter = [];
    this.bursts = [];
    this.camera = { x: 0, y: 0, scale: 1, tx: 0, ty: 0, tscale: 1, manual: false };
    this.ui = Object.fromEntries([
      'sky', 'sky-canvas', 'sky-hint', 'reaction-legend', 'popup', 'fit', 'zoom-in', 'zoom-out', 'view-map', 'view-list', 'status',
      'link-review', 'link-list', 'link-status', 'find-links',
    ].map(id => [id, document.getElementById(`memory-${id}`)]));
    this.list = document.getElementById('facts-list');
    this.canvas = this.ui['sky-canvas'];
    this.ctx = this.canvas?.getContext?.('2d') || null;
    for (const swatch of this.ui.sky.querySelectorAll('.memory-sky-legend [data-relation]')) {
      const relation = swatch.dataset.relation;
      const color = relation === 'replaced' ? REPLACED_COLOR : relation === 'merge' ? MERGE_COLOR : RELATIONS[relation]?.color;
      if (color) swatch.style.setProperty('--relation', color);
    }
    this.reduced = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    this.stars = Array.from({ length: 170 }, (_, index) => ({
      x: hash(index + 1), y: hash(index + 1000), r: hash(index + 2000) * 1.2 + 0.25,
      phase: hash(index + 3000) * 6.28, speed: hash(index + 4000) * 1.4 + 0.4,
    }));
    for (const view of ['map', 'list']) {
      this.ui[`view-${view}`].addEventListener('click', () => {
        this.view = view;
        this.draw();
        this.syncLoop();
      });
    }
    this.ui.fit.addEventListener('click', () => this.fit(true));
    this.ui['zoom-in'].addEventListener('click', () => this.zoom(1.3));
    this.ui['zoom-out'].addEventListener('click', () => this.zoom(1 / 1.3));
    this.ui.popup.addEventListener('keydown', event => { if (event.key === 'Escape') this.select(null); });
    if (this.ctx) {
      this.canvas.addEventListener('pointerdown', event => this.pointerDown(event));
      this.canvas.addEventListener('pointermove', event => this.pointerMove(event));
      this.canvas.addEventListener('pointerup', event => this.pointerUp(event));
      this.canvas.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true; });
      this.canvas.addEventListener('wheel', event => this.wheel(event), { passive: false });
      globalThis.ResizeObserver && new ResizeObserver(() => this.resize()).observe(this.ui.sky);
      document.addEventListener?.('visibilitychange', () => this.syncLoop());
    }
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) this.resize();
    this.syncLoop();
  }

  setLibrary({ items, all, links = [], merges = [], replaced = [], dreams = [], retired = [], recallWindow, findingLinks = false, linkPass = null }) {
    const approvedBefore = this.seenLinks;
    this.items = items;
    this.all = all;
    this.recallWindow = recallWindow;
    this.byId = new Map(all.map(memory => [memory.id, memory]));
    this.matching = new Set(items.map(memory => memory.id));
    this.reactions = new Map(all.map(memory => [memory.id, memoryFeelings(memory).feelings]));
    this.sides = new Map(all.map(memory => [memory.id, memory.about === 'deck' ? 'deck' : (memory.about === 'steve' ? 'steve' : 'user')]));
    const sidesChanged = this.sideSignature !== (this.sideSignature = [...this.sides].map(([id, side]) => `${id}${side[0]}`).join());
    if (this.reactionFocus && !all.some(memory => this.reactions.get(memory.id).includes(this.reactionFocus))) this.reactionFocus = null;
    this.links = links.filter(link => this.byId.has(link.from) && this.byId.has(link.to));
    this.merges = merges.filter(merge => merge.ids.every(id => this.byId.has(id)));
    // Memories suggested for a merge pull together like linked ones, so their ring stays small.
    this.springs = [...this.links, ...this.merges.flatMap(merge => merge.ids.slice(1).map(id => ({ from: merge.ids[0], to: id, status: 'pending' })))];
    this.replaced = replaced;
    this.retired = retired;
    if (!retired.length) this.showResting = false;
    this.setDreams(dreams);
    this.seenLinks = new Set(this.links.filter(link => link.status === 'approved').map(link => link.id));
    const positions = new Map([...this.nodes].map(([id, node]) => [id, node]));
    for (const id of [...this.nodes.keys()]) if (!this.byId.has(id)) this.nodes.delete(id);
    let added = 0;
    for (const memory of all) {
      if (this.nodes.has(memory.id)) continue;
      const seed = seedPosition(memory.id, positions, this.links, all.length, this.sides.get(memory.id));
      const node = { id: memory.id, ...seed, vx: 0, vy: 0, born: this.time || 0 };
      this.nodes.set(memory.id, node);
      positions.set(memory.id, node);
      added++;
    }
    if (added || sidesChanged || this.linkSignature !== this.signature()) this.heat = Math.max(this.heat, added === all.length ? 1 : 0.7);
    this.linkSignature = this.signature();
    if (this.reduced || added === all.length) this.settle(added === all.length ? 320 : 120);
    if (this.selected != null && !this.byId.has(this.selected)) this.selected = null;
    if (approvedBefore) for (const link of this.links) if (link.status === 'approved' && !approvedBefore.has(link.id)) this.celebrate(link);
    if (this.mergedInto != null && this.nodes.has(this.mergedInto)) {
      // The merged star bursts where its originals were.
      const node = this.nodes.get(this.mergedInto);
      this.burst(node.x, node.y, 46);
      this.selected = this.mergedInto;
      this.mergedInto = null;
    }
    this.showLinkPass(linkPass, findingLinks);
    this.draw();
    if (!this.camera.manual) this.fit(added === all.length);
    this.syncLoop();
  }

  /** Dreams whose memories are in the sky become moons. A dream that arrives while the sky is open swoops in. */
  setDreams(dreams) {
    const seen = this.seenDreams;
    this.dreams = dreams.map(dream => ({ ...dream, memoryIds: (dream.memoryIds || []).filter(id => this.byId.has(id)) }))
      .filter(dream => dream.memoryIds.length);
    for (const id of [...this.moons.keys()]) if (!this.dreams.some(dream => dream.id === id)) this.moons.delete(id);
    for (const dream of this.dreams) {
      const moon = this.moons.get(dream.id) || {};
      if (seen && !seen.has(dream.id) && !this.reduced) moon.arriveAt = this.time || 0;
      moon.feeling = dreamFeeling(dream.memoryIds, this.reactions);
      this.moons.set(dream.id, moon);
    }
    this.seenDreams = new Set(this.dreams.map(dream => dream.id));
    if (this.selectedDream != null && !this.moons.has(this.selectedDream)) this.selectedDream = null;
  }

  dreamById(id) {
    return id == null ? null : this.dreams.find(dream => dream.id === id) || null;
  }

  toggleLabels() {
    this.showLabels = !this.showLabels;
    try { globalThis.localStorage?.setItem(LABELS_KEY, this.showLabels ? 'on' : 'off'); } catch { /* the choice lasts this visit */ }
    this.renderLegend();
    this.dirty = true;
    this.syncLoop();
  }

  toggleDreams() {
    this.showDreams = !this.showDreams;
    try { globalThis.localStorage?.setItem(DREAMS_KEY, this.showDreams ? 'on' : 'off'); } catch { /* the choice lasts this visit */ }
    if (!this.showDreams && this.selectedDream != null) this.selectDream(null);
    this.renderLegend();
    this.dirty = true;
    this.syncLoop();
  }

  /** Shows or hides one kind of link. The layout keeps every link, so hiding one never rearranges the sky. */
  toggleRelation(relation) {
    if (this.hiddenRelations.has(relation)) this.hiddenRelations.delete(relation);
    else this.hiddenRelations.add(relation);
    try { globalThis.localStorage?.setItem(RELATIONS_KEY, JSON.stringify([...this.hiddenRelations])); } catch { /* lasts this visit */ }
    this.renderLegend();
    this.dirty = true;
    this.syncLoop();
  }

  /** Opens or closes the card of memories resting out of recall. */
  toggleResting() {
    this.showResting = !this.showResting && this.retired.length > 0;
    this.selected = null;
    this.selectedDream = null;
    this.popupMoved = false;
    this.renderLegend();
    this.renderPopup();
    this.dirty = true;
    this.syncLoop();
  }

  selectDream(id) {
    if (id != null && !this.moons.has(id)) return;
    this.showResting = false;
    this.selected = null;
    this.selectedDream = id;
    this.popupMoved = false;
    if (id != null && this.reactionFocus) {
      this.reactionFocus = null;
      this.renderLegend();
    }
    this.renderPopup();
    this.dirty = true;
    this.syncLoop();
    const moon = this.moons.get(id);
    if (moon?.x != null) {
      this.burst(moon.x, moon.y, 34);
      if (this.camera.manual) this.centerOn(moon);
    }
  }

  signature() {
    return [...this.links.map(link => `${link.id}:${link.status}`), ...this.merges.map(merge => `m${merge.id}`)].join(',');
  }

  settle(steps) {
    for (let index = 0; index < steps; index++) stepLayout(this.nodes, this.springs || this.links, Math.max(0.05, 1 - index / steps), this.reactions, this.sides);
    this.heat = this.reduced ? 0 : 0.15;
  }

  degree(id) {
    return this.links.filter(link => link.status === 'approved' && (link.from === id || link.to === id)).length;
  }

  element(tag, className, content) {
    const el = this.document.createElement(tag);
    if (className) el.className = className;
    if (content !== undefined) el.textContent = content;
    return el;
  }

  button(label, activate, className = 'btn sm quiet') {
    const button = this.element('button', className, label);
    button.type = 'button';
    button.addEventListener('click', activate);
    return button;
  }

  // ---- Page structure -------------------------------------------------------------------

  draw() {
    const map = this.view === 'map';
    this.ui['view-map'].setAttribute('aria-pressed', String(map));
    this.ui['view-list'].setAttribute('aria-pressed', String(!map));
    this.ui.sky.hidden = !map;
    this.list.hidden = map;
    const approved = this.links.filter(link => link.status === 'approved').length;
    // Guests (memories from another view that a link reaches) aren't counted as this view's own.
    const own = this.all.filter(memory => !memory.guest).length;
    const shownOwn = this.items.filter(memory => !memory.guest).length;
    const filtered = shownOwn !== own;
    const guests = this.all.length - own;
    this.ui.status.textContent = this.all.length
      ? `${filtered ? `${shownOwn} of ` : ''}${own} ${own === 1 ? 'memory' : 'memories'} · ${approved} ${approved === 1 ? 'link' : 'links'}${guests ? ` · ${guests} linked from elsewhere` : ''}`
      : 'No memories yet';
    this.ui['sky-hint'].textContent = !this.all.length ? 'Steve’s sky fills in as you approve memories.'
      : filtered && !this.items.length ? 'No memories match these filters.'
        : this.links.length ? 'Click a star to see its links. Drag to move around, pinch or Ctrl+scroll to zoom.'
          : 'No links yet. Steve suggests some after each conversation you finish reviewing.';
    this.renderLegend();
    this.renderList();
    this.renderReview();
    this.renderPopup();
    this.dirty = true;
  }

  // Click a reaction to light up every memory Steve made while feeling it.
  renderLegend() {
    const legend = this.ui['reaction-legend'];
    legend.innerHTML = '';
    const counts = new Map();
    for (const memory of this.all) for (const reaction of new Set(this.reactions.get(memory.id) || [])) counts.set(reaction, (counts.get(reaction) || 0) + 1);
    legend.hidden = !counts.size && !this.dreams.length && !this.retired.length;
    if (counts.size || this.dreams.length) {
      const item = this.element('li');
      const button = this.button('🏷️ Labels', () => this.toggleLabels(), 'memory-reaction-chip memory-labels-chip');
      button.setAttribute('aria-pressed', String(this.showLabels));
      button.title = this.showLabels ? 'Hide labels (the one you point at still shows)' : 'Show labels on stars and moons';
      item.append(button);
      legend.append(item);
    }
    if (this.dreams.length) {
      const item = this.element('li');
      const button = this.button(`🌙 Dreams ${this.dreams.length}`, () => this.toggleDreams(), 'memory-reaction-chip memory-dream-chip');
      button.setAttribute('aria-pressed', String(this.showDreams));
      button.title = this.showDreams ? 'Hide Steve’s dreams' : 'Show Steve’s dreams as moons among the memories they came from';
      item.append(button);
      legend.append(item);
    }
    if (this.retired.length) {
      const item = this.element('li');
      const button = this.button(`💤 Resting ${this.retired.length}`, () => this.toggleResting(), 'memory-reaction-chip memory-resting-chip');
      button.setAttribute('aria-pressed', String(this.showResting));
      button.title = 'Memories his sleep let rest: out of recall, not forgotten';
      item.append(button);
      legend.append(item);
    }
    for (const [relation, { label, color }] of Object.entries(RELATIONS)) {
      const count = this.links.filter(link => link.relation === relation).length;
      if (!count) continue;
      const item = this.element('li');
      const shown = !this.hiddenRelations.has(relation);
      const button = this.button(`🔗 ${label} ${count}`, () => this.toggleRelation(relation), 'memory-reaction-chip memory-relation-chip');
      button.style.setProperty?.('--reaction', color);
      button.setAttribute('aria-pressed', String(shown));
      button.title = shown ? `Hide “${label}” links` : `Show “${label}” links`;
      item.append(button);
      legend.append(item);
    }
    for (const [reaction, count] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      const item = this.element('li');
      const button = this.button(`${memoryLabel(reaction)} ${count}`, () => this.focusReaction(reaction), 'memory-reaction-chip');
      button.style.setProperty?.('--reaction', reactionColor(reaction));
      button.setAttribute('aria-pressed', String(this.reactionFocus === reaction));
      item.append(button);
      legend.append(item);
    }
  }

  focusReaction(reaction) {
    this.reactionFocus = this.reactionFocus === reaction ? null : reaction;
    this.selected = null;
    this.popupMoved = false;
    this.renderLegend();
    this.renderPopup();
    this.dirty = true;
    this.syncLoop();
  }

  renderList() {
    this.list.innerHTML = '';
    if (this.scope?.deckId) {
      const memories = this.items.filter(memory => !memory.guest);
      if (!memories.length) return;
      this.list.append(this.element('p', 'memory-list-heading memory-list-heading--steve', `Deck memories · ${memories.length}`));
      for (const memory of memories) this.list.append(this.listCard(memory));
      return;
    }
    for (const [side, heading] of [['user', 'About you'], ['steve', 'About Steve']]) {
      const memories = this.items.filter(memory => !memory.guest && (memory.about === 'steve' ? 'steve' : 'user') === side);
      if (!memories.length) continue;
      const label = this.element('p', `memory-list-heading memory-list-heading--${side}`, `${heading} · ${memories.length}`);
      this.list.append(label);
      for (const memory of memories) this.list.append(this.listCard(memory));
    }
  }

  listCard(memory) {
    const count = this.degree(memory.id);
    const card = this.button('', () => this.select(memory.id, { focus: true, switchView: true }), 'memory-list-item');
    if (memory.about === 'steve') card.dataset.about = 'steve';
    card.append(this.element('span', 'memory-list-title', memoryTitle(memory)));
    card.append(this.element('span', 'memory-list-fact', memory.fact));
    card.append(this.element('span', 'subtext', [memoryLabel(memory.kind), count ? `${count} ${count === 1 ? 'link' : 'links'}` : ''].filter(Boolean).join(' · ')));
    return card;
  }

  linkSentence(link) {
    const name = id => (this.byId.get(id) ? memoryTitle(this.byId.get(id)) : `#${id}`);
    return `${name(link.from)} ${RELATIONS[link.relation].label} ${name(link.to)}`;
  }

  linkActions(link) {
    const row = this.element('div', 'row memory-link-actions');
    if (link.status === 'pending') {
      row.append(this.button('Approve', () => this.review(link, 'approved'), 'btn sm primary'));
      row.append(this.button('Dismiss', () => this.review(link, 'dismissed')));
    } else {
      row.append(this.button('Unlink', () => this.unlink(link)));
    }
    return row;
  }

  mergeTitle(merge) {
    return merge.ids.map(id => (this.byId.get(id) ? memoryTitle(this.byId.get(id)) : `#${id}`)).join(' + ');
  }

  mergeRow(merge, { here = null } = {}) {
    const row = this.element('article', 'memory-link-row is-pending is-merge');
    row.append(this.element('span', 'memory-link-relation', here == null ? 'Suggested merge' : `Suggested merge · with ${merge.ids.length - 1} more`));
    const others = here == null ? merge.ids : merge.ids.filter(id => id !== here);
    const names = this.element('div', 'memory-merge-names');
    for (const id of others) names.append(this.button(this.byId.get(id) ? memoryTitle(this.byId.get(id)) : `#${id}`, () => this.select(id, { switchView: true }), 'memory-link-title'));
    row.append(names, this.element('p', 'memory-merge-fact', `“${merge.fact}”`));
    if (merge.reason) row.append(this.element('p', 'subtext', merge.reason));
    const actions = this.element('div', 'row memory-link-actions');
    actions.append(this.button('Merge them', () => this.reviewMerge(merge, 'approved'), 'btn sm primary'));
    actions.append(this.button('Keep apart', () => this.reviewMerge(merge, 'dismissed')));
    row.append(actions);
    return row;
  }

  renderReview() {
    const pending = this.links.filter(link => link.status === 'pending');
    this.ui['link-review'].hidden = !pending.length && !this.merges.length;
    this.ui['link-list'].innerHTML = '';
    for (const merge of this.merges) this.ui['link-list'].append(this.mergeRow(merge));
    for (const link of pending) {
      const row = this.element('article', 'memory-link-row is-pending');
      row.dataset.relation = link.relation;
      row.append(this.button(this.linkSentence(link), () => this.select(link.from, { switchView: true }), 'memory-link-title'));
      row.append(this.element('p', 'subtext', link.reason), this.linkActions(link));
      this.ui['link-list'].append(row);
    }
  }

  select(id, { focus = false, switchView = false } = {}) {
    if (id != null && !this.byId?.has(id)) return;
    this.selected = id;
    this.selectedDream = null;
    if (this.showResting) {
      this.showResting = false;
      this.renderLegend();
    }
    if (id == null) this.popupMoved = false;
    if (id != null && this.reactionFocus) {
      this.reactionFocus = null;
      this.renderLegend();
    }
    if (switchView && this.view !== 'map') {
      this.view = 'map';
      this.draw();
    } else {
      this.renderPopup();
    }
    this.dirty = true;
    this.syncLoop();
    const node = this.nodes.get(id);
    if (node) {
      this.burst(node.x, node.y, 26);
      if (this.camera.manual) this.centerOn(node);
    }
    if (focus && id != null) this.ui.popup.querySelector?.('h3')?.focus?.();
  }

  renderPopup() {
    const popup = this.ui.popup;
    popup.innerHTML = '';
    popup.classList?.toggle('is-dream', false);
    popup.classList?.toggle('is-resting', false);
    if (this.showResting && this.retired.length) return this.renderRestingPopup();
    const dream = this.showDreams ? this.dreamById(this.selectedDream) : null;
    if (dream) return this.renderDreamPopup(dream);
    const memory = this.byId?.get(this.selected);
    popup.hidden = !memory || this.view !== 'map';
    if (!memory) return;
    popup.append(this.popupHead(memoryTitle(memory)));
    this.renderMemoryPopup(memory);
  }

  /** The card's top bar: a grip to move it, its title, and a close button. */
  popupHead(text, extras = []) {
    const head = this.element('div', 'memory-popup-head');
    const title = this.element('h3', '', text);
    title.tabIndex = -1;
    const close = this.button('×', () => this.select(null), 'memory-popup-close');
    close.setAttribute('aria-label', 'Close');
    const grip = this.button('⠿', () => {}, 'memory-popup-grip');
    grip.setAttribute('aria-label', 'Move card. Use the arrow keys.');
    grip.title = 'Drag to move this card out of the way';
    grip.addEventListener('keydown', event => {
      const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
      if (!step) return;
      event.preventDefault();
      this.movePopup(this.popupLeft + step[0], this.popupTop + step[1]);
    });
    head.append(grip, title, ...extras, close);
    head.addEventListener('pointerdown', event => this.startPopupDrag(event, head));
    return head;
  }

  /** A dream's card: when he dreamed it, the story, the memories it came from, and its show. */
  renderDreamPopup(dream) {
    const popup = this.ui.popup;
    const open = this.dreamExpanded;
    popup.hidden = this.view !== 'map';
    popup.classList?.toggle('is-dream', true);
    popup.classList?.toggle('is-expanded', open);
    const expand = this.button(open ? '⤡' : '⤢', () => {
      this.dreamExpanded = !this.dreamExpanded;
      try { this.storage?.setItem(DREAM_CARD_KEY, this.dreamExpanded ? 'open' : 'closed'); } catch { /* lasts this visit */ }
      this.renderPopup();
    }, 'memory-popup-expand');
    expand.setAttribute('aria-label', open ? 'Show less of this dream' : 'Show the whole dream');
    expand.setAttribute('aria-expanded', String(open));
    expand.title = open ? 'Show less' : 'Show everything: story, motifs, pieces and show';
    popup.append(this.popupHead(`🌙 ${dream.title}`, [expand]));
    const when = new Date(dream.createdAt);
    const night = Number.isNaN(when.getTime()) ? '' : `Dreamed ${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
    const count = dream.memoryIds.length;
    const from = dream.source === 'echo' ? `echoes ${count} ${count === 1 ? 'memory' : 'memories'}` : `made from ${count} ${count === 1 ? 'memory' : 'memories'}`;
    popup.append(this.element('p', 'memory-dream-when', [night, from].filter(Boolean).join(' · ')));
    const text = String(dream.summary || '');
    if (open) {
      // Everything the Dreams tab shows: where it came from, the whole story, its motifs and the pieces of his world in it.
      const origin = { memories: 'Dreamed from memories', run: `Consolidation run #${dream.origin?.id}`,
        conversation: `From conversation #${dream.origin?.id}`, daydream: 'Daydream' }[dream.origin?.kind];
      const meta = [origin, dream.turnCount ? `${dream.turnCount} messages` : null, dream.model].filter(Boolean).join(' · ');
      if (meta) popup.append(this.element('p', 'memory-dream-meta', meta));
      popup.append(this.element('p', 'memory-dream-full', text));
      if (dream.motifs?.length) {
        const motifs = this.element('div', 'memory-dream-motifs');
        for (const motif of dream.motifs) motifs.append(this.element('span', 'memory-dream-motif', motif));
        popup.append(motifs);
      }
      if (dream.pieces?.length) {
        const pieces = this.element('section', 'memory-dream-pieces');
        pieces.append(this.element('span', 'memory-link-relation', 'In his world'));
        const grid = this.element('div', 'memory-dream-piece-grid');
        for (const piece of dream.pieces) {
          const card = this.element('span', `memory-dream-piece is-${piece.type}`);
          card.title = `${piece.type}: ${piece.name}`;
          if (piece.anchorUrl) {
            const img = this.element('img', '');
            img.src = piece.anchorUrl;
            img.alt = '';
            img.loading = 'lazy';
            card.append(img);
          } else card.append(this.element('span', 'memory-dream-piece-icon', PIECE_ICONS[piece.type] || '✨'));
          card.append(this.element('span', 'memory-dream-piece-name', piece.name));
          grid.append(card);
        }
        pieces.append(grid);
        popup.append(pieces);
      }
    } else {
      const story = this.element('details', 'memory-dream-story');
      story.append(this.element('summary', '', text.length > 220 ? `${text.slice(0, 219).trimEnd()}…` : text));
      if (text.length > 220) story.append(this.element('p', '', text));
      popup.append(story);
    }
    const list = this.element('section', 'memory-dream-memories');
    list.append(this.element('span', 'memory-link-relation', dream.source === 'echo' ? 'Memories it echoes' : 'Dreamed from'));
    for (const id of dream.memoryIds) {
      const memory = this.byId.get(id);
      if (!memory) continue;
      const row = this.button(memoryTitle(memory), () => this.select(id), 'memory-link-title');
      row.style.setProperty?.('--reaction', reactionColor((this.reactions.get(id) || [])[0]));
      list.append(row);
    }
    popup.append(list);
    if (dream.showId && this.openDream) {
      popup.append(this.button('📖 Read the storybook', () => this.openDream(dream.id), 'btn sm memory-dream-watch'));
    } else if (open) {
      const label = { queued: 'Storybook queued', producing: 'Storybook in the making', failed: 'Storybook didn’t finish' }[dream.show?.status] || 'No storybook yet';
      popup.append(this.element('p', 'subtext memory-dream-status', label));
    }
    if (open && this.openDream && !dream.showId) {
      popup.append(this.button('Open in Dreams & Imagination ↗', () => this.openDream(dream.id), 'btn sm quiet memory-dream-open'));
    }
    this.placePopup();
  }

  /** Memories resting out of recall: what each said, why it rests, and a way to bring it back. */
  renderRestingPopup() {
    const popup = this.ui.popup;
    popup.hidden = this.view !== 'map';
    popup.classList?.toggle('is-resting', true);
    popup.append(this.popupHead(`💤 Resting memories`));
    popup.append(this.element('p', 'memory-dream-when', 'Out of recall, not forgotten. Bring one back and he can remember it again.'));
    const list = this.element('section', 'memory-resting-list');
    for (const memory of this.retired) {
      const row = this.element('article', 'memory-link-row is-resting');
      row.append(this.element('strong', 'memory-link-title', memoryTitle(memory)), this.element('p', '', memory.fact));
      if (memory.reason) row.append(this.element('p', 'memory-resting-reason', memory.reason));
      const back = this.button('✨ Bring back', async () => {
        back.disabled = true;
        const body = this.scope?.deckId ? { deckId: this.scope.deckId, branch: this.scope.branch || 'main' } : null;
        await this.request(`/api/memory/${memory.id}/revive`, 'POST', body, message => { back.disabled = false; back.textContent = message; });
      }, 'btn sm quiet');
      row.append(back);
      list.append(row);
    }
    popup.append(list);
    if (!this.popupMoved && this.width) {
      const width = popup.offsetWidth || 320;
      this.movePopup(Math.max(8, this.width - width - 16), 16);
      this.popupMoved = false;
    }
  }

  renderMemoryPopup(memory) {
    const popup = this.ui.popup;
    const { feelings, fromMood } = memoryFeelings(memory);
    if (feelings.length) {
      const chips = this.element('div', 'memory-popup-reactions');
      feelings.forEach((reaction, index) => {
        const chip = this.button(memoryLabel(reaction), () => this.focusReaction(reaction), 'memory-reaction-chip');
        chip.style.setProperty?.('--reaction', reactionColor(reaction));
        chip.title = memory.moods_json
          ? `This merged memory carries ${reaction} from one of the memories it was made from. Show every ${reaction} memory.`
          : fromMood
          ? `${index ? 'Also in' : 'Steve’s mood held'} ${reaction} when this was saved. Show every ${reaction} memory.`
          : `${index ? 'Also felt' : 'Steve felt'} ${reaction} when this came up. Show every ${reaction} memory.`;
        chips.append(chip);
      });
      popup.append(chips);
    }
    popup.append(this.element('p', 'memory-popup-fact', memory.fact));
    // Hypotheses (Workshop 11): the playtest this deck belief is linked to, and Brad's verdict under the conditions tested.
    if (memory.hypothesis) {
      const h = memory.hypothesis;
      const verdict = h.verdict ? { supported: '✓ supported in play', refuted: '✗ refuted in play', testing: '⏳ still testing' }[h.verdict.verdict] : '🧪 untested in play';
      const tag = this.element('p', `memory-hypothesis-tag is-${h.verdict?.verdict ?? 'untested'}`, `🔬 Hypothesis ${h.id} · ${verdict}${h.verdict ? ` (revision ${h.verdict.revision}, ${h.verdict.games} games)` : ''}`);
      tag.title = 'Its evidence is on the Workshop’s 🔬 Playtests tab. A verdict holds under the conditions it judged.';
      popup.append(tag);
    }
    if (memory.guest) {
      const home = memory.guestDeck?.startsWith('workshop:') ? 'a Workshop deck’s memory' : memory.guestDeck ? `the ${memoryLabel(memory.guestDeck.replace(/^deck-/u, ''))} deck’s memory` : 'Steve’s general memory';
      popup.append(this.element('p', 'memory-popup-guest', `↗ Lives in ${home}; here because it’s linked to a memory here.`));
    }

    const mine = linksOf(this.links, memory.id);
    const section = this.element('section', 'memory-links');
    const merging = this.merges.filter(merge => merge.ids.includes(memory.id));
    for (const merge of merging) section.append(this.mergeRow(merge, { here: memory.id }));
    if (!mine.length && !merging.length) section.append(this.element('p', 'subtext', 'Not linked to anything yet.'));
    for (const { id: otherId, link } of mine) {
      const other = this.byId.get(otherId);
      const row = this.element('article', `memory-link-row${link.status === 'pending' ? ' is-pending' : ''}`);
      row.dataset.relation = link.relation;
      const phrase = link.from === memory.id
        ? `${RELATIONS[link.relation].label} →`
        : `← ${link.relation === 'related' ? 'related to' : `${RELATIONS[link.relation].label} this`}`;
      row.append(this.element('span', 'memory-link-relation', link.status === 'pending' ? `Suggested · ${phrase}` : phrase));
      row.append(this.button(other ? memoryTitle(other) : `Memory #${otherId}`, () => this.select(otherId), 'memory-link-title'));
      if (link.reason) row.append(this.element('p', 'subtext', link.reason));
      row.append(this.linkActions(link));
      section.append(row);
    }
    for (const old of this.replaced.filter(item => item.replacedBy === memory.id)) {
      const row = this.element('article', 'memory-link-row is-replaced');
      row.append(this.element('span', 'memory-link-relation', 'Replaced'), this.element('p', 'subtext', old.fact));
      section.append(row);
    }
    popup.append(section);

    const details = this.element('details', 'memory-popup-more');
    details.append(this.element('summary', '', 'Details'));
    this.renderDetails(details, memory, this.recallWindow);
    popup.append(details);
    this.placePopup();
  }

  // Drag the card by its top bar. Once moved, it stays where you put it until it's closed.
  startPopupDrag(event, head) {
    // Buttons in the header (close, expand) get their click; capturing the pointer for a drag would swallow it.
    if (event.button > 0 || event.target?.closest?.('.memory-popup-close, .memory-popup-expand')) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY, left: this.popupLeft || 0, top: this.popupTop || 0 };
    head.setPointerCapture?.(event.pointerId);
    head.classList.add('is-dragging');
    const move = moveEvent => this.movePopup(start.left + moveEvent.clientX - start.x, start.top + moveEvent.clientY - start.y);
    const end = () => {
      head.classList.remove('is-dragging');
      head.removeEventListener?.('pointermove', move);
      head.removeEventListener?.('pointerup', end);
      head.removeEventListener?.('pointercancel', end);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }

  movePopup(left, top) {
    const popup = this.ui.popup;
    const maxLeft = Math.max(8, (this.width || 0) - (popup.offsetWidth || 300) - 8);
    const maxTop = Math.max(8, (this.height || 0) - 48);
    this.popupLeft = Math.min(Math.max(8, left), maxLeft);
    this.popupTop = Math.min(Math.max(8, top), maxTop);
    popup.style.left = `${Math.round(this.popupLeft)}px`;
    popup.style.top = `${Math.round(this.popupTop)}px`;
    this.popupMoved = true;
  }

  // Keep the card beside its star, on whichever side has room.
  placePopup() {
    const popup = this.ui.popup;
    const moon = this.selectedDream != null ? this.moons.get(this.selectedDream) : null;
    const node = moon?.x != null ? moon : this.nodes.get(this.selected);
    if (popup.hidden || !node || !this.width) return;
    if (this.popupMoved) return;
    const { x, y } = this.toScreen(node);
    const width = popup.offsetWidth || 300;
    const height = popup.offsetHeight || 200;
    const gap = 22;
    const left = x + gap + width < this.width - 8 ? x + gap : Math.max(8, x - gap - width);
    const top = Math.min(Math.max(8, y - 40), Math.max(8, this.height - height - 8));
    if (left !== this.popupLeft || top !== this.popupTop) {
      popup.style.left = `${Math.round(left)}px`;
      popup.style.top = `${Math.round(top)}px`;
      this.popupLeft = left;
      this.popupTop = top;
    }
  }

  // ---- Link actions -----------------------------------------------------------------------

  async request(url, method, body, onError = message => { this.ui['link-status'].textContent = message; }) {
    try {
      const response = await fetch(url, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'That didn’t work. Try again.');
      await this.reload();
      return data;
    } catch (error) {
      onError(error.message);
      return null;
    }
  }

  review(link, decision) {
    return this.request(`/api/memory/links/${link.id}/review`, 'POST', { decision });
  }

  unlink(link) {
    return this.request(`/api/memory/links/${link.id}`, 'DELETE');
  }

  showLinkPass(pass, findingLinks) {
    const button = this.ui['find-links'];
    const status = this.ui['link-status'];
    clearTimeout(this.passTimer);
    if (pass?.running || findingLinks) {
      if (button) { button.disabled = true; button.classList.add('is-busy'); }
      status.textContent = pass?.running && !pass.whole && pass.total
        ? `Steve is looking for links and merges… ${pass.done} of ${pass.total} memories`
        : 'Steve is looking for links and merges…';
      this.passTimer = setTimeout(() => this.reload(), 2500);
      this.wasFinding = true;
      return;
    }
    if (button) { button.disabled = false; button.classList.remove('is-busy'); }
    if (!this.wasFinding || !pass) return;
    this.wasFinding = false;
    if (pass.error) { status.textContent = pass.error; return; }
    const found = [pass.added && `${pass.added} ${pass.added === 1 ? 'link' : 'links'}`, pass.merges && `${pass.merges} ${pass.merges === 1 ? 'merge' : 'merges'}`].filter(Boolean);
    status.textContent = found.length ? `Steve found ${found.join(' and ')} to review below.` : 'Steve looked, and found nothing new worth linking or merging.';
    if (found.length) this.sparkleSky(60);
  }

  // A shower of sparkles across the sky.
  sparkleSky(count) {
    if (this.reduced || !this.nodes.size) return;
    const nodes = [...this.nodes.values()];
    for (let index = 0; index < 8; index++) {
      const node = nodes[Math.floor(Math.random() * nodes.length)];
      this.burst(node.x, node.y, Math.ceil(count / 8));
    }
    this.syncLoop();
  }

  async reviewMerge(merge, decision) {
    if (decision === 'approved') {
      // Gather the stars before the merged one takes their place.
      for (const id of merge.ids) {
        const node = this.nodes.get(id);
        if (node) this.burst(node.x, node.y, 14);
      }
    }
    const data = await this.request(`/api/memory/merges/${merge.id}/review`, 'POST', { decision }, message => {
      this.ui['link-status'].textContent = message;
    });
    if (data?.merge?.merged) {
      this.mergedInto = data.merge.merged.id;
      this.ui['link-status'].textContent = `Merged ${merge.ids.length} memories into one. Everything they carried came along.`;
      await this.reload();
    }
    return data;
  }

  // ---- Camera -----------------------------------------------------------------------------

  approvalPoint(id) {
    const node = this.nodes.get(id);
    if (!node || !this.visible || this.view !== 'map' || this.canvas.closest('[hidden]')) return null;
    const rect = this.canvas.getBoundingClientRect();
    const { x, y } = this.toScreen(node);
    const screenX = rect.left + x;
    const screenY = rect.top + y;
    if (x < 0 || x > rect.width || y < 0 || y > rect.height ||
        screenX < 0 || screenX > innerWidth || screenY < 0 || screenY > innerHeight) return null;
    return { x: screenX, y: screenY };
  }

  toScreen(node) {
    const { x, y, scale } = this.camera;
    return { x: this.width / 2 + (node.x - x) * scale, y: this.height / 2 + (node.y - y) * scale };
  }

  toWorld(sx, sy) {
    const { x, y, scale } = this.camera;
    return { x: x + (sx - this.width / 2) / scale, y: y + (sy - this.height / 2) / scale };
  }

  fit(instant = false) {
    const camera = this.camera;
    camera.manual = false;
    this.ui.fit.hidden = true;
    if (!this.width || !this.nodes.size) return;
    const xs = [...this.nodes.values()].map(node => node.x);
    const ys = [...this.nodes.values()].map(node => node.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    camera.tx = (minX + maxX) / 2;
    camera.ty = (minY + maxY) / 2;
    // One zoom step further out than a snug fit, so the sky has room to breathe (Brad, 2026-12-09).
    camera.tscale = Math.min(1.8, (this.width - 260) / Math.max(1, maxX - minX), (this.height - 130) / Math.max(1, maxY - minY)) / 1.3;
    if (instant || this.reduced) Object.assign(camera, { x: camera.tx, y: camera.ty, scale: camera.tscale });
    this.dirty = true;
  }

  takeCamera() {
    this.camera.manual = true;
    this.ui.fit.hidden = false;
  }

  zoom(factor, around) {
    const camera = this.camera;
    const focus = around || { x: this.width / 2, y: this.height / 2 };
    const before = this.toWorld(focus.x, focus.y);
    camera.scale = camera.tscale = Math.min(4, Math.max(0.2, camera.scale * factor));
    const after = this.toWorld(focus.x, focus.y);
    camera.x = camera.tx = camera.x + before.x - after.x;
    camera.y = camera.ty = camera.y + before.y - after.y;
    this.takeCamera();
    this.dirty = true;
    this.placePopup();
  }

  centerOn(node) {
    this.camera.tx = node.x;
    this.camera.ty = node.y;
  }

  // ---- Pointer ----------------------------------------------------------------------------

  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  nodeAt(point) {
    let best = null;
    let distance = Infinity;
    for (const node of this.nodes.values()) {
      const screen = this.toScreen(node);
      const d = Math.hypot(screen.x - point.x, screen.y - point.y);
      if (d < Math.max(14, this.radius(node) * 2) && d < distance) {
        distance = d;
        best = node;
      }
    }
    return best;
  }

  /** The dream whose moon is under the pointer, if dreams are showing. */
  dreamAt(point) {
    if (!this.showDreams) return null;
    let best = null;
    let distance = Infinity;
    for (const [id, moon] of this.moons) {
      if (moon.x == null) continue;
      const screen = this.toScreen(moon);
      const d = Math.hypot(screen.x - point.x, screen.y - point.y);
      if (d < this.moonRadius() * 1.5 && d < distance) {
        distance = d;
        best = id;
      }
    }
    return best;
  }

  moonRadius() {
    return Math.max(17, Math.min(30, 22 * this.camera.scale));
  }

  pointerDown(event) {
    const point = this.point(event);
    const dream = this.dreamAt(point);
    const node = dream ? null : this.nodeAt(point);
    this.drag = { start: point, last: point, node, dream, moved: false };
    if (node) node.pinned = true;
    this.canvas.setPointerCapture?.(event.pointerId);
  }

  pointerMove(event) {
    const point = this.point(event);
    const drag = this.drag;
    if (drag) {
      if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) > 4) drag.moved = true;
      if (drag.moved && drag.node) {
        const world = this.toWorld(point.x, point.y);
        drag.node.x = world.x;
        drag.node.y = world.y;
        this.heat = Math.max(this.heat, 0.35);
      } else if (drag.moved) {
        this.camera.x = this.camera.tx = this.camera.x - (point.x - drag.last.x) / this.camera.scale;
        this.camera.y = this.camera.ty = this.camera.y - (point.y - drag.last.y) / this.camera.scale;
        this.takeCamera();
      }
      drag.last = point;
      this.dirty = true;
      this.syncLoop();
      return;
    }
    const dream = this.dreamAt(point);
    const node = dream ? null : this.nodeAt(point);
    const id = node?.id ?? null;
    if (id !== this.hover || (dream ?? null) !== this.hoverDream) {
      this.hover = id;
      this.hoverDream = dream ?? null;
      this.dirty = true;
    }
    this.canvas.style.cursor = node || dream != null ? 'pointer' : 'grab';
  }

  pointerUp() {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.node) drag.node.pinned = false;
    if (drag.moved) return;
    if (drag.dream != null) return this.selectDream(drag.dream === this.selectedDream ? null : drag.dream);
    if (drag.node) this.select(drag.node.id === this.selected ? null : drag.node.id);
    else this.select(null);
  }

  wheel(event) {
    // Plain scrolling keeps scrolling the page; pinch and Ctrl+scroll zoom the sky.
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    this.zoom(Math.exp(-event.deltaY * 0.0025), this.point(event));
  }

  // ---- Painting ---------------------------------------------------------------------------

  resize() {
    if (!this.ctx) return;
    const rect = this.ui.sky.getBoundingClientRect?.();
    if (!rect?.width) return;
    const ratio = globalThis.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * ratio);
    this.canvas.height = Math.round(rect.height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!this.camera.manual) this.fit(true);
    this.dirty = true;
    this.syncLoop();
  }

  syncLoop() {
    const run = this.ctx && this.visible && this.view === 'map' && this.document.visibilityState !== 'hidden';
    if (run && !this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(time => this.tick(time));
    } else if (!run && this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  tick(time) {
    this.frame = null;
    const dt = Math.min(0.05, (time - this.last) / 1000);
    this.last = time;
    this.time = (this.time || 0) + dt;
    if (this.heat > 0.01) {
      stepLayout(this.nodes, this.springs || this.links, this.heat, this.reactions, this.sides);
      this.heat *= 0.985;
      if (!this.camera.manual) this.fit();
      this.dirty = true;
    }
    if (!this.reduced || this.dirty) this.paint(dt);
    this.dirty = false;
    this.syncLoop();
  }

  radius(node) {
    // Memories with no approved link are small stardust; linked ones grow with their links.
    // Stars shrink as you zoom out, so a far view of a full sky shows gaps between them instead of one white blur.
    const degree = this.degree(node.id);
    const zoom = Math.min(1, Math.max(0.5, Math.sqrt(this.camera.scale)));
    return (degree ? Math.min(13, 5.5 + Math.sqrt(degree) * 2.4) : 3.2) * zoom * (node.id === this.selected ? 1.35 : 1);
  }

  celebrate(link) {
    const a = this.nodes.get(link.from);
    const b = this.nodes.get(link.to);
    if (!a || !b) return;
    for (let step = 0; step <= 1; step += 0.25) this.burst(a.x + (b.x - a.x) * step, a.y + (b.y - a.y) * step, 10);
  }

  burst(x, y, count) {
    if (this.reduced) return;
    for (let index = 0; index < count; index++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 40 + Math.random() * 140;
      this.bursts.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 1,
        color: Math.random() < 0.5 ? '#ffa5dc' : '#c9a6ff' });
    }
  }

  sparkle(x, y, radius, color, alpha) {
    const ctx = this.ctx;
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let index = 0; index < 8; index++) {
      const r = index % 2 ? radius * 0.26 : radius;
      const angle = index * Math.PI / 4;
      ctx.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    }
    ctx.fill();
  }

  /** The points of one constellation on screen, with its center and reach. */
  constellation(screen, side) {
    const points = [...this.sides].filter(([id, s]) => s === side && screen.has(id)).map(([id]) => screen.get(id));
    if (!points.length) return null;
    const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    const reach = Math.max(...points.map(p => Math.hypot(p.x - x, p.y - y)));
    return { points, x, y, reach };
  }

  /** Each constellation sits in its own nebula, breathing slowly. */
  paintNebulae(screen, t) {
    const ctx = this.ctx;
    for (const [side, inner, outer] of [['user', 'rgba(120, 170, 255, 0.20)', 'rgba(150, 90, 220, 0.08)'],
      ['steve', 'rgba(255, 200, 120, 0.20)', 'rgba(255, 110, 190, 0.08)']]) {
      const group = this.constellation(screen, side);
      if (!group) continue;
      const breathe = this.reduced ? 1 : 1 + 0.04 * Math.sin(t * 0.6 + (side === 'steve' ? 2 : 0));
      const radius = (group.reach + 70 * this.camera.scale) * 1.15 * breathe;
      const glow = ctx.createRadialGradient(group.x, group.y, 0, group.x, group.y, radius);
      glow.addColorStop(0, inner);
      glow.addColorStop(0.55, outer);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(group.x, group.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Resting memories are faint, far-off stars scattered across the sky, each in its own spot. They brighten to a soft
   * lilac while their card is open.
   */
  paintResting(t) {
    if (!this.retired.length) return;
    const ctx = this.ctx;
    const open = this.showResting;
    for (const memory of this.retired) {
      const seed = memory.id * 2654435761 % 4294967296;
      const x = (seed % 1000) / 1000 * this.width;
      const y = (Math.floor(seed / 1000) % 1000) / 1000 * this.height;
      const twinkle = this.reduced ? 0.5 : 0.5 + 0.5 * Math.sin(t * 0.9 + memory.id);
      ctx.globalAlpha = open ? 0.45 + 0.35 * twinkle : 0.12 + 0.1 * twinkle;
      ctx.fillStyle = open ? '#d9c8ff' : '#9a90b8';
      ctx.beginPath();
      ctx.arc(x, y, open ? 2.2 : 1.3, 0, Math.PI * 2);
      ctx.fill();
      if (open) {
        ctx.globalAlpha = 0.12 * twinkle;
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** A soft title under each constellation: About you, About Steve (or Deck memory in deck scope). */
  paintRegions(screen, lit) {
    const ctx = this.ctx;
    const regions = this.scope?.deckId
      ? [['deck', 'Deck memory', STEVE_CORE]]
      : [['user', 'About you', '#bae6fd'], ['steve', 'About Steve', STEVE_CORE]];
    for (const [side, text, color] of regions) {
      // Placed under the whole constellation, so a chosen star doesn't pull its title away.
      const points = [...this.sides].filter(([id, s]) => s === side && screen.has(id) && this.matching.has(id) && lit(id) > 0).map(([id]) => screen.get(id));
      if (!points.length) continue;
      const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
      const y = Math.max(...points.map(p => p.y)) + 44;
      ctx.font = '700 12px "Trebuchet MS", ui-rounded, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = color;
      ctx.fillText(text.toUpperCase().split('').join(' '), x, Math.min(this.height - 44, y));
    }
    ctx.globalAlpha = 1;
  }

  curve(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return { cx: (a.x + b.x) / 2 - dy * 0.12, cy: (a.y + b.y) / 2 + dx * 0.12 };
  }

  paint(dt) {
    const ctx = this.ctx;
    const { width, height } = this;
    if (!width) return;
    const t = this.time;
    const camera = this.camera;
    const ease = this.reduced ? 1 : 1 - Math.exp(-dt * 4);
    camera.x += (camera.tx - camera.x) * ease;
    camera.y += (camera.ty - camera.y) * ease;
    camera.scale += (camera.tscale - camera.scale) * ease;

    const feeling = this.reactionFocus;
    const kindred = reactions => [...this.nodes.keys()].filter(id => (this.reactions.get(id) || []).some(reaction => reactions.includes(reaction)));
    // A chosen star lights its own little world: itself, its links and any memory it may merge with.
    // Memories that share one of its feelings glow softly, without labels.
    const chosenDream = this.showDreams ? this.dreamById(this.selectedDream) : null;
    const world = chosenDream ? new Set(chosenDream.memoryIds) : this.selected != null
      ? new Set([this.selected, ...linksOf(this.links, this.selected).map(item => item.id),
        ...this.merges.filter(merge => merge.ids.includes(this.selected)).flatMap(merge => merge.ids)])
      : null;
    const kin = this.selected != null ? new Set(kindred(this.reactions.get(this.selected) || [])) : null;
    const focus = world || (feeling ? new Set(kindred([feeling])) : null);
    const lit = id => (!focus || focus.has(id) ? 1 : kin?.has(id) ? 0.42 : 0.14) * (this.matching.has(id) ? 1 : 0.22);
    const screen = new Map([...this.nodes].map(([id, node]) => [id, this.toScreen(node)]));

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#120d18';
    ctx.fillRect(0, 0, width, height);
    const glowAt = this.selected != null ? screen.get(this.selected) : { x: width / 2, y: height / 2 };
    const tint = feeling ? reactionColor(feeling) : null;
    const nebula = ctx.createRadialGradient(glowAt.x, glowAt.y, 0, width / 2, height / 2, Math.max(width, height) * 0.75);
    nebula.addColorStop(0, tint ? `${tint}40` : 'rgba(150, 60, 140, 0.38)');
    nebula.addColorStop(0.45, 'rgba(70, 40, 110, 0.2)');
    nebula.addColorStop(1, 'rgba(18, 13, 24, 0)');
    ctx.fillStyle = nebula;
    ctx.fillRect(0, 0, width, height);
    for (const star of this.stars) {
      const alpha = this.reduced ? 0.5 : 0.2 + 0.6 * Math.abs(Math.sin(t * star.speed + star.phase));
      const sx = ((star.x * width - camera.x * 0.08) % width + width) % width;
      const sy = ((star.y * height - camera.y * 0.08) % height + height) % height;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#ffeefe';
      ctx.beginPath();
      ctx.arc(sx, sy, star.r, 0, Math.PI * 2);
      ctx.fill();
      if (star.r > 1.25 && alpha > 0.72) this.sparkle(sx, sy, 4, '#ffffff', alpha * 0.5);
    }

    ctx.globalCompositeOperation = 'lighter';
    this.paintNebulae(screen, t);
    this.paintResting(t);

    // Feeling threads: memories Steve made while feeling the same way, joined in that color.
    // Drawn only on demand: a chosen star reaches its nearest kin, a chosen feeling draws its whole constellation.
    const offset = new Map();
    const threads = this.selected != null || feeling
      ? feelingThreads(screen, this.reactions, { selected: this.selected, feeling, spokes: FEELING_SPOKES }).filter(thread => thread.lit)
      : [];
    for (const thread of threads) {
      // Only links cross the gap between constellations, unless you're looking at one star's feelings.
      if (!thread.lit && this.sides.get(thread.a) !== this.sides.get(thread.b)) continue;
      const a = screen.get(thread.a);
      const b = screen.get(thread.b);
      const color = reactionColor(thread.reaction);
      const filtered = this.matching.has(thread.a) && this.matching.has(thread.b) ? 1 : 0.3;
      const shown = filtered;
      if (shown < 0.03) continue;
      // Two feelings between the same pair bow apart so both colors show.
      const pair = thread.a < thread.b ? `${thread.a}:${thread.b}` : `${thread.b}:${thread.a}`;
      const lane = offset.get(pair) || 0;
      offset.set(pair, lane + 1);
      const bow = lane ? (lane % 2 ? 0.1 : -0.1) : 0;
      const cx = (a.x + b.x) / 2 - (b.y - a.y) * bow;
      const cy = (a.y + b.y) / 2 + (b.x - a.x) * bow;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
      ctx.globalAlpha = (thread.lit ? 0.2 : 0.1) * shown;
      ctx.lineWidth = thread.lit ? 7 : 5;
      ctx.stroke();
      ctx.globalAlpha = (thread.lit ? 0.81 : 0.57) * shown;
      ctx.lineWidth = thread.lit ? 1.4 : 1;
      ctx.stroke();
      if (!this.reduced && shown > 0.3) {
        const seed = thread.a * 7919 + thread.b * 104729 + thread.reaction.length;
        const f = (t * (thread.lit ? 0.32 : 0.16) + hash(seed)) % 1;
        const u = 1 - f;
        this.sparkle(u * u * a.x + 2 * u * f * cx + f * f * b.x, u * u * a.y + 2 * u * f * cy + f * f * b.y,
          thread.lit ? 3 : 2.2, color, Math.sin(f * Math.PI) * shown);
      }
    }

    // Lay the relationship strokes over the reaction threads so their colors stay distinct.
    ctx.globalCompositeOperation = 'source-over';
    // With nothing picked, links are thin quiet threads so the stars read first; a chosen star or feeling lights its
    // own links with full glow and glitter.
    for (const link of this.links) {
      if (this.hiddenRelations.has(link.relation)) continue;
      const a = screen.get(link.from);
      const b = screen.get(link.to);
      if (!a || !b) continue;
      const touches = focus && (feeling ? focus.has(link.from) && focus.has(link.to) : link.from === this.selected || link.to === this.selected);
      const quiet = !focus;
      // About 30% brighter than the calm pass (Brad, 2026-12-10: 0.34 was a touch too quiet).
      const alpha = (focus ? (touches ? 1 : 0.07) : 0.44) * Math.min(this.matching.has(link.from) ? 1 : 0.3, this.matching.has(link.to) ? 1 : 0.3);
      const { color } = RELATIONS[link.relation];
      const bend = this.curve(a, b);
      const approved = link.status === 'approved';
      ctx.strokeStyle = color;
      ctx.setLineDash(approved ? [] : [4, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(bend.cx, bend.cy, b.x, b.y);
      if (approved && !quiet) {
        ctx.globalAlpha = (touches ? 0.32 : 0.3) * alpha;
        ctx.lineWidth = touches ? 10 : 7;
        ctx.stroke();
      }
      ctx.globalAlpha = (approved ? 0.96 : 0.82) * alpha;
      ctx.lineWidth = quiet ? 1.1 : approved ? (touches ? 2.6 : 1.9) : 1.6;
      ctx.stroke();
      const rate = touches ? 14 : focus ? 0 : 0.65;
      if (approved && !this.reduced && this.glitter.length < MAX_GLITTER && Math.random() < dt * rate) {
        const forward = link.relation !== 'related' || Math.random() < 0.5;
        this.glitter.push({ link, t: 0, speed: 0.22 + Math.random() * 0.3, forward, size: 1.4 + Math.random() * 2.2, color });
      }
    }
    ctx.setLineDash([]);

    // A suggested merge: a dashed, slowly turning ring around the memories that say the same thing.
    for (const merge of this.merges) {
      const points = merge.ids.map(id => screen.get(id)).filter(Boolean);
      if (points.length < 2) continue;
      const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
      const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
      const radius = Math.max(...points.map(p => Math.hypot(p.x - cx, p.y - cy))) + 16;
      const touches = merge.ids.includes(this.selected);
      const alpha = focus ? (touches ? 1 : 0.12) : 0.75;
      ctx.strokeStyle = MERGE_COLOR;
      ctx.lineWidth = touches ? 2.2 : 1.5;
      ctx.setLineDash([3, 7]);
      ctx.lineDashOffset = this.reduced ? 0 : -t * 12;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      ctx.globalAlpha = 0.22 * alpha;
      ctx.lineWidth = touches ? 9 : 6;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      if (!this.reduced) {
        const angle = t * 0.7 + merge.id;
        this.sparkle(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, touches ? 5 : 3.5, MERGE_COLOR, alpha);
      }
    }
    ctx.globalCompositeOperation = 'lighter';

    const live = new Set(this.links.filter(link => !this.hiddenRelations.has(link.relation)));
    this.glitter = this.glitter.filter(spark => spark.t < 1 && live.has(spark.link));
    for (const spark of this.glitter) {
      spark.t += spark.speed * dt;
      const from = screen.get(spark.link.from);
      const to = screen.get(spark.link.to);
      if (!from || !to) continue;
      const [a, b] = spark.forward ? [from, to] : [to, from];
      const bend = this.curve(from, to);
      const u = 1 - spark.t;
      const x = u * u * a.x + 2 * u * spark.t * bend.cx + spark.t * spark.t * b.x;
      const y = u * u * a.y + 2 * u * spark.t * bend.cy + spark.t * spark.t * b.y;
      const touches = focus && (feeling ? focus.has(spark.link.from) && focus.has(spark.link.to) : spark.link.from === this.selected || spark.link.to === this.selected);
      this.sparkle(x + Math.sin(spark.t * 38) * 2, y, spark.size * 2, spark.color, Math.sin(spark.t * Math.PI) * (focus && !touches ? 0.1 : 1));
    }

    // Memories a correction replaced orbit their replacement as faint gold ghosts.
    if (this.selected != null) {
      const center = screen.get(this.selected);
      const ghosts = this.replaced.filter(item => item.replacedBy === this.selected);
      ghosts.forEach((ghost, index) => {
        const angle = t * 0.4 + (index / ghosts.length) * Math.PI * 2;
        const x = center.x + Math.cos(angle) * 34;
        const y = center.y + Math.sin(angle) * 34;
        ctx.strokeStyle = REPLACED_COLOR;
        ctx.globalAlpha = 0.58;
        ctx.setLineDash([2, 4]);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(center.x, center.y);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.setLineDash([]);
        this.sparkle(x, y, 5, REPLACED_COLOR, 0.7);
      });
    }

    const moonScreen = this.showDreams ? this.placeMoons(dt) : new Map();
    this.paintDreamThreads(screen, moonScreen, t, focus);

    for (const [id, node] of this.nodes) {
      const { x, y } = screen.get(id);
      const alpha = lit(id) * Math.min(1, ((t - (node.born || 0)) * 1.5) || 1);
      if (alpha < 0.02) continue;
      const isSelected = id === this.selected;
      const hovered = this.hover === id;
      const r = this.radius(node);
      const pulse = this.reduced ? 1 : 1 + 0.08 * Math.sin(t * 2 + hash(id) * 6);
      const [primary, secondary] = this.reactions.get(id) || [];
      const color = reactionColor(primary);
      const loner = !this.degree(id);
      const guest = this.byId.get(id)?.guest;
      // A soft glow, about 30% richer than the calm pass (Brad, 2026-12-10), still small enough that neighbours don't add up to white.
      const glow = r * (hovered || isSelected ? 4 : loner ? 2 : 2.4) * pulse;
      const halo = ctx.createRadialGradient(x, y, 0, x, y, glow);
      halo.addColorStop(0, hovered || isSelected ? color : `${color}e6`);
      halo.addColorStop(0.35, hovered || isSelected ? `${color}4d` : `${color}33`);
      halo.addColorStop(1, `${color}00`);
      ctx.globalAlpha = alpha * (loner && !hovered && !isSelected ? 0.6 : 1) * (guest && !hovered && !isSelected ? 0.55 : 1);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, glow, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = alpha;
      if (secondary && secondary !== primary) {
        // The second feeling is a tiny glint that orbits the star.
        const angle = (this.reduced ? 0 : t * 0.9) + hash(id) * Math.PI * 2;
        const orbit = r * 1.7 + 2;
        this.sparkle(x + Math.cos(angle) * orbit, y + Math.sin(angle) * orbit, Math.max(2.4, r * 0.42), reactionColor(secondary), alpha * 0.9);
        ctx.globalAlpha = alpha;
      }
      if (guest) {
        // A guest from another view wears a slow dashed ring, a visitor rather than one of this sky's own.
        ctx.save();
        ctx.strokeStyle = '#d9b8ff';
        ctx.globalAlpha = alpha * 0.7;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 4]);
        ctx.lineDashOffset = this.reduced ? 0 : -t * 6;
        ctx.beginPath();
        ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        ctx.globalAlpha = alpha;
      }
      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = alpha * 0.6;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, r * 2.3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = alpha;
      }
      const steve = this.sides.get(id) === 'steve' || this.sides.get(id) === 'deck';
      ctx.fillStyle = steve ? STEVE_CORE : '#fff3ff';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.4, r * 0.42), 0, Math.PI * 2);
      ctx.fill();
      if (steve) {
        // Two little cat ears catch the light on Steve's own memories.
        const ear = Math.max(2.2, r * 0.5);
        ctx.globalAlpha = alpha * 0.9;
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(x + dir * ear * 0.35, y - ear * 0.55);
          ctx.lineTo(x + dir * ear * 1.05, y - ear * 1.75);
          ctx.lineTo(x + dir * ear * 1.15, y - ear * 0.45);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = alpha;
      }
      this.sparkle(x, y, r * 1.35 * pulse, '#ffffff', alpha * (this.reduced ? 0.3 : 0.29 + 0.26 * Math.sin(t * 3 + hash(id) * 9)));
    }

    this.paintMoons(moonScreen, t, focus);

    this.bursts = this.bursts.filter(spark => spark.life > 0);
    for (const spark of this.bursts) {
      spark.x += spark.vx * dt / camera.scale;
      spark.y += spark.vy * dt / camera.scale;
      spark.vx *= 1 - dt * 2.2;
      spark.vy *= 1 - dt * 2.2;
      spark.life -= dt * 0.9;
      const at = this.toScreen(spark);
      this.sparkle(at.x, at.y, 3.5, spark.color, spark.life);
    }

    ctx.globalCompositeOperation = 'source-over';
    this.paintRegions(screen, lit);
    const labelAll = this.nodes.size <= LABEL_ALL_UNDER;
    const placed = [];
    for (const [id, node] of this.nodes) {
      const show = this.hover === id || this.selected === id || (this.showLabels && (labelAll || world?.has(id)));
      const alpha = lit(id);
      if (!show || alpha < 0.15) continue;
      const memory = this.byId.get(id);
      if (!memory) continue;
      const { x, y } = screen.get(id);
      const text = clip(`${memory.guest ? '↗ ' : ''}${memoryTitle(memory)}`);
      const big = id === this.selected;
      ctx.font = `${big ? 15 : 12}px "Trebuchet MS", ui-rounded, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      const w = ctx.measureText(text).width + 14;
      const h = big ? 22 : 19;
      let top = y + this.radius(node) * 1.9 + 4;
      // Labels of stars that sit close together step down instead of overlapping.
      while (placed.some(box => Math.abs(box.x - x) < (box.w + w) / 2 && top < box.top + box.h + 2 && top + h > box.top - 2)) top += 4;
      placed.push({ x, w, top, h });
      ctx.globalAlpha = Math.min(1, alpha + (this.hover === id ? 0.4 : 0));
      ctx.fillStyle = 'rgba(20, 16, 27, 0.78)';
      ctx.beginPath();
      ctx.roundRect?.(x - w / 2, top, w, h, 9);
      ctx.fill();
      ctx.fillStyle = big ? '#ffd6ef' : '#fff3ff';
      ctx.fillText(text, x, top + (big ? 16 : 13.5));
    }
    this.paintMoonLabels(moonScreen, focus);
    ctx.globalAlpha = 1;
    this.placePopup();
  }

  /** Moves each moon toward its place among its memories; a new one swoops in like a shooting star. Returns screen points. */
  placeMoons(dt) {
    const screen = new Map();
    const wanted = this.dreams.map(dream => ({ dream, target: moonTarget(dream.memoryIds, this.nodes) })).filter(item => item.target);
    const spread = spreadMoons(wanted.map(item => item.target));
    const targets = new Map(wanted.map((item, index) => [item.dream.id, spread[index]]));
    this.dreams.forEach(dream => {
      const moon = this.moons.get(dream.id);
      const target = targets.get(dream.id);
      if (!moon || !target) return;
      if (moon.x == null || this.reduced) Object.assign(moon, target);
      else {
        const ease = 1 - Math.exp(-dt * 3);
        moon.x += (target.x - moon.x) * ease;
        moon.y += (target.y - moon.y) * ease;
      }
      let at = { x: moon.x, y: moon.y };
      moon.arriving = 0;
      if (moon.arriveAt != null) {
        const f = Math.min(1, ((this.time || 0) - moon.arriveAt) / ARRIVAL_SECONDS);
        if (f >= 1) {
          moon.arriveAt = null;
          this.burst(moon.x, moon.y, 70);
        } else {
          const e = 1 - (1 - f) ** 3;
          const from = { x: moon.x + 520 / this.camera.scale, y: moon.y - 380 / this.camera.scale };
          at = { x: from.x + (moon.x - from.x) * e, y: from.y + (moon.y - from.y) * e };
          moon.arriving = 1 - f;
          if (Math.random() < 0.9) this.bursts.push({ x: at.x, y: at.y, vx: (Math.random() - 0.5) * 30, vy: (Math.random() - 0.5) * 30, life: 0.7,
            color: Math.random() < 0.5 ? '#fff3c4' : '#c9a6ff' });
        }
      }
      screen.set(dream.id, { ...this.toScreen(at), dream, moon });
    });
    return screen;
  }

  dreamLit(dream, focus) {
    const chosen = this.selectedDream === dream.id || this.hoverDream === dream.id;
    if (chosen) return 1;
    if (this.selectedDream != null) return 0.3;
    if (this.selected != null) return dream.memoryIds.includes(this.selected) ? 1 : 0.3;
    if (focus) return dream.memoryIds.some(id => focus.has(id)) ? 0.8 : 0.3;
    return 0.85;
  }

  /** Silver threads from each moon to the memories it was dreamed from; memories flow up them when it's chosen. */
  paintDreamThreads(screen, moons, t, focus) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    for (const { x, y, dream, moon } of moons.values()) {
      const chosen = this.selectedDream === dream.id || this.hoverDream === dream.id;
      const fade = (1 - (moon.arriving || 0)) * (chosen ? 1 : this.dreamLit(dream, focus) * (focus ? 0.4 : 1));
      for (const id of dream.memoryIds) {
        const star = screen.get(id);
        if (!star) continue;
        ctx.strokeStyle = DREAM_THREAD;
        ctx.setLineDash(chosen ? [] : [2, 6]);
        ctx.lineDashOffset = this.reduced ? 0 : -t * 8;
        ctx.globalAlpha = (chosen ? 0.65 : 0.16) * fade;
        ctx.lineWidth = chosen ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(star.x, star.y);
        ctx.lineTo(x, y);
        ctx.stroke();
        if (chosen) {
          ctx.globalAlpha = 0.14 * fade;
          ctx.lineWidth = 6;
          ctx.stroke();
          if (!this.reduced) {
            for (const lane of [0, 0.5]) {
              const f = (t * 0.38 + hash(id * 31 + dream.id) + lane) % 1;
              this.sparkle(star.x + (x - star.x) * f, star.y + (y - star.y) * f, 2.6, '#fff3ff', Math.sin(f * Math.PI) * fade);
            }
          }
        }
      }
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  /** Each dream is a crescent moon with a soft halo in the feeling of its memories, glinting as it breathes. */
  paintMoons(moons, t, focus) {
    const ctx = this.ctx;
    for (const { x, y, dream, moon } of moons.values()) {
      const chosen = this.selectedDream === dream.id || this.hoverDream === dream.id;
      const alpha = this.dreamLit(dream, focus);
      const color = reactionColor(moon.feeling);
      const breathe = this.reduced ? 1 : 1 + 0.05 * Math.sin(t * 1.3 + dream.id);
      const r = this.moonRadius() * (chosen ? 1.18 : 1) * breathe * (1 + (moon.arriving || 0) * 0.4);
      ctx.globalCompositeOperation = 'lighter';
      const halo = ctx.createRadialGradient(x, y, r * 0.3, x, y, r * (chosen ? 5 : 3.8));
      halo.addColorStop(0, `${color}88`);
      halo.addColorStop(0.4, 'rgba(201, 166, 255, 0.22)');
      halo.addColorStop(1, 'rgba(201, 166, 255, 0)');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, r * (chosen ? 5 : 3.8), 0, Math.PI * 2);
      ctx.fill();
      // Little stars orbit the moon.
      for (let index = 0; index < 3; index++) {
        const angle = (this.reduced ? 0 : t * (0.5 + index * 0.17)) + index * 2.1 + dream.id;
        const orbit = r * (1.7 + index * 0.28);
        this.sparkle(x + Math.cos(angle) * orbit, y + Math.sin(angle) * orbit * 0.7, 2.4 + index * 0.6,
          index === 1 ? color : '#fff3ff', alpha * (0.5 + 0.4 * Math.sin(t * 2.4 + index * 2)));
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      // The shadowed side keeps a faint glow, like earthshine.
      ctx.globalAlpha = alpha * 0.22;
      ctx.fillStyle = '#b9a2ff';
      ctx.fill();
      const shimmer = this.reduced ? 0 : Math.sin(t * 0.8 + dream.id) * 0.12;
      const body = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
      body.addColorStop(0, '#fff8dc');
      body.addColorStop(Math.max(0.05, 0.38 + shimmer), '#ffd6ef');
      body.addColorStop(Math.min(0.95, 0.72 + shimmer), '#d9c8ff');
      body.addColorStop(1, color);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.arc(x + r * 0.46, y - r * 0.3, r * 0.86, 0, Math.PI * 2);
      ctx.fill('evenodd');
      ctx.restore();
      // A glint at each tip of the crescent.
      ctx.globalCompositeOperation = 'lighter';
      const glint = alpha * (this.reduced ? 0.6 : 0.45 + 0.4 * Math.sin(t * 3 + dream.id * 5));
      this.sparkle(x - r * 0.15, y - r * 0.95, r * 0.42, '#ffffff', glint);
      this.sparkle(x + r * 0.62, y + r * 0.72, r * 0.32, '#ffffff', glint * 0.8);
      if (chosen) {
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, r * 1.45, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Labels go on in order of importance (the chosen moon, the hovered one, then the brightest), each above its moon
   * or, if that spot is taken, below it. A label with no free spot waits until its moon is hovered, so they never pile up.
   */
  paintMoonLabels(moons, focus) {
    const ctx = this.ctx;
    const taken = [];
    const rank = ({ dream }) => (this.selectedDream === dream.id ? 3 : this.hoverDream === dream.id ? 2 : this.dreamLit(dream, focus));
    for (const { x, y, dream, moon } of [...moons.values()].sort((a, b) => rank(b) - rank(a))) {
      const alpha = this.dreamLit(dream, focus) * (1 - (moon.arriving || 0));
      if (alpha < 0.15) continue;
      if (!this.showLabels && this.selectedDream !== dream.id && this.hoverDream !== dream.id) continue;
      const big = this.selectedDream === dream.id;
      const text = `🌙 ${clip(dream.title)}`;
      ctx.font = `italic ${big ? 14 : 12}px "Trebuchet MS", ui-rounded, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      const w = ctx.measureText(text).width + 16;
      const h = big ? 22 : 19;
      const reach = this.moonRadius() * 1.6 + 4;
      const spots = [y - reach - h, y + reach].map(top => ({ x: x - w / 2, y: top, w, h }));
      const spot = spots.find(rect => !taken.some(other => rectsTouch(rect, other)));
      if (!spot) continue;
      taken.push(spot);
      const top = spot.y;
      ctx.globalAlpha = Math.min(1, alpha + (this.hoverDream === dream.id ? 0.3 : 0));
      ctx.fillStyle = 'rgba(32, 20, 48, 0.82)';
      ctx.beginPath();
      ctx.roundRect?.(x - w / 2, top, w, h, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(203, 184, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = big ? '#fff1c9' : '#e9dcff';
      ctx.fillText(text, x, top + (big ? 15.5 : 13.5));
    }
  }
}
