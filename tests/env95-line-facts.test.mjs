// Environment 95: life payments, dead redirects, lethal attacks, untap loops, X = 0, convoke with nothing to tap, and a
// dual land that counts as the "Forest" a sequence asked for (environment-94 harness report, 2026-12-25).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { deadRedirect, leastDamage, lethalAttackLines, moonLine, untapLoop, untapLoopLines, zeroXNote } from '../server/magic/line-facts.mjs';
import { startedCasting } from '../server/magic/play.mjs';
import { applyOps, createLedger } from '../server/magic/plans.mjs';
import { createSequenceRunner, fetchable } from '../server/magic/sequences.mjs';

const creature = (id, name, power, toughness, rules = [], extra = {}) => ({ id, name, power: String(power), toughness: String(toughness), card_types: ['Creature'], rules, tapped: false, summoning_sick: false, ...extra });
const land = (id, name, rules = [], extra = {}) => ({ id, name, is_land: true, card_types: ['Land'], rules, tapped: false, ...extra });
const table = (mine, theirs, { life = 20, foe = 20, ...extra } = {}) => ({ action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities',
  context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN', stack: [], choices: [],
  board: [{ name: 'Steve', is_you: true, is_active: true, life, hand: [], graveyard: [], exile: [], battlefield: mine, mana_pool: {} },
    { name: 'Mage', is_you: false, life: foe, hand_size: 3, graveyard: [], exile: [], battlefield: theirs }], ...extra });
const attack = (mine, theirs, opts) => table(mine, theirs, { ...opts, message: 'Select attackers', context: 'T5 Combat/Declare Attackers (Steve)',
  choices: [...mine.map(c => ({ id: c.id, name: c.name, choice_type: 'attacker' })), { id: 'all', name: 'All attack' }] });

test('a life payment that would lose the game is refused, and a safe one says what is left', () => {
  const ask = life => ({ ...table([], [], { life }), action_type: 'GAME_ASK', response_type: 'boolean', message: 'Pay 2 life instead of {U} (phyrexian cost)?', yes_label: 'Yes', no_label: 'No' });
  assert.match(validateReply({ choice: 'yes' }, ask(2)).error, /leaves you at 0, and you lose the game/u);
  assert.equal(validateReply({ choice: 'no' }, ask(2)).ok, true);
  assert.equal(validateReply({ choice: 'yes' }, ask(3)).ok, true);
  assert.match(renderDecision(ask(5)), /You are at 5 life\. "yes" leaves you at 3\./u);
  assert.match(validateReply({ choice: 'yes' }, { ...ask(1), message: 'pay 2 life? (otherwise Blood Crypt becomes tapped)' }).error, /lose the game/u);
  assert.equal(validateReply({ choice: 'yes' }, { ...ask(1), message: 'Discard a card or pay 3 life?' }).ok, true);
});

test('cracking a fetchland at 1 life is refused', () => {
  const rule = '{T}, Pay 1 life, Sacrifice {this}: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.';
  const p = life => table([land('p4', 'Arid Mesa', [rule])], [], { life, choices: [{ id: 'p4', name: 'Arid Mesa', action: 'activate', playable_abilities: [rule] }] });
  assert.match(validateReply({ choice: 'p4' }, p(1)).error, /paying it loses the game/u);
  assert.equal(validateReply({ choice: 'p4' }, p(2)).ok, true);
});

const REDIRECT = '{U/P}: Change a target of target spell or ability to {this}.';
test('a redirect needs a target to change, and one per target is enough', () => {
  const seat = { name: 'Steve' };
  const bolt = { owner: 'Mage', name: 'Lightning Bolt', targets: [{ name: 'Deceiver Exarch', id: 'p12' }] };
  const mine = { owner: 'Steve', name: 'Spellskite', source_id: 'p8', ability_text: REDIRECT, targets: [{ name: 'Lightning Bolt', id: 'p30' }] };
  assert.match(deadRedirect(REDIRECT, [{ owner: 'Mage', name: 'Stoneforge Mystic' }], seat), /nothing on the stack has a target/u);
  assert.equal(deadRedirect(REDIRECT, [bolt], seat), '');
  assert.match(deadRedirect(REDIRECT, [mine, bolt], seat), /again adds nothing/u);
  const p = table([creature('p8', 'Spellskite', 0, 4, [REDIRECT])], [], { stack: [{ owner: 'Mage', name: 'Stoneforge Mystic' }], choices: [{ id: 'p8', name: 'Spellskite', action: 'activate', playable_abilities: ['{U/P}: Change a target of target spell or ability...'] }] });
  assert.match(validateReply({ choice: 'p8' }, p).error, /does nothing now/u);
  assert.equal(validateReply({ choice: 'p8' }, { ...p, stack: [bolt] }).ok, true);
});

test('an attack that wins through every block says so, and one that might not stays silent', () => {
  const team = [creature('p1', 'Consecrated Sphinx', 4, 6, ['Flying']), creature('p2', 'Deceiver Exarch', 1, 4), creature('p3', 'Deceiver Exarch', 1, 4),
    land('p4', 'Creeping Tar Pit', ["{1}{U}{B}: {this} becomes a 3/2 blue and black Elemental creature until end of turn and can't be blocked this turn. It's still a land."], { card_types: ['Land', 'Creature'], power: '3', toughness: '2' })];
  const thopter = creature('q1', 'Ornithopter', 0, 2, ['Flying']);
  assert.match(lethalAttackLines(attack(team, [thopter], { foe: 4 })).join(), /LETHAL NOW.*at least 5 damage/u);
  assert.deepEqual(lethalAttackLines(attack(team, [thopter], { foe: 6 })), []);
  assert.match(lethalAttackLines(table(team.slice(0, 3), [], { foe: 6 })).join(), /LETHAL THIS TURN.*nothing that can block/u);
  assert.deepEqual(lethalAttackLines(table(team.map(c => ({ ...c, summoning_sick: true })), [], { foe: 1 })), []);
  assert.deepEqual(lethalAttackLines(attack(team, [creature('q2', 'Wall', 0, 4, ['Prevent all combat damage that would be dealt to you.'])], { foe: 1 })), []);
  assert.match(renderDecision(attack(team, [thopter], { foe: 4 })), /LETHAL NOW/u);
});

test('the least damage counts trample, flying, lifelink and lands that wake up', () => {
  const least = (mine, theirs) => leastDamage(mine, attack(mine, theirs).board[1], attack(mine, theirs).board).damage;
  const bear = creature('q1', 'Bear', 2, 2);
  assert.equal(least([creature('p1', 'A', 5, 5, ['Trample'])], [bear]), 3);
  assert.equal(least([creature('p1', 'A', 5, 5, ['Trample'])], [{ ...bear, rules: ['First strike'] }]), 0);
  assert.equal(least([creature('p1', 'A', 5, 5, ['Flying'])], [bear]), 5);
  assert.equal(least([creature('p1', 'A', 5, 5, ['Flying'])], [land('q2', 'Inkmoth Nexus', ['{1}: {this} becomes a 1/1 Phyrexian Blinkmoth artifact creature with flying and infect until end of turn.'])]), 0);
  assert.equal(least([creature('p1', 'A', 5, 5), creature('p2', 'B', 4, 4)], [{ ...bear, rules: ['Lifelink'] }]), 0);
  assert.equal(least([creature('p1', 'A', 5, 5), creature('p2', 'B', 4, 4)], [bear]), 4);
  assert.equal(least([creature('p1', 'A', 5, 5)], [{ ...bear, tapped: true }]), 5);
  assert.equal(least([creature('p1', 'A', 5, 5, ['Infect'])], []), 0);
  // A finished combo has more attackers than every block can be tried for.
  const copies = Array.from({ length: 20 }, (_, i) => creature(`p${i + 1}`, 'Deceiver Exarch', 1, 4));
  assert.equal(least(copies, []), 20);
  assert.equal(least(copies, [bear, { ...bear, id: 'q2', rules: ['Lifelink'] }]), 14);
  assert.match(lethalAttackLines(attack(copies, [])).join(), /LETHAL NOW.*at least 20 damage/u);
  assert.deepEqual(lethalAttackLines(attack(copies, [bear])), []);
});

const EXARCH = ['Flash', 'When {this} enters, choose one &mdash;: &bull Untap target permanent you control.: &bull Tap target permanent an opponent controls.: '];
const TWIN = "{T}: Create a token that's a copy of this creature, except it has haste. Exile that token at the beginning of the next end step.";
test('Splinter Twin on Deceiver Exarch is named as a loop, at each step of it', () => {
  const twinned = tapped => creature('p11', 'Deceiver Exarch', 1, 4, [...EXARCH, TWIN], { tapped });
  const start = table([twinned(false)], [], { foe: 3, choices: [{ id: 'p11', name: 'Deceiver Exarch', action: 'activate', playable_abilities: [TWIN] }] });
  assert.match(renderDecision(start), /WINNING COMBO: activate p11 Deceiver Exarch.*3 attacking copies win/u);
  const entered = { owner: 'Steve', name: 'Deceiver Exarch', source_card: 'Deceiver Exarch', source_id: 'p20', ability_text: EXARCH[1] };
  const token = id => creature(id, 'Deceiver Exarch', 1, 4, [...EXARCH, 'Haste']);
  const mode = tokens => table([twinned(true), ...tokens], [], { foe: 3, stack: [entered], action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Choose mode (selected 0 of 1, min 1): Deceiver Exarch',
    choices: [{ index: 0, description: 'Untap target permanent you control.' }, { index: 1, description: 'Tap target permanent an opponent controls.' }] });
  assert.match(untapLoopLines(mode([token('p20')])).join(), /untap your own p11 Deceiver Exarch \("0"\).*you have 1 so far/u);
  assert.match(untapLoopLines(mode(['p20', 'p21', 'p22'].map(token))).join(), /3 copies are ready, enough to win/u);
  assert.deepEqual(untapLoopLines({ ...start, context: 'T5 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN' }), []);
  const cast = table([creature('p11', 'Deceiver Exarch', 1, 4, EXARCH)], [], { choices: [{ id: 'p16', name: 'Splinter Twin', action: 'cast', mana_cost: '{2}{R}{R}' }] });
  assert.match(untapLoopLines(cast).join(), /cast p16 Splinter Twin on your p11 Deceiver Exarch/u);
});

test('untapping what is already untapped is refused while something tapped is on offer', () => {
  const pick = (engineTapped, text = EXARCH[1]) => ({ ...table([creature('p11', 'Deceiver Exarch', 1, 4, [...EXARCH, TWIN], { tapped: engineTapped }), { id: 'p16', name: 'Splinter Twin', card_types: ['Enchantment'], rules: [], tapped: false }], []),
    action_type: 'GAME_TARGET', response_type: 'index', message: 'Select a permanent you control', stack: [{ owner: 'Steve', name: 'Deceiver Exarch', source_card: 'Deceiver Exarch', source_id: 'p20', ability_text: text }],
    choices: ['p11', 'p16'].map(id => ({ id, name: id, target_type: 'permanent' })) });
  assert.match(validateReply({ choice: 'p16' }, pick(true)).error, /already untapped.*Your combo needs p11 Deceiver Exarch/u);
  assert.equal(validateReply({ choice: 'p11' }, pick(true)).ok, true);
  assert.equal(validateReply({ choice: 'p16' }, pick(false)).ok, true);
  assert.equal(validateReply({ choice: 'p16' }, pick(true, 'Untap target creature you control. It gains haste until end of turn.')).ok, true);
});

test('a copier with nothing to untap it, or one that costs mana, is no loop', () => {
  const on = (rules, extra) => untapLoop(table([creature('p1', 'Tarmogoyf', 4, 5, rules), ...(extra ?? [])], []));
  assert.equal(on([TWIN]), null);
  const kiki = "{T}: Create a token that's a copy of target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.";
  assert.equal(on([kiki], [creature('p2', 'Pestermite', 2, 1, ['Flash', 'Flying', 'When {this} enters, you may tap or untap target permanent.'])]).copied.id, 'p2');
  assert.equal(on([`{1}, ${kiki}`], [creature('p2', 'Pestermite', 2, 1, ['When {this} enters, you may tap or untap target permanent.'])]), null);
});

test('X = 0 is called a waste only when the whole spell counts X', () => {
  for (const name of ['Indomitable Creativity', "Sphinx's Revelation", 'Secure the Wastes', 'Fireball']) assert.match(zeroXNote(name) ?? '', /does nothing/u, name);
  assert.match(zeroXNote('Walking Ballista'), /0\/0 and dies/u);
  for (const name of ['Chord of Calling', "Kozilek's Command", "Green Sun's Zenith", 'Finale of Devastation', 'Hydroid Krasis', 'Lightning Bolt', 'Chalice of the Void', 'Profane Command']) assert.equal(zeroXNote(name), null, name);
  const mountains = ['p1', 'p2', 'p3', 'p4'].map(id => land(id, 'Mountain', ['{T}: Add {R}.']));
  const line = lands => renderDecision(table(lands, [], { choices: [{ id: 'p9', name: 'Indomitable Creativity', action: 'cast', mana_cost: '{X}{R}{R}{R}' }] }));
  assert.match(line(mountains.slice(0, 3)), /only X = 0 is affordable at the printed cost, and X = 0 does nothing/u);
  assert.doesNotMatch(line(mountains), /does nothing/u);
});

test('convoke with no creature to tap no longer hides the most X can be', () => {
  const chord = { id: 'p39', name: 'Chord of Calling', mana_cost: '{X}{G}{G}{G}', card_types: ['Instant'], rules: ['Convoke (Your creatures can help cast this spell.)', 'Search your library for a creature card with mana value X or less, put it onto the battlefield, then shuffle.'] };
  const forests = ['p1', 'p2', 'p3', 'p4'].map(id => land(id, 'Forest', ['{T}: Add {G}.']));
  const cast = field => {
    const p = table(field, [], { choices: [{ id: 'p39', name: chord.name, action: 'cast', mana_cost: chord.mana_cost }] });
    p.board[0].hand = [chord];
    const casting = startedCasting(p, { args: { choice: 'p39' } }, 'x', 'steve', 1);
    return validateReply({ amount: 4 }, { ...p, action_type: 'GAME_GET_AMOUNT', response_type: 'amount', message: 'Announce the value for {X} (source: Chord of Calling)', choices: [], min: 0, max: 99, casting });
  };
  assert.match(cast(forests).error, /X up to 1; X = 4 cannot be paid/u);
  // Environment 100: one creature is one more mana, not an unknown.
  assert.match(cast([...forests, creature('p5', 'Young Wolf', 1, 1)]).error, /X up to 2; X = 4 cannot be paid/u);
  assert.equal(cast([...forests, creature('p5', 'Young Wolf', 1, 1), creature('p6', 'Young Wolf', 1, 1), creature('p7', 'Young Wolf', 1, 1)]).ok, true);
});

const crack = '{T}, Pay 1 life, Sacrifice {this}: Search your library for a Swamp or Forest card, put it onto the battlefield, then shuffle.';
function fetched(offered, picked) {
  const catacombs = land('p10', 'Verdant Catacombs', [crack]);
  const main = table([catacombs], [], { choices: [{ id: 'p10', name: 'Verdant Catacombs', action: 'activate', playable_abilities: [crack] }] });
  const { ledger } = applyOps(createLedger({ commander: true, sequences: true }), [{ op: 'establish', type: 'strategy', for: 'goal1', text: 'Grow' },
    { op: 'establish', type: 'sequence', text: 'Fetch', steps: [{ do: 'activate', card: 'Verdant Catacombs' }, { do: 'fetch', card: 'Forest' }] }], { turn: 5, planning: 1, decision: 1, board: main.board });
  const run = createSequenceRunner();
  run.planned(ledger, main);
  run.moved(ledger, main, { choice: 'p10' }, { n: 2, by: 'steve' });
  const search = { ...table([], []), action_type: 'GAME_TARGET', message: 'Select a Swamp or Forest card', choices: offered.map(([id, name]) => ({ id, name, target_type: 'card' })) };
  const auto = run.answer(ledger, search);
  run.moved(ledger, search, { choice: auto?.choice ?? picked }, { n: 3, by: auto ? 'runtime' : 'steve' });
  const got = offered.find(([id]) => id === (auto?.choice ?? picked));
  return { auto, last: run.observe(ledger, { ...table([land(got[0], got[1])], []), choices: [] }, { n: 4, logText: "Steve activated Verdant Catacombs's ability" }).at(-1) };
}

test('a dual with the named type finishes the fetch, and he picks when both are offered', () => {
  const dual = fetched([['p20', 'Overgrown Tomb'], ['p21', 'Swamp']], 'p20');
  assert.equal(dual.auto, null);
  assert.equal(dual.last.event, 'completed');
  assert.equal(fetched([['p20', 'Overgrown Tomb'], ['p22', 'Forest']], 'p20').auto, null);
  assert.equal(fetched([['p21', 'Swamp'], ['p22', 'Forest']]).auto.choice, 'p22');
  assert.equal(fetched([['p20', 'Overgrown Tomb'], ['p21', 'Swamp']], 'p21').last.reason, 'changed');
});

test("under Blood Moon a fetchland is not offered to the planner as a fetch", () => {
  const field = [land('p10', 'Wooded Foothills', ['{T}: Add {R}.']), { id: 'p11', name: 'Blood Moon', card_types: ['Enchantment'], rules: ['Nonbasic lands are Mountains.'] }];
  const deck = { cards: [{ name: 'Stomping Ground', count: 4 }] };
  assert.deepEqual(fetchable(table(field, []), deck), []);
  assert.match(moonLine(table(field, [])), /Wooded Foothills can only tap for mana, not fetch/u);
  assert.equal(moonLine(table(field.slice(0, 1), [])), null);
  assert.equal(fetchable(table(field.slice(0, 1), []), deck)[0].finds[0], 'Stomping Ground');
});
