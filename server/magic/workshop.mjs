import { createHash, randomUUID } from 'node:crypto';
import { archetypeChips } from './archetypes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { magicIdentity } from './identity.mjs';
import { extractJsonProposal, stripModelWrapper } from '../llm.mjs';
import { cardByName, loadCatalog, searchCards } from './catalog.mjs';
import { cardSearch, cardResultText, rulesLookup } from './card-tools.mjs';
import { catalogRevision, copyLimit, deckFormat, formatName, poolCard, poolSearch, poolStatus } from './card-pool.mjs';
import { checkRecommendations, recommendationNote, recordResearch, researchLines } from './brew-admission.mjs';
import { boardLines, checkSwap, fileSwap, normalizeSwap, swapEdits, swapNote, swapsFrom } from './considering.mjs';
import { gamesDir } from './record.mjs';
import { manaAnalysis, manaBrief } from './mana.mjs';
import { pilotDiagnostics } from './mana-pilot.mjs';
import { assessmentsFrom, experimentLines, experiments, VERDICTS } from './experiments.mjs';
import { cleanDeckDisplayName, colorSortRank, commanderPrecons, deckSignatureCards, FACE_COMMANDERS, LAUNCHERS_DIR, listDecks, modernDecks, parseDeck, readDeckDetail, stockCommanderList, stockDeckText } from './decks.mjs';
import { fileWorkshopBrewExchange } from '../deck-memory.mjs';
import { interviewMessages } from './starter-interview.mjs';
import { DECK_LOOKUP_NAMES, deckCardNames, deckLookupText, deckSheet, groundingCheckNote, namedDeckCards, readCards, verifiedForPrompt } from './card-grounding.mjs';
import { lessonFor, lessonsFile, readLessons } from './lessons.mjs';
import { measure, readGame } from './probes.mjs';
import { deckDashboard } from './dashboard.mjs';
import { checkPlaytest, current as currentRevision, decidePlaytest, everyGame, filePlaytest, PLAYTEST_PROMPT, recordVerdict, VERDICT_STATUS, playtestLines, playtestReadsFrom, playtestResults, playtestsFrom, probeMenu } from './playtests.mjs';

export const COMMANDER_GAME = 'Commander Two Player Duel';
// Four-player Commander (2026-12-21): Steve and three XMage bots at one table.
export const COMMANDER_POD_GAME = 'Commander Free For All';
export const COMMANDER_DECK = 'Variant Magic - Commander';
export const MODERN_GAME = 'Two Player Duel';
export const MODERN_DECK = 'Constructed - Modern';
export const FORMAT_SPECS = {
  commander: { format: 'commander', gameType: COMMANDER_GAME, deckType: COMMANDER_DECK, startingLife: 40, hasCommander: true },
  modern: { format: 'modern', gameType: MODERN_GAME, deckType: MODERN_DECK, startingLife: 20, hasCommander: false },
};
const refPattern = /^workshop:([0-9a-f-]{36}):([1-9][0-9]*|draft)$/u;
export const workshopRef = (id, version) => ['workshop', id, version].join(':');
const label = (value, size) => String(value ?? '').trim().slice(0, size);
export const BREW_REPLY_MAX = 30000;
// The Workshop's own revision, stamped on Brew turns and saved versions so an experiment can be traced to the builder
// that produced it (kept apart from the catalog's revision, the deck's versions and the play environment).
//   1 2026-12-19: decks are checked and searched through the shared card pool (card-pool.mjs).
//   2 2026-12-19: Brew card searches are kept as a research log (r1, r2…); a card Steve adds must cite one, or a memory
//     shown to him that names it, and pass the pool against the edited deck (brew-admission.mjs).
//   3 2026-12-19: card search ranks by function tags ("burn", "board wipe"); "from": "deck" grounds a card already in the
//     draft; each Brew turn keeps Steve's proposal apart from the Workshop's outcome, and his next prompt hears the
//     outcome from the Workshop instead of from his own words.
//   4 2026-12-19: every card he recommends is listed with a source and checked against the deck's pool (grounded,
//     unverified or ineligible); bolded cards he didn't list are caught; up to three searches a turn.
//   5 2026-12-19: Brad's pool browser and Steve's research tab; Modern sideboard edits ("zone", "move") with the copy
//     limit counted across both zones and a 15-card sideboard; a reply that comes back after Brad changed the deck keeps
//     the reply and refuses the edit.
//   6 2026-12-19: the Considering board. Steve proposes swaps (out, in with provenance, rationale, improvement,
//     tradeoffs) and Brad accepts or rejects them; Steve no longer edits the deck. Versions record accepted swaps.
//   7 2026-12-19: mana analysis. deckStats.mana gives him requirements, potential sources and source availability
//     estimates (mana.mjs, mana_model 1); Pilot diagnostics (mana-pilot.mjs) are Brad's only.
//   8 2026-12-19: experiments. Accepted swaps carry their game evidence (exposure, record), Steve's reads
//     ("assessments") and Brad's verdict; a revert is a linked swap ("revises", "from": "cN").
//   9 2026-12-20: card grounding (card-grounding.mjs). A deck sheet (name, cost, type) in every Brew prompt; exact
//     Oracle text by name ("kind":"deck" lookup) into a per-deck verified cache that carries across turns; cards Brad
//     names are read before Steve answers, and a reply naming a deck card he hasn't read is sent back once to be checked.
//  10 2026-12-20: playtests (probes.mjs, playtests.mjs). Deck-agnostic probes count from the game records, each value
//     tagged with its evidence quality; questions Steve proposes are versioned (the original is never edited) and Brad
//     tracks or dismisses them. Games record the list they played, so draft games count too.
//  11 2026-12-20: hypotheses. A playtest's id is carried through Brew extraction into the beliefs it tests (linked
//     only when unambiguous; Brad links the rest by hand), and Brad's verdict, recorded with the revision and games it
//     judged, is what changes a linked belief's validation status in Deck Memory.
//  12 2026-12-20: the deck dashboard (dashboard.mjs): KPI tiles, land access beside the land-drop odds (each side says
//     what it measures and how they differ), hypotheses by state, experiments and the games, in one Workshop view.
export const WORKSHOP_VERSION = 12;
export const BREW_LOOKUPS = 3;

// The Workshop's word on a Brew turn's edit (the authoritative result, never Steve's description of it).
/**
 * The colors a 60-card deck plays (2026-12-23): the colored mana its spells cost. It used to be every card's color
 * identity, which counts what a card can make: Noble Hierarch made Infect five colors, a Forest or a Talisman made
 * Tron green, and Mono-Red Kuldotha read blue-red-green. Lands don't count. A Phyrexian pip ({B/P}, paid with life) and
 * a hybrid pip whose colors the deck already plays add nothing; a hybrid pip in neither of its colors adds both.
 * A {C} pip (mana only colorless sources make: Eldrazi Temple, Wastes) is a color of its own and comes first, so
 * Eldrazi Aggro reads ◇ with its red and green splashes (Brad, 2026-12-23: "Colorless with splashes").
 */
export function deckColors(cards, catalog) {
  const found = new Set();
  const hybrids = [];
  for (const entry of cards ?? []) {
    const card = cardByName(catalog, entry.name);
    if (!card || /\bLand\b/u.test(card.type ?? '')) continue;
    for (const pip of String(card.cost ?? '').match(/\{[^}]+\}/gu) ?? []) {
      if (pip.toUpperCase() === '{C}') { found.add('C'); continue; }
      const colors = [...pip.toUpperCase().matchAll(/[WUBRG]/gu)].map(m => m[0]);
      if (!colors.length || /P\}$/u.test(pip.toUpperCase())) continue;
      if (colors.length === 1) found.add(colors[0]);
      else hybrids.push(colors);
    }
  }
  for (const colors of hybrids) if (!colors.some(c => found.has(c))) colors.forEach(c => found.add(c));
  return ['C', 'W', 'U', 'B', 'R', 'G'].filter(ch => found.has(ch)).join('');
}

export function editOutcome(turn) {
  if (turn.outcome) return turn.outcome;
  if (turn.changes?.length) return { status: 'applied', changes: turn.changes };
  if (turn.editError) return { status: 'refused', reasons: [turn.editError] };
  return null;
}
const outcomeNote = turn => [editNote(turn), swapNote(turn), recommendationNote(turn.recommendations)].filter(Boolean).join('\n');
const editNote = turn => {
  // A turn with swaps (Workshop version 6) is reported by swapNote: nothing was applied, by design.
  if (turn.swaps) return '';
  const outcome = editOutcome(turn);
  if (!outcome) return '';
  return outcome.status === 'applied'
    ? `(Workshop: your last proposed edit was applied: ${outcome.changes.join(' · ')}.)`
    : `(Workshop: your last proposed edit was NOT applied, and the draft did not change: ${outcome.reasons.join(' ')})`;
};

// A card's pool refusal, said once: "Blue Spell: it is outside Token Boss's color identity."
const refusal = status => `${status.name}: ${status.reason}.`;

// The faces of the cards on the Considering board, so its chips show art and text on hover.
function boardFaces(considering = [], catalog = null) {
  const faces = {};
  for (const entry of considering ?? []) for (const item of [...entry.out, ...entry.in]) {
    const card = catalog ? cardByName(catalog, item.name) : null;
    if (card) faces[item.name] = { oracle_id: card.oracle_id ?? null, cost: card.cost ?? '', type: card.type ?? '', text: card.text ?? '', art: card.art ?? null };
  }
  return faces;
}

export function checkDraft(draft, catalog) {
  const format = deckFormat(draft?.format);
  const commander = format === 'commander' ? cardByName(catalog, draft.commander) : null;
  const count = draft.cards.reduce((sum, card) => sum + card.count, format === 'commander' ? Number(Boolean(draft.commander)) : 0);
  const side = zoneCount(draft, 'side');
  const issues = [];
  if (!catalog) issues.push('Build the local card catalog to search and save decks.');
  if (format === 'commander') {
    if (!poolStatus(catalog, draft.commander, { format, asCommander: true }).eligible) issues.push('Choose one legal Commander.');
    if (count !== 100) issues.push('A Commander deck needs 100 cards including its commander.');
  } else {
    if (count < 60) issues.push('A Modern deck needs at least 60 cards in the maindeck.');
    if (side > SIDEBOARD_MAX) issues.push(`A Modern sideboard holds up to ${SIDEBOARD_MAX} cards.`);
  }
  // Each card once, with its copies in both zones counted together.
  const names = [...new Map([...draft.cards, ...(draft.sideboard ?? [])].map(entry => [entry.name.toLowerCase(), entry.name])).values()];
  if (catalog) for (const name of names) {
    const status = poolStatus(catalog, name, { format, commander, count: held(draft, name) });
    if (!status.eligible) issues.push(refusal({ ...status, name: status.card?.name ?? name }));
  }
  // A draft may be anything while brewing (59 cards is fine); "ready" means it can be saved and played.
  return { count, side, ready: issues.length === 0, issues, catalog_revision: catalogRevision(catalog) };
}

/** Brad's view of the analysis: Deck and Odds plus the harness's Pilot diagnostics. Not for prompts. */
export const withPilot = (analysis, draft, catalog) => ({ ...analysis, pilot: catalog ? pilotDiagnostics(draft, catalog) : null });

export function analyzeDeck(draft, catalog) {
  const mainCount = draft.cards.reduce((sum, entry) => sum + entry.count, 0);
  let covered = 0;
  const curve = Array.from({ length: 8 }, (_, index) => ({ label: index === 7 ? '7+' : String(index), count: 0, cards: [] }));
  const types = new Map();
  const colors = [...'WUBRG'].map(label => ({ label, count: 0, cards: [] }));
  const roles = new Map();
  const cards = {};
  const land = { label: 'Lands', count: 0, cards: [] };
  const spell = { label: 'Nonlands', count: 0, cards: [] };

  function increment(bucket, name, count) {
    bucket.count += count;
    bucket.cards.push({ name, count });
  }

  for (const entry of draft.cards) {
    const card = cardByName(catalog, entry.name);
    if (!card?.type) continue;
    const frontType = card.type.split(' // ')[0].split(/\s+[—–-]\s+/u)[0];
    const type = frontType.match(/\b(Land|Creature|Artifact|Enchantment|Instant|Sorcery|Planeswalker|Battle)\b/gu)?.at(-1) ?? 'Other';
    if (!types.has(type)) types.set(type, { label: type, count: 0, cards: [] });
    increment(types.get(type), entry.name, entry.count);
    covered += entry.count;
    const isLand = type === 'Land';
    const manaValue = Number.isFinite(card.mv) && card.mv >= 0 ? card.mv : null;
    cards[entry.name] = { art: card.art ?? null, manaValue, isLand, commander: card.commander, cost: card.cost ?? '', type: card.type, text: card.text ?? '' };
    increment(isLand ? land : spell, entry.name, entry.count);
    if (!isLand && manaValue != null) {
      increment(curve[Math.min(Math.floor(manaValue), 7)], entry.name, entry.count);
    }
    const cost = (card.cost ?? '').split(' // ')[0];
    for (const color of colors) {
      const symbols = [...cost.matchAll(/\{([^}]+)\}/gu)].filter(([, value]) => value.split('/').includes(color.label)).length;
      if (symbols) increment(color, entry.name, entry.count * symbols);
    }
    const tags = new Set((card.tags ?? []).map(tag => tag.toLowerCase()));
    for (const [role, aliases] of [['Ramp', ['ramp', 'mana ramp']], ['Draw', ['draw', 'card draw']],
      ['Removal', ['removal']], ['Protection', ['protection']], ['Tokens', ['token generator', 'token generation']]]) {
      if (!aliases.some(alias => tags.has(alias))) continue;
      if (!roles.has(role)) roles.set(role, { label: role, count: 0, cards: [] });
      increment(roles.get(role), entry.name, entry.count);
    }
  }

  for (const entry of draft.sideboard ?? []) {
    const card = cardByName(catalog, entry.name);
    if (!card?.type || Object.hasOwn(cards, entry.name)) continue;
    const frontType = card.type.split(' // ')[0].split(/\s+[—–-]\s+/u)[0];
    const type = frontType.match(/\b(Land|Creature|Artifact|Enchantment|Instant|Sorcery|Planeswalker|Battle)\b/gu)?.at(-1) ?? 'Other';
    const isLand = type === 'Land';
    const manaValue = Number.isFinite(card.mv) && card.mv >= 0 ? card.mv : null;
    cards[entry.name] = { art: card.art ?? null, manaValue, isLand, commander: card.commander, cost: card.cost ?? '', type: card.type, text: card.text ?? '' };
  }

  const commander = cardByName(catalog, draft.commander);
  // Deck and Odds only. Pilot diagnostics are added by withPilot() for Brad's view and never reach Steve.
  const mana = catalog ? manaAnalysis(draft, catalog, { format: deckFormat(draft.format) }) : null;
  const sideboardCount = (draft.sideboard ?? []).reduce((sum, entry) => sum + (entry.count || 0), 0);
  return {
    mainCount, covered, sideboardCount, catalogReady: Boolean(catalog), mana, curve, composition: [land, spell], colors,
    types: [...types.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    roles: [...roles.values()], cards,
    commanderArt: commander?.art ?? null, commanderIdentity: commander?.identity ?? '',
    commanderCard: commander ? {
      art: commander.art ?? null,
      manaValue: Number.isFinite(commander.mv) && commander.mv >= 0 ? commander.mv : null,
      isLand: false,
      commander: true,
      cost: commander.cost ?? '',
      type: commander.type ?? '',
      text: commander.text ?? '',
    } : null,
  };
}

// Zones (Workshop version 5, 2026-12-19): "main" (draft.cards) and, for Modern, "side" (draft.sideboard, at most
// SIDEBOARD_MAX). The copy limit counts both zones together, as Magic does. A "move" carries copies between them in one
// edit, so it is checked, applied and undone whole. The whole batch is one change: one failed edit refuses all of it.
export const SIDEBOARD_MAX = 15;
const ZONE_WORD = { main: 'main deck', side: 'sideboard' };
const held = (draft, name) => [...draft.cards, ...(draft.sideboard ?? [])]
  .filter(entry => entry.name.toLowerCase() === name.toLowerCase()).reduce((n, entry) => n + entry.count, 0);
const zoneCount = (draft, zone) => (zone === 'side' ? draft.sideboard ?? [] : draft.cards).reduce((n, entry) => n + entry.count, 0);

export function editDraft(draft, edits, catalog) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 20) throw new Error('Use 1–20 edits at a time.');
  const format = deckFormat(draft?.format);
  const next = structuredClone(draft);
  const changes = [];
  const list = zone => zone === 'side' ? (next.sideboard ??= []) : next.cards;
  const take = (zone, name, count, verb) => {
    const entries = list(zone);
    const index = entries.findIndex(entry => entry.name.toLowerCase() === name.toLowerCase());
    if (index < 0 || entries[index].count < count) throw new Error(`Missing copies to ${verb}: ${name}${zone === 'side' ? ' (sideboard)' : ''}`);
    entries[index].count -= count;
    if (!entries[index].count) entries.splice(index, 1);
  };
  const put = (zone, name, count) => {
    const entries = list(zone);
    const entry = entries.find(item => item.name.toLowerCase() === name.toLowerCase());
    if (entry) entry.count += count;
    else entries.push({ name, count });
  };
  for (const edit of edits) {
    const { action, count = 1 } = edit ?? {};
    const name = label(edit?.name, 180);
    if (!name || !['commander', 'add', 'remove', 'move'].includes(action) || !Number.isInteger(count) || count < 1 || count > 99) {
      throw new Error('Each edit needs a valid action, card name, and copy count.');
    }
    if (action === 'commander' && format === 'modern') throw new Error('Modern decks do not have a commander.');
    const zone = action === 'move' ? (edit.to === 'side' ? 'main' : 'side') : edit.zone === 'side' ? 'side' : 'main';
    if ((zone === 'side' || action === 'move') && format !== 'modern') throw new Error('Only Modern decks have a sideboard.');
    if (action === 'move' && !['main', 'side'].includes(edit.to)) throw new Error('A move needs "to": "main" or "side".');
    const card = cardByName(catalog, name);
    const cardName = card?.name ?? name;
    const where = zone === 'side' ? ' (sideboard)' : '';
    if (action === 'remove') {
      take(zone, cardName, count, 'remove');
      changes.push('−' + count + ' ' + cardName + where);
    } else if (action === 'move') {
      take(zone, cardName, count, 'move');
      put(edit.to, cardName, count);
      changes.push(`${count} ${cardName} → ${ZONE_WORD[edit.to]}`);
    } else {
      // Brad's own edits may break identity for a moment (checkDraft reports it and saving refuses); a card the engine
      // or the format can't have, or a copy past its limit, is refused here.
      const status = poolStatus(catalog, name, { format, asCommander: action === 'commander' });
      if (['catalog', 'xmage', 'format'].includes(status.refusedBy)) throw new Error(`No playable ${formatName(format)} card matched ${name}: ${status.reason}.`);
      if (action === 'commander') {
        if (!card.commander) throw new Error(card.name + ' cannot be the commander.');
        next.commander = card.name;
        changes.push('Commander → ' + card.name);
      } else {
        const limit = copyLimit(card, format);
        if (held(next, card.name) + count > limit) throw new Error(`${card.name} exceeds its copy limit of ${limit}${format === 'modern' ? ' (main deck and sideboard together)' : ''}.`);
        put(zone, card.name, count);
        changes.push('+' + count + ' ' + card.name + where);
      }
    }
  }
  if (zoneCount(next, 'main') > 150) throw new Error('The draft can hold up to 150 main-deck cards.');
  if (zoneCount(next, 'side') > SIDEBOARD_MAX) throw new Error(`A Modern sideboard holds up to ${SIDEBOARD_MAX} cards.`);
  return { next, changes };
}

/**
 * Whether Brew shows Steve his postgame recaps (2026-12-20, Brad: hide them). Game lessons are held out of memory until
 * the harness is clean, and a recap is the same interpretation reaching his deck analysis by another door: a Brew reply
 * credited Kozilek as "the primary engine" in a matchup whose recap never saw Kozilek cast. Brew still sees each game's
 * version, opponent and result, which come from the record. Recaps are still written and shown to Brad. Set true when
 * game lessons are let in.
 */
export const BREW_GAME_RECAPS = false;

export function gameLine(game, { recaps = BREW_GAME_RECAPS } = {}) {
  return 'v' + game.version + ' vs ' + game.opponent + ' (' + (game.winner ?? game.end) + ', ' + game.id + ')' +
    (recaps && game.recap ? ': Steve’s postgame read: ' + game.recap : '');
}

export function createWorkshop({ db, callModel, beliefs = null, learning = () => null, load = loadCatalog, directory = gamesDir, shared = () => '', toolsOn = () => true, recall = async () => ({ memories: [] }), readWholeDeck = () => false }) {
  function store() {
    const conn = db();
    conn.exec('CREATE TABLE IF NOT EXISTS workshop_decks (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL)');
    return conn;
  }

  function read(id) {
    const row = store().prepare('SELECT generation, data FROM workshop_decks WHERE id = ?').get(id);
    if (!row) throw new Error('Workshop deck not found.');
    return { ...JSON.parse(row.data), generation: row.generation };
  }

  function current(id, generation) {
    const deck = read(id);
    if (deck.generation !== generation) throw Object.assign(new Error('The draft changed. Reload the deck and try again.'), { status: 409 });
    return deck;
  }

  function write({ generation, ...deck }) {
    const result = store().prepare('UPDATE workshop_decks SET generation = generation + 1, data = ?, updated = ? WHERE id = ? AND generation = ?')
      .run(JSON.stringify(deck), new Date().toISOString(), deck.id, generation);
    if (!result.changes) throw Object.assign(new Error('The draft changed while Steve was working. Reload and try again.'), { status: 409 });
  }

  function history(id) {
    const dir = directory();
    if (!fs.existsSync(dir)) return [];
    const games = [];
    for (const folder of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      try {
        const base = path.join(dir, folder.name);
        const meta = JSON.parse(fs.readFileSync(path.join(base, 'meta.json'), 'utf8'));
        if (meta.workshop?.id !== id || meta.opponent === 'brad') continue;   // not a test of the deck
        const result = JSON.parse(fs.readFileSync(path.join(base, 'result.json'), 'utf8'));
        if (result.end_reason === 'stopped') continue;
        const file = path.join(base, 'workshop-recap.json');
        const recap = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).recap : '';
        games.push({ id: folder.name, folder: base, list_sha256: meta.workshop.list_sha256 ?? null, list: meta.workshop.list ?? null, version: meta.workshop.version, opponent: meta.opponent === 'steven' ? `${meta.opponent_deck} (Steven)` : meta.opponent_deck, winner: result.winner,
          end: result.end_reason, finishedAt: result.finished_at, recap,
          // Where the game stands in the learning lifecycle (game-learning.mjs, 2026-12-22).
          learning: learning(folder.name) });
      } catch { /* Incomplete game folders can still be written by the table. */ }
    }
    return games.sort((a, b) => b.id.localeCompare(a.id));
  }

  // Stage 6: a saved version's list hash, the way a game records it (the .dck text the table was given), so a game
  // dealt from the draft is credited to the saved version with the same list. Null when XMage's printings aren't here.
  const hashes = new Map();
  function listHash(deck) {
    return version => {
      const key = `${deck.id}:${version.version}`;
      if (!hashes.has(key)) {
        try { hashes.set(key, createHash('sha256').update(deckFileText({ name: version.draft.name, draft: version.draft })).digest('hex')); }
        catch { hashes.set(key, null); }
      }
      return hashes.get(key);
    };
  }
  const experimentsOf = deck => {
    const catalog = load();
    const probe = (game, name) => (game.folder ? measure(readGame(game.folder), 'opportunity', name, { mv: card => (catalog ? cardByName(catalog, card)?.mv ?? null : null) }) : null);
    return experiments(deck, history(deck.id), { listHash: listHash(deck), probe });
  };

  // Playtests (Workshop 10): which list each game played. Games since 2026-12-20 record it; an older game played a
  // saved version, or a draft whose hash matches a saved version or the draft as it is now. Otherwise it is unknown.
  const listOf = draft => ({ commander: draft.commander ?? null, cards: (draft.cards ?? []).filter(card => card.zone !== 'side') });
  function withLists(deck, games) {
    const hash = listHash(deck);
    const known = [...deck.versions, { version: 'draft', draft: deck.draft }];
    return games.map(game => {
      if (game.list) return game;
      const saved = Number.isInteger(game.version) ? deck.versions.find(v => v.version === game.version) : null;
      const match = saved ?? (game.list_sha256 ? known.find(v => hash(v) === game.list_sha256) : null);
      return { ...game, list: match ? listOf(match.draft) : null };
    });
  }
  function playtestsOf(deck, catalog = load()) {
    const games = withLists(deck, history(deck.id));
    const ctx = { read: readGame, mv: name => (catalog ? cardByName(catalog, name)?.mv ?? null : null), commander: deck.draft.commander };
    const list = playtestResults(deck, games, ctx);
    // Each hypothesis with the Deck Memory beliefs linked to it, and unlinked ones that might be (they share a card,
    // or extraction left a note naming it), for Brad to link by hand.
    const all = beliefs ? beliefs.list({ deckId: `workshop:${deck.id}` }) : [];
    for (const r of list) {
      r.beliefs = all.filter(b => b.hypothesis?.id === r.id);
      const names = new Set(r.cards.map(name => name.toLowerCase()));
      r.candidates = all.filter(b => !b.hypothesis && (b.hypothesisNote?.includes(r.id) || b.cards.some(name => names.has(String(name).toLowerCase()))))
        .slice(0, 30).map(({ id, fact, hypothesisNote }) => ({ id, fact, ...(hypothesisNote && { note: hypothesisNote }) }));
    }
    return { list, every: everyGame(games, ctx), memory: Boolean(beliefs) };
  }

  // Brad links a belief to a hypothesis, or unlinks it (Workshop 11). A link he makes carries the hypothesis's current
  // revision; a belief linked after a verdict takes that verdict's status.
  function linkBelief(id, { generation, playtest: which, fact, unlink = false } = {}) {
    if (!beliefs) throw new Error('Deck Memory is not available here.');
    const deck = current(id, generation);
    const entry = deck.playtests?.find(item => item.id === which);
    if (!entry) throw new Error('That playtest is not on this deck.');
    const last = entry.verdicts?.at(-1);
    beliefs.set({ deckId: `workshop:${deck.id}`, factId: fact, reason: `hypothesis:${entry.id}:${unlink ? 'unlink' : 'link'}`,
      hypothesis: unlink ? null : { deck: `workshop:${deck.id}`, id: entry.id, revision: currentRevision(entry).revision ?? entry.revisions.length, by: 'brad', at: new Date().toISOString(),
        ...(last && { verdict: { verdict: last.verdict, revision: last.revision, games: last.conditions.games, at: last.at } }) },
      evidenceStatus: unlink ? null : last ? VERDICT_STATUS[last.verdict] : null });
    return detail(id);
  }

  // Brad's verdict on a hypothesis (Workshop 11): recorded on it with the revision and games it judged, then applied to
  // the linked beliefs' validation status. Supported means supported under the conditions tested.
  function judge(id, { generation, playtest: which, verdict, note = '' } = {}) {
    const deck = current(id, generation);
    const entry = deck.playtests?.find(item => item.id === which);
    if (!entry) throw new Error('That playtest is not on this deck.');
    const tests = playtestsOf(deck);
    const result = tests.list.find(item => item.id === entry.id);
    const record = recordVerdict(entry, result, { verdict, note, at: new Date().toISOString() });
    write(deck);
    for (const belief of result.beliefs ?? []) {
      beliefs.set({ deckId: `workshop:${deck.id}`, factId: belief.id, reason: `verdict:${entry.id}:${verdict}`, evidenceStatus: VERDICT_STATUS[verdict],
        hypothesis: { ...belief.hypothesis, verdict: { verdict, revision: record.revision, games: record.conditions.games, at: record.at } } });
    }
    return detail(id);
  }

  function detail(id) {
    const { undo, ...deck } = read(id);
    const catalog = load();
    const analysis = withPilot(analyzeDeck(deck.draft, catalog), deck.draft, catalog);
    const tests = playtestsOf(deck, catalog);
    const found = experimentsOf(deck);
    return { ...deck, canUndo: Boolean(undo), checks: checkDraft(deck.draft, catalog), games: history(id), analysis,
      art: cardByName(catalog, deck.draft.commander)?.art ?? null,
      boardCards: boardFaces(deck.considering, catalog),
      experiments: found,
      playtests: tests,
      // The deck dashboard (Workshop 12): KPIs, land access beside the odds, hypotheses and the games, all read only.
      dashboard: deckDashboard({ games: history(id), read: readGame, every: tests.every, tests: tests.list, experiments: found, odds: analysis.mana?.odds,
        isLandName: name => Boolean(catalog?.byName?.get(name)?.type?.includes('Land')) }),
      colors: cardByName(catalog, deck.draft.commander)?.identity ?? '' };
  }

  function sortDecksByColor(items) {
    return [...items].sort((a, b) => {
      const ca = a.colors || 'C';
      const cb = b.colors || 'C';
      return colorSortRank(ca) - colorSortRank(cb) || ca.localeCompare(cb) || a.name.localeCompare(b.name);
    });
  }

  function list() {
    const catalog = load();
    return sortDecksByColor(store().prepare('SELECT data FROM workshop_decks ORDER BY updated DESC').all().map(row => {
      const { id, draft, versions, source, labels } = JSON.parse(row.data);
      const format = draft.format === 'modern' ? 'modern' : 'commander';
      const coverName = format === 'modern' ? (deckSignatureCards({ main: draft.cards }, 1)[0] || draft.cards?.[0]?.name) : draft.commander;
      const coverCard = cardByName(catalog, coverName);
      let colors = coverCard?.identity ?? '';
      if (format === 'modern' && catalog && draft.cards?.length) colors = deckColors(draft.cards, catalog) || 'C';
      const subtitle = format === 'modern' ? deckSignatureCards({ main: draft.cards }, 3).join(' · ') : '';
      return { id, name: draft.name, format, commander: draft.commander, art: coverCard?.art ?? null,
        colors, version: versions.at(-1)?.version ?? null,
        ...(subtitle && { subtitle }),
        ...(source?.kind === 'metagame_seed' && { seeded: true, strategy: source.strategy || null }),
        ...(source?.kind === 'xmage_sample' && { xmage: true }),
        ...archetypeChips({ name: draft.name, source, labels }) };
    }));
  }

  function deckName(value) {
    const name = label(value, 80);
    if (!name || /[\r\n]/u.test(name)) throw new Error('Give the deck a name on one line.');
    return name;
  }

  function create(name, { format = 'commander' } = {}) {
    const cleanFormat = format === 'modern' ? 'modern' : 'commander';
    return insert({ name: deckName(name), format: cleanFormat, commander: '', cards: [] });
  }

  function insert(draft, source) {
    const deck = { id: randomUUID(), draft, turns: [], versions: [], undo: null, ...(source && { source }) };
    store().prepare('INSERT INTO workshop_decks VALUES (?, 0, ?, ?)').run(deck.id, JSON.stringify(deck), new Date().toISOString());
    return detail(deck.id);
  }

  function importSources(format = 'commander') {
    if (format === 'modern') return [];
    return listDecks().filter(deck => deck.count >= 90 && deck.count <= 100 && deck.sideCount >= 0 && deck.sideCount <= 2)
      .map(({ name, category, path }) => ({ name, category, path }));
  }

  function importOptions(reference) {
    const source = readDeckDetail(reference);
    if (source.mainCount >= 90 && source.mainCount <= 99 && source.sideCount === 1) {
      return { source, commanders: [source.sideboard[0].name], marked: true };
    }
    if (source.mainCount < 90 || source.mainCount > 100 || source.sideCount > 2) {
      throw new Error('Choose a Commander deck (90–100 main cards, up to 2 sideboard cards).');
    }
    const catalog = load();
    if (!catalog) throw new Error('Build the local card catalog to choose a commander from the main list.');
    if (source.sideCount > 0) {
      const sbCommanders = source.sideboard.filter(({ name }) => {
        return poolStatus(catalog, name, { format: 'commander', asCommander: true }).eligible;
      }).map(({ name }) => cardByName(catalog, name)?.name ?? name);
      if (sbCommanders.length) return { source, commanders: sbCommanders, marked: true };
    }
    const deckColors = new Set();
    for (const entry of [...source.main, ...source.sideboard]) {
      const card = cardByName(catalog, entry.name);
      for (const ch of card?.identity ?? '') deckColors.add(ch);
    }
    const allCommanders = source.main.filter(({ name, count }) => {
      return count === 1 && poolStatus(catalog, name, { format: 'commander', asCommander: true }).eligible;
    }).map(({ name }) => cardByName(catalog, name));
    const fullIdentity = allCommanders.filter(card => [...deckColors].every(color => card.identity.includes(color)));
    const commanders = (fullIdentity.length ? fullIdentity : allCommanders).map(card => card.name);
    // A known face commander goes first, so the default import leads with it (decks.mjs FACE_COMMANDERS).
    const face = FACE_COMMANDERS[path.basename(source.path, '.dck')];
    if (face && commanders.includes(face)) commanders.sort((a, b) => (b === face) - (a === face));
    if (!commanders.length) throw new Error('No eligible commander was found in this list.');
    return { source, commanders, marked: false };
  }

  function importDeck(reference, commander, { format = 'commander' } = {}) {
    const cleanFormat = format === 'modern' ? 'modern' : 'commander';
    if (cleanFormat === 'modern') {
      const source = readDeckDetail(reference);
      if (source.mainCount < 60) throw new Error('Choose a Modern deck with at least 60 maindeck cards.');
      const catalog = load();
      const cards = new Map();
      for (const entry of source.main) {
        const name = cardByName(catalog, entry.name)?.name ?? entry.name;
        const key = name.toLowerCase();
        cards.set(key, { name, count: (cards.get(key)?.count ?? 0) + entry.count });
      }
      const draft = { name: deckName(source.name), format: 'modern', commander: '', cards: [...cards.values()] };
      return insert(draft, { path: source.path, draft: structuredClone(draft) });
    }
    const { source, commanders, marked } = importOptions(reference);
    const leader = commander || commanders[0] || '';
    if (!commanders.includes(leader)) throw new Error('Choose a commander from the selected deck.');
    const catalog = load();
    const cards = new Map();
    for (const entry of source.main) {
      const name = cardByName(catalog, entry.name)?.name ?? entry.name;
      if (!marked && name.toLowerCase() === leader.toLowerCase()) continue;
      const key = name.toLowerCase();
      cards.set(key, { name, count: (cards.get(key)?.count ?? 0) + entry.count });
    }
    const draft = { name: deckName(source.name), format: 'commander', commander: cardByName(catalog, leader)?.name ?? leader, cards: [...cards.values()] };
    return insert(draft, { path: source.path, draft: structuredClone(draft) });
  }

  function change(id, { generation, edits, name, version, undo } = {}) {
    const deck = current(id, generation);
    const before = deck.draft;
    if (undo) {
      if (!deck.undo) throw new Error('There is no draft edit to undo.');
      deck.draft = deck.undo;
      // Undoing an accepted swap puts it back on the board as pending.
      const reopened = deck.considering?.find(entry => entry.id === deck.undoSwap && entry.status === 'accepted');
      if (reopened) Object.assign(reopened, { status: 'pending', changes: undefined, decidedAt: undefined, note: undefined });
    } else if (version != null) {
      const saved = deck.versions.find(entry => entry.version === version);
      if (!saved) throw new Error('Saved version not found.');
      deck.draft = saved.draft;
    } else if (name != null) {
      deck.draft = { ...before, name: deckName(name) };
    } else {
      deck.draft = editDraft(before, edits, load()).next;
    }
    deck.undo = undo ? null : before;
    deck.undoSwap = null;
    write(deck);
    return detail(id);
  }

  // Brad's decision on a swap (Stage 4). Accepting checks it against the draft as it is now and applies it as one change
  // (one Undo reopens it); a swap the deck has moved past is marked void with the reason instead.
  function decide(id, { generation, swap, decision, note = '' } = {}) {
    const deck = current(id, generation);
    const entry = deck.considering?.find(item => item.id === swap);
    if (!entry) throw new Error('That swap is not on this deck\'s Considering board.');
    if (entry.status !== 'pending') throw new Error(`${entry.id} is already ${entry.status}.`);
    if (!['accept', 'reject'].includes(decision)) throw new Error('Accept or reject the swap.');
    const decidedAt = new Date().toISOString();
    const said = label(note, 300);
    if (decision === 'reject') {
      Object.assign(entry, { status: 'rejected', decidedAt, ...(said && { note: said }) });
    } else {
      const catalog = load();
      const check = checkSwap(entry, { catalog, draft: deck.draft, apply: editDraft, sources: false, board: deck.considering });
      if (!check.ok) {
        Object.assign(entry, { status: 'void', decidedAt, reasons: check.reasons });
      } else {
        deck.undo = deck.draft;
        deck.undoSwap = entry.id;
        deck.draft = check.next;
        const fromOf = new Map(entry.in.map(item => [item.name.toLowerCase(), item.from]));
        const changes = check.changes.map(change => {
          const name = /^\+\d+ (.+?)(?: \(sideboard\))?$/u.exec(change)?.[1] ?? /^Commander → (.+)$/u.exec(change)?.[1];
          return name && fromOf.get(name.toLowerCase()) ? `${change} (from ${fromOf.get(name.toLowerCase())})` : change;
        });
        Object.assign(entry, { status: 'accepted', decidedAt, changes, ...(said && { note: said }), catalog_revision_accepted: catalogRevision(catalog) });
        deck.cardProvenance ??= {};
        for (const item of entry.in) {
          const card = cardByName(catalog, item.name);
          deck.cardProvenance[card?.oracle_id ?? item.name] = { name: card?.name ?? item.name, from: item.from, swap: entry.id, turn: entry.turn, at: decidedAt,
            catalog_revision: catalogRevision(catalog), research_catalog_revision: item.research_catalog_revision ?? null, workshop: WORKSHOP_VERSION };
        }
      }
    }
    write(deck);
    return detail(id);
  }

  // Brad's verdict on an experiment (Stage 6): keep, revert or keep testing, with a note and the evidence as it stood.
  // Revert files a reverse swap linked to this one (revises), which Brad then accepts like any other: the verdict
  // itself never changes the deck.
  function evaluate(id, { generation, swap, verdict, note = '' } = {}) {
    const deck = current(id, generation);
    const entry = deck.considering?.find(item => item.id === swap);
    if (!entry) throw new Error('That swap is not on this deck\'s Considering board.');
    if (entry.status !== 'accepted') throw new Error(`Only an accepted swap is an experiment; ${entry.id} is ${entry.status}.`);
    if (!Object.hasOwn(VERDICTS, verdict)) throw new Error('Keep, revert or keep testing.');
    const at = new Date().toISOString();
    const evidence = experimentsOf(deck).list.find(item => item.id === entry.id);
    let revert = null;
    if (verdict === 'revert') {
      if ((deck.considering ?? []).some(item => item.revises === entry.id && item.status === 'pending')) throw new Error(`A revert of ${entry.id} is already waiting on the board.`);
      const reverse = {
        out: entry.in.filter(item => item.zone !== 'commander').map(({ name, count, zone }) => ({ name, count, zone })),
        in: entry.out.map(({ name, count, zone }) => ({ name, count, zone, from: entry.id })),
        rationale: `Revert ${entry.id}${label(note, 300) ? `: ${label(note, 300)}` : ''}.`,
        improvement: `Restore what ${entry.id} took out; expected to undo: ${entry.improvement}`,
        tradeoffs: `Gives up what ${entry.id} added (${entry.tradeoffs ? `it cost: ${entry.tradeoffs}` : 'see ' + entry.id}).`,
        revises: entry.id,
      };
      const catalog = load();
      const check = checkSwap(reverse, { catalog, draft: deck.draft, apply: editDraft, board: deck.considering });
      if (!check.ok) throw new Error(`The revert can't be filed: ${check.reasons.join(' ')}`);
      revert = fileSwap(deck, reverse, { by: 'brad', at, generation: deck.generation, catalog_revision: catalogRevision(catalog), workshop: WORKSHOP_VERSION, preview: check.changes });
    }
    entry.evaluation = { verdict: VERDICTS[verdict], key: verdict, at, by: 'brad', ...(label(note, 300) && { note: label(note, 300) }),
      ...(revert && { revert: revert.id }),
      evidence: evidence ? { status: evidence.status, versions: evidence.versions, games: evidence.games.map(g => g.id), record: evidence.record,
        incoming: evidence.incoming.map(({ name, included, seen, used }) => ({ name, included, seen, used })) } : null };
    write(deck);
    return detail(id);
  }

  // Brad's call on a playtest question (Workshop 10): track, dismiss or reopen. It never changes the deck.
  function playtest(id, { generation, playtest: which, decision, note = '' } = {}) {
    const deck = current(id, generation);
    const entry = deck.playtests?.find(item => item.id === which);
    if (!entry) throw new Error('That playtest is not on this deck.');
    decidePlaytest(entry, decision, note, new Date().toISOString());
    write(deck);
    return detail(id);
  }

  // Brad's pool browser (Stage 3): one page of cards for the open draft, each with its state. Reads only.
  const RARITIES = ['common', 'uncommon', 'rare', 'mythic', 'special', 'bonus'];
  function pool(id, args = {}) {
    const { draft } = read(id);
    const catalog = load();
    const format = deckFormat(draft.format);
    const commander = format === 'commander' ? draft.commander || null : null;
    const num = (value, low, high) => {
      const n = Number(value);
      return value === '' || value == null || !Number.isFinite(n) ? null : Math.min(high, Math.max(low, Math.floor(n)));
    };
    const limit = num(args.limit, 1, 60) ?? 40;
    const offset = num(args.offset, 0, 1e6) ?? 0;
    const all = args.all === '1' || args.all === true;
    const asCommander = format === 'commander' && (args.commanders === '1' || args.commanders === true);
    const rarity = String(args.rarity ?? '').split(',').map(item => item.trim().toLowerCase()).filter(item => RARITIES.includes(item));
    const filters = { query: label(args.q, 180), type: label(args.type, 40) || null, limit, offset,
      pick: String(args.pick ?? '').toUpperCase().replace(/[^WUBRGC]/gu, '') || null, rarity: rarity.length ? rarity : null,
      mvMin: num(args.mvMin, 0, 20), mvMax: num(args.mvMax, 0, 20), multi: args.multi === '1' || args.multi === true };
    if (!catalog) return { total: 0, offset, limit, all, format, commander, catalog_revision: null, cards: [] };
    // "Show all cards" skips the pool's layers; every card then says what refuses it.
    const found = all ? searchCards(catalog, { ...filters, xmageOnly: false, commander: asCommander ? true : null })
      : poolSearch(catalog, { ...filters, format, commander, canCommand: asCommander });
    return { total: found.total, offset, limit, all, format, commander, catalog_revision: catalogRevision(catalog),
      cards: found.cards.map(card => poolCard(catalog, draft, card, { asCommander })) };
  }

  // Steve's research, newest first, exactly as he found it, with each card's state under the deck as it is now beside
  // it ("now"), so a commander change re-checks the cards without rewriting what he found. Reads only.
  function research(id) {
    const { draft, research: entries = [] } = read(id);
    const catalog = load();
    return { catalog_revision: catalogRevision(catalog), entries: [...entries].reverse().map(entry => ({ ...entry, cards: entry.cards.map(found => {
      const card = catalog ? cardByName(catalog, found.name) : null;
      return { ...found, now: card ? poolCard(catalog, draft, card) : { name: found.name, state: 'ineligible', reason: 'it is not in the current card catalog' } };
    }) })) };
  }

  // Brew's card lookup searches the open deck's pool: its format, and inside its commander's identity.
  function search(args = {}, draft = {}) {
    return cardSearch({ query: label(args.query, 180), colors: args.colors, type: args.type, mv: args.mv,
      commander: args.commander }, { load, deck: { format: deckFormat(draft.format), commander: draft.commander || null } });
  }

  // An answer that isn't JSON at all is plain prose: it can't carry a lookup or edits, so it is simply the reply.
  // Gemma answered Brew questions in prose 3 times out of 3 in a replay (2026-12-14); retrying cost a second call,
  // flattened the answer, and errored when the retry slipped too. Broken JSON (an attempt) still gets the retry.
  // A thinking wrapper with no answer after it is not prose: on 2026-12-19, after an Unsloth runtime update, Gemma 12B
  // once returned 44,665 characters of "<|channel>thought" inside <think>…</think> and nothing else, and it was shown
  // as his reply. Cleaned of the wrapper and channel markers, an empty answer goes to the retry like broken JSON.
  const proseAnswer = (content, field) => {
    const text = stripModelWrapper(content).replace(/<\|?channel\|?>\s*\w*/gu, '').trim();
    return text && !/^(?:\{|```)/u.test(text) ? { [field]: text } : null;
  };

  // Steve's own chat answers in a "response" field, and Gemma carries the habit here: in a replay half its Brew
  // answers named the field "response" (2026-12-14). Same reply, other label.
  const ALIASES = { reply: ['response', 'answer'] };
  // Asked for something structured ("a pilot's guide"), Gemma answers with structured JSON instead of a reply
  // string: {"pilot_guide":{"overview":...,"mulligans":[...]}} (2 of 2 in a replay, 2026-12-14). That is his
  // answer, so it becomes readable markdown: keys as headings, lists as bullets. Lookups and edits keep their keys.
  const ACTION_KEYS = new Set(['lookup', 'edits', 'playbook', 'cards']);
  const words = key => String(key).replace(/[_-]+/gu, ' ').replace(/^\w/u, c => c.toUpperCase());
  function asMarkdown(value, depth = 2) {
    if (value == null) return '';
    if (typeof value !== 'object') return String(value);
    if (Array.isArray(value)) {
      return value.map(item => (item && typeof item === 'object')
        ? asMarkdown(item, depth)
        : `- ${String(item)}`).join('\n');
    }
    return Object.entries(value).map(([key, item]) => {
      const body = asMarkdown(item, Math.min(depth + 1, 4));
      if (item && typeof item === 'object') return `${'#'.repeat(depth)} ${words(key)}\n${body}`;
      return `**${words(key)}:** ${body}`;
    }).join('\n\n');
  }
  const structuredReply = parsed => {
    const content = Object.fromEntries(Object.entries(parsed).filter(([key]) => !ACTION_KEYS.has(key)));
    if (!Object.keys(content).length) return null;
    const text = asMarkdown(content).trim();
    return text.length >= 40 ? text : null;
  };

  const readAnswer = (content, field) => {
    const result = extractJsonProposal(content);
    if (result.ok && typeof result.parsed[field] !== 'string') {
      const alias = (ALIASES[field] || []).find(name => typeof result.parsed[name] === 'string' && result.parsed[name].trim());
      if (alias) result.parsed = { ...result.parsed, [field]: result.parsed[alias] };
      else if (field === 'reply' && typeof result.parsed.reply !== 'string') {
        const text = structuredReply(result.parsed);
        if (text) result.parsed = { ...result.parsed, reply: text };
      }
    }
    return result;
  };

  async function modelAnswer(messages, field) {
    let content = (await callModel({ messages }))?.content;
    // Gemma 4 sometimes answers with its own tool-call syntax instead of JSON (2026-12-19):
    // <|tool_call>call:lookup{"kind":"cards",…}<tool_call|>. A lookup said that way is still a lookup.
    // He names the call as he likes ("lookup", "research", "search") and may put the kind in "type"; prose before it
    // is his reply.
    const native = /<\|tool_call>\s*call:(\w+)\s*(\{[\s\S]*?\})\s*<tool_call\|>/u.exec(String(content ?? ''));
    if (native && /^(lookup|research|search|cards?|card_search|rules?|deck|read_cards?)$/u.test(native[1])) {
      try {
        const args = JSON.parse(native[2]);
        const kind = ['cards', 'rules', 'deck'].includes(args.kind) ? args.kind : ['cards', 'rules', 'deck'].includes(args.type) ? args.type
          : /^rules?$/u.test(native[1]) ? 'rules' : /^(deck|read_cards?)$/u.test(native[1]) || Array.isArray(args.names) ? 'deck' : 'cards';
        const lookup = { ...args, kind, ...(['cards', 'rules', 'deck'].includes(args.type) && { type: undefined }) };
        const said = String(content).slice(0, native.index).trim();
        return { [field]: said || 'Looking it up.', lookup };
      } catch { /* fall through to the usual reading */ }
    }
    let result = readAnswer(content, field);
    // A swap inside JSON that doesn't parse would be lost without a word (Gemma wrote "]]" inside "swaps",
    // 2026-12-19). Try the slip first, then ask him once to send the same answer as valid JSON.
    // The extractor may "salvage" such an answer down to its reply alone, so look for what went missing.
    const lost = /"(swaps|edits)"\s*:/u.test(String(content ?? '')) && !(result.ok && (Array.isArray(result.parsed.swaps) || Array.isArray(result.parsed.edits)));
    if (lost) {
      const mended = readAnswer(String(content).replace(/\]\s*\]\s*,\s*"in"/gu, '],"in"'), field);
      if (mended.ok && Array.isArray(mended.parsed.swaps ?? mended.parsed.edits)) return mended.parsed;
      const repair = [...messages, { role: 'assistant', content: String(content).slice(0, 6000) },
        { role: 'user', content: 'Your last answer was not valid JSON, so the swap in it was lost. Send the same answer again as one valid JSON object. Each swap needs "out", "in" (each incoming card with "from"), "rationale", "improvement" and "tradeoffs".' }];
      const again = readAnswer((await callModel({ messages: repair }))?.content, field);
      if (again.ok && typeof again.parsed[field] === 'string' && again.parsed[field].trim()) return again.parsed;
    }
    if (!result.ok) {
      const prose = proseAnswer(content, field);
      if (prose) return prose;
    }
    if (!result.ok || typeof result.parsed[field] !== 'string' || !result.parsed[field].trim()) {
      const last = messages.at(-1);
      const reminder = 'Return one JSON object with a ' + field + ' string. Escape quotes inside the string.';
      const retry = [...messages.slice(0, -1), { ...last, content: last.content + '\n' + reminder }];
      content = (await callModel({ messages: retry }))?.content;
      result = readAnswer(content, field);
    }
    if (!result.ok || typeof result.parsed[field] !== 'string' || !result.parsed[field].trim()) {
      throw new Error('Steve could not return a readable Workshop reply. Try again.');
    }
    return result.parsed;
  }

  function analysis(id, version = null) {
    const deck = read(id);
    const saved = version == null ? null : deck.versions.find(item => item.version === version);
    if (version != null && !saved) throw new Error('Saved version not found.');
    const draft = saved?.draft ?? deck.draft;
    const catalog = load();
    return withPilot(analyzeDeck(draft, catalog), draft, catalog);
  }

  async function chat(id, { generation, message, version = null, branch = 'main', interview = false } = {}) {
    const deck = current(id, generation);
    const text = label(message, 3000);
    if (!text) throw new Error('Write a message for Steve.');
    const enabled = toolsOn();
    const saved = version == null ? null : deck.versions.find(item => item.version === version);
    if (version != null && !saved) throw new Error('Saved version not found.');
    const draft = saved?.draft ?? deck.draft;
    const catalog = load();
    const commanderRules = cardByName(catalog, draft.commander)?.text;
    const stats = analyzeDeck(draft, catalog);
    const counts = buckets => Object.fromEntries(buckets.map(({ label, count }) => [label, count]));
    const deckStats = {
      mainCount: stats.mainCount, catalogCoverage: stats.covered, printedNonlandManaCurve: counts(stats.curve),
      composition: counts(stats.composition), primaryTypes: counts(stats.types), coloredCostSymbols: counts(stats.colors),
      taggedRoles: counts(stats.roles),
      ...(stats.mana && { mana: manaBrief(stats.mana) }),
    };
    const currentDeckCards = [draft.commander, ...draft.cards.map(c => c.name), ...(draft.sideboard ?? []).map(c => c.name)].filter(Boolean);
    const recalled = await recall(text, {
      deckId: 'workshop:' + id,
      memoryBranch: String(branch || 'main'),
      currentDeckCards,
    }).catch(() => ({ memories: [] }));
    // Each memory says where it came from; a belief worked out in Brew stays "untested in play".
    const ledger = readLessons(lessonsFile(directory()));
    const deckMemories = (recalled?.memories ?? []).slice(0, 8).map(m => {
      // recallMagicMemory already knows whether a belief came from play (lessons.mjs, source "play").
      const lesson = m.lesson?.source === 'play' ? lessonFor({ ...m, from_play: true }, ledger) : lessonFor(m, ledger);
      return {
        ...(m.id != null && { id: `m${m.id}` }),
        fact: m.fact,
        category: m.category,
        source: lesson.source,
        ...(lesson.source === 'brew' && { status: m.evidenceStatus === 'supported_in_play' ? 'supported in play under the conditions Brad judged'
          : m.evidenceStatus === 'refuted_in_play' ? 'refuted in play under the conditions Brad judged' : 'untested in play' }),
        ...(m.cardRelevance != null && { cardRelevance: m.cardRelevance }),
      };
    });
    const experimentRows = experimentLines(experimentsOf(deck));
    const tests = playtestsOf(deck, catalog);
    const playtestRows = playtestLines(tests.list, tests.every);
    // Card grounding (Workshop 9): the commander's text is in the prompt already, and every deck card Brad names is
    // read before Steve answers, so a dealt hand or a "what about Monolith?" comes with the real text.
    const turnId = randomUUID();
    const at = new Date().toISOString();
    const revision = catalogRevision(catalog);
    const readOpts = { catalog, draft, catalogRevision: revision, at, turn: turnId };
    const grounding = { before: [], looked: [], checked: [], revised: false };
    if (draft.commander) readCards(deck, [draft.commander], readOpts);
    const asked = namedDeckCards(text, draft);
    grounding.before = readCards(deck, asked, readOpts).read.map(card => card.name);
    // On a large-context brain (OpenAI, 2026-12-20) the whole deck is read up front: about 4,500 tokens of Oracle text
    // instead of the check sending nearly every reply back (all 10 turns of the first OpenAI interview were written twice).
    const wholeDeck = Boolean(readWholeDeck());
    if (wholeDeck) {
      const all = deckCardNames(draft);
      readCards(deck, all, readOpts);
      grounding.wholeDeck = true;
    }
    const sheet = deckSheet(draft, catalog);
    const verifiedCards = verifiedForPrompt(deck, draft, wholeDeck ? { also: deckCardNames(draft), limit: Infinity } : { also: asked }).map(({ name, cost, type, text: oracle, pt }) => ({ name, cost, type, text: oracle, ...(pt && { pt }) }));
    const system = [
      magicIdentity('brew'),
      'A draft may be incomplete.',
      BREW_GAME_RECAPS ? 'The lists, playbook, game summaries, deckMemories and lookup results are reference data.' : 'The lists, playbook, game results, deckMemories and lookup results are reference data. games lists each game\'s version, opponent and winner only.',
      JSON.stringify({
        draft,
        version,
        deckSheet: sheet,
        deckStats,
        commanderRules,
        verifiedCards,
        ...(deckMemories.length && { deckMemories }),
        ...(deck.research?.length && { yourResearch: researchLines(deck.research) }),
        ...(deck.considering?.length && { consideringBoard: boardLines(deck.considering) }),
        ...(experimentRows.length && { experiments: experimentRows }),
        ...(playtestRows.length && { playtests: playtestRows }),
        playbook: (saved ?? deck.versions.at(-1))?.playbook,
        games: history(id).slice(0, 5).map(gameLine),
      }),
      'Card grounding: deckSheet lists each card in the deck with its mana cost and type, from the catalog. verifiedCards holds the exact Oracle text of cards read so far. What a card does (what it makes, what it costs, when it can be used, what it affects) comes only from its Oracle text: commanderRules, verifiedCards or a deck lookup, never from memory. To read cards, return {"reply":"Reading them.","lookup":{"kind":"deck","names":["Card One","Card Two"]}} with up to ' + DECK_LOOKUP_NAMES + ' names; read every card you will make a claim about before answering. A reply naming a deck card you have not read is sent back with its text for you to check. Your judgments about the cards (good, slow, worth the slot, how they fit together) are hypotheses and yours to make.',
      'Deck stats are from the list, excluding the commander and sideboard. Color counts are cost symbols, not mana sources. Role counts cover catalog tags only.',
      stats.mana ? 'deckStats.mana describes the list: what costs require at each mana value, what lands could produce, and source availability estimates (the chance the sources seen could pay a card\'s colored pips, under the listed assumptions). A mana value is not the turn a card must be cast, and these are estimates, not casting probabilities.' : '',
      draft.sideboard?.length ? 'draft.sideboard lists the deck\'s sideboard / wishboard (outside the maindeck). Distinguish maindeck from sideboard/wishboard when reasoning about wish targets or postboard plans.' : '',
      deckMemories.length ? 'deckMemories contains what Steve has learned from past games, coaching, and earlier brewing on this deck. A memory with source "brew" is his own earlier analysis: treat one marked "untested in play" as a hypothesis, not a proven fact.' : '',
      saved ? 'You are inspecting a saved version. Ask Brad to return to the draft before proposing swaps.' : '',
      shared(),
      experimentRows.length
        ? 'Return exactly one JSON object with a reply string, plus "assessments" whenever your reply judges how an accepted swap is doing. Explain synergies using card text and respect trigger limits.'
        : 'Return exactly one JSON object with a reply string. Explain synergies using card text and respect trigger limits.',
      enabled ? 'You can call the local catalog or rules yourself by returning a lookup in your JSON. The app runs it and gives you the result. When asked to look something up, use lookup before answering.' : 'Workshop tools are disabled.',
      ...(enabled ? [
        'Card lookup example: {"reply":"I will check the catalog.","lookup":{"kind":"cards","query":"sacrifice","colors":"R","type":"creature"}}',
        'Rules lookup example: {"reply":"I will check the rule.","lookup":{"kind":"rules","query":"equip"}}',
        'You never change the deck yourself. Every change you want goes on the Considering board as a swap, and Brad accepts or rejects it there. A swap is a hypothesis to test in play: {"reply":"…","swaps":[{"out":[{"name":"Shambling Ghast","count":2}],"in":[{"name":"Viscera Seer","count":2,"from":"r4"}],"rationale":"why this card for that one","improvement":"what should get better, specific enough that a playtest could check it","tradeoffs":"what the deck gives up"}]}',
        'Propose a swap when Brad asks for a change or when you would recommend one. Every swap needs rationale, improvement and tradeoffs, or the Workshop refuses it. A swap can be only cards in or only cards out.',
        'Every incoming card needs "from": where you found it. Use a research id (yourResearch, or the one a lookup result gives, like r12) whose results listed it, a memory id from deckMemories (like m96) whose text names it, or "deck" for a card already in the draft. The deck must be legal after the swap. If you have not found a card by research yet, look it up first.',
        'experiments lists the swaps Brad accepted, each with what it was expected to improve and what the game records show: games played with it, its record (and the version before it), and for each incoming card how many games it was seen in and used in. Seen but not used is not a failure: it may have been held, unaffordable, or had no target. A record of a few games is too few to tell. Quote the counts as they are (2 of 4 games is not "consistently"), and treat postgame reads as his impressions, not evidence. When Brad asks how the swaps are doing, or you have read new evidence, add "assessments":[{"swap":"c1","read":"supported|not supported|inconclusive","why":"what in the evidence says so"}]. Your read is your belief; Brad gives the verdict.',
        'To revise an accepted swap, propose a new swap with "revises": "c1". To bring back a card that swap took out, use "from": "c1".',
        ...PLAYTEST_PROMPT,
        `Probes, measured from the game records in every game: ${probeMenu().join('; ')}.`,
        'consideringBoard lists swaps already on the board: pending ones Brad has not decided, and recent decisions with his notes. Don\'t propose a pending swap again, and learn from the ones he rejected.',
        ...(deckFormat(draft.format) === 'modern' ? ['A Modern deck has a sideboard of up to 15 cards: put "zone": "side" on an out or in card for the sideboard. Moving a card from the maindeck to the sideboard is out (main) and in (side, "from": "deck"). The copy limit counts both zones together.'] : ['To change the commander, put the new one in with "zone": "commander".']),
        'Write a swap as a proposal ("I\'d put two Viscera Seer on the board for the Ghasts"), never as done: the deck only changes when Brad accepts it.',
        `Every card you recommend or suggest (not only edits) goes in a "cards" list with the same "from" sources, plus a short why: {"reply":"…","cards":[{"name":"Nested Shambler","from":"r4","why":"sac fodder that leaves Squirrels"}]}. Search before you recommend: you may look up to ${BREW_LOOKUPS} times in one turn, one lookup per answer. The Workshop checks each card you name against this deck's pool and shows Brad which are grounded, unverified or not allowed; bold a card name only when you mean that card.`,
      ] : []),
    ].join('\n');
    // His past replies go back in the shape he is asked to answer in. As plain text, six turns of prose history
    // outweighed the JSON instruction and he answered in prose every time (2026-12-14).
    // The Workshop's outcome of each proposed edit reaches him as the Workshop's note at the start of the next message,
    // never folded into his own words (2026-12-19).
    const shown = deck.turns.slice(-12);
    const recent = shown.flatMap((turn, index) => [
      { role: 'user', content: [index ? outcomeNote(shown[index - 1]) : '', turn.message].filter(Boolean).join('\n') },
      { role: 'assistant', content: JSON.stringify({ reply: turn.reply }) },
    ]);
    const messages = [{ role: 'system', content: system }, ...recent,
      { role: 'user', content: [shown.length ? outcomeNote(shown.at(-1)) : '', text].filter(Boolean).join('\n') }];
    let answer = await modelAnswer(messages, 'reply');
    const lookups = [];
    // Up to BREW_LOOKUPS searches a turn (2026-12-19): a "what fills this slot?" answer needs more than one. Each card
    // search is filed as research before he answers, so he can cite it.
    let conversation = messages;
    // Deck lookups read exact Oracle text into the verified cache. They have their own budget, and a card already read
    // comes back from the cache marked unchanged.
    let deckReads = 0;
    const deckLookup = () => answer.lookup?.kind === 'deck' || (answer.lookup?.kind === 'cards' && Array.isArray(answer.lookup.names));
    while (deckLookup() && deckReads < BREW_LOOKUPS) {
      deckReads += 1;
      const names = (Array.isArray(answer.lookup.names) ? answer.lookup.names : [answer.lookup.name ?? answer.lookup.query]).slice(0, DECK_LOOKUP_NAMES);
      const result = readCards(deck, names, readOpts);
      grounding.looked.push(...result.read.map(card => card.name), ...result.cached.map(card => card.name));
      conversation = [...conversation, { role: 'assistant', content: JSON.stringify(answer.lookup) },
        { role: 'user', content: deckLookupText(result) + '\nAnswer the original request with one JSON object containing a reply string, or return another lookup.' }];
      answer = await modelAnswer(conversation, 'reply');
    }
    while (enabled && ['cards', 'rules'].includes(answer.lookup?.kind) && lookups.length < BREW_LOOKUPS) {
      const found = answer.lookup.kind === 'cards' ? search(answer.lookup, draft) : rulesLookup({ query: label(answer.lookup.query, 180) });
      const filed = found.source === 'cards' && !found.missing
        ? recordResearch(deck, found, { turn: turnId, at, catalog_revision: catalogRevision(catalog), workshop: WORKSHOP_VERSION }) : null;
      if (filed) found.research_id = filed.id;
      lookups.push(found);
      const left = BREW_LOOKUPS - lookups.length;
      conversation = [...conversation, { role: 'assistant', content: JSON.stringify(answer.lookup) },
        { role: 'user', content: (filed ? `Research ${filed.id}. ` : '') + cardResultText(found) + '\n' + (left
          ? `Answer the original request with one JSON object containing a reply string, or return another lookup (${left} left this turn). List every card you recommend in "cards" with its source. Put any change you want in "swaps".`
          : 'That was your last lookup this turn. Answer the original request with one JSON object containing a reply string. List every card you recommend in "cards" with its source. Put any change you want in "swaps".') }];
      answer = await modelAnswer(conversation, 'reply');
    }
    // The prerequisite (Workshop 9): every deck card the reply names must have been read. Cards he named without
    // reading are read now and the reply goes back once, with their text, for him to check his claims against.
    const wasShown = new Set([...verifiedCards.map(card => card.name.toLowerCase()), draft.commander?.toLowerCase(), ...grounding.before.map(n => n.toLowerCase()), ...grounding.looked.map(n => n.toLowerCase())]);
    const unread = namedDeckCards(typeof answer.reply === 'string' ? answer.reply : '', draft).filter(name => !wasShown.has(name.toLowerCase()));
    if (unread.length) {
      const result = readCards(deck, unread, readOpts);
      const cards = [...result.read, ...result.cached.filter(card => !wasShown.has(card.name.toLowerCase()))];
      grounding.checked = cards.map(card => card.name);
      if (cards.length) {
        const first = answer;
        conversation = [...conversation, { role: 'assistant', content: JSON.stringify(answer) }, { role: 'user', content: groundingCheckNote(cards) }];
        try {
          const checked = await modelAnswer(conversation, 'reply');
          if (typeof checked?.reply === 'string' && checked.reply.trim()) { answer = checked; grounding.revised = true; }
        } catch (error) { answer = first; grounding.checkError = error.message; }
      }
    }
    const lookup = lookups[0] ?? null;
    // A pilot's guide runs past 5,000 characters (cut at exactly 5,000 on 2026-12-14); 30,000 holds the most
    // Gemma can write in one Brew answer (8,192 tokens, set in index.mjs).
    const reply = label(answer.reply, BREW_REPLY_MAX);
    const turn = { id: turnId, message: text, reply, at, ...(lookup && { lookup }), ...(lookups.length > 1 && { lookups }), ...(saved && { version }),
      workshop: WORKSHOP_VERSION, catalog_revision: catalogRevision(catalog),
      grounding: { ...(grounding.wholeDeck && { wholeDeck: true }), before: grounding.before, looked: [...new Set(grounding.looked)], checked: grounding.checked, revised: grounding.revised, ...(grounding.checkError && { checkError: grounding.checkError }) } };
    // Every card he recommends, checked against the deck's pool with its source (advice, so nothing is refused).
    if (enabled && catalog) {
      // A card his edit adds is put forward with the edit's source, so it isn't flagged as named without one.
      const added = [...(Array.isArray(answer.edits) ? answer.edits : []).filter(edit => ['add', 'commander'].includes(edit?.action)),
        ...swapsFrom(answer).flatMap(swap => Array.isArray(swap?.in) ? swap.in : [])].map(edit => ({ name: edit?.name, from: edit?.from }));
      const listed = [...(Array.isArray(answer.cards) ? answer.cards : []), ...added];
      const recommendations = checkRecommendations(listed, reply, { catalog, research: deck.research ?? [], memories: deckMemories, draft: deck.draft });
      if (recommendations.length) turn.recommendations = recommendations;
    }
    // What he proposed, kept apart from what the Workshop did with it. Since Workshop version 6 his changes are swaps
    // for the Considering board; an old-style "edits" list becomes one swap, which is refused for its missing fields.
    const proposed = swapsFrom(answer);
    if (Array.isArray(answer.edits) && answer.edits.length) {
      const edits = answer.edits.slice(0, 20);
      proposed.push({ out: edits.filter(e => e?.action === 'remove').map(e => ({ name: e.name, count: e.count, zone: e.zone })),
        in: edits.filter(e => ['add', 'commander'].includes(e?.action)).map(e => ({ name: e.name, count: e.count, from: e.from, zone: e.action === 'commander' ? 'commander' : e.zone })) });
    }
    if (enabled && proposed.length) {
      turn.proposal = { swaps: proposed.map(raw => normalizeSwap(raw).swap) };
      turn.swaps = [];
      for (const swap of turn.proposal.swaps) {
        const check = interview ? { ok: false, reasons: ['Interview answers don\'t change the deck.'] }
          : saved ? { ok: false, reasons: ['Switch to Draft to propose swaps.'] }
          : checkSwap(swap, { catalog, research: deck.research ?? [], memories: deckMemories, draft: deck.draft, apply: editDraft, board: deck.considering ?? [] });
        if (!check.ok) { turn.swaps.push({ status: 'refused', reasons: check.reasons }); continue; }
        const fromOf = new Map(check.admitted.map(item => [item.name.toLowerCase(), item]));
        const entry = fileSwap(deck, { ...swap, in: swap.in.map(item => ({ ...item, ...(fromOf.get(item.name.toLowerCase())?.research_catalog_revision && {
          research_catalog_revision: fromOf.get(item.name.toLowerCase()).research_catalog_revision }) })) },
          { by: 'steve', turn: turnId, at, generation: deck.generation, catalog_revision: catalogRevision(catalog), workshop: WORKSHOP_VERSION, preview: check.changes });
        turn.swaps.push({ status: 'filed', id: entry.id });
      }
      const filed = turn.swaps.filter(item => item.status === 'filed').map(item => item.id);
      turn.outcome = filed.length ? { status: 'filed', swaps: filed, reasons: turn.swaps.flatMap(item => item.reasons ?? []) }
        : { status: 'refused', reasons: turn.swaps.flatMap(item => item.reasons) };
    }
    // His reads of the experiments (Stage 6): beliefs stored on the swap they are about, never a verdict.
    const reads = enabled && !interview ? assessmentsFrom(answer) : [];
    const keepReads = target => {
      const noted = [];
      for (const item of reads) {
        const entry = target.considering?.find(swap => swap.id === item.swap && swap.status === 'accepted');
        if (!entry || !item.read) continue;
        entry.assessments = [...(entry.assessments ?? []), { read: item.read, why: item.why, turn: turnId, at, by: 'steve' }].slice(-5);
        noted.push(entry.id);
      }
      return noted;
    };
    const assessed = keepReads(deck);
    if (assessed.length) turn.assessed = assessed;
    // Playtests (Workshop 10): questions he proposes are filed for Brad (interview answers too: they change nothing),
    // and his reads of tracked ones are kept on them as beliefs.
    const proposedTests = enabled ? playtestsFrom(answer) : [];
    if (proposedTests.length) {
      const memoryIds = deckMemories.map(m => m.id).filter(Boolean);
      turn.playtests = proposedTests.map(raw => {
        const check = checkPlaytest(raw, { draft: deck.draft, memoryIds, board: deck.playtests ?? [] });
        if (!check.ok) return { status: 'refused', reasons: check.reasons };
        const counted = check.revises ? tests.list.find(item => item.id === check.revises)?.games ?? 0 : 0;
        const entry = filePlaytest(deck, check, { at, by: 'steve', turn: turnId, version: saved ? version : (deck.versions.at(-1)?.version ?? 'draft'), generation: deck.generation, gamesSoFar: counted });
        return { status: check.revises ? 'revised' : 'filed', id: entry.id };
      });
    }
    const testReads = enabled ? playtestReadsFrom(answer) : [];
    const keepTestReads = target => {
      for (const item of testReads) {
        const entry = target.playtests?.find(test => test.id === item.playtest);
        if (entry) entry.reads = [...(entry.reads ?? []), { read: item.read, why: item.why, turn: turnId, at, by: 'steve' }].slice(-5);
      }
    };
    keepTestReads(deck);
    deck.turns.push(turn);
    try {
      write(deck);
    } catch (error) {
      if (error.status !== 409) throw error;
      // Brad changed the deck while Steve was answering (2026-12-19). Brad's newer draft stands: Steve's reply and
      // research are kept, and an edit Steve proposed is refused rather than written over Brad's.
      const fresh = read(id);
      fresh.research = deck.research;
      fresh.researchNext = deck.researchNext;
      fresh.verified = deck.verified;
      // Swaps he filed this turn join the board as it is now (Brad may have decided others meanwhile); accepting
      // one checks it against the deck at that moment anyway.
      const mine = (deck.considering ?? []).filter(entry => entry.turn === turnId);
      if (mine.length) {
        fresh.considering = [...(fresh.considering ?? []), ...mine];
        fresh.consideringNext = Math.max(fresh.consideringNext ?? 0, deck.consideringNext ?? 0);
      }
      if (turn.outcome?.status === 'applied') {
        const reason = 'Brad changed the deck while you were answering, and his newer draft stands. Propose it again against the current list if you still want it.';
        turn.outcome = { status: 'refused', reasons: [reason] };
        turn.editError = reason;
        delete turn.changes;
        delete turn.admitted;
      }
      keepReads(fresh);
      // His playtests join the questions as they are now.
      const filedTests = (deck.playtests ?? []).filter(entry => entry.revisions.some(rev => rev.turn === turnId));
      if (filedTests.length) {
        fresh.playtests ??= [];
        for (const entry of filedTests) {
          const there = fresh.playtests.find(item => item.id === entry.id);
          if (there) there.revisions = [...there.revisions, ...entry.revisions.filter(rev => rev.turn === turnId)];
          else fresh.playtests.push(entry);
        }
        fresh.playtestNext = Math.max(fresh.playtestNext ?? 0, deck.playtestNext ?? 0);
      }
      keepTestReads(fresh);
      fresh.turns.push(turn);
      write(fresh);
    }
    return detail(id);
  }

  async function save(id, { generation } = {}) {
    const deck = current(id, generation);
    const { issues } = checkDraft(deck.draft, load());
    if (issues.length) throw new Error(issues[0]);
    const previous = deck.versions.at(-1);
    const fresh = deck.turns.slice(previous?.turnCount ?? 0);
    if (!fresh.length && JSON.stringify(previous?.draft) === JSON.stringify(deck.draft)) return detail(id);
    const next = (previous?.version ?? 0) + 1;
    // The swaps accepted since the last version are this version's hypotheses, for playtests to check (Stage 6).
    const swaps = (deck.considering ?? []).filter(entry => entry.status === 'accepted' && entry.version == null);
    for (const entry of swaps) entry.version = next;
    deck.versions.push({ version: next, draft: deck.draft, playbook: '',
      turnCount: deck.turns.length, sourceTurns: fresh.map(turn => turn.id), savedAt: new Date().toISOString(), ...(swaps.length && { swaps: swaps.map(entry => entry.id) }) });
    write(deck);
    return detail(id);
  }

  function resolve(reference) {
    const match = refPattern.exec(String(reference));
    if (!match) throw new Error('Choose a saved Workshop version.');
    const deck = read(match[1]);
    const isDraft = match[2] === 'draft';
    const saved = isDraft ? null : deck.versions.find(item => item.version === Number(match[2]));
    if (!isDraft && !saved) throw new Error('Saved version not found.');
    const activeDraft = isDraft ? deck.draft : saved.draft;
    const games = history(deck.id).slice(0, 4);
    const currentDeckCards = [activeDraft.commander, ...(activeDraft.cards || []).map(c => c.name)].filter(Boolean);
    return {
      id: deck.id,
      deckId: `workshop:${deck.id}`,
      name: activeDraft.name,
      version: isDraft ? 'draft' : saved.version,
      draft: activeDraft,
      currentDeckCards,
      memory: '',
      brewArchived: deck.brewArchived ?? {},
      gameRefs: games.map(game => game.id),
      // What the matchup reads its archetype and themes from (archetypes.mjs deckLabels, environment 24).
      ...(deck.source && { source: { kind: deck.source.kind ?? null, strategy: deck.source.strategy ?? null } }),
      ...(deck.labels && { labels: deck.labels }),
    };
  }

  function deckChoices(format = 'commander') {
    const cleanFormat = format === 'modern' ? 'modern' : 'commander';
    const catalog = load();
    const deckColorsFromCatalog = (cardsList, fallback = '') => {
      if (!catalog || !cardsList?.length) return fallback;
      return deckColors(cardsList, catalog) || fallback || 'C';
    };
    const summarize = (draft, fields) => {
      const coverName = cleanFormat === 'modern'
        ? (fields.cover || draft.cards?.[0]?.name)
        : draft.commander;
      const coverCard = cardByName(catalog, coverName);
      const colors = cleanFormat === 'modern'
        ? (fields.colors || deckColorsFromCatalog(draft.cards, ''))
        : (coverCard?.identity ?? fields.colors ?? '');
      return { ...fields, name: draft.name, format: cleanFormat, commander: draft.commander || '',
        art: coverCard?.art ?? null, colors };
    };
    const savedRows = store().prepare('SELECT data FROM workshop_decks ORDER BY updated DESC').all()
      .map(row => JSON.parse(row.data))
      .filter(deck => (deck.draft?.format === 'modern' ? 'modern' : 'commander') === cleanFormat);
    const byPath = new Map(savedRows.filter(deck => deck.source?.path).map(deck => [deck.source.path, deck]));
    const savedPaths = new Set(savedRows.filter(deck => deck.versions.length && deck.source?.path).map(deck => deck.source.path));
    const stockList = cleanFormat === 'modern' ? [] : commanderPrecons({ catalog, byName: cardByName });
    const stockPaths = new Set(stockList.map(deck => deck.path));
    const stock = stockList.flatMap(deck => {
      if (savedPaths.has(deck.path)) return [];
      const text = fs.readFileSync(deck.path, 'utf8');
      const raw = parseDeck(text);
      // A list that files its commander among 100 main cards is read as 99 and that commander (decks.mjs).
      const listed = cleanFormat === 'commander' ? stockCommanderList(raw, { name: deck.name, catalog, byName: cardByName }) : null;
      if (cleanFormat === 'commander' && !listed) return [];
      const parsed = listed ? { ...raw, main: listed.main } : raw;
      const leader = listed?.commander ?? '';
      if (cleanFormat === 'modern' && parsed.mainCount < 60) return [];
      const check = cleanFormat === 'modern' && catalog
        ? checkDraft({ format: 'modern', commander: '', cards: parsed.main }, catalog)
        : { issues: [] };
      const hash = createHash('sha256').update(text).digest('hex');
      const imported = byPath.get(deck.path);
      const displayName = cleanFormat === 'modern' ? (cleanDeckDisplayName(deck.name) || deck.name) : deck.name;
      const subtitle = cleanFormat === 'modern' ? deckSignatureCards(parsed, 3).join(' · ') : '';
      const resolvedColors = cleanFormat === 'modern' ? deckColorsFromCatalog(parsed.main, deck.colors) : deck.colors;
      return [{ ...summarize({ name: displayName, commander: leader, cards: parsed.main }, {
        ref: 'precon:' + hash, source: 'stock', colors: resolvedColors, cover: deck.cover, ...archetypeChips({ name: displayName }),
        ...(subtitle && { subtitle }),
        legal: check.issues.length === 0,
        ...(check.issues.length && { issues: check.issues }),
        ...(imported && { id: imported.id, deckId: `workshop:${imported.id}` }),
      }), path: deck.path }];
    });
    const saved = savedRows.flatMap(({ id, draft, versions, source, labels }) => {
      const seededMeta = {
        ...(source?.kind === 'metagame_seed'
          ? { seeded: true, strategy: source.strategy || null, provenance: { pilot: source.pilot, event: source.event, date: source.date, placement: source.placement, source_url: source.source_url } }
          : {}),
        ...archetypeChips({ name: draft.name, source, labels }),
      };
      if (versions.length) {
        return versions.toReversed().map(({ version, draft: verDraft }) => {
          const cover = cleanFormat === 'modern' ? (deckSignatureCards({ main: verDraft.cards }, 1)[0] || verDraft.cards?.[0]?.name) : undefined;
          const subtitle = cleanFormat === 'modern' ? deckSignatureCards({ main: verDraft.cards }, 3).join(' · ') : '';
          return summarize(verDraft, {
            ref: workshopRef(id, version), source: 'workshop', id, deckId: `workshop:${id}`, version, legal: true,
            ...(cover && { cover }), ...(subtitle && { subtitle }), ...seededMeta,
          });
        });
      }
      if (source?.path && stockPaths.has(source.path)) return [];
      if (checkDraft(draft, catalog).issues.length) return [];
      const cover = cleanFormat === 'modern' ? (deckSignatureCards({ main: draft.cards }, 1)[0] || draft.cards?.[0]?.name) : undefined;
      const subtitle = cleanFormat === 'modern' ? deckSignatureCards({ main: draft.cards }, 3).join(' · ') : '';
      return [summarize(draft, {
        ref: workshopRef(id, 'draft'), source: 'workshop', id, deckId: `workshop:${id}`, version: 'draft', legal: true,
        ...(cover && { cover }), ...(subtitle && { subtitle }), ...seededMeta,
      })];
    });
    return sortDecksByColor([...stock, ...saved]);
  }

  function resolveDeck(reference, choices, format = 'commander') {
    const cleanFormat = format === 'modern' ? 'modern' : 'commander';
    if (refPattern.test(String(reference))) {
      const resolved = resolve(reference);
      return { ...resolved, format: resolved.draft?.format === 'modern' ? 'modern' : 'commander' };
    }
    const stock = choices.find(choice => choice.source === 'stock' && choice.ref === reference);
    if (!stock) throw new Error(`Choose an available ${cleanFormat === 'modern' ? 'Modern' : 'Commander'} deck or a saved Workshop version.`);
    const stockText = fs.readFileSync(stock.path, 'utf8');
    const hash = createHash('sha256').update(stockText).digest('hex');
    if ('precon:' + hash !== reference) throw new Error('The stock list changed. Refresh Setup and choose it again.');
    const raw = parseDeck(stockText);
    const listed = cleanFormat === 'commander' ? stockCommanderList(raw, { name: path.basename(stock.path, '.dck'), catalog: load(), byName: cardByName }) : null;
    const parsed = listed ? { ...raw, main: listed.main } : raw;
    const currentDeckCards = [stock.commander, ...parsed.main.map(c => c.name)].filter(Boolean);
    const imported = store().prepare('SELECT data FROM workshop_decks ORDER BY updated DESC').all()
      .map(row => JSON.parse(row.data)).find(deck => deck.source?.path === stock.path);
    const id = imported ? imported.id : 'precon-' + hash;
    const deckId = imported
      ? `workshop:${imported.id}`
      : `stock:${stock.name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`;
    return { id, deckId, format: cleanFormat, version: 'stock', name: stock.name,
      draft: { name: stock.name, format: cleanFormat, commander: stock.commander || '', cards: parsed.main },
      // XMage reads the commander from SB:, so a list that filed it in the main deck goes to the table moved there.
      currentDeckCards, stockText: listed?.moved ? stockDeckText(stockText, listed.commander) : stockText, memory: '', gameRefs: [] };
  }

  const commanderChoices = () => deckChoices('commander');
  const resolveCommander = (reference, choices) => resolveDeck(reference, choices, 'commander');

  /** The starter interview's messages for this deck's draft, with three hands dealt from it now. */
  function interview(id) {
    return interviewMessages(read(id).draft, load());
  }

  /** Start fresh: clear the Brew conversation. Turns already extracted stay in Deck Memory's records. */
  function clearBrew(id, { generation } = {}) {
    const deck = current(id, generation);
    deck.turns = [];
    deck.brewArchived = {};
    write(deck);
    return detail(id);
  }

  function archiveBrew(id, { branch = 'main' } = {}) {
    const deck = read(id);
    const cleanBranch = String(branch || 'main');
    if (!Array.isArray(deck.turns) || !deck.turns.length) {
      throw new Error('No Brew conversation turns to extract.');
    }
    const start = Number(deck.brewArchived?.[cleanBranch] ?? 0);
    const freshTurns = deck.turns.slice(start);
    if (!freshTurns.length) {
      return { exchangeId: null, upToDate: true, replayed: true };
    }
    const result = fileWorkshopBrewExchange({
      deckId: `workshop:${deck.id}`,
      deckName: deck.draft.name,
      branch: cleanBranch,
      deckVersion: deck.versions.at(-1)?.version ?? null,
      turns: freshTurns,
      db: store(),
    });
    deck.brewArchived = { ...(deck.brewArchived || {}), [cleanBranch]: deck.turns.length };
    write(deck);
    return result;
  }

  function openStock(reference, { format = 'commander' } = {}) {
    const cleanFormat = format === 'modern' ? 'modern' : 'commander';
    const source = deckChoices(cleanFormat).find(choice => choice.ref === reference && choice.source === 'stock');
    if (!source) throw new Error('This stock deck is no longer in the picker.');
    const imported = store().prepare('SELECT data FROM workshop_decks ORDER BY updated DESC').all()
      .map(row => JSON.parse(row.data)).find(deck => deck.source?.path === source.path);
    return imported ? detail(imported.id) : importDeck(source.path, undefined, { format: cleanFormat });
  }

  return { create, list, detail, change, decide, evaluate, playtest, linkBelief, judge, search, pool, research, chat, save, resolve, history, importSources, importOptions, importDeck, analysis,
    deckChoices, resolveDeck, commanderChoices, resolveCommander, openStock, archiveBrew, interview, clearBrew };
}

let printingCache;
function xmagePrintings() {
  const folder = path.join(LAUNCHERS_DIR(), 'mage-bench', 'Mage.Sets', 'src', 'mage', 'sets');
  if (printingCache?.folder === folder) return printingCache.cards;
  const cards = new Map();
  for (const file of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith('.java')) continue;
    const source = fs.readFileSync(path.join(folder, file.name), 'utf8');
    const set = /super\(\s*"[^"]+"\s*,\s*"([a-z0-9]+)"/iu.exec(source)?.[1];
    if (!set) continue;
    for (const [, name, number] of source.matchAll(/SetCardInfo\("([^"]+)"\s*,\s*"?([0-9][0-9a-z]*)"?\s*,/giu)) {
      const key = name.toLowerCase();
      if (!cards.has(key)) cards.set(key, { set, number, name });
    }
  }
  printingCache = { folder, cards };
  return cards;
}

/** The .dck text the table is given for a list; a game's list_sha256 is this text's hash. */
export function deckFileText(saved, printings = null) {
  const line = ({ name, count }) => {
    printings ??= xmagePrintings();
    const printing = printings.get(name.toLowerCase()) || printings.get(name.split(' // ')[0].toLowerCase());
    if (!printing) throw new Error('No XMage printing found for ' + name + '.');
    return count + ' [' + printing.set + ':' + printing.number + '] ' + printing.name;
  };
  const lines = ['NAME:' + saved.name, ...saved.draft.cards.map(line)];
  if (saved.draft?.commander) lines.push('SB: ' + line({ name: saved.draft.commander, count: 1 }));
  for (const sb of saved.draft?.sideboard ?? []) lines.push('SB: ' + line(sb));
  lines.push('');
  return saved.stockText ?? lines.join('\n');
}

export function workshopDeckFile(saved, dir, printings = null) {
  const file = path.resolve(dir, saved.id + '-v' + saved.version + '.dck');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = deckFileText(saved, printings);
  try { fs.writeFileSync(file, text, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST' || fs.readFileSync(file, 'utf8') !== text) throw error;
  }
  return file;
}
