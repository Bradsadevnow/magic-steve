// Sleeping on it: the model's plan for Steve's memory is checked whole before anything changes, and every change
// keeps what the memories carried. Each test runs in its own temporary copy of the server with an empty data folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function makeTempWorkspace() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-sleep-test-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

// Game-mind stamps: two near-identical good runs, and a rough one.
const FUN = { posture: 0.7, momentum: 0.75, confidence: 0.65 };
const FUN_TOO = { posture: 0.65, momentum: 0.8, confidence: 0.65 };
const GRIEF = { posture: 0.45, momentum: 0.15, confidence: 0.3 };
const activity = { activity_id: 'conversation_starters', activity_run_id: 'run-a', activity_context_id: 'context-a' };

async function setup(t) {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', name)).href);
  const memory = await load('memory.mjs');
  t.after(() => {
    try { memory.getDb().close(); } catch { /* already closed */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const sleep = await load('memory-sleep.mjs');
  const links = await load('memory-links.mjs');
  const d = memory.getDb();
  const turn = text => memory.appendStmTurn({ role: 'user', content: text, activity }).id;
  const proposal = Number(d.prepare("INSERT INTO memory_proposals (proposed_key, fact, status, created_at) VALUES ('guitar_hero', 'Guitar Hero.', 'approved', 'then')").run().lastInsertRowid);
  const quote = (memoryId, turnId, text) => d.prepare(`INSERT INTO memory_evidence (proposal_id, memory_id, turn_id, quote, quote_start, turn_at, activity_id)
    VALUES (?, ?, ?, ?, 0, 'then', 'conversation_starters')`).run(proposal, memoryId, turnId, text);
  const t1 = turn('I played Guitar Hero on Expert with my Navy buddy.');
  const t2 = turn('I used to do full rock-star moves while playing.');
  const t3 = turn('After the surgery I could not play it anymore.');
  const fact = (key, text, affect, turns = [], provenance = 'user_stated') => memory.admitFact({ key, fact: text, affect, sourceTurnIds: turns, provenance }).id;
  const ids = {
    expert: fact('guitar_hero_expert', 'The user played Guitar Hero on Expert with a Navy friend.', FUN, [t1]),
    antics: fact('guitar_hero_antics', 'The user did rock-star stage antics while playing Guitar Hero.', FUN_TOO, [t2]),
    surgery: fact('guitar_hero_surgery', 'Brain surgery took away the user’s ability to play Guitar Hero the way he used to.', GRIEF, [t3]),
    steve: fact('steve_likes_rhythm_games', 'Steve likes rhythm games.', FUN, [], 'steve_self'),
    hello: fact('said_hello', 'The user said hello once.', null),
  };
  quote(ids.expert, t1, 'Guitar Hero on Expert with my Navy buddy');
  quote(ids.antics, t2, 'full rock-star moves');
  return { memory, sleep, links, d, ids, turns: { t1, t2, t3 } };
}

test('Bedtime corrects a memory from a saved conversation and keeps the old version and exact source', async (t) => {
  const { memory, sleep, d, ids, turns } = await setup(t);
  const quote = 'It was my cousin, not my Navy friend.';
  const correction = memory.appendStmTurn({ role: 'user', content: quote, activity }).id;
  const assistant = memory.appendStmTurn({ role: 'assistant', content: quote, activity }).id;
  const exchange = Number(d.prepare(`INSERT INTO training_exchanges (session_id, source_turn_ids, activity_refs_json, turns_json, created_at)
    VALUES ('main', ?, '[]', '[]', 'now')`).run(JSON.stringify([correction, assistant])).lastInsertRowid);
  const entry = { id: ids.expert, fact: 'The user played Guitar Hero on Expert with his cousin.',
    reason: 'He corrected who he played with.', turnId: correction, quote };
  const plan = { corrections: [entry, { ...entry, id: ids.antics, turnId: assistant }, { ...entry, id: ids.surgery, quote: 'invented' }] };
  const library = sleep.readSleepLibrary(d, [exchange]);
  const checked = sleep.checkSleepPlan(plan, library);
  assert.equal(checked.accepted.corrections.length, 1);
  assert.equal(checked.refused.length, 2);
  const blocked = await sleep.checkWordings(checked.accepted, library, {}, async () => ({ verdicts: [{ n: 1, supported: false }] }));
  assert.equal(blocked.kept.corrections.length, 0);
  const result = await sleep.sleepOnMemories({ exchangeIds: [exchange], d, config: {}, ask: async messages => {
    if (messages.length === 2 && messages[0].content === sleep.sleepPrompt) return plan;
    if (messages[0].content === sleep.wordingPrompt) {
      const [item] = JSON.parse(messages[1].content).items;
      assert.equal(item.sourceTurn.content, quote);
      return { verdicts: [{ n: 1, supported: true }] };
    }
    return { memories: [] };
  } });
  assert.equal(result.corrections, 1);
  const [change] = result.changes;
  assert.equal(change.evidence.quote, quote);
  assert.deepEqual(change.ids, [ids.expert]);
  const old = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(ids.expert);
  assert.equal(old.status, 'superseded');
  assert.equal(old.superseded_by, change.resultId);
  assert.equal(memory.memoryEvidence('memory', ids.expert)[0].turn_id, turns.t1);
  const replacement = memory.listActiveFacts(-1).find(row => row.id === change.resultId);
  assert.equal(replacement.fact, entry.fact);
  assert.deepEqual(JSON.parse(d.prepare('SELECT source_turn_ids FROM ltm_facts WHERE id = ?').get(replacement.id).source_turn_ids), [correction]);
  assert.equal(JSON.parse(d.prepare('SELECT evidence_json FROM memory_sleep_changes WHERE id = ?').get(change.receipt).evidence_json).quote, quote);
  const stale = sleep.applySleepPlan(d, checked.accepted);
  assert.equal(stale.applied.length, 0);
  assert.match(stale.refused[0].why, /changed/);
});

test('a plan is checked whole: missing memories, mixed sides, different feelings, conflicts and limits are refused', async (t) => {
  const { sleep, d, ids } = await setup(t);
  d.prepare(`INSERT INTO memory_links (from_id, to_id, relation, reason, status, source, created_at)
    VALUES (?, ?, 'related', '', 'dismissed', 'suggested', 'then')`).run(ids.steve, ids.hello);
  const library = sleep.readSleepLibrary(d);
  assert.equal(library.memories.length, 5);
  assert.equal(library.memories.find(m => m.id === ids.surgery).feeling, 'losing ground, doubtful', 'each memory carries the feeling it was saved with');

  const { accepted, refused } = sleep.checkSleepPlan({
    merges: [
      { ids: [ids.expert, ids.antics], fact: 'The user played Guitar Hero on Expert with a Navy friend, doing rock-star antics.', reason: 'Same memory.' },
      { ids: [ids.antics, ids.surgery], fact: 'Guitar Hero.', reason: 'Same subject.' },
      { ids: [ids.expert, ids.steve], fact: 'Both like Guitar Hero.', reason: 'Mixed.' },
      { ids: [ids.expert, 999], fact: 'Ghost.', reason: 'Missing.' },
    ],
    rewords: [{ id: ids.hello, fact: 'The user greeted Steve.', reason: 'Clearer.' }, { id: ids.steve, fact: 'Steve likes rhythm games.', reason: 'Same.' },
      { id: ids.surgery, fact: 'Brain surgery took away the user’s ability to play Guitar Hero the way he used to, and he finished it later anyway.', reason: 'Completed.' }],
    retires: [{ id: ids.hello, reason: 'Trivial.' }],
    links: [
      { from: ids.expert, to: ids.surgery, relation: 'context_for', reason: 'The fun is why losing it hurt.' },
      { from: ids.surgery, to: ids.expert, relation: 'related', reason: 'Twice.' },
      { from: ids.steve, to: ids.hello, relation: 'related', reason: 'Turned down before.' },
      { from: ids.steve, to: ids.surgery, relation: 'bogus', reason: 'Bad relation.' },
    ],
    unlinks: [{ link: 999, reason: 'Missing.' }],
  }, library);

  assert.deepEqual(accepted.merges.map(m => m.ids), [[ids.expert, ids.antics]], 'the same experience, felt the same, merges');
  assert.deepEqual(accepted.links.map(l => l.ids), [[ids.expert, ids.surgery]], 'different experiences of one subject are linked instead');
  assert.deepEqual([accepted.rewords, accepted.retires, accepted.unlinks], [[], [], []]);
  const why = refused.map(item => `${item.op}:${item.why}`);
  assert.ok(why.some(w => /merge:.*felt too differently to be one memory \(\d+% alike\)/.test(w)), 'fun and grief are not one memory');
  assert.ok(why.some(w => /reword:The new wording is longer than the original/.test(w)), 'a rewording never grows: that is where guesses hide');
  const long = 'The user played Guitar Hero on Expert with a Navy friend. '.repeat(12).trim();
  const roomy = sleep.checkSleepPlan({ merges: [{ ids: [ids.expert, ids.antics], fact: long, reason: '' }] }, library);
  assert.equal(roomy.accepted.merges[0].fact, long, 'no length cap: a merged memory is kept whole, never clipped');
  assert.ok(why.some(w => /merge:A memory about Steve can’t merge/.test(w)));
  assert.ok(why.some(w => /merge:Memory #999 isn’t/.test(w)));
  assert.ok(why.some(w => /reword:The new wording is the same/.test(w)));
  assert.equal(why.filter(w => /was in more than one change tonight/.test(w)).length, 2, 'a memory two changes reach is left alone by both');
  assert.ok(why.some(w => /link:The same pair was linked twice/.test(w)));
  assert.ok(why.some(w => /link:That link was turned down before/.test(w)), 'a dismissed pair stays dismissed');
  assert.ok(why.some(w => /link:Unknown relation/.test(w)));
  assert.ok(why.some(w => /unlink:Link #999/.test(w)));

  const capped = sleep.checkSleepPlan({ retires: [{ id: ids.hello, reason: 'Trivial.' }, { id: ids.steve, reason: 'Also.' }] }, library,
    { limits: { ...sleep.SLEEP_LIMITS, retires: 1 } });
  assert.equal(capped.accepted.retires.length, 1);
  assert.match(capped.refused[0].why, /Over tonight’s limit/, 'a runaway plan is cut, not applied in full');
});

test('new wording that says more than its sources is refused, and an unchecked wording is never applied', async (t) => {
  const { sleep, d, ids } = await setup(t);
  const library = sleep.readSleepLibrary(d);
  const accepted = {
    merges: [{ ids: [ids.expert, ids.antics], fact: 'The user played Guitar Hero on Expert with a Navy friend, doing rock-star antics.', reason: '' }],
    rewords: [{ ids: [ids.hello], fact: 'The user said hello once, nervously, in 2019.', reason: '' }],
    retires: [], links: [], unlinks: [],
  };
  let request = null;
  const judged = await sleep.checkWordings(accepted, library, {}, async messages => {
    request = JSON.parse(messages[1].content);
    return { verdicts: [{ n: 1, supported: true, why: 'Both details are in the sources.' }, { n: 2, supported: false, why: 'Adds nervousness and a year.' }] };
  });
  assert.ok(request.items[0].sources[0].quotes.includes('Guitar Hero on Expert with my Navy buddy'), 'the checker sees the quotes');
  assert.equal(judged.kept.merges.length, 1);
  assert.equal(judged.kept.rewords.length, 0);
  assert.match(judged.refused[0].why, /says more than its sources: Adds nervousness/);

  const unchecked = await sleep.checkWordings(accepted, library, {}, async () => { throw new Error('timeout'); });
  assert.deepEqual([unchecked.kept.merges, unchecked.kept.rewords], [[], []], 'when the check fails, wording stays as it was');
  assert.equal(unchecked.refused.length, 2);
});

test('a night applies with receipts: merges keep every conversation, quote and mood; retiring is not forgetting', async (t) => {
  const { memory, sleep, links, d, ids, turns } = await setup(t);
  const fake = async messages => {
    const system = messages[0].content;
    if (system.includes('sleeping mind')) {
      return {
        merges: [{ ids: [ids.expert, ids.antics], fact: 'The user played Guitar Hero on Expert with a Navy friend, doing rock-star antics.', reason: 'One memory.' }],
        rewords: [{ id: ids.steve, fact: 'Steve loves rhythm games.', reason: 'Warmer and truer.' }],
        retires: [{ id: ids.hello, reason: 'Trivial noise.' }],
        links: [{ from: ids.antics, to: ids.surgery, relation: 'context_for', reason: 'The fun is why losing it hurt.' }],
        unlinks: [],
      };
    }
    const { items } = JSON.parse(messages[1].content);
    assert.deepEqual(items.map(item => item.kind), ['merge', 'reword'], 'only new wording gets the second look; links are the model’s call');
    return { verdicts: items.map(item => ({ n: item.n, supported: true })) };
  };
  const result = await sleep.sleepOnMemories({ runId: 7, config: { model: 'fake' }, ask: fake, d });
  assert.equal(result.read, 5);
  assert.deepEqual([result.merges, result.merged, result.rewords, result.retires, result.links], [1, 2, 1, 1, 1]);
  assert.equal(result.summary, 'merged 2 → 1 · reworded 1 · rested 1 · 1 new link');
  assert.deepEqual(result.refused, []);

  const merge = result.changes.find(change => change.op === 'merge');
  const survivor = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(merge.resultId);
  assert.equal(survivor.status, 'active');
  assert.deepEqual(JSON.parse(survivor.source_turn_ids).sort(), [turns.t1, turns.t2].sort(), 'every source conversation is kept');
  assert.equal(memory.memoryMoods(survivor).length, 2, 'both mood stamps are kept');
  assert.equal(d.prepare('SELECT count(*) AS n FROM memory_evidence WHERE memory_id = ?').get(survivor.id).n, 2, 'both quotes moved to the merged memory');
  for (const id of [ids.expert, ids.antics]) {
    const old = d.prepare('SELECT status, superseded_by FROM ltm_facts WHERE id = ?').get(id);
    assert.deepEqual({ ...old }, { status: 'superseded', superseded_by: survivor.id }, 'the originals stay, pointing at what replaced them');
  }
  assert.deepEqual(merge.was.length, 2, 'the receipt shows what the memories said before');

  const reworded = d.prepare('SELECT * FROM ltm_facts WHERE id = ?').get(result.changes.find(change => change.op === 'reword').resultId);
  assert.equal(reworded.fact, 'Steve loves rhythm games.');
  assert.equal(reworded.provenance, 'steve_self');
  assert.deepEqual(memory.memoryMoods(reworded), [FUN], 'a rewording keeps its mood');

  assert.equal(d.prepare('SELECT status FROM ltm_facts WHERE id = ?').get(ids.hello).status, 'retired');
  assert.ok(!memory.listActiveFacts(-1).some(row => row.id === ids.hello), 'a resting memory leaves recall');
  assert.deepEqual(sleep.listRetiredMemories(d).map(row => [row.id, row.reason]), [[ids.hello, 'Trivial noise.']]);
  const link = links.listMemoryLinks().find(item => item.relation === 'context_for');
  assert.deepEqual([link.from, link.to, link.status], [survivor.id, ids.surgery, 'approved'], 'a link to a merged memory follows it');

  const receipts = d.prepare('SELECT op, run_id FROM memory_sleep_changes ORDER BY id').all().map(row => `${row.op}@${row.run_id}`);
  assert.deepEqual(receipts, ['merge@7', 'reword@7', 'retire@7', 'link@7']);
  assert.deepEqual(links.unlinkedMemoryIds().filter(id => id === ids.surgery), [], 'what he slept on counts as looked at for links');

  // The next night sees that link at the merged memory, not at the replaced one it was written against.
  const nextNight = sleep.readSleepLibrary(d);
  assert.ok(nextNight.links.some(item => item.from === survivor.id && item.to === ids.surgery), 'links follow replaced memories');
  assert.equal(nextNight.memories.find(item => item.id === survivor.id).links, 1, 'each memory carries its link count');
  assert.equal(nextNight.memories.find(item => item.id === ids.steve)?.links ?? 0, 0);
  const again = sleep.checkSleepPlan({ links: [{ from: ids.surgery, to: survivor.id, relation: 'related', reason: 'Again.' }] }, nextNight);
  assert.match(again.refused[0].why, /already linked/, 'so a link through a merge is never added twice');

  sleep.reviveMemory(ids.hello, d);
  assert.equal(d.prepare('SELECT status FROM ltm_facts WHERE id = ?').get(ids.hello).status, 'active', 'a resting memory can come back');
  assert.throws(() => sleep.reviveMemory(ids.hello, d), /isn’t resting/);
  assert.equal(d.prepare("SELECT count(*) AS n FROM memory_sleep_changes WHERE op = 'revive'").get().n, 1);
});

test('a change that fails while applying is rolled back alone, and the rest of the night stands', async (t) => {
  const { sleep, d, ids } = await setup(t);
  const library = sleep.readSleepLibrary(d);
  const { accepted } = sleep.checkSleepPlan({
    retires: [{ id: ids.hello, reason: 'Trivial.' }],
    rewords: [{ id: ids.steve, fact: 'Steve digs rhythm games.', reason: 'Warmer.' }],
  }, library);
  // Between the check and the apply, the memory changes under the plan.
  d.prepare("UPDATE ltm_facts SET status = 'superseded' WHERE id = ?").run(ids.steve);
  const { applied, refused } = sleep.applySleepPlan(d, accepted, { runId: 1 });
  assert.deepEqual(applied.map(change => change.op), ['retire']);
  assert.equal(refused.length, 1);
  assert.match(refused[0].why, /changed before it could be reworded/);
  assert.equal(d.prepare("SELECT count(*) AS n FROM ltm_facts WHERE fact = 'Steve digs rhythm games.'").get().n, 0, 'nothing of the failed change is left behind');
  assert.equal(d.prepare('SELECT count(*) AS n FROM memory_sleep_changes').get().n, 1, 'only applied changes get receipts');
});

test('an unreadable plan changes nothing', async (t) => {
  const { sleep, d } = await setup(t);
  const before = d.prepare("SELECT count(*) AS n FROM ltm_facts WHERE status = 'active'").get().n;
  await assert.rejects(sleep.sleepOnMemories({ config: {}, d, ask: async () => { throw new Error('GPT returned something the sleep pass could not read. Nothing was changed.'); } }), /could not read/);
  assert.equal(d.prepare("SELECT count(*) AS n FROM ltm_facts WHERE status = 'active'").get().n, before);
});

test('every memory with no link gets an answer by id: relatives, or it rests; skipped ones are asked again', async (t) => {
  const { sleep, d, ids } = await setup(t);
  const library = sleep.readSleepLibrary(d);
  const plan = { links: [{ from: ids.expert, to: ids.antics, relation: 'related', reason: 'Same game.' },
    { from: ids.steve, to: ids.steve, relation: 'related', reason: 'A slip: linked to itself.' }, { from: ids.hello, to: 999, relation: 'related', reason: 'A wrong id.' }] };
  const rounds = [];
  const ask = async messages => {
    const asked = JSON.parse(messages.at(-1).content).ids;
    rounds.push(asked);
    assert.equal(messages[2].role, 'assistant', 'asked in the same conversation as the plan');
    if (rounds.length === 1) return { memories: [{ id: ids.surgery, links: [{ to: ids.expert, relation: 'context_for', reason: 'Why losing it hurt.' }] }] };
    return { memories: asked.map(id => (id === ids.hello ? { id, rest: 'Nothing connects to a hello.' } : { id, links: [{ to: ids.expert, relation: 'related', reason: 'Games.' }] })) };
  };
  const covered = await sleep.coverLonelyMemories(plan, library, {}, ask);
  assert.deepEqual(rounds[0].sort(), [ids.surgery, ids.steve, ids.hello].sort(), 'memories with no usable link are asked about, even if the plan named them in a link that can’t apply');
  assert.deepEqual(rounds[1].sort(), [ids.steve, ids.hello].sort(), 'the ones it skipped are asked again');
  assert.equal(covered.asked, 3);
  assert.deepEqual(covered.unanswered, []);
  assert.deepEqual(covered.plan.retires, [{ id: ids.hello, reason: 'Nothing connects to a hello.' }], 'a memory with no relative rests');
  assert.equal(covered.plan.links.length, 5, 'the plan’s links stay; the checker refuses the broken ones');

  const silent = await sleep.coverLonelyMemories(plan, library, {}, async () => ({ memories: [] }));
  assert.equal(silent.unanswered.length, 3, 'a model that answers nothing stops the asking, and the night says what went unanswered');
});
