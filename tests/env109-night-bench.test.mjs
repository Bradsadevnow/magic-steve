// Environment 109, from the night bench of 2026-12-30.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGameRecord } from '../server/magic/record.mjs';
import { playGame } from '../server/magic/play.mjs';
import { billInProgress, liveMana } from '../server/magic/mana-payment.mjs';
import { onlyManaForBill, parseReply, paymentLines, validateReply } from '../server/magic/decide.mjs';

const SIX = '{2}{G}{G}, {T}: Add {G}{G}{G}{G}{G}{G}. Spend this mana only to cast creature spells or activate abilities of creatures.';
const LANDS = 'Spend this mana only to activate abilities of land sources.';
const land = (id, name, ...rules) => ({ id, name, rules, tapped: false, card_types: ['Land'] });
const castle = id => land(id, 'Castle Garenbrig', '{this} enters tapped unless you control a Forest.', '{T}: Add {G}.', SIX);
const citadel = land('p16', 'Sunken Citadel', '{this} enters tapped. As it enters, choose a color.', '{T}: Add one mana of the chosen color.', `{T}: Add two mana of the chosen color. ${LANDS}`, 'Chosen color: Green');
const field = () => [castle('p11'), castle('p25'), land('p91', 'Forest', '{T}: Add {G}.'), citadel];
const stack = [{ owner: 'Steve', name: "Summoner's Pact", source_card: "Summoner's Pact", source_id: 'p98', ability_text: ": At the beginning of your next upkeep, pay {2}{G}{G}. If you don't, you lose the game." }];
const state = (battlefield, more) => ({ stack, board: [{ name: 'Steve', is_you: true, battlefield, hand: [] }], ...more });
const ask = battlefield => state(battlefield, { action_type: 'GAME_ASK', response_type: 'boolean', message: 'Pay {2}{G}{G}?', choices: [] });
const which = (battlefield, message, ...descriptions) => state(battlefield, { action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message, choices: descriptions.map((description, index) => ({ index, description })) });

test('the lost Pact (05-29-32 #90-92): each land question knows the bill, and its one usable mana is not asked about', () => {
  const lands = field();
  assert.match(paymentLines(ask(lands)).join('\n'), /You can pay \{2\}\{G\}\{G\}\./u);
  const bill = billInProgress(null, ask(lands));
  const p = { ...which(lands, 'Choose which mana to produce from Castle Garenbrig (tapping to pay for a spell)', '{T}: Add {G}.', SIX), };
  p.bill = billInProgress(bill, p);
  const text = paymentLines(p).join('\n');
  assert.match(text, /You are paying \{2\}\{G\}\{G\} for Summoner's Pact\. You are not casting a spell.*you lose the game/u);
  assert.match(text, /Still owed: \{2\}\{G\}\{G\}/u);
  assert.match(text, /"0" \{T\} → \{G\}\. Keeps it payable\./u);
  assert.match(text, /"1" .*This mana can't be spent on Summoner's Pact/u);
  assert.equal(onlyManaForBill(p), '0');
  const after = lands.map(c => (c.id === 'p11' ? { ...c, tapped: true } : c));
  const q = which(after, 'Choose spell or ability to play: Sunken Citadel', '{T}: Add one mana of the chosen color.', `{T}: Add two mana of the chosen color. ${LANDS}`);
  q.bill = billInProgress(bill, q);
  assert.equal(onlyManaForBill(q), '0');
});

test('a bill ends at the next priority stop, and a land with a real choice is still his', () => {
  const bill = billInProgress(null, ask(field()));
  assert.equal(billInProgress(bill, { action_type: 'GAME_SELECT' }), null);
  assert.equal(billInProgress(bill, { action_type: 'GAME_ASK', casting: { name: 'Bolt' } }), null);
  const foundry = land('p1', 'Sacred Foundry', '{T}: Add {R} or {W}.');
  const p = which([foundry], 'Choose which mana to produce from Sacred Foundry (tapping to pay for a spell)', '{T}: Add {R}.', '{T}: Add {W}.');
  assert.equal(onlyManaForBill({ ...p, bill }), null);
  assert.equal(onlyManaForBill(p), null, 'no bill, no answer for him');
});

test('Sunken Citadel counts for one of its color toward a spell', () => {
  const spell = { name: 'Primeval Titan', type_line: 'Creature — Giant', types: ['Creature'], subtypes: ['Giant'], colorless: false };
  const mana = liveMana({ battlefield: [citadel], mana_pool: {} }, null, spell);
  assert.equal(mana.unknown, false);
  assert.deepEqual(mana.sources[0].abilities.map(a => a.options), [[['G']], []]);
});

test('marks around a right answer come off; anything with two readings stays as written', () => {
  const said = reply => parseReply(JSON.stringify({ why: 'x', ...reply }));
  const quoted = said({ choice: '"0"' });
  assert.equal(quoted.reply.choice, '0');
  assert.equal(quoted.repaired, 'extra_quotes');
  assert.equal(said({ choice: "'p15'" }).reply.choice, 'p15');
  assert.equal(said({ mana_plan: 'p40,U,p68,U,p12,R' }).reply.mana_plan, 'p40:U,p68:U,p12:R');
  assert.equal(said({ mana_plan: 'p10:pU,p11:G' }).reply.mana_plan, 'p10:U,p11:G');
  assert.equal(said({ mana_plan: 'p18:p97:p92' }).reply.mana_plan, 'p18:p97:p92');
  assert.equal(said({ choice: 'p15', mana_plan: 'p1,p2:G' }).repaired, undefined);
  assert.equal(said({ choice: '{"amounts": [2]}' }).reply.choice, '{"amounts": [2]}');
  assert.equal(said({ choice: '"p15" or "p25"' }).reply.choice, '"p15" or "p25"');
  const p = { action_type: 'GAME_TARGET', response_type: 'select', choices: [{ id: 'p15' }, { id: 'p25' }] };
  assert.equal(validateReply(quoted.reply, { ...p, choices: [{ index: 0 }, { index: 1 }] }).ok, true);
});

test('played through: he says yes to the Pact, and its two land questions never reach the model', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pact-bill-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = createGameRecord({ mode: 'planning' }, { dir });
  const lands = field(), tapped = lands.map(c => (c.id === 'p11' ? { ...c, tapped: true } : c));
  const common = n => ({ action_pending: true, game_seq: n, required: false, can_cancel: true, context: 'T6 Beginning/Upkeep (Steve)' });
  const asks = [
    { ...ask(lands), ...common(1) },
    { ...which(lands, 'Choose which mana to produce from Castle Garenbrig (tapping to pay for a spell)', '{T}: Add {G}.', SIX), ...common(2) },
    { ...which(tapped, 'Choose spell or ability to play: Sunken Citadel', '{T}: Add one mana of the chosen color.', `{T}: Add two mana of the chosen color. ${LANDS}`), ...common(3) },
  ];
  const sent = [];
  let at = 0, asked = 0;
  const bridge = { async call(name, args) {
    if (name === 'pass_priority') return asks[at] ?? { game_over: true };
    if (name === 'choose_action') { sent.push(args.choice); at += 1; return asks[at] ?? { game_over: true }; }
    if (name === 'get_game_history') return { history: '', cursor: 1, event_count: 0 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  await playGame({ bridge, record, commander: true, callRetryMs: 0, callModel: async ({ messages }) => { if (/Pay \{2\}\{G\}\{G\}\?|Garenbrig \(|play: Sunken/u.test(/Decision: .*/u.exec(messages.at(-1).content)?.[0] ?? '')) asked++; return { content: '{"why":"pay","choice":"\\"yes\\""}' }; } });
  assert.deepEqual(sent, ['yes', '0', '0']);
  assert.equal(asked, 1, 'only the Pact question was put to the model');
});
