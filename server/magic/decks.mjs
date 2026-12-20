/**
 * Deck discovery and .dck parsing for Magic Steve (steve-decks + XMage sample-decks).
 */
import fs from 'node:fs';
import path from 'node:path';

export const LAUNCHERS_DIR = () => process.env.MAGIC_LAUNCHERS?.trim() || 'C:/Users/bradl/dev';

export function defaultDeckRoots(dir = LAUNCHERS_DIR()) {
  return [
    { label: 'Steve Decks', dir: path.join(dir, 'steve-decks') },
    { label: 'Sample Decks', dir: path.join(dir, 'mage-bench', 'Mage.Client', 'release', 'sample-decks') },
  ];
}

const COLOR_HINTS = [
  ['W', /\b(Plains|Snow-Covered Plains|Sacred Foundry|Godless Shrine|Hallowed Fountain|Temple Garden|Inspiring Vantage|Sunbillow Verge|Clifftop Retreat|Glacial Fortress|Isolated Chapel|Sunpetal Grove|Flooded Strand|Windswept Heath|Marsh Flats|Arid Mesa|Adarkar Wastes|Caves of Koilos|Battlefield Forge|Brushland)\b/iu],
  ['U', /\b(Island|Snow-Covered Island|Hallowed Fountain|Watery Grave|Steam Vents|Breeding Pool|Spirebluff Canal|Darkslick Shores|Glacial Fortress|Drowned Catacomb|Sulfur Falls|Hinterland Harbor|Polluted Delta|Flooded Strand|Scalding Tarn|Misty Rainforest|Adarkar Wastes|Underground River|Shivan Reef|Yavimaya Coast)\b/iu],
  ['B', /\b(Swamp|Snow-Covered Swamp|Watery Grave|Blood Crypt|Overgrown Tomb|Godless Shrine|Blackcleave Cliffs|Darkslick Shores|Drowned Catacomb|Dragonskull Summit|Woodland Cemetery|Isolated Chapel|Polluted Delta|Bloodstained Mire|Verdant Catacombs|Marsh Flats|Underground River|Sulfurous Springs|Llanowar Wastes|Caves of Koilos)\b/iu],
  ['R', /\b(Mountain|Snow-Covered Mountain|Steam Vents|Blood Crypt|Stomping Ground|Sacred Foundry|Inspiring Vantage|Spirebluff Canal|Blackcleave Cliffs|Copperline Gorge|Sulfur Falls|Dragonskull Summit|Rootbound Crag|Clifftop Retreat|Scalding Tarn|Bloodstained Mire|Wooded Foothills|Arid Mesa|Shivan Reef|Sulfurous Springs|Karplusan Forest|Battlefield Forge|Sunbillow Verge)\b/iu],
  ['G', /\b(Forest|Snow-Covered Forest|Breeding Pool|Overgrown Tomb|Stomping Ground|Temple Garden|Razorverge Thicket|Copperline Gorge|Hinterland Harbor|Woodland Cemetery|Rootbound Crag|Sunpetal Grove|Misty Rainforest|Verdant Catacombs|Wooded Foothills|Windswept Heath|Yavimaya Coast|Llanowar Wastes|Karplusan Forest|Brushland)\b/iu],
];

const ARCHETYPE_HINTS = [
  ['WU', /\bAzorius\b/iu], ['UB', /\bDimir\b/iu], ['BR', /\bRakdos\b/iu], ['RG', /\bGruul\b/iu], ['WG', /\bSelesnya\b/iu],
  ['WB', /\bOrzhov\b/iu], ['UR', /\bIzzet\b/iu], ['BG', /\bGolgari\b/iu], ['WR', /\bBoros\b/iu], ['UG', /\bSimic\b/iu],
  ['W', /\bMono[- ]?White\b|\bWhite Weenie\b/iu], ['U', /\bMono[- ]?Blue\b/iu], ['B', /\bMono[- ]?Black\b/iu],
  ['R', /\bMono[- ]?Red\b|\bRed Deck Wins\b|\bBurn\b/iu], ['G', /\bMono[- ]?Green\b|\bElves\b|\bStompy\b/iu],
];

export function detectDeckColors(name, text) {
  const found = new Set();
  for (const [c, re] of COLOR_HINTS) {
    if (re.test(text)) found.add(c);
  }
  if (!found.size) {
    for (const [cols, re] of ARCHETYPE_HINTS) {
      if (re.test(name)) {
        for (const ch of cols) found.add(ch);
      }
    }
  }
  const ordered = ['W', 'U', 'B', 'R', 'G'].filter((c) => found.has(c)).join('');
  return ordered || 'C';
}

export function colorSortRank(colors) {
  const value = colors || 'C';
  if (value.length === 1) return ['W', 'U', 'B', 'R', 'G', 'C'].indexOf(value);
  return 10 + value.length;
}
export function parseDeck(text) {
  const main = [];
  const sideboard = [];
  for (const raw of String(text || '').split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^(NAME|AUTHOR|LAYOUT)\b/iu.test(line)) continue;
    const isSb = /^SB:\s*/iu.test(line);
    const body = isSb ? line.replace(/^SB:\s*/iu, '') : line;
    const m = /^(\d+)\s+(?:\[([^\]]+)\]\s+)?(.+)$/u.exec(body);
    if (!m) continue;
    const entry = { count: Number(m[1]), set: m[2] || null, name: m[3].trim() };
    if (isSb) sideboard.push(entry);
    else main.push(entry);
  }
  return {
    main,
    sideboard,
    mainCount: main.reduce((s, c) => s + c.count, 0),
    sideCount: sideboard.reduce((s, c) => s + c.count, 0),
  };
}

function normalizeCategory(rootLabel, rel) {
  if (!rel) return rootLabel;
  if (rootLabel === 'Steve Decks') return rootLabel;
  const s = rel.toLowerCase();
  if (/\bmodern\b/u.test(s)) return 'Modern';
  if (/\bstandard\b/u.test(s)) return 'Standard';
  if (/\blegacy\b/u.test(s)) return 'Legacy';
  if (/\bcommander\b|\bedh\b/u.test(s)) return 'Commander';
  if (/\bpauper\b/u.test(s)) return 'Pauper';
  if (/\bpioneer\b/u.test(s)) return 'Pioneer';
  if (/\bstarter\b|\bintro\b|\bduel\b/u.test(s)) return 'Starter & Intro';
  if (/\bdecks to beat\b/u.test(s)) return 'Decks to Beat';
  if (/\btop8\b|\bworlds\b|\bgp\b|\bpt\b/u.test(s)) return 'Top 8 & Worlds';
  return `${rootLabel} / ${rel.split('/')[0]}`;
}

const CATEGORY_ORDER = [
  'Steve Decks',
  'Standard',
  'Modern',
  'Pioneer',
  'Legacy',
  'Commander',
  'Pauper',
  'Decks to Beat',
  'Top 8 & Worlds',
  'Starter & Intro',
];

const BASIC_LANDS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
const LANDISH = /\b(Plains|Island|Swamp|Mountain|Forest|Wastes|Foundry|Shrine|Fountain|Garden|Vantage|Verge|Retreat|Fortress|Chapel|Grove|Strand|Heath|Flats|Mesa|Koilos|Forge|Brushland|Grave|Vents|Pool|Canal|Shores|Catacombs?|Falls|Harbor|Delta|Tarn|Rainforest|River|Reef|Coast|Crypt|Tomb|Cliffs|Summit|Cemetery|Mire|Springs|Ground|Thicket|Gorge|Crag|Foothills|Lair|Passage|Temple|Sanctum|Gate|Bog|Fen|Cavern|Tower|Citadel|Campus|Triome|Meadow|Bivouac|Mystic Monastery|Outpost|Palace|Frontier|Grotto|Quarry|Marsh|Heathland)\b/iu;

/** A deck's cover for the deck picker: the spell it runs the most copies of (the first listed on a tie), never a land. */
export function deckCover(parsed) {
  return deckSignatureCards(parsed, 1)[0] ?? null;
}

/** Top nonland spells in a list, sorted by copy count descending. */
export function deckSignatureCards(parsed, limit = 3) {
  const spells = (parsed?.main || [])
    .filter((c) => !(BASIC_LANDS.has(c.name) || /^Snow-Covered /u.test(c.name) || LANDISH.test(c.name)))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  return spells.slice(0, limit).map((c) => c.name);
}

/** Normalize noisy XMage/tournament filenames into clean, readable archetype names. */
export function cleanDeckDisplayName(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^\[[^\]]+\]\s*/u, '');
  s = s.replace(/^\d{4}\s+(?:GP|PT|SCG|Worlds?|World Championship(?:s)?(?:\s+Deck)?)\b[^-–—]*[-–—]\s*/iu, '');
  s = s.replace(/\s*\(\d+-\d+(?:-\d+)?\)\s*/gu, ' ');
  s = s.replace(/\s+\b(?:top\s*\d+|1st\s*place|\d+-\d+(?:-\d+)?)\b/giu, '');
  s = s.replace(/\s+by\s+[A-Z][\w'.-]+(?:\s+[A-Z][\w'.-]+){0,2}$/u, '');
  s = s.replace(/^[A-Z][\w.-]+(?:\s+[A-Z][\w.-]+){0,2}'s\s+/u, '');
  // Convert kebab-case filenames like Boros-Energy or Death-S-Shadow while keeping 4-5c intact.
  if (!/\s/u.test(s) && /-/u.test(s)) {
    s = s.replace(/-S-/gu, "'s ").replace(/(?<!\b\d)-(?!\d)/gu, ' ');
  }
  return s.replace(/\s+/gu, ' ').trim();
}

function walkDecks(baseDir, rootLabel, currentDir = baseDir, out = []) {
  if (!fs.existsSync(currentDir)) return out;
  for (const ent of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, ent.name);
    if (ent.isDirectory()) {
      walkDecks(baseDir, rootLabel, full, out);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.dck')) {
      const rel = path.relative(baseDir, currentDir).replaceAll('\\', '/');
      const category = normalizeCategory(rootLabel, rel);
      const name = ent.name.replace(/\.dck$/iu, '');
      let colors = 'C';
      let cover = null;
      let count = null;
      let sideCount = null;
      try {
        const text = fs.readFileSync(full, 'utf8');
        colors = detectDeckColors(name, text);
        const parsed = parseDeck(text);
        cover = deckCover(parsed);
        count = parsed.mainCount;
        sideCount = parsed.sideCount;
      } catch { /* fallback */ }
      out.push({
        name,
        category,
        colors,
        cover,
        count,
        sideCount,
        path: full.replaceAll('\\', '/'),
      });
    }
  }
  return out;
}

export function listDecks({ roots = defaultDeckRoots() } = {}) {
  const all = [];
  for (const r of roots) walkDecks(r.dir, r.label, r.dir, all);
  return all.sort((a, b) => {
    const ia = CATEGORY_ORDER.indexOf(a.category);
    const ib = CATEGORY_ORDER.indexOf(b.category);
    if (ia !== ib) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    const catCmp = a.category.localeCompare(b.category);
    if (catCmp !== 0) return catCmp;
    const ca = colorSortRank(a.colors);
    const cb = colorSortRank(b.colors);
    if (ca !== cb) return ca - cb;
    return a.colors.localeCompare(b.colors) || a.name.localeCompare(b.name);
  });
}

/** Resolve a deck name (e.g. "boros-aggro") or full .dck path inside the allowed roots. */
export function resolveDeckPath(nameOrPath, { roots = defaultDeckRoots() } = {}) {
  const raw = String(nameOrPath || '').trim();
  if (!raw) return null;
  const norm = raw.replaceAll('\\', '/');
  const decks = listDecks({ roots });
  const byPath = decks.find((d) => d.path.toLowerCase() === norm.toLowerCase());
  if (byPath) return byPath.path;
  const byName = decks.find((d) => d.name.toLowerCase() === raw.toLowerCase());
  if (byName) return byName.path;
  return null;
}

export function readDeckDetail(nameOrPath, { roots = defaultDeckRoots() } = {}) {
  const file = resolveDeckPath(nameOrPath, { roots });
  if (!file || !fs.existsSync(file)) throw new Error('Deck not found.');
  const parsed = parseDeck(fs.readFileSync(file, 'utf8'));
  return {
    name: path.basename(file, '.dck'),
    path: file,
    ...parsed,
  };
}

/**
 * Face commanders of XMage sample precons whose file lists the commander among the 100 main cards instead of on an
 * SB: line (2026-12-20: these 12 were missing from Setup). Each has several commander-eligible cards of the deck's full
 * colour identity, so the list itself can't say which one leads; Eldrazi Unbound also runs Kozilek.
 */
export const FACE_COMMANDERS = {
  'Eldrazi Unbound (C)': 'Zhulodok, Void Gorger',
  'Enduring Enchantments (WBG)': 'Anikthea, Hand of Erebos',
  'Planeswalker Party (URW)': 'Commodore Guff',
  'Sliver Swarm (WUBRG)': 'Sliver Gravemother',
  'Squirreled Away (BG)': 'Hazel of the Rootbloom',
  'Mishras Burnished Banner (UBR)': 'Mishra, Eminent One',
  'Urzas Iron Alliance (WUB)': 'Urza, Chief Artificer',
  'Quick Draw (UR)': 'Stella Lee, Wild Card',
  'Grand Larceny (BUG)': 'Gonti, Canny Acquisitor',
  'Most Wanted (RWB)': 'Olivia, Opulent Outlaw',
  'Rebellion Rising (RW)': 'Neyali, Suns\' Vanguard',
  'Corrupting Influence (WBG)': 'Ixhel, Scion of Atraxa',
};

/**
 * A stock Commander list as 99 cards and a commander, or null. A list with its commander on an SB: line is read as
 * written. A 100-card list with no sideboard takes its face commander from FACE_COMMANDERS, or, with a catalog, the one
 * commander-eligible single card whose identity covers the deck; when that is ambiguous the list is left out.
 */
export function stockCommanderList(parsed, { name = '', catalog = null, byName = null } = {}) {
  if (parsed.mainCount === 99 && parsed.sideCount === 1) return { commander: parsed.sideboard[0].name, main: parsed.main, moved: false };
  if (parsed.mainCount !== 100 || parsed.sideCount !== 0) return null;
  let commander = FACE_COMMANDERS[name] ?? null;
  if (!commander && catalog && byName) {
    const identity = new Set(parsed.main.flatMap(c => [...(byName(catalog, c.name)?.identity ?? '')]));
    const fits = parsed.main.filter(c => c.count === 1).map(c => byName(catalog, c.name))
      .filter(card => card?.commander && [...identity].every(x => card.identity.includes(x)));
    if (fits.length === 1) commander = fits[0].name;
  }
  const entry = commander && parsed.main.find(c => c.name.toLowerCase() === commander.toLowerCase() && c.count === 1);
  if (!entry) return null;
  return { commander: entry.name, main: parsed.main.filter(c => c !== entry), moved: true };
}

/** The list's text with its commander's line moved to SB:, as XMage reads a Commander deck. */
export function stockDeckText(text, commander) {
  let done = false;
  const lines = String(text).split(/\r?\n/u).filter(raw => {
    const m = /^1\s+(?:\[[^\]]+\]\s+)?(.+)$/u.exec(raw.trim());
    if (!done && m && m[1].trim().toLowerCase() === commander.toLowerCase()) { done = raw.trim(); return false; }
    return true;
  });
  if (!done) throw new Error(`${commander} is not in the list.`);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return [...lines, `SB: ${done}`, ''].join('\n');
}

export function commanderPrecons({ catalog = null, byName = null } = {}) {
  const sample = defaultDeckRoots()[1];
  const root = path.join(sample.dir, 'Commander');
  return listDecks({ roots: [{ label: 'Commander', dir: root }] })
    .filter(deck => path.relative(root, deck.path).includes(path.sep))
    .filter(deck => (deck.count === 99 && deck.sideCount === 1)
      || (deck.count === 100 && deck.sideCount === 0 && stockCommanderList(parseDeck(fs.readFileSync(deck.path, 'utf8')), { name: deck.name, catalog, byName })))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function modernDecks({ roots = defaultDeckRoots() } = {}) {
  return listDecks({ roots })
    .filter(deck => deck.category === 'Modern' && (deck.count ?? 0) >= 60)
    .sort((a, b) => a.name.localeCompare(b.name));
}
