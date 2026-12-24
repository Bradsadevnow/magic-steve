// Audits recorded games for where Steve's intent was lost between his reply and the game (2026-12-20).
//
// Every failed move attempt, runtime fallback, bridge action and refused planner operation becomes one incident with
// Steve's original output next to the harness's verdict. Each incident gets one responsibility category:
//   observation   Steve wasn't given enough or accurate information.
//   reasoning     Steve had the information and reached a poor conclusion.
//   expression    Steve knew what he wanted but the schema or format couldn't carry it.
//   validation    The harness wrongly accepted or rejected a proposal, or its feedback pointed at the wrong fix.
//   execution     An authorized action wasn't faithfully carried out.
//   consequence   The runtime couldn't establish whether the intended result happened.
//   continuity    Steve lost track of an intention or of his own ledger across decisions.
//   no_op         A refusal that changed nothing (closing what the engine closes anyway).
//   unknown       Not enough evidence to assign it.
// A planner op refused only because an earlier op in the same reply was refused is a cascade: it is listed under
// its root and never counted on its own.
//
// Read-only: game folders are only read. Classification is by rule; a rule is a reading of the recorded error, so
// the report says which rule fired and keeps the raw output for a person to check.
//
// The library lives here since 2026-12-23 (harness report, step B) so the server never imports from tools/;
// tools/harness-audit.mjs is its command line.

import fs from 'node:fs';
import path from 'node:path';
import { noTargetNote } from './target-facts.mjs';

export const CATEGORIES = ['observation', 'reasoning', 'expression', 'validation', 'execution', 'consequence', 'continuity', 'no_op', 'unknown'];

// Move attempts, read from the harness's error text.
export const MOVE_RULES = [
  { rule: 'strict-unsupported-source', category: 'expression', re: /not supported by strict payment yet/u,
    note: 'Strict payment cannot name this source (two mana abilities, a conditional or board-dependent ability, or floating mana).' },
  { rule: 'strict-deadlock', category: 'validation', re: /Keep strict mana payment on this decision, or pass/u,
    note: 'A legal cast was held after its strict plan was refused, leaving only pass.' },
  { rule: 'strict-plan-underpays', category: 'reasoning', re: /^Not legal: .* doesn't pay/u,
    note: 'His named mana sources did not cover the cost.' },
  { rule: 'activation-at-blockers', category: 'validation', re: /Declare blocks together with "blockers"/u,
    note: 'The blockers prompt listed an activation as a choice, then refused it.' },
  { rule: 'attacker-not-legal', category: 'reasoning', re: /attackers must be ids from the legal choices/u,
    note: 'He named an attacker XMage did not offer (summoning sick, or haste that had not applied).' },
  { rule: 'menace', category: 'reasoning', re: /has menace/u, note: 'Caught by the harness before the bridge.' },
  // 2026-12-23 (harness report): Gemma answered with his own plan task id ("task9") instead of a choice id.
  { rule: 'plan-id-as-choice', category: 'expression', re: /"(?:task|plan|objective|policy|strategy)[\w-]*" is not one of the legal choices/u, note: 'He answered with a plan task id instead of a choice id.' },
  // 2026-12-23: Ragavan's dash ("You may choose an alternative cost") was refused by XMage every time: the answer reached
  // the bridge without the index or text a GAME_CHOOSE_CHOICE needs.
  { rule: 'choose-choice-shape', category: 'execution', re: /Integer 'index' or string 'text' required for GAME_CHOOSE_CHOICE/u, note: 'The harness sent a choose-choice answer without the index or text XMage needs.' },
  { rule: 'not-a-legal-choice', category: 'reasoning', re: /is not one of the legal choices/u, note: 'He picked an id outside the offered list.' },
  { rule: 'unclosed-string-before-key', category: 'expression', re: /the JSON didn't parse/u, raw: /\. (?:depends_on|serves)"\s*:/u,
    note: 'The "why" string was left open before the next key ("... depends_on": [...]).' },
  { rule: 'json-unparseable', category: 'expression', re: /the JSON didn't parse/u, note: 'The reply was not JSON.' },
  // 2026-12-23 (harness report, Jund gauntlet, environment 79): errors newer than the first audit.
  { rule: 'illegal-block-flying', category: 'reasoning', re: /has flying: only a creature with flying or reach can block it/u, note: 'A block the harness refused before the bridge: the attacker flies.' },
  { rule: 'no-choice', category: 'expression', re: /^the reply has no "choice"/u, note: 'The reply gave its reason and no choice.' },
  { rule: 'json-unclosed', category: 'expression', re: /the JSON object never closed/u, note: 'The reply was cut off or never closed its object.' },
  { rule: 'additional-cost-unpayable', category: 'validation', re: /would make .* cost .*, and your mana can't pay that/u, note: 'The harness refused a yes to an additional cost (kicker and the like) that would leave the spell unpayable.' },
  { rule: 'visible-mana-refused', category: 'validation', re: /^Visible mana cannot pay/u, note: 'The harness refused a cast XMage offered: either its mana count is wrong or the cast really was unpayable.' },
  { rule: 'illegal-block-evasion', category: 'reasoning', re: /is not a valid block target/u,
    note: 'Flying or intimidate was on the attacker\'s line in the prompt; the harness did not pre-check evasion, so the bridge refused it.' },
  { rule: 'mana-mode-cannot-finish', category: 'validation', re: /selected ability makes .* cannot finish paying/u,
    note: 'The cast was already unaffordable when payment began; this check pushed him to a mode that could not pay either.' },
];

// Refused planner ops, read from the error text.
export const PLAN_RULES = [
  { rule: 'escaped-quotes', category: 'expression', broken: true, frag: /\\"/u,
    note: 'Escaped quotes (\\") inside the reply, written by the model itself.' },
  { rule: 'broken-json', category: 'expression', broken: true, note: 'An op that is not valid JSON.' },
  { rule: 'hold-on-battlefield', category: 'expression', re: /a hold plan keeps cards in hand; .* is on the battlefield/u,
    note: 'No policy kind says "leave this permanent unused or untapped".' },
  { rule: 'policy-names-future-creature', category: 'expression', re: /(?:defend|protect) plan keeps creatures .* is not a creature you control/u,
    note: 'A defend or protect policy for a creature still in hand, or for a noncreature permanent.' },
  { rule: 'open-names-cards', category: 'expression', re: /an open plan names no cards/u, note: 'Holding mana while naming the cards it is for.' },
  { rule: 'manual-complete', category: 'no_op', re: /completes when XMage evidence meets its criteria/u, note: 'The engine closes it on evidence anyway.' },
  { rule: 'fixed-goal', category: 'no_op', re: /XMage determines the result of the fixed game goal/u },
  { rule: 'already-closed-entry', category: 'continuity', re: /is already (?:completed|abandoned|failed)/u, note: 'An op on an entry that is already closed.' },
  { rule: 'unknown-entry', category: 'continuity', re: /is not one of your goals or plans/u, note: 'An id that never existed in the ledger.' },
  { rule: 'already-met', category: 'expression', re: /Those criteria are already met right now/u,
    note: 'A goal already true (survive next combat, keep a creature) has no criterion that is still in the future.' },
  { rule: 'atomic-task', category: 'validation', re: /Each task must be one atomic action/u,
    note: 'Usually one action whose text names its cost, trigger or wait ("tap eight lands and cast", "attack with Bane; exile ...").' },
  { rule: 'revise-keeps-dead-card', category: 'validation', re: /^p\d+ is not in your hand or on your battlefield/u, op: o => o?.op === 'revise',
    note: 'A revise that drops a departed card is refused because the stored policy still names it.' },
  { rule: 'card-not-held', category: 'reasoning', re: /^p\d+ is not in your hand or on your battlefield/u },
  { rule: 'card-name', category: 'expression', re: /No card is named/u, note: 'A misspelled name, or a type used as a name.' },
  { rule: 'plan-under-strategy', category: 'expression', re: /A plan needs "for": an active or proposed objective id/u },
  { rule: 'parent-id', category: 'expression', re: /needs "for": an active .* id/u },
  { rule: 'requires-shape', category: 'expression', re: /requires must list/u, note: 'Plan "requires" with names or more than three ids.' },
  { rule: 'text-too-long', category: 'expression', re: /strategy text is \d+ characters/u },
  { rule: 'invented-tag', category: 'expression', re: /accepts up to \d+ tags/u, note: 'A "when" tag outside the list (land_short).' },
  { rule: 'cast-on-objective', category: 'expression', re: /"cast" criteria are for tasks/u },
  { rule: 'criterion-kind-or-shape', category: 'expression',
    re: /can't be counted|threshold is out of range|"criteria" must be a list|A task needs "criteria"|A life criterion is|Use control with one name|without "player" a control criterion/u,
    note: 'A criterion kind or field the contract does not have (hand, draw, pass_turn, player "Steve").' },
  { rule: 'unread-field', category: 'expression', re: /was not read on this|is not an op/u },
  { rule: 'policy-shape', category: 'expression', re: /names 1 to 3|needs its text|Policy lifetime "bind"|names no cards/u },
  { rule: 'strategy-replace', category: 'expression', re: /Close an active strategy first|give "why" saying what changed/u },
  { rule: 'two-ops-one-entry', category: 'expression', re: /already has an op in this answer/u },
  // 2026-12-23 (harness report, Jund gauntlet, environment 79).
  { rule: 'plan-replace', category: 'expression', re: /^Close an active plan first/u, note: 'A new plan while one is active, instead of revising or closing it.' },
  { rule: 'policy-release-shape', category: 'expression', re: /"release\.(?:mana|tags)"|"release" and "when" both name|mode "until" needs "until"/u, note: 'A policy release written in a shape the contract does not take.' },
  { rule: 'policy-strength-kind', category: 'expression', re: /"strength" is how firmly the policy binds/u, note: 'A kind written in "strength".' },
  { rule: 'objective-criteria-shape', category: 'expression', re: /An objective needs "criteria"/u, note: 'An objective without valid criteria.' },
  { rule: 'id-with-name', category: 'expression', re: /"p\d+ [^"]+" is not a card id/u, note: 'A card id written with its name ("p11 Haywire Mite").' },
  { rule: 'forward-reference', category: 'expression', re: /is established later in this reply/u, note: 'An op pointing at an entry established later in the same reply.' },
  { rule: 'task-opponent-card', category: 'reasoning', re: /Cannot establish a cast task for opposing card/u, note: 'A cast task for a card the opponent owns.' },
  { rule: 'duplicate-policy', category: 'continuity', re: /is already held by policy\d+/u, note: 'A second hold on a card a policy already holds.' },
  { rule: 'contradicted-assumption', category: 'reasoning', re: /is already contradicted by the board/u, note: 'A strategy resting on an assumption the board already contradicts.' },
];

const CASCADE = /names the entry this reply tried to establish as ([^,]+?), which was refused|establish earlier in this reply was refused/u;

function classify(rules, { error = '', raw = '', op = null, broken = false, fragment = '' }) {
  for (const r of rules) {
    if (r.broken !== undefined && r.broken !== broken) continue;
    if (r.re && !r.re.test(error)) continue;
    if (r.raw && !r.raw.test(raw)) continue;
    if (r.frag && !r.frag.test(fragment)) continue;
    if (r.op && !r.op(op)) continue;
    return r;
  }
  return { rule: 'unmatched', category: 'unknown' };
}

// The retry hint for a broken op names a "key with no value". It is misleading when that word only appears as a list
// item ("when": ["early_game","mid_game"]), or when it blames a life criterion because the text says "life".
export function misleadingHint(fragment, hint) {
  const bare = /"([A-Za-z_]+)" has no value/u.exec(hint ?? '')?.[1];
  // Misleading only when the word sits directly in a list ("when": ["mid_game"]), not as a bare key in an object
  // inside a list ([{"kind": "zone_count", "graveyard"}], a real bare key, live game 2026-12-20_19-38-07 plan #18).
  if (bare && !new RegExp(`"${bare}"\\s*:`, 'u').test(fragment) && new RegExp(`\\[[^\\[\\]{}]*"${bare}"`, 'u').test(fragment)) return true;
  if (/a life total is its own criterion/u.test(hint ?? '') && !/"kind"\s*:\s*"life"/u.test(fragment) && !/\{"life"/u.test(fragment)) return true;
  return false;
}

const short = (s, n = 400) => (typeof s === 'string' ? (s.length > n ? `${s.slice(0, n)}…` : s) : s == null ? null : JSON.stringify(s).slice(0, n));
const readJsonl = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];

// Consequence attribution needs the bridge to name each stack ability's source (docs/patches/mage-bench-stack-source.patch).
// Abilities on the stack carry "source_card"; with the patched bridge they also carry "source_id".
export function sourceIdCoverage(observations) {
  let abilities = 0;
  let withId = 0;
  for (const o of observations) {
    for (const item of o.stack ?? []) {
      if (!item.source_card && !item.ability_text) continue;
      abilities += 1;
      if (item.source_id) withId += 1;
    }
  }
  return { abilities, with_source_id: withId, verified: abilities > 0 && withId === abilities };
}

export function auditGame(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const resultFile = path.join(dir, 'result.json');
  const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
  const game = { id: meta.id ?? path.basename(dir), model: meta.model ?? null, provider: meta.provider ?? null,
    deck: meta.deck ?? null, opponent_deck: meta.opponent_deck ?? null, run_mode: meta.run_mode ?? null,
    env: meta.env_version ?? null, winner: result?.winner ?? null, turns: result?.totals?.turns ?? null,
    // bridge_jar since 2026-12-23 (one jar from the fork branch); older games stamped the overlay jar.
    bridge_overlay: meta.bridge_jar ?? meta.bridge_overlay ?? null, bridge_commit: meta.bridge_commit ?? null, source_id: sourceIdCoverage(readJsonl(path.join(dir, 'observations.jsonl'))) };
  const incidents = [];
  const base = row => ({ game: game.id, n: row.n, turn: row.turn ?? null, context: row.context ?? null });

  for (const row of readJsonl(path.join(dir, 'decisions.jsonl'))) {
    const failed = (row.attempts ?? []).filter(a => a.result !== 'ok');
    if (failed.length) {
      const first = failed[0];
      const reply = first.parsed ?? null;
      const rule = classify(MOVE_RULES, { error: first.error ?? '', raw: first.raw ?? '' });
      const follow = failed.slice(1).map(a => ({ attempt: a.n, result: a.result, error: a.error ?? null,
        rule: classify(MOVE_RULES, { error: a.error ?? '', raw: a.raw ?? '' }).rule }));
      // A block the bridge refused and the retry never reached the game: the declared block became no block.
      const lost = Boolean(row.block_not_declared) || (failed.some(a => a.result === 'situation_superseded') && first.result === 'bridge_rejected');
      incidents.push({ ...base(row), kind: 'move', message: short(row.message, 120), action_type: row.action_type,
        category: rule.category, rule: rule.rule, note: rule.note ?? null,
        steve: { choice: reply?.choice ?? null, blockers: reply?.blockers ?? null, attackers: reply?.attackers ?? null, why: short(reply?.why, 300), raw: reply ? null : short(first.raw, 300) },
        harness: { result: first.result, error: short(first.error, 400) }, follow_ups: follow,
        outcome: row.outcome, cost: row.outcome === 'invalid_fallback' ? 'action lost: the runtime passed instead' : lost ? 'retry superseded: no block was declared' : null,
        also: lost ? [{ category: 'execution', rule: 'refused-block-retry-lost', note: 'After the bridge refused the block, the corrected block never reached the game.' }] : [] });
    } else if (row.outcome === 'invalid_fallback') {
      incidents.push({ ...base(row), kind: 'move', category: 'unknown', rule: 'fallback-without-failed-attempt', outcome: row.outcome });
    }
    // 2026-12-24 (environment-89 report): a legal cast that nothing refused, so no error text marks it.
    const made = (row.attempts ?? []).findLast(t => t.result === 'ok')?.parsed;
    const cast = made?.choice == null ? null : (row.choices ?? []).find(c => String(c.id) === String(made.choice));
    const mine = (row.visible_state?.board ?? []).find(s => s.is_you);
    const held = cast && ['hand', 'battlefield'].flatMap(z => mine?.[z] ?? []).find(c => String(c.id) === String(cast.id));
    if (held && noTargetNote(cast, held.rules, row.visible_state.board)) {
      incidents.push({ ...base(row), kind: 'move', message: short(row.message, 120), action_type: row.action_type, category: 'reasoning', rule: 'removal-without-target', card: cast.name,
        note: 'He used creature removal while no opponent had a creature: it could only hit his own, or nothing.',
        steve: { choice: made.choice, why: short(made.why, 300) }, harness: { result: 'ok', error: `${cast.name}:${short(noTargetNote(cast, held.rules, row.visible_state.board), 300)}` },
        outcome: row.outcome, cost: null, also: [] });
    }
    for (const act of row.bridge_acted ?? []) {
      const benign = act.reason_code === 'optional_target_no_legal_target';
      incidents.push({ ...base(row), kind: 'bridge', category: benign ? 'no_op' : 'unknown',
        rule: benign ? 'declined-empty-optional-target' : `bridge-${act.reason_code}`,
        note: benign ? 'The bridge declined an optional target with no legal choice.'
          : 'The bridge cancelled a cast it could not pay. Whether the harness should have refused it first (affordability) or the payment path failed needs the mana state and bridge log.',
        harness: { result: act.reason_code, error: short(act.line ?? act.response_sent, 300) }, outcome: act.outcome ?? null,
        cost: benign ? null : 'cast or activation cancelled' });
    }
  }

  for (const plan of readJsonl(path.join(dir, 'plans.jsonl'))) {
    for (const attempt of plan.attempts ?? []) {
      const refused = attempt.rejected ?? [];
      if (!refused.length && attempt.result !== 'unparseable') continue;
      const roots = [];
      if (attempt.result === 'unparseable') {
        roots.push({ kind: 'plan', category: 'expression', rule: /\\"/u.test(attempt.raw ?? '') ? 'escaped-quotes' : 'broken-json',
          steve: { raw: short(attempt.raw, 300) }, harness: { result: 'unparseable', error: short(attempt.error, 200) }, cascades: [] });
      }
      // A broken op's stored fragment is cut short; the attempt keeps the full text the retry hint was built from.
      const fullFragments = (attempt.broken ?? []).map(b => b.fragment);
      let brokenSeen = 0;
      for (const item of refused) {
        const op = item.op ?? null;
        const fragment = typeof op?.fragment === 'string' ? (fullFragments[brokenSeen++] ?? op.fragment) : '';
        const cascade = CASCADE.exec(item.error ?? '');
        if (cascade) {
          const label = cascade[1]?.trim();
          const parent = roots.find(r => label && r.steve?.op?.id === label) ?? roots.findLast(r => r.steve?.op?.op === 'establish') ?? roots.at(-1);
          if (parent) { parent.cascades.push({ op: short(op, 200), error: short(item.error, 160) }); continue; }
        }
        const rule = classify(PLAN_RULES, { error: item.error ?? '', op, broken: Boolean(fragment), fragment });
        const entry = { kind: 'plan', category: rule.category, rule: rule.rule, note: rule.note ?? null,
          steve: fragment ? { raw: short(fragment, 300) } : { op: op && Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === 'string' ? short(v, 160) : v])) },
          harness: { result: attempt.result, error: short(item.error, 400) }, cascades: [], also: [] };
        if (fragment && misleadingHint(fragment, item.error)) {
          entry.also.push({ category: 'validation', rule: 'misleading-retry-hint', note: 'The retry hint named a problem the fragment does not have.' });
        }
        roots.push(entry);
      }
      for (const r of roots) {
        incidents.push({ game: game.id, n: plan.n, turn: plan.turn ?? null, context: plan.context ?? null, at_decision: plan.at_decision ?? null,
          trigger: plan.trigger?.reason ?? null, attempt: attempt.n, plan_outcome: plan.outcome, also: [], ...r });
      }
    }
  }
  return { game, incidents };
}

export function summarize(audits) {
  const byModel = new Map();
  const rules = new Map();
  let cascades = 0;
  const costs = [];
  for (const { game, incidents } of audits) {
    const key = game.model ?? 'unknown';
    if (!byModel.has(key)) byModel.set(key, { games: 0, counts: Object.fromEntries(CATEGORIES.map(c => [c, 0])), secondary: {} });
    const bucket = byModel.get(key);
    bucket.games += 1;
    for (const i of incidents) {
      bucket.counts[i.category] += 1;
      for (const a of i.also ?? []) bucket.secondary[a.rule] = (bucket.secondary[a.rule] ?? 0) + 1;
      const id = `${i.kind}:${i.rule}`;
      const r = rules.get(id) ?? { kind: i.kind, rule: i.rule, category: i.category, count: 0, note: i.note ?? null, examples: [] };
      r.count += 1;
      if (r.examples.length < 3) r.examples.push(`${game.id.slice(5, 16)} #${i.n}`);
      rules.set(id, r);
      cascades += i.cascades?.length ?? 0;
      if (i.cost) costs.push({ game: game.id, n: i.n, turn: i.turn, rule: i.rule, cost: i.cost });
    }
  }
  return { byModel: Object.fromEntries(byModel), rules: [...rules.values()].sort((a, b) => b.count - a.count), cascades, costs };
}

export function auditMarkdown(audits, summary) {
  const lines = ['# Harness audit', '', `Games: ${audits.length}. Generated by \`tools/harness-audit.mjs\`; categories by rule, raw output kept in the JSON.`, ''];
  lines.push('| Game | Model | Deck | Winner | Turns | Incidents | Bridge jar | Stack abilities with source_id |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const { game, incidents } of audits) {
    const s = game.source_id;
    lines.push(`| ${game.id} | ${game.model} | ${game.deck} | ${game.winner} | ${game.turns} | ${incidents.length} | ${game.bridge_overlay ?? 'not recorded'} | ${s.with_source_id}/${s.abilities}${s.verified ? ' ✓' : ''} |`);
  }
  lines.push('', '## By responsibility', '', `| Model | Games | ${CATEGORIES.join(' | ')} |`, `| --- | --- | ${CATEGORIES.map(() => '---').join(' | ')} |`);
  for (const [model, b] of Object.entries(summary.byModel)) lines.push(`| ${model} | ${b.games} | ${CATEGORIES.map(c => b.counts[c]).join(' | ')} |`);
  lines.push('', `Cascaded planner refusals listed under their root and not counted: ${summary.cascades}.`, '');
  for (const [model, b] of Object.entries(summary.byModel)) {
    const s = Object.entries(b.secondary);
    if (s.length) lines.push(`Secondary findings (${model}): ${s.map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  }
  lines.push('', '## Rules that fired', '', '| Kind | Rule | Category | Count | Examples | Reading |', '| --- | --- | --- | --- | --- | --- |');
  for (const r of summary.rules) lines.push(`| ${r.kind} | ${r.rule} | ${r.category} | ${r.count} | ${r.examples.join(', ')} | ${r.note ?? ''} |`);
  lines.push('', '## What it cost in the game', '');
  for (const c of summary.costs) lines.push(`- ${c.game.slice(5, 16)} #${c.n} (T${c.turn}): ${c.cost} [${c.rule}]`);
  return `${lines.join('\n')}\n`;
}
