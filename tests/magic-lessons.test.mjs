// Steve's Magic lessons (Brad, 2026-12-13): four sources (the game record, his reflection, Brad's coaching, later
// play), his reads kept as beliefs, checks against the record, track records, and talking a decision through.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  sourceOf, lessonFor, lessonLine, needsGrounding, appliedPairs, judgeApplied, groundReflection,
} from '../server/magic/lessons.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a lesson\'s source comes from its category, and only his own reads are labelled as beliefs', () => {
  assert.equal(sourceOf({ category: 'instruction' }), 'coaching');
  assert.equal(sourceOf({ category: 'game_record' }), 'record');
  for (const category of ['mistake', 'tendency', 'preference', 'experience', 'reflection']) assert.equal(sourceOf({ category }), 'reflection');
  const rows = [
    { type: 'grounding', memory_id: 1, verdict: 'not_addressed' },
    { type: 'grounding', memory_id: 1, verdict: 'contradicted' },
    { type: 'applied', memory_id: 1, game: 'g1', followed: 'no', result: 'lost' },
    { type: 'applied', memory_id: 1, game: 'g1', followed: 'yes', result: 'lost' },
    { type: 'applied', memory_id: 1, game: 'g2', followed: 'yes', result: 'won' },
    { type: 'applied', memory_id: 1, game: 'g3', followed: 'not_relevant', result: 'won' },
  ];
  const mine = { id: 1, category: 'preference', fact: 'Steve values Boros Charm\'s double strike.' };
  const lesson = lessonFor(mine, rows);
  assert.deepEqual(lesson, { source: 'reflection', status: 'contradicted', games_recalled: 3, followed: 2, won_when_followed: 1, lost_when_followed: 1 });
  assert.equal(lessonLine({ ...mine, lesson }), '- You thought after a game: Steve values Boros Charm\'s double strike. (the game record contradicts this) [followed in 2 games: 1 won, 1 lost]');
  assert.equal(lessonLine({ id: 2, category: 'instruction', fact: 'Take the 4 damage.' }), '- Brad taught you: Take the 4 damage.');
  assert.equal(lessonLine({ id: 3, category: 'game_record', fact: 'He gave double strike to the Mage\'s elf.' }), '- In a past game: He gave double strike to the Mage\'s elf.');
  assert.deepEqual(needsGrounding([mine, { id: 2, category: 'instruction' }, { id: 4, category: 'mistake' }], rows).map((m) => m.id), [4],
    'coaching is never checked as a belief; a reflection is checked once');
});

test('later play: lessons shown at his decisions become pairs, judged in one call; a check against the record reasons first', async () => {
  const decisions = [
    { n: 5, decided_by: 'steve', message: 'Choose mode: Boros Charm', prompt: 'Legal choices:\n  Target creature gains double strike until end of turn. -> "2"',
      attempts: [{ result: 'ok', move: { args: { choice: '2' } }, parsed: { why: 'max damage' } }] },
    { n: 6, decided_by: 'brad', message: 'Select target' },
  ];
  const recalls = [
    { kind: 'planning', n: 1, memories: [{ id: 9, fact: 'planning only' }] },
    { kind: 'decision', n: 5, memories: [{ id: 1, fact: 'Take the 4 damage.' }] },
    { kind: 'decision', n: 6, memories: [{ id: 2, fact: 'Brad played this one.' }] },
  ];
  const pairs = appliedPairs({ recalls, decisions });
  assert.deepEqual(pairs, [{ memory_id: 1, lesson: 'Take the 4 damage.', n: 5, decision: 'Choose mode: Boros Charm',
    move: 'Target creature gains double strike until end of turn. -> "2"', why: 'max damage' }], 'only his own moves at decisions');
  const judged = await judgeApplied({ pairs, callModel: async () => ({ content: 'ok {"pairs": [{"i": 1, "reasoning": "he took double strike", "followed": "no"}]}' }) });
  assert.equal(judged[0].followed, 'no');
  let asked = null;
  const out = await groundReflection({ claim: 'I hit the Mage with Shock.', record: 'Steve cast Shock. Steve lost 2 life.',
    callModel: async ({ messages }) => { asked = messages; return { content: '{"reasoning": "Steve lost 2 life right after his own Shock", "verdict": "contradicted"}' }; } });
  assert.deepEqual(out, { verdict: 'contradicted', reasoning: 'Steve lost 2 life right after his own Shock' });
  assert.match(asked[0].content, /Write the reasoning first, then the verdict\./);
  await assert.rejects(groundReflection({ claim: 'x', record: 'y', callModel: async () => ({ content: '{"verdict": "maybe"}' }) }), /no verdict|did not return/);
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-magic-lessons-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  for (const dir of ['content/starters', 'content/debate']) fs.cpSync(path.join(repo, dir), path.join(root, dir), { recursive: true });
  return root;
}

test('talking a decision through: word for word, compressed into checked lessons, admitted with their source, then grounded', async (t) => {
  const root = workspace();
  const load = (name) => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  t.after(() => { memory.getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
  memory.initMemoryStore();
  const review = await load('magic/review');
  const checks = await load('magic/lesson-checks');
  const lessons = await load('magic/lessons');

  const game = '2026-12-13_17-01-42_memory';
  const folder = path.join(root, 'data', 'magic', 'games', game);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), `${JSON.stringify({ n: 28, turn: 3, message: 'Choose mode (selected 0 of 1, min 1): Boros Charm', decided_by: 'steve',
    prompt: 'Decision: Choose mode\nLegal choices:\n  Boros Charm deals 4 damage to target player or planeswalker. -> "0"\n  Target creature gains double strike until end of turn. -> "2"',
    choices: [{ id: '2', name: 'double strike' }], attempts: [{ result: 'ok', move: { verb: 'mtg_choose', args: { choice: '2' } }, parsed: { why: 'Double strike on Bashtronaut' } }] })}\n`);
  fs.writeFileSync(path.join(folder, 'events.jsonl'), `${JSON.stringify({ history: 'Turn 3 (Steve):\n - Steve cast Boros Charm\n - Llanowar Elves gains double strike' })}\n`);

  // A fake turn pipeline: Brad's line and Steve's answer, stored in the review's own session.
  const answers = ['I wanted the damage at first, then went for double strike.', 'Got it: no attacker can connect, so take the 4.'];
  const runTurn = async ({ message, sessionId }) => {
    memory.appendStmTurn({ sessionId, role: 'user', content: message });
    const reply = answers.shift();
    memory.appendStmTurn({ sessionId, role: 'assistant', content: reply });
    return { ok: true, response: reply };
  };
  const first = await review.reviewTalk({ game, n: 28, message: 'Why double strike there?', runTurn });
  assert.match(first.transcript[0].content, /^\(The decision under review, from the table's record: game 2026-12-13_17-01-42_memory, decision 28, game turn 3\.\nWhat you saw:\nDecision: Choose mode/u);
  assert.match(first.transcript[0].content, /What you did: chose double strike\. Your reason then: "Double strike on Bashtronaut"\.\)\n\nWhy double strike there\?$/u);
  await review.reviewTalk({ game, n: 28, message: 'Nothing of yours could connect. Take the 4 damage next time.', runTurn });
  const transcript = review.reviewTranscript(game, 28);
  assert.equal(transcript.length, 4);
  const [b1, s1, b2] = transcript.map((x) => x.id);

  const file = path.join(root, 'data', 'magic', 'lessons.jsonl');
  let snapshots = 0;
  const out = await review.closeReview({ game, n: 28, file, dir: path.join(root, 'data', 'magic', 'games'), snapshot: () => { snapshots += 1; }, admit: (o) => memory.admitFact(o),
    callModel: async () => ({ content: JSON.stringify({ lessons: [
      { reasoning: 'Brad said it outright', source: 'coaching', lesson: 'When no attacker of yours can connect, cast Boros Charm for its 4 damage.', cites: [b2] },
      { reasoning: 'Steve said why', source: 'reflection', lesson: 'Steve reached for double strike out of habit.', cites: [s1] },
      { reasoning: 'the record shows it', source: 'record', lesson: 'Steve gave Boros Charm\'s double strike to the Mage\'s Llanowar Elves.', quote: 'Llanowar Elves gains double strike' },
      { reasoning: 'made up', source: 'record', lesson: 'Steve won on turn 3.', quote: 'Steve wins the game' },
      { reasoning: 'a fifth', source: 'coaching', lesson: 'Past the limit of four.', cites: [b2] },
    ] }) }) });
  assert.equal(snapshots, 1, 'one snapshot before anything is admitted');
  assert.deepEqual(out.admitted.map((l) => l.source), ['coaching', 'reflection', 'record']);
  assert.deepEqual(out.refused.map((r) => r.reason), ['a record lesson must quote the game record word for word'], 'a fifth lesson is never read');
  // A belief must cite Steve; Brad's words can't become Steve's belief.
  const belief = review.checkLessons({ lessons: [{ reasoning: 'x', source: 'reflection', lesson: 'A belief that cites only Brad.', cites: [b1] },
    { source: 'coaching', lesson: 'No reasoning given.', cites: [b2] }] }, { transcript, record: '' });
  assert.deepEqual(belief.refused.map((r) => r.reason), ['a reflection must cite one of Steve\'s turns', 'no reasoning before the lesson']);
  const facts = out.admitted.map((l) => memory.getDb().prepare('SELECT category, provenance, source_turn_ids FROM ltm_facts WHERE id = ?').get(l.id));
  assert.deepEqual(facts.map((f) => [f.category, f.provenance]), [['instruction', 'magic_review'], ['reflection', 'magic_review'], ['game_record', 'magic_review']]);
  assert.deepEqual(JSON.parse(facts[0].source_turn_ids), [b2]);
  assert.equal(review.reviewTranscript(game, 28).length, 0, 'closed: the conversation is binned');
  assert.equal(memory.getDb().prepare('SELECT count(*) AS n FROM stm_turns WHERE id IN (?, ?, ?)').get(b1, s1, b2).n, 3, 'its rows stay, word for word');
  const ledger = lessons.readLessons(file);
  assert.deepEqual(ledger.map((r) => [r.type, r.source]), [['origin', 'coaching'], ['origin', 'reflection'], ['origin', 'record']]);

  // The reflection came from this game's review, so the grounding pass can find the game and check it.
  const reflection = out.admitted[1].id;
  assert.equal(checks.gameForMemory({ source_turn_ids: [s1] }), game);
  const record = checks.gameRecordText(game, path.join(root, 'data', 'magic', 'games'));
  assert.match(record, /Turn 3 \(Steve\):\n  - Steve cast Boros Charm\n  - Llanowar Elves gains double strike/u);
  assert.match(record, /T3 Choose mode \(selected 0 of 1, min 1\): Boros Charm: chose double strike/u);
  const run = checks.startGrounding({ file, dir: path.join(root, 'data', 'magic', 'games'),
    callModel: async () => ({ content: '{"reasoning": "the record shows double strike chosen", "verdict": "grounded"}' }) });
  for (let i = 0; i < 200 && !run.finished_at; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(run.results, [{ id: reflection, game, verdict: 'grounded' }], 'only the reflection is checked');
  const listed = checks.listLessons({ file }).find((l) => l.id === reflection);
  assert.equal(listed.lesson.status, 'grounded');
  assert.equal(listed.check.reasoning, 'the record shows double strike chosen');
});
