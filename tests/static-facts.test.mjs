// Environment 35: the recorded failures from 2026-12-18 as regression positions (synthetic copies; game data stays out
// of Git). Each one checks what the board now works out for him.
import test from 'node:test';
import assert from 'node:assert/strict';
import { combatRestriction, exileTotal, landLabel, landwalkLine, defendRecheck } from '../server/magic/static-facts.mjs';
import { renderDecision, renderBoard } from '../server/magic/decide.mjs';
import { createLedger, applyOps } from '../server/magic/plans.mjs';

const KETRAMOSE_RULES = ['Menace', 'Lifelink', 'Indestructible',
  "{this} can't attack or block unless there are seven or more cards in exile.",
  'Whenever one or more cards are put into exile from graveyards and/or the battlefield during your turn, you draw a card and lose 1 life.'];
const ketramose = (id = 'p11', extra = {}) => ({ id, name: 'Ketramose, the New Dawn', power: '4', toughness: '4', rules: KETRAMOSE_RULES, ...extra });
const exile = n => Array.from({ length: n }, (_, i) => ({ id: `x${i}`, name: `Exiled ${i}` }));
const LORD = { id: 'p8', name: 'Lord of Atlantis', power: '4', toughness: '4', rules: ['Other Merfolk get +1/+1 and have islandwalk.', "Islandwalk (This creature can't be blocked as long as defending player controls an Island.)"] };

/** Game 2026-12-18_03-47 at the turn-6 attack: Ketramose and Riddler, 6 cards in exile, shocklands that are Islands. */
function merfolkBoard({ exiled = 6, lands } = {}) {
  return [
    { is_you: true, name: 'Steve', life: 12, hand: [], exile: exile(Math.min(exiled, 4)),
      battlefield: [ketramose(), { id: 'p14', name: 'Quantum Riddler', power: '4', toughness: '6', rules: ['Flying'] },
        ...(lands ?? [{ id: 'p29', name: 'Hallowed Fountain', is_land: true }, { id: 'p16', name: 'Undercity Sewers', is_land: true },
          { id: 'p42', name: 'Plains', is_land: true }, { id: 'p21', name: 'Bleachbone Verge', is_land: true }])] },
    { is_you: false, name: 'Mage', life: 14, exile: exile(Math.max(exiled - 4, 0)), battlefield: [LORD, { id: 'p5', name: 'Island', is_land: true }] },
  ];
}

test('env 35 replay: Ketramose at six cards in exile reads as unable to attack or block now', () => {
  const board = merfolkBoard();
  assert.equal(exileTotal(board), 6, 'both exile zones count');
  const r = combatRestriction(board[0].battlefield[0], board);
  assert.deepEqual([r.canAttack, r.canBlock], [false, false]);
  assert.equal(r.text, "can't attack or block now: 6 of 7 cards in exile");
  const at7 = merfolkBoard({ exiled: 7 });
  assert.equal(combatRestriction(at7[0].battlefield[0], at7).text, 'can attack or block now (7 of 7 cards in exile)');
  // XMage's own count line wins over the zones it sent.
  const counted = merfolkBoard({ exiled: 2 });
  counted[0].battlefield[0] = ketramose('p11', { rules: [...KETRAMOSE_RULES, 'The number of cards owned by all players in exile: 9'] });
  assert.equal(exileTotal(counted), 9);
  assert.match(renderBoard(board), /\[UNTAPPED, can't attack or block now: 6 of 7 cards in exile\] p11 Ketramose/);
  assert.equal(combatRestriction(board[0].battlefield[1], board), null, 'Riddler is unrestricted');
});

test('env 35 replay: lands show their types, so the Gloomlake Verge choice sees the Islands he already has', () => {
  const board = merfolkBoard();
  const text = renderBoard(board);
  assert.match(text, /p29 Hallowed Fountain \(Plains Island\)/);
  assert.match(text, /p16 Undercity Sewers \(Island Swamp\)/);
  assert.doesNotMatch(text, /p42 Plains \(/, 'basics are already their type');
  assert.equal(landLabel({ id: 'p21', name: 'Bleachbone Verge' }), 'p21 Bleachbone Verge', 'a land without basic types stays plain');
  // Harbinger of the Seas: every nonbasic is an Island.
  const harbinger = merfolkBoard();
  harbinger[1].battlefield.push({ id: 'p90', name: 'Harbinger of the Seas', power: '2', toughness: '3', rules: ['Nonbasic lands are Islands.'] });
  assert.equal(landLabel({ id: 'p21', name: 'Bleachbone Verge' }, harbinger), 'p21 Bleachbone Verge (Island)');
});

test('env 35 replay: the Merfolk show as unblockable, so holding Riddler back reads as no defence', () => {
  const board = merfolkBoard();
  assert.equal(landwalkLine(LORD, board, board[1]),
    "can't be blocked by you: islandwalk, and you control Islands (Hallowed Fountain, Undercity Sewers)");
  const dry = merfolkBoard({ lands: [{ id: 'p42', name: 'Plains', is_land: true }] });
  assert.equal(landwalkLine(LORD, dry, dry[1]), 'islandwalk, but you control no Islands, so it can be blocked');
  assert.equal(landwalkLine(board[0].battlefield[1], board, board[0]), null, 'no landwalk, no line');
});

test('env 35 replay: a defend commitment on a creature that cannot block is refused now, conditioned, or rechecked later', () => {
  const board = merfolkBoard();
  const base = applyOps(createLedger({ commander: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Stabilize' }], { planning: 1, decision: 1 });
  const policy = extra => ({ op: 'establish', type: 'policy', text: 'Keep Ketramose home', kind: 'defend', strength: 'require', cards: ['p11'],
    scope: { decisions: ['declare_attackers', 'declare_blockers'] }, when: ['opponent_raw_lethal_pressure'], ...extra });
  // Immediate: this turn, no prerequisite: refused with the status.
  const now = applyOps(base.ledger, [policy({ lifetime: { bind: 'turn' } })], { planning: 2, decision: 5, board });
  assert.equal(now.rejected.length, 1);
  assert.match(now.rejected[0].error, /p11 Ketramose, the New Dawn can't attack or block now: 6 of 7 cards in exile/);
  // Conditional: this turn, with how it gets there.
  const cond = applyOps(base.ledger, [policy({ lifetime: { bind: 'turn' }, prerequisite: 'Evoke Solitude first, exiling a seventh card' })], { planning: 2, decision: 5, board });
  assert.deepEqual(cond.rejected, []);
  const kept = cond.ledger.entries.find(e => e.type === 'policy').versions.at(-1);
  assert.equal(kept.defend_condition.prerequisite, 'Evoke Solitude first, exiling a seventh card');
  // Future: game-long, kept and rechecked at the combat window.
  const later = applyOps(base.ledger, [policy({ lifetime: { bind: 'game' } })], { planning: 2, decision: 5, board });
  assert.deepEqual(later.rejected, []);
  const atCombat = defendRecheck(later.ledger, { board, message: 'Select attackers' });
  assert.equal(atCombat.length, 1);
  assert.match(atCombat[0], /keeps p11 Ketramose, the New Dawn home to block, but it can't attack or block now: 6 of 7/);
  assert.deepEqual(defendRecheck(later.ledger, { board, message: 'Play spells and abilities' }), [], 'only at a combat window');
  assert.deepEqual(defendRecheck(later.ledger, { board: merfolkBoard({ exiled: 7 }), message: 'Select attackers' }), [], 'able to block: nothing to say');
});

test('env 35 replay: Ketramose in hand says how it would enter', () => {
  const board = merfolkBoard({ exiled: 3 });
  board[0].battlefield = board[0].battlefield.filter(c => c.id !== 'p11');
  board[0].hand = [ketramose('p38', { mana_cost: '{1}{W}{B}' })];
  const text = renderDecision({ board, action_type: 'GAME_SELECT', message: 'Play spells and abilities', context: 'T5 Steve main 1', choices: [] });
  assert.match(text, /if cast now: can't attack or block now: 3 of 7 cards in exile\] p38 Ketramose/);
});

test('turn-six Boots replay shows both ends of the current attachment in Planner and executor prompts', () => {
  // 2026-12-21_15-23-12_knowledge #79 and #90, using the bridge's recorded attachment fields.
  const boots = { id: 'p44', name: 'Swiftfoot Boots', card_types: ['Artifact'], rules: ['Equipped creature has hexproof and haste.'] };
  const reaver = { id: 'p6', name: "Liliana's Reaver", card_types: ['Creature'], power: '4', toughness: '3' };
  const zombie = { id: 'p50', name: 'Zombie Token', card_types: ['Creature'], power: '2', toughness: '2' };
  const boardWithBootsOn = host => [{ name: 'Mage', life: 30, battlefield: [
    ...[reaver, zombie].map(c => c.id === host.id ? { ...c, attachments: [{ id: boots.id, name: boots.name }], rules: ['Hexproof', 'Haste'] } : c),
    { ...boots, attached_to: host.name, attached_to_id: host.id },
  ] }];
  const replay = board => renderDecision({ board, action_type: 'GAME_SELECT', message: 'Play spells and abilities', choices: [] });
  for (const text of [renderBoard(boardWithBootsOn(reaver)), replay(boardWithBootsOn(reaver))]) {
    assert.match(text, /\[UNTAPPED, attachments: p44 Swiftfoot Boots\] p6 Liliana's Reaver .*Hexproof/);
    assert.match(text, /\[UNTAPPED, attached to p6 Liliana's Reaver\] p44 Swiftfoot Boots/);
  }
  const after = replay(boardWithBootsOn(zombie));
  assert.match(after, /\[UNTAPPED, attached to p50 Zombie Token\] p44 Swiftfoot Boots/);
  assert.match(after, /\[UNTAPPED, attachments: p44 Swiftfoot Boots\] p50 Zombie Token/);
  assert.match(after, /\[UNTAPPED\] p6 Liliana's Reaver/);
});

test('a creature can show multiple attachments, and an Aura can identify an enchanted land across seats', () => {
  const board = [
    { is_you: true, name: 'Steve', life: 20, battlefield: [
      { id: 'p30', name: 'Rancor', card_types: ['Enchantment'], attached_to: 'Grizzly Bears', attached_to_id: 'p10' },
      { id: 'p31', name: 'Utopia Sprawl', card_types: ['Enchantment'], attached_to: 'Forest', attached_to_id: 'p11' },
    ] },
    { name: 'Mage', life: 20, battlefield: [
      { id: 'p10', name: 'Grizzly Bears', card_types: ['Creature'], power: '4', toughness: '2', attachments: [
        { name: 'Rancor', id: 'p30' }, { name: 'Swiftfoot Boots', id: 'p32' },
      ] },
      { id: 'p11', name: 'Forest', card_types: ['Land'], attachments: [{ name: 'Utopia Sprawl', id: 'p31' }] },
      { id: 'p32', name: 'Swiftfoot Boots', card_types: ['Artifact'], attached_to: 'Grizzly Bears', attached_to_id: 'p10' },
      { id: 'p33', name: 'Skullclamp', card_types: ['Artifact'] },
    ] },
  ];
  const text = renderBoard(board);
  assert.match(text, /attachments: p30 Rancor, p32 Swiftfoot Boots\] p10 Grizzly Bears/);
  assert.match(text, /attached to p10 Grizzly Bears\] p30 Rancor/);
  assert.match(text, /p11 Forest \[attachments: p31 Utopia Sprawl\]/);
  assert.match(text, /attached to p11 Forest\] p31 Utopia Sprawl/);
  assert.match(text, /\[UNTAPPED\] p33 Skullclamp/);
});
