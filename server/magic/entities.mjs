// Environment 65: XMage's rules text carries HTML entities ("Landfall &mdash; Whenever", "&bull Put"): plain text.
const ENTITIES = { mdash: '—', ndash: '–', bull: '•', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', rsquo: '’', lsquo: '‘', minus: '−' };
export function decodeEntities(text) {
  return String(text).replace(/&(#\d+|[a-z]+);?/giu, (m, e) => (e[0] === '#' ? String.fromCodePoint(Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m));
}
