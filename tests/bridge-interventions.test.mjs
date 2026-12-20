// What the bridge answered for Steve (environment 51): records kept once per id, named in his prompt as external
// actions, merged from the bridge log at the end, and kept out of his scored decisions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterventions, interventionLine, interventionNote, interventionsFromLogLines, withInterventions } from '../server/magic/bridge-interventions.mjs';
import { readBridgeEnding } from '../server/magic/bridge-ending.mjs';

const rec = (over = {}) => ({
  id: 'bi-1', actor: 'bridge', turn: 11, step: 'DECLARE_ATTACKERS', prompt: 'GAME_SELECT', message: 'Select attackers',
  reason_code: 'loop_repeat', trigger_fingerprint: 'ab12', response_sent: 'declared no attackers', outcome: 'pending', ...over,
});

test('a record delivered twice is kept once, and a later copy brings its outcome', () => {
  const saved = [];
  const iv = createInterventions({ write: d => saved.push(d) });
  iv.take({ bridge_interventions: [rec()] });
  iv.take({ bridge_interventions: [rec()] });
  assert.equal(iv.list().length, 1);
  assert.equal(saved.length, 1, 'an identical copy is not saved again');
  iv.take({ bridge_interventions: [rec({ outcome: 'advanced' })] });
  assert.equal(iv.list().length, 1);
  assert.equal(iv.list()[0].outcome, 'advanced');
  iv.mergeLog([rec({ outcome: 'pending' })]);
  assert.equal(iv.list()[0].outcome, 'advanced', 'an older copy from the log never takes back a known outcome');
  assert.deepEqual(iv.list()[0].sources, ['result', 'bridge_log']);
});

test('several records in one result, and a stall, are all kept', () => {
  const iv = createInterventions();
  iv.take({ bridge_interventions: [rec(), rec({ id: 'bi-2', reason_code: 'mana_no_source' }), rec({ id: 'bi-3', reason_code: 'loop_unresolved', outcome: 'stalled' })] });
  assert.equal(iv.list().length, 3);
  assert.equal(iv.stalled, true);
  assert.equal(createInterventions().take({ bridge_stalled: true }) && true, true);
});

test('volume diagnostics are kept but tell Steve nothing', () => {
  const iv = createInterventions();
  iv.take({ bridge_diagnostics: [{ kind: 'interaction_volume', interactions_this_turn: 50 }] });
  assert.equal(iv.diagnostics().length, 1);
  assert.deepEqual(iv.untold(), []);
});

test('Steve hears about each record once, as something done to his game', () => {
  const iv = createInterventions();
  iv.take({ bridge_interventions: [rec()] });
  const first = iv.untold();
  assert.equal(first.length, 1);
  assert.deepEqual(iv.untold(), []);
  const note = interventionNote(first);
  assert.match(note, /=== THE BRIDGE ACTED FOR YOU ===/u);
  assert.match(note, /not your choices/u);
  assert.match(note, /turn 11, declare attackers: at "Select attackers" the bridge declared no attackers, because the same prompt kept coming back/u);
  assert.equal(interventionNote([]), '');
});

test('interventionLine names an unknown reason as given', () => {
  assert.match(interventionLine(rec({ reason_code: 'something_new', outcome: undefined, turn: -1 })), /because something_new\.$/u);
});

test('every bridge call goes through the record', async () => {
  const iv = createInterventions();
  const bridge = withInterventions({
    call: async () => ({ ok: 1, bridge_interventions: [rec()] }),
    readChoice: async () => ({ bridge_interventions: [rec({ id: 'bi-2' })] }),
    url: 'x',
  }, iv);
  assert.equal((await bridge.call('pass_priority', {})).ok, 1);
  await bridge.readChoice();
  assert.equal(bridge.url, 'x');
  assert.deepEqual(iv.list().map(r => r.id), ['bi-1', 'bi-2']);
});

test('records logged right before the end are read from the bridge log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bi-log-'));
  try {
    const file = path.join(dir, 'steve-bridge-game-19000.log');
    const since = Date.parse('2026-12-19T15:00:00Z');
    const lines = [
      { ts: '2026-12-19T14:59:00Z', method: 'BRIDGE_INTERVENTION', data: JSON.stringify(rec({ id: 'old' })) },
      { ts: '2026-12-19T15:01:00Z', method: 'BRIDGE_INTERVENTION', data: JSON.stringify(rec({ outcome: 'game_over' })) },
      { ts: '2026-12-19T15:01:01Z', method: 'GAME_OVER', data: '' },
    ];
    fs.writeFileSync(file, `${lines.map(l => JSON.stringify(l)).join('\n')}\n{"ts":"2026-12-19T15:02`);
    assert.deepEqual(interventionsFromLogLines(lines, since).map(r => r.id), ['bi-1']);
    const ending = await readBridgeEnding(file, { since });
    assert.equal(ending.game_over, true);
    assert.equal(ending.interventions.length, 1);
    assert.equal(ending.interventions[0].outcome, 'game_over');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
