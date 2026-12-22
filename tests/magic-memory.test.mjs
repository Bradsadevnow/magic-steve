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
  assert.equal(game.title, '🏆 Won vs selesnya-landfall', 'its name says how it went');
  assert.deepEqual(game.turns.map(turn => `${turn.role}/${turn.kind}`),
    ['table/table', 'assistant/in_game', 'table/table', 'table/result'], 'his postgame note is read from the reflections, not filed as a turn');
  const [turn3, mine] = game.turns;
  assert.match(turn3.content, /^Turn 3 \(Steve\):\n- Steve cast Burst Lightning\n- Steve lost 2 life\n- Mage lost 3 life/u);
  // The table shows the move in card names, so a reason that names the Mage beside a move at Steve can be caught.
  assert.match(turn3.content, /1\. #1 Select any target -> chose Steve\n2\. #3 Select attackers -> attacked with everything/u);
  assert.equal(mine.content, `1. (#1) ${BURN_WHY}\n2. (#3) ${ATTACK_WHY}`, 'auto-passes are not Steve speaking');
  assert.deepEqual(mine.decisions, [1, 3], 'his turn names the decision records it covers');
  assert.equal(describeMove({ attempts: [{ result: 'ok', move: { verb: 'mtg_pass', args: { passed: true } } }] }), 'passed');
});

test('talk at the table: a live session binned at filing, and Brad’s coaching filed apart from the Table and from Steve', async (t) => {
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  delete process.env.STEVE_OPENAI_API_KEY;
  process.env.STEVE_BRAIN = 'local';
  const root = makeTempWorkspace();
  const ADVICE = 'Save your burn for their creatures, not your own face.';
  const ANSWER = 'Got it. Burn goes at their side of the table from now on.';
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
        ? { reaction: 'assured', intensity: 2, keywords: ['burn'], situation: 'coached' }
        : /There is no user in a game/u.test(system) ? { proposals: extractionReply }
          : { response: system.includes('Table talk') ? ANSWER : 'I learned to aim my burn.', title: 'Coached', affect_shift: {} };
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
  const { talkAtTable, liveSessionFor } = await load('magic/table-talk');
  const { createGameLearning } = await load('game-learning');
  const { readLearning } = await load('magic/learn');
  const { COACH_PREFIX } = await load('magic/file-game');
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

  const id = '2026-12-13_10-00-00_baseline';
  const dir = path.join(root, 'data/magic/games', id);
  writeGame(dir);
  // During the game: Brad talks, through the whole pipeline, in the game's live session.
  const said = await talkAtTable({ id, game: { deck: 'boros-aggro', opponent_deck: 'selesnya-landfall', mode: 'baseline', run_mode: 'coaching' },
    message: ADVICE, table: 'T3 Precombat Main (Steve)\nYou: 18 life', runTurn: runGovernedTurn });
  assert.equal(said.reply, ANSWER);
  const talkCall = seen.find(call => call.system.includes('Current activity for this reply: Table talk'));
  assert.ok(talkCall, 'Steve answered inside the Table talk activity');
  assert.match(talkCall.messages.at(-1).content, /^\(The table right now, from the game engine\)\n\nT3 Precombat Main[\s\S]*\n\n---\n\nBrad: /u);
  assert.equal(memory.getActiveStmTurns(liveSessionFor(id), -1).length, 3, 'the activity starting, Brad, Steve');
  fs.writeFileSync(path.join(dir, 'coach.jsonl'), [
    { who: 'brad', text: ADVICE, turn: 3, decision_n: 1 }, { who: 'steve', text: ANSWER, turn: 3, decision_n: 1 },
  ].map(row => JSON.stringify(row)).join('\n'));

  // Filing is the lifecycle's first stage: it bins the live talk and files Brad's words as their own turns.
  const learning = createGameLearning({ callModel: async () => { throw new Error('filing asks no model'); } });
  const status = await learning.learn(id, { through: 'filed' });
  assert.equal(status.stage, 'filed', status.failed?.error);
  assert.equal(memory.getActiveStmTurns(liveSessionFor(id), -1).length, 0, 'the live talk is binned at filing');
  const detail = extraction.getMemoryExchange(readLearning(dir).stages.filed.exchangeId);
  assert.deepEqual(detail.turns.map(turn => turn.kind), ['table', 'in_game', 'coach', 'coach_reply', 'table', 'result']);
  const coachTurn = detail.turns.find(turn => turn.kind === 'coach');
  assert.equal(coachTurn.text, `${COACH_PREFIX} ${ADVICE}`);
  assert.equal(detail.turns.find(turn => turn.kind === 'coach_reply').role, 'assistant');
  assert.equal(detail.turns.find(turn => turn.kind === 'table').role, 'user');
});
