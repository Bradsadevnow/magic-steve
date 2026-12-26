// The Stats tab and the scorecard read every game. Held whole they outgrew the server's memory (2026-12-26), so the
// slim reader must give the same numbers without the prompts and boards.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readGames, readGameStats } from '../server/magic/record.mjs';
import { magicStats } from '../server/magic/stats.mjs';
import { summarize } from '../server/magic/summarize.mjs';

test('the slim reader gives the same stats and scorecard, drops the prompts, and notices a changed game', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (id, winner, rows) => {
    const at = path.join(dir, id); fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'meta.json'), JSON.stringify({ deck: 'Elves', opponent_deck: 'Burn', mode: 'knowledge', model: 'm' }));
    fs.writeFileSync(path.join(at, 'result.json'), JSON.stringify({ winner, totals: { turns: 5, planning: { model_calls: 1 } }, ledger: { entries: [{ id: 'plan1', type: 'plan', status: 'active', established_turn: 1, history: [] }], flags: [] } }));
    fs.writeFileSync(path.join(at, 'decisions.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
    fs.writeFileSync(path.join(at, 'plans.jsonl'), [1, 2].map(n => JSON.stringify({ n, turn: n, outcome: 'planned', think_ms: 9, prompt: 'LONG PROMPT', calls: [{ prompt_tokens: 5, completion_tokens: 2, latency_ms: 8 }],
      ledger_after: { entries: [{ id: 'plan1', status: 'active', text: 'x' }] }, ledger: { plans: [{ status: 'completed' }] } })).join('\n'));
  };
  const row = (n, name, extra = {}) => ({ n, turn: 1, context: 'T1 Precombat Main/Precombat Main (Steve) YOUR_MAIN', message: 'Play spells and abilities', action_type: 'GAME_SELECT', outcome: 'chose', decided_by: 'steve',
    first_attempt_valid: true, think_ms: 40, prompt: 'LONG PROMPT', audit: { big: 'LONG PROMPT' }, policy_trace: [{ x: 1 }], diagnostic_timing: { policy_ms: 3 }, recall: { ms: 4, memories: ['LONG PROMPT'] },
    serves: 'plan1', serves_valid: true, ledger_tokens: 10 * n, plan_check: [{ plan: 'plan1', verdict: 'contradicts' }], calls: [{ prompt_tokens: 100, completion_tokens: 10, latency_ms: 30, estimated: true }],
    attempts: [{ result: 'illegal', raw: 'LONG PROMPT', validation_ms: 2 }, { result: 'ok', move: { verb: 'x' }, repeated_first: true }],
    visible_state: { board: [{ is_you: true, battlefield: [{ name: 'Forest' }, { name }], graveyard: [{ name: 'Shock' }] }, { battlefield: [{ name: 'Theirs' }] }] }, ...extra });
  write('2026-12-01_00-00-00', 'steve', [row(1, 'Elf'), row(2, 'Elf'), row(3, 'Bear', { message: 'Mulligan?', choice: 'yes' })]);
  write('2026-12-02_00-00-00', 'opponent', [row(1, 'Bear', { decided_by: 'auto', outcome: 'auto_passed' }), row(2, 'Bear', { outcome: 'invalid_fallback', first_attempt_valid: false })]);
  const same = async () => {
    const slim = await readGameStats(dir), whole = readGames(dir);
    assert.deepEqual(magicStats({ games: slim, scores: [], decks: [] }), magicStats({ games: whole, scores: [], decks: [] }));
    assert.deepEqual(summarize(slim), summarize(whole));
    assert.doesNotMatch(JSON.stringify(slim), /LONG PROMPT/u);
    return slim;
  };
  const first = await same();
  assert.equal((await readGameStats(dir))[0], first[0], 'an unchanged game is not read again');
  write('2026-12-02_00-00-00', 'steve', [row(1, 'Wurm')]);
  assert.equal((await same())[1].result.winner, 'steve');
});
