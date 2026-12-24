// Environment 45 (2026-12-18): payable cast modes, suspends recorded as suspends, and the ending read from the bridge log.
// Game 2026-12-18_19-19-15: Rift Bolt chosen as "a direct win if cast now" with two Mountains was suspended, nothing
// said so, and the game's real ending (Mage fetched Steam Vents at 2 life and paid 2) was missing from the record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { castModes, paymentNote, renderDecision } from '../server/magic/decide.mjs';
import { settleSuspend, suspendRecord, suspendRule, watchSuspend, withSuspends } from '../server/magic/suspends.mjs';
import { bridgeLogFile, endingFromLines, lifeFromUpdate, readBridgeEnding } from '../server/magic/bridge-ending.mjs';

const RIFT = ['{this} deals 3 damage to any target.', 'Suspend 1&mdash;{R} (Rather than cast this card from your hand, you may pay {R} and exile it with a time counter on it.)'];
const mountain = (id, tapped = false) => ({ id, name: 'Mountain', card_types: ['Land'], tapped });
const bolt = { id: 'p20', name: 'Rift Bolt', mana_cost: '{2}{R}', rules: RIFT };

function priority({ lands = [mountain('p13'), mountain('p64')], hand = [bolt], exile = [], stack = [] } = {}) {
  return {
    action_type: 'GAME_SELECT', action_pending: true, message: 'Play spells and abilities', context: 'T4 Precombat Main',
    choices: hand.map((c) => ({ id: c.id, name: c.name, action: 'cast', mana_cost: c.mana_cost })),
    stack,
    board: [
      { name: 'Steve', is_you: true, life: 13, library_size: 40, hand, battlefield: lands, graveyard: [], exile },
      { name: 'Mage', life: 3, library_size: 40, hand_size: 4, battlefield: [], graveyard: [], exile: [] },
    ],
  };
}

test('each cost of a card with another casting mode says whether his untapped lands pay it', () => {
  const text = renderDecision(priority(), { feasibility: true });
  assert.match(text, /Rift Bolt \(cast, \{2\}\{R\} — not payable from your untapped lands \(they make 2; missing more mana\), or suspend 1 for \{R\} — payable from your untapped lands: cast free at your next upkeep, not now\)/u);
  const three = renderDecision(priority({ lands: [mountain('a'), mountain('b'), mountain('c')] }), { feasibility: true });
  assert.match(three, /\{2\}\{R\} — payable from your untapped lands, or suspend/u);
});

test('a plain spell is labelled as before, and costs that cannot be checked get no note', () => {
  const shock = { id: 'p9', name: 'Shock', mana_cost: '{R}', rules: ['{this} deals 2 damage to any target.'] };
  assert.match(renderDecision(priority({ hand: [shock] }), { feasibility: true }), /Shock \(cast, \{R\} — payable from your untapped lands\) -> "p9"/u);
  const pay = paymentNote([mountain('a')]);
  assert.equal(pay('{X}{R}'), '');
  assert.equal(pay('{R/W}'), '');
  assert.deepEqual(castModes(RIFT), ['or suspend 1 for {R}: cast free at your next upkeep, not now']);
});

// Environment 89: a mana creature whose mana is read is counted; the bridge taps it to pay.
test('other mana sources are counted when read, and still short of the cost is said', () => {
  const pay = paymentNote([mountain('a'), { id: 'e', name: 'Elvish Mystic', card_types: ['Creature'], rules: ['{T}: Add {G}.'] }]);
  assert.match(pay('{2}{R}'), /not payable from your untapped lands and Elvish Mystic \(they make 1, plus 1 from those; missing more mana\)/u);
});

test('a suspend card he chose that lands in his exile is recorded as suspended and marked there', () => {
  assert.deepEqual(suspendRule(RIFT), { counters: 1, cost: '{R}' });
  const watch = watchSuspend(priority(), 'p20', { n: 77, turn: 5 });
  assert.equal(watch.id, 'p20');
  const after = priority({ hand: [], exile: [bolt] });
  const outcome = settleSuspend(watch, after);
  assert.equal(outcome, 'suspended');
  const rec = suspendRecord(watch, outcome);
  assert.equal(rec.note, 'suspended for {R}, not cast: 1 time counter');
  assert.match(rec.inferred, /XMage sends no time counters/u);
  const shown = renderDecision(withSuspends(after, new Map([[watch.id, watch]])), { feasibility: true });
  assert.match(shown, /\[suspended by you on turn 5 \(inferred: XMage sends no time counters\); comes off at your next upkeep and is cast free then, not now\] p20 Rift Bolt/u);
});

test('a hard-cast suspend card is recorded as cast, and a card that left exile is no longer marked', () => {
  const watch = watchSuspend(priority({ lands: [mountain('a'), mountain('b'), mountain('c')] }), 'p20', { n: 3, turn: 2 });
  assert.equal(settleSuspend(watch, priority({ hand: [], stack: [{ id: 'p20', name: 'Rift Bolt', owner: 'Steve' }] })), 'cast');
  assert.equal(settleSuspend(watch, priority({ hand: [] })), null);   // in between: not in hand, exile, stack or graveyard
  const suspended = new Map([['p20', watch]]);
  const gone = priority({ hand: [] });
  assert.equal(withSuspends(gone, suspended), gone);
  assert.equal(suspended.size, 0);
});

test('choosing a card without suspend starts no watch', () => {
  const shock = { id: 'p9', name: 'Shock', mana_cost: '{R}', rules: ['{this} deals 2 damage to any target.'] };
  assert.equal(watchSuspend(priority({ hand: [shock] }), 'p9', { n: 1, turn: 1 }), null);
  assert.equal(watchSuspend(priority(), 'no', { n: 1, turn: 1 }), null);
});

const LOG = [
  { ts: '2026-12-18T11:21:16.02-08:00', method: 'CHATMESSAGE', data: 'GAME: <font>Steve</font> casts Mishra\'s Bauble' },
  { ts: '2026-12-18T11:21:23.54-08:00', method: 'CHATMESSAGE', data: 'GAME: <font color=\'#20B2AA\'>Mage</font> loses 1 life from <font>Scalding Tarn</font> [0bc]' },
  { ts: '2026-12-18T11:21:24.07-08:00', method: 'CHATMESSAGE', data: 'GAME: <font>Mage</font> loses 2 life from <font>Steam Vents</font> [c84]' },
  { ts: '2026-12-18T11:21:24.09-08:00', method: 'GAME_UPDATE', data: 'T5 Postcombat Main | Mage:0hp,4h,9bf | Steve(me):6hp,2h,2bf | Hand:[Mishra\'s Bauble]' },
  { ts: '2026-12-18T11:21:24.10-08:00', method: 'CHATMESSAGE', data: 'GAME: <font>Mage</font> lost the game due life is 0 or less' },
  { ts: '2026-12-18T11:21:24.11-08:00', method: 'GAME_OVER', data: 'Game over' },
  { ts: '2026-12-18T11:30:00.00-08:00', method: 'CHATMESSAGE', data: 'GAME: a later game' },
];

test('the ending after the last pull is read from the bridge log, up to GAME_OVER', () => {
  assert.deepEqual(lifeFromUpdate(LOG[3].data), [{ seat: 'Mage', life: 0 }, { seat: 'Steve', life: 6 }]);
  const ending = endingFromLines(LOG, Date.parse('2026-12-18T11:21:23.5-08:00'));
  assert.deepEqual(ending.events, ['Mage loses 1 life from Scalding Tarn [0bc]', 'Mage loses 2 life from Steam Vents [c84]', 'Mage lost the game due life is 0 or less']);
  assert.deepEqual(ending.life, [{ seat: 'Mage', life: 0 }, { seat: 'Steve', life: 6 }]);
  assert.equal(ending.game_over, true);
});

test('the bridge log file is read from its tail, and a missing file or a stale log gives nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ending-'));
  const file = path.join(dir, 'steve-bridge-game-19000.log');
  fs.writeFileSync(file, `not json\n${LOG.map((l) => JSON.stringify(l)).join('\n')}\n`);
  const ending = await readBridgeEnding(file, { since: Date.parse('2026-12-18T11:21:23.5-08:00') });
  assert.equal(ending.source, 'bridge_log');
  assert.equal(ending.events.length, 3);
  assert.equal(await readBridgeEnding(file, { since: Date.parse('2026-12-19T00:00:00Z') }), null);
  assert.equal(await readBridgeEnding(path.join(dir, 'missing.log'), { since: 0 }), null);
  assert.equal(bridgeLogFile(19000, { MAGIC_BRIDGE_LOG_DIR: dir }), file);
  fs.rmSync(dir, { recursive: true, force: true });
});
