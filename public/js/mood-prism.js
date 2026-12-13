// The Mood Prism: Steve's six emotions as a holographic sticker star in the Chat sidebar.
// Each point reaches toward one emotion; the shape morphs when a turn moves his mood, and the
// emotion that moved most pops a little burst of glitter. It only reads the mood, never sets it.
import { MIND_ICONS, MOOD_COLORS, FEELING_LABELS } from './feelings.js';
import { burstFrom, sparkleLevel } from './sparkle.js';

// Around the star, clockwise from the top: the bright feelings on the right, the heavy ones on the left.
// Steve's game mind on three spokes: a triangle that leans toward how he's playing.
export const PRISM_ORDER = ['posture', 'momentum', 'confidence'];
export { MOOD_COLORS };
const LABELS = FEELING_LABELS;
const INNER = 20;
const REACH = 64;
const MORPH_MS = 700;

export const calmMotion = () => sparkleLevel() === 'off'
  || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

function corner(index, radius) {
  const angle = -Math.PI / 2 + index * (2 * Math.PI / PRISM_ORDER.length);
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}
const radiusOf = value => INNER + REACH * Math.max(0, Math.min(1, Number(value) || 0));
const pointsFor = values => PRISM_ORDER.map((key, i) => corner(i, radiusOf(values[key])).map(n => n.toFixed(1)).join(',')).join(' ');
const hexagon = radius => PRISM_ORDER.map((_, i) => corner(i, radius).map(n => n.toFixed(1)).join(',')).join(' ');

// A tiny heart and a four-point twinkle, both drawn around 0,0.
export const HEART = 'M0,3.2 C-5.5,-1.2 -3.2,-6.4 0,-3.4 C3.2,-6.4 5.5,-1.2 0,3.2 Z';
export const TWINKLE = 'M0,-6 C0.9,-1.2 1.2,-0.9 6,0 C1.2,0.9 0.9,1.2 0,6 C-0.9,1.2 -1.2,0.9 -6,0 C-1.2,-0.9 -0.9,-1.2 0,-6 Z';

/** Our own rosette spots for the trapper-keeper print: lopsided rings with a dot inside. */
export function spotPattern(id, size = 26, ink = '#2a0f35', accent = '#ff9fdc') {
  return `<pattern id="${id}" width="${size}" height="${size}" patternUnits="userSpaceOnUse" patternTransform="rotate(18)">
    <path d="M5,7 q3,-4 7,-1 q2,3 -1,6 q-4,2 -6,-1 q-1,-2 0,-4 Z" fill="none" stroke="${ink}" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="8.5" cy="8.5" r="1.4" fill="${accent}"/>
    <path d="M17,18 q4,-3 6,1 q1,3 -3,4 q-3,0 -4,-2 Z" fill="none" stroke="${ink}" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="20" cy="20.5" r="1.1" fill="${accent}"/>
    <circle cx="20" cy="6" r="1.2" fill="${ink}"/>
  </pattern>`;
}

export class MoodPrism {
  constructor(document, { onOpen = () => {} } = {}) {
    this.document = document;
    this.button = document.getElementById('mood-prism');
    this.values = null;
    this.frame = 0;
    if (!this.button) return;
    this.button.addEventListener('click', () => onOpen(this.button));
    this.build();
  }

  build() {
    const calm = calmMotion();
    this.button.classList?.toggle('is-calm', calm);
    const spin = calm ? '' : '<animateTransform attributeName="gradientTransform" type="rotate" from="0 .5 .5" to="360 .5 .5" dur="9s" repeatCount="indefinite"/>';
    const guides = [0.25, 0.5, 0.75, 1].map(v => `<polygon class="prism-guide" points="${hexagon(radiusOf(v))}"/>`).join('');
    const spokes = PRISM_ORDER.map((_, i) => {
      const [x, y] = corner(i, radiusOf(1));
      return `<line class="prism-spoke" x1="0" y1="0" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    }).join('');
    const labels = PRISM_ORDER.map((key, i) => {
      // The top label sits above its corner; the two bottom ones tuck under theirs so they stay inside the sticker.
      const [cx, cy] = corner(i, radiusOf(1) + (i === 0 ? 15 : 0));
      const [x, y] = i === 0 ? [cx, cy + 3] : [cx * 0.8, cy + 24];
      return `<text class="prism-label" x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${MOOD_COLORS[key][0]}">${MIND_ICONS[key] || ''} ${LABELS[key]}</text>`;
    }).join('');
    const dots = PRISM_ORDER.map(key => `<circle class="prism-dot" data-emotion="${key}" r="5" fill="${MOOD_COLORS[key][0]}"><title>${LABELS[key]}</title></circle>`).join('');
    const orbit = [0, 72, 144, 216, 288].map((deg, i) => {
      const [x, y] = [Math.cos(deg * Math.PI / 180) * 96, Math.sin(deg * Math.PI / 180) * 96];
      const shape = i % 2 ? TWINKLE : HEART;
      const color = ['#ff9fdc', '#ffd166', '#4ee6c9', '#c9a6ff', '#ff74c8'][i];
      return `<path class="prism-orbiter" d="${shape}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" fill="${color}"/>`;
    }).join('');
    this.button.innerHTML = `<svg class="prism-svg" viewBox="-112 -108 224 216" aria-hidden="true">
      <defs>
        <linearGradient id="prism-holo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#ff74c8"/><stop offset=".2" stop-color="#ffd166"/>
          <stop offset=".4" stop-color="#4ee6c9"/><stop offset=".6" stop-color="#72b5ff"/>
          <stop offset=".8" stop-color="#c77dff"/><stop offset="1" stop-color="#ff74c8"/>${spin}
        </linearGradient>
        <radialGradient id="prism-shine" cx=".35" cy=".3" r=".8">
          <stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/>
        </radialGradient>
        ${spotPattern('prism-spots', 22)}
        <filter id="prism-glow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="5" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <g class="prism-orbit">${orbit}</g>
      ${guides}${spokes}
      <g filter="url(#prism-glow)">
        <polygon class="prism-shape prism-sticker" points="0,0"/>
        <polygon class="prism-shape prism-holo" points="0,0"/>
        <polygon class="prism-shape prism-print" points="0,0"/>
        <polygon class="prism-shape prism-shine" points="0,0"/>
      </g>
      ${dots}${labels}
    </svg>`;
    this.shapes = [...(this.button.querySelectorAll?.('.prism-shape') || [])];
    this.dots = Object.fromEntries([...(this.button.querySelectorAll?.('.prism-dot') || [])].map(dot => [dot.dataset.emotion, dot]));
  }

  /** Draw the star for a mood, morphing from the last one. */
  update(affect) {
    if (!this.button || !affect || !PRISM_ORDER.every(key => Number.isFinite(affect[key]))) return;
    const next = Object.fromEntries(PRISM_ORDER.map(key => [key, affect[key]]));
    const label = PRISM_ORDER.map(key => `${LABELS[key]} ${next[key].toFixed(2)}`).join(', ');
    this.button.setAttribute('aria-label', `Steve's mood: ${label}. Open his Game Mind.`);
    for (const key of PRISM_ORDER) {
      const title = this.dots[key]?.querySelector?.('title');
      if (title) title.textContent = `${LABELS[key]} ${next[key].toFixed(2)}`;
    }
    const from = this.values;
    this.values = next;
    if (!from || calmMotion() || !globalThis.requestAnimationFrame) {
      this.draw(next);
      return;
    }
    const moved = PRISM_ORDER.map(key => [key, next[key] - from[key]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    if (Math.abs(moved[1]) < 0.005) return this.draw(next);
    cancelAnimationFrame(this.frame);
    const start = performance.now();
    const step = now => {
      const t = Math.min(1, (now - start) / MORPH_MS);
      const ease = 1 - (1 - t) ** 3;
      this.draw(Object.fromEntries(PRISM_ORDER.map(key => [key, from[key] + (next[key] - from[key]) * ease])));
      if (t < 1) this.frame = requestAnimationFrame(step);
      else this.pop(moved);
    };
    this.frame = requestAnimationFrame(step);
  }

  draw(values) {
    const points = pointsFor(values);
    for (const shape of this.shapes) shape.setAttribute('points', points);
    PRISM_ORDER.forEach((key, i) => {
      const dot = this.dots[key];
      if (!dot) return;
      const [x, y] = corner(i, radiusOf(values[key]));
      dot.setAttribute('cx', x.toFixed(1));
      dot.setAttribute('cy', y.toFixed(1));
    });
  }

  /** The emotion that moved most gets a glitter pop in its own colours. */
  pop([key, change]) {
    const dot = this.dots[key];
    if (!dot || Math.abs(change) < 0.04) return;
    dot.classList.remove('is-popping');
    void dot.getBBox?.();
    dot.classList.add('is-popping');
    burstFrom(dot, { count: 12, speed: 110, size: 5, colors: [...MOOD_COLORS[key], '#fff3ff', '#ffd1ee'] });
  }
}
