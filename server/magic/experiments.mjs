// Experiments (Workshop Stage 6, 2026-12-19): every accepted swap is a hypothesis, tested by the games played with it.
// Three things are kept apart, as Brad set them up:
//   evidence      - what the game records show (exposure and record), computed here, never written by a model;
//   interpretation - Steve's read of that evidence, stored as his belief ("assessments");
//   verdict       - Brad's call (keep, revert, keep testing), which alone can lead to a change (a linked revert swap).
// Exposure is a ladder (Brad, 2026-12-19): included, seen, opportunity, used, resolved, observed effect. The records
// reliably support included (the list played held it), seen (in Steve's hand or on his battlefield in a snapshot, or
// drawn) and used (cast, played or activated by Steve). The other three are reported as not measured. A card seen but
// never used is not a failed inclusion: it may have been held, unaffordable, or had no target.
import fs from 'node:fs';
import path from 'node:path';

export const MIN_GAMES = 5;
export const LADDER = [
  ['included', 'Included', 'the list played held it'],
  ['seen', 'Seen', 'in Steve\'s hand or on his battlefield, or drawn'],
  ['opportunity', 'Opportunity', null],
  ['used', 'Used', 'cast, played or activated by Steve'],
  ['resolved', 'Resolved', null],
  ['effect', 'Observed effect', null],
];
export const VERDICTS = { keep: '✓ Keep', revert: '✗ Revert', testing: '⏳ Keep testing' };
export const READS = ['supported', 'not supported', 'inconclusive'];

const key = name => String(name ?? '').split(' // ')[0].trim().toLowerCase();
const cache = new Map();

/** What one game's observations show Steve saw and used, by card. Cached per file and its size and time. */
export function gameExposure(folder) {
  const file = path.join(folder, 'observations.jsonl');
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  const id = `${file}|${stat.size}|${stat.mtimeMs}`;
  if (cache.has(id)) return cache.get(id);
  const seen = new Set();
  const used = new Set();
  let you = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let observation;
    try { observation = JSON.parse(line); } catch { continue; }
    const me = (Array.isArray(observation.board) ? observation.board : []).find(player => player?.is_you);
    if (me) {
      you ??= me.name;
      for (const card of [...(me.hand ?? []), ...(me.battlefield ?? [])]) if (card?.name) seen.add(key(card.name));
    }
    for (const event of observation.events ?? []) {
      if (!event?.card || (you && event.player !== you) || (!you && event.player !== 'Steve')) continue;
      if (event.type === 'DREW_CARD') seen.add(key(event.card));
      if (['SPELL_CAST', 'LAND_PLAYED', 'ACTIVATED_ABILITY'].includes(event.type)) { seen.add(key(event.card)); used.add(key(event.card)); }
    }
  }
  const result = { seen, used };
  cache.set(id, result);
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return result;
}

/**
 * Which saved version each game played. A game dealt from a saved version says so; a draft game counts only when its
 * list hash matches a saved version's file, so a game played mid-edit is never credited to a swap.
 */
export function creditGames(games, versions, listHash) {
  return games.map(game => {
    if (Number.isInteger(game.version)) return { ...game, credited: game.version, how: 'saved version' };
    if (game.list_sha256 && listHash) {
      const match = versions.find(v => listHash(v) === game.list_sha256);
      if (match) return { ...game, credited: match.version, how: 'draft with the same list' };
    }
    return { ...game, credited: null, how: game.version === 'stock' ? 'stock list' : 'unversioned draft' };
  });
}

/** A win rate's plain range (Wilson, about 90%), so three games read as three games. */
export function winRange(wins, games, z = 1.645) {
  if (!games) return null;
  const p = wins / games;
  const d = 1 + (z * z) / games;
  const centre = (p + (z * z) / (2 * games)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / games + (z * z) / (4 * games * games))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)].map(x => Math.round(x * 100) / 100);
}

function record(games) {
  const finished = games.filter(g => g.winner);
  const wins = finished.filter(g => g.winner === 'steve').length;
  const byOpponent = {};
  for (const g of finished) {
    const row = (byOpponent[g.opponent] ??= { wins: 0, losses: 0 });
    if (g.winner === 'steve') row.wins++; else row.losses++;
  }
  return { games: finished.length, wins, losses: finished.length - wins, range: winRange(wins, finished.length), byOpponent,
    enough: finished.length >= MIN_GAMES, note: finished.length >= MIN_GAMES ? '' : `${finished.length} game${finished.length === 1 ? '' : 's'}: too few to tell` };
}

// Opportunity (Workshop 10, 2026-12-20): with a probe reader, each card also says in how many games it was affordable
// (an estimate) and how many of its affordable turns it waited in hand, so a card cast rarely is judged by its chances.
function opportunityOf(item, games, probe) {
  if (!probe) return null;
  const rows = games.map(g => probe(g, item.name)).filter(Boolean);
  if (!rows.length) return null;
  // A card whose mana value the catalog doesn't know has no affordability, rather than "never affordable".
  const known = rows.every(r => r.affordable.v != null);
  return { games: rows.length, affordable: known ? rows.filter(r => r.affordable.v).length : null, cast: rows.filter(r => r.cast.v).length,
    waited: known ? rows.reduce((sum, r) => sum + (r.waited.v ?? 0), 0) : null, quality: 'estimated' };
}

function exposure(items, games, read, probe) {
  return items.filter(item => item.zone !== 'commander').map(item => {
    const rows = games.map(g => read(g)).filter(Boolean);
    const seen = rows.filter(r => r.seen.has(key(item.name))).length;
    const used = rows.filter(r => r.used.has(key(item.name))).length;
    const opportunity = opportunityOf(item, games, probe);
    return { name: item.name, zone: item.zone, included: games.length, read: rows.length, seen, used, ...(opportunity && { opportunity }),
      ...(seen > used && { heldNote: `seen in ${seen - used} game${seen - used === 1 ? '' : 's'} without being used: held, unaffordable or no target; the record can't tell which` }) };
  });
}

/** The experiment for one accepted swap: which versions test it, what the games show, and who has said what. */
export function experimentFor(entry, deck, games, read = g => (g.folder ? gameExposure(g.folder) : null), probe = null) {
  const revisedIn = (deck.considering ?? []).filter(other => other.revises === entry.id && other.status === 'accepted' && other.version != null)
    .map(other => other.version).sort((a, b) => a - b)[0] ?? Infinity;
  const testing = entry.version == null ? [] : deck.versions.map(v => v.version).filter(v => v >= entry.version && v < revisedIn);
  const baselineVersion = entry.version == null ? null : deck.versions.map(v => v.version).filter(v => v < entry.version).at(-1) ?? null;
  const tested = games.filter(g => testing.includes(g.credited));
  const baseline = baselineVersion == null ? [] : games.filter(g => g.credited === baselineVersion);
  const incoming = exposure(entry.in, tested, read, probe);
  const outgoing = exposure(entry.out, baseline, read, probe);
  const status = entry.version == null ? 'unsaved'
    : !tested.length ? 'waiting'
      : incoming.length && incoming.every(c => !c.seen) ? 'unexposed' : 'testing';
  const said = {
    unsaved: 'Accepted but not in a saved version yet. Save a version to start testing it.',
    waiting: `No games on v${testing.join(', v')} yet.`,
    unexposed: `Not tested yet: ${incoming.map(c => c.name).join(', ')} never showed up in ${tested.length} game${tested.length === 1 ? '' : 's'}.`,
    testing: '',
  }[status];
  return {
    id: entry.id, status, said, improvement: entry.improvement, versions: testing, baselineVersion,
    games: tested.map(g => ({ id: g.id, version: g.credited, how: g.how, opponent: g.opponent, winner: g.winner ?? null, recap: g.recap || '' })),
    record: record(tested), baseline: baselineVersion == null ? null : record(baseline),
    incoming, outgoing, assessments: entry.assessments ?? [], evaluation: entry.evaluation ?? null,
    ...(entry.revises && { revises: entry.revises }),
    revisedBy: (deck.considering ?? []).filter(other => other.revises === entry.id).map(other => ({ id: other.id, status: other.status })),
  };
}

export function experiments(deck, games, options = {}) {
  const credited = creditGames(games, deck.versions ?? [], options.listHash);
  return {
    list: (deck.considering ?? []).filter(entry => entry.status === 'accepted').map(entry => experimentFor(entry, deck, credited, options.read, options.probe)),
    unversioned: credited.filter(g => g.credited == null).length,
  };
}

const pct = x => `${Math.round(x * 100)}%`;

/** One line per experiment for Steve's prompt: the claim, then the evidence, then any verdict. Nothing interpreted. */
export function experimentLines(found, shown = 10) {
  return found.list.slice(-shown).map(x => {
    const r = x.record;
    const rec = r.games ? `${r.wins}-${r.losses} in ${r.games} games${r.range ? ` (range ${pct(r.range[0])}-${pct(r.range[1])})` : ''}${r.enough ? '' : ', too few to tell'}` : 'no games';
    const base = x.baseline?.games ? `; v${x.baselineVersion} before it: ${x.baseline.wins}-${x.baseline.losses}` : '';
    const cards = x.incoming.map(c => `${c.name} seen in ${c.seen}/${c.included}, used in ${c.used}/${c.included}${c.opportunity?.affordable != null ? `, affordable in ${c.opportunity.affordable}/${c.opportunity.games} and waited ${c.opportunity.waited} affordable turn${c.opportunity.waited === 1 ? '' : 's'} [estimate]` : ''}`).join('; ');
    const verdict = x.evaluation ? `; Brad's verdict: ${x.evaluation.verdict}${x.evaluation.note ? ` ("${x.evaluation.note}")` : ''}` : '';
    const mine = x.assessments.at(-1) ? `; your last read: ${x.assessments.at(-1).read}` : '';
    return `${x.id} [${x.status}] expected: ${x.improvement} | ${x.said || `${rec}${base}; ${cards || 'no incoming cards'}`}${verdict}${mine}`;
  });
}

/** Steve's reads of the experiments, kept as his beliefs on the swap they are about. */
export function assessmentsFrom(answer) {
  return (Array.isArray(answer?.assessments) ? answer.assessments : []).slice(0, 10).map(item => ({
    swap: String(item?.swap ?? '').trim(),
    read: READS.includes(String(item?.read ?? '').toLowerCase()) ? String(item.read).toLowerCase() : null,
    why: String(item?.why ?? '').trim().slice(0, 600),
  })).filter(item => /^c\d+$/u.test(item.swap));
}
