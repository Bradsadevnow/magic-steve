/**
 * What XMage's bridge answered for Steve (environment 51, 2026-12-19).
 *
 * The bridge used to answer every prompt after the 25th of a turn with its default. In game 2026-12-19_23-42-03 that
 * declared no attackers on two of Steve's Eldrazi turns, and his record showed nothing: the answers never passed
 * through his decision loop. The bridge's loop guard (docs/patches/mage-bench-loop-guard.patch) now answers only a
 * prompt that keeps returning with nothing changed, and reports every answer it gives (and the mana cancels and forced
 * declines it already gave) as an intervention record: id, prompt, reason code, trigger fingerprint and evidence, the
 * response it sent, and the outcome it observed. The records ride on the next bridge result and are also written to
 * the bridge log as they happen, so a game that ends right after one still has it.
 *
 * Here they are kept apart from Steve's decisions: the game folder's bridge-interventions.json holds them (the latest
 * copy per id), his next prompt says what the bridge did instead of him, and that decision row lists them under
 * `bridge_acted`. They are the environment changing around him, never his choices, and never scored as his.
 */
import fs from 'node:fs';

export const INTERVENTIONS_FILE = 'bridge-interventions.json';

/** Reason codes in plain words, for Steve's prompt and the cockpit. */
export const REASONS = {
  loop_repeat: 'the same prompt kept coming back with nothing changed',
  loop_cycle: 'the same few prompts kept cycling with nothing changed',
  loop_unresolved: 'the loop went on after the bridge answered for you, so it stopped and reported the game stalled',
  optional_target_no_legal_target: 'the optional target had no legal choice',
  mana_plan_unusable: 'the mana plan was incorrect or incomplete',
  mana_pool_no_progress: 'paying from the mana pool made no progress',
  mana_no_source: 'no mana source could pay the rest',
};

export const OUTCOMES = {
  pending: 'not seen yet',
  advanced: 'the game moved on',
  no_progress: 'the same prompts came back',
  stalled: 'the game was reported stalled',
  game_over: 'the game ended',
};

const plainStep = step => String(step ?? '').replace(/\|.*$/u, '').toLowerCase().replace(/_/gu, ' ').trim();

/** One record as a line: where, what the bridge sent, why, and what followed. */
export function interventionLine(rec) {
  const where = [rec.turn != null && rec.turn >= 0 ? `turn ${rec.turn}` : '', plainStep(rec.step)].filter(Boolean).join(', ');
  const asked = rec.message ? `"${String(rec.message).replace(/<[^>]*>/gu, '').trim()}"` : (rec.prompt ?? 'a prompt');
  const why = REASONS[rec.reason_code] ?? rec.reason_code ?? 'no reason given';
  const outcome = OUTCOMES[rec.outcome] ?? rec.outcome;
  const sent = rec.response_sent ?? 'answered';
  const reason = String(sent).includes(why) ? '' : `, because ${why}`;   // the cancel already says why
  return `${where ? `${where}: ` : ''}at ${asked} the bridge ${sent}${reason}${outcome ? ` (then ${outcome})` : ''}.`;
}

/** The prompt section: these were done to him, not by him. */
export function interventionNote(records) {
  if (!records?.length) return '';
  return ['=== THE BRIDGE ACTED FOR YOU ===',
    'XMage\'s bridge answered these without asking you. They were not your choices; read them as changes to your game:',
    ...records.map(r => `- ${interventionLine(r)}`)].join('\n');
}

/**
 * The game's intervention log. `take(result)` reads any bridge result; `mergeLog(records)` adds what only reached the
 * bridge log. The latest copy per id wins, so a record delivered twice, or again with its outcome, is kept once.
 */
export function createInterventions({ write = () => {}, log = () => {} } = {}) {
  const byId = new Map();
  const diagnostics = [];
  const told = new Set();
  let stalled = false;

  const persist = () => {
    try { write({ interventions: [...byId.values()], diagnostics, stalled }); } catch (error) { log(`Bridge interventions not saved: ${error.message}`); }
  };

  function upsert(rec, source) {
    if (!rec || typeof rec !== 'object' || !rec.id) return false;
    const prev = byId.get(rec.id);
    // The bridge's own copy is authoritative; a later copy carries the later outcome.
    const merged = { ...prev, ...rec, actor: 'bridge', sources: [...new Set([...(prev?.sources ?? []), source])] };
    if (prev && JSON.stringify(prev) === JSON.stringify(merged)) return false;
    if (prev && prev.outcome && prev.outcome !== 'pending' && rec.outcome === 'pending') merged.outcome = prev.outcome;
    byId.set(rec.id, merged);
    if (rec.reason_code === 'loop_unresolved' || rec.outcome === 'stalled') stalled = true;
    log(`bridge intervention ${rec.id}: ${interventionLine(merged)}`);
    return true;
  }

  function take(result) {
    if (!result || typeof result !== 'object') return result;
    let changed = false;
    for (const rec of Array.isArray(result.bridge_interventions) ? result.bridge_interventions : []) changed = upsert(rec, 'result') || changed;
    for (const d of Array.isArray(result.bridge_diagnostics) ? result.bridge_diagnostics : []) {
      diagnostics.push({ ...d, actor: 'bridge' });
      changed = true;
    }
    if (result.bridge_stalled === true && !stalled) { stalled = true; changed = true; }
    if (changed) persist();
    return result;
  }

  function mergeLog(records = []) {
    let changed = false;
    for (const rec of records) changed = upsert(rec, 'bridge_log') || changed;
    if (changed) persist();
  }

  /** Records Steve hasn't been told about yet; marks them told. */
  function untold() {
    const out = [...byId.values()].filter(r => !told.has(r.id));
    for (const r of out) told.add(r.id);
    return out;
  }

  return {
    take,
    mergeLog,
    untold,
    get stalled() { return stalled; },
    list: () => [...byId.values()],
    diagnostics: () => [...diagnostics],
  };
}

/** The bridge, with every result read for interventions. */
export function withInterventions(bridge, interventions) {
  const call = async (name, args, opts) => interventions.take(await bridge.call(name, args, opts));
  return {
    ...bridge,
    call,
    ...(bridge.readObservation && { readObservation: async (...a) => interventions.take(await bridge.readObservation(...a)) }),
    ...(bridge.readChoice && { readChoice: async () => interventions.take(await bridge.readChoice()) }),
  };
}

/** BRIDGE_INTERVENTION lines of the bridge log after `since` (ms), parsed. */
export function interventionsFromLogLines(lines, since) {
  const out = [];
  for (const line of lines) {
    if (line?.method !== 'BRIDGE_INTERVENTION') continue;
    const at = Date.parse(line.ts);
    if (!Number.isFinite(at) || at < since) continue;
    try {
      const rec = typeof line.data === 'string' ? JSON.parse(line.data) : line.data;
      if (rec?.id) out.push(rec);
    } catch { /* a torn line at the end of the file */ }
  }
  return out;
}

/** Reads the game folder's records back (for the cockpit and summaries). */
export function readInterventions(folder) {
  try {
    return JSON.parse(fs.readFileSync(`${folder}/${INTERVENTIONS_FILE}`, 'utf8'));
  } catch {
    return null;
  }
}
