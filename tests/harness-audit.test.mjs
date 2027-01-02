import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditGame, misleadingHint, summarize } from '../tools/harness-audit.mjs';
import { parseReply, renderDecision, repairJson, validateReply } from '../server/magic/decide.mjs';
import { applyOps, checkAtomicTaskText } from '../server/magic/plans.mjs';
import { brokenOpHint, salvageOps } from '../server/magic/play.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'harness-audit-cases.json'), 'utf8'));

// ---- the audit tool, on a synthetic game folder -------------------------------------------------------------------

function writeGame(rows, plans) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-audit-'));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: 'synthetic', model: 'test-model', run_mode: 'autonomous', deck: 'Deck' }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ winner: 'steve', totals: { turns: 3 } }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(path.join(dir, 'plans.jsonl'), plans.map(r => JSON.stringify(r)).join('\n'));
  return dir;
}

test('the audit sorts failures by responsibility, keeps Steve\'s output beside the verdict, and names what they cost', () => {
  const dir = writeGame([
    { n: 1, turn: 2, context: 'T2 Main', outcome: 'chose', attempts: [{ n: 1, result: 'ok' }] },
    { n: 2, turn: 3, context: 'T3 Main', outcome: 'invalid_fallback', attempts: [
      { n: 1, result: 'illegal', parsed: { choice: 'p17', why: 'Cast the payoff' }, error: 'Legal, but not supported by strict payment yet: p35 Cinder Glade has 2 mana abilities' },
      { n: 2, result: 'illegal', parsed: { choice: 'p17' }, error: 'Not legal: p13,p97 makes {G}{B}, which doesn\'t pay Scouring Swarm {1}{B}{G}: missing 1 more mana.' }] },
    { n: 3, turn: 3, context: 'T3 Blockers', outcome: 'situation_superseded', attempts: [
      { n: 1, result: 'bridge_rejected', parsed: { blockers: 'p40:p5' }, error: 'the game refused it: p40: attacker p5 is not a valid block target' },
      { n: 2, result: 'situation_superseded', parsed: { choice: 'no' } }] },
    { n: 4, turn: 3, context: 'T3 Main', outcome: 'chose', attempts: [{ n: 1, result: 'ok' }],
      bridge_acted: [{ reason_code: 'optional_target_no_legal_target', line: 'declined the optional target' }] },
  ], [
    { n: 1, turn: 2, outcome: 'partial', trigger: { reason: 'scheduled_review' }, attempts: [{ n: 1, result: 'partial', raw: '{}', rejected: [
      { op: { op: 'establish', type: 'objective', id: 'survive', criteria: [{ kind: 'life', player: 'you', min: 1 }] },
        error: 'Those criteria are already met right now (your life is already 14), so this objective would close immediately.' },
      { op: { op: 'establish', type: 'plan', id: 'block', for: 'survive' },
        error: '"for": "survive" names the entry this reply tried to establish as survive, which was refused. It does not mean survive from earlier in the game: fix that op first.' },
      { op: { op: 'establish', type: 'task', for: 'block' },
        error: '"for": "block" names the entry this reply tried to establish as block, which was refused. It does not mean block from earlier in the game: fix that op first.' },
      { op: { op: 'complete', id: 'task1' }, error: 'An objective or task completes when XMage evidence meets its criteria.' },
    ] }] },
  ]);
  const audit = auditGame(dir);
  const by = rule => audit.incidents.filter(i => i.rule === rule);

  const strict = by('strict-unsupported-source')[0];
  assert.equal(strict.category, 'expression');
  assert.equal(strict.steve.choice, 'p17');
  assert.match(strict.harness.error, /Cinder Glade/);
  assert.equal(strict.follow_ups[0].rule, 'strict-plan-underpays');
  assert.equal(strict.cost, 'action lost: the runtime passed instead');

  const block = by('illegal-block-evasion')[0];
  assert.equal(block.category, 'reasoning');
  assert.deepEqual(block.also.map(a => [a.category, a.rule]), [['execution', 'refused-block-retry-lost']]);
  assert.equal(block.cost, 'retry superseded: no block was declared');

  assert.equal(by('declined-empty-optional-target')[0].category, 'no_op');

  const root = by('already-met')[0];
  assert.equal(root.cascades.length, 2, 'the plan and task refused only because their parent was are listed under it');
  assert.equal(by('manual-complete')[0].category, 'no_op');
  assert.equal(audit.incidents.filter(i => i.kind === 'plan').length, 2, 'cascades are never counted on their own');

  const summary = summarize([audit]);
  assert.equal(summary.cascades, 2);
  assert.equal(summary.byModel['test-model'].counts.expression, 2);
  assert.equal(summary.byModel['test-model'].secondary['refused-block-retry-lost'], 1);
  assert.equal(summary.costs.length, 2);
});

test('a retry hint is misleading when it blames a list item or a life criterion the fragment does not have', () => {
  const { fragment } = cases.broken_fragment;
  assert.equal(misleadingHint(fragment, '"mid_game" has no value: every key needs one, like "mid_game": 3'), true, 'the hint recorded in the game');
  assert.equal(misleadingHint(fragment, brokenOpHint(fragment)), false, 'the hint today');
  assert.equal(misleadingHint('{"op":"establish","mid_game"}', '"mid_game" has no value: every key needs one'), false);
  assert.equal(misleadingHint('{"text":"drain life","criteria":[{"kind":"control"', 'a life total is its own criterion: {...}'), true);
  assert.equal(misleadingHint('{"criteria":[{"kind":"life","player"', 'a life total is its own criterion: {...}'), false);
  assert.equal(misleadingHint('{"criteria":[{"kind":"zone_count","player":"you","graveyard","min":1}]}', '"graveyard" has no value: every key needs one'), false,
    'a bare key inside an object in a list is a real bare key');
});

// ---- regressions from recorded games ------------------------------------------------------------------------------

test('Gemma\'s escaped quotes (\\") are repaired, so a planning reply keeps all of its ops', () => {
  const raw = cases.escaped_quotes_plan.raw;
  assert.equal(salvageOps(raw).ops.length, 1, 'as written, salvage keeps one op');
  const [fix] = repairJson(raw);
  assert.equal(fix.repaired, 'escaped_quotes');
  const salvaged = salvageOps(fix.text);
  assert.equal(salvaged.broken.length, 0);
  assert.equal(salvaged.ops.length, 5);
});

test('the retry hint for a broken op names its real problem, not a list item', () => {
  const hint = brokenOpHint(cases.broken_fragment.fragment);
  assert.doesNotMatch(hint, /"mid_game" has no value/);
  assert.match(hint, /backslash-escaped quotes/);
});

test('a decision reply whose "why" was left open before the next key is still read, and the repair is named', () => {
  const parsed = parseReply(cases.unclosed_why.raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.reply.choice, cases.unclosed_why.meant);
  assert.equal(parsed.repaired, 'unclosed_string');
  assert.equal(parseReply('{"choice": "p1", "why": "he said \\"hi\\""}').repaired, undefined, 'valid JSON is never touched');
});

test('a block onto a flying attacker is refused by the harness before it reaches the bridge', () => {
    const verdict = validateReply(cases.block_into_flyer.reply, cases.block_into_flyer.position);
    assert.equal(verdict.ok, false);
    assert.match(verdict.error, /flying/i);
  });

test('declaring blockers lists only blockers and leaves Blast Zone available at priority', () => {
  const { position, reply } = cases.activation_at_blockers;
  const [activation, blocker] = position.choices;
  const prompt = renderDecision(position);
  const blockOptions = prompt.split('=== AVAILABLE BLOCKERS')[1];
  assert.ok(blockOptions);
  assert.match(blockOptions, /Not choices: p47 Abomination of Llanowar[^]*no legal block here/u);
  assert.doesNotMatch(blockOptions, /Blast Zone|"p33"/u);
  assert.equal(validateReply(reply, position).ok, false);
  assert.equal(validateReply({ choice: 'no' }, position).passed, true);
  assert.match(validateReply({ blockers: `${blocker.id}:p19` }, position).error, /menace/u);

  const priority = { ...position, message: 'Play spells and abilities', choices: [activation] };
  assert.match(renderDecision(priority), /Blast Zone.*"p33"/u);
  assert.deepEqual(validateReply(reply, priority).args, { choice: 'p33' });
});

test('every recorded atomic-task refusal: purpose, payment, trigger and timing pass; two decisions are still refused', () => {
  const one = ['Cast Thoughtseize to see their hand and force a discard.', 'Tap Snow-Covered Island and cast Aether Vial.',
    'Tap Wastes and Everflowing Chalice to cast Mind Stone.', 'Tap eight lands and cast Darksteel Monolith.',
    'Attack Mage with Bane; exile Abomination and Lathril if able.', 'Wait to untap six mana, then cast Zhulodok.',
    'Cast Korvold, Fae-Cursed King to establish a second threat and draw cards via its sacrifice ability.'];
  const two = ["Cast and sacrifice p26 Mishra's Bauble", 'Play a land and cast Nihil Spellbomb', 'Play and sacrifice Evolving Wilds for a basic land.',
    'Play Maestros Theater and fetch a tapped basic Swamp.', 'Activate Psychic Frog flying, then attack with it', 'Tap Llanowar Elves and attack with Bear'];
  for (const text of one) assert.equal(checkAtomicTaskText('task', text), null, text);
  for (const text of two) assert.match(checkAtomicTaskText('task', text) ?? '', /one atomic action/u, text);
});

test('an attack task whose text names the attacker\'s own trigger is one atomic action', () => {
    // Its parent plan12 was established earlier in the same reply, which the fixture leaves out; only the verdict on
    // the task's text is replayed here.
    const { ledger, op, context } = cases.attack_trigger_task;
    const result = applyOps(structuredClone(ledger), [op], context);
    assert.deepEqual(result.rejected.map(r => r.error).filter(e => /atomic/u.test(e)), []);
  });

test('revising a policy after one of its tokens left drops that token and records it', () => {
  const { ledger, op, context } = cases.revise_after_token_left;
  const result = applyOps(structuredClone(ledger), [op], context);
  assert.deepEqual(result.rejected.map(r => r.error), []);
  const version = result.ledger.entries.find(e => e.id === 'policy4').versions.at(-1);
  assert.deepEqual(version.cards.map(c => c.id), ['p155', 'p156']);
  assert.deepEqual(version.dropped_cards, [{ id: 'p145', name: 'Insect Token' }]);
});

test('a revise whose policy has none of its cards left says to name new ones or abandon it', () => {
  const { ledger, op, context } = cases.revise_after_token_left;
  const board = context.board.map(seat => seat.is_you ? { ...seat, battlefield: (seat.battlefield ?? []).filter(c => !['p155', 'p156'].includes(c.id)) } : seat);
  const result = applyOps(structuredClone(ledger), [op], { ...context, board });
  assert.match(result.rejected[0]?.error ?? '', /None of this policy's cards is still yours \(p155 Beast Token, p156 Beast Token, p145 Insect Token left\)\. Give "cards"/u);
});

test('source_id coverage counts only stack abilities, and is verified only when every one carries it', async () => {
  const { sourceIdCoverage } = await import('../tools/harness-audit.mjs');
  const spell = { id: 'p1', name: 'Groundskeeper', rules: [] };
  const ability = { id: 'p9', name: 'Groundskeeper', ability_text: 'Return target basic land', source_card: 'Groundskeeper' };
  assert.deepEqual(sourceIdCoverage([{ stack: [spell] }]), { abilities: 0, with_source_id: 0, verified: false });
  assert.deepEqual(sourceIdCoverage([{ stack: [spell, ability] }]), { abilities: 1, with_source_id: 0, verified: false });
  assert.deepEqual(sourceIdCoverage([{ stack: [{ ...ability, source_id: 'p4' }] }, { stack: [] }]), { abilities: 1, with_source_id: 1, verified: true });
});

test('the launch reads which bridge jar it loaded and stamps its commit and the file\'s hash', async (t) => {
  const { bridgeFromLog, bridgeStamp } = await import('../server/magic/launch.mjs');
  const jar = 'mage-bench-bridge-1b694f93abcd-0123456789abcdef.jar';
  assert.equal(bridgeFromLog(`x\nMagic Steve bridge: C:/x/.bridge-build/${jar}\nMCP HTTP server started`), jar);
  assert.equal(bridgeFromLog('Commander bridge overlay: C:/x/.bridge-build/mage-steve-bridge-6e69a2f98369383b.jar'), null);
  assert.equal(bridgeFromLog('MCP HTTP server started on port 19000'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-stamp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, jar), 'jar bytes');
  const sha = createHash('sha256').update('jar bytes').digest('hex');
  fs.writeFileSync(path.join(dir, `${jar}.json`), JSON.stringify({ jar, commit: '1b694f93abcdef', branch: 'magic-steve', jar_sha256: sha }));
  assert.deepEqual(bridgeStamp(jar, dir), { bridge_jar: jar, bridge_commit: '1b694f93abcdef', bridge_branch: 'magic-steve', bridge_jar_sha256: sha, bridge_jar_verified: true });
  fs.writeFileSync(path.join(dir, jar), 'changed since the build');
  assert.equal(bridgeStamp(jar, dir).bridge_jar_verified, false, 'a jar that changed after its build is flagged');
  assert.equal(bridgeStamp(null, dir), null);
});
