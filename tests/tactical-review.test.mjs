import test from 'node:test';
import assert from 'node:assert/strict';
import { combatValuation } from '../server/magic/combat-valuation.mjs';
import { plannerAudit } from '../server/magic/planner-audit.mjs';
import { acceptSequence, observeSequence, sequencingReview } from '../server/magic/tactical-sequence.mjs';
import { reviewTactics, tacticalPrompt } from '../server/magic/tactical-review.mjs';

const creature = (id, name, power, toughness, rules = []) => ({ id, name, power, toughness, rules, card_types: ['Creature'], tapped: false });
const zhulodok = creature('p49', 'Zhulodok, Void Gorger', 7, 4, ['Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade."']);
const slime = creature('p5', 'Acidic Slime', 2, 2, ['Deathtouch']);
const zombie = creature('p11', 'Vulturous Zombie', 6, 6, ['Flying']);
const dust = { id: 'p12', name: 'All Is Dust', mana_cost: '{7}' };
const drawbridge = creature('p85', 'Crashing Drawbridge', 0, 4, ['Defender', '{T}: Creatures you control gain haste until end of turn.']);
const kozilek = creature('p4', 'Kozilek, the Great Distortion', 12, 12, ['Menace']);
const land = (id, name, rules) => ({ id, name, card_types: ['Land'], tapped: false, rules });
const passage = land('p108', "Rogue's Passage", ['{T}: Add {C}.', "{4}, {T}: Target creature can't be blocked this turn."]);
const temple = land('p105', 'Eldrazi Temple', ['{T}: Add {C}.',
  '{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.']);
const wastes = id => land(id, 'Wastes', ['{T}: Add {C}.']);
const board = (ours, theirs = [], { life = 32, hand = [] } = {}) => [
  { is_you: true, name: 'Steve', life, hand, battlefield: ours },
  { is_you: false, name: 'Mage', life: 38, battlefield: theirs },
];
const block = (ours, attackers, life, hand = []) => ({
  action_type: 'GAME_SELECT', message: 'Select blockers',
  choices: ours.map(card => ({ ...card, choice_type: 'blocker' })),
  board: board(ours, attackers, { life, hand }), incoming_attackers: attackers,
});
const option = (review, pair) => review.options.find(row => row.pairs.join() === pair);

test('the same Zhulodok trade exposes different survival consequences with the same lost engine', () => {
  for (const life of [32, 15, 8]) {
    const value = combatValuation(block([zhulodok], [slime, zombie], life, [dust]));
    assert.equal(option(value, '').life, life - 8);
    assert.equal(option(value, 'p49:p5').life, life - 6);
    assert.deepEqual(option(value, 'p49:p5').lost[0].enabled, ['All Is Dust (p12)']);
    assert.deepEqual(option(value, 'p49:p5').lost[0].replacements, []);
    assert.equal(value.options.some(row => row.pairs.includes('p49:p11')), false, 'a ground blocker cannot block the flyer');
    const baseline = value.lines.find(line => line.startsWith('No blocks'));
    assert.match(baseline, life === 8 ? /0 life \(lethal\)/ : new RegExp(`${life - 8} life\\.`));
    if (life === 15) assert.match(baseline, /enough for lethal if they get through again/);
    assert.ok(value.lines.at(-1).includes('routes to winning'));
  }
});

test('the final block separates a surviving block from a fatal one', () => {
  const solemn = creature('p97', 'Solemn Simulacrum', 2, 2, ['When {this} dies, you may draw a card.']);
  const mortivore = creature('p81', 'Mortivore', 5, 5);
  const scare = creature('p3', 'Scaretiller', 1, 4);
  const p = block([solemn], [scare, { ...zombie, power: 5, toughness: 5 }, mortivore], 9);
  const value = combatValuation(p);
  assert.equal(option(value, 'p97:p81').life, 3);
  assert.equal(option(value, 'p97:p3').life, -1);
  assert.match(value.lines.find(line => line.startsWith('p97:p81')), /enough for lethal if they get through again/);
  const unknown = combatValuation(block([solemn], [{ ...mortivore, rules: ['Trample'] }], 9));
  assert.deepEqual(unknown.options, [], 'unsupported combat is held as unverified');
});

test('sequence checkpoints wait for observations, preserve order, and drop a line that loses a required permanent', () => {
  const start = { action_type: 'GAME_SELECT', context: 'T10 Precombat Main (Steve) YOUR_MAIN',
    board: board([drawbridge], [], { hand: [kozilek] }) };
  const proposed = { goal: 'Attack with hasty Kozilek', keep: ['p85'], steps: [
    { do: 'Let Kozilek resolve', card: 'p4', until: 'battlefield', during: 'your_main' },
    { do: 'Grant haste', card: 'p4', until: 'haste' },
    { do: 'Attack', card: 'p4', until: 'attacking' },
  ] };
  const { line } = acceptSequence(proposed, start, 164);
  const onStack = { ...start, board: board([drawbridge]), stack: [{ name: kozilek.name, owner: 'Steve' }] };
  assert.equal(observeSequence(line, onStack).line.cursor, 0);
  const afterCast = { ...start, board: board([drawbridge, kozilek]) };
  const first = observeSequence(line, afterCast);
  assert.equal(first.transition.event, 'advanced');
  assert.equal(first.line.cursor, 1);
  assert.equal(observeSequence(first.line, afterCast).line.cursor, 1, 'an accepted activation does not establish haste');
  const withHaste = { ...start, board: board([drawbridge, { ...kozilek, rules: ['Menace', 'Haste'] }]) };
  const second = observeSequence(first.line, withHaste);
  assert.equal(second.line.cursor, 2);
  assert.equal(observeSequence(second.line, { ...withHaste, combat: [{ attackers: [kozilek] }] }).transition.event, 'completed');
  const lost = observeSequence(first.line, { ...start, board: board([kozilek]) });
  assert.equal(lost.transition.event, 'invalidated');
  assert.equal(lost.line, null);
  assert.match(acceptSequence({ ...proposed, keep: ['p99'] }, start, 164).error, /currently control/);
});

test('sequence advice waits for Kozilek and excludes Passage and restricted mana from its own payment', () => {
  const onStack = { action_type: 'GAME_SELECT', board: board([drawbridge]), choices: [{ id: 'p85', action: 'activate' }],
    stack: [{ name: kozilek.name, owner: 'Steve' }] };
  assert.match(sequencingReview(onStack, null, null, () => ({ type: 'Legendary Creature' }))[0], /let the spell resolve first/);
  const activation = { action_type: 'GAME_SELECT', board: board([passage, temple, wastes('p91'), kozilek]), choices: [{ id: 'p108', action: 'activate' }] };
  assert.match(sequencingReview(activation)[0], /2 mana.*other than that permanent.*fall short/);
  activation.board[0].battlefield.push(wastes('p22'), wastes('p23'));
  assert.match(sequencingReview(activation)[0], /4 mana.*cover the reserve/);
  assert.equal(reviewTactics(activation, 'valuation'), null);
  assert.equal(tacticalPrompt(null, 'valuation', activation), '');
});

test('Planner replay adds an opt-in comparison from the pinned board without presenting it as the recorded prompt', () => {
  const p = block([zhulodok], [slime, zombie], 32, [dust]);
  const history = { decisions: [{ ...p, n: 103, turn: 7, visible_state: p }] };
  assert.equal(plannerAudit(history, 103).frame.tactical_preview, undefined);
  const frame = plannerAudit(history, 103, { tactical: 'valuation' }).frame;
  assert.equal(frame.tactical, undefined);
  assert.match(frame.tactical_preview.valuation.join('\n'), /24 life[\s\S]*26 life[\s\S]*All Is Dust/);
});
