import assert from 'node:assert/strict';
import test from 'node:test';
import { blockError, blockOptions } from '../server/magic/block-assignment.mjs';
import { ENV_VERSION } from '../server/magic/decide.mjs';

// The first pod with table talk, 2026-12-31_16-29-14_table_fda8, from Codex's flags.
test('environment 116', () => assert.ok(ENV_VERSION >= 116));

const ask = lands => ({ action_type: 'GAME_SELECT', choices: [{ id: 'p7', name: 'Kynaios and Tiro of Meletis', choice_type: 'blocker', power: '2', toughness: '8' }],
  incoming_attackers: [{ id: 'p10', name: 'Changeling Outcast', power: '4', toughness: '4' }, { id: 'p503', name: 'Squid Token', power: '4', toughness: '4' }, { id: 'p313', name: 'Bear', power: '2', toughness: '2' }],
  board: [
    { name: 'Codex', is_you: true, battlefield: [{ id: 'p7', name: 'Kynaios and Tiro of Meletis', rules: [] }, ...lands] },
    { name: 'Antigravity', battlefield: [{ id: 'p99', name: 'Island' }, { id: 'p10', name: 'Changeling Outcast', rules: ["{this} can't block and can't be blocked."] },
      { id: 'p503', name: 'Squid Token', rules: ["Islandwalk <i>(This creature can't be blocked as long as defending player controls an Island.)</i>"] }, { id: 'p313', name: 'Bear', rules: [] }] }] });

test('islandwalk counts only while the defender has an Island', () => {
  const p = ask([{ id: 'p97', name: 'Island' }]);
  assert.equal(blockOptions(p, p.choices[0]), " — can block p313 Bear; can't block p10 Changeling Outcast (can't be blocked), p503 Squid Token (landwalk: you control Island)");
  assert.match(blockError(p, ['p7:p503']), /landwalk/u);
  const dry = ask([{ id: 'p40', name: 'Plains' }]);
  assert.match(blockOptions(dry, dry.choices[0]), /can block p503 Squid Token, p313 Bear; can't block p10/u);
});
