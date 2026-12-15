/**
 * Tests for the tool runtime (server/tools/runtime.mjs): the per-session
 * assembly, the STEVE_TOOLS flag, the nomination finder, the prompt section
 * compiled from the boundary, and the result formatter. No model, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toolsEnabled, liveSpec, nominationIn, nativeNominationIn, promptSection, resultForPrompt, createToolRuntime,
  toolState, setToolFrozen,
} from '../server/tools/runtime.mjs';
import { SPEC } from '../server/tools/steve-boundary.mjs';

// ---- the STEVE_TOOLS flag --------------------------------------------------
test('the Magic tools are on unless STEVE_TOOLS is off', () => {
  const saved = process.env.STEVE_TOOLS;
  const permitted = () => Object.entries(liveSpec().verbs).filter(([, d]) => d.permitted).map(([v]) => v).sort();
  try {
    for (const v of [undefined, '', 'on', '1']) {
      if (v === undefined) delete process.env.STEVE_TOOLS; else process.env.STEVE_TOOLS = v;
      assert.equal(toolsEnabled(), true);
      assert.deepEqual(permitted(), ['find_decks', 'rules_lookup', 'search_cards', 'suggest_match']);
      assert.doesNotMatch(createToolRuntime().promptSection(), /web_search|rickroll|music_|whimsy_/);
    }
    for (const v of ['off', '0', 'false', 'no']) {
      process.env.STEVE_TOOLS = v;
      assert.equal(toolsEnabled(), false, `${v} turns every tool off`);
    }
  } finally {
    if (saved === undefined) delete process.env.STEVE_TOOLS;
    else process.env.STEVE_TOOLS = saved;
  }
});

// ---- finding the nomination in a JSON reply --------------------------------
test("nominationIn reads a valid line from the reply's tool field", () => {
  const line = nominationIn({ response: 'one sec', tool: 'NOMINATE what=rules verb=rules_lookup args=query:ward' });
  assert.equal(line, 'NOMINATE what=rules verb=rules_lookup args=query:ward');
});

test('nominationIn ignores a missing, empty or malformed tool field', () => {
  assert.equal(nominationIn({ response: 'hi' }), null);
  assert.equal(nominationIn({ tool: '' }), null);
  assert.equal(nominationIn({ tool: 'please look up ward for me' }), null);
  assert.equal(nominationIn(null), null);
  assert.equal(nominationIn('NOMINATE what=rules verb=rules_lookup args=query:ward'), null);
});

test('nominationIn does not pull a nomination out of prose, only the field', () => {
  assert.equal(nominationIn({ response: 'I will NOMINATE what=rules verb=rules_lookup args=query:ward' }), null);
});

// ---- the prompt section is compiled from the boundary ----------------------
test('promptSection offers Steve only his Magic tools, with the grammar and rules', () => {
  const s = promptSection();
  assert.ok(s.includes('NOMINATE what=<target> verb=<verb>'));
  for (const verb of ['find_decks', 'suggest_match', 'search_cards', 'rules_lookup']) {
    assert.ok(s.includes(verb), `${verb} should be offered`);
  }
  for (const gone of ['web_search', 'rickroll', 'music_volume', 'music_play', 'whimsy_play', 'youtube_lookup', 'clock —']) {
    assert.ok(!s.includes(gone), `${gone} is gone`);
  }
});

// ---- formatting a tool outcome for the follow-up ---------------------------
test('resultForPrompt turns a refusal into feedback Steve can act on', () => {
  const s = resultForPrompt({
    decision: 'DENY',
    feedback: { denied: 'rules_lookup', reason: 'args: missing query', hint: 'add query', allowed: ['find_decks', 'rules_lookup'] },
  });
  assert.ok(s.includes('rules_lookup'));
  assert.ok(s.includes('missing query'));
  assert.ok(s.includes('find_decks'));
});

test('resultForPrompt reports an interior action', () => {
  const s = resultForPrompt({ decision: 'ACCEPT', receipt: { claim: { verb: 'clock' }, result: { now: '2026-12-15' } } });
  assert.ok(s.includes('clock'));
  assert.ok(s.includes('2026-12-15'));
});

// ---- the assembled runtime runs a nomination through the gate --------------
test('createToolRuntime refuses while frozen, then resumes', async () => {
  const every = structuredClone(SPEC);
  for (const def of Object.values(every.verbs)) def.permitted = true;
  every.policy = [{ id: 'test-all', effect: 'allow', to: ['group:crew'], verbs: Object.keys(every.verbs) }];
  const rt = createToolRuntime({ spec: every });
  rt.startTurn();
  rt.freeze();
  assert.equal((await rt.run('NOMINATE what=decks verb=clock args=')).decision, 'DENY');
  assert.equal(rt.frozen(), true);
  rt.unfreeze();
  assert.equal((await rt.run('NOMINATE what=decks verb=clock args=')).decision, 'ACCEPT');
});

// ---- cockpit state accessors -----------------------------------------------
test('toolState reports the runtime shape the cockpit reads', () => {
  const s = toolState('cockpit-test-a');
  assert.equal(typeof s.enabled, 'boolean');
  assert.equal(s.frozen, false);
  assert.equal(s.budget.perTurn, 4);
  assert.equal(s.budget.perDay, 200);
});

test('setToolFrozen flips the kill switch and persists for the session', () => {
  assert.equal(setToolFrozen('cockpit-test-b', true).frozen, true);
  assert.equal(toolState('cockpit-test-b').frozen, true, 'the freeze sticks for the same session');
  assert.equal(setToolFrozen('cockpit-test-b', false).frozen, false);
});

test("the runtime's promptSection matches enforcement: a verb not permitted is absent", () => {
  const rt = createToolRuntime();
  const s = rt.promptSection();
  for (const [v, d] of Object.entries(rt.boundary.verbs)) {
    if (d.permitted) assert.ok(s.includes(v), `${v} should be advertised`);
  }
});

test('snapshot includes attestation summary with protected mind scope', () => {
  const s = createToolRuntime({ spec: SPEC }).snapshot();
  assert.ok(s.attestation);
  assert.equal(s.attestation.task, 'steve_tools');
  assert.match(s.attestation.digest, /^[a-f0-9]{64}$/);
  assert.ok(s.attestation.verbs.some((v) => v.name === 'find_decks' && v.permitted));
  assert.ok(s.attestation.verbs.some((v) => v.name === 'rules_lookup' && v.permitted));
  assert.ok(s.attestation.verbs.some((v) => v.name === 'clock' && !v.permitted));
  assert.deepEqual(s.attestation.outOfScope, ['memory', 'dreams', 'identity']);
});

test('a Gemma-native call after the JSON becomes one nomination; the same words inside his reply never do', () => {
  assert.equal(nativeNominationIn('{\n  "response": "Let me look."\n}\ntool_call: find_decks{query:landfall}'),
    'NOMINATE what=decks verb=find_decks args=query:landfall');
  assert.equal(nativeNominationIn('{"response":"ok"}\ncall:suggest_match{deck:<|"|>boros-aggro<|"|>,opponent:"selesnya-landfall",run:coaching}'),
    'NOMINATE what=table verb=suggest_match args=deck:boros-aggro;opponent:selesnya-landfall;run:coaching');
  assert.equal(nativeNominationIn('{"response":"I could write tool_call: find_decks{query:x} here"}'), null, 'prose inside the JSON is never read');
  assert.equal(nativeNominationIn('{"response":"hi"}\ntool_call: format_disk{drive:c}'), null, 'an undeclared verb is no nomination');
  assert.equal(nativeNominationIn(''), null);
});

test('the tool field also takes a loose shape for a declared verb', () => {
  assert.equal(nominationIn({ tool: 'find_decks' }), 'NOMINATE what=decks verb=find_decks args=');
  assert.equal(nominationIn({ tool: 'find_decks query:landfall;colors:G' }), 'NOMINATE what=decks verb=find_decks args=query:landfall;colors:G');
  assert.equal(nominationIn({ tool: 'suggest_match{deck: "boros-aggro", run: autonomous}' }), 'NOMINATE what=table verb=suggest_match args=deck:boros-aggro;run:autonomous');
  assert.equal(nominationIn({ tool: 'find_decks(query=landfall)' }), 'NOMINATE what=decks verb=find_decks args=query:landfall');
  assert.equal(nominationIn({ tool: 'I will look at your decks' }), null, 'sentences are not nominations');
  assert.equal(nominationIn({ tool: 'delete_everything' }), null, 'only declared verbs');
});
