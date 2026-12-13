import { AFFECT_STATS } from './steve-sidebar.js';
import { MOOD_COLORS } from './mood-prism.js';
import { DISPLACED_REASONS, recallBreakdown } from './recall-breakdown.js';

const criteria = {
  appraisal: 'Reaction fit', recall: 'Memory helped', expression: 'Expression fit',
  mood: 'Mood stayed consistent', repetition: 'Avoided repetition',
};
const ratings = { worked: 'Worked', needs_work: 'Needs work', not_observed: 'Not observed' };
const title = value => String(value || '—').replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
const count = (value, suffix = '') => value == null ? '—' : value.toLocaleString() + suffix;
const turnLabel = number => `Turn #${number}`;
const localDate = time => new Date(time).toLocaleString();
const seconds = ms => `${Math.round(ms / 100) / 10} s`;

// Body parts in the order the timeline stacks them, top to bottom.
export const BODY_PARTS = [['gaze', 'Eyes'], ['brows', 'Brows'], ['face', 'Face'], ['head', 'Head'], ['torso', 'Body'], ['arms', 'Arms']];
const partName = new Map(BODY_PARTS);
const partList = regions => (regions || []).map(region => partName.get(region) || title(region)).join(', ');
const ran = cue => ['played', 'interrupted', 'playing'].includes(cue.status);
// When a move starts in the turn. A move tied to a sentence counts from that sentence's estimated start.
const startAt = cue => (cue.sentenceAtMs || 0) + (cue.startMs || 0);
// How late the stage started a move compared with its scheduled start. Only newer turns record this.
// Moves tied to a sentence follow the voice, not the estimate, so they have no lateness to report.
const lateness = cue => !cue.sentence && Number.isFinite(cue.playedAtMs) && Number.isFinite(cue.startMs)
  ? Math.max(0, cue.playedAtMs - cue.startMs) : null;
export const ON_TIME_MS = 250;

/** The most moves running at the same moment in one turn. */
export function peakOverlap(cues) {
  const edges = cues.filter(ran).filter(cue => Number.isFinite(cue.startMs) && Number.isFinite(cue.durationMs))
    .flatMap(cue => [[startAt(cue), 1], [startAt(cue) + cue.durationMs, -1]])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let peak = 0;
  for (const [, step] of edges) peak = Math.max(peak, now += step);
  return peak;
}

/** Stats for the new move system across a set of turns. */
export function movementStats(turns) {
  const cueSets = turns.map(turn => (turn.playback?.cues || []));
  const peaks = cueSets.map(peakOverlap).filter(peak => peak > 0);
  const moves = cueSets.flat().filter(ran);
  const timed = moves.filter(cue => lateness(cue) !== null);
  const held = moves.filter(cue => cue.holdMs > 0);
  return {
    turnsWithMoves: peaks.length,
    averagePeak: peaks.length ? Math.round(10 * peaks.reduce((sum, peak) => sum + peak, 0) / peaks.length) / 10 : null,
    peak: peaks.length ? Math.max(...peaks) : 0,
    stacked: peaks.filter(peak => peak > 1).length,
    timed: timed.length,
    onTime: timed.filter(cue => lateness(cue) <= ON_TIME_MS).length,
    waited: moves.filter(cue => cue.waitedFor?.length).length,
    held: held.length,
    averageHoldMs: held.length ? Math.round(held.reduce((sum, cue) => sum + cue.holdMs, 0) / held.length) : null,
    simple: moves.filter(cue => cue.independent === true).length,
    acted: moves.filter(cue => cue.independent === false).length,
  };
}

/** The set of moves a turn ran, ignoring order: two turns with the same pattern did the same thing. */
export const movePattern = turn => (turn.playback?.cues || []).filter(ran).map(cue => cue.id).sort().join('+');

function average(values) {
  const numbers = values.filter(Number.isFinite);
  return numbers.length ? Math.round(numbers.reduce((sum, value) => sum + value, 0) / numbers.length) : null;
}

function playbackCounts(turns) {
  const counts = { played: 0, playing: 0, queued: 0, skipped: 0, interrupted: 0 };
  for (const turn of turns) {
    for (const cue of turn.playback?.cues || []) counts[cue.status]++;
  }
  return Object.entries(counts).filter(([, value]) => value).map(([key, value]) => `${value} ${key}`).join(' · ');
}

const percent = (part, whole) => whole ? `${Math.round(100 * part / whole)}%` : '—';
const EMOTIONS = Object.keys(AFFECT_STATS);
// The mood ribbon shows this many of the latest turns; the cue mix this many moves.
const RIBBON_TURNS = 40;
const CUE_MIX = 8;

/** A soft path through the points: straight lines rounded at each turn. */
function smoothPath(coords) {
  if (coords.length === 1) return `M ${coords[0][0] - 6} ${coords[0][1]} L ${coords[0][0] + 6} ${coords[0][1]}`;
  let d = `M ${coords[0].map(n => n.toFixed(1)).join(' ')}`;
  for (let i = 1; i < coords.length; i++) {
    const [px, py] = coords[i - 1];
    const [x, y] = coords[i];
    d += ` Q ${px.toFixed(1)} ${py.toFixed(1)} ${((px + x) / 2).toFixed(1)} ${((py + y) / 2).toFixed(1)}`;
  }
  return `${d} L ${coords.at(-1).map(n => n.toFixed(1)).join(' ')}`;
}

/** Three glowing game-mind lines (posture, momentum, confidence) over the given turns, oldest first, as SVG markup. */
export function moodRibbon(points) {
  const width = 900;
  const height = 170;
  const pad = 12;
  const step = points.length > 1 ? (width - 2 * pad) / (points.length - 1) : 0;
  const x = index => (points.length > 1 ? pad + index * step : width / 2);
  const y = value => height - pad - Math.max(0, Math.min(1, value)) * (height - 2 * pad);
  const gradients = EMOTIONS.map(key => `<linearGradient id="ns-mood-${key}" x1="0" x2="1"><stop offset="0" stop-color="${MOOD_COLORS[key][1]}" stop-opacity=".45"/><stop offset="1" stop-color="${MOOD_COLORS[key][0]}"/></linearGradient>`).join('');
  const grid = [0.25, 0.5, 0.75].map(value => `<line class="ns-mood-grid" x1="0" x2="${width}" y1="${y(value)}" y2="${y(value)}"/>`).join('');
  const lines = EMOTIONS.map(key => {
    const coords = points.map((turn, index) => [x(index), y(turn.affectAfter[key])]);
    const [lastX, lastY] = coords.at(-1);
    return `<g class="ns-mood-series" data-emotion="${key}"><path class="ns-mood-line" d="${smoothPath(coords)}" stroke="url(#ns-mood-${key})"/>`
      + `<circle class="ns-mood-dot" cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4.5" fill="${MOOD_COLORS[key][0]}"/></g>`;
  }).join('');
  const hits = points.map((turn, index) => {
    const values = EMOTIONS.map(key => `${AFFECT_STATS[key].label} ${turn.affectAfter[key].toFixed(2)}`).join(', ');
    const left = Math.max(0, x(index) - Math.max(step, 12) / 2);
    return `<rect class="ns-mood-hit" x="${left.toFixed(1)}" y="0" width="${Math.max(step, 12).toFixed(1)}" height="${height}"><title>Turn #${turn.number} · ${title(turn.affectAfter.mood)} · ${values}</title></rect>`;
  }).join('');
  return `<svg class="ns-mood-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Steve's game mind over his last ${points.length} turns">`
    + `<defs>${gradients}<filter id="ns-mood-glow" x="-5%" y="-20%" width="110%" height="140%"><feGaussianBlur stdDeviation="3" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`
    + `${grid}<g filter="url(#ns-mood-glow)">${lines}</g>${hits}</svg>`;
}

const STORY_CLOSED_KEY = 'steve.turnStory.closed';
// Which story parts are folded, kept across reloads (and harmless where there is no storage, as in tests).
const closedParts = () => { try { return new Set(JSON.parse(globalThis.localStorage?.getItem(STORY_CLOSED_KEY) || '[]')); } catch { return new Set(); } };
const saveClosedParts = parts => { try { globalThis.localStorage?.setItem(STORY_CLOSED_KEY, JSON.stringify([...parts])); } catch { /* no storage */ } };

async function request(path = '', body) {
  const response = await fetch('/api/behavior' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Behavior records are unavailable.');
  return data;
}

export class BehaviorControls {
  constructor(document) {
    this.document = document;
    this.byId = id => document.getElementById(`behavior-${id}`);
    this.dialog = this.byId('detail');
    this.turns = [];
    this.families = [];
    this.cueBands = new Map();
    this.cueRegions = new Map();
    this.memories = new Map();
    this.stage = { stageReady: false, activeId: null, receipts: [] };
    this.replayButtons = [];
    this.limit = 30;
    this.listRequest = 0;
    this.detailRequest = 0;
    this.byId('refresh').addEventListener('click', () => this.load());
    const toggleTurns = this.byId('toggle-turns');
    const turnsBody = this.byId('turns-body');
    toggleTurns.addEventListener('click', () => {
      const expanded = turnsBody.hidden;
      turnsBody.hidden = !expanded;
      const label = expanded ? 'Minimize' : 'Expand';
      toggleTurns.textContent = label;
      toggleTurns.setAttribute('aria-label', `${label} turns`);
      toggleTurns.setAttribute('aria-expanded', String(expanded));
    });
    this.byId('show-more').addEventListener('click', () => {
      this.limit += 30;
      this.renderTurnList();
    });
    this.byId('reset-cell').addEventListener('click', () => this.selectCell(null));
    this.byId('close').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => { this.detailId = null; });
    this.byId('episode-form').addEventListener('submit', event => {
      event.preventDefault();
      this.saveEpisode();
    });
  }

  element(tag, label, className) {
    const node = this.document.createElement(tag);
    if (label !== undefined) node.textContent = label;
    if (className) node.className = className;
    return node;
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) this.load();
  }

  setCatalog({ cues = [] } = {}) {
    this.cueBands = new Map(cues.map(cue => [cue.id, cue.band]));
    this.cueRegions = new Map(cues.filter(cue => cue.regions).map(cue => [cue.id, cue.regions]));
    if (this.visible && this.turns.length) this.render();
  }

  setPerformanceState(stage) {
    this.stage = stage;
    this.updateReplayControls();
  }

  updated({ id }) {
    if (this.visible || id === this.detailId) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => {
        if (this.visible) this.load();
        if (this.detailId) this.loadDetail(this.detailId);
      }, 200);
    }
  }

  async load() {
    const version = ++this.listRequest;
    const status = this.byId('status');
    try {
      // The memory library only lends text to the "Brought up most" list; without it the ids still show.
      const [data, library] = await Promise.all([request(), fetch('/api/memory/library')
        .then(response => (response.ok ? response.json() : null)).catch(() => null)]);
      if (version !== this.listRequest) return;
      this.memories = new Map((library?.memories || []).map(memory => [memory.id, memory]));
      this.turns = data.turns;
      this.families = data.families;
      this.clipped = data.clipped;
      this.render();
    } catch (error) {
      if (version === this.listRequest) status.textContent = error.message;
    }
  }

  render() {
    const committed = this.turns.filter(turn => turn.status === 'committed');
    const turns = committed.filter(turn => this.matchesCell(turn));
    this.byId('status').textContent = this.clipped ? 'Showing the 500 most recent turns.' : '';
    this.byId('scope').textContent = `${this.cell ? this.cellLabel() : 'All reactions'} · ${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`;
    this.byId('reset-cell').hidden = !this.cell;
    const selectedCell = this.renderReads(committed, turns);
    this.renderRemembers(turns);
    this.renderFeels(turns);
    this.renderSpeaks(turns);
    this.renderPerforms(turns);
    this.renderTurnList();
    return selectedCell;
  }

  /** A row of sticker tiles: [label, value, note, feeling?]. A feeling colours the value. */
  tiles(name, stats) {
    const box = this.byId(`tiles-${name}`);
    box.innerHTML = '';
    for (const [label, value, note, feeling] of stats) {
      const tile = this.element('div', undefined, 'ns-tile');
      const strong = this.element('strong', value, 'ns-tile-value');
      if (feeling) strong.dataset.feeling = feeling;
      tile.append(this.element('span', label, 'ns-tile-label'), strong);
      if (note) tile.append(this.element('span', note, 'subtext'));
      box.append(tile);
    }
  }

  familyLabel(id) {
    return this.families.find(item => item.id === id)?.label || title(id);
  }

  /** Back-to-back turns (consecutive numbers) where `same` says the later one repeated the earlier. */
  repeats(turns, same) {
    return turns.filter((turn, index) => {
      const earlier = turns[index + 1];
      return earlier && earlier.number + 1 === turn.number && same(turn, earlier);
    }).length;
  }

  renderReads(committed, turns) {
    const fit = turns.filter(turn => turn.ratings.appraisal === 'worked').length;
    const scored = fit + turns.filter(turn => turn.ratings.appraisal === 'needs_work').length;
    const tally = new Map();
    for (const turn of turns) if (turn.reaction) tally.set(turn.reaction, (tally.get(turn.reaction) || 0) + 1);
    const [top, topCount] = [...tally].sort((a, b) => b[1] - a[1])[0] || [];
    const big = turns.filter(turn => turn.intensity >= 4).length;
    this.tiles('reads', [
      ['Turns', count(turns.length), this.cell ? `of ${count(committed.length)} committed` : 'Committed replies'],
      ['Most often', top ? this.familyLabel(top) : '—', top ? `${percent(topCount, turns.length)} of these turns` : 'No reactions yet', top],
      ['Big reactions', percent(big, turns.length), 'Intensity 4 or 5'],
      ['Reaction fit', scored ? `${fit}/${scored}` : 'Unrated', scored ? `${percent(fit, scored)} rated as working` : 'No ratings recorded'],
    ]);
    return this.renderHeatmap(committed);
  }

  renderRemembers(turns) {
    const recalled = turns.filter(turn => turn.recallCount > 0);
    const refs = turns.flatMap(turn => (turn.recallRefs || []).filter(ref => ref.injected !== false));
    const tinted = refs.filter(ref => Number.isFinite(ref.moodMatch));
    const helped = turns.filter(turn => turn.ratings.recall === 'worked').length;
    const rated = helped + turns.filter(turn => turn.ratings.recall === 'needs_work').length;
    const reused = this.repeats(turns, (turn, earlier) =>
      (turn.recallRefs || []).some(ref => (earlier.recallRefs || []).some(prior => prior.id === ref.id)));
    this.tiles('remembers', [
      ['Brought up memories', percent(recalled.length, turns.length), `${recalled.length} of ${turns.length} turns${recalled.length
        ? ` · ${(recalled.reduce((sum, turn) => sum + turn.recallCount, 0) / recalled.length).toFixed(1)} per reply` : ''}`],
      ['Mood match', tinted.length ? percent(tinted.reduce((sum, ref) => sum + ref.moodMatch, 0), tinted.length) : '—',
        tinted.length ? `Average over ${tinted.length} memories` : 'Starts with mood-tinted recall'],
      ['Memory helped', rated ? `${helped}/${rated}` : 'Unrated', rated ? `${percent(helped, rated)} rated as helping` : 'No ratings recorded'],
      ['Back to back', count(reused), 'Turns reusing a memory from the turn before'],
    ]);
    const list = this.byId('top-memories');
    list.innerHTML = '';
    const tally = new Map();
    for (const ref of refs) tally.set(ref.id, (tally.get(ref.id) || 0) + 1);
    // Memories since retired or wiped have no text left; they're counted, not listed.
    const ranked = [...tally].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const top = ranked.filter(([id]) => this.memories.has(id)).slice(0, 5);
    const gone = ranked.filter(([id]) => !this.memories.has(id)).reduce((sum, [, times]) => sum + times, 0);
    if (!top.length) list.append(this.element('li', gone ? 'Only memories that are no longer in the library came up here.' : 'No memories came up in these turns.', 'subtext'));
    for (const [id, times] of top) {
      const memory = this.memories.get(id);
      const row = this.element('li', undefined, 'ns-memory');
      row.dataset.about = memory.about || 'user';
      const text = memory.fact;
      row.append(this.element('span', text.length > 150 ? `${text.slice(0, 149).trimEnd()}…` : text, 'ns-memory-text'),
        this.element('span', memory.about === 'steve' ? 'about Steve' : 'about you', 'ns-memory-about'),
        this.element('strong', `×${times}`, 'ns-memory-count'));
      list.append(row);
    }
    if (gone && top.length) list.append(this.element('li', `Plus ${gone} ${gone === 1 ? 'recall' : 'recalls'} of memories no longer in the library.`, 'subtext'));
  }

  renderFeels(turns) {
    const box = this.byId('mood');
    box.innerHTML = '';
    const points = turns.filter(turn => turn.affectAfter && EMOTIONS.every(key => Number.isFinite(turn.affectAfter[key])))
      .slice(0, RIBBON_TURNS).reverse();
    if (!points.length) {
      box.append(this.element('p', this.cell ? 'No mood history in this selection.' : 'No mood history yet.', 'subtext cute-empty'));
      return;
    }
    box.innerHTML = moodRibbon(points);
    const legend = this.element('div', undefined, 'ns-mood-legend');
    const first = points[0].affectAfter;
    const last = points.at(-1).affectAfter;
    for (const key of EMOTIONS) {
      const chip = this.element('span', `${AFFECT_STATS[key].label} ${last[key].toFixed(2)}`, 'ns-mood-chip');
      chip.style.setProperty('--chip', MOOD_COLORS[key][0]);
      const change = last[key] - first[key];
      if (Math.abs(change) >= 0.05) chip.append(this.element('i', change > 0 ? '▲' : '▼'));
      legend.append(chip);
    }
    const moods = new Map();
    for (const turn of points) moods.set(turn.affectAfter.mood, (moods.get(turn.affectAfter.mood) || 0) + 1);
    const usual = [...moods].sort((a, b) => b[1] - a[1])[0][0];
    box.append(legend, this.element('p', `Now ${title(last.mood)} · usually ${title(usual)} · last ${points.length} ${points.length === 1 ? 'turn' : 'turns'}`, 'subtext ns-mood-note'));
  }

  renderSpeaks(turns) {
    const adjusted = turns.filter(turn => turn.gateDecision && turn.gateDecision !== 'ACCEPT').length;
    const rejected = turns.reduce((sum, turn) => sum + (turn.rejectedCues || 0), 0);
    this.tiles('speaks', [
      ['First words', count(average(turns.map(turn => turn.firstTextMs)), ' ms'), 'Until his reply starts streaming'],
      ['Reply ready', count(average(turns.map(turn => turn.commitMs)), ' ms'), 'Until the whole turn is saved'],
      ['Tokens', `${count(average(turns.map(turn => turn.appraisalUsage?.total_tokens)))} / ${count(average(turns.map(turn => turn.usage?.total_tokens)))}`, 'Reading the moment / writing the reply'],
      ['Gate fixes', count(adjusted), `${count(rejected)} proposed moves turned away`],
    ]);
  }

  renderPerforms(turns) {
    const moves = movementStats(turns);
    const patterns = this.repeats(turns, (turn, earlier) => {
      const pattern = movePattern(turn);
      return Boolean(pattern) && pattern === movePattern(earlier);
    });
    this.tiles('performs', [
      ['Stage start', count(average(turns.map(turn => turn.playback?.firstPlayedMs)), ' ms'), 'From saved reply to the stage moving'],
      ['Moves at once', moves.averagePeak === null ? '—' : `${moves.averagePeak} avg`, `${moves.peak} at the peak · ${moves.stacked} of ${moves.turnsWithMoves} turns stacked`],
      ['On time', moves.timed ? `${moves.onTime}/${moves.timed}` : '—',
        `${moves.waited} waited for a busy body part · ${moves.held} held${moves.averageHoldMs === null ? '' : `, avg ${seconds(moves.averageHoldMs)}`}`],
      ['Same moves twice', count(patterns), 'Back-to-back turns with the exact same moves'],
    ]);
    const kinds = moves.simple || moves.acted ? ` · ${moves.simple} simple · ${moves.acted} acted` : '';
    this.byId('playback').textContent = playbackCounts(turns) ? playbackCounts(turns) + kinds
      : (this.cell ? 'No stage cues in this selection.' : 'No stage cues yet.');
    const list = this.byId('cue-mix');
    list.innerHTML = '';
    const mix = new Map();
    for (const turn of turns) {
      for (const cue of turn.playback?.cues || []) {
        if (cue.status !== 'played') continue;
        const entry = mix.get(cue.id) || { label: cue.label || title(cue.id), band: this.cueBand(cue), plays: 0 };
        entry.plays++;
        mix.set(cue.id, entry);
      }
    }
    for (const { label, band, plays } of [...mix.values()].sort((a, b) => b.plays - a.plays || a.label.localeCompare(b.label)).slice(0, CUE_MIX)) {
      const row = this.element('li');
      const text = this.element('span', label);
      if (band) text.append(this.element('small', band, 'subtext'));
      row.append(text, this.element('strong', `×${plays}`));
      list.append(row);
    }
  }

  matchesCell(turn) {
    return !this.cell || (turn.status === 'committed' && turn.reaction === this.cell.reaction && turn.intensity === this.cell.intensity);
  }

  cellLabel() {
    return `${this.familyLabel(this.cell.reaction)} ${this.cell.intensity}/5`;
  }

  cueBand(cue) {
    const regions = cue.regions || this.cueRegions.get(cue.id);
    if (regions?.length) return partList(regions);
    const band = cue.band || this.cueBands.get(cue.id);
    return band ? title(band) : '';
  }

  renderHeatmap(turns) {
    const table = this.byId('heatmap');
    let selectedCell;
    table.innerHTML = '';
    const most = Math.max(1, ...this.families.flatMap(family => [1, 2, 3, 4, 5].map(intensity =>
      turns.filter(turn => turn.reaction === family.id && turn.intensity === intensity).length)));
    const head = this.element('thead');
    const headings = this.element('tr');
    for (const label of ['Reaction', '1', '2', '3', '4', '5']) {
      const cell = this.element('th', label);
      cell.scope = 'col';
      headings.append(cell);
    }
    head.append(headings);
    const body = this.element('tbody');
    for (const family of this.families) {
      const row = this.element('tr');
      row.dataset.feeling = family.id;
      const heading = this.element('th', family.label);
      heading.scope = 'row';
      heading.dataset.feeling = family.id;
      row.append(heading);
      for (let intensity = 1; intensity <= 5; intensity++) {
        const hits = turns.filter(turn => turn.reaction === family.id && turn.intensity === intensity).length;
        const cell = this.element('td');
        const button = this.element('button', String(hits));
        button.type = 'button';
        button.disabled = hits === 0;
        button.dataset.level = Math.min(hits, 5);
        // How bright the candy glows: share of the busiest square.
        button.style.setProperty('--heat', (hits / most).toFixed(2));
        button.setAttribute('aria-label', `${family.label}, intensity ${intensity}, ${hits} turns`);
        const selected = this.cell?.reaction === family.id && this.cell.intensity === intensity;
        button.setAttribute('aria-pressed', String(selected));
        if (selected) selectedCell = button;
        button.addEventListener('click', () => this.selectCell(selected ? null : { reaction: family.id, intensity }));
        cell.append(button);
        row.append(cell);
      }
      body.append(row);
    }
    table.append(head, body);
    return selectedCell;
  }

  selectCell(cell) {
    this.cell = cell;
    this.limit = 30;
    this.render()?.focus({ preventScroll: true });
  }

  renderTurnList() {
    const turns = this.turns.filter(turn => this.matchesCell(turn));
    const displayed = turns.slice(0, this.limit);
    const list = this.byId('turn-list');
    list.innerHTML = '';
    this.byId('turns-title').textContent = `${this.cell ? this.cellLabel() : 'Turns'} · ${turns.length}`;
    this.byId('show-more').hidden = turns.length <= this.limit;
    if (!turns.length) list.append(this.element('p', this.cell ? 'No turns in this selection.' : 'No turns recorded yet.', 'subtext cute-empty'));
    for (const turn of displayed) {
      const row = this.element('button', undefined, 'behavior-turn');
      row.type = 'button';
      const head = this.element('span', undefined, 'behavior-turn-head');
      head.append(this.element('strong', `#${turn.number}`));
      if (turn.reaction) {
        const pill = this.element('span', `${this.familyLabel(turn.reaction)} ${turn.intensity}/5`, 'activity-pill');
        pill.dataset.feeling = turn.reaction;
        head.append(pill);
      } else head.append(this.element('span', title(turn.status), 'pill'));
      head.append(this.element('span', turn.activity_label, 'subtext'));
      row.append(head);
      if (turn.conversationTitle) row.append(this.element('span', `✎ Named it “${turn.conversationTitle}”`, 'behavior-named'));
      if (turn.stimulus) row.append(this.element('span', turn.stimulus, 'behavior-stimulus'));
      const rating = ratings[turn.ratings.appraisal];
      row.append(this.element('span', [
        turn.affectAfter?.mood ? `Mood ${title(turn.affectAfter.mood)}` : '',
        turn.recallCount ? `${turn.recallCount} ${turn.recallCount === 1 ? 'memory' : 'memories'}` : '',
        playbackCounts([turn]), rating,
      ].filter(Boolean).join(' · ') || '—', 'subtext'));
      row.title = localDate(turn.started_at);
      row.addEventListener('click', () => this.openDetail(turn.id));
      list.append(row);
    }
  }

  /** Keep every cue at its recorded time and give overlapping marks separate tracks within each body part. */
  laneTimeline(cues) {
    const ends = cues.flatMap(cue => [startAt(cue) + (cue.durationMs || 0),
      (cue.sentenceAtMs || 0) + (cue.requestedStartMs ?? 0) + (cue.durationMs || 0)]);
    const spanMs = Math.max(1000, Math.ceil(Math.max(...ends) / 500) * 500);
    const pct = ms => `${(100 * ms / spanMs).toFixed(2)}%`;
    const regionsOf = cue => cue.regions || this.cueRegions.get(cue.id) || [];
    const used = new Set(cues.flatMap(regionsOf));
    const rows = BODY_PARTS.filter(([region]) => used.has(region));
    const chart = this.element('div', undefined, 'behavior-lanes');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `Timeline of ${cues.length} ${cues.length === 1 ? 'move' : 'moves'} over ${seconds(spanMs)}: `
      + cues.map(cue => `${cue.label || title(cue.id)} on ${partList(regionsOf(cue)).toLowerCase() || 'the stage'} at ${seconds(startAt(cue))}`).join('; '));
    const axis = this.element('div', undefined, 'behavior-lane-axis');
    for (let ms = 0; ms <= spanMs; ms += 500) {
      const tick = this.element('span', ms % 1000 === 0 ? `${ms / 1000}s` : '', ms % 1000 === 0 ? 'major' : undefined);
      tick.style.left = pct(ms);
      axis.append(tick);
    }
    for (const [region, name] of rows) {
      const row = this.element('div', undefined, 'behavior-lane');
      row.append(this.element('span', name, 'behavior-lane-label'));
      const tracks = this.element('div', undefined, 'behavior-lane-tracks');
      const occupied = [];
      const place = (block, start, duration) => {
        const end = start + Math.max(duration, 1);
        let track = occupied.find(entry =>
          entry.intervals.every(interval => end <= interval.start || start >= interval.end));
        if (!track) {
          track = { element: this.element('div', undefined, 'behavior-lane-track'), intervals: [] };
          occupied.push(track);
          tracks.append(track.element);
        }
        block.style.left = pct(start);
        block.style.width = pct(duration);
        track.intervals.push({ start, end });
        track.element.append(block);
      };
      const moves = cues.filter(cue => regionsOf(cue).includes(region));
      // Played moves get first pick of the closest track to the body-part label.
      const skipped = moves.filter(cue => cue.status === 'skipped');
      for (const cue of [...moves.filter(cue => cue.status !== 'skipped'), ...skipped]) {
        const label = cue.label || title(cue.id);
        const duration = cue.durationMs || 0;
        const bar = this.element('div', undefined, 'behavior-move');
        bar.dataset.status = cue.status || 'selected';
        bar.dataset.kind = cue.independent === false ? 'acted' : cue.independent ? 'simple' : 'unknown';
        if (cue.status !== 'skipped' && cue.holdMs > 0 && Number.isFinite(cue.enterMs) && duration) {
          const hold = this.element('span', undefined, 'behavior-move-hold');
          hold.style.left = `${(100 * cue.enterMs / duration).toFixed(2)}%`;
          hold.style.width = `${(100 * cue.holdMs / duration).toFixed(2)}%`;
          bar.append(hold);
        }
        bar.append(this.element('span', label, 'behavior-move-label'));
        bar.title = [label, `${seconds(startAt(cue))} → ${seconds(startAt(cue) + duration)}`,
          cue.sentence ? `sentence ${cue.sentence}` : null,
          cue.holdMs > 0 ? `held ${seconds(cue.holdMs)}` : null,
          cue.waitedFor?.length ? `waited for ${partList(cue.waitedFor).toLowerCase()}` : null, title(cue.status)].filter(Boolean).join(' · ');
        place(bar, startAt(cue), duration);
      }
      for (const cue of moves) {
        if (!Number.isFinite(cue.requestedStartMs) || cue.startMs <= cue.requestedStartMs) continue;
        const ghost = this.element('div', undefined, 'behavior-move-ghost');
        const requestedAt = (cue.sentenceAtMs || 0) + cue.requestedStartMs;
        ghost.title = `${cue.label || title(cue.id)} was requested at ${seconds(requestedAt)}`;
        place(ghost, requestedAt, cue.durationMs || 0);
      }
      row.append(tracks);
      chart.append(row);
    }
    chart.append(axis);
    return chart;
  }

  replayButton(label, turn, cue) {
    const button = this.element('button', label, 'btn quiet sm');
    button.dataset.sticker = 'play';
    button.type = 'button';
    if (cue) button.setAttribute('aria-label', `Replay ${cue.label || title(cue.id)}`);
    button.addEventListener('click', () => this.replayTurn(turn, cue));
    this.replayButtons.push(button);
    return button;
  }

  updateReplayControls() {
    for (const button of this.replayButtons) {
      button.disabled = !this.stage.stageReady || Boolean(this.stage.activeId) || this.replayPending === true;
    }
    const status = this.byId('replay-status');
    let message = this.replayError;
    const receipt = this.stage.receipts.find(item => item.id === this.replay?.id);
    if (this.replayPending) message = 'Sending replay to the stage…';
    else if (receipt?.reason) message = `${this.replay.label} · ${receipt.reason}`;
    else if (receipt?.id && receipt.id === this.stage.activeId) message = `Replaying ${this.replay.label}…`;
    else if (receipt?.cues.every(cue => cue.status === 'played')) message = `Replayed ${this.replay.label}.`;
    else if (receipt) message = `${this.replay.label} · ${playbackCounts([{ playback: receipt }])}`;
    status.textContent = message || (this.replayButtons.length
      ? !this.stage.stageReady ? 'Open Steve’s stage to replay.' : this.stage.activeId ? 'Stage busy.' : 'Replay plays on the live stage.' : '');
  }

  async replayTurn(turn, cue) {
    if (!this.stage.stageReady || this.stage.activeId || this.replayPending) return;
    this.replayPending = true;
    this.replayError = '';
    this.replay = null;
    this.updateReplayControls();
    try {
      const { id } = await request(`/${turn.id}/replay`, cue ? { cueIndex: cue.index } : {});
      this.replay = { id, label: cue ? cue.label || title(cue.id) : `${turnLabel(turn.number)}’s sequence` };
    } catch (error) {
      this.replayError = error.message;
    } finally {
      this.replayPending = false;
      this.updateReplayControls();
    }
  }

  openDetail(id) {
    this.detailId = id;
    this.detailTurn = null;
    this.byId('episode').hidden = true;
    this.byId('episode').open = false;
    this.byId('episode-title').value = '';
    this.byId('episode-summary').value = '';
    this.byId('episode-status').textContent = '';
    this.byId('detail-title').textContent = 'Turn details';
    this.byId('detail-body').textContent = 'Loading…';
    if (!this.dialog.open) this.dialog.showModal();
    this.loadDetail(id);
  }

  async loadDetail(id) {
    const version = ++this.detailRequest;
    try {
      const data = await request(`/${id}`);
      if (version !== this.detailRequest || this.detailId !== id) return;
      this.renderDetail(data);
    } catch (error) {
      if (version === this.detailRequest && this.detailId === id) this.byId('detail-body').textContent = error.message;
    }
  }

  renderDetail(data) {
    const { turn, dialogue } = data;
    this.detailTurn = turn;
    this.byId('episode').hidden = turn.status !== 'committed' || dialogue.length < 2;
    this.byId('detail-title').textContent = turnLabel(turn.number);
    this.renderStory(this.byId('detail-body'), data);
  }

  /**
   * A turn's whole story, in the order it happened: one collapsible card per part. NerdStats' turn dialog and the
   * Chat tab's turn sidebar both draw it here, so they always match. Which parts are open is remembered.
   * `exchange: false` leaves out the dialogue (the sidebar sits beside it already).
   */
  renderStory(body, { turn, dialogue, events, feedback = [] }, { exchange = true } = {}) {
    this.replayButtons = this.replayButtons.filter(button => button.isConnected && !body.contains(button));
    body.innerHTML = '';
    body.append(this.element('p', `${turn.activity_label} · ${title(turn.status)} · ${localDate(turn.started_at)}`, 'subtext'));
    const closed = closedParts();
    const section = (name, glyph, lines = []) => {
      const panel = this.element('details', undefined, 'card behavior-detail-section');
      panel.open = !closed.has(name);
      const summary = this.element('summary');
      const heading = this.element('h3', name);
      heading.dataset.glyph = glyph;
      summary.append(heading);
      panel.append(summary);
      panel.addEventListener('toggle', () => {
        const now = closedParts();
        if (panel.open) now.delete(name); else now.add(name);
        saveClosedParts(now);
      });
      for (const line of lines) panel.append(this.element('p', line));
      body.append(panel);
      return panel;
    };
    if (exchange) section('Exchange', '💬', dialogue.length ? dialogue.map(line => `${line.role === 'assistant' ? 'Steve' : line.role === 'system' ? 'Activity' : 'You'} · ${line.content}`) : ['Dialogue unavailable.']);
    const listed = this.turns.find(item => item.id === turn.id);
    const attemptIds = [...new Set(events.map(event => event.attempt_id))];
    for (const [index, attempt] of attemptIds.entries()) {
      if (attemptIds.length > 1) body.append(this.element('h3', `Attempt ${index + 1}`, 'behavior-attempt'));
      const recent = events.filter(event => event.attempt_id === attempt);
      const find = kind => recent.findLast(event => event.kind === kind)?.data;
      const appraisal = find('appraisal');
      if (appraisal) {
        const panel = section('How he read it', '💭');
        if (appraisal.reaction) {
          const pills = this.element('div', undefined, 'row');
          const main = this.element('span', `${this.familyLabel(appraisal.reaction)} · ${appraisal.intensity}/5`, 'activity-pill');
          main.dataset.feeling = appraisal.reaction;
          pills.append(main);
          if (appraisal.secondaryReaction) {
            const second = this.element('span', `also ${this.familyLabel(appraisal.secondaryReaction)}`, 'activity-pill');
            second.dataset.feeling = appraisal.secondaryReaction;
            pills.append(second);
          }
          panel.append(pills);
        } else panel.append(this.element('p', title(appraisal.status)));
        for (const line of [appraisal.recallIssue, appraisal.situation || appraisal.reason,
          Number.isFinite(appraisal.ms) ? `${appraisal.ms} ms · ${count(appraisal.usage?.total_tokens, ' tokens')}` : null].filter(Boolean)) {
          panel.append(this.element('p', line));
        }
      }
      const recall = find('recall');
      if (recall) {
        const sent = recall.selected.filter(item => item.injected !== false);
        const panel = section('What he remembered', '🧠', [
          `${sent.length} sent of ${recall.candidates} considered · ${recall.strategy === 'hybrid' ? 'meaning + words' : 'words only'}`,
          recall.keywords?.length ? `Search phrases · ${recall.keywords.join(' / ')}` : null,
          recall.mood ? `Mood tint · ${recall.mood.tilt > 0 ? `up to ×${(1 + recall.mood.tilt).toFixed(2)}${recall.mood.feeling ? ` (${recall.mood.feeling})` : ''}` : 'resting, topic decides'}` : null,
          recall.delta ? `Feeling now · ${recall.delta.feeling} · ${Math.round(recall.delta.strength * 100)}% strong` : null,
        ].filter(Boolean));
        const list = this.element('ul', undefined, 'behavior-recall-list');
        for (const item of sent) {
          const row = this.element('li', undefined, 'ns-memory');
          row.append(this.element('span', item.text || `${title(item.kind)} #${item.id}`, 'ns-memory-text'));
          const why = [
            item.linkNote ? `This ${item.linkNote}` : null,
            item.bucket === 'primary' ? `Main feeling · ${title(recall.primaryReaction)}` : item.bucket === 'secondary' ? `Second feeling · ${title(recall.secondaryReaction)}` : null,
            item.matches + (item.keywordMatches || 0) ? `${item.matches + (item.keywordMatches || 0)} word match${item.matches + (item.keywordMatches || 0) === 1 ? '' : 'es'}` : null,
            item.similarity == null ? null : `${Math.round(item.similarity * 100)}% similar in meaning`,
            item.moodMatch > 0 ? `${Math.round(item.moodMatch * 100)}% mood match` : null,
            item.feeling ? `felt ${item.feeling}` : null,
          ].filter(Boolean).join(' · ');
          if (why) row.append(this.element('span', why, 'subtext'));
          const breakdown = recallBreakdown(this.document, item);
          if (breakdown) row.append(breakdown);
          list.append(row);
        }
        if (sent.length) panel.append(list);
        if (recall.displaced?.length) {
          const pushed = this.element('details', undefined, 'recall-displaced');
          pushed.append(this.element('summary', `Pushed out by the modifiers · ${recall.displaced.length}`));
          for (const item of recall.displaced) {
            const row = this.element('div', undefined, 'ns-memory recall-displaced-item');
            row.append(this.element('span', item.text || `${title(item.kind)} #${item.id}`, 'ns-memory-text'));
            row.append(this.element('span', `#${item.rawRank} on relevance · ${DISPLACED_REASONS[item.reason] || title(item.reason)}`, 'subtext'));
            const breakdown = recallBreakdown(this.document, item);
            if (breakdown) row.append(breakdown);
            pushed.append(row);
          }
          panel.append(pushed);
        }
      }
      const composition = find('composition');
      const gate = find('gate');
      if (composition || gate) section('How he answered', '✍️', [
        composition ? `${composition.model || 'Model unavailable'} · prompt ${composition.promptVersion} · thinking ${composition.enableThinking ? 'on' : 'off'}` : null,
        composition ? `${count(composition.firstTextMs, ' ms')} to first words · ${count(composition.durationMs, ' ms')} writing · ${count(composition.usage?.total_tokens, ' tokens')}` : null,
        gate ? `Gate · ${title(gate.decision)} · ${gate.reason}` : null,
        gate?.acceptedPose ? `Pose · ${title(gate.acceptedPose)}` : null,
        find('commit')?.conversationTitle ? `Named the conversation “${find('commit').conversationTitle}”` : null,
        ...(gate?.rejectedCues || []).map(reason => `Turned away · ${reason}`),
      ].filter(Boolean));
      const stagePose = find('stage_pose');
      const playback = find('performance');
      if (gate || playback) this.renderPerformed(section('What he performed', '✨', [
        stagePose?.status === 'overridden' ? `Manual override kept ${title(stagePose.activePose)} active.` : null,
        playback?.reason,
      ].filter(Boolean)), listed || turn, listed?.playback?.cues || playback?.cues || gate?.cues || []);
      const voice = find('voice');
      if (voice) {
        const labels = {
          played: 'Stage confirmed', interrupted: 'Cut off during phrase',
          unconfirmed: 'Playback unconfirmed', unplayed: 'Playback unconfirmed',
          unspoken: 'Stopped before playback was confirmed', failed: 'Voice generation failed',
        };
        section('Voice playback', '🎙️', [
          voice.outcome === 'fallback' ? 'Switched to clip voice.' : voice.reason,
          ...(voice.phrases || []).map(phrase => `${labels[phrase.status] || title(phrase.status)} · ${phrase.text}`),
        ].filter(Boolean));
      }
      const commit = find('commit');
      if (commit) this.renderMoodShift(section('How he felt', '💗', [`${title(commit.affectBefore.mood)} → ${title(commit.affectAfter.mood)}`]), commit);
      const interrupted = find('cancelled') || find('failed');
      if (interrupted && interrupted.reason !== gate?.reason) section('Attempt ended', '⚠️', [interrupted.reason]);
    }
    section('Private feedback', '📝', feedback.length ? feedback.flatMap(item => [
      `${title(item.source)} · ${localDate(item.created_at)}`, item.note,
      ...Object.entries(item.ratings).map(([key, value]) => `${criteria[key]} · ${ratings[value]}`),
    ].filter(Boolean)) : ['No feedback yet.']);
    this.updateReplayControls();
  }

  /** The stage part of a turn's story: lanes per body part, then each move with its own replay. */
  renderPerformed(panel, turn, cues) {
    if (!cues.length) {
      panel.append(this.element('p', 'No stage cues for this turn.', 'subtext'));
      return;
    }
    const played = cues.filter(cue => cue.status === 'played');
    if (played.length > 1 || (played.length === 1 && played[0].startMs > 0)) {
      const actions = this.element('div', undefined, 'row');
      actions.append(this.replayButton('Replay sequence', turn));
      panel.append(actions);
    }
    panel.append(this.laneTimeline(cues));
    const list = this.element('ul', undefined, 'behavior-cue-timeline');
    for (const cue of cues) {
      const item = this.element('li');
      const label = this.element('div');
      label.append(this.element('strong', cue.label || title(cue.id)));
      const description = [this.cueBand(cue), Number.isFinite(cue.intensity) ? `${Math.round(cue.intensity * 100)}% strength` : '',
        cue.sentence ? `sentence ${cue.sentence}${cue.startMs ? `, +${cue.startMs / 1000} s in` : ''}`
          : Number.isFinite(cue.startMs) ? `+${cue.startMs / 1000} s start` : '',
        Number.isFinite(cue.durationMs) ? `${cue.durationMs / 1000} s long` : '',
        cue.holdMs > 0 ? `held ${seconds(cue.holdMs)}` : '', cue.timing ? `asked to start ${cue.timing === 'then' ? 'after the last move' : 'with the last move'}` : '',
        cue.waitedFor?.length ? `waited ${seconds(cue.startMs - cue.requestedStartMs)} for ${partList(cue.waitedFor).toLowerCase()}` : '',
        lateness(cue) > ON_TIME_MS ? `stage started ${seconds(lateness(cue))} late` : '', title(cue.status || 'selected')];
      label.append(this.element('div', description.filter(Boolean).join(' · '), 'subtext'));
      item.append(label);
      if (cue.status === 'played' && Number.isInteger(cue.index)) item.append(this.replayButton('Replay', turn, cue));
      list.append(item);
    }
    panel.append(list);
  }

  /** Each game-mind dimension before and after the reply, as a bar in its own colour. */
  renderMoodShift(panel, commit) {
    const rows = this.element('div', undefined, 'ns-mood-shift');
    for (const key of EMOTIONS) {
      const before = commit.affectBefore[key];
      const after = commit.affectAfter[key];
      if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
      const row = this.element('div', undefined, 'ns-mood-row');
      row.style.setProperty('--chip', MOOD_COLORS[key][0]);
      const bar = this.element('span', undefined, 'ns-mood-bar');
      const fill = this.element('span');
      fill.style.setProperty('--value', after.toFixed(2));
      bar.append(fill);
      const change = after - before;
      row.append(this.element('span', AFFECT_STATS[key].label, 'ns-mood-name'), bar,
        this.element('span', `${before.toFixed(2)} → ${after.toFixed(2)}${Math.abs(change) >= 0.01 ? (change > 0 ? ' ▲' : ' ▼') : ''}`, 'ns-mood-values'));
      rows.append(row);
    }
    panel.append(rows);
  }

  async saveEpisode() {
    if (!this.detailTurn || this.byId('episode').hidden) return;
    const turnId = this.detailTurn.id;
    const button = this.byId('episode-save');
    button.disabled = true;
    try {
      const response = await fetch('/api/memory/episodes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turnId, title: this.byId('episode-title').value, summary: this.byId('episode-summary').value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The episode could not be saved.');
      if (this.detailId !== turnId) return;
      this.byId('episode-status').textContent = 'Saved to the memory library.';
    } catch (error) {
      if (this.detailId === turnId) this.byId('episode-status').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
}
