// Card names in Steve's text (2026-12-14). One matcher serves the page, where named cards become chips you can hover
// and open, and the server, where a deck memory is tagged with exactly the deck cards it names. It only knows the
// names it is given (the decklist, his lookups), so a misspelled or invented card never lights up.

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
// Curly apostrophes and quotes count as straight ones; each is one character either way, so positions still line up.
const plain = text => String(text ?? '').replace(/[‘’ʼ]/gu, "'");

/** A matcher for these card names. Double-faced "A // B" names also match their front face, "A". */
export function cardMatcher(cardNames) {
  const byKey = new Map();
  for (const raw of cardNames || []) {
    const name = String(raw ?? '').trim();
    if (!name) continue;
    for (const form of [name, name.split(' // ')[0].trim()]) {
      const key = plain(form).toLowerCase();
      if (form.length >= 3 && !byKey.has(key)) byKey.set(key, name);
    }
  }
  // The short names legends go by (2026-12-22): "Felothar" for Felothar the Steadfast, "Baldin" for Baldin, Century
  // Herdmaster. Only the part before a comma, or a single word before "the"; never a name another card already uses,
  // and never one two cards share.
  const shortCounts = new Map();
  const shorts = [];
  for (const raw of cardNames || []) {
    const name = String(raw ?? '').trim();
    const short = /^([^,]{4,}?),\s/u.exec(name)?.[1] ?? /^(\p{Lu}[\p{L}'-]{3,}) the \p{Lu}/u.exec(name)?.[1];
    if (!short) continue;
    const key = plain(short).toLowerCase();
    shortCounts.set(key, (shortCounts.get(key) ?? 0) + 1);
    shorts.push([key, name]);
  }
  for (const [key, name] of shorts) if (shortCounts.get(key) === 1 && !byKey.has(key)) byKey.set(key, name);
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length);
  const pattern = keys.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    : null;

  /** Every mention in the text, in order, longest name first where names overlap: { start, end, text, name }. */
  function find(text) {
    if (!pattern) return [];
    const source = plain(text);
    const found = [];
    for (const match of source.matchAll(pattern)) {
      found.push({ start: match.index, end: match.index + match[0].length, text: String(text).slice(match.index, match.index + match[0].length),
        name: byKey.get(match[0].toLowerCase()) });
    }
    return found;
  }

  /** The distinct card names the text mentions, in first-mention order. */
  function names(text) {
    return [...new Set(find(text).map(item => item.name))];
  }

  return { find, names, size: keys.length };
}
