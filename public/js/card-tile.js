/**
 * The one card face (2026-12-30, Brad): name and cost on top, a strip of art, readable rules in a dark box, then a line
 * for counters and what it wears, with power and toughness in the corner. The stream board, the cockpit (which shows the
 * stream board) and the Play page all draw it. Its look is css/card-tile.css; a page only sets the card's size and --fs.
 *
 * The words are what is true now: the game's own rules for the card, so a Steam Vents under Harbinger of the Seas reads
 * "{T}: Add {U}." The catalog's printed text fills in only when the game sent none (old recordings).
 */
import { cardColors, isBasicLand, manaPips } from './card-face.js';
import { settingPills } from './permanents.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COLOR = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
const TINT = { W: '#e9dcae', U: '#7fb8e0', B: '#9a86a8', R: '#ec7d68', G: '#79bd86' };
export const shortName = name => String(name ?? '').split(/, | \/\/ /u)[0];

/** Bigger than printed right now. */
export const grown = c => c.base_toughness != null && (Number(c.power) > c.base_power || Number(c.toughness) > c.base_toughness);

export const artUrl = name => `/api/magic/art?name=${encodeURIComponent(name).replace(/'/gu, '%27')}${/\s+token$/iu.test(String(name).trim()) ? '&face=2' : ''}`;

/** The engine's lines as sentences: no HTML, no markers, no blank separators, and the card's name for {this}. */
export function rulesText(rules, name = '') {
  return (Array.isArray(rules) ? rules : rules ? [rules] : [])
    .flatMap(r => String(r ?? '').replace(/<br\s*\/?>/giu, '\n').replace(/<[^>]+>/gu, '')
      .replace(/&mdash;?/gu, '—').replace(/&ndash;?/gu, '–').replace(/&bull;?/gu, '•').replace(/&quot;/gu, '"').replace(/&#39;|&apos;/gu, '\'').replace(/&amp;/gu, '&')
      .replace(/([.)”"—])\s*:\s+(?=\S)/gu, '$1\n').split('\n'))
    .map(r => r.replace(/^\s*:\s*|\s*:\s*$/gu, '').replaceAll('{this}', shortName(name)).replace(/^(I{1,3}|IV|V)((?:, (?:I{1,3}|IV|V))*) - /u, '$1$2 — ').trim())
    .filter(r => r && !/^ICON_|^Card types in the number of/u.test(r));
}
/** The same without reminder text: "(This creature can block…)". */
export const shortText = lines => lines.map(l => l.replace(/\s*\([^()]*\)/gu, '').trim()).filter(Boolean);

const KEYWORD = /^(?:flying|first strike|double strike|deathtouch|haste|indestructible|lifelink|menace|reach|trample|vigilance|defender|flash|shroud|prowess|fear|intimidate|shadow|skulk|infect|wither|exalted|persist|undying|cascade|changeling|hexproof(?: from [^.]+)?|protection from [^.]+|ward\b.{1,22}|(?:toxic|annihilator|bushido|modular|afterlife|crew|equip|rampage|absorb|frenzy) ?[^ ]{0,8}|affinity for \w+|(?:plains|island|swamp|mountain|forest)walk)$/iu;
/** "Flying · Ward 4", for a card with no room for sentences. */
export function keywords(lines) {
  const out = [];
  for (const line of shortText(lines)) {
    if (/can't be blocked\.?$/iu.test(line) && line.length < 60) { out.push('Can’t be blocked'); continue; }
    const parts = line.replace(/\.$/u, '').split(/[,;] (?!from)/u).map(p => p.trim());
    if (parts.every(p => KEYWORD.test(p))) out.push(...parts.map(p => p.replace(/\{(\d+)\}/gu, '$1')).map(p => p[0].toUpperCase() + p.slice(1)));
  }
  return [...new Set(out)];
}

const MANA = /^\{T\}: Add (?:\{[^}]+\}(?:,? (?:or )?)?)+\.?$/u;
/** A Saga's words without the chapters it has already told. */
export function untold(lines, lore = 0) {
  const past = ['I', 'II', 'III', 'IV', 'V'].slice(0, Math.max(0, lore - 1));
  return past.length ? lines.filter(l => !past.includes(/^([IV]+) — /u.exec(l)?.[1])) : lines;
}
/** What a land has to say beyond the mana its pips show. How it entered is history. */
export const landLines = (lines, name) => isBasicLand(name) ? [] : shortText(lines).filter(l => !MANA.test(l) && !/^As .+ enters|^When .+ enters|enters (?:the battlefield )?tapped/iu.test(l));
const BASIC_TYPE = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
/** "Taps for {U} now", when something has changed the mana a land makes from what its card says; '' otherwise. */
export function landChange(mana, card) {
  const now = manaPips(mana), text = String(card?.oracle_text ?? ''), type = String(card?.type_line ?? '');
  if (!now.length || !type || isBasicLand(card.name) || /any|chosen|that type|gains/iu.test(text)) return '';
  const was = new Set([...Object.keys(BASIC_TYPE).filter(t => type.includes(t)).map(t => BASIC_TYPE[t]), ...[...text.matchAll(/Add ([^.\n]+)/gu)].flatMap(m => manaPips(m[1]))]);
  return now.length === was.size && now.every(p => was.has(p)) ? '' : `Taps for ${now.map(p => `{${p}}`).join('')} now`;
}
/** The colors a land taps for now, as pips: "{U}{R}". */
export const landMana = lines => [...new Set(lines.filter(l => MANA.test(l)).flatMap(l => manaPips(l.split('Add')[1])))].map(p => `{${p}}`).join('');

/** Counters as words. Power and toughness already show +1/+1s, but how many there are matters, so they are named too. */
export function counterWords(c) {
  const pills = settingPills(c);
  return [...pills.map(p => p.text), ...Object.entries(c.counters ?? {})
    .filter(([k, n]) => n > 0 && !/^loyalty$/iu.test(k) && !pills.some(p => p.kind === k.toLowerCase()))
    .map(([k, n]) => /^(?:p1p1|[+-]\d)/iu.test(k) ? `${k.replace(/^p1p1$/iu, '+1/+1')} ×${n}` : `${n} ${k}`)];
}

/**
 * Why a card in hand can't be cast, when the answer is a color of mana and that is certain; '' otherwise. `mine` is the
 * player's battlefield and pool. Anything it can't read plainly (any color, odd amounts, other ways to pay) stays quiet.
 */
export function missingMana(card, { battlefield = [], mana_pool: pool = {} } = {}) {
  const rules = (card.rules ?? []).join('\n');
  if (!card.mana_cost || /rather than pay|without paying|convoke|spend mana as though/iu.test(rules)) return '';
  const need = [...new Set(manaPips(card.mana_cost).filter(p => COLOR[p]))];
  const makes = c => {
    const lines = rulesText(c.rules, c.name).flatMap(l => /\badds? .+/iu.exec(l)?.[0] ?? []);
    return { any: lines.some(l => /any|color|that (?:land|type)|choos|equal/iu.test(l)), of: new Set(lines.flatMap(l => manaPips(l))) };
  };
  if (battlefield.some(c => /spend mana as though|mana of any/iu.test((c.rules ?? []).join('\n')) || makes(c).any)) return '';
  for (const p of need) {
    if (Object.entries(pool ?? {}).some(([k, n]) => n > 0 && k.toLowerCase() in { [p.toLowerCase()]: 1, [COLOR[p]]: 1 })) continue;
    const from = battlefield.filter(c => makes(c).of.has(p));
    if (!from.length) return `No ${COLOR[p]} mana`;
    if (from.every(c => c.tapped)) return `${COLOR[p][0].toUpperCase()}${COLOR[p].slice(1)} mana is tapped`;
  }
  return '';
}

/** A mana symbol of our own drawing. */
export function pip(s) {
  const k = String(s).toUpperCase();
  if (/^[WUBRGCT]$/u.test(k)) return `<i class="mp mp-${k}" role="img" aria-label="${k === 'T' ? 'tap' : COLOR[k] ?? 'colorless'}"></i>`;
  const [a, b] = k.split('/');
  return b ? `<i class="mp mp-H" style="--a:var(--mp-${/^[WUBRG]$/u.test(a) ? a : 'C'});--b:var(--mp-${/^[WUBRG]$/u.test(b) ? b : a})">${esc(b === 'P' ? 'φ' : k.replace('/', ''))}</i>` : `<i class="mp">${esc(k)}</i>`;
}
/** Keywords printed one to a line read as one line: "Flash, flying, vigilance". */
function joined(lines) {
  const out = []; let run = [];
  const flush = () => { if (run.length) { const t = run.join(', '); out.push(t[0] + t.slice(1).toLowerCase().replace(/\{[a-z]\}/gu, m => m.toUpperCase())); run = []; } };
  for (const l of lines) if (l.length < 40 && l.split(', ').every(p => KEYWORD.test(p))) run.push(l); else { flush(); out.push(l); }
  flush(); return out;
}
export const rich = text => esc(text).replace(/\{([^{}\s]{1,5})\}/gu, (_, s) => pip(s));
export const tintOf = (cost, lines = []) => { const c = cardColors(cost, lines.join('\n')); return !c.length ? '#a58fb3' : c.length > 1 ? '#e6bf6e' : TINT[c[0]]; };

/**
 * The inside of a card. `level`: 'full' (rules), 'words' (keywords only), 'land' (a tile with its name and what it taps
 * for), 'wide' (a low tile with rules beside the art, for a land with something to say). c: { name, cost, lines, kw, pt, note, why }. The page owns the outer element, its size, clicks and glow.
 */
export function faceHtml(c, level = 'full') {
  const says = level === 'full' || level === 'wide', text = says ? joined(shortText(c.lines ?? [])).join('\n') : level === 'words' ? (c.kw ?? keywords(c.lines ?? [])).join(' · ') : '';
  const size = text.length > 230 ? ' cf-s' : text.length < 60 ? ' cf-l' : '', pips = manaPips(c.cost);
  return `<div class="cf cf-${level}${size}" style="--ct:${tintOf(c.cost, c.lines)}"><div class="cf-top"><b${/[^\s-]{10}/u.test(c.name) ? ' class="cf-long"' : ''}>${esc(says ? String(c.name).split(' // ')[0] : shortName(c.name))}</b>${pips.length ? `<span class="cf-cost">${pips.map(pip).join('')}</span>` : ''}</div>`
    + `<div class="cf-art" style="background-image:url('${esc(artUrl(c.art ?? c.name))}')"></div>`
    + (text ? `<div class="cf-text">${rich(text)}</div>` : '')
    + (c.why ? `<div class="cf-why">${esc(c.why)}</div>` : '')
    + (c.note || c.pt ? `<div class="cf-foot"><span>${rich(c.note ?? '')}</span>${c.pt ? `<b class="cf-pt${c.up ? ' up' : ''}">${esc(c.pt)}</b>` : ''}</div>` : '') + '</div>';
}

/** Long rules end on a whole line with "…" instead of being sliced through the middle. Call after the cards are on the page. */
export function trimText(root) {
  const boxes = [...root.querySelectorAll('.cf-text')];
  for (const e of boxes) e.style.removeProperty('--lines');
  const fits = boxes.map(e => ({ e, room: e.clientHeight, all: e.scrollHeight, line: parseFloat(getComputedStyle(e).lineHeight), pad: parseFloat(getComputedStyle(e).fontSize) * .64 }));
  for (const { e, room, all, line, pad } of fits) if (all > room + 2 && line) e.style.setProperty('--lines', String(Math.max(1, Math.floor((room - pad + 1) / line))));
}

/** The big readable card for hovering: everything, reminder text and type line included. */
export function zoomHtml(c, catalog = null) {
  const lines = c.lines?.length ? c.lines : String(catalog?.oracle_text ?? '').split('\n').filter(Boolean), cost = c.cost || catalog?.mana_cost || '';
  return `<div class="cz" style="--ct:${tintOf(cost, lines)}"><div class="cz-art" style="background-image:url('${esc(artUrl(c.art ?? c.name))}')"></div><div class="cz-b"><h3><span>${esc(c.name)}</span><span class="cf-cost">${manaPips(cost).map(pip).join('')}</span></h3>`
    + `<div class="cz-type">${esc([catalog?.type_line ?? c.types?.join(' '), c.pt].filter(Boolean).join(' · '))}</div>${lines.map(l => `<p>${rich(l)}</p>`).join('')}${(c.notes ?? [c.note, c.why]).filter(Boolean).map(n => `<p class="cz-note">${rich(n)}</p>`).join('')}</div></div>`;
}
