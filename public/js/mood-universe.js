// Steve's Game Mind: posture, momentum and confidence over his games, drawn as a glowing river of
// three stacked streams (a streamgraph), with Rainbow Spaghetti — one neon line per dimension — tucked
// behind a toggle. Sparkle stars and hearts mark the peaks, moon markers show where he slept, and
// the scrubber shows what was said at any point. Read-only: it fetches /api/affect/history.
import { MOOD_COLORS, HEART, TWINKLE, calmMotion, spotPattern } from './mood-prism.js';
import { moodLabel } from './feelings.js';

// Bottom to top in the river: confidence underneath, momentum, then posture riding on top.
export const RIVER_ORDER = ['confidence', 'momentum', 'posture'];
const NAMES = { posture: 'Posture', momentum: 'Momentum', confidence: 'Confidence' };
const W = 920;
const H = 340;
const PAD = { left: 34, right: 26, top: 26, bottom: 30 };
// A crest worth marking: clearly above the resting middle (0.5).
const PEAK = 0.62;

/** The same mood names the server gives (server/affect.mjs getAffectMoodLabel). */
export function moodName(s) {
  return moodLabel(s);
}

/** Indexes where an emotion crests: at least PEAK and no lower than either neighbour. */
export function peaksOf(points, key) {
  const peaks = [];
  points.forEach((point, i) => {
    const v = point.state[key];
    const prev = points[i - 1]?.state[key] ?? -1;
    const next = points[i + 1]?.state[key] ?? -1;
    if (v >= PEAK && v >= prev && v > next) peaks.push(i);
  });
  return peaks;
}

/** A smooth path through points (Catmull-Rom turned into Bézier curves). */
function smooth(pts, move = true) {
  if (!pts.length) return '';
  let d = `${move ? 'M' : 'L'}${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] || pts[i], pts[i], pts[i + 1], pts[i + 2] || pts[i + 1]];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class MoodUniverse {
  constructor(document) {
    this.document = document;
    this.dialog = document.getElementById('mood-universe');
    this.chart = document.getElementById('mood-universe-chart');
    this.scrubber = document.getElementById('mood-universe-scrubber');
    this.readout = document.getElementById('mood-universe-readout');
    this.status = document.getElementById('mood-universe-status');
    this.chips = document.getElementById('mood-universe-chips');
    this.riverButton = document.getElementById('mood-universe-river');
    this.spaghettiButton = document.getElementById('mood-universe-spaghetti');
    this.points = [];
    this.view = 'river';
    this.hidden = new Set();
    this.index = 0;
    if (!this.dialog) return;
    document.getElementById('mood-universe-close')?.addEventListener('click', () => this.close());
    this.riverButton?.addEventListener('click', () => this.setView('river'));
    this.spaghettiButton?.addEventListener('click', () => this.setView('spaghetti'));
    this.scrubber?.addEventListener('input', () => this.setIndex(Number(this.scrubber.value)));
    this.chart?.addEventListener('pointermove', event => this.hover(event));
    this.dialog.addEventListener('click', event => { if (event.target === this.dialog) this.close(); });
    this.renderChips();
  }

  get isOpen() { return Boolean(this.dialog?.open); }

  async open() {
    if (!this.dialog) return;
    this.dialog.classList.toggle('is-calm', calmMotion());
    if (!this.dialog.open) this.dialog.showModal?.();
    await this.load();
  }

  close() { if (this.dialog?.open) this.dialog.close?.(); }

  /** Called whenever the cockpit hears a new mood; reloads only while the panel is open. */
  refreshIfOpen() { if (this.isOpen) this.load(); }

  async load() {
    try {
      const response = await fetch('/api/affect/history?limit=240');
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('Mood history isn\'t online yet. Restart Steve to load it.'); }
      if (!response.ok || !data.ok) throw new Error(data.error || 'Could not load mood history.');
      const atEnd = this.index >= this.points.length - 1;
      this.points = data.points || [];
      if (atEnd || this.index >= this.points.length) this.index = Math.max(0, this.points.length - 1);
      this.status.textContent = this.points.filter(p => !p.sleep).length
        ? '' : 'His mood river fills in as you chat. Every turn adds a point.';
    } catch (error) {
      this.points = [];
      this.status.textContent = error.message;
    }
    this.render();
  }

  setView(view) {
    this.view = view;
    this.riverButton?.setAttribute('aria-pressed', String(view === 'river'));
    this.spaghettiButton?.setAttribute('aria-pressed', String(view === 'spaghetti'));
    this.render();
  }

  toggleEmotion(key) {
    if (this.hidden.has(key)) this.hidden.delete(key);
    else if (this.hidden.size < RIVER_ORDER.length - 1) this.hidden.add(key);
    this.renderChips();
    this.render();
  }

  renderChips() {
    if (!this.chips) return;
    this.chips.replaceChildren(...[...RIVER_ORDER].reverse().map(key => {
      const chip = this.document.createElement('button');
      chip.type = 'button';
      chip.className = 'mood-chip';
      chip.dataset.emotion = key;
      chip.style.setProperty('--chip', MOOD_COLORS[key][0]);
      chip.setAttribute('aria-pressed', String(!this.hidden.has(key)));
      chip.textContent = NAMES[key];
      chip.addEventListener('click', () => this.toggleEmotion(key));
      return chip;
    }));
  }

  x(i) {
    const n = this.points.length;
    return n <= 1 ? W / 2 : PAD.left + (i / (n - 1)) * (W - PAD.left - PAD.right);
  }

  hover(event) {
    const svg = this.chart?.querySelector?.('svg');
    if (!svg || this.points.length < 2) return;
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * W;
    const step = (W - PAD.left - PAD.right) / (this.points.length - 1);
    this.setIndex(Math.round((x - PAD.left) / step));
  }

  setIndex(i) {
    this.index = Math.max(0, Math.min(this.points.length - 1, Number.isFinite(i) ? i : 0));
    if (this.scrubber) this.scrubber.value = String(this.index);
    const cursor = this.chart?.querySelector?.('.universe-cursor');
    if (cursor) {
      const x = this.x(this.index).toFixed(1);
      cursor.setAttribute('x1', x);
      cursor.setAttribute('x2', x);
    }
    this.renderReadout();
  }

  render() {
    if (!this.chart) return;
    const n = this.points.length;
    if (this.scrubber) {
      this.scrubber.max = String(Math.max(0, n - 1));
      this.scrubber.disabled = n < 2;
      this.scrubber.value = String(this.index);
    }
    const shown = RIVER_ORDER.filter(key => !this.hidden.has(key));
    const body = !n ? '' : this.view === 'river' ? this.river(shown) : this.spaghetti(shown);
    const gradients = RIVER_ORDER.map(key => `<linearGradient id="band-${key}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${MOOD_COLORS[key][0]}" stop-opacity=".95"/>
      <stop offset="1" stop-color="${MOOD_COLORS[key][1]}" stop-opacity=".7"/></linearGradient>`).join('');
    const sleeps = this.points.map((p, i) => p.sleep ? `<g class="universe-sleep"><line x1="${this.x(i).toFixed(1)}" x2="${this.x(i).toFixed(1)}" y1="${PAD.top}" y2="${H - PAD.bottom}"/>
      <text x="${this.x(i).toFixed(1)}" y="${PAD.top - 8}">☾ slept</text></g>` : '').join('');
    this.chart.innerHTML = `<svg class="universe-svg" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="${this.view === 'river' ? 'Streamgraph' : 'Rainbow Spaghetti'} of Steve's mood across ${n} points">
      <defs>${gradients}${spotPattern('universe-spots', 34, '#ffffff', '#ff9fdc')}
        <filter id="universe-glow" x="-10%" y="-30%" width="120%" height="160%">
          <feGaussianBlur stdDeviation="6" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <rect class="universe-print" x="0" y="0" width="${W}" height="${H}" fill="url(#universe-spots)"/>
      ${sleeps}${body}
      <line class="universe-cursor" x1="0" x2="0" y1="${PAD.top - 4}" y2="${H - PAD.bottom + 4}"/>
    </svg>`;
    this.setIndex(this.index);
  }

  /** The streamgraph: emotions stacked and centred, so the river swells when he feels a lot. */
  river(shown) {
    const pts = this.points.length === 1 ? [this.points[0], this.points[0]] : this.points;
    const xs = this.points.length === 1 ? [PAD.left, W - PAD.right] : pts.map((_, i) => this.x(i));
    const totals = pts.map(p => shown.reduce((sum, key) => sum + p.state[key], 0));
    const scale = (H - PAD.top - PAD.bottom) / Math.max(1.2, ...totals);
    const mid = PAD.top + (H - PAD.top - PAD.bottom) / 2;
    const floors = pts.map((_, i) => mid + (totals[i] * scale) / 2);
    const bands = [];
    const marks = [];
    for (const key of shown) {
      const lower = pts.map((_, i) => [xs[i], floors[i]]);
      const upper = pts.map((p, i) => [xs[i], floors[i] - p.state[key] * scale]);
      const centre = pts.map((_, i) => (lower[i][1] + upper[i][1]) / 2);
      pts.forEach((_, i) => { floors[i] = upper[i][1]; });
      const d = `${smooth(upper)} ${smooth([...lower].reverse(), false)} Z`;
      bands.push(`<path class="universe-band" d="${d}" fill="url(#band-${key})"/>`);
      if (this.points.length > 1) {
        for (const i of peaksOf(this.points, key)) marks.push(this.mark(key, xs[i], centre[i], this.points[i].state[key]));
      }
    }
    return `<g class="universe-river" filter="url(#universe-glow)">${bands.join('')}</g>${marks.join('')}`;
  }

  /** Rainbow Spaghetti: one glowing neon line per emotion, crossing wherever they like. */
  spaghetti(shown) {
    const y = v => H - PAD.bottom - v * (H - PAD.top - PAD.bottom);
    const grid = [0, 0.5, 1].map(v => `<g class="universe-grid"><line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(v)}" y2="${y(v)}"/>
      <text x="${PAD.left - 8}" y="${y(v) + 4}">${v}</text></g>`).join('');
    const lines = [];
    const marks = [];
    for (const key of shown) {
      const pts = this.points.map((p, i) => [this.x(i), y(p.state[key])]);
      const color = MOOD_COLORS[key][0];
      lines.push(`<path class="spaghetti-glow" d="${smooth(pts)}" stroke="${color}"/>
        <path class="spaghetti-line" d="${smooth(pts)}" stroke="${color}"/>
        ${pts.map(([px, py]) => `<circle class="spaghetti-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.4" fill="${color}"/>`).join('')}`);
      for (const i of peaksOf(this.points, key)) marks.push(this.mark(key, pts[i][0], pts[i][1], this.points[i].state[key]));
    }
    return `${grid}<g filter="url(#universe-glow)">${lines.join('')}</g>${marks.join('')}`;
  }

  /** A sparkle star at a peak, or a heart when the peak is momentum. Bigger feelings, bigger marks. */
  mark(key, x, y, value) {
    const size = (1.7 + value * 1.4).toFixed(2);
    const shape = key === 'momentum' ? HEART : TWINKLE;
    const delay = ((x * 7) % 2400).toFixed(0);
    return `<g class="universe-peak" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${size})" style="animation-delay:-${delay}ms">
      <path d="${shape}" fill="#fff" stroke="${MOOD_COLORS[key][0]}" stroke-width="1.4"/><title>${NAMES[key]} peak ${value.toFixed(2)}</title></g>`;
  }

  renderReadout() {
    if (!this.readout) return;
    const point = this.points[this.index];
    if (!point) { this.readout.innerHTML = ''; return; }
    const when = new Date(point.at);
    const time = Number.isNaN(when.getTime()) ? '' : when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const pills = [...RIVER_ORDER].reverse().map(key => {
      const change = point.delta[key];
      const arrow = change > 0.004 ? '▲' : change < -0.004 ? '▼' : '';
      return `<span class="mood-pill" style="--chip:${MOOD_COLORS[key][0]}">${NAMES[key]} <b>${point.state[key].toFixed(2)}</b>${arrow ? ` <i>${arrow}</i>` : ''}</span>`;
    }).join('');
    const words = point.sleep ? '<p class="universe-words">☾ He slept here, and his mood settled back to resting.</p>'
      : `${point.heard ? `<p class="universe-words"><span>Brad</span>${escapeHtml(point.heard)}</p>` : ''}
         ${point.said ? `<p class="universe-words"><span>Steve</span>${escapeHtml(point.said)}</p>` : ''}`;
    this.readout.innerHTML = `<div class="universe-readout-head"><strong>Point ${this.index + 1} of ${this.points.length}</strong>
      <span class="universe-mood">${moodName(point.state)}</span><span class="subtext">${time}</span></div>
      <div class="universe-pills">${pills}</div>${words}`;
  }
}
