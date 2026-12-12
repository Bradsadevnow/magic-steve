// Games into Steve's memory path: a finished game becomes a saved conversation that waits for review,
// extraction keeps only facts about Steve quoted from his own turns, and the recap is saved apart.
// Everything runs in a temporary copy of the server with an empty database, never Steve's data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('filing a game saves it for review once, out of the live chat, and extraction keeps only Steve', async (t) => {
  const root = makeTempWorkspace();
  const load = name => import(pathToFileURL(path.join(root, 'server', `${name}.mjs`)).href);
  const memory = await load('memory');
  const extraction = await load('memory-extraction');
  const { fileGame } = await load('magic/file-game');
  const previousKey = process.env.STEVE_OPENAI_API_KEY;
  const previousBrain = process.env.STEVE_BRAIN;
  process.env.STEVE_OPENAI_API_KEY = 'fixture-cloud-key';
  delete process.env.STEVE_BRAIN;
  t.after(() => {
    if (previousKey === undefined) delete process.env.STEVE_OPENAI_API_KEY; else process.env.STEVE_OPENAI_API_KEY = previousKey;
    if (previousBrain !== undefined) process.env.STEVE_BRAIN = previousBrain;
    memory.getDb().close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  memory.initMemoryStore();
  const dir = path.join(root, 'data/magic/games/2026-12-12_17-28-05_baseline');
  writeGame(dir);
  assert.throws(() => fileGame(path.join(root, 'data/magic/games/not-a-game'), { db: memory.getDb() }), /not a game record/u);

  const filed = fileGame(dir, { db: memory.getDb() });
  assert.equal(filed.alreadyFiled, false);
  assert.deepEqual(fileGame(dir, { db: memory.getDb() }), { archiveId: filed.archiveId, alreadyFiled: true });
  assert.equal(memory.getActiveStmTurns('main', -1).length, 0, 'a filed game never enters the live chat');
  const [listed] = extraction.listMemoryExchanges().exchanges;
  assert.equal(listed.name, '🃏 Won vs selesnya-landfall');
  assert.deepEqual(listed.activities, ['magic_match']);
  assert.equal(listed.status, 'unprocessed', 'nothing is extracted until Brad asks');

  const detail = extraction.getMemoryExchange(filed.archiveId);
  const steveTurn = detail.turns.find(turn => turn.kind === 'in_game');
  const tableTurn = detail.turns.find(turn => turn.role === 'table');
  let reply;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /There is no user in a game/u);
    const { turns } = JSON.parse(body.messages[1].content);
    assert.deepEqual([...new Set(turns.map(turn => turn.speaker))].sort(), ['Steve', 'Table']);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ proposals: reply }) }, finish_reason: 'stop' }] });
  });
  const proposal = { about: 'steve', key: 'burned_himself', fact: 'Steve once aimed a burn spell at himself while meaning to hit the Mage.',
    category: 'mistake', action: 'new', targetId: null, reason: 'His reason and his move disagree.' };

  // Gemma gets quotes wrong sometimes. A bad citation or suggestion is dropped; the rest still reach Brad, exactly quoted.
  reply = [
    { ...proposal, key: 'table_quote', evidence: [{ turnId: tableTurn.id, quote: 'Select any target -> chose Steve' }] },
    { ...proposal, key: 'about_user', about: 'user', category: 'general', evidence: [{ turnId: steveTurn.id, quote: BURN_WHY }] },
    { ...proposal, evidence: [{ turnId: steveTurn.id, quote: BURN_WHY }, { turnId: steveTurn.id, quote: 'I felt like it keeps the pressure on.' }] },
  ];
  const { exchange, dropped } = await extraction.extractMemoryExchange(filed.archiveId);
  assert.equal(dropped.length, 4, 'the table quote, its empty suggestion, the user fact, and the near-miss quote');
  assert.equal(exchange.status, 'pending');
  assert.equal(exchange.proposals.length, 1);
  assert.equal(exchange.proposals[0].evidence.length, 1);
  assert.equal(exchange.proposals[0].evidence[0].quote, BURN_WHY);
  assert.equal(exchange.proposals[0].provenance, 'steve_self');
  assert.equal(exchange.proposals[0].evidence[0].activity_id, 'magic_match');
  assert.equal(memory.listActiveFacts().length, 0, 'nothing is admitted without review');
});

test('the recap is written beside the game, labelled as interpretation', async () => {
  const { writeRecap, RECAP_PROMPT } = await import(pathToFileURL(path.join(repo, 'server/magic/recap.mjs')).href);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'steve-game-')), '2026-12-12_17-28-05_baseline');
  writeGame(dir, { recap: null });
  let seen;
  const callModel = async ({ messages }) => { seen = messages; return { content: '  I won a race. ', usage: { prompt_tokens: 50, completion_tokens: 6 } }; };
  const text = await writeRecap(dir, { callModel, model: 'fake', clock: () => 0 });
  assert.equal(text, 'I won a race.');
  assert.equal(seen[0].content, RECAP_PROMPT);
  assert.match(seen[1].content, /^Table:\nTurn 3 \(Steve\):/u);
  assert.match(seen[1].content, new RegExp(`Steve:\\n1\\. ${BURN_WHY}`, 'u'));
  assert.equal(fs.readFileSync(path.join(dir, 'recap.md'), 'utf8'), 'I won a race.\n');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'recap.json'), 'utf8'));
  assert.equal(meta.kind, 'interpretation');
  assert.equal(meta.completion_tokens, 6);
  await assert.rejects(writeRecap(dir, { callModel: async () => ({ content: ' ' }) }), /empty/u);
});
