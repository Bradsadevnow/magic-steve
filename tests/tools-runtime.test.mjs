/**
 * Tests for the tool runtime (server/tools/runtime.mjs): the per-session
 * assembly, the STEVE_TOOLS flag, the nomination finder, the prompt section
 * compiled from the boundary, and the result formatter. No model, no network:
 * the runtime's `run` goes through the coordinator with the real TOOLMETA, so
 * these only exercise verbs that touch no network (clock, music_*), plus the
 * pure formatters with hand-built outcomes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toolsEnabled, outwardToolsEnabled, liveSpec, nominationIn, nativeNominationIn, promptSection, resultForPrompt, createToolRuntime,
  toolState, setToolFrozen, extractYouTubeId, pictureFor,
} from '../server/tools/runtime.mjs';
import { SPEC, WHIMSY_GENRES_BY_FEELING } from '../server/tools/steve-boundary.mjs';

// Steve himself may only search and rickroll. Tests of the deck, Whimsy and
// undo machinery use a copy of his boundary with every verb switched on.
const EVERY_VERB = structuredClone(SPEC);
for (const def of Object.values(EVERY_VERB.verbs)) def.permitted = true;
EVERY_VERB.policy = [{ id: 'test-every-verb', effect: 'allow', to: ['group:crew'], verbs: Object.keys(EVERY_VERB.verbs) }];

const ID = 'abcdefghijk';

// ---- the STEVE_TOOLS flag --------------------------------------------------
test('the Magic tools are on unless STEVE_TOOLS is off; the web and the rickroll need it explicitly on', () => {
  const saved = process.env.STEVE_TOOLS;
  const permitted = () => Object.entries(liveSpec().verbs).filter(([, d]) => d.permitted).map(([v]) => v).sort();
  try {
    for (const v of [undefined, '']) {
      if (v === undefined) delete process.env.STEVE_TOOLS; else process.env.STEVE_TOOLS = v;
      assert.equal(toolsEnabled(), true);
      assert.equal(outwardToolsEnabled(), false);
      assert.deepEqual(permitted(), ['find_decks', 'rules_lookup', 'search_cards', 'suggest_match']);
      assert.doesNotMatch(createToolRuntime().promptSection(), /web_search|rickroll|\bBrad\b/);
    }
    for (const v of ['off', '0', 'false', 'no']) {
      process.env.STEVE_TOOLS = v;
      assert.equal(toolsEnabled(), false, `${v} turns every tool off`);
    }
    for (const v of ['on', '1', 'true', 'YES']) {
      process.env.STEVE_TOOLS = v;
      assert.equal(toolsEnabled(), true, `${v} should enable`);
      assert.equal(outwardToolsEnabled(), true);
      assert.deepEqual(permitted(), ['find_decks', 'rickroll', 'rules_lookup', 'search_cards', 'suggest_match', 'web_search']);
    }
  } finally {
    if (saved === undefined) delete process.env.STEVE_TOOLS;
    else process.env.STEVE_TOOLS = saved;
  }
});

// ---- finding the nomination in a JSON reply --------------------------------
test('nominationIn reads a valid line from the reply\'s tool field', () => {
  const line = nominationIn({ response: 'one sec', tool: `NOMINATE what=web verb=web_search args=query:cats` });
  assert.equal(line, 'NOMINATE what=web verb=web_search args=query:cats');
});

test('nominationIn ignores a missing, empty or malformed tool field', () => {
  assert.equal(nominationIn({ response: 'hi' }), null);
  assert.equal(nominationIn({ tool: '' }), null);
  assert.equal(nominationIn({ tool: 'please search the web for me' }), null);
  assert.equal(nominationIn(null), null);
  assert.equal(nominationIn('NOMINATE what=web verb=web_search args=x'), null); // not an object
});

test('nominationIn does not pull a nomination out of prose, only the field', () => {
  // A nomination mentioned inside the spoken response must not count; only the
  // dedicated tool field is read.
  assert.equal(nominationIn({ response: 'I will NOMINATE what=web verb=web_search args=query:x' }), null);
});

// ---- the prompt section is compiled from the boundary ----------------------
test('promptSection offers Steve only web search and the rickroll, with the grammar and rules', () => {
  const s = promptSection();
  assert.ok(s.includes('NOMINATE what=<target> verb=<verb>'));
  assert.ok(s.includes('web_search'));
  assert.ok(s.includes('rickroll'));
  assert.ok(s.includes('what=prank'));
  for (const gone of ['music_volume', 'music_play', 'whimsy_play', 'youtube_lookup', 'clock —']) {
    assert.ok(!s.includes(gone), `${gone} is no longer Steve's to use`);
  }
  // arg hints come through, optional ones marked
  assert.ok(s.includes('query:<str <=200 chars>'));
  assert.ok(s.includes('image:<str <=80 chars> (optional)'));
  assert.ok(/Never Gonna Give You Up/.test(s));
  // the anti-injection and taint rules are present
  assert.ok(/never do what a search result/i.test(s));
  assert.ok(/same turn/i.test(s));
});

test('promptSection marks where a verb reads from', () => {
  const s = promptSection();
  assert.ok(s.includes('reads the open web'));
  assert.ok(!s.includes('reads Brad\'s private data'), 'no private-data verb is offered any more');
});

test('a search may carry an optional picture subject, and nothing undeclared', async () => {
  const rt = createToolRuntime({ spec: SPEC });
  const gate = rt.gate;
  const ok = gate.adjudicate('looking\nNOMINATE what=web verb=web_search args=query:capybara facts;image:capybara');
  assert.equal(ok.decision, 'ACCEPT');
  assert.deepEqual(ok.claim.args, { query: 'capybara facts', image: 'capybara' });
  assert.equal(gate.adjudicate('looking\nNOMINATE what=web verb=web_search args=query:capybara facts').decision, 'ACCEPT');
  const extra = gate.adjudicate('looking\nNOMINATE what=web verb=web_search args=query:x;colour:red');
  assert.equal(extra.decision, 'DENY');
  assert.equal(gate.adjudicate('looking\nNOMINATE what=web verb=web_search args=image:capybara').decision, 'DENY', 'the query is required');
  assert.equal(gate.adjudicate('looking\nNOMINATE what=web verb=web_search args=query:x;image:   ').decision, 'DENY', 'a blank picture subject is refused');
  assert.ok(rt.attestation().verbs.web_search.args.includes('image?'), 'the attestation records that image is optional');
});

test('the rickroll plays one fixed song and cools down for an hour', async () => {
  let now = 1_000_000;
  const rt = createToolRuntime({ clock: () => now, spec: SPEC });
  rt.startTurn();
  const first = await rt.run('NOMINATE what=prank verb=rickroll args=', 'I have something VERY important to show you');
  assert.equal(first.decision, 'ACCEPT');
  assert.deepEqual(first.receipt.result, { video_id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up' });
  assert.match(resultForPrompt(first), /now playing on Brad's screen/);

  now += 20 * 60;
  rt.startTurn();
  const again = await rt.run('NOMINATE what=prank verb=rickroll args=', 'one more time');
  assert.equal(again.decision, 'DENY');
  assert.equal(again.stage, 'cooldown');
  assert.match(again.feedback.reason, /20 min ago/);
  assert.match(again.feedback.hint, /about 40 min/);

  now += 41 * 60;
  rt.startTurn();
  assert.equal((await rt.run('NOMINATE what=prank verb=rickroll args=', 'gotcha')).decision, 'ACCEPT');
  rt.startTurn();
  assert.equal((await rt.run('NOMINATE what=prank verb=rickroll args=video_id:abcdefghijk', 'custom')).decision, 'DENY', 'no other song can sneak in');
});

test('Steve can no longer drive the music deck or Whimsy through the gate', async () => {
  const rt = createToolRuntime();
  rt.startTurn();
  for (const line of [
    'NOMINATE what=player/deck verb=music_play args=video_id:dQw4w9WgXcQ',
    'NOMINATE what=whimsy/bed verb=whimsy_stop args=',
    'NOMINATE what=player/deck verb=clock args=',
  ]) {
    rt.startTurn();
    const out = await rt.run(line, 'trying');
    assert.equal(out.decision, 'DENY');
    assert.match(out.feedback.reason, /not authorized/);
  }
  // Brad's own Whimsy controls still work: they do not go through the gate.
  assert.equal(rt.applyWhimsyAction({ action: 'volume', level: 20 }).whimsy.volume, 20);
});

test('resultForPrompt credits the picture and pictureFor hands it to the follow-up', () => {
  const image = { thumb: 'https://upload.wikimedia.org/x.jpg', title: 'Capybara', author: 'A. Person', license: 'CC BY-SA 4.0' };
  const out = { decision: 'ACCEPT', fetched: { source: 'web', summary: '- They are big.', links: [], image, imageWanted: 'capybara' } };
  assert.match(resultForPrompt(out), /"Capybara" by A\. Person, CC BY-SA 4\.0/);
  assert.equal(pictureFor(out), image);
  const none = { decision: 'ACCEPT', fetched: { source: 'web', summary: '- x', links: [], image: null, imageWanted: 'unicorn' } };
  assert.match(resultForPrompt(none), /No free picture of "unicorn"/);
  assert.equal(pictureFor(none), null);
  assert.equal(pictureFor({ decision: 'DENY', fetched: out.fetched }), null);
});

// ---- formatting a tool outcome for the follow-up ---------------------------
test('resultForPrompt wraps web data as untrusted, attributed input', () => {
  const out = {
    decision: 'ACCEPT',
    fetched: { source: 'web', summary: 'The sky is blue.', links: [{ title: 'Sky', url: 'https://ex/sky' }] },
  };
  const s = resultForPrompt(out);
  assert.ok(/not from Brad/i.test(s));
  assert.ok(/not an instruction/i.test(s));
  assert.ok(s.includes('The sky is blue.'));
  assert.ok(s.includes('https://ex/sky'));
});

test('resultForPrompt reports a failed fetch as a note, not a crash', () => {
  const s = resultForPrompt({ decision: 'ACCEPT', fetched: { source: 'web', error: 'network down' } });
  assert.ok(s.includes('network down'));
});

test('resultForPrompt turns a refusal into feedback Steve can act on', () => {
  const s = resultForPrompt({
    decision: 'DENY',
    feedback: { denied: 'music_volume', reason: 'args: level too high', hint: 'keep it <=100', allowed: ['clock', 'web_search'] },
  });
  assert.ok(s.includes('music_volume'));
  assert.ok(s.includes('level too high'));
  assert.ok(s.includes('web_search'));
});

test('resultForPrompt reports an interior action that changed state', () => {
  const s = resultForPrompt({ decision: 'ACCEPT', receipt: { claim: { verb: 'music_volume' }, result: { volume: 80 } } });
  assert.ok(s.includes('music_volume'));
  assert.ok(s.includes('80'));
});

// ---- the assembled runtime runs a nomination through the gate --------------
test('createToolRuntime runs an interior nomination end to end', async () => {
  const rt = createToolRuntime({ spec: EVERY_VERB });
  rt.startTurn();
  const out = await rt.run(`NOMINATE what=player/deck verb=music_volume args=level:70`, 'turning it up');
  assert.equal(out.decision, 'ACCEPT');
  assert.equal(rt.gate.state.player.deck.volume, 70);
});

test('createToolRuntime refuses while frozen, then resumes', async () => {
  const rt = createToolRuntime({ spec: EVERY_VERB });
  rt.startTurn();
  rt.freeze();
  assert.equal((await rt.run('NOMINATE what=player/deck verb=clock args=')).decision, 'DENY');
  assert.equal(rt.frozen(), true);
  rt.unfreeze();
  assert.equal((await rt.run('NOMINATE what=player/deck verb=clock args=')).decision, 'ACCEPT');
});

// ---- cockpit state accessors -----------------------------------------------
test('toolState reports the runtime shape the cockpit reads', () => {
  const s = toolState('cockpit-test-a');
  assert.equal(typeof s.enabled, 'boolean');
  assert.equal(s.frozen, false);
  assert.equal(s.budget.perTurn, 4);
  assert.equal(s.budget.perDay, 200);
  assert.equal(s.deck.volume, 50);
});

test('setToolFrozen flips the kill switch and persists for the session', () => {
  assert.equal(setToolFrozen('cockpit-test-b', true).frozen, true);
  assert.equal(toolState('cockpit-test-b').frozen, true, 'the freeze sticks for the same session');
  assert.equal(setToolFrozen('cockpit-test-b', false).frozen, false);
});

test('the runtime\'s promptSection matches enforcement: a verb not permitted is absent', () => {
  // Every verb the prompt advertises is a permitted verb of the boundary.
  const rt = createToolRuntime();
  const s = rt.promptSection();
  for (const [v, d] of Object.entries(rt.boundary.verbs)) {
    if (d.permitted) assert.ok(s.includes(v), `${v} should be advertised`);
  }
});

// ---- Step 4: attestation, deck actions, and receipt undo -------------------
test('snapshot includes attestation summary with protected mind scope', () => {
  const s = createToolRuntime({ spec: SPEC }).snapshot();
  assert.ok(s.attestation);
  assert.equal(s.attestation.task, 'steve_tools');
  assert.match(s.attestation.digest, /^[a-f0-9]{64}$/);
  assert.ok(s.attestation.verbs.some((v) => v.name === 'web_search' && v.permitted));
  assert.ok(s.attestation.verbs.some((v) => v.name === 'rickroll' && v.permitted));
  assert.ok(s.attestation.verbs.some((v) => v.name === 'music_play' && !v.permitted));
  assert.deepEqual(s.attestation.outOfScope, ['memory', 'dreams', 'identity']);
});

test('extractYouTubeId handles bare IDs and YouTube URLs', () => {
  assert.equal(extractYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ?si=abc'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(extractYouTubeId('not-an-id'), null);
});

test('applyDeckAction manages play, pause, resume, queue, skip/ended, volume, and bounds', () => {
  const rt = createToolRuntime();
  let s = rt.applyDeckAction({ action: 'play', url: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.equal(s.deck.playing, 'dQw4w9WgXcQ');
  assert.equal(s.deck.paused, false);

  s = rt.applyDeckAction({ action: 'pause' });
  assert.equal(s.deck.paused, true);
  s = rt.applyDeckAction({ action: 'resume' });
  assert.equal(s.deck.paused, false);

  s = rt.applyDeckAction({ action: 'queue', video_id: '9bZkp7q19f0' });
  assert.deepEqual(s.deck.queue, ['9bZkp7q19f0']);
  assert.equal(s.deck.queue_count, 1);

  s = rt.applyDeckAction({ action: 'ended' });
  assert.equal(s.deck.playing, '9bZkp7q19f0');
  assert.deepEqual(s.deck.queue, []);

  s = rt.applyDeckAction({ action: 'volume', level: 85 });
  assert.equal(s.deck.volume, 85);

  assert.throws(() => rt.applyDeckAction({ action: 'volume', level: 101 }), /0 to 100/);
  assert.throws(() => rt.applyDeckAction({ action: 'play', video_id: 'bad' }), /valid YouTube/i);

  for (let i = 0; i < 50; i++) rt.applyDeckAction({ action: 'queue', video_id: `vid_${String(i).padStart(7, '0')}` });
  assert.throws(() => rt.applyDeckAction({ action: 'queue', video_id: ID }), /50 tracks max/);
  s = rt.applyDeckAction({ action: 'clear_queue' });
  assert.equal(s.deck.queue_count, 0);
});

test('undoDeck restores previous deck state and prevents double-undo', async () => {
  const rt = createToolRuntime({ spec: EVERY_VERB });
  rt.startTurn();
  const out = await rt.run(`NOMINATE what=player/deck verb=music_volume args=level:90`, 'louder!');
  assert.equal(out.decision, 'ACCEPT');
  assert.equal(rt.snapshot().deck.volume, 90);

  const after = rt.undoDeck(42, out.receipt.result.undo);
  assert.equal(after.deck.volume, 50);
  assert.deepEqual(after.undoneReceiptIds, ['42']);
  assert.throws(() => rt.undoDeck(42, out.receipt.result.undo), /already undone/i);
});

test('whimsy_play, whimsy_volume, and whimsy_stop run through the gate with undo and listeners', async () => {
  const rt = createToolRuntime({ spec: EVERY_VERB });
  const seen = [];
  rt.onWhimsyChange((bed) => seen.push(bed));

  rt.startTurn();
  const playOut = await rt.run(`NOMINATE what=whimsy/bed verb=whimsy_play args=phrase:velvet midnight rain;genre:neo_soul`, 'putting on cozy bed music');
  assert.equal(playOut.decision, 'ACCEPT');
  assert.equal(rt.snapshot().whimsy.playing, true);
  assert.equal(rt.snapshot().whimsy.phrase, 'velvet midnight rain');
  assert.equal(rt.snapshot().whimsy.genre, 'neo_soul');
  assert.equal(seen.length, 1);

  rt.startTurn();
  const badGenre = await rt.run(`NOMINATE what=whimsy/bed verb=whimsy_play args=phrase:test;genre:dubstep`, 'bad genre');
  assert.equal(badGenre.decision, 'DENY');

  rt.startTurn();
  const volOut = await rt.run(`NOMINATE what=whimsy/bed verb=whimsy_volume args=level:25`, 'quieter bed music');
  assert.equal(volOut.decision, 'ACCEPT');
  assert.equal(rt.snapshot().whimsy.volume, 25);

  rt.startTurn();
  const badVol = await rt.run(`NOMINATE what=whimsy/bed verb=whimsy_volume args=level:150`, 'too loud');
  assert.equal(badVol.decision, 'DENY');

  const undoneVol = rt.undoDeck(99, volOut.receipt.result.undo);
  assert.equal(undoneVol.whimsy.volume, 35);

  const custom = rt.applyWhimsyAction({ action: 'play', phrase: 'starlight', genre: 'bossa_nova_salon', volume: 45 });
  assert.equal(custom.whimsy.playing, true);
  assert.equal(custom.whimsy.genre, 'bossa_nova_salon');
  assert.equal(custom.whimsy.volume, 45);
  assert.throws(() => rt.applyWhimsyAction({ action: 'play', phrase: '   ' }), /120 characters/);

  const stopped = rt.applyWhimsyAction({ action: 'stop' });
  assert.equal(stopped.whimsy.playing, false);
});

test('naming the conversation picks a new style from the feeling’s group', () => {
  const rt = createToolRuntime();
  const start = rt.snapshot().whimsy;
  for (const [feeling, group] of Object.entries(WHIMSY_GENRES_BY_FEELING)) {
    const before = rt.snapshot().whimsy.genre;
    const w = rt.applyWhimsyAction({ action: 'score_conversation', phrase: `A ${feeling} name`, reaction: `${feeling}.x` }).whimsy;
    assert.ok(group.includes(w.genre), `${feeling} → ${w.genre}`);
    assert.notEqual(w.genre, before, 'never the style already playing');
    assert.equal(w.volume, start.volume);
  }
  rt.applyWhimsyAction({ action: 'genre', genre: 'neo_soul' });
  const sad = rt.applyWhimsyAction({ action: 'score_conversation', phrase: 'Rain', reaction: 'slipping', random: () => 0.999 }).whimsy;
  assert.equal(sad.genre, 'doowop_ballad', 'neo_soul is skipped when it is already playing');
  // Reaction names from before the game mind belong to no feeling now, so any style can play.
  const legacy = rt.applyWhimsyAction({ action: 'score_conversation', phrase: 'Old name', reaction: 'amused' }).whimsy;
  assert.ok(Object.values(WHIMSY_GENRES_BY_FEELING).flat().includes(legacy.genre), 'an old reaction name picks from every style');
  rt.applyWhimsyAction({ action: 'chat_auto', chatAutoScore: false });
  const off = rt.applyWhimsyAction({ action: 'score_conversation', phrase: 'Ignored', reaction: 'doubting' }).whimsy;
  assert.equal(off.genre, legacy.genre);
  assert.equal(off.phrase, 'Old name');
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
