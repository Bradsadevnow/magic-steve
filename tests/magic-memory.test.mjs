// Games into Steve's memory path: a finished game becomes a saved conversation that waits for review,
// extraction keeps only facts about Steve quoted from his own turns, and the postgame is a real chat turn.
// Everything runs in a temporary copy of the server with an empty database, never Steve's data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-magic-memory-'));
  fs.cpSync(path.join(repo, 'server'), path.join(root, 'server'), { recursive: true });
  for (const dir of ['content/starters', 'content/debate']) fs.cpSync(path.join(repo, dir), path.join(root, dir), { recursive: true });
  fs.mkdirSync(path.join(root, 'public/js'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'public/js/sse.js'), path.join(root, 'public/js/sse.js'));
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

const BURN_WHY = 'Targeting the Mage keeps the pressure on.';
const ATTACK_WHY = 'Attacking with everything maximizes pressure.';

function writeGame(dir, { winner = 'steve', recap = 'I raced well but burned myself once by mistake.' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const jsonl = rows => `${rows.map(row => JSON.stringify(row)).join('\n')}\n`;
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: path.basename(dir), mode: 'baseline', opponent: 'cpu', opponent_deck: 'selesnya-landfall', deck: 'boros-aggro' }));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ end_reason: 'game_over', winner }));
  const ok = (args, why, verb = 'mtg_choose') => [{ parsed: { choice: 'x', why }, move: { verb, args }, result: 'ok' }];
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), jsonl([
    { n: 1, turn: 3, message: 'Select any target', decided_by: 'steve', outcome: 'chose',
      choices: [{ id: 'p2', name: 'Steve' }, { id: 'p1', name: 'Mage' }], attempts: ok({ choice: 'p2' }, BURN_WHY) },
    { n: 2, turn: 3, message: 'Play instants and activated abilities', decided_by: 'auto', outcome: 'auto_passed', choices: [], attempts: [] },
    { n: 3, turn: 3, message: 'Select attackers', decided_by: 'steve', outcome: 'chose',
      choices: [{ id: 'p13', name: 'Emberheart Challenger' }], attempts: ok({ attackers: 'all' }, ATTACK_WHY) },
  ]));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), jsonl([
    { history: 'No game events recorded yet.' },
    { history: 'Turn 3 (Steve):\n    - Steve cast Burst Lightning\n    - Steve lost 2 life\n' },
    { history: '    - Mage lost 3 life\nTurn 4 (Mage):\n    - Mage cast Llanowar Elves\n' },
  ]));
  if (recap) fs.writeFileSync(path.join(dir, 'recap.md'), `${recap}\n`);
}

test('a game reads as table turns of evidence and Steve turns of his own words', async () => {
  const { gameConversation, describeMove } = await import(pathToFileURL(path.join(repo, 'server/magic/file-game.mjs')).href);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'steve-game-')), '2026-12-12_17-28-05_baseline');
  writeGame(dir);
  const game = gameConversation(dir);
  assert.equal(game.title, '🃏 Won vs selesnya-landfall');
  assert.deepEqual(game.turns.map(turn => `${turn.role}/${turn.kind}`),
    ['table/table', 'assistant/in_game', 'table/table', 'table/result', 'assistant/recap']);
  const [turn3, mine] = game.turns;
  assert.match(turn3.content, /^Turn 3 \(Steve\):\n- Steve cast Burst Lightning\n- Steve lost 2 life\n- Mage lost 3 life/u);
  // The table shows the move in card names, so a reason that names the Mage beside a move at Steve can be caught.
  assert.match(turn3.content, /1\. Select any target -> chose Steve\n2\. Select attackers -> attacked with everything/u);
  assert.equal(mine.content, `1. ${BURN_WHY}\n2. ${ATTACK_WHY}`, 'auto-passes are not Steve speaking');
  assert.equal(describeMove({ attempts: [{ result: 'ok', move: { verb: 'mtg_pass', args: { passed: true } } }] }), 'passed');
});

test('the postgame is a real turn: mood, recall, trace and receipt, then saved for review with Steve-only extraction', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const root = makeTempWorkspace();
  // One fake Gemma for the whole pipeline: the appraisal, Steve's reply, and the extraction, told apart by their prompts.
  const RECAP = 'I raced hard, but I burned myself once when I meant to hit the Mage. Attacking with everything won it.';
  let extractionReply = [];
  const seen = [];
  const mockModel = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const system = body.messages[0].content;
      seen.push({ system, messages: body.messages });
      const content = system.startsWith('Appraise how Steve')
        ? { reaction: 'surging', intensity: 4, secondary_reaction: 'assured', keywords: ['burn spell target', 'attacking with everything'], situation: 'won a race' }
        : /There is no user in a game/u.test(system) ? { proposals: extractionReply }
          : { response: RECAP, title: 'The race I won', affect_shift: { momentum: 0.1, confidence: 0.05 } };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }], model: 'mock-gemma' }));
    });
  });
  await new Promise(resolve => mockModel.listen(0, '127.0.0.1', resolve));
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const affect = await load('affect');
  const extraction = await load('memory-extraction');
  const { runGovernedTurn } = await load('turn');
  const { debriefGame, sessionFor } = await load('magic/debrief');
  t.after(() => {
    mockModel.close();
    if (previousKey !== undefined) process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain === undefined) delete process.env.STEVE_BRAIN; else process.env.STEVE_BRAIN = previousBrain;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  memory.saveLlmConfig({ baseUrl: `http://127.0.0.1:${mockModel.address().port}/v1`, model: 'mock-gemma' });
  affect.initAffect();
  // A memory from an earlier game, for recall to find.
  const earlier = memory.admitFact({ key: 'attacks_all_in', fact: 'Steve likes attacking with everything to keep the pressure on.',
    category: 'tendency', provenance: 'steve_self' });
  const momentumBefore = affect.getAffectState().momentum;

  const id = '2026-12-12_17-28-05_baseline';
  const dir = path.join(root, 'data/magic/games', id);
  writeGame(dir, { recap: null });
  await assert.rejects(debriefGame(path.join(root, 'data/magic/games/not-a-game'), { runTurn: runGovernedTurn }), /not a game record/u);

  const filed = await debriefGame(dir, { runTurn: runGovernedTurn });
  assert.equal(filed.alreadyFiled, false);
  assert.equal(filed.recap, RECAP);
  assert.equal(filed.reaction, 'surging', 'the appraisal registered');
  assert.deepEqual(await debriefGame(dir, { runTurn: runGovernedTurn }), { archiveId: filed.archiveId, alreadyFiled: true });

  // What the model saw: the Table's game record as the other speaker, his reasons as his own lines, his memory recalled.
  const reply = seen.find(call => call.system.includes('Current activity for this reply: Magic match'));
  assert.ok(reply, 'Steve answered inside the Magic match activity');
  assert.match(reply.system, /The other speaker is the Table/u);
  assert.match(reply.system, /Steve likes attacking with everything/u, 'recall brought back the earlier game');
  // [Activity event], Table turn 3, Steve's reasons, Table turn 4 (he wasn't asked anything), the result and question.
  assert.deepEqual(reply.messages.slice(1).map(m => m.role), ['user', 'user', 'assistant', 'user', 'user']);
  assert.match(reply.messages[1].content, /^\[Activity event\] Started activity — Magic match/u);
  assert.match(reply.messages.at(-1).content, /^Game over: Steve won/u);

  // What a chat turn leaves behind, a game's postgame now leaves too.
  const trace = memory.getDb().prepare('SELECT * FROM behavior_turns WHERE session_id = ?').get(sessionFor(id));
  assert.ok(trace, 'a behavior trace for the nerd stats');
  const receipt = memory.getRecentReceipts(5).find(item => item.kind === 'chat_turn' && item.speaker === 'Table');
  assert.deepEqual(receipt.recalledFactIds, [earlier.id], 'the receipt names what he recalled');
  assert.ok(affect.getAffectState().momentum > momentumBefore, 'a win lifts his momentum');
  const recapMeta = JSON.parse(fs.readFileSync(path.join(dir, 'recap.json'), 'utf8'));
  assert.equal(recapMeta.via, 'turn_pipeline');
  assert.deepEqual(recapMeta.recalled_fact_ids, [earlier.id]);
  assert.equal(memory.getActiveStmTurns(sessionFor(id), -1).length, 0, 'the postgame is saved, not left open');
  assert.equal(memory.getActiveStmTurns('main', -1).length, 0, 'the main chat is untouched');

  const [listed] = extraction.listMemoryExchanges().exchanges;
  assert.deepEqual(listed.activities, ['magic_match']);
  assert.equal(listed.status, 'unprocessed', 'nothing is extracted until Brad asks');
  const detail = extraction.getMemoryExchange(filed.archiveId);
  assert.deepEqual(detail.turns.map(turn => turn.kind),
    ['event', 'table', 'in_game', 'table', 'result', 'recap']);
  const steveTurn = detail.turns.find(turn => turn.kind === 'in_game');
  const recapTurn = detail.turns.find(turn => turn.kind === 'recap');
  const tableTurn = detail.turns.find(turn => turn.kind === 'table');
  assert.equal(tableTurn.role, 'user');

  const proposal = { about: 'steve', key: 'burned_himself', fact: 'Steve once aimed a burn spell at himself while meaning to hit the Mage.',
    category: 'mistake', action: 'new', targetId: null, reason: 'His reason and his move disagree.' };
  // Gemma gets quotes wrong sometimes. A bad citation or suggestion is dropped; the rest still reach Brad, exactly quoted.
  extractionReply = [
    { ...proposal, key: 'table_quote', evidence: [{ turnId: tableTurn.id, quote: 'Select any target -> chose Steve' }] },
    { ...proposal, key: 'about_user', about: 'user', category: 'general', evidence: [{ turnId: steveTurn.id, quote: BURN_WHY }] },
    { ...proposal, evidence: [{ turnId: steveTurn.id, quote: BURN_WHY }, { turnId: recapTurn.id, quote: 'I burned myself once when I meant to hit the Mage.' }] },
    // A fresh fact labelled as support for a memory that doesn't exist is kept as a new suggestion.
    { ...proposal, key: 'all_in', fact: 'Steve won a race by attacking with everything.', category: 'experience', action: 'support', targetId: 999,
      evidence: [{ turnId: steveTurn.id, quote: ATTACK_WHY }, { turnId: steveTurn.id, quote: 'I felt like it keeps the pressure on.' }] },
  ];
  const { exchange, dropped } = await extraction.extractMemoryExchange(filed.archiveId);
  const extractCall = seen.findLast(call => /There is no user in a game/u.test(call.system));
  const { turns } = JSON.parse(extractCall.messages[1].content);
  assert.deepEqual([...new Set(turns.map(turn => turn.speaker))].sort(), ['Activity', 'Steve', 'Table'], 'the Table is never "User"');
  assert.equal(dropped.length, 4, 'the table quote, its empty suggestion, the user fact, and the near-miss quote');
  assert.equal(exchange.status, 'pending');
  assert.deepEqual(exchange.proposals.map(item => [item.action, item.evidence.length]), [['new', 2], ['new', 1]]);
  assert.ok(exchange.proposals.every(item => item.provenance === 'steve_self'));
  assert.equal(exchange.proposals[0].evidence[0].activity_id, 'magic_match');
  assert.equal(memory.listActiveFacts().length, 1, 'nothing is admitted without review');
});
