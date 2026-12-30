/**
 * Archetypes and themes: one vocabulary for decks, games, domain knowledge and deck memory (environment 24, Brad
 * 2026-12-17: "inject only relevant knowledge for that archetype and matchup … so if the opp uses an aggro deck, he has
 * the knowledge for his archetype and aggro, and all the other shit stays out").
 *
 * An archetype says how a deck means to win; themes are secondary descriptors (graveyard, artifacts, tribal, …) that
 * sharpen extraction and filtering, and are what Steve could later use to read an opponent's archetype from what he
 * sees. Every seat of a game records its labels: Steve's, the opponent's actual ones, and the ones disclosed to Steve.
 * Today disclosed = actual; when Steve works it out himself, disclosed starts unknown and the record shows the gap.
 *
 * Pure: no database, no files.
 */

export const ARCHETYPES = Object.freeze(['aggro', 'tempo', 'midrange', 'control', 'ramp', 'combo']);
export const ARCHETYPE_LABELS = Object.freeze({ aggro: 'Aggro', tempo: 'Tempo', midrange: 'Midrange', control: 'Control', ramp: 'Ramp', combo: 'Combo' });

export const THEMES = Object.freeze([
  'graveyard', 'artifacts', 'enchantments', 'tribal', 'tokens', 'sacrifice', 'spells', 'counters', 'energy',
  'lands', 'blink', 'burn', 'discard', 'mill', 'big_mana', 'prison', 'cascade', 'lifegain', 'poison',
]);
export const THEME_LABELS = Object.freeze(Object.fromEntries(THEMES.map((t) => [t, t === 'big_mana' ? 'big mana' : t])));

/** "Aggro", "aggro deck", "Toolbox" -> 'aggro' | … | null. A word outside the list is unknown, never guessed. */
export function normalizeArchetype(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return null;
  if (ARCHETYPES.includes(s)) return s;
  // The metagame seed's one "Toolbox" deck (Yawgmoth) plays as midrange.
  if (s === 'toolbox') return 'midrange';
  return ARCHETYPES.find((a) => s.startsWith(a)) ?? null;
}

export function normalizeThemes(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((t) => String(t).trim().toLowerCase().replace(/[\s-]+/gu, '_')).filter((t) => THEMES.includes(t)))];
}

/**
 * Themes for the seeded Modern decks, by name (curated 2026-12-17; the archetype comes from the seed's strategy).
 * A deck's own `labels`, once the Workshop can set them, win over these.
 */
export const DECK_THEMES = Object.freeze({
  'mono-black midrange': ['discard'],
  'urza tron': ['big_mana', 'artifacts', 'lands'],
  'eldrazi ramp': ['big_mana', 'lands'],
  'dimir frog control': ['discard', 'graveyard'],
  'dimir mill': ['mill'],
  'izzet control': ['spells', 'graveyard'],
  merfolk: ['tribal'],
  'boros energy': ['energy', 'tokens'],
  'boros ponza': ['lands', 'prison'],
  'phantom menace (mono white control)': ['artifacts', 'prison'],
  'red deck wins / burn': ['burn', 'spells'],
  'indomitable creativity': ['tokens', 'artifacts'],
  affinity: ['artifacts'],
  'grixis reanimator': ['graveyard', 'discard'],
  'eldrazi aggro': ['tribal'],
  'izzet prowess': ['spells', 'graveyard'],
  'hardened scales': ['artifacts', 'counters'],
  belcher: ['big_mana', 'spells'],
  'esper control': ['discard'],
  'orzhov / esper blink': ['blink'],
  'simic birthing ritual': ['sacrifice', 'graveyard'],
  'jeskai energy / aggro': ['energy', 'tokens', 'lifegain'],
  'yawgmoth / creatures toolbox': ['sacrifice', 'counters', 'tokens'],
  'bant control': ['spells', 'lands'],
  "goryo's vengeance": ['graveyard', 'blink'],
  'azorius control': ['spells', 'prison'],
  'cosmogoyf combo': ['graveyard', 'spells'],
  'domain zoo': ['lands', 'discard'],
  infect: ['poison'],
  'living end': ['graveyard', 'cascade'],
  // The second 20 (2026-12-17, tools/seed-modern-decks.mjs).
  "death's shadow": ['graveyard', 'discard'],
  'izzet phoenix': ['spells', 'graveyard'],
  'izzet tempo': ['spells', 'prison'],
  jund: ['discard', 'graveyard'],
  'orzhov midrange': ['blink', 'lifegain', 'tokens'],
  'mardu energy': ['energy', 'tokens', 'sacrifice'],
  'jeskai control': ['blink', 'spells'],
  'lantern control': ['artifacts', 'prison', 'mill', 'discard'],
  'hammer time': ['artifacts'],
  'boros hollow one': ['graveyard', 'discard'],
  'mono-red kuldotha': ['artifacts', 'tokens'],
  dredge: ['graveyard', 'discard'],
  'valakut titan': ['lands', 'big_mana'],
  scapeshift: ['lands', 'burn'],
  'gruul utopia': ['big_mana', 'lands'],
  'bant spirits': ['tribal', 'blink'],
  'golgari sacrifice': ['sacrifice', 'tokens', 'graveyard'],
  'grixis control': ['spells', 'graveyard'],
  'song of creation': ['spells', 'lands'],
  'temur tempo': ['spells', 'tokens'],
});

/**
 * A deck's labels: its own (deck.labels), else the seed's strategy and the curated themes, else unknown.
 * `source` says where they came from, so a record can tell a label someone set from one read off a seed.
 */
export function deckLabels(deck = {}) {
  const own = deck?.labels;
  const name = String(deck?.name ?? deck?.draft?.name ?? '').trim().toLowerCase();
  if (own && normalizeArchetype(own.archetype)) {
    return { archetype: normalizeArchetype(own.archetype), themes: normalizeThemes(own.themes), source: 'deck' };
  }
  const seeded = normalizeArchetype(deck?.source?.strategy ?? deck?.strategy);
  const themes = normalizeThemes(DECK_THEMES[name]);
  if (seeded) return { archetype: seeded, themes, source: 'seed' };
  return { archetype: null, themes, source: themes.length ? 'curated' : 'unknown' };
}

/**
 * The matchup a game is played in, as its meta records it. `disclosed` is what Steve is told about the opponent;
 * `actual` is what the deck is. Unknown stays null: it never means "any".
 */
export function buildMatchup({ format = null, deck = null, opponent = null, disclose = true, pod = null } = {}) {
  const mine = deckLabels(deck ?? {});
  const theirs = deckLabels(opponent ?? {});
  const seat = (d, l) => ({ deck: d?.name ?? d?.draft?.name ?? null, deck_id: d?.deckId ?? (d?.id ? `workshop:${d.id}` : null),
    archetype: l.archetype, themes: l.themes, labels_from: l.source });
  const actual = seat(opponent, theirs);
  return {
    format: format === 'modern' ? 'modern' : format === 'commander' ? 'commander' : null,
    steve: seat(deck, mine),
    opponent: {
      actual,
      disclosed: disclose ? { deck: actual.deck, archetype: actual.archetype, themes: actual.themes } : { deck: null, archetype: null, themes: [] },
      disclosure: disclose ? 'given' : 'none',
    },
    // Four-player Commander (2026-12-21): every opponent by player name, the first one included. "opponent" above
    // stays the first seat, so code that reads a duel's matchup still finds one.
    ...(pod?.length && { pod: { players: pod.length + 1, opponents: pod.map(p => {
      const a = seat(p.deck, deckLabels(p.deck ?? {}));
      // Environment 65: a commander is public at the table, so it is disclosed with the deck.
      const commander = p.deck?.draft?.commander ?? p.deck?.commander ?? null;
      return { player: p.player, actual: { ...a, commander }, disclosed: disclose ? { deck: a.deck, archetype: a.archetype, themes: a.themes, commander } : { deck: null, archetype: null, themes: [], commander } };
    }) } }),
  };
}

/** The matchup in a game's meta.json, or null for games from before environment 24. */
export function gameMatchup(meta = {}) {
  return meta?.matchup && typeof meta.matchup === 'object' ? meta.matchup : null;
}

const archetypeWord = (a) => (a ? ARCHETYPE_LABELS[a] : 'an unknown archetype');
const themePhrase = (themes) => (themes?.length ? `; themes: ${themes.map((t) => THEME_LABELS[t] ?? t).join(', ')}` : '');

/** The line Steve reads at the top of every prompt: what he is playing, and what he has been told about the opponent. */
// Environment 25: the game's format is stated here, since the identity line no longer names one.
const FORMAT_LINES = Object.freeze({
  modern: 'This is a Modern game: two players, 20 life each. ',
  commander: 'This is a Commander game: 40 life each, with commanders in the command zone. ',
  pod: 'This is a four-player Commander game, free-for-all: you and three opponents, 40 life each, commanders in the command zone. Each opponent takes their own turn, a player who loses leaves the game, and the last player standing wins. ',
});

export function matchupLine(matchup) {
  if (!matchup) return '';
  const me = matchup.steve ?? {};
  const them = matchup.opponent?.disclosed ?? {};
  const mine = `${archetypeWord(me.archetype)}${me.deck ? ` (${me.deck}${themePhrase(me.themes)})` : ''}`;
  const describe = d => (d.archetype || d.deck
    ? `${archetypeWord(d.archetype)}${d.deck ? ` (${d.deck}${themePhrase(d.themes)})` : ''}`
    : 'a deck you have not been told');
  // Environment 65: in a pod an unlabelled deck reads as its name and commander, not "an unknown archetype" three times.
  const podDescribe = d => {
    if (d.archetype) return describe(d);
    if (!d.deck && !d.commander) return 'a deck you have not been told';
    return `${d.deck ?? 'a deck'}${d.commander ? `, led by ${d.commander}` : ''}${themePhrase(d.themes)} (no archetype label)`;
  };
  if (matchup.pod?.opponents?.length) {
    const list = matchup.pod.opponents.map(o => `${o.player} plays ${podDescribe(o.disclosed ?? {})}`).join('; ');
    const yours = me.archetype ? mine : `${me.deck ?? 'your deck'}${themePhrase(me.themes)}`;
    // The bots' pod is always four. A shared table may be three (2026-12-30).
    const line = matchup.pod.opponents.length === 2 ? FORMAT_LINES.pod.replace('four-player', 'three-player').replace('three opponents', 'two opponents') : FORMAT_LINES.pod;
    return `${line}You are playing ${yours}. Your opponents: ${list}.`;
  }
  const theirs = them.archetype || them.deck ? describe(them) : 'an opponent whose deck you have not been told';
  return `${FORMAT_LINES[matchup.format] ?? ''}You are playing ${mine} against ${theirs}.`;
}

/**
 * The matchup as a piece of evidence carries it: flat, from Steve's side, with the opponent as actually played (the
 * record knows the truth even when Steve wasn't told). Null for games from before environment 24.
 */
export function evidenceMatchup(matchup) {
  if (!matchup) return null;
  const me = matchup.steve ?? {};
  const them = matchup.opponent?.actual ?? {};
  return {
    format: matchup.format ?? null,
    ...(matchup.pod && { players: matchup.pod.players }),
    as: normalizeArchetype(me.archetype), against: normalizeArchetype(them.archetype),
    as_themes: normalizeThemes(me.themes), against_themes: normalizeThemes(them.themes),
  };
}

/** A deck's archetype and themes for a deck list (Setup's chips), or nothing when unknown. */
export function archetypeChips(deck) {
  const l = deckLabels(deck);
  return { ...(l.archetype && { archetype: l.archetype }), ...(l.themes.length && { themes: l.themes }) };
}
