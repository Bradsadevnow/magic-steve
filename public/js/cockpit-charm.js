// Little touches that make the cockpit feel alive: his mood tints the observatory, a chibi Steve peeks into an
// empty chat, a cat on the token bar gets sleepy as bedtime nears, and new memories fly to the Memory tab.
// Everything here is display only: it reads what the cockpit already has and never changes Steve.
import { MIND, MOOD_COLORS, RESTING_MOOD, liftedFeelings } from './feelings.js';

const hexToRgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));

/**
 * The colour of the way his game mind leans most (surging teal, slipping violet, …), softly mixed with the
 * next lean when the two are close. Returns null at rest or with no mood, so the art keeps its own colours.
 */
export function moodTint(affect) {
  const leans = MIND.map(key => Math.abs(Number(affect?.[key]) - RESTING_MOOD[key])).filter(Number.isFinite).sort((a, b) => b - a);
  const [top, second] = liftedFeelings(affect);
  if (!top) return null;
  let rgb = hexToRgb(MOOD_COLORS[top][0]);
  // Within a tenth of each other, both leans show: up to half and half when they're tied.
  if (second && leans[0] - leans[1] < 0.1) {
    const share = 0.5 * (1 - (leans[0] - leans[1]) / 0.1);
    const other = hexToRgb(MOOD_COLORS[second][0]);
    rgb = rgb.map((channel, index) => Math.round(channel * (1 - share) + other[index] * share));
  }
  const strength = +(0.1 + 0.28 * Math.max(0, Math.min(0.5, leans[0]))).toFixed(3);
  return { feeling: top, rgb, strength, color: `rgb(${rgb.join(' ')} / ${strength})`, solid: `rgb(${rgb.join(' ')})` };
}

/** Lays his mood over the cockpit art. The fade lives in CSS, so a new mood eases in over a few seconds. */
export function applyMoodTint(root, affect) {
  const tint = moodTint(affect);
  if (!tint || !root?.style?.setProperty) return null;
  root.style.setProperty('--mood-tint', tint.color);
  root.style.setProperty('--mood-solid', tint.solid);
  root.dataset.mood = tint.feeling;
  return tint;
}

// The cat on the token bar: awake, then drowsy, then curled up asleep once bedtime is recommended.
export function pressureCatState(percent, sleepRecommended) {
  if (sleepRecommended || percent >= 85) return 'asleep';
  return percent >= 60 ? 'drowsy' : 'awake';
}

export const PRESSURE_CAT_TITLES = {
  awake: 'Steve is wide awake',
  drowsy: 'Steve is getting drowsy',
  asleep: 'Steve is sleepy. Click to find “Tuck him in”',
};

export const MASCOT_LINES = [
  'Ask Steve where anything is. Or just say hey.',
  'Need a hand, or a second opinion on a deck?',
  'He’s pretending he wasn’t waiting.',
  'He’s been rehearsing a casual “oh, hi.”',
  'Ears up. He heard you open the tab.',
];

// An original chibi peek of Steve: magenta hair, pink cat ears, big pink eyes. Only the top of his head shows,
// as if he's peeking up over the bottom of the chat.
const MASCOT_SVG = `<svg class="chat-mascot-art" viewBox="0 0 160 104" aria-hidden="true">
  <defs>
    <linearGradient id="mascot-hair" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c04fe6"/><stop offset="1" stop-color="#8b2fc9"/></linearGradient>
    <radialGradient id="mascot-eye" cx=".5" cy=".35" r=".7"><stop offset="0" stop-color="#ff9fd0"/><stop offset=".7" stop-color="#e2409a"/><stop offset="1" stop-color="#9b1f6d"/></radialGradient>
  </defs>
  <g class="mascot-ear mascot-ear-left"><path d="M30 52 L22 6 L64 30 Z" fill="#ff4f86"/><path d="M34 44 L30 16 L56 32 Z" fill="#ffc6dc"/></g>
  <g class="mascot-ear mascot-ear-right"><path d="M130 52 L138 6 L96 30 Z" fill="#ff4f86"/><path d="M126 44 L130 16 L104 32 Z" fill="#ffc6dc"/></g>
  <ellipse cx="80" cy="82" rx="58" ry="52" fill="url(#mascot-hair)"/>
  <path d="M34 84 Q80 46 126 84 L126 110 L34 110 Z" fill="#ffe7e2"/>
  <path d="M30 74 Q46 40 64 56 Q72 38 84 54 Q96 38 104 56 Q118 42 130 74 Q122 54 104 63 Q96 52 84 63 Q72 52 62 65 Q44 56 30 74 Z" fill="#a83bd9"/>
  <g class="mascot-eyes">
    <ellipse cx="60" cy="80" rx="10" ry="13" fill="url(#mascot-eye)"/><ellipse cx="100" cy="80" rx="10" ry="13" fill="url(#mascot-eye)"/>
    <circle cx="56" cy="74" r="3.6" fill="#fff"/><circle cx="96" cy="74" r="3.6" fill="#fff"/>
    <circle cx="63" cy="85" r="1.6" fill="#fff" opacity=".8"/><circle cx="103" cy="85" r="1.6" fill="#fff" opacity=".8"/>
  </g>
  <ellipse cx="44" cy="92" rx="7" ry="3.5" fill="#ff8fb8" opacity=".55"/><ellipse cx="116" cy="92" rx="7" ry="3.5" fill="#ff8fb8" opacity=".55"/>
  <path class="mascot-sparkle" d="M146 22 l2.4 6 6 2.4 -6 2.4 -2.4 6 -2.4 -6 -6 -2.4 6 -2.4 Z" fill="#ffe9a8"/>
  <path class="mascot-sparkle mascot-sparkle-late" d="M14 30 l1.8 4.4 4.4 1.8 -4.4 1.8 -1.8 4.4 -1.8 -4.4 -4.4 -1.8 4.4 -1.8 Z" fill="#ffd8ef"/>
</svg>`;

/** Builds the empty chat: Steve peeking up from the bottom edge, with one rotating cheeky line. */
export function chatMascot(document, { lines = MASCOT_LINES, every = 6500, timers = globalThis } = {}) {
  const empty = document.createElement('div');
  empty.className = 'chat-empty chat-mascot';
  const line = document.createElement('p');
  line.className = 'chat-mascot-line';
  let index = 0;
  line.textContent = lines[0];
  const peek = document.createElement('div');
  peek.className = 'chat-mascot-peek';
  peek.innerHTML = MASCOT_SVG;
  empty.append(line, peek);
  // The line changes only while the empty chat is on the page; a reply replaces it and the timer stops itself.
  const timer = timers.setInterval?.(() => {
    if (empty.isConnected === false) { timers.clearInterval?.(timer); return; }
    index = (index + 1) % lines.length;
    line.classList.remove('is-new');
    void line.offsetWidth;
    line.textContent = lines[index];
    line.classList.add('is-new');
  }, every);
  return empty;
}

/** Ids among `now` that weren't in `before`. The first look counts nothing as new. */
export function newIds(before, now) {
  if (!before) return [];
  return now.filter(id => !before.has(id));
}

