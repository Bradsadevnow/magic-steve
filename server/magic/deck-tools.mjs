// Steve's deck tools for the chat (2026-12-13, D-021): find decks on the user's shelf, and suggest a match. Both only
// read the deck folders. A suggestion becomes a card in the chat; Brad clicks it to fill the Table's setup and
// deals himself, so nothing here starts a game.
import { defaultDeckRoots, listDecks } from './decks.mjs';

const SHOWN = 8;
const RUNS = new Set(['coaching', 'autonomous', 'benchmark']);

const words = text => String(text || '').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim().split(' ').filter(Boolean);
const colorSet = text => [...new Set(String(text || '').toUpperCase().replace(/[^WUBRGC]/gu, '').split('').filter(Boolean))];
const brief = d => ({ name: d.name, category: d.category, colors: d.colors || 'C', cover: d.cover ?? null, count: d.count ?? null, path: d.path });

/** How well one deck matches: every query word must hit its name, folder or cover card; the name counts most. */
function score(d, terms) {
  if (!terms.length) return 1;
  const name = words(d.name).join(' ');
  const rest = `${words(d.category).join(' ')} ${words(d.cover).join(' ')}`;
  let total = 0;
  for (const t of terms) {
    if (name.split(' ').includes(t)) total += 3;
    else if (name.includes(t)) total += 2;
    else if (rest.includes(t)) total += 1;
    else return 0;
  }
  return total;
}

/** Search the shelf. colors keeps decks with every colour asked for, exact matches first. */
export function findDecks({ query = null, colors = null } = {}, { roots = defaultDeckRoots() } = {}) {
  const terms = words(query);
  const want = colorSet(colors);
  const all = listDecks({ roots });
  const hits = [];
  for (const d of all) {
    const has = colorSet(d.colors || 'C');
    if (want.length && !want.every(c => has.includes(c))) continue;
    const s = score(d, terms);
    if (!s) continue;
    const exact = want.length && has.length === want.length ? 1 : 0;
    hits.push({ d, rank: s * 2 + exact });
  }
  hits.sort((a, b) => b.rank - a.rank || a.d.name.localeCompare(b.d.name));
  return { source: 'decks', query: query || null, colors: want.join('') || null, total: hits.length, shelf: all.length,
    decks: hits.slice(0, SHOWN).map(h => brief(h.d)) };
}

/** Find one deck by name: exact first, then the single best search hit. */
function pick(name, all) {
  const wanted = String(name || '').trim();
  if (!wanted) return null;
  const lower = wanted.toLowerCase();
  const plain = words(wanted).join(' ');
  const exact = all.find(d => d.name.toLowerCase() === lower || d.path.toLowerCase() === lower)
    || all.find(d => words(d.name).join(' ') === plain);
  if (exact) return { deck: brief(exact), guessed: false };
  const terms = words(wanted);
  const ranked = all.map(d => ({ d, s: score(d, terms) })).filter(x => x.s).sort((a, b) => b.s - a.s || a.d.name.localeCompare(b.d.name));
  return ranked.length ? { deck: brief(ranked[0].d), guessed: true } : null;
}

/** A match for Brad to set up: the decks it names, resolved on the shelf. Never starts anything. */
export function suggestMatch({ deck, opponent = null, run = null } = {}, { roots = defaultDeckRoots() } = {}) {
  const all = listDecks({ roots });
  const mine = pick(deck, all);
  const theirs = opponent ? pick(opponent, all) : null;
  const missing = [];
  if (!mine) missing.push(String(deck));
  if (opponent && !theirs) missing.push(String(opponent));
  return {
    source: 'match',
    deck: mine?.deck ?? null,
    opponent: theirs?.deck ?? null,
    guessed: [mine?.guessed && mine.deck.name, theirs?.guessed && theirs.deck.name].filter(Boolean),
    run: RUNS.has(run) ? run : 'coaching',
    missing,
  };
}

/** The result as Steve reads it: names only, no file paths. */
export function deckResultText(fetched) {
  if (fetched.source === 'decks') {
    const asked = [fetched.query && `"${fetched.query}"`, fetched.colors && `colors ${fetched.colors}`].filter(Boolean).join(', ') || 'anything';
    if (!fetched.decks.length) return `TOOL RESULT (find_decks): no deck on the user's shelf matches ${asked} (${fetched.shelf} decks in all). Try other words or fewer colours.`;
    const lines = fetched.decks.map(d => `- ${d.name} [${d.colors}] · ${d.category}${d.cover ? ` · cover card ${d.cover}` : ''}${d.count ? ` · ${d.count} cards` : ''}`);
    const more = fetched.total > fetched.decks.length ? `\n(${fetched.total - fetched.decks.length} more match; The user sees these ${fetched.decks.length} as cards he can click.)` : '\n(The user sees these as cards he can click to pick a deck.)';
    return `TOOL RESULT (find_decks) for ${asked} — decks on the user's shelf:\n${lines.join('\n')}${more}`;
  }
  if (fetched.source === 'match') {
    if (!fetched.deck) return `TOOL RESULT (suggest_match): no deck called "${fetched.missing[0]}" is on the shelf, so there is no card. Use find_decks to get exact names.`;
    const vs = fetched.opponent ? ` against the Mage on ${fetched.opponent.name}` : ' (the Mage keeps whatever deck is picked for him)';
    const guessed = fetched.guessed.length ? ` You named it loosely, so it matched ${fetched.guessed.join(' and ')}; say so.` : '';
    const missing = fetched.missing.length ? ` "${fetched.missing.join('", "')}" is not on the shelf.` : '';
    return `TOOL DONE (suggest_match): a card is now in the chat offering ${fetched.deck.name}${vs}, ${fetched.run}. It is NOT set up yet: say the card is there for them to click when they want it. Clicking fills in the Table; they deal the game themselves.${guessed}${missing}`;
  }
  return '';
}
