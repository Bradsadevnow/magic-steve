// The harness report (2026-12-23, Brad): what the recorded games say is wrong with the harness, ranked by mechanic,
// written for an engineer to pick up. Read-only: game folders are only read.
//
// Brad's rules for it:
// - Four buckets. Observation: Steve couldn't see or correctly interpret something. Execution: he intended a valid
//   action but couldn't perform it. Reasoning: he understood the table but chose poorly. Runtime: the machinery failed.
//   Each incident keeps its finer audit category (tools/harness-audit.mjs) beside the bucket.
// - Opportunities are not incidents. Every chance to act is counted with one status: used, suspected failure,
//   confirmed failure, strategic choice or unclassifiable. Leaving mana unused is a statistic, never a defect by itself.
// - Causal chains are deduplicated: one underlying problem is one incident, and its retries are its occurrences.
// - The symptom (what the record shows) is kept apart from the suspected cause (a reading, with its evidence).
// - Every recurring problem gets an engineering card: versions, frequency against opportunities, decision ids, prompt
//   lines and the true state, a replay command, and the previous environment's rate.
// Confirmed needs hard evidence (the game or bridge refused it) or Brad's review; a reading of Steve's "why" is only
// ever suspected.
import fs from 'node:fs';
import path from 'node:path';
import { auditGame } from './harness-audit.mjs';
import { cardByName, loadCatalog } from './catalog.mjs';

export const BUCKETS = ['observation', 'execution', 'reasoning', 'runtime'];
export const STATUSES = ['used', 'suspected', 'confirmed', 'strategic', 'unclassifiable'];
/** Fine audit categories → Brad's buckets. unknown stays visible as unbucketed; no_op is not a problem. */
export const BUCKET_OF = { observation: 'observation', expression: 'execution', validation: 'execution', execution: 'execution',
  reasoning: 'reasoning', continuity: 'reasoning', consequence: 'runtime' };
const RUNTIME_ENDS = ['stalled', 'bridge_errors', 'decision_cap', 'numeric_recovery_stopped', 'model_unreachable'];

// His stated reason, read for two things only. A claim of no mana is checked against what the game offered; a reason
// that names a plan (holding, waiting, no target) makes a pass a strategic choice. Anything else is unclassifiable.
export const NO_MANA = /\b(?:no|not enough|lack(?:s|ing)?|insufficient|without(?: the)?|don't have(?: the)?|do not have(?: the)?)\s+(?:\w+\s+){0,3}mana\b|\bcan(?:not|'t)\s+(?:afford|pay)\b|\b(?:only\s+)?(?:one|1|no|zero|0)\s+untapped\s+lands?\b|\bno\s+untapped\b|\bmana\s+(?:is\s+)?(?:all\s+)?(?:tapped|spent|used)\b/iu;
export const STRATEGIC = /\b(?:hold(?:ing)?|sav(?:e|ing)|keep(?:ing)?\s+(?:it|mana|up|open|back)|wait(?:ing)?|instant|flash|respond|response|their turn|end of (?:their )?turn|bluff|sandbag|polic(?:y|ies)|next turn|later|no (?:good |valid |legal )?targets?|nothing to (?:target|hit|remove)|no creatures? to)\b/iu;

const readJsonl = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean) : [];
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const short = (s, n = 240) => (typeof s !== 'string' ? s ?? null : s.length > n ? `${s.slice(0, n)}…` : s);
const mineCtx = row => /\(Steve\)/u.test(row.context ?? '');
const mainCtx = row => /Main \(Steve\)/u.test(row.context ?? '');
const phaseOf = row => /Postcombat/u.test(row.context ?? '') ? 'postcombat' : 'precombat';
const parsedOf = row => (row.attempts ?? []).findLast(a => a.result === 'ok')?.parsed ?? (row.attempts ?? []).at(-1)?.parsed ?? null;
const chosenId = row => { const p = parsedOf(row); return p && typeof p.choice === 'string' ? p.choice : null; };
const whyOf = row => String(parsedOf(row)?.why ?? '');

/** Versions a game was played under, from its meta.json. */
export function versionsOf(meta = {}) {
  return { env: meta.env_version ?? null, model: meta.model ?? null, provider: meta.provider ?? null,
    bridge: meta.bridge_jar ?? meta.bridge_overlay ?? null, prompt: meta.prompt_sha256 ? String(meta.prompt_sha256).slice(0, 12) : null,
    run: meta.batch_id ?? null, mode: meta.run_mode ?? null };
}

/** Game folders under root, filtered by ids, a "since" id prefix, run (batch id) or environment version. */
export function listGames(root, { ids = null, since = null, run = null, env = null } = {}) {
  if (!fs.existsSync(root)) return [];
  let names = ids ?? fs.readdirSync(root).filter(name => /^\d{4}-\d{2}-\d{2}_/u.test(name) && fs.existsSync(path.join(root, name, 'decisions.jsonl')));
  names = names.filter(name => !since || name >= since).sort();
  return names.filter(name => {
    if (run == null && env == null) return true;
    const meta = readJson(path.join(root, name, 'meta.json')) ?? {};
    return (run == null || meta.batch_id === run) && (env == null || [].concat(env).map(Number).includes(Number(meta.env_version)));
  }).map(name => path.join(root, name));
}

/** Mechanic tags for a card: its types, catalog keywords and a few text shapes the harness handles specially. */
export function cardMechanics(card) {
  if (!card) return [];
  const tags = new Set();
  for (const t of ['Creature', 'Instant', 'Sorcery', 'Planeswalker', 'Artifact', 'Enchantment', 'Land', 'Battle']) if (card.type?.includes(t)) tags.add(t.toLowerCase());
  for (const k of card.keywords ?? []) tags.add(k.toLowerCase());
  const text = card.text ?? '';
  if (/\{X\}/u.test(card.cost ?? '') || /\{X\}/u.test(text)) tags.add('x spell');
  if (/choose (?:one|two|one or more|up to)\b/iu.test(text)) tags.add('modal');
  if (/search your library for an? .*land/iu.test(text) && /sacrifice/iu.test(text) && card.type?.includes('Land')) tags.add('fetchland');
  if (!card.type?.includes('Land') && /\{T\}(?:, [^:]*)?: Add \{/u.test(text)) tags.add('mana ability');
  if (/\bequip\b/iu.test(text)) tags.add('equip');
  return [...tags];
}

function makeLookup(catalog) {
  const cache = new Map();
  return name => {
    if (!name) return null;
    if (!cache.has(name)) cache.set(name, catalog ? cardByName(catalog, name) ?? cardByName(catalog, String(name).split(' // ')[0]) : null);
    return cache.get(name);
  };
}

/** What a decision is about, as mechanic tags: its kind of request and the cards it offers or names. */
function decisionMechanics(row, lookup, cards) {
  const tags = new Set();
  const msg = row.message ?? '';
  if (row.action_type === 'GAME_TARGET') tags.add('target');
  if (row.action_type === 'GAME_CHOOSE_CHOICE') tags.add('choice');
  if (row.action_type === 'GAME_GET_AMOUNT' || /announce the value/iu.test(msg)) tags.add('number');
  if (row.paying || /^Pay |mana to produce/iu.test(msg)) tags.add('payment');
  if (/alternative cost/iu.test(msg) || row.alt_cost) tags.add('alternative cost');
  if (/^Mulligan/iu.test(msg)) tags.add('mulligan');
  if (/Declare Attackers \(Steve\)/u.test(row.context ?? '') && /attack/iu.test(msg)) tags.add('attack');
  if (/Declare Blockers/u.test(row.context ?? '') && /block/iu.test(msg)) tags.add('block');
  for (const name of cards) for (const t of cardMechanics(lookup(name))) tags.add(t);
  return [...tags];
}

function stateOf(row) {
  const me = row.visible_state?.board?.find(p => p.is_you);
  if (!me) return null;
  const lands = (me.battlefield ?? []).filter(c => (c.card_types ?? []).includes('Land'));
  return { life: me.life ?? null, untapped_lands: lands.filter(c => !c.tapped).map(c => `${c.id} ${c.name}`),
    tapped_lands: lands.filter(c => c.tapped).length, hand: (me.hand ?? []).map(c => c.name ?? c).filter(Boolean) };
}

export function excerpt(row, ids) {
  const lines = String(row.prompt ?? '').split('\n');
  const patterns = [...ids].map(id => {
    const literal = String(id).replace(/[.*+?^${}()|[\]\\]/g, char => "\\" + char);
    return new RegExp(`"${literal}"|\\b${literal}\\b`, "u");
  });
  const keep = lines.filter(line => /^(?:DECISION|Mana your untapped lands make now|Mana available)/u.test(line.trim())
    || patterns.some(pattern => pattern.test(line)));
  return keep.slice(0, 10).map(line => short(line.trim(), 220));
}

/** For offered casts: did the prompt state payability? yes (a "payable" note), no (missing, or the harness said "not payable"), ambiguous. */
export function payabilityShown(row, ids) {
  const lines = String(row.prompt ?? '').split('\n').filter(line => [...ids].some(id => line.includes(`"${id}"`)));
  if (lines.some(line => /— payable from your untapped lands/u.test(line))) return { had: 'yes' };
  if (lines.length && lines.every(line => /not payable/u.test(line))) return { had: 'no', harness_said_unpayable: true };
  return { had: /Mana your untapped lands make now|MANA AVAILABLE/u.test(row.prompt ?? '') ? 'ambiguous' : 'no' };
}

// ── one game ────────────────────────────────────────────────────────────────
export function analyzeGame(dir, { lookup = () => null, reviews = {}, source = 'local' } = {}) {
  const meta = readJson(path.join(dir, 'meta.json')) ?? {};
  const result = readJson(path.join(dir, 'result.json'));
  const rows = readJsonl(path.join(dir, 'decisions.jsonl'));
  const id = meta.id ?? path.basename(dir);
  const versions = versionsOf(meta);
  const game = { id, source, dir, versions, winner: result?.winner ?? null, end: result?.end_reason ?? null, deck: meta.deck?.name ?? meta.deck ?? null,
    opponent: meta.opponent_deck?.name ?? meta.opponent_deck ?? null, decisions: rows.length };
  const nameOf = (row, cid) => (row.choices ?? []).find(c => c.id === cid)?.name ?? null;
  const ref = row => `${id}#${row.n}`;
  const review = (row, type) => reviews[`${ref(row)}:${type}`] ?? null;

  // Exposure: how many of Steve's decisions offered each mechanic, the denominator for every rate.
  const exposure = {};
  for (const row of rows) {
    if (!mineCtx(row) && !/^Mulligan/u.test(row.message ?? '')) continue;
    if (row.decided_by === 'auto') continue;
    const names = (row.choices ?? []).map(c => c.name).filter(Boolean);
    for (const t of decisionMechanics(row, lookup, names)) exposure[t] = (exposure[t] ?? 0) + 1;
  }

  // Planning calls are the planner's exposure: every planner incident is counted against them.
  const plans = readJsonl(path.join(dir, 'plans.jsonl'));
  if (plans.length) exposure.planner = plans.length;

  const opportunities = [];
  const record = (row, type, status, extra = {}) => {
    const r = review(row, type);
    const final = r?.verdict === 'confirmed' ? 'confirmed' : r?.verdict === 'strategic' ? 'strategic' : r?.verdict === 'not_a_failure' ? 'used' : status;
    opportunities.push({ ref: ref(row), game: id, n: row.n, turn: row.turn ?? null, type, status: final, reviewed: Boolean(r), ...extra });
  };

  // Castable sorcery-speed spells in his main phase: one opportunity per main phase. XMage only offers what it can pay.
  const phases = new Map();
  for (const row of rows) {
    if (!mainCtx(row)) continue;
    const key = `${row.turn}|${phaseOf(row)}`;
    if (!phases.has(key)) phases.set(key, []);
    phases.get(key).push(row);
  }
  for (const [, list] of phases) {
    const offered = new Map();
    for (const row of list) for (const c of row.choices ?? []) {
      if (c.action !== 'cast') continue;
      const card = lookup(c.name);
      if (card && (card.type?.includes('Instant') || card.keywords?.includes('Flash'))) continue;
      offered.set(c.id, c.name);
    }
    if (!offered.size) continue;
    const castIds = new Set(list.flatMap(row => (row.choices ?? []).filter(c => c.action === 'cast').map(c => c.id)));
    const usedRow = list.find(row => castIds.has(chosenId(row)) && row.outcome?.startsWith('chose'));
    const names = [...new Set(offered.values())];
    const mechanics = [...new Set(names.flatMap(n => cardMechanics(lookup(n))))];
    if (usedRow) { record(usedRow, 'cast_main', 'used', { cards: names, mechanics }); continue; }
    const last = list.findLast(row => ['passed', 'auto_passed', 'invalid_fallback', 'passed_after_retry'].includes(row.outcome)) ?? list.at(-1);
    const why = whyOf(last);
    const ids = new Set(offered.keys());
    const shown = payabilityShown(last, ids);
    const symptom = { said: short(why, 260) || null, offered: names, outcome: last.outcome, decided_by: last.decided_by };
    const base = { cards: names, mechanics, symptom, prompt_had_fact: shown.had, excerpt: excerpt(last, ids), state: stateOf(last) };
    if (last.decided_by === 'auto' || last.outcome === 'auto_passed') {
      record(last, 'cast_main', 'suspected', { ...base, bucket: 'execution', causes: [{ cause: 'runtime-passed', evidence: 'The runtime passed without asking Steve while a cast was offered.' }] });
    } else if (last.outcome === 'invalid_fallback') {
      record(last, 'cast_main', 'unclassifiable', { ...base, causes: [{ cause: 'fallback', evidence: 'His reply was refused and the runtime passed; counted as an execution incident.' }] });
    } else if (NO_MANA.test(why)) {
      const causes = shown.harness_said_unpayable ? [{ cause: 'harness-said-unpayable', evidence: 'The cast line said "not payable" while XMage offered the cast.' }]
        : shown.had === 'yes' ? [{ cause: 'misread', evidence: 'The cast line said "payable from your untapped lands" and he said he had no mana.' }]
        : shown.had === 'ambiguous' ? [{ cause: 'payability-unstated', evidence: 'The cast line had no payability note; his mana was only listed elsewhere.' }, { cause: 'misread', evidence: 'The mana was listed in the prompt.' }]
        : [{ cause: 'payability-unstated', evidence: 'Nothing in the prompt said the cast was payable.' }];
      record(last, 'cast_main', 'suspected', { ...base, bucket: causes[0].cause === 'misread' ? 'reasoning' : 'observation', causes });
    } else if (STRATEGIC.test(why)) record(last, 'cast_main', 'strategic', base);
    else record(last, 'cast_main', 'unclassifiable', base);
  }

  // Land drops: one opportunity per turn of his that offered a land.
  const turns = new Map();
  for (const row of rows) if (mineCtx(row)) { if (!turns.has(row.turn)) turns.set(row.turn, []); turns.get(row.turn).push(row); }
  const finalTurn = result?.winner ? rows.at(-1)?.turn : null;
  for (const [turn, list] of turns) {
    if (turn === finalTurn) continue; // the game ended that turn
    const landIds = new Set(list.flatMap(row => (row.choices ?? []).filter(c => c.action === 'land').map(c => c.id)));
    if (!landIds.size) continue;
    const played = list.find(row => landIds.has(chosenId(row)) && row.outcome?.startsWith('chose'));
    const names = [...new Set(list.flatMap(row => (row.choices ?? []).filter(c => c.action === 'land').map(c => c.name)))];
    if (played) { record(played, 'land_drop', 'used', { cards: names, mechanics: ['land'] }); continue; }
    const last = list.filter(mainCtx).findLast(row => (row.choices ?? []).some(c => landIds.has(c.id))) ?? list.at(-1);
    const why = whyOf(last);
    const base = { cards: names, mechanics: ['land'], symptom: { said: short(why, 260) || null, offered: names, outcome: last.outcome, decided_by: last.decided_by },
      prompt_had_fact: 'yes', excerpt: excerpt(last, landIds), state: stateOf(last) };
    // Strategic only when the reason is about the land itself; holding spells is no reason to skip a land.
    if (/\blandfall\b|\b(?:hold|keep|save|sandbag)(?:ing)?\s+(?:the |a |my |this )?(?:\w+\s+)?lands?\b|\blands?\b[^.]{0,40}\b(?:in hand|for later|next turn)\b/iu.test(why)) record(last, 'land_drop', 'strategic', base);
    else record(last, 'land_drop', 'suspected', { ...base, bucket: last.decided_by === 'auto' ? 'execution' : 'reasoning',
      causes: [{ cause: last.decided_by === 'auto' ? 'runtime-passed' : 'skipped-land-drop', evidence: 'A land was offered this turn and none was played.' }] });
  }

  // Statistics, never failures by themselves.
  const endOfTurn = [...turns.values()].map(list => stateOf(list.at(-1))).filter(Boolean);
  const mulls = rows.filter(row => /^Mulligan/u.test(row.message ?? '') && row.decided_by !== 'auto');
  const attacks = rows.filter(row => /Declare Attackers \(Steve\)/u.test(row.context ?? '') && (row.choices ?? []).some(c => c.choice_type === 'attacker'));
  const stats = {
    turns: turns.size,
    untapped_lands_at_turn_end: endOfTurn.map(s => s.untapped_lands.length),
    mulligans: mulls.filter(row => /yes|mulligan/iu.test(String(chosenId(row) ?? parsedOf(row)?.choice ?? ''))).length,
    attack_steps: attacks.length,
    attacked: attacks.filter(row => { const p = parsedOf(row); const a = p?.attackers ?? p?.choice; return !(a == null || (Array.isArray(a) && !a.length) || ['none', '', 'no'].includes(a)); }).length,
  };

  // Incidents: the audit's, deduplicated into causal chains, plus runtime endings.
  const byN = new Map(rows.map(row => [row.n, row]));
  const raw = auditGame(dir).incidents.filter(i => i.category !== 'no_op');
  const groups = new Map();
  for (const i of raw) {
    const row = byN.get(i.n) ?? {};
    const cardNames = [row.casting?.name, nameOf(row, i.steve?.choice), ...(row.choices ?? []).length === 1 ? [row.choices[0].name] : []].filter(Boolean);
    const card = cardNames[0] ?? null;
    const key = [i.kind, i.rule, i.turn, card ?? short(i.message ?? '', 60)].join('|');
    const occurrences = 1 + (i.follow_ups?.length ?? 0);
    const g = groups.get(key);
    if (g) { g.occurrences += occurrences; g.decisions.push(`${id}#${i.n}`); continue; }
    const r = review(row.n != null ? row : { n: i.n }, `incident:${i.rule}`);
    const hard = ['bridge_rejected', 'illegal'].includes(i.harness?.result) || i.kind === 'bridge' || /the game refused it/u.test(i.harness?.error ?? '');
    groups.set(key, {
      ref: `${id}#${i.n}`, game: id, n: i.n, turn: i.turn, kind: i.kind, rule: i.rule, category: i.category,
      bucket: BUCKET_OF[i.category] ?? (i.kind === 'bridge' ? 'execution' : null), card,
      mechanics: i.kind === 'plan' ? ['planner'] : decisionMechanics(row, lookup, cardNames),
      status: r?.verdict === 'not_a_failure' ? 'overturned' : hard || r?.verdict === 'confirmed' ? 'confirmed' : 'suspected', reviewed: Boolean(r),
      symptom: { harness: short(i.harness?.error ?? i.harness?.result ?? '', 260), steve: short(i.steve?.why ?? i.steve?.raw ?? (i.steve?.op ? JSON.stringify(i.steve.op) : ''), 260),
        choice: i.steve?.choice ?? null, outcome: i.outcome ?? i.plan_outcome ?? null, cost: i.cost ?? null },
      causes: [{ cause: i.rule, evidence: i.note ?? 'Rule matched on the recorded error text.' }],
      occurrences, decisions: [`${id}#${i.n}`], excerpt: row.prompt ? excerpt(row, new Set([i.steve?.choice].filter(Boolean))) : [], state: stateOf(row),
    });
  }
  if (RUNTIME_ENDS.includes(game.end)) {
    const last = rows.at(-1) ?? { n: 0 };
    groups.set(`end|${game.end}`, { ref: `${id}#${last.n}`, game: id, n: last.n, turn: last.turn ?? null, kind: 'game', rule: `game-${game.end}`,
      category: 'consequence', bucket: 'runtime', card: null, mechanics: ['game'], status: 'confirmed', reviewed: false,
      symptom: { harness: `The game ended as ${game.end}.`, steve: null, choice: null, outcome: game.end, cost: 'game not completed' },
      causes: [{ cause: `game-${game.end}`, evidence: 'result.json end_reason.' }], occurrences: 1, decisions: [`${id}#${last.n}`], excerpt: [], state: stateOf(last) });
  }
  return { game, exposure, opportunities, incidents: [...groups.values()], stats };
}

// ── many games ──────────────────────────────────────────────────────────────
const add = (obj, key, n = 1) => { obj[key] = (obj[key] ?? 0) + n; };

function problemKey(item) {
  return item.kind ? `${item.bucket ?? 'unbucketed'}|${item.kind}:${item.rule}` : `${item.bucket ?? 'unbucketed'}|${item.type}:${item.causes?.[0]?.cause ?? 'unknown'}`;
}

/** The full report over a list of game folders. Options: catalog (or false for none), reviews ({ "<game>#<n>:<type>": {verdict} }). */
export function buildReport(dirs, { catalog, reviews = {} } = {}) {
  let cat = catalog;
  if (cat === undefined) { try { cat = loadCatalog(); } catch { cat = null; } }
  const lookup = makeLookup(cat || null);
  // A game is a folder path, or { dir, source } for one imported from another machine (harness-intake.mjs).
  const entries = dirs.map(d => (typeof d === 'string' ? { dir: d, source: 'local' } : { source: 'local', ...d }));
  const ready = e => fs.existsSync(path.join(e.dir, 'meta.json')) && fs.existsSync(path.join(e.dir, 'decisions.jsonl'));
  const skipped = entries.filter(e => !ready(e)).map(e => path.basename(e.dir));
  const games = entries.filter(ready).map(e => analyzeGame(e.dir, { lookup, reviews, source: e.source }));
  const envs = [...new Set(games.map(g => g.game.versions.env).filter(v => v != null))].sort((a, b) => a - b);

  const ledger = {};
  for (const g of games) for (const o of g.opportunities) {
    ledger[o.type] ??= Object.fromEntries(['observed', ...STATUSES].map(s => [s, 0]));
    ledger[o.type].observed += 1;
    ledger[o.type][o.status] += 1;
  }
  const failures = games.flatMap(g => g.opportunities.filter(o => ['suspected', 'confirmed'].includes(o.status)));
  const incidents = games.flatMap(g => g.incidents.filter(i => i.status !== 'overturned'));

  const buckets = Object.fromEntries([...BUCKETS, 'unbucketed'].map(b => [b, { incidents: 0, occurrences: 0, confirmed: 0, suspected_opportunities: 0 }]));
  for (const i of incidents) { const b = buckets[i.bucket ?? 'unbucketed']; b.incidents += 1; b.occurrences += i.occurrences; if (i.status === 'confirmed') b.confirmed += 1; }
  for (const o of failures) buckets[o.bucket ?? 'unbucketed'].suspected_opportunities += 1;

  // Mechanics: exposures (decisions offering it), failed opportunities and incidents tagged with it, per environment.
  const exposureBy = new Map();
  for (const g of games) {
    const env = g.game.versions.env;
    for (const [m, n] of Object.entries(g.exposure)) { const key = `${env}|${m}`; exposureBy.set(key, (exposureBy.get(key) ?? 0) + n); }
  }
  const mech = new Map();
  const touch = (m, env) => {
    const key = `${env}|${m}`;
    if (!mech.has(key)) mech.set(key, { mechanic: m, env, exposures: exposureBy.get(key) ?? 0, incidents: 0, occurrences: 0, failed_opportunities: 0, buckets: {} });
    return mech.get(key);
  };
  for (const g of games) {
    const env = g.game.versions.env;
    for (const i of g.incidents) if (i.status !== 'overturned') for (const m of i.mechanics) { const r = touch(m, env); r.incidents += 1; r.occurrences += i.occurrences; add(r.buckets, i.bucket ?? 'unbucketed'); }
    for (const o of g.opportunities) if (['suspected', 'confirmed'].includes(o.status)) for (const m of o.mechanics ?? []) { const r = touch(m, env); r.failed_opportunities += 1; add(r.buckets, o.bucket ?? 'unbucketed'); }
  }
  const latest = envs.at(-1) ?? null;
  const previousEnv = env => envs.filter(e => e < env).at(-1) ?? null;
  const rate = r => (r && r.exposures ? (r.incidents + r.failed_opportunities) / r.exposures : null);
  const mechanics = [...mech.values()].filter(r => r.env === latest || latest == null).map(r => {
    const prev = previousEnv(r.env);
    const before = prev == null ? null : mech.get(`${prev}|${r.mechanic}`) ?? { exposures: exposureBy.get(`${prev}|${r.mechanic}`) ?? 0, incidents: 0, failed_opportunities: 0 };
    return { ...r, rate: rate(r), previous: prev == null ? null : { env: prev, exposures: before.exposures, problems: before.incidents + before.failed_opportunities, rate: rate(before) } };
  }).filter(r => r.exposures >= 3 && r.incidents + r.failed_opportunities > 0).sort((a, b) => b.rate - a.rate || b.incidents - a.incidents);

  // Engineering cards: one per recurring problem, across every environment, with the previous environment's rate.
  const cards = new Map();
  for (const g of games) {
    const items = [...g.incidents.filter(i => i.status !== 'overturned'), ...g.opportunities.filter(o => ['suspected', 'confirmed'].includes(o.status))];
    for (const item of items) {
      const key = problemKey(item);
      const c = cards.get(key) ?? { key, bucket: item.bucket ?? 'unbucketed', title: item.kind ? `${item.kind}: ${item.rule}` : `${item.type}: ${item.causes?.[0]?.cause}`,
        category: item.category ?? null, causes: item.causes ?? [], byEnv: {}, games: new Set(), runs: new Set(), models: new Set(), bridges: new Set(), prompts: new Set(),
        incidents: 0, occurrences: 0, confirmed: 0, mechanics: {}, examples: [] };
      const env = g.game.versions.env;
      c.byEnv[env] ??= 0;
      c.byEnv[env] += 1;
      c.games.add(g.game.id);
      if (g.game.versions.run) c.runs.add(g.game.versions.run);
      if (g.game.versions.model) c.models.add(g.game.versions.model);
      if (g.game.versions.bridge) c.bridges.add(g.game.versions.bridge);
      if (g.game.versions.prompt) c.prompts.add(g.game.versions.prompt);
      c.incidents += 1;
      c.occurrences += item.occurrences ?? 1;
      if (item.status === 'confirmed') c.confirmed += 1;
      for (const m of item.mechanics ?? []) add(c.mechanics, m);
      if (c.examples.length < 5) c.examples.push({ ref: item.ref, env, model: g.game.versions.model, symptom: item.symptom, prompt_had_fact: item.prompt_had_fact ?? null,
        excerpt: item.excerpt ?? [], state: item.state ?? null,
        source: g.game.source,
        // An imported game is replayed from its import folder (replay-decisions reads STEVE_MAGIC_DIR).
        replay: `${g.game.source === 'local' ? '' : `$env:STEVE_MAGIC_DIR='${path.dirname(g.game.dir)}'; `}node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs --game ${g.game.id} --decisions ${item.n}` });
      cards.set(key, c);
    }
  }
  const decisionsAt = env => games.filter(g => g.game.versions.env === env).reduce((s, g) => s + g.game.decisions, 0);
  const problems = [...cards.values()].map(c => {
    const top = Object.entries(c.mechanics).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([m, n]) => ({ mechanic: m, count: n }));
    const env = latest;
    const prev = previousEnv(env);
    const exposureOf = e => top[0] ? exposureBy.get(`${e}|${top[0].mechanic}`) ?? 0 : decisionsAt(e);
    const per = e => { const ex = exposureOf(e); return ex ? (c.byEnv[e] ?? 0) / ex : null; };
    return { key: c.key, bucket: c.bucket, title: c.title, category: c.category, causes: c.causes,
      versions: { envs: Object.keys(c.byEnv).map(Number).sort((a, b) => a - b), models: [...c.models], bridges: [...c.bridges], prompts: [...c.prompts] },
      frequency: { incidents: c.incidents, occurrences: c.occurrences, confirmed: c.confirmed, games: c.games.size, runs: c.runs.size,
        latest: env == null ? null : { env, count: c.byEnv[env] ?? 0, exposures: exposureOf(env), rate: per(env) },
        previous: prev == null ? null : { env: prev, count: c.byEnv[prev] ?? 0, exposures: exposureOf(prev), rate: per(prev) } },
      mechanics: top, examples: c.examples };
  }).sort((a, b) => (b.frequency.latest?.count ?? 0) - (a.frequency.latest?.count ?? 0) || b.frequency.incidents - a.frequency.incidents);

  const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const allEnd = games.flatMap(g => g.stats.untapped_lands_at_turn_end);
  return {
    generated_at: new Date().toISOString(),
    scope: { sources: games.reduce((o, g) => ({ ...o, [g.game.source]: (o[g.game.source] ?? 0) + 1 }), {}), games: games.length, runs: new Set(games.map(g => g.game.versions.run).filter(Boolean)).size, envs,
      models: [...new Set(games.map(g => g.game.versions.model).filter(Boolean))], latest_env: latest,
      catalog: Boolean(cat), decisions: games.reduce((s, g) => s + g.game.decisions, 0), skipped },
    games: games.map(g => ({ ...g.game, opportunities: g.opportunities.length, incidents: g.incidents.length })),
    buckets, ledger,
    stats: { turns: games.reduce((s, g) => s + g.stats.turns, 0), mean_untapped_lands_at_turn_end: mean(allEnd),
      turns_ending_with_untapped_lands: allEnd.filter(n => n > 0).length, mulligans: games.reduce((s, g) => s + g.stats.mulligans, 0),
      attack_steps: games.reduce((s, g) => s + g.stats.attack_steps, 0), attacked: games.reduce((s, g) => s + g.stats.attacked, 0) },
    mechanics, problems,
    incidents: games.flatMap(g => g.incidents), opportunities: games.flatMap(g => g.opportunities.filter(o => o.status !== 'used' || o.reviewed)),
  };
}

/** The report as markdown, for agents and notes. */
export function reportMarkdown(report, { top = 12 } = {}) {
  const pct = r => (r == null ? '—' : `${Math.round(r * 100)}%`);
  const s = report.scope;
  const lines = [`# Harness report`, '', `${s.games} games, ${s.decisions} decisions, ${s.runs} runs · environments ${s.envs.join(', ') || '—'} · ${s.models.join(', ') || '—'}${s.catalog ? '' : ' · no card catalog (mechanics from requests only)'}${s.skipped?.length ? ` · skipped ${s.skipped.length} folder(s) without a record` : ''}`,
    ...(Object.keys(s.sources ?? {}).some(k => k !== 'local') ? ['', `Sources: ${Object.entries(s.sources).map(([k, n]) => `${k} ${n}`).join(', ')}`] : []), ''];
  lines.push('## Buckets', '', '| Bucket | Incidents | Occurrences | Confirmed | Suspected opportunities |', '| --- | --- | --- | --- | --- |');
  for (const [b, v] of Object.entries(report.buckets)) lines.push(`| ${b} | ${v.incidents} | ${v.occurrences} | ${v.confirmed} | ${v.suspected_opportunities} |`);
  lines.push('', '## Opportunities', '', '| Kind | Observed | Used | Suspected | Confirmed | Strategic | Unclassifiable |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const [t, v] of Object.entries(report.ledger)) lines.push(`| ${t} | ${v.observed} | ${v.used} | ${v.suspected} | ${v.confirmed} | ${v.strategic} | ${v.unclassifiable} |`);
  const st = report.stats;
  lines.push('', `Statistics: ${st.turns} turns; ${st.turns_ending_with_untapped_lands} ended with untapped lands (mean ${st.mean_untapped_lands_at_turn_end?.toFixed(2) ?? '—'}); ${st.mulligans} mulligans; attacked in ${st.attacked} of ${st.attack_steps} attack steps.`);
  lines.push('', `## Mechanics (environment ${s.latest_env ?? '—'})`, '', '| Mechanic | Exposures | Incidents (occurrences) | Failed opportunities | Rate | Previous env |', '| --- | --- | --- | --- | --- | --- |');
  for (const m of report.mechanics.slice(0, top * 2)) lines.push(`| ${m.mechanic} | ${m.exposures} | ${m.incidents} (${m.occurrences}) | ${m.failed_opportunities} | ${pct(m.rate)} | ${m.previous ? `${pct(m.previous.rate)} in ${m.previous.env} (${m.previous.exposures})` : 'no prior data'} |`);
  lines.push('', '## Problems');
  for (const p of report.problems.slice(0, top)) {
    const f = p.frequency;
    lines.push('', `### [${p.bucket}] ${p.title}`, '',
      `- **Frequency:** ${f.incidents} incidents, ${f.occurrences} occurrences, ${f.confirmed} confirmed, in ${f.games} games and ${f.runs} runs.`,
      `- **Latest environment:** ${f.latest ? `${f.latest.count} in env ${f.latest.env} against ${f.latest.exposures} exposures (${pct(f.latest.rate)})` : '—'}. **Previous:** ${f.previous ? `${f.previous.count} in env ${f.previous.env} against ${f.previous.exposures} (${pct(f.previous.rate)})` : 'no prior data'}.`,
      `- **Versions:** env ${p.versions.envs.join(', ')} · ${p.versions.models.join(', ')} · bridge ${p.versions.bridges.map(b => b.slice(0, 40)).join(', ') || '—'} · prompt ${p.versions.prompts.join(', ') || '—'}`,
      `- **Mechanics:** ${p.mechanics.map(m => `${m.mechanic} (${m.count})`).join(', ') || '—'}`,
      `- **Suspected cause:** ${p.causes.map(c => `${c.cause}: ${c.evidence}`).join(' / ')}`);
    for (const e of p.examples.slice(0, 3)) {
      lines.push('', `  **${e.ref}** (env ${e.env}${e.source && e.source !== 'local' ? `, ${e.source}` : ''})${e.prompt_had_fact ? ` · prompt had the fact: ${e.prompt_had_fact}` : ''}`);
      const sy = e.symptom ?? {};
      for (const [k, v] of Object.entries(sy)) if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) lines.push(`  - ${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
      if (e.state) lines.push(`  - state: life ${e.state.life}; untapped ${e.state.untapped_lands.join(', ') || 'none'}; hand ${e.state.hand.join(', ') || '—'}`);
      if (e.excerpt.length) lines.push('  - prompt:', ...e.excerpt.map(l => `    > ${l}`));
      lines.push(`  - replay: \`${e.replay}\``);
    }
  }
  return `${lines.join('\n')}\n`;
}
