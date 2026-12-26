import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTableWarden, nomination } from '../server/magic/table-boundary.mjs';
import {
  systemPrompt, assembleDecisionSystemPrompt, renderDecision, altCostCheck, parseReply, validateReply, fallbackMove, onlyPass, passIsLegal, defaultSplit,
} from '../server/magic/decide.mjs';
import { parseRpcBody } from '../server/magic/bridge.mjs';
import { createGameRecord, readGames } from '../server/magic/record.mjs';
import { playGame, finishTotals, decideWinner } from '../server/magic/play.mjs';
import { planningSystemPrompt } from '../server/magic/decide.mjs';
import { summarize } from '../server/magic/summarize.mjs';

test('Commander keeps the legal choice and JSON instructions with either primer line ending', (t) => {
  const read = fs.readFileSync;
  const lf = read(new URL('../server/magic/prompts/primer.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const mock = t.mock.method(fs, 'readFileSync', (file, ...args) => String(file).endsWith('primer.md')
    ? lf.replace(/\n/g, '\r\n') : read(file, ...args));
  const windows = systemPrompt('knowledge', { commander: true });
  mock.mock.restore();
  t.mock.method(fs, 'readFileSync', (file, ...args) => String(file).endsWith('primer.md') ? lf : read(file, ...args));
  assert.equal(windows, systemPrompt('knowledge', { commander: true }));
  assert.match(windows, /Each legal choice ends with its answer in quotes/);
  assert.match(windows, /At a mulligan prompt, follow the stated hand size and cost/);
  assert.match(windows, /Reply with ONE JSON object and nothing else/);
});

// ---- fixtures ----------------------------------------------------------------

const board = [
  { name: 'Steve', is_you: true, life: 20, library_size: 53, hand_size: 2, hand: [
    { id: 'p3', name: 'Burst Lightning', mana_cost: '{R}', rules: ['{this} deals 2 damage to any target.'], playable: true },
    { id: 'p8', name: 'Rockface Village', is_land: true, rules: ['{T}: Add {C}.', ': ', 'ICON_BADnope'] },
  ], battlefield: [] },
  { name: 'Mage', is_you: false, life: 20, library_size: 53, hand_size: 7, battlefield: [] },
];

const D = {
  start: { action_pending: true, action_type: 'GAME_TARGET', message: 'Select a starting player', response_type: 'index', required: true, can_cancel: false, context: 'T1 ()', board,
    choices: [{ id: 'p1', index: 0, name: 'Steve', is_you: true }, { id: 'p2', index: 1, name: 'Mage' }] },
  mulligan: { action_pending: true, action_type: 'GAME_ASK', message: 'Mulligan down to 6 cards?', response_type: 'boolean', required: true, can_cancel: false, context: 'T1 ()', board, choices: [] },
  land: { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T1 Precombat Main (Steve) YOUR_MAIN', board,
    choices: [{ id: 'p8', index: 0, name: 'Rockface Village', action: 'land' }] },
  // What the bridge really sends when nothing is playable: a GAME_SELECT with response_type boolean.
  empty: { action_pending: true, action_type: 'GAME_SELECT', message: 'Play instants and activated abilities', response_type: 'boolean', context: 'T1 Precombat Main (Steve)', board, choices: [] },
  burst: { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T2 Precombat Main (Steve) YOUR_MAIN', board,
    choices: [{ id: 'p3', index: 0, name: 'Burst Lightning', action: 'cast', mana_cost: '{R}' }] },
  again: { action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select', context: 'T3 Precombat Main (Steve) YOUR_MAIN', board,
    choices: [{ id: 'p3', index: 0, name: 'Burst Lightning', action: 'cast', mana_cost: '{R}' }] },
  over: { game_over: true },
};

/** A bridge that walks a script of decisions and refuses moves the script says to refuse. */
function fakeBridge(script, { refuse = () => null, startErrors = 0 } = {}) {
  let i = 0;
  let errors = startErrors;
  let logPulls = 0;
  const calls = [];
  return {
    calls,
    async call(name, args) {
      calls.push([name, args]);
      if (name === 'pass_priority') {
        if (errors > 0) { errors--; return { error: 'no game yet' }; }
        return script[i];
      }
      if (name === 'choose_action') {
        const why = refuse(script[i], args);
        if (why) return { success: false, error: why };
        i++;
        return script[i];
      }
      // Like the real bridge, it disconnects once the game is over: evidence must be pulled live.
      if (script[i]?.game_over && (name === 'get_game_history' || name === 'get_game_log') && logPulls > 3) throw new Error('bridge gone');
      if (name === 'get_game_history') return args?.cursor != null ? { history: '', cursor: args.cursor, event_count: 0 } : { history: 'T1: Steve played Rockface Village', cursor: 1, event_count: 1 };
      if (name === 'get_game_log') { logPulls++; return { log: `line ${logPulls}\n`, cursor: logPulls }; }
      return {};
    },
  };
}

function fakeModel(replies) {
  const seen = [];
  return {
    seen,
    async call({ messages, temperature }) {
      // Every rung plans at the start of his turns; these tests are about decisions, so plans stay empty.
      if (messages[0]?.content === planningSystemPrompt()) return { content: '{"ops": []}', usage: { prompt_tokens: 10, completion_tokens: 2 } };
      seen.push({ messages: messages.map((m) => ({ ...m })), temperature });
      const content = replies.shift();
      if (content instanceof Error) throw content;
      return { content, usage: { prompt_tokens: 100, completion_tokens: 10 } };
    },
  };
}

function tempRecord(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-steve-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, record: createGameRecord({ mode: 'planning', temperature: 0.2, opponent: 'cpu', model: 'fake' }, { dir }) };
}

// ---- the Warden at the table -------------------------------------------------------

test('every move goes through the gate, concede is refused and the runtime cannot chat', async () => {
  const calls = [];
  const warden = createTableWarden({ bridge: { call: async (n, a) => { calls.push([n, a]); return { action_pending: false }; } } });
  warden.startDecision();
  assert.equal((await warden.act('steve', 'mtg_choose', { choice: 'p3' }, 'burn it')).decision, 'ACCEPT');
  assert.equal((await warden.act('steve', 'mtg_choose', { blockers: 'p5:p1,p6:p2' }, 'block')).decision, 'ACCEPT');
  assert.equal((await warden.act('steve', 'mtg_pass', {}, 'nothing to do')).decision, 'ACCEPT');
  const concede = await warden.act('steve', 'mtg_concede', {}, 'I give up');
  assert.equal(concede.decision, 'DENY');
  assert.match(concede.feedback.reason, /not authorized/);
  assert.equal((await warden.act('table_runtime', 'mtg_chat', { message: 'hi' }, 'x')).decision, 'DENY');
  assert.equal((await warden.act('steve', 'mtg_chat', { message: 'semi;colon' }, 'x')).decision, 'DENY');
  assert.deepEqual(calls, [
    ['choose_action', { choice: 'p3' }],
    ['choose_action', { blockers: 'p5:p1,p6:p2' }],
    ['choose_action', { choice: 'no' }],
  ]);
});

test('a nomination carries the reason on its own line, newlines squashed', () => {
  assert.equal(nomination('mtg_choose', { choice: 'p3' }, 'two\nlines'), 'two lines\nNOMINATE what=game/table verb=mtg_choose args=choice:p3');
});

// ---- deciding ------------------------------------------------------------------------

test('Planning and Memory are built; Baseline is gone and the rungs above say so', () => {
  assert.match(systemPrompt('memory'), /What you remember:/);
  assert.doesNotMatch(systemPrompt('planning'), /What you remember:/);
  assert.match(systemPrompt('planning'), /Reply with ONE JSON object/);
  assert.throws(() => systemPrompt('baseline'), /unknown mode/);
  assert.throws(() => systemPrompt('affect'), /unknown mode 'affect'/);
  assert.throws(() => systemPrompt('chaos'), /unknown mode/);
});

test('the rendered decision shows the board, cleaned rules and the legal choices', () => {
  const text = renderDecision(D.land);
  assert.match(text, /Decision: Play spells and abilities/);
  assert.match(text, /p8 Rockface Village land — \{T\}: Add \{C\}\./);
  assert.doesNotMatch(text, /ICON_BAD/);
  assert.match(text, /=== LEGAL CHOICES \(answer with the quoted id after the arrow\) ===\n {2}Rockface Village \(play land\) -> "p8"/);
  assert.match(text, /You may pass with choice "no"/);
  assert.doesNotMatch(renderDecision(D.start), /You may pass/);
});

test('replies parse through fences and chatter', () => {
  assert.deepEqual(parseReply('sure!\n```json\n{"choice": "p3", "why": "a {brace} in text"}\n```').reply, { choice: 'p3', why: 'a {brace} in text' });
  assert.equal(parseReply('no json here').ok, false);
  assert.equal(parseReply('{"choice": "p3"').ok, false);
});

test('legality: passes only where legal, ids must be offered, combat ids are checked', () => {
  assert.equal(validateReply({ choice: 'p8' }, D.land).verb, 'mtg_choose');
  assert.deepEqual(validateReply({ choice: 'no' }, D.land), { ok: true, verb: 'mtg_pass', args: {}, passed: true, why: '' });
  assert.match(validateReply({ choice: 'no' }, D.start).error, /passing is not allowed/);
  assert.match(validateReply({ choice: 'p99' }, D.land).error, /not one of the legal choices \(p8\)/);
  // Game 2's failure: the whole line copied. Still a miss, with the exact reason.
  assert.match(validateReply({ choice: 'p8: land Rockface Village' }, D.land).error, /whole line; the choice must be only the id, like "p8"/);
  assert.deepEqual(validateReply({ choice: 'NO' }, D.mulligan).args, { choice: 'no' });
  assert.equal(validateReply({ choice: 'no' }, D.mulligan).passed, false);
  assert.match(validateReply({ choice: 'p3' }, D.mulligan).error, /yes\/no/);
  const attack = { ...D.land, choices: [{ id: 'p5', index: 0, name: 'Hired Claw' }] };
  assert.deepEqual(validateReply({ attackers: 'p5' }, attack).args, { attackers: 'p5' });
  assert.match(validateReply({ attackers: 'p5,p9' }, attack).error, /p9 is not/);
  const amount = { action_pending: true, response_type: 'amount', min: 1, max: 3 };
  assert.deepEqual(validateReply({ amount: 2 }, amount).args, { amount: 2 });
  assert.match(validateReply({ amount: 9 }, amount).error, /outside 1..3/);
});

test('menace permits an unblocked attacker or two distinct blockers in the same declaration', () => {
  const p = { ...D.land, message: 'Select blockers',
    choices: [{ id: 'p5', name: 'Elvish Mystic', choice_type: 'blocker' }, { id: 'p6', name: 'Scarblade', choice_type: 'blocker' }],
    incoming_attackers: [{ id: 'p1', name: 'Abomination of Llanowar' }, { id: 'p2', name: 'Rhys the Exiled' }],
    board: [{ battlefield: [{ id: 'p1', rules: ["Menace (This creature can't be blocked except by two or more creatures.)"] }] }],
  };
  assert.match(renderDecision(p), /Abomination of Llanowar \(menace\)/);
  assert.match(renderDecision(p), /"blockers":"p5:p1,p6:p1"/);
  assert.match(validateReply({ blockers: 'p5:p1,p6:p2' }, p).error, /Abomination of Llanowar has menace/);
  assert.match(validateReply({ blockers: 'p5:p1,p5:p1' }, p).error, /at most one/);
  assert.match(validateReply({ blockers: 'p5:p9' }, p).error, /Invalid block assignment/);
  assert.equal(validateReply({ choice: 'p5' }, p).ok, false);
  assert.equal(validateReply({ choice: 'no' }, p).verb, 'mtg_pass');
  assert.deepEqual(validateReply({ blockers: 'p5:p1,p6:p1' }, p).args, { blockers: 'p5:p1,p6:p1' });
});

test('damage splits: listed with limits, validated, never passable, with a legal runtime default', () => {
  const split = {
    action_pending: true, action_type: 'GAME_GET_MULTI_AMOUNT', response_type: 'multi_amount', message: 'Assign combat damage', total_min: 3, total_max: 3,
    items: [{ description: 'Badgermole Cub', min: 0, max: 3, default: 0 }, { description: 'Llanowar Elves', min: 0, max: 3, default: 0 }], choices: [],
  };
  const text = renderDecision(split);
  assert.match(text, /Split exactly 3 across these, in order:\n {2}1\. Badgermole Cub \(0 to 3\)\n {2}2\. Llanowar Elves \(0 to 3\)/);
  assert.doesNotMatch(text, /You may pass/);
  assert.equal(passIsLegal(split), false);
  assert.deepEqual(validateReply({ amounts: [2, 1] }, split).args, { amounts: '2,1' });
  assert.match(validateReply({ amounts: [2, 2] }, split).error, /add up to 4/);
  assert.match(validateReply({ choice: 'no' }, split).error, /needs "amounts"/);
  assert.match(validateReply({ amounts: [4, -1] }, split).error, /item 1 is outside/);
  assert.deepEqual(defaultSplit(split), [3, 0]);
  assert.deepEqual(fallbackMove(split), { verb: 'mtg_choose', args: { amounts: '3,0' }, label: 'runtime_forced' });
});

test('fallbacks: pass where legal, otherwise the first legal option, labelled differently', () => {
  assert.equal(passIsLegal(D.land), true);
  assert.equal(passIsLegal(D.start), false);
  assert.deepEqual(fallbackMove(D.land), { verb: 'mtg_pass', args: {}, label: 'invalid_fallback' });
  assert.deepEqual(fallbackMove(D.start), { verb: 'mtg_choose', args: { choice: 'p1' }, label: 'runtime_forced' });
  assert.deepEqual(fallbackMove(D.mulligan), { verb: 'mtg_choose', args: { choice: 'no' }, label: 'runtime_forced' });
  assert.equal(onlyPass(D.empty), true);
  assert.equal(onlyPass(D.land), false);
  assert.equal(onlyPass(D.mulligan), false);
  // A "no" at a priority stop is a pass even when the bridge calls it boolean; at a real question it's an answer.
  assert.equal(validateReply({ choice: 'no' }, D.empty).passed, true);
  assert.equal(validateReply({ choice: 'no' }, D.empty).verb, 'mtg_pass');
  assert.deepEqual(fallbackMove(D.empty), { verb: 'mtg_pass', args: {}, label: 'invalid_fallback' });
});

// ---- a whole scripted game -------------------------------------------------------------

test('a cast from exile keeps its XMage choice ID and is described as a spell during follow-up choices', async (t) => {
  const { record } = tempRecord(t);
  const exiled = { id: 'p105', name: 'Voice of Victory', rules: ["Your opponents can't cast spells during your turn."] };
  const p = { ...D.burst,
    board: [board[0], { ...board[1], exile: [exiled, { id: 'p106', name: 'Relic' }] }],
    choices: [
      { id: 'p105', name: exiled.name, action: 'activate', playable_abilities: ['Cast Voice of Victory'] },
      { id: 'p106', name: 'Relic', action: 'activate', playable_abilities: ['Return Relic to your hand'] },
      { id: 'p107', name: exiled.name, action: 'activate', playable_abilities: ['Cast Voice of Victory'] },
    ],
  };
  const followup = { ...D.start, action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose how to cast Voice of Victory',
    choices: [{ index: 0, description: 'Cast Voice of Victory' }, { index: 1, description: 'Cancel' }] };
  const bridge = fakeBridge([p, followup, D.over]);
  const model = fakeModel(['{"choice":"p105","why":"Develop a threat"}', '{"choice":"0"}']);
  await playGame({ bridge, callModel: model.call, record, mode: 'planning' });
  const [first, second] = model.seen.map(call => call.messages.at(-1).content);
  assert.match(first, /Cast Voice of Victory from exile(?: · mana cost \{1\}\{W\})? · Your opponents can't cast spells during your turn\. -> "p105"/);
  assert.match(first, /Relic \(activate: Return Relic to your hand\) -> "p106"/);
  assert.match(first, /Voice of Victory \(activate: Cast Voice of Victory\) -> "p107"/, 'a matching name does not establish the zone');
  assert.doesNotMatch(first, /from exile[^\n]*-> "p107"/);
  assert.match(second, /in the middle of casting Voice of Victory from exile/);
  assert.deepEqual(bridge.calls.filter(([name]) => name === 'choose_action').map(([, args]) => args), [{ choice: 'p105' }, { choice: '0' }]);
});

test('a scripted game labels every outcome, keeps first failures, and records cost', async (t) => {
  const { dir, record } = tempRecord(t);
  const script = [D.start, D.mulligan, D.land, D.empty, D.burst, D.again, D.over];
  // The game refuses the first Burst Lightning (say it can't be paid for).
  let refusedOnce = 0;
  const bridge = fakeBridge(script, {
    startErrors: 2,
    refuse: (d, args) => (d === D.again && args.choice === 'p3' ? `can't pay (${++refusedOnce})` : null),
  });
  const model = fakeModel([
    '{"choice": "p1", "why": "aggro goes first"}',             // start: chose
    'I keep!', '{"choice": "maybe"}',                            // mulligan: two failures -> runtime_forced keep
    '{"choice": "p99"}', '{"choice": "p8", "why": "land"}',      // land: chose_after_retry
    //                                                              empty: auto_passed (model not asked)
    '{"choice": "no", "why": "hold it"}',                         // burst: passed
    '{"choice": "p3", "why": "burn"}', '{"choice": "p3", "why": "burn"}', // again: refused twice -> invalid_fallback, repeated
  ]);

  const { endReason, totals, winner, events } = await playGame({ bridge, callModel: model.call, record, temperature: 0.2, startRetryMs: 1 });
  assert.equal(endReason, 'game_over');
  // The game ended without Steve dying, so he won.
  assert.equal(winner, 'steve');
  assert.equal(events, 1);
  assert.match(fs.readFileSync(path.join(record.folder, 'game-log.txt'), 'utf8'), /^line 1\nline 2\n/);
  assert.equal(fs.readFileSync(path.join(record.folder, 'events.jsonl'), 'utf8').trim().split('\n').length, 1);

  const [game] = readGames(dir);
  const outcomes = game.decisions.map((d) => d.outcome);
  assert.deepEqual(outcomes, ['chose', 'runtime_forced', 'chose_after_retry', 'auto_passed', 'passed', 'invalid_fallback']);
  assert.deepEqual(game.decisions.map((d) => d.first_attempt_valid), [true, false, false, null, true, false]);
  assert.deepEqual(game.decisions.map((d) => d.decided_by), ['steve', 'runtime', 'steve', 'auto', 'steve', 'runtime']);
  assert.equal(game.decisions[2].attempts[0].result, 'illegal');
  assert.equal(game.decisions[5].attempts[0].result, 'bridge_rejected');
  assert.equal(game.decisions[5].attempts[1].repeated_first, true);
  assert.equal(game.decisions[1].attempts[0].result, 'unparseable');

  // The retry told Steve what went wrong, and every call ran at the run's temperature.
  const retry = model.seen[4].messages;   // calls: start, mulligan x2, land x2
  assert.match(retry.at(-1).content, /"p99" is not one of the legal choices \(p8\)/);
  assert.ok(model.seen.every((s) => s.temperature === 0.2));
  assert.equal(model.seen.length, 8);

  // Cost and the runtime's moves are on the record; the runtime acted under its own name.
  const done = finishTotals(totals);
  assert.equal(done.model_calls, 8);
  assert.equal(done.prompt_tokens, 800);
  assert.equal(done.runtime_interventions, 2);
  assert.equal(done.auto_passed, 1);
  assert.equal(done.first_attempt_valid, 2);
  assert.equal(done.asked, 5);
  const receipts = fs.readFileSync(path.join(dir, game.id, 'receipts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(receipts.some((r) => r.principal === 'table_runtime'));
  assert.ok(receipts.every((r) => r.task === 'steve_magic_table'));
  assert.ok(!bridge.calls.some(([n, a]) => n === 'concede' || (n === 'choose_action' && a == null)));
});

test('a block the game refuses after its step closed is not retried: no block is recorded and told at the next prompt', async (t) => {
  // Harness audit 2026-12-20: XMage closes declare-blockers when it refuses a block (intimidate here, which the
  // harness can't check without colors), and the retry was "superseded" with nothing said.
  const { dir, record } = tempRecord(t);
  const attackerBoard = [board[0], { ...board[1], battlefield: [{ id: 'p5', name: 'Shade', power: '3', toughness: '3', tapped: true,
    rules: ['Intimidate (This creature can\'t be blocked except by artifact creatures and/or creatures that share a color with it.)'] }] }];
  const blockers = { action_pending: true, action_type: 'GAME_SELECT', message: 'Select blockers', response_type: 'select', context: 'T3 Declare Blockers (Mage)',
    board: attackerBoard, incoming_attackers: [{ id: 'p5', name: 'Shade', power: '3', toughness: '3' }],
    choices: [{ id: 'p40', index: 0, name: 'Bear', choice_type: 'blocker', power: '2', toughness: '2' }] };
  const script = [blockers, D.burst, D.over];
  let i = 0;
  const calls = [];
  const bridge = {
    calls,
    async call(name, args) {
      calls.push([name, args]);
      if (name === 'pass_priority') return script[i];
      if (name === 'choose_action') {
        if (script[i] === blockers) { i++; return { success: false, error: 'p40: attacker p5 is not a valid block target' }; }
        i++;
        return script[i];
      }
      if (name === 'get_game_history') return { history: '', cursor: 0, event_count: 0 };
      if (name === 'get_game_log') return { log: '', cursor: 0 };
      return {};
    },
    async readChoice() { return script[i]; },
  };
  const model = fakeModel(['{"blockers": "p40:p5", "why": "trade"}', '{"choice": "no", "why": "hold"}']);
  await playGame({ bridge, callModel: model.call, record, temperature: 0.2, startRetryMs: 1 });
  const [game] = readGames(dir);
  const first = game.decisions[0];
  assert.equal(first.attempts.length, 1, 'no second model call for a step that is gone');
  assert.equal(first.attempts[0].result, 'bridge_rejected');
  assert.equal(first.outcome, 'situation_superseded');
  assert.deepEqual(first.block_not_declared, { blockers: 'p40:p5', error: 'p40: attacker p5 is not a valid block target' });
  assert.match(model.seen[1].messages.at(-1).content, /=== LAST ATTEMPT ===\nYour block "p40:p5" was refused by the game .*no block was declared that combat\./u);
  assert.equal(game.decisions[1].told_block_not_declared, 1);
});

test('a block onto a flyer by a creature without flying or reach is refused before the bridge', () => {
  const p = { action_pending: true, action_type: 'GAME_SELECT', message: 'Select blockers', response_type: 'select', board,
    incoming_attackers: [{ id: 'p5', name: 'Extractor Demon', power: '5', toughness: '5', rules: ['Flying'] }],
    choices: [{ id: 'p40', index: 0, name: 'Suspicious Bookcase', choice_type: 'blocker' },
      { id: 'p41', index: 1, name: 'Spider', choice_type: 'blocker', rules: ['Reach'] }] };
  const no = validateReply({ blockers: 'p40:p5' }, p);
  assert.equal(no.ok, false);
  assert.match(no.error, /Extractor Demon has flying: only a creature with flying or reach can block it, and Suspicious Bookcase has neither/u);
  assert.equal(validateReply({ blockers: 'p41:p5' }, p).ok, true);
  assert.match(renderDecision(p), /p5 Extractor Demon 5\/5 \(flying\)/u);
});

test('"blockers": "no" and "attackers": "none" mean no blocks and no attack (2026-12-20_20-18-24 #59)', () => {
  const p = { action_pending: true, action_type: 'GAME_SELECT', message: 'Select blockers', response_type: 'select', board,
    incoming_attackers: [{ id: 'p42', name: 'Riddlekeeper', power: '1', toughness: '4' }],
    choices: [{ id: 'p30', index: 0, name: 'Tireless Tracker', choice_type: 'blocker' }] };
  const v = validateReply({ blockers: 'no', why: 'keep the Tracker' }, p);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.passed, true);
  assert.equal(validateReply({ blockers: '' }, p).ok, true);
  assert.equal(validateReply({ blockers: 'p30:p42' }, p).args.blockers, 'p30:p42');
});

test('the summary separates first-try, recovered and failed accuracy', (t) => {
  const { dir, record } = tempRecord(t);
  const row = (outcome, first, extra = {}) => ({ outcome, first_attempt_valid: first, decided_by: outcome === 'auto_passed' ? 'auto' : (outcome.includes('fallback') || outcome === 'runtime_forced' ? 'runtime' : 'steve'), calls: [{ prompt_tokens: 90, completion_tokens: 10 }], think_ms: 100, ...extra });
  for (const d of [row('chose', true), row('chose_after_retry', false), row('invalid_fallback', false), row('passed', true), { ...row('auto_passed', null), calls: [] }]) record.decision(d);
  record.finish({ winner: 'steve' });
  const [s] = summarize(readGames(dir));
  assert.equal(s.games, 1);
  assert.equal(s.wins, 1);
  assert.equal(s.first_try_pct, 50);
  assert.equal(s.recovered_pct, 25);
  assert.equal(s.failed_pct, 25);
  assert.equal(s.auto_passes_per_game, 1);
  assert.equal(s.runtime_interventions_per_game, 1);
  assert.equal(s.tokens_per_game, 400);
});

test('the winner comes from what the loop saw live', () => {
  assert.equal(decideWinner({ endReason: 'player_dead' }), 'opponent');
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: [{ is_you: true, life: 4 }, { is_you: false, life: 0 }] }), 'steve');
  // Steve alive at game over: lethal landed after the last board the loop saw.
  assert.equal(decideWinner({ endReason: 'game_over', lastBoard: [{ is_you: true, life: 8 }, { is_you: false, life: 1 }] }), 'steve');
  // The real log that fooled the old check: entries run together with no line breaks.
  assert.equal(decideWinner({ endReason: 'game_over', logText: 'Steve gained 3 lifeMage lost 1 lifeMage blocked' }), 'steve');
  assert.equal(decideWinner({ endReason: 'game_over', logText: 'Steve has conceded the game' }), 'opponent');
  assert.equal(decideWinner({ endReason: 'decision_cap' }), 'unknown');
});

test('the bridge client reads plain JSON and SSE replies', () => {
  assert.deepEqual(parseRpcBody('{"result":{"a":1}}'), { result: { a: 1 } });
  assert.deepEqual(parseRpcBody('event: message\ndata: {"result":{"b":2}}\n\n'), { result: { b: 2 } });
  assert.throws(() => parseRpcBody('<html>'), /unreadable/);
});

test('env 2: the stack says whose spell it is, and a target question names his own spell; target order is untouched', async () => {
  const { renderDecision, targetsSelf } = await import('../server/magic/decide.mjs');
  const board = [{ name: 'Steve', is_you: true, life: 20, library_size: 52, hand_size: 6 }, { name: 'Mage', life: 20, library_size: 53, hand_size: 5 }];
  const choices = [{ id: 'p2', name: 'Steve', is_you: true, target_type: 'player' }, { id: 'p7', name: 'Llanowar Elves', target_type: 'permanent' }, { id: 'p1', name: 'Mage', target_type: 'player' }];
  const p = { action_type: 'GAME_TARGET', message: 'Select any target', context: 'T1', board, stack: [{ name: 'Shock', owner: 'Steve' }], response_type: 'select', choices };
  const text = renderDecision(p);
  assert.match(text, /Stack: Shock \(yours\)(?: — [^\n]+)?\nYou are choosing the target for your own Shock\./u, 'with its rules text when a card catalog is built');
  const listed = text.split('=== LEGAL CHOICES')[1].split('\n').slice(1, 4);
  assert.deepEqual(listed.map((l) => l.match(/"(p\d+)"/)[1]), ['p2', 'p7', 'p1'], "XMage's order, Steve still first");
  assert.equal(targetsSelf(p, { args: { choice: 'p2' } }), true);
  assert.equal(targetsSelf(p, { args: { choice: 'p1' } }), false);
  const incoming = { ...p, stack: [{ name: 'Lightning Bolt', owner: 'Mage', targets: [{ name: 'Steve (you)' }] }] };
  assert.match(renderDecision(incoming), /Stack: Lightning Bolt \(Mage's\) → Steve \(you\)/);
  assert.doesNotMatch(renderDecision(incoming), /choosing the target/);
  assert.equal(targetsSelf(incoming, { args: { choice: 'p2' } }), false, 'only his own spell counts');
});

test('env 2: a yes/no question says what each answer does', async () => {
  const { renderDecision } = await import('../server/magic/decide.mjs');
  const ask = (message) => renderDecision({ action_type: 'GAME_ASK', message, context: 'T4', response_type: 'boolean', respond_with: 'choice=yes or choice=no' });
  assert.match(ask('pay 2 life? (otherwise Sacred Foundry becomes tapped)'), /"yes" = pay 2 life\. "no" = don't, and Sacred Foundry becomes tapped\./);
  assert.match(ask('Mulligan down to 6 cards?'), /"yes" = Mulligan down to 6 cards\. "no" = don't\./);
  assert.doesNotMatch(renderDecision({ action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'boolean' }), /"yes" =/, 'a priority stop is not a yes/no question');
});

test('env 2: a permanent in a target list says whose it is', async () => {
  const { renderDecision } = await import('../server/magic/decide.mjs');
  const board = [
    { name: 'Steve', is_you: true, life: 20, library_size: 50, hand_size: 3, battlefield: [{ id: 'p12', name: 'Burnout Bashtronaut', power: 1, toughness: 1 }] },
    { name: 'Mage', life: 12, library_size: 48, hand_size: 5, battlefield: [{ id: 'p36', name: 'Llanowar Elves', power: 1, toughness: 1 }] }];
  const text = renderDecision({ action_type: 'GAME_TARGET', message: 'Select target creature', context: 'T4', board, stack: [{ name: 'Boros Charm', owner: 'Steve' }],
    response_type: 'select', choices: [{ id: 'p12', name: 'Burnout Bashtronaut', power: 1, toughness: 1, target_type: 'permanent' }, { id: 'p36', name: 'Llanowar Elves', power: 1, toughness: 1, target_type: 'permanent' }] });
  assert.match(text, /Burnout Bashtronaut \(1\/1, your permanent\) -> "p12"\n  Llanowar Elves \(1\/1, Mage's permanent\) -> "p36"/);
});

test('modular decision prompt routes by structured types, separates planning/memory, falls back on unknown, and preserves monolithic control', () => {
  const mulligan = assembleDecisionSystemPrompt(
    { action_type: 'GAME_MULLIGAN', response_type: 'boolean', message: 'Mulligan down to 6?' },
    { mode: 'knowledge', commander: true, planningOn: false, hasMemories: false, hasKnowledge: false, promptMode: 'modular' },
  );
  assert.equal(mulligan.meta.prompt_library_version, 1);
  assert.equal(mulligan.meta.prompt_mode, 'modular');
  assert.equal(mulligan.meta.fallback_to_monolithic, false);
  assert.deepEqual(mulligan.meta.selected_modules, ['core', 'commander', 'mulligan']);
  assert.ok(!mulligan.system.includes('blockers:'), 'irrelevant combat format omitted on mulligan');
  assert.ok(!mulligan.system.includes('At the start of each of your turns'), 'planning instructions omitted from decision');
  assert.ok(!mulligan.system.includes('Things you remember from past games'), 'memory contract omitted when no memories present');
  assert.ok(mulligan.meta.estimated_module_tokens.core > 0);

  const blockersTarget = assembleDecisionSystemPrompt(
    {
      action_type: 'GAME_DECLARE_BLOCKERS',
      choices: [{ id: 'p5', choice_type: 'blocker', target_type: 'permanent' }],
    },
    { mode: 'knowledge', commander: true, planningOn: true, hasMemories: true, hasKnowledge: true, promptMode: 'modular' },
  );
  assert.ok(blockersTarget.meta.selected_modules.includes('declare_blockers'));
  assert.ok(blockersTarget.meta.selected_modules.includes('target'));
  assert.ok(blockersTarget.meta.selected_modules.includes('execution_contract'));
  assert.ok(blockersTarget.meta.selected_modules.includes('memory_contract'));
  assert.ok(blockersTarget.meta.selected_modules.includes('knowledge_contract'));

  const unknown = assembleDecisionSystemPrompt(
    { action_type: 'GAME_MYSTERY_PHASE', response_type: 'weird', choices: [] },
    { mode: 'knowledge', commander: true, promptMode: 'modular' },
  );
  assert.equal(unknown.meta.fallback_to_monolithic, true);
  assert.match(unknown.meta.fallback_reason, /unrecognized decision type/);
  assert.equal(unknown.system, systemPrompt('knowledge', { commander: true }));

  const control = assembleDecisionSystemPrompt(
    { action_type: 'GAME_MULLIGAN', response_type: 'boolean' },
    { mode: 'knowledge', commander: true, promptMode: 'monolithic' },
  );
  assert.equal(control.meta.prompt_mode, 'monolithic');
  assert.equal(control.system, systemPrompt('knowledge', { commander: true }));
});

test('env 10/11: catalog lands count as mana, stack spells show their text, and recent turns keep one event a line', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-catalog-'));
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, JSON.stringify({ cards: [
    { name: 'Command Tower', type: 'Land', text: '{T}: Add one mana of any color in your commander\'s color identity.' },
    { name: 'Pact of the Serpent', type: 'Sorcery', text: 'Choose a creature type. Target player draws X cards and loses X life.' },
    { name: 'Bala Ged Recovery // Bala Ged Sanctuary', front: 'Bala Ged Recovery', type: 'Sorcery // Land', text: 'Return target card.' },
  ] }));
  const { clearCatalogCache } = await import('../server/magic/catalog.mjs');
  const before = process.env.STEVE_CATALOG_FILE;
  process.env.STEVE_CATALOG_FILE = file;
  clearCatalogCache();
  t.after(() => {
    if (before == null) delete process.env.STEVE_CATALOG_FILE; else process.env.STEVE_CATALOG_FILE = before;
    clearCatalogCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { renderDecision } = await import('../server/magic/decide.mjs');
  const text = renderDecision({
    action_pending: true, action_type: 'GAME_TARGET', response_type: 'select', message: 'Select a player', context: 'T13 Precombat Main',
    board: [
      { name: 'Steve', is_you: true, life: 33, library_size: 87, hand: [], battlefield: [
        { id: 'p26', name: 'Command Tower', rules: ['{T}: Add one mana.'] }, { id: 'p39', name: 'Forest' }, { id: 'p49', name: 'Swamp' },
        { id: 'p60', name: 'Bala Ged Recovery' }] },
      { name: 'Mage', life: 40, library_size: 84, battlefield: [] }],
    stack: [{ owner: 'Steve', name: 'Pact of the Serpent' }],
    choices: [{ id: 'p2', name: 'Steve', is_you: true, target_type: 'player' }, { id: 'p1', name: 'Mage', target_type: 'player' }],
  });
  assert.match(text, /Lands: untapped \(3\): p26 Command Tower, p39 Forest, p49 Swamp/u, 'Command Tower is a land; an MDFC played as its spell face is not');
  assert.match(text, /other permanents \(1\):\n {2}(\([^)]+\) )?\[UNTAPPED\] p60 Bala Ged Recovery/u);
  assert.match(text, /Stack: Pact of the Serpent \(yours\) — Choose a creature type\. Target player draws X cards and loses X life\./u);

  const { createEvidence } = await import('../server/magic/play.mjs');
  const pages = ['Turn 12 (Mage):\n  Precombat Main:\n    - Mage cast Serpent\'s Soul-Jar', 'Turn 13 (Steve):\n  Draw:\n    - Steve drew Nullmage Shepherd'];
  const bridge = { call: async (tool) => (tool === 'get_game_history' && pages.length ? { history: pages.shift(), cursor: 1 } : {}) };
  const evidence = createEvidence(bridge, { events() {}, appendLog() {} });
  await evidence.pull(1);
  await evidence.pull(2);
  assert.match(evidence.peekRecent(), /Soul-Jar\nTurn 13 \(Steve\):/u, 'each turn starts its own line');
});

test('context caps: games without them keep the old caps; a pinned config sets each one', async () => {
  const { contextFor } = await import('../server/magic/play.mjs');
  assert.deepEqual(contextFor(null, true), { decisionMemories: 1, planningMemories: 2, knowledgeNodes: 4, decisionRecentChars: 700, planningRecentChars: 1500 });
  assert.equal(contextFor(null, false).decisionMemories, 3);
  assert.deepEqual(contextFor({ decisionMemories: 4, decisionRecentChars: 2500 }, true),
    { decisionMemories: 4, planningMemories: 2, knowledgeNodes: 4, decisionRecentChars: 2500, planningRecentChars: 1500 });
});

test('env 12: cited lessons are his claim, checked against the memories his prompt showed', async () => {
  const { citedLessons } = await import('../server/magic/play.mjs');
  assert.deepEqual(citedLessons(['m96', 'm7', '96', 'x'], [96, 88]), { lessons_cited: [96], lessons_cited_unknown: [7] });
  assert.deepEqual(citedLessons(undefined, [96]), {});
  assert.deepEqual(citedLessons(['m5'], []), { lessons_cited_unknown: [5] });
});

test('numeric decisions use the advertised range and stop after one unproductive fallback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-numeric-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const number = { action_pending: true, action_type: 'GAME_GET_AMOUNT', response_type: 'amount',
    context: 'T2 Combat (Steve)', message: 'Announce the value for {X}', game_seq: 12, required: false,
    can_cancel: true, min: 1, max: 3, choices: [], board };

  assert.doesNotMatch(renderDecision(number), /pass(?:ing)?[."]|You may pass/iu);
  assert.match(renderDecision(number), /"amount"/u);
  assert.equal(validateReply({ amount: 0 }, number).ok, false);
  assert.equal(validateReply({ amount: null }, number).ok, false);
  assert.equal(validateReply({ choice: 'no' }, number).ok, false);
  assert.deepEqual(validateReply({ choice: 2 }, number), {
    ok: true, verb: 'mtg_choose', args: { amount: 2 }, passed: false, why: '', normalized: 'choice read as amount',
  });
  assert.deepEqual(validateReply({ choice: '2' }, number), {
    ok: true, verb: 'mtg_choose', args: { amount: 2 }, passed: false, why: '', normalized: 'choice read as amount',
  });
  assert.equal(validateReply({ choice: 0 }, number).ok, false);

  const scenarios = [
    { name: 'valid', choice: number, replies: ['{"amount":2}'], next: { game_over: true }, amount: 2, outcome: 'chose' },
    { name: 'minimum', choice: number, replies: ['{"choice":"no"}', '{"amount":0}'], next: { game_over: true }, amount: 1, outcome: 'runtime_forced' },
    { name: 'repeat', choice: number, replies: ['{"choice":"no"}', '{"choice":"no"}'], next: { ...number, game_seq: 13 }, amount: 1, outcome: 'numeric_recovery_stopped' },
    { name: 'rejected', choice: number, replies: ['{"choice":"no"}', '{"choice":"no"}'], refuse: () => 'rejected by XMage', amount: 1, outcome: 'numeric_recovery_stopped' },
    { name: 'no bounds', choice: { ...number, min: null }, replies: ['{"choice":"no"}', '{"choice":"no"}'], outcome: 'numeric_recovery_stopped' },
  ];
  for (const trial of scenarios) {
    const record = createGameRecord({ mode: 'planning' }, { dir });
    const bridge = fakeBridge([trial.choice, trial.next], { refuse: trial.refuse });
    const model = fakeModel(trial.replies);
    const result = await playGame({ mode: 'planning', bridge, record, callModel: model.call });
    const actions = bridge.calls.filter(([verb]) => ['choose_action', 'pass_priority'].includes(verb));
    assert.deepEqual(actions, [['pass_priority', {}], ...(trial.amount == null ? [] : [['choose_action', { amount: trial.amount }]])], trial.name);
    assert.equal(result.totals.outcomes[trial.outcome], 1, trial.name);
    if (trial.outcome === 'numeric_recovery_stopped') {
      assert.equal(result.endReason, trial.outcome, trial.name);
      const receipt = fs.readFileSync(path.join(record.folder, 'receipts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
      assert.equal(receipt.type, 'runtime_diagnostic', trial.name);
      assert.equal(receipt.pending.game_seq, 12, trial.name);
    }
  }
});

test('a terminal reply with a stale board preserves last-seen life separately', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-terminal-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stale = [{ name: 'Steve', is_you: true, life: 5 }, { name: 'Mage', life: 20 }];
  const terminalReply = { game_over: true, player_dead: true, game_seq: 12, board: stale };
  const verified = { source: 'xmage_end_game_info', game_id: 'fixture', life: [{ seat: 'Steve', life: -2 }, { seat: 'Mage', life: 20 }] };
  for (const evidence of [null, verified]) {
    const result = await playGame({
      bridge: fakeBridge([terminalReply]), record: createGameRecord({ mode: 'planning' }, { dir }),
      readTerminal: async () => evidence,
    });
    assert.equal(result.winner, 'opponent');
    assert.deepEqual(result.terminal.life, evidence?.life ?? []);
    assert.deepEqual(result.terminal.last_observed_life, [{ seat: 'Steve', life: 5 }, { seat: 'Mage', life: 20 }]);
  }
});

test('env 30: a library search says which cards fit, and a card that does not fit is refused before XMage sees it', async (t) => {
  // Game 2026-12-17_23-00-50 decisions 115-133: Bloodstained Mire's search showed the whole library, no Swamp or Mountain
  // was left, and Steve picked Fatal Push, Haywire Mite and Forest 19 times until XMage resolved the fetch with nothing.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-catalog-'));
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, JSON.stringify({ cards: [
    { name: 'Fatal Push', type: 'Instant' }, { name: 'Forest', type: 'Basic Land — Forest' },
    { name: 'Blood Crypt', type: 'Land — Swamp Mountain' }, { name: 'Swamp', type: 'Basic Land — Swamp' },
    { name: 'Bloodstained Mire', type: 'Land' },
  ] }));
  const { clearCatalogCache } = await import('../server/magic/catalog.mjs');
  const before = process.env.STEVE_CATALOG_FILE;
  process.env.STEVE_CATALOG_FILE = file;
  clearCatalogCache();
  t.after(() => {
    if (before == null) delete process.env.STEVE_CATALOG_FILE; else process.env.STEVE_CATALOG_FILE = before;
    clearCatalogCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { renderDecision, validateReply, searchFit } = await import('../server/magic/decide.mjs');
  const card = (id, name) => ({ id, name, target_type: 'card', index: Number(id.slice(1)) });
  const search = (message, choices) => ({ action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', required: false,
    message, context: 'T7 Precombat Main (Steve)', choices, board: [{ name: 'Steve', is_you: true, life: 13, battlefield: [], hand: [] }] });

  const none = search('Select up to one Swamp or Mountain card', [card('p31', 'Bloodstained Mire'), card('p37', 'Fatal Push'), card('p41', 'Forest')]);
  assert.match(renderDecision(none), /None of these is a Swamp or Mountain card, so none can be picked\. Answer "no" to choose nothing\./u);
  assert.deepEqual(validateReply({ choice: 'p37', why: 'x' }, none),
    { ok: false, error: 'p37 Fatal Push is not a Swamp or Mountain card; none of the cards offered is one, so answer "no" to choose nothing.' });
  assert.equal(validateReply({ choice: 'no', why: 'nothing fits' }, none).passed, true);

  const some = search('Select up to one Swamp or Mountain card', [card('p12', 'Blood Crypt'), card('p37', 'Fatal Push'), card('p49', 'Swamp')]);
  assert.match(renderDecision(some), /Only these are Swamp or Mountain cards: p12 Blood Crypt, p49 Swamp\. XMage lists the others too, but picking one of them is refused\./u);
  assert.equal(validateReply({ choice: 'p12', why: 'x' }, some).ok, true);
  assert.match(validateReply({ choice: 'p37', why: 'x' }, some).error, /pick one of p12, p49, or answer "no"/u);

  assert.deepEqual(searchFit(search('Select up to one a land card', [card('p37', 'Fatal Push')])).filter, 'land');
  assert.equal(searchFit(search('Select up to one a basic land card', [card('p41', 'Forest'), card('p12', 'Blood Crypt')])).fits.map(c => c.id).join(), 'p41');
  assert.equal(searchFit(search('Select a green creature card', [card('p37', 'Fatal Push')])), null, 'filters it cannot read say nothing');
  assert.equal(searchFit(search('Select up to one Swamp or Mountain card', [card('p99', 'Unknown Card')])), null, 'nor cards it cannot look up');
});

test('env 31: exiled cards show their cost, and an X announcement says what X costs and the most it can be', async (t) => {
  // Game 2026-12-17_23-15-39 decisions 33-35: Steve cast the Mage's Walking Ballista from exile "for free" off a Ragavan
  // hit, announced X = 1 for {X}{X} with one Treasure and every land tapped, and XMage cancelled the spell.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-catalog-'));
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, JSON.stringify({ cards: [
    { name: 'Walking Ballista', type: 'Artifact Creature — Construct', cost: '{X}{X}' },
    { name: 'Fireball', type: 'Sorcery', cost: '{X}{R}' },
    { name: 'Mountain', type: 'Basic Land — Mountain' },
  ] }));
  const { clearCatalogCache } = await import('../server/magic/catalog.mjs');
  const before = process.env.STEVE_CATALOG_FILE;
  process.env.STEVE_CATALOG_FILE = file;
  clearCatalogCache();
  t.after(() => {
    if (before == null) delete process.env.STEVE_CATALOG_FILE; else process.env.STEVE_CATALOG_FILE = before;
    clearCatalogCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { renderDecision, xCostLines } = await import('../server/magic/decide.mjs');
  const treasure = { id: 'p86', name: 'Treasure Token', rules: ['{T}, Sacrifice this artifact: Add one mana of any color.'] };
  const tapped = { id: 'p20', name: 'Mountain', is_land: true, tapped: true };
  const seat = (battlefield, extra = {}) => [{ name: 'Steve', is_you: true, life: 17, battlefield, hand: [], ...extra },
    { name: 'Mage', life: 18, battlefield: [], exile: [{ id: 'p85', name: 'Walking Ballista', rules: ['{this} enters with X +1/+1 counters on it.'] }] }];

  const offer = renderDecision({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities',
    context: 'T2 Postcombat Main (Steve)', board: seat([tapped, treasure]),
    choices: [{ id: 'p85', name: 'Walking Ballista', action: 'activate', playable_abilities: ['Cast Walking Ballista'] }] });
  assert.match(offer, /p85 Walking Ballista \{X\}\{X\} — /u, 'the exiled card shows its cost');
  assert.match(offer, /Cast Walking Ballista from exile · mana cost \{X\}\{X\}/u, 'and so does the option to cast it');

  const ask = (battlefield, message = 'Announce the value for {X}{X} (source: Walking Ballista)', extra) => ({
    action_pending: true, action_type: 'GAME_GET_AMOUNT', response_type: 'amount', message, context: 'T2 Postcombat Main (Steve)', board: seat(battlefield, extra) });
  assert.deepEqual(xCostLines(ask([tapped, treasure])), [
    '{X}{X} (Walking Ballista, {X}{X}): each point of X costs 2 mana, so X = 1 is 2 mana and X = 2 is 4.',
    'Mana you can see: 1. Other available sources: p86 Treasure Token: {T}, Sacrifice this artifact → one mana of any color.',
    'So X can be at most 0 at the shown cost.',
  ]);
  assert.match(renderDecision(ask([tapped, treasure])), /Submit a whole number in the JSON field "amount"\.\n\{X\}\{X\} \(Walking Ballista/u);
  const mountains = [1, 2, 3].map(i => ({ id: `p3${i}`, name: 'Mountain', is_land: true, tapped: false }));
  assert.deepEqual(xCostLines(ask(mountains, 'Announce the value for {X} (source: Fireball)')).slice(-2), [
    'Mana you can see: 3. Other available sources: p31 Mountain: {T} → {R}; p32 Mountain: {T} → {R}; p33 Mountain: {T} → {R}.',
    'So X can be at most 2 at the shown cost.']);
  assert.match(xCostLines(ask([], 'Announce the value for {X} (source: Fireball)', { mana_pool: { R: 1 } })).join('\n'),
    /on top of \{R\} for the rest[\s\S]*Mana you can see: 1\. Floating: \{R\}\.[\s\S]*So X can be at most 0/u);
  const sickElf = { id: 'p40', name: 'Llanowar Elves', power: 1, toughness: 1, summoning_sick: true, rules: ['{T}: Add {G}.'] };
  assert.match(xCostLines(ask([sickElf, treasure])).join('\n'), /Mana you can see: 1\. Other available sources: p86 Treasure Token/u, 'a summoning-sick creature cannot tap for it');
  assert.deepEqual(xCostLines(ask([], 'Choose a number')), [], 'only X announcements');
});

test('env 32: an activate option lists what it can do now, in full, so Equip is visible', async () => {
  // Steve never equipped Shadowspear in 77 games: the option read "Shadowspear (activate)", and XMage's list of what it
  // could do ("Equip {2}", "{1}: Permanents your opponents control lose hexpr...") never reached him.
  const { renderDecision } = await import('../server/magic/decide.mjs');
  const spear = { id: 'p49', name: 'Shadowspear', rules: ['Equipped creature gets +1/+1 and has trample and lifelink.',
    '{1}: Permanents your opponents control lose hexproof and indestructible until end of turn.', 'Equip {2}'] };
  const wrenn = { id: 'p16', name: 'Wrenn and Six', rules: ['+1: Return up to one target land card from your graveyard to your hand.', '-1: {this} deals 1 damage to any target.'] };
  const text = renderDecision({ action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities',
    context: 'T4 Precombat Main (Steve)', board: [{ name: 'Steve', is_you: true, life: 15, battlefield: [spear, wrenn], hand: [] }, { name: 'Mage', life: 9, battlefield: [] }],
    choices: [
      { id: 'p49', name: 'Shadowspear', action: 'activate', playable_abilities: ['Equip {2}', '{1}: Permanents your opponents control lose hexpr...'] },
      { id: 'p16', name: 'Wrenn and Six', action: 'activate', playable_abilities: ['-1: Wrenn and Six deals 1 damage to any...'] },
      { id: 'p77', name: 'Mystery Relic', action: 'activate' },
    ] });
  assert.match(text, /  Shadowspear \(activate: Equip \{2\} · \{1\}: Permanents your opponents control lose hexproof and indestructible until end of turn\.\) -> "p49"/u);
  assert.match(text, /  Wrenn and Six \(activate: -1: Wrenn and Six deals 1 damage to any target\.\) -> "p16"/u, 'completed from {this} rules, with the name');
  assert.match(text, /  Mystery Relic \(activate\) -> "p77"/u, 'no list, no change');
});

test('MDFC land backs stay nonlands globally while mulligan feasibility and hand facts show both faces', async () => {
  const { isLandCard, mdfcLandBack, openingHandFeasibility } = await import('../server/magic/decide.mjs');
  const seaGate = { id: 'p14', name: 'Sea Gate Restoration', mana_cost: '{4}{U}{U}{U}', rules: ['Draw cards equal to the number of cards in your hand plus one.'] };
  const jwari = { id: 'p15', name: 'Jwari Disruption', mana_cost: '{1}{U}', rules: ['Counter target spell unless its controller pays {1}.'] };
  const trainer = { id: 'p16', name: 'Thundertrap Trainer', mana_cost: '{U}', rules: [] };

  // Globally NOT land cards (preserves Goblin Charbelcher reasoning!).
  assert.equal(isLandCard(seaGate), false);
  assert.equal(isLandCard(jwari), false);

  const sgBack = mdfcLandBack(seaGate);
  assert.equal(sgBack?.backName, 'Sea Gate, Reborn');
  assert.equal(sgBack?.boltLife, 3);
  assert.equal(sgBack?.entersTapped, false);
  assert.deepEqual(sgBack?.colors, ['U']);

  const jwBack = mdfcLandBack(jwari);
  assert.equal(jwBack?.backName, 'Jwari Ruins');
  assert.equal(jwBack?.entersTapped, true);
  assert.equal(jwBack?.boltLife, null);

  const opening = openingHandFeasibility([seaGate, jwari, trainer]);
  assert.deepEqual(opening.lands, []);
  assert.equal(opening.mdfcLands.length, 2);
  assert.deepEqual(opening.knownMana, []);
  assert.deepEqual(opening.mdfcUntappedMana, ['U']);
  const trainerRow = opening.cards.find(c => c.name === 'Thundertrap Trainer');
  assert.equal(trainerRow.status, 'unknown');
  assert.match(trainerRow.reason, /conditional via MDFC land Sea Gate, Reborn \(pay 3 life\)/u);

  const rendered = renderDecision({
    action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean',
    message: 'Mulligan down to 6 cards?', context: 'Round 1 ()',
    board: [{ is_you: true, name: 'Steve', life: 20, hand: [seaGate, jwari, trainer], battlefield: [] }],
    choices: [],
  }, { feasibility: true });
  assert.match(rendered, /Lands in hand: 0/u);
  assert.match(rendered, /MDFC land plays in hand \(nonland cards outside the battlefield\): 2/u);
  assert.match(rendered, /MDFC back face: Sea Gate, Reborn \(Land; enters tapped unless you pay 3 life; adds \{U\}\)/u);
});

// ---- environment 51: what the bridge answered for him ---------------------------------------------------------

test('a bridge intervention reaches his next prompt and the game folder, never as his decision', async (t) => {
  const { record } = tempRecord(t);
  const acted = { id: 'bi-1', actor: 'bridge', turn: 1, step: 'DECLARE_ATTACKERS', message: 'Select attackers', reason_code: 'loop_repeat',
    trigger_fingerprint: 'ab12', response_sent: 'declared no attackers', outcome: 'advanced' };
  const script = [{ ...D.land, bridge_interventions: [acted] }, { ...D.over, bridge_interventions: [{ ...acted, outcome: 'advanced' }] }];
  const model = fakeModel(['{"choice": "p8", "why": "land"}']);
  const result = await playGame({ bridge: fakeBridge(script), callModel: model.call, record, startRetryMs: 1 });
  assert.equal(result.endReason, 'game_over');
  const prompt = model.seen[0].messages.at(-1).content;
  assert.match(prompt, /=== THE BRIDGE ACTED FOR YOU ===/u);
  assert.match(prompt, /the bridge declared no attackers/u);
  const rows = fs.readFileSync(path.join(record.folder, 'decisions.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows[0].decided_by, 'steve');
  assert.deepEqual(rows[0].bridge_acted.map(r => [r.id, r.actor]), [['bi-1', 'bridge']]);
  const saved = JSON.parse(fs.readFileSync(path.join(record.folder, 'bridge-interventions.json'), 'utf8'));
  assert.equal(saved.interventions.length, 1, 'the second delivery of bi-1 is not a second record');
  assert.equal(result.totals.bridge_interventions.count, 1);
});

test('a guard out of recovery ends the game stalled, with no winner', async (t) => {
  const { record } = tempRecord(t);
  const stall = { id: 'bi-4', actor: 'bridge', turn: 3, reason_code: 'loop_unresolved', response_sent: 'none', outcome: 'stalled' };
  const script = [{ ...D.land, bridge_stalled: true, bridge_interventions: [stall] }];
  const result = await playGame({ bridge: fakeBridge(script), callModel: fakeModel([]).call, record, startRetryMs: 1 });
  assert.equal(result.endReason, 'stalled');
  assert.equal(result.winner, null);
  assert.equal(result.totals.bridge_interventions.stalled, true);
});

test('records only the bridge log has are merged at the end of the game', async (t) => {
  const { record } = tempRecord(t);
  const logged = { id: 'bi-9', actor: 'bridge', turn: 4, reason_code: 'mana_no_source', response_sent: 'cancelled the spell', outcome: 'advanced' };
  const result = await playGame({ bridge: fakeBridge([D.over]), callModel: fakeModel([]).call, record, startRetryMs: 1,
    readEnding: async () => ({ events: [], life: [], game_over: true, interventions: [logged] }) });
  assert.equal(result.totals.bridge_interventions.count, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(record.folder, 'bridge-interventions.json'), 'utf8'));
  assert.deepEqual(saved.interventions.map(r => [r.id, r.sources]), [['bi-9', ['bridge_log']]]);
});

test('a game records how each call ended and what it spent thinking, without showing it to him', async (t) => {
  const { record, dir } = tempRecord(t);
  const prompts = [];
  let decisions = 0;
  await playGame({ bridge: fakeBridge([D.land, D.again, D.over]), record,
    callModel: async ({ phase, messages }) => {
      prompts.push(JSON.stringify(messages));
      if (phase === 'planning') return { content: '{"ops":[]}', reasoning: 'SECRET plan thoughts', finishReason: 'stop', usage: { completion_tokens: 40 } };
      if (decisions++ === 0) return { content: '', reasoning: 'SECRET move thoughts', finishReason: 'length', usage: { completion_tokens: 4096 } };
      return { content: '{"choice":"no","why":"Hold."}', finishReason: 'stop', usage: { completion_tokens: 12 } };
    } });
  const [game] = readGames(dir);
  const plan = game.plans[0];
  assert.equal(plan.calls[plan.attempts[0].call].observed.thinking_source, 'split');
  const row = game.decisions[0];
  assert.equal(row.calls[row.attempts[0].call].observed.ended, 'token_limit');
  assert.equal(row.calls[row.attempts[0].call].observed.thinking_tokens, 4096);
  assert.equal(row.calls[row.attempts[1].call].observed.ended, 'stop');
  assert.ok(prompts.every(text => !text.includes('SECRET')));
});

test('planner and executor call rows keep provider cache counts and distinguish missing from zero', async (t) => {
  const { record, dir } = tempRecord(t);
  const bridge = fakeBridge([D.land, D.again, D.over]);
  let planningCalls = 0;
  let decisions = 0;
  await playGame({
    bridge, record,
    callModel: async ({ phase }) => {
      const usage = { prompt_tokens: 3500, completion_tokens: 20 };
      if (phase === 'planning') {
        planningCalls++;
        usage.prompt_tokens_details = { cached_tokens: 0, cache_write_tokens: 3000 };
        return { content: '{"ops":[]}', usage };
      }
      if (decisions++ === 0) usage.prompt_tokens_details = { cached_tokens: 1200 };
      return { content: '{"choice":"no","why":"Hold."}', usage };
    },
  });
  const [game] = readGames(dir);
  assert.ok(planningCalls > 0);
  const plan = game.plans[0].calls[0];
  assert.equal(plan.cached_tokens, 0);
  assert.equal(plan.cache_write_tokens, 3000);
  assert.equal(plan.prompt_tokens, 3500);
  assert.equal(game.decisions[0].calls[0].cached_tokens, 1200);
  assert.equal(Object.hasOwn(game.decisions[0].calls[0], 'cache_write_tokens'), false);
  assert.equal(Object.hasOwn(game.decisions[1].calls[0], 'cached_tokens'), false);
});

test('strict payment does not deadlock when a cast needs an unsupported mana source like Mage-Ring Network', async () => {
  const { planFromSources, strictSources } = await import('../server/magic/mana-payment.mjs');
  const board = [
    {
      is_you: true,
      name: 'Steve',
      battlefield: [
        { id: 'p12', name: 'Mage-Ring Network', tapped: false, rules: ['{T}: Add {C}.', '{1}, {T}: Put a storage counter on {this}.', '{T}, Remove X storage counters from {this}: Add {C} for each storage counter removed this way.'] },
        { id: 'p47', name: 'Reliquary Tower', tapped: false, rules: ['{T}: Add {C}.'] },
        { id: 'p16', name: 'Wastes', tapped: false, rules: ['{T}: Add {C}.'] },
        { id: 'p17', name: 'Wastes', tapped: false, rules: ['{T}: Add {C}.'] },
        { id: 'p18', name: 'Wastes', tapped: false, rules: ['{T}: Add {C}.'] },
        { id: 'p23', name: 'Wastes', tapped: false, rules: ['{T}: Add {C}.'] },
      ],
    },
  ];
  assert.equal(strictSources(board).length, 5, 'Mage-Ring Network is excluded because it has 2+ mana abilities');
  assert.equal(planFromSources('{6}', board), null, '5 strict sources cannot cover Ugin {6}');
  assert.ok(planFromSources('{5}', board), '5 strict sources still cover a {5} spell (no silent substitution)');
});

test('a choose-choice question (dash alternative cost) never offers a pass the bridge cannot send', () => {
  // Game 2026-12-23_22-39-11: "no" here became mtg_pass, and the bridge refused it 26 times.
  const p = { action_type: 'GAME_CHOOSE_CHOICE', response_type: 'index', message: 'You may choose an alternative cost',
    choices: [{ index: 0, description: 'Cast with Dash alternative cost: {1}{R} (source: Ragavan, Nimble Pilferer)' }, { index: 1, description: 'Cast with no alternative cost: {R}' }] };
  assert.equal(passIsLegal(p), false);
  assert.equal(validateReply({ why: 'No red.', choice: 'no' }, p).ok, false);
  assert.doesNotMatch(renderDecision(p), /You may pass with choice "no"/u);
  const fb = fallbackMove(p);
  assert.equal(fb.verb, 'mtg_choose');
  assert.equal(fb.args.choice, '0');
});

test('the pay note counts mana already floating in the pool', () => {
  // Game 2026-12-23_22-39-11: {R}x6 floating, every land tapped, and both Ragavan costs said "missing {R}".
  const field = [{ id: 'p1', name: 'Mountain', tapped: true, card_types: ['Land'], rules: ['{T}: Add {R}.'] }];
  assert.equal(altCostCheck({ description: 'Cast with Dash alternative cost: {1}{R}' }, field, { R: 6 }).state, 'payable');
  assert.match(altCostCheck({ description: 'Cast with Dash alternative cost: {1}{R}' }, field, { R: 6 }).note, /floating mana/u);
  assert.equal(altCostCheck({ description: 'Cast with Dash alternative cost: {1}{R}' }, field, {}).state, 'not_payable');
  assert.match(altCostCheck({ description: 'Cast with Dash alternative cost: {1}{R}' }, field, { G: 1 }).note, /plus 1 floating; missing \{R\}/u);
  const p = { action_type: 'GAME_CHOOSE_CHOICE', response_type: 'index', message: 'You may choose an alternative cost',
    board: [{ is_you: true, name: 'Steve', battlefield: field, mana_pool: { R: 6 }, hand: [] }],
    choices: [{ index: 0, description: 'Cast with Dash alternative cost: {1}{R} (source: Ragavan, Nimble Pilferer)' }, { index: 1, description: 'Cast with no alternative cost: {R}' }] };
  assert.match(renderDecision(p), /\{1\}\{R\} — payable from your untapped lands and floating mana/u);
});
