// The postgame, moment by moment (Brad, 2026-12-22): evidence, Steve's reflection, and lessons citing both.
// Synthetic games and a sandbox database only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pickForReflection, momentText, reflectOnUnits, reflectOnGame, savedReflectionTurns } from '../server/magic/reflection.mjs';
import { checkMomentLesson } from '../server/magic/lesson-grounding.mjs';
import { JUDGMENT_WORDS, ownWords } from '../server/magic/moments.mjs';

const moment = (id, kind, extra = {}) => ({ id, kind, turn: 5, n: 10, decisions: [10], cards: [], summary: `${kind} facts.`, facts: {}, flags: [], needs_review: false, ...extra });

test('reflection picks episodes first, leaves out marked moments, and keeps to the limit', () => {
  const moments = [moment('m1', 'life_swing'), moment('m2', 'offensive_window'), moment('m3', 'repeated_use'), moment('m4', 'spell_effect'),
    moment('m5', 'exposure', { needs_review: true, flags: [{ kind: 'harness_gap', gap: 'command_zone_question' }] }), moment('m6', 'quiet_turn')];
  const episodes = [{ id: 'e1', name: 'Tree of Redemption', moments: ['m3', 'm4'] }, { id: 'e2', name: 'Lonely', moments: ['m5', 'm1'] }];
  const units = pickForReflection({ moments, episodes }, 3);
  assert.deepEqual(units.map(u => u.id), ['e1', 'm2', 'm6'], 'episode, then by priority; an episode left with one usable moment is not an episode');
  assert.ok(!units.flatMap(u => u.moments).some(m => m.id === 'm5'));
});

test('a moment reads as the record states it: grade, unknowns, his reason in quotes, and what followed', () => {
  const text = momentText(moment('m7', 'offensive_window', { grade: 'apparent', summary: 'Offensive window on EzuriMage1: life 3, 0 untapped creatures; your legal attackers deal 12.',
    facts: { unknowns: ['EzuriMage1 held 2 cards'] }, choice: 'passed', reason: 'keep my blockers, best for survival', aftermath: { life_change: { Steve: -10, EzuriMage1: 0 } } }));
  assert.match(text, /^\[m7\] Turn 5, decision #10\. Offensive window \(apparent\)\./u);
  assert.match(text, /What the board couldn't show: EzuriMage1 held 2 cards\./u);
  assert.match(text, /Your reason then: "keep my blockers, best for survival"/u);
  assert.match(text, /Life change up to your next turn: Steve -10, EzuriMage1 0\./u);
  assert.doesNotMatch(ownWords(text), JUDGMENT_WORDS, 'his own words are quoted; ours carry no verdict');
});

test('each unit gets its own call; a reply that does not parse is recorded as skipped, never guessed', async () => {
  const units = [{ id: 'm1', moments: [moment('m1', 'exposure')], decisions: [10] }, { id: 'm2', moments: [moment('m2', 'quiet_turn')], decisions: [11] }];
  const seen = [];
  const out = await reflectOnUnits(units, { identity: 'You are Steve.', callModel: async ({ messages }) => {
    seen.push(messages);
    return seen.length === 1 ? { model: 'fixture', content: '```json\n{"reflection":"I swung everything into a board that could kill me.","stance":"change","applies_when":"their board can kill me on the crack-back"}\n```' }
      : { model: 'fixture', content: 'not json' };
  } });
  assert.equal(seen.length, 2);
  assert.match(seen[0][0].content, /^You are Steve\.\n\nThis is a moment/u);
  assert.equal(out[0].stance, 'change');
  assert.equal(out[0].applies_when, 'their board can kill me on the crack-back');
  assert.equal(out[1].skipped, 'reply did not parse');
});

test('a moment lesson needs a real, unmarked moment and a quote from his reflection on it', () => {
  const moments = new Map([['m2', moment('m2', 'offensive_window', { grade: 'apparent' })], ['m5', moment('m5', 'exposure', { needs_review: true, flags: [{ kind: 'game_failure' }] })]]);
  const learning = { moment: 'm2', when: 'an opponent is at or below my attack damage', decisionEffect: 'attack that seat', reviseIf: 'a fog or a flash blocker stops it' };
  const reflection = { turn: { kind: 'reflection', moments: ['m2'] } };
  const ok = checkMomentLesson({ learning, evidence: [reflection] }, 'g1', moments);
  assert.equal(ok.grounding.kind, 'game_premises');
  assert.equal(ok.grounding.source, 'moment');
  assert.match(ok.grounding.review.reason, /key moment m2 \(offensive_window, apparent\)/u);
  assert.match(checkMomentLesson({ learning: { ...learning, moment: 'm9' }, evidence: [reflection] }, 'g1', moments).reason, /not one/u);
  assert.match(checkMomentLesson({ learning: { ...learning, moment: 'm5' }, evidence: [{ turn: { kind: 'reflection', moments: ['m5'] } }] }, 'g1', moments).reason, /waits for Brad's review/u);
  assert.match(checkMomentLesson({ learning, evidence: [{ turn: { kind: 'moment', moments: ['m2'] } }] }, 'g1', moments).reason, /quote Steve's reflection/u);
  assert.match(checkMomentLesson({ learning: { moment: 'm2' }, evidence: [reflection] }, 'g1', moments).reason, /applicable situation/u);
});

// A small finished game: Steve passes his attack with EzuriMage1 at 3 and no blockers, then loses 10.
function writeGame(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const felothar = { id: 'p8', name: 'Felothar the Steadfast', power: '0', toughness: '5', rules: ['Each creature you control assigns combat damage equal to its toughness rather than its power.'] };
  const board = me => [{ name: 'Steve', is_you: true, life: me, hand_size: 1, battlefield: [felothar] }, { name: 'EzuriMage1', life: 3, hand_size: 2, battlefield: [] }];
  const rows = [
    { n: 1, turn: 12, context: 'T12 Combat/Declare Attackers (Steve)', message: 'Select attackers', decided_by: 'steve', choices: [{ id: 'p8', name: felothar.name, choice_type: 'attacker' }],
      visible_state: { board: board(20) }, attempts: [{ result: 'ok', parsed: { choice: 'no', why: 'I keep Felothar back to block.' }, move: { args: { choice: 'no' } } }] },
    { n: 2, turn: 13, context: 'T13 Precombat Main (Steve) YOUR_MAIN', message: 'Play spells and abilities', decided_by: 'steve', choices: [],
      visible_state: { board: board(10) }, attempts: [{ result: 'ok', parsed: { choice: 'no', why: 'nothing to do' }, move: { args: { choice: 'no' } } }] },
  ];
  fs.writeFileSync(path.join(folder, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ id: path.basename(folder), env_version: 75, deck: 'Abzan Armor (WBG)', opponent: 'cpu', opponent_deck: 'Swell the Host (GU)' }));
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ end_reason: 'player_dead', winner: 'opponent',
    terminal: { final_life: { life: [{ seat: 'Steve', life: -2 }] }, ending: { events: ['Steve lost the game due life is 0 or less'] } } }));
}

test('reflecting on a game writes evidence and interpretation apart, once, and the filed view shows both', async t => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-')), '2026-12-22_09-00-00_knowledge');
  t.after(() => fs.rmSync(path.dirname(folder), { recursive: true, force: true }));
  writeGame(folder);
  let calls = 0;
  const callModel = async () => { calls++; return { model: 'fixture', content: '{"reflection":"Ezuri was at 3 and Felothar deals 5. I held back and took 10.","stance":"change","applies_when":"a seat is at or below my damage with no blockers"}' }; };
  const first = await reflectOnGame(folder, { callModel });
  assert.equal(calls, 1);
  const evidence = JSON.parse(fs.readFileSync(path.join(folder, 'moments.json'), 'utf8'));
  const interpretation = JSON.parse(fs.readFileSync(path.join(folder, 'reflections.json'), 'utf8'));
  assert.equal(evidence.kind, 'evidence');
  assert.equal(interpretation.kind, 'interpretation');
  assert.ok(!JSON.stringify(evidence).includes('I held back and took 10'), 'his words never enter the evidence file');
  const window = evidence.moments.find(m => m.kind === 'offensive_window');
  assert.equal(window.grade, 'apparent');
  assert.deepEqual(interpretation.reflections[0].moments, [window.id]);
  assert.deepEqual(first.turns.map(turn => turn.kind), ['moment', 'reflection']);
  assert.match(first.turns[1].content, /^\(m\d+\) Ezuri was at 3/u);
  await reflectOnGame(folder, { callModel });
  assert.equal(calls, 1, 'a second run reuses what was written');
  assert.deepEqual(savedReflectionTurns(folder).map(turn => turn.content), first.turns.map(turn => turn.content));
});

test('a filed game takes the reflection once, then extraction keeps only lessons citing a moment and his reflection', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-reflect-db-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'public', 'js'), { recursive: true });
  for (const f of ['sse.js', 'card-mentions.js']) fs.copyFileSync(path.resolve('public/js', f), path.join(root, 'public/js', f));
  fs.mkdirSync(path.join(root, 'data', 'cards'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'cards', 'catalog.json'), JSON.stringify({ cards: [{ name: 'Felothar the Steadfast', identity: 'WBG' }] }));
  const load = rel => import(pathToFileURL(path.join(root, 'server', rel)).href);
  const memory = await load('memory.mjs');
  const { fileWorkshopGameExchange, appendWorkshopGameTurns } = await load('deck-memory.mjs');
  const { extractMemoryExchange, getMemoryExchange } = await load('memory-extraction.mjs');
  const { gamesDir } = await load('magic/record.mjs');
  const reflection = await load('magic/reflection.mjs');
  const env = { STEVE_JOBS_BRAIN: 'openai', STEVE_OPENAI_API_KEY: 'fixture-key' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  memory.initMemoryStore();
  t.after(() => {
    memory.closeMemoryStore();
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const game = '2026-12-22_09-00-00_knowledge';
  const deckId = 'workshop:abzan';
  const folder = path.join(gamesDir(), game);
  writeGame(folder);
  const filed = fileWorkshopGameExchange({ gameId: game, deckId, turns: [
    { role: 'user', kind: 'table', game_turn: 12, decisions: [1], content: 'Turn 12 (Steve):\nSteve was asked, in order:\n1. #1 Select attackers -> passed' },
    { role: 'assistant', kind: 'in_game', game_turn: 12, decisions: [1], content: '1. (#1) I keep Felothar back to block.' },
  ] });
  const quote = 'Ezuri was at 3 and Felothar deals 5.';
  const reflected = await reflection.reflectOnGame(folder, { callModel: async () => ({ content: `{"reflection":"${quote} I held back and took 10.","stance":"change","applies_when":"a seat is at or below my damage"}` }) });
  assert.equal(appendWorkshopGameTurns({ gameId: game, turns: reflected.turns }).added, 2);
  assert.equal(appendWorkshopGameTurns({ gameId: game, turns: reflected.turns }).added, 0, 'twice adds nothing');
  const windowId = reflected.turns[0].moments[0];

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { messages } = JSON.parse(options.body);
    assert.match(messages[0].content, /Every lesson cites exactly one moment/u);
    const { turns } = JSON.parse(messages[1].content);
    const refl = turns.find(turn => turn.kind === 'reflection');
    assert.deepEqual(refl.moments, [windowId]);
    const lesson = (key, extra) => ({ about: 'steve', key, category: 'tactics', action: 'new', reason: 'It cost the game.',
      fact: 'When a seat is at or below Steve\'s attack damage with no untapped creatures, Steve attacks it.',
      evidence: [{ turnId: refl.id, quote }],
      learning: { moment: windowId, when: 'a seat is at or below my damage with no untapped creatures', decisionEffect: 'attack that seat', reviseIf: 'a fog or a flash blocker stops it' }, ...extra });
    const inGame = turns.find(turn => turn.kind === 'in_game');
    const content = JSON.stringify({ proposals: [
      lesson('take_the_kill'),
      lesson('no_reflection', { evidence: [{ turnId: inGame.id, quote: 'I keep Felothar back to block.' }] }),
      lesson('no_moment', { learning: { when: 'x', decisionEffect: 'y', reviseIf: 'z' } }),
    ] });
    return Response.json({ model: 'fixture', choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  const { exchange, dropped } = await extractMemoryExchange(filed.exchangeId);
  assert.deepEqual(exchange.proposals.map(p => p.key ?? p.proposedKey ?? p.proposed_key).filter(Boolean).length, 1);
  assert.equal(exchange.proposals[0].grounding.source, 'moment');
  assert.equal(exchange.proposals[0].grounding.moment.id, windowId);
  assert.match(dropped.map(d => d.why).join('\n'), /must quote Steve's reflection/u);
  assert.match(dropped.map(d => d.why).join('\n'), /Cite one key moment/u);
  assert.equal(memory.reviewProposal(exchange.proposals[0].id, 'approved').ok, true, 'a moment lesson is approvable like any checked game lesson');
  assert.throws(() => appendWorkshopGameTurns({ gameId: game, turns: [{ role: 'user', kind: 'moment', content: 'late' }] }), /already extracted/u);
  assert.ok(getMemoryExchange(filed.exchangeId));
});
