// Playtest questions (Workshop 10, 2026-12-20): a deck's open questions, answered by counting in its game records.
// A question is data on the deck: what it asks, the cards it is about, the probes that measure it, and what result
// would support or weaken it. Steve proposes them in Brew (the "assumptions to test" of a pilot's guide); Brad tracks
// or dismisses them. Nothing here changes the deck.
//
// Versioned (Brad, 2026-12-20): every question keeps its revisions. The first is the original and is never edited: it
// records the deck version and generation it was asked on, the memories it cites, and its criteria. A revision is a
// new entry that says how many games had been counted when it was made, so the goalposts can't move unseen.
// Games count for a question only when the list they played is known and held all its cards; the rest are reported.
import { DEFAULT_PROBES, key, measure, PROBES, phrase, summarize } from './probes.mjs';

export const MAX_CARDS = 6;
export const MAX_PROBES = 6;
export const MIN_GAMES = 5;
export const PLAYTEST_READS = ['supported', 'weakened', 'inconclusive'];
const text = (value, max) => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);

/** The probes as Steve sees them: id, whether it takes a card, what it measures. */
export function probeMenu() {
  return Object.entries(PROBES).map(([id, probe]) => `${id}${probe.card ? '(card)' : ''}: ${probe.about}`);
}

function deckNames(draft) {
  const names = new Map();
  if (draft?.commander) names.set(key(draft.commander), draft.commander);
  for (const card of draft?.cards ?? []) if (card.zone !== 'side') names.set(key(card.name), card.name);
  return names;
}

/** A proposed question, checked: its cards are in the deck, its probes exist, and it says what would decide it. */
export function checkPlaytest(raw, { draft, memoryIds = [], board = [] } = {}) {
  const reasons = [];
  const names = deckNames(draft);
  const question = text(raw?.question, 300);
  const supports = text(raw?.supports_if ?? raw?.supportsIf, 300);
  const weakens = text(raw?.weakens_if ?? raw?.weakensIf, 300);
  if (!question) reasons.push('A playtest needs a question.');
  if (!supports || !weakens) reasons.push('A playtest needs supports_if and weakens_if: what result would support it, and what would weaken it.');
  const cards = [];
  for (const name of (Array.isArray(raw?.cards) ? raw.cards : []).slice(0, MAX_CARDS)) {
    const found = names.get(key(name));
    if (!found) reasons.push(`${text(name, 80)} is not in this deck.`);
    else if (!cards.includes(found)) cards.push(found);
  }
  const probes = [];
  for (const item of (Array.isArray(raw?.probes) ? raw.probes : []).slice(0, MAX_PROBES)) {
    const id = text(typeof item === 'string' ? item : item?.probe, 40);
    const def = PROBES[id];
    if (!def) { reasons.push(`There is no probe called "${id}". Use one of: ${Object.keys(PROBES).join(', ')}.`); continue; }
    if (!def.card) { probes.push({ probe: id }); continue; }
    const card = names.get(key(item?.card));
    if (!card) { reasons.push(`The ${id} probe needs a card from this deck${item?.card ? `; ${text(item.card, 80)} is not in it` : ''}.`); continue; }
    if (!cards.includes(card) && cards.length < MAX_CARDS) cards.push(card);
    probes.push({ probe: id, card });
  }
  // A question no probe fits is judgment: it gets the decisions where its cards were involved.
  if (!probes.length) for (const card of cards.slice(0, 3)) probes.push({ probe: 'decisions_with', card });
  if (!probes.length) reasons.push('A playtest needs cards or probes to measure it.');
  const memories = (Array.isArray(raw?.memories) ? raw.memories : []).map(id => text(id, 20)).filter(id => memoryIds.includes(id));
  const revises = raw?.revises ? text(raw.revises, 10) : null;
  if (revises && !board.some(entry => entry.id === revises)) reasons.push(`There is no playtest ${revises} to revise.`);
  if (!revises && board.some(entry => entry.status !== 'dismissed' && key(current(entry).question) === key(question))) reasons.push('That question is already on the deck.');
  return { ok: !reasons.length, reasons, question: { question, cards, probes, supports_if: supports, weakens_if: weakens, memories }, revises };
}

export const current = entry => entry.revisions.at(-1);
export const original = entry => entry.revisions[0];

/** Files a new question (status proposed) or a revision of one; returns the entry. */
export function filePlaytest(deck, checked, meta) {
  deck.playtests ??= [];
  const revision = { ...checked.question, at: meta.at, by: meta.by, ...(meta.turn && { turn: meta.turn }),
    asked_on: { version: meta.version ?? 'draft', generation: meta.generation ?? null }, games_so_far: meta.gamesSoFar ?? 0 };
  if (checked.revises) {
    const entry = deck.playtests.find(item => item.id === checked.revises);
    revision.revision = entry.revisions.length + 1;
    entry.revisions.push(revision);
    return entry;
  }
  deck.playtestNext = (deck.playtestNext ?? 0) + 1;
  const entry = { id: `p${deck.playtestNext}`, status: 'proposed', revisions: [{ ...revision, revision: 1 }] };
  deck.playtests.push(entry);
  return entry;
}

/** Brad's call on a question: track it, dismiss it, or reopen a dismissed one. */
export function decidePlaytest(entry, decision, note, at) {
  const status = { track: 'tracking', dismiss: 'dismissed', reopen: 'proposed' }[decision];
  if (!status) throw new Error('Track, dismiss or reopen.');
  Object.assign(entry, { status, decidedAt: at, ...(text(note, 300) ? { note: text(note, 300) } : {}) });
  return entry;
}

/** Which cards a game's list held: a Set of keys, or null when the record doesn't say. */
function heldBy(list) {
  if (!list) return null;
  return new Set([list.commander, ...(list.cards ?? []).map(card => card.name)].filter(Boolean).map(key));
}

/**
 * Every question's results. games: the deck's games, newest first, each with folder, finishedAt and list (the list it
 * played, or null when unknown). ctx: { read(folder), mv(name), commander }.
 */
export function playtestResults(deck, games, ctx) {
  const names = deckNames(deck.draft);
  const loaded = games.map(game => ({ ...game, record: ctx.read(game.folder), held: heldBy(game.list) })).filter(game => game.record?.events);
  return (deck.playtests ?? []).map(entry => {
    const now = current(entry);
    const first = original(entry);
    const missing = now.cards.filter(card => !names.has(key(card)));
    const counted = [];
    let unknown = 0;
    let without = 0;
    for (const game of loaded) {
      if (!game.held) { unknown++; continue; }
      if (now.cards.some(card => !game.held.has(key(card)))) { without++; continue; }
      counted.push(game);
    }
    const before = counted.filter(game => String(game.finishedAt ?? game.id) < first.at).length;
    const probes = now.probes.map(({ probe, card }) => ({
      probe, card: card ?? null, label: PROBES[probe]?.label ?? probe,
      summary: summarize(counted.map(game => ({ game: game.id, values: measure(game.record, probe, card, ctx) })).filter(row => row.values)),
    }));
    const status = entry.status === 'tracking' && missing.length ? 'paused' : entry.status;
    return {
      id: entry.id, status, ...(entry.note && { note: entry.note }), ...(missing.length && { paused: `${missing.join(', ')} left the deck, so new games can't answer it.` }),
      question: now.question, cards: now.cards, supports_if: now.supports_if, weakens_if: now.weakens_if, memories: now.memories,
      asked: { at: first.at, by: first.by, on: first.asked_on }, revisions: entry.revisions,
      revised: entry.revisions.length > 1 ? { times: entry.revisions.length - 1, after_games: now.games_so_far, original: { question: first.question, supports_if: first.supports_if, weakens_if: first.weakens_if } } : null,
      games: counted.length, before, unknown, without, enough: counted.length >= MIN_GAMES,
      gameIds: counted.map(game => game.id), probes, reads: entry.reads ?? [],
      opponents: Object.fromEntries([...counted.reduce((m, g) => m.set(g.opponent ?? 'unknown', (m.get(g.opponent ?? 'unknown') ?? 0) + 1), new Map())]),
      lists: [...new Set(counted.map(g => g.list_sha256 ?? (Number.isInteger(g.version) ? `v${g.version}` : 'draft')))].length,
      verdicts: entry.verdicts ?? [],
      ...(entry.verdicts?.length && { verdict: { ...entry.verdicts.at(-1), stale: entry.verdicts.at(-1).revision !== (now.revision ?? entry.revisions.length) || entry.verdicts.at(-1).conditions.games !== counted.length } }),
    };
  });
}

/** The probes every deck gets, over every game with events (no list needed: they don't depend on its cards). */
export function everyGame(games, ctx) {
  const loaded = games.map(game => ({ id: game.id, record: ctx.read(game.folder) })).filter(game => game.record?.events);
  return { games: loaded.length, enough: loaded.length >= MIN_GAMES,
    probes: DEFAULT_PROBES.map(probe => ({ probe, label: PROBES[probe].label,
      summary: summarize(loaded.map(game => ({ game: game.id, values: measure(game.record, probe, null, ctx) }))) })) };
}

/** One line per question for Steve: the question, its criteria (and the original if revised), then the counts. */
export function playtestLines(results, every = null, shown = 8) {
  const lines = results.filter(r => r.status !== 'dismissed').slice(-shown).map(r => {
    const counts = r.probes.map(p => `${p.card ? `${p.card} · ` : ''}${p.label}: ${Object.entries(p.summary).map(([field, s]) => phrase(field, s)).join('; ') || 'no data'}`).join(' | ');
    const scope = `${r.games} game${r.games === 1 ? '' : 's'}${r.enough ? '' : ', too few to tell'}${r.before ? ` (${r.before} played before it was asked)` : ''}${r.unknown ? `; ${r.unknown} with an unknown list not counted` : ''}`;
    const orig = r.revised ? ` | ORIGINAL (revised after ${r.revised.after_games} games): supports if ${r.revised.original.supports_if}; weakens if ${r.revised.original.weakens_if}` : '';
    const read = r.reads.at(-1) ? ` | your last read: ${r.reads.at(-1).read}` : '';
    const verdict = r.verdict ? ` | Brad's verdict: ${r.verdict.verdict} on revision ${r.verdict.revision}, after ${r.verdict.conditions.games} games (holds under those conditions${r.verdict.stale ? '; more games or a revision since' : ''})` : '';
    return `${r.id} [${r.status}] ${r.question} | supports if ${r.supports_if}; weakens if ${r.weakens_if}${orig} | ${scope} | ${counts}${read}${verdict}`;
  });
  if (every?.games) lines.unshift(`every game (${every.games}${every.enough ? '' : ', too few to tell'}): ${every.probes.map(p => `${p.label}: ${Object.entries(p.summary).map(([field, s]) => phrase(field, s)).join('; ')}`).join(' | ')}`);
  return lines;
}

/** Questions Steve proposed in a Brew answer. */
export function playtestsFrom(answer) {
  return (Array.isArray(answer?.playtests) ? answer.playtests : []).filter(item => item && typeof item === 'object').slice(0, 12);
}

/** His reads of tracked questions: beliefs kept on the question, never a verdict. */
export function playtestReadsFrom(answer) {
  return (Array.isArray(answer?.playtestReads) ? answer.playtestReads : []).slice(0, 10).map(item => ({
    playtest: text(item?.playtest, 10),
    read: PLAYTEST_READS.includes(String(item?.read ?? '').toLowerCase()) ? String(item.read).toLowerCase() : null,
    why: text(item?.why, 600),
  })).filter(item => /^p\d+$/u.test(item.playtest) && item.read);
}

export const PLAYTEST_PROMPT = [
  'playtests lists the deck\'s open questions and what its game records show for each. "every game" lists what every game measures. Each count names its evidence when it is not a recorded event: [estimate] is worked out from the record (mana counts lands and permanents whose text says "Add"), [last recorded snapshot] is read from a board snapshot, [the record can\'t tell] is unknown. Never state an estimate or a snapshot as a recorded fact, and quote counts as they are: a few games are too few to tell.',
  'Judge a card by its opportunities, not its raw casts: how often it was drawn, how often it was affordable [estimate], and what was cast instead on the turns it waited.',
  'When you list assumptions to test, or Brad asks what to track, propose them as playtests: {"reply":"…","playtests":[{"question":"Does Darksteel Monolith arrive early enough to matter?","cards":["Darksteel Monolith"],"probes":[{"probe":"opportunity","card":"Darksteel Monolith"},{"probe":"card_timeline","card":"Darksteel Monolith"}],"supports_if":"cast by his turn 6 in most games it is drawn","weakens_if":"it waits in hand on affordable turns, or arrives after turn 8","memories":["m12"]}]}. Cards must be in the deck. memories cites deckMemories ids the question comes from. A question no probe fits gets the decisions to read.',
  'To change a question, propose it again with "revises":"p1". The original stays on record and Brad sees both, with how many games had been counted: never change the criteria to fit the results so far.',
  'When you read the counts of a tracked question, add "playtestReads":[{"playtest":"p1","read":"supported|weakened|inconclusive","why":"what in the counts says so"}]. Your read is your belief; it changes nothing.',
];

// ── Hypotheses (Workshop 11, 2026-12-20) ─────────────────────────────────────────────────────────────────────────
// A playtest is a hypothesis with an id from the moment it is filed. Its beliefs live in Deck Memory, linked by that id
// (carried in the memory's catalog check, which proposals, facts and deck-memory revisions all keep). The roles are
// Brad's: Steve formulates and interprets, the runtime collects evidence, Brad alone changes a belief's validation
// status. A link is never made from card names alone: one card can carry several distinct hypotheses.
export const VERDICTS = { supported: '✓ Supported', refuted: '✗ Refuted', testing: '⏳ Keep testing' };
export const VERDICT_STATUS = { supported: 'supported_in_play', refuted: 'refuted_in_play', testing: 'untested_hypothesis' };

/** The hypotheses filed in the given Brew turns (matched by the turn's timestamp), at the revision filed there. */
export function hypothesesFiled(deck, timestamps) {
  const at = new Set(timestamps.filter(Boolean));
  const found = [];
  for (const entry of deck?.playtests ?? []) {
    const rev = [...entry.revisions].reverse().find(r => at.has(r.at));
    if (rev) found.push({ id: entry.id, revision: rev.revision, question: rev.question, cards: rev.cards, at: rev.at });
  }
  return found;
}

/**
 * Checks the hypothesis each extracted belief claims. A link holds only when the id was filed in a turn the belief
 * quotes, the belief names one of its cards (when it has any), and no other belief claims the same id. Anything less
 * is left unlinked, with a note for review. Returns the proposals with hypothesis: { id, revision } or without it.
 */
export function linkHypotheses(proposals, filed, deckId, notes = []) {
  const byId = new Map(filed.map(h => [h.id, h]));
  const claims = new Map();
  for (const item of proposals) {
    const id = typeof item.hypothesis === 'string' ? item.hypothesis.trim() : null;
    if (id) claims.set(id, [...(claims.get(id) ?? []), item]);
  }
  return proposals.map(item => {
    const { hypothesis: claimed, ...rest } = item;
    const id = typeof claimed === 'string' ? claimed.trim() : null;
    if (!id) return rest;
    const h = byId.get(id);
    const quotedAt = new Set((item.evidence ?? []).map(e => e.turn?.timestamp));
    const names = new Set((item.cardNames ?? []).map(key));
    const why = !h ? `${id} was not filed in this conversation`
      : !quotedAt.has(h.at) ? `it quotes no turn where ${id} was filed`
        : h.cards.length && !h.cards.some(card => names.has(key(card))) ? `it names none of ${id}'s cards`
          : claims.get(id).length > 1 ? `${claims.get(id).length} beliefs claimed ${id}` : null;
    if (why) {
      notes.push({ fact: String(item.fact ?? '').slice(0, 200), why: `Left unlinked from ${id} for review: ${why}.` });
      return { ...rest, hypothesisNote: `Steve tied this to ${id}, but ${why}; link it by hand if it belongs.` };
    }
    return { ...rest, hypothesis: { deck: deckId, id, revision: h.revision } };
  });
}

/** The hypothesis link, folded into a proposal's catalog check (created for a belief that names no catalog card). */
export function withHypothesisCheck(item) {
  if (!item.hypothesis && !item.hypothesisNote) return item;
  const { hypothesis, hypothesisNote, ...rest } = item;
  const check = rest.catalogCheck ?? { claim: 'strategic', status: 'hypothesis', note: 'A strategic judgment, kept as Steve’s hypothesis; nothing in it is checked against the cards.' };
  return { ...rest, catalogCheck: { ...check, ...(hypothesis && { hypothesis }), ...(hypothesisNote && { hypothesisNote }) } };
}

/**
 * Brad's verdict on a hypothesis, recorded with the revision it judges and the evidence as it stood: the games
 * counted, the conditions they were played under, and the counts. Supported means supported under those conditions.
 */
export function recordVerdict(entry, result, { verdict, note = '', at }) {
  if (!Object.hasOwn(VERDICTS, verdict)) throw new Error('Supported, refuted or keep testing.');
  const record = {
    verdict, label: VERDICTS[verdict], at, by: 'brad', revision: current(entry).revision ?? entry.revisions.length,
    ...(text(note, 300) && { note: text(note, 300) }),
    conditions: { games: result.games, gameIds: result.gameIds, opponents: result.opponents, lists: result.lists, before: result.before },
    evidence: result.probes.map(p => `${p.card ? `${p.card} · ` : ''}${p.label}: ${Object.entries(p.summary).map(([field, s]) => phrase(field, s)).join('; ')}`),
  };
  entry.verdicts = [...(entry.verdicts ?? []), record];
  return record;
}
