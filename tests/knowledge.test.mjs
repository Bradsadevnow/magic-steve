import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

function makeTempServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-knowledge-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  let onCleanup = null;
  t.after(() => {
    try { onCleanup?.(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const load = (rel) => import(pathToFileURL(path.join(root, 'server', rel)).href);
  return { root, dataDir: path.join(root, 'data'), load, setCleanup: (fn) => { onCleanup = fn; } };
}

test('generic domain registration keeps initial MTG library genuinely empty', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { getDomainTree, listDomains, registerDomain } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());

  ensureMtgDomain({ db });
  registerDomain({ id: 'coding', label: 'Software Engineering', buckets: [{ id: 'testing', label: 'Testing', topics: [{ id: 'isolation', label: 'Test isolation' }] }] }, { db });

  const domains = listDomains({ db });
  assert.deepEqual(domains.map((d) => d.id).sort(), ['coding', 'mtg']);

  const tree = getDomainTree('mtg', { db });
  assert.equal(tree.total_nodes, 0, 'MTG starts empty');
  assert.equal(tree.buckets.length, 5);
  assert.ok(tree.buckets.some(bucket => bucket.id === 'combo'));
  assert.ok(tree.buckets.every((b) => b.count === 0 && b.topics.every((tp) => tp.unpopulated)));
});

test('knowledge ops require evidence and reason, stay atomic, and support revert', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { applyKnowledgeOp, getKnowledgeNode } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });

  assert.throws(() => applyKnowledgeOp({ op: 'establish', domain: 'mtg', topic: 'threat_preservation', principle: 'x', evidence_refs: ['g1'] }, { db }), /requires a reason/);
  assert.throws(() => applyKnowledgeOp({ op: 'establish', domain: 'mtg', topic: 'threat_preservation', principle: 'x', reason: 'because', evidence_refs: [] }, { db }), /requires evidence_refs/);
  assert.throws(() => applyKnowledgeOp({ op: 'establish', domain: 'unknown', topic: 't', principle: 'x', reason: 'r', evidence_refs: ['e1'] }, { db }), /Unknown domain/);

  const n1 = applyKnowledgeOp({
    op: 'establish', domain: 'mtg', buckets: ['aggro'], topic: 'threat_preservation',
    title: 'Threat preservation', principle: 'Attack aggressively to keep pressure.',
    reason: 'Initial postgame reflection', evidence_refs: [{ ref: 'game:1:d4', summary: 'Game 1 turn 2' }],
  }, { db });
  assert.equal(n1.revision, 1);
  assert.equal(n1.standing, 'hypothesis');

  const n2 = applyKnowledgeOp({
    op: 'contest', node_id: n1.id, reason: 'Attacking into 2/2 lost future damage',
    evidence_refs: [{ ref: 'score:game:2:d5', summary: 'Scored 1 Weak by Brad' }],
  }, { db });
  assert.equal(n2.revision, 2);
  assert.equal(n2.standing, 'contested');

  const n3 = applyKnowledgeOp({
    op: 'refine', node_id: n1.id, standing: 'supported',
    principle: 'Preserve repeatable threats when immediate damage does not justify losing future value.',
    reason: 'Coaching + replay review', evidence_refs: [{ ref: 'coach:game:2', summary: 'Brad coaching' }],
  }, { db });
  assert.equal(n3.revision, 3);
  assert.equal(n3.standing, 'supported');

  const n4 = applyKnowledgeOp({
    op: 'add_exception', node_id: n1.id, exception: 'Lethal damage or favorable combat tricks',
    reason: 'Exception from lethal puzzle', evidence_refs: [{ ref: 'game:3:d9', summary: 'Lethal attack' }],
  }, { db });
  assert.equal(n4.revision, 4);
  assert.deepEqual(n4.exceptions, ['Lethal damage or favorable combat tricks']);

  const n5 = applyKnowledgeOp({
    op: 'revert', node_id: n1.id, target_revision: 3, reason: 'Undo exception for test', source: 'operator',
  }, { db });
  assert.equal(n5.revision, 5);
  assert.deepEqual(n5.exceptions, []);

  const detail = getKnowledgeNode(n1.id, { db });
  assert.equal(detail.revisions.length, 5);
  assert.deepEqual(detail.revisions.map((r) => r.op), ['establish', 'contest', 'refine', 'add_exception', 'revert']);
});

test('merge, supersede, identify_gap, and revision-specific application tracking', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { applyKnowledgeOp, getKnowledgeNode, listKnowledge, recordApplication } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });

  const a = applyKnowledgeOp({ op: 'establish', domain: 'mtg', buckets: ['aggro'], topic: 'reach', title: 'Reach A', principle: 'Count burn', reason: 'r1', evidence_refs: ['e1'] }, { db });
  const b = applyKnowledgeOp({ op: 'establish', domain: 'mtg', buckets: ['aggro'], topic: 'reach', title: 'Reach B', principle: 'Burn face at 3', reason: 'r2', evidence_refs: ['e2'] }, { db });
  const gap = applyKnowledgeOp({ op: 'identify_gap', domain: 'mtg', buckets: ['fundamentals'], topic: 'sequencing', title: 'Land sequencing', principle: 'Unclear when to fetch tapped shockland', reason: 'Observed hesitation', evidence_refs: ['game:4:d1'] }, { db });
  assert.equal(gap.standing, 'gap');

  recordApplication({ node_id: b.id, revision: 1, domain: 'mtg', ref_id: 'game:4:d8', retrieved: 1, applied: 1, adhered: 1, outcome: 'won' }, { db });
  recordApplication({ node_id: b.id, revision: 1, domain: 'mtg', ref_id: 'game:5:d6', retrieved: 1, applied: 1, adhered: 0, outcome: 'lost' }, { db });

  const merged = applyKnowledgeOp({ op: 'merge', node_id: a.id, target_id: b.id, reason: 'Same reach concept', evidence_refs: ['sleep:1'] }, { db });
  assert.equal(merged.source.standing, 'superseded');
  assert.equal(merged.source.merged_into, b.id);
  assert.equal(merged.target.revision, 2);

  const active = listKnowledge({ domain: 'mtg' }, { db });
  assert.equal(active.length, 2, 'superseded node hidden by default');
  const bDetail = getKnowledgeNode(b.id, { db });
  assert.equal(bDetail.track_record.applied, 2);
  assert.equal(bDetail.track_record.adherence_pct, 50);
  assert.equal(bDetail.applications[0].revision, 1);
});

test('knowledge state is included in snapshots and restores cleanly', async (t) => {
  const { dataDir, load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { applyKnowledgeOp, listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { restoreSnapshot, takeSnapshot } = await load('memory-snapshots.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });

  const n = applyKnowledgeOp({ op: 'establish', domain: 'mtg', buckets: ['fundamentals'], topic: 'tempo', title: 'Tempo', principle: 'Spend mana every turn', reason: 'r1', evidence_refs: ['e1'] }, { db });

  const snap = takeSnapshot({ dataDir, db, label: 'with-knowledge' });
  applyKnowledgeOp({ op: 'supersede', node_id: n.id, reason: 'Replaced', evidence_refs: ['e2'] }, { db });
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 0);

  closeMemoryStore();
  restoreSnapshot({ dataDir, name: snap.name });
  const reopened = initMemoryStore();
  const restored = listKnowledge({ domain: 'mtg' }, { db: reopened });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, n.id);
});

test('Phase 3-5: evidence admission, domain-aware recall, and sleep consolidation', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { getKnowledgeNode, listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { listKnowledgeProposals, reviewKnowledgeProposal } = await load('knowledge-proposals.mjs');
  const { buildMtgKnowledgeQuery, recallKnowledge } = await load('knowledge-recall.mjs');
  const { consolidateDomainKnowledge } = await load('knowledge-sleep.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });

  const fakeEstablish = async () => ({
    content: JSON.stringify({
      ops: [
        {
          op: 'establish',
          buckets: ['aggro'],
          topic: 'threat_preservation',
          title: 'Threat preservation',
          principle: 'Preserve repeatable creatures when immediate damage does not justify losing future value.',
          conditions: 'When opponent has a superior blocker',
          exceptions: ['Lethal damage'],
          standing: 'supported',
          reason: 'Coaching on Hired Claw',
          evidence_refs: ['score:g1:d4'],
        },
        {
          op: 'establish',
          buckets: ['aggro'],
          topic: 'reach',
          title: 'Bogus unreferenced op',
          principle: 'Should be rejected',
          reason: 'No valid ref',
          evidence_refs: ['invented:ref'],
        },
      ],
    }),
  });

  const adm = await consolidateDomainKnowledge({
    domain: 'mtg',
    evidence: [{ ref: 'score:g1:d4', summary: 'Brad scored 1 Weak: saved Hired Claw instead of suiciding', stance: 'supporting' }],
    callModel: fakeEstablish,
    db,
  });
  assert.equal(adm.proposed.length, 1);
  assert.equal(adm.rejected.length, 1, 'ungrounded op rejected');
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 0, 'a new principle waits for Brad');
  const [establish] = listKnowledgeProposals({ domain: 'mtg' }, { db });
  const approved = reviewKnowledgeProposal(establish.id, 'approved', { db });
  assert.equal(approved.status, 'approved');
  assert.equal(getKnowledgeNode(approved.node_id, { db }).standing, 'hypothesis', 'born a hypothesis even when proposed as supported');

  const q = buildMtgKnowledgeQuery({
    p: {
      message: 'Declare attackers',
      board: [
        { name: 'Steve', is_you: true, life: 20, hand: [{ name: 'Hired Claw' }] },
        { name: 'Mage', is_you: false, life: 12 },
      ],
      choices: [{ id: 'p5', name: 'Hired Claw', choice_type: 'attacker' }],
    },
  });
  assert.equal(q.domain, 'mtg');
  assert.ok(q.topics.includes('threat_preservation'));

  const rec = recallKnowledge(q, { db });
  assert.equal(rec.nodes.length, 1);
  assert.equal(rec.details[0].id, rec.nodes[0].id);
  assert.ok(rec.details[0].matchedTopics.includes('threat_preservation'));
  assert.match(rec.rendered, /Threat preservation/);
  assert.match(rec.rendered, /Exceptions: Lethal damage/);

  const nodeId = approved.node_id;
  const sleepOut = await consolidateDomainKnowledge({
    domain: 'mtg',
    evidence: [{ ref: 'game:2:d7', summary: 'Favorable combat trick made the attack worth it', stance: 'supporting' }],
    callModel: async () => ({
      content: JSON.stringify({
        ops: [{ op: 'add_exception', node_id: nodeId, exception: 'Favorable combat tricks', reason: 'Game 2 combat trick', evidence_refs: ['game:2:d7'] }],
      }),
    }),
    db,
  });
  assert.deepEqual([sleepOut.attached.length, sleepOut.proposed.length], [1, 1], 'the evidence attaches; the exception is proposed');
  const attached = getKnowledgeNode(nodeId, { db });
  assert.deepEqual(attached.exceptions, ['Lethal damage'], 'an exception changes where it applies, so it waits for review');
  assert.equal(attached.evidence_refs.find(r => r.ref === 'game:2:d7').stance, 'contradictory');
  const [exception] = listKnowledgeProposals({ domain: 'mtg' }, { db });
  assert.equal(reviewKnowledgeProposal(exception.id, 'approved', { db }).status, 'approved');
  const updated = getKnowledgeNode(nodeId, { db });
  assert.equal(updated.revision, attached.revision + 1);
  assert.deepEqual(updated.exceptions, ['Lethal damage', 'Favorable combat tricks']);
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 1);
});

test('unified consolidation: incremental processing, failure isolation, and unscored hypothesis learning', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { consolidateDomainKnowledge, resolveActiveDomain } = await load('knowledge-sleep.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });

  assert.equal(resolveActiveDomain({ db }), 'mtg');
  assert.throws(() => resolveActiveDomain({ domain: 'nonexistent', db }), /not registered/);

  const unscored = [
    { ref: 'exchange:1:record:0', authority: 'authoritative_record', summary: 'Game 1: Steve won on turn 4 with Boros Charm.' },
    { ref: 'exchange:1:steve:1', authority: 'steve_interpretation', summary: 'I held Boros Charm until opponent tapped out.' },
  ];

  // Failure isolation: if model call fails, nothing is committed or marked processed.
  await assert.rejects(() => consolidateDomainKnowledge({
    evidence: unscored,
    callModel: async () => { throw new Error('model offline'); },
    db,
  }), /model offline/);
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 0);

  // Subsequent run processes the exact same unscored evidence and establishes a hypothesis.
  let calls = 0;
  const r1 = await consolidateDomainKnowledge({
    evidence: unscored,
    runId: 1,
    callModel: async () => {
      calls += 1;
      return {
        content: JSON.stringify({
          ops: [{
            op: 'establish', buckets: ['aggro'], topic: 'reach',
            title: 'Timing burn spells',
            principle: 'Hold instant-speed burn until the opponent taps out when not racing.',
            standing: 'hypothesis',
            reason: 'Unscored game 1 win',
            evidence_refs: ['exchange:1:record:0', 'exchange:1:steve:1'],
          }],
        }),
      };
    },
    db,
  });
  assert.equal(calls, 1);
  assert.equal(r1.proposed.length, 1);
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 0, 'proposed, not applied');

  // Re-running with the same evidence skips it completely (no duplicate reinforcement).
  const r2 = await consolidateDomainKnowledge({
    evidence: unscored,
    runId: 2,
    callModel: async () => { calls += 1; return { content: '{"ops":[]}' }; },
    db,
  });
  assert.equal(calls, 1, 'already-processed evidence was skipped');
  assert.equal(r2.processedCount, 0);
});

test('evidence is consumed only when a knowledge update commits', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { consolidateDomainKnowledge } = await load('knowledge-sleep.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });
  const evidence = [
    { ref: 'exchange:1:record:0', authority: 'authoritative_record', summary: 'Game 1: Steve won racing with fliers.' },
    { ref: 'exchange:1:steve:1', authority: 'steve_interpretation', summary: 'I raced instead of blocking.' },
  ];
  (await load('knowledge-proposals.mjs')).ensureKnowledgeProposals(db);
  const processed = () => db.prepare('SELECT count(*) n FROM knowledge_processed_evidence').get().n;
  const establish = (refs = ['exchange:1:record:0']) => ({ op: 'establish', buckets: ['aggro'], topic: 'reach', title: 'Race with fliers',
    principle: 'Race in the air when the ground is stalled.', standing: 'hypothesis', reason: 'Game 1', evidence_refs: refs });
  const reply = (content, finishReason = 'stop') => async () => ({ content, finishReason });

  await assert.rejects(consolidateDomainKnowledge({ evidence, callModel: reply('I think racing is good!'), db }), /could not be read/u);
  await assert.rejects(consolidateDomainKnowledge({ evidence, callModel: reply('{"ops":[{"op":"establ', 'length'), db }), /could not be read/u);
  await assert.rejects(consolidateDomainKnowledge({ evidence, callModel: reply(JSON.stringify({ ops: [establish(['made:up'])] })), db }),
    /None of the model’s 1 knowledge change/u, 'every change rejected is a failed answer');
  assert.equal(processed(), 0, 'nothing consumed by an unreadable, cut-off, or all-rejected reply');

  // A crash after the changes apply but before the marks land rolls the whole update back.
  db.exec("CREATE TRIGGER fail_mark BEFORE INSERT ON knowledge_processed_evidence BEGIN SELECT RAISE(ABORT, 'disk hiccup'); END");
  await assert.rejects(consolidateDomainKnowledge({ evidence, callModel: reply(JSON.stringify({ ops: [establish()] })), db }), /disk hiccup/u);
  assert.equal(db.prepare('SELECT count(*) n FROM knowledge_proposals').get().n, 0, 'the staged proposal rolled back with the failed mark');
  assert.equal(listKnowledge({ domain: 'mtg' }, { db }).length, 0);
  assert.equal(processed(), 0);
  db.exec('DROP TRIGGER fail_mark');

  const ok = await consolidateDomainKnowledge({ evidence, maxEvidence: 1, callModel: reply(JSON.stringify({ ops: [establish()] })), db });
  assert.deepEqual([ok.proposed.length, ok.processedCount, ok.remaining], [1, 1, 1], 'one item a call here; the other waits');
  const quiet = await consolidateDomainKnowledge({ evidence, callModel: reply('{"ops":[]}'), db });
  assert.equal(quiet.processedCount, 1, 'a clean "nothing to learn" consumes its evidence');
  assert.equal(processed(), 2);
});

test('a disagreeing game contests a settled principle instead of rewriting it, and Steve sees both sides', async (t) => {
  const { load, setCleanup } = makeTempServer(t);
  const { closeMemoryStore, initMemoryStore } = await load('memory.mjs');
  const { applyKnowledgeOp, getKnowledgeNode, listKnowledge } = await load('knowledge.mjs');
  const { ensureMtgDomain } = await load('knowledge-domains/mtg.mjs');
  const { consolidateDomainKnowledge } = await load('knowledge-sleep.mjs');
  const { listKnowledgeProposals, reviewKnowledgeProposal } = await load('knowledge-proposals.mjs');
  const approveAll = () => listKnowledgeProposals({ domain: 'mtg' }, { db }).map(p => reviewKnowledgeProposal(p.id, 'approved', { db }).status);
  const { renderKnowledgeBlock } = await load('knowledge-recall.mjs');
  const db = initMemoryStore();
  setCleanup(() => closeMemoryStore());
  ensureMtgDomain({ db });
  const node = applyKnowledgeOp({ op: 'establish', domain: 'mtg', buckets: ['aggro'], topic: 'reach', title: 'Hold removal',
    principle: 'Hold removal for the real threat.', standing: 'supported', reason: 'Two wins', evidence_refs: ['g1', 'g2'] }, { db });
  const run = (ops, evidence) => consolidateDomainKnowledge({ evidence, callModel: async () => ({ content: JSON.stringify({ ops }) }), db });

  const loss = [{ ref: 'g3', authority: 'authoritative_record', summary: 'Held removal and lost to a flier.' }];
  await assert.rejects(run([{ op: 'refine', node_id: node.id, principle: 'Use removal at once.', reason: 'Game 3', evidence_refs: ['g3'] }], loss),
    /None of the model’s 1/u, 'a lone game cannot rewrite a supported principle');
  assert.equal(getKnowledgeNode(node.id, { db }).principle, 'Hold removal for the real threat.');

  await run([{ op: 'contest', node_id: node.id, reason: 'Held removal and lost to a flier', evidence_refs: ['g3'] }], loss);
  assert.equal(getKnowledgeNode(node.id, { db }).standing, 'supported', 'the losing game attaches against it; the contest waits for Brad');
  assert.deepEqual(approveAll(), ['approved']);
  await run([{ op: 'reinforce', node_id: node.id, reason: 'Held removal and won', evidence_refs: ['g4'] }],
    [{ ref: 'g4', authority: 'authoritative_record', summary: 'Held removal for the bomb and won.' }]);
  const [kept] = listKnowledge({ domain: 'mtg' }, { db });
  assert.equal(kept.standing, 'contested', 'later support does not erase the disagreement');
  assert.equal(kept.principle, 'Hold removal for the real threat.');
  assert.deepEqual(kept.tension, { supporting: 3, contradicting: 1, reason: 'Held removal and lost to a flier' });
  assert.match(renderKnowledgeBlock([kept]), /Evidence: 3 for, 1 against\. Against: Held removal and lost to a flier\. Weigh both/u);

  const coaching = [{ ref: 'coach:1', authority: 'human_coaching', summary: 'Brad: hold it unless a flier is racing you.' }];
  await run([{ op: 'refine', node_id: node.id, conditions: 'Unless a flier is racing you.', reason: 'Brad settled it', evidence_refs: ['coach:1'] }], coaching);
  assert.deepEqual(approveAll(), ['approved']);
  assert.equal(getKnowledgeNode(node.id, { db }).conditions, 'Unless a flier is racing you.', 'Brad’s coaching can refine it');
});
