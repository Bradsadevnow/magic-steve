// Environment 96: obligations. What an action now makes him owe later: read from the card, priced with everything else
// due then, created and closed only by what the game shows (Brad's five rules, 2026-12-26).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackMove, renderDecision, validateReply } from '../server/magic/decide.mjs';
import { assess, capacity, createObligations, obligationLines, readTerms, threatLines, underwritingLines, winEvidence } from '../server/magic/obligations.mjs';
import { precondition } from '../server/magic/sequences.mjs';
import { createBridge } from '../server/magic/bridge.mjs';

const PACT = ['Search your library for a green creature card, reveal it, put it into your hand, then shuffle. : At the beginning of your next upkeep, pay {2}{G}{G}. If you don\'t, you lose the game.'];
const BILL = ": At the beginning of your next upkeep, pay {2}{G}{G}. If you don't, you lose the game.";
const pact = id => ({ id, name: "Summoner's Pact", mana_cost: '{0}', card_types: ['Instant'], rules: PACT });
const land = (id, name, colors, extra = {}) => ({ id, name, is_land: true, card_types: ['Land'], rules: [...colors].map(c => `{T}: Add {${c}}.`), tapped: false, ...extra });
const forest = (id, extra) => land(id, 'Forest', 'G', extra);
const mountain = (id, extra) => land(id, 'Mountain', 'R', extra);
const elf = (id, extra = {}) => ({ id, name: 'Llanowar Elves', card_types: ['Creature'], power: '1', toughness: '1', rules: ['{T}: Add {G}.'], tapped: false, ...extra });
const main = (battlefield, { hand = [pact('p1')], stack = [], theirs = [], context = 'T3 Precombat Main/Precombat Main (Steve) YOUR_MAIN', obligations = [], lands = [], life = 20, ...rest } = {}) => ({
  action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context, stack, obligations,
  choices: [...hand.filter(c => c.card_types?.[0] !== 'Land').map(c => ({ id: c.id, name: c.name, action: 'cast', mana_cost: c.mana_cost })), ...lands.map(id => ({ id, action: 'land', name: id }))],
  board: [{ name: 'Steve', is_you: true, life: 20, hand, graveyard: [], battlefield }, { name: 'Mage', life, battlefield: theirs, graveyard: [] }], ...rest });
const verdict = (field, debts = [{ kind: 'pact', source: "Summoner's Pact", cost: '{2}{G}{G}', status: 'owed', fatal: true }], opts = {}) => assess(debts, main(field, { hand: [], ...opts })).verdict;
const debt = (source = "Summoner's Pact", cost = '{2}{G}{G}', extra = {}) => ({ kind: 'pact', when: 'next upkeep', source, cost, status: 'owed', fatal: true, loss: 'you lose the game', ...extra });

test('the terms are read from the card', () => {
  assert.deepEqual(readTerms(pact('p1')).map(t => [t.kind, t.cost, t.fatal]), [['pact', '{2}{G}{G}', true]]);
  assert.deepEqual(readTerms({ name: 'Mogg War Marshal', rules: ['Echo {1}{R} <i>(At the beginning of your upkeep, sacrifice it unless you pay its echo cost.)</i>'] }).map(t => [t.kind, t.cost, t.loss]), [['echo', '{1}{R}', 'sacrifice Mogg War Marshal']]);
  assert.deepEqual(readTerms({ name: 'X', rules: ['Echo&mdash;Discard a card.'] }).map(t => [t.cost, t.other]), [[null, 'discard a card']]);
  assert.deepEqual(readTerms({ name: 'Mystic Remora', rules: ['Cumulative upkeep {1}'] }).map(t => [t.kind, t.recurring]), [['cumulative', true]]);
  assert.deepEqual(readTerms({ name: 'Y', rules: ['At the beginning of your upkeep, sacrifice {this} unless you pay {G}{G}.'] }).map(t => [t.kind, t.cost, t.loss]), [['upkeep', '{G}{G}', 'sacrifice Y']]);
  assert.equal(readTerms({ name: 'Z', rules: ["{T}: Create a token that's a copy of this creature, except it has haste. Exile that token at the beginning of the next end step."] })[0].kind, 'end_step');
  assert.deepEqual(readTerms(elf('p2')), []);
});

test('capacity counts colors, untap restrictions and mana creatures', () => {
  const four = [forest('p2', { tapped: true }), forest('p3', { tapped: true }), mountain('p4'), mountain('p5')];
  assert.equal(verdict(four), 'PAYABLE', 'lands tapped now untap before the upkeep');
  assert.equal(verdict([forest('p2'), mountain('p3'), mountain('p4'), mountain('p5')]), 'UNPAYABLE', 'four mana, one green');
  const elves = assess([debt()], main([forest('p2'), forest('p3'), forest('p4'), elf('p5')], { hand: [] }));
  assert.equal(elves.verdict, 'UNCERTAIN');
  assert.match(elves.why, /only if p5 Llanowar Elves is still alive/u);
  assert.equal(verdict([...four.slice(0, 3), mountain('p5', { tapped: true, rules: ['{T}: Add {R}.', "{this} doesn't untap during your untap step."] })]), 'UNPAYABLE');
  const orb = assess([debt()], main(four, { hand: [], theirs: [{ id: 'p9', name: 'Static Orb', rules: ["Players can't untap more than two permanents during their untap steps."], card_types: ['Artifact'] }] }));
  assert.equal(orb.verdict, 'UNCERTAIN');
  assert.match(orb.why, /untaps under Static Orb/u);
  assert.equal(verdict([...four.slice(0, 3), mountain('p5', { tapped: true, counters: { stun: 1 } })]), 'UNPAYABLE');
  // Mana that can only be spent on spells pays no debt.
  assert.equal(verdict([forest('p2'), forest('p3'), forest('p4'), land('p5', 'Eldrazi Temple', '', { rules: ['{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.'] })]), 'UNPAYABLE');
});

test('two debts share the same mana', () => {
  const field = n => Array.from({ length: n }, (_, i) => forest(`p${i + 10}`));
  assert.equal(verdict(field(4)), 'PAYABLE');
  const two = [debt(), debt()];
  assert.equal(verdict(field(4), two), 'UNPAYABLE');
  assert.equal(verdict(field(8), two), 'PAYABLE');
  assert.equal(verdict([...field(3), ...Array.from({ length: 5 }, (_, i) => mountain(`p${i + 30}`))], two), 'UNPAYABLE', 'eight mana, three green');
  // The second Pact is judged with the first already owed.
  const p = main(field(4), { obligations: [debt()] });
  assert.match(validateReply({ choice: 'p1' }, p).error, /you owe 8 mana \(\{4\}\{G\}\{G\}\{G\}\{G\}\).*already owe for Summoner's Pact/u);
  assert.equal(validateReply({ choice: 'p1' }, { ...p, obligations: [] }).ok, true);
  // An echo he could let go never blocks a fatal debt he can pay, and the lines say which comes first.
  const echo = debt('Mogg War Marshal', '{1}{R}', { kind: 'echo', fatal: false, loss: 'sacrifice Mogg War Marshal' });
  assert.equal(validateReply({ choice: 'p1' }, main(field(4), { obligations: [echo] })).ok, true);
  assert.match(obligationLines(main(field(4), { hand: [], obligations: [debt(), echo] })).join('\n'), /together: UNPAYABLE[\s\S]*Pay what loses the game first \(Summoner's Pact\): PAYABLE/u);
});

test('unknown is not unpayable: only proof refuses the cast', () => {
  const three = [forest('p2'), forest('p3'), forest('p4', { tapped: true })];
  const withLand = main(three, { hand: [pact('p1'), forest('p6')], lands: ['p6'] });
  assert.equal(validateReply({ choice: 'p1' }, withLand).ok, true);
  assert.match(underwritingLines(withLand).join(), /UNCERTAIN: .*only if you play p6 Forest first/u);
  assert.equal(validateReply({ choice: 'p1' }, main([forest('p2')])).ok, false);
  const odd = land('p7', 'Odd Land', '', { rules: ['{T}: Add an amount of {G} equal to the number of moons.'] });
  assert.equal(validateReply({ choice: 'p1' }, main([forest('p2'), odd])).ok, true, 'mana it cannot read is not proof');
  assert.equal(assess([debt('A', '{X}{G}')], main(three)).verdict, 'UNCERTAIN');
  assert.equal(assess([{ ...debt('B', null), other: 'discard a card', fatal: false }], main(three)).verdict, 'UNCERTAIN');
  const p = main([forest('p2')]);
  delete p.board[0].battlefield;
  assert.equal(validateReply({ choice: 'p1' }, p).ok, false, 'the bridge leaves out an empty battlefield');
  assert.equal(validateReply({ choice: 'p1' }, { ...p, obligations: undefined }).ok, true, 'off switch');
});

test('his own decklist says whether the card a Pact finds could add the missing mana', () => {
  const p = main([forest('p2'), forest('p3'), forest('p4')]);
  assert.match(underwritingLines(p).join(), /UNCERTAIN/u);
  assert.equal(validateReply({ choice: 'p1' }, { ...p, deck_names: ["Summoner's Pact", 'Forest', 'Primeval Titan'] }).ok, false);
  assert.match(underwritingLines({ ...p, deck_names: ['Primeval Titan', 'Llanowar Elves'] }).join(), /UNCERTAIN.*only if Llanowar Elves, found with Summoner's Pact and played this turn/u);
});

test('a bounce land about to take a land back is not counted twice', () => {
  const growth = land('p14', 'Simic Growth Chamber', '', { tapped: true, rules: ["When {this} enters, return a land you control to its owner's hand.", '{T}: Add {G}{U}.'] });
  const stack = [{ owner: 'Steve', name: 'Simic Growth Chamber', source_id: 'p14', ability_text: "When Simic Growth Chamber enters, return a land you control to its owner's hand." }];
  assert.equal(verdict([growth, forest('p2'), forest('p3')], undefined), 'PAYABLE');
  assert.equal(verdict([growth, forest('p2'), forest('p3')], undefined, { stack }), 'UNPAYABLE');
});

test('the way out has to be castable in color, and the advice names the land to return (2026-12-29_22-11-12 #35)', () => {
  const growth = land('p14', 'Simic Growth Chamber', '', { tapped: true, rules: ["When {this} enters, return a land you control to its owner's hand.", '{T}: Add {G}{U}.'] });
  const pool = land('p2', 'Breeding Pool', '', { rules: ['{T}: Add {G}.', '{T}: Add {U}.'] });
  const valakut = land('p3', 'Valakut, the Molten Pinnacle', '', { rules: ['{T}: Add {R}.'] });
  const stack = [{ owner: 'Steve', name: 'Simic Growth Chamber', source_id: 'p14', ability_text: "When Simic Growth Chamber enters, return a land you control to its owner's hand." }];
  const vestige = land('p11', 'Crumbling Vestige', '', { rules: ['{T}: Add {C}.'] });
  const genesis = { id: 'p12', name: 'Planar Genesis', mana_cost: '{G}{U}', card_types: ['Instant'], rules: ['Look at the top four cards of your library. You may put a land card from among them onto the battlefield tapped.'] };
  const grazer = { id: 'p47', name: 'Arboreal Grazer', mana_cost: '{G}', card_types: ['Creature'], rules: ['When {this} enters, you may put a land card from your hand onto the battlefield tapped.'] };
  const owed = [{ source: "Summoner's Pact", kind: 'upkeep', cost: '{2}{G}{G}', fatal: true, status: 'owed' }];
  const judge = (field, hand) => assess(owed, main(field, { hand, stack, lands_played: 1 }));
  assert.equal(judge([pool, growth, valakut], [vestige, genesis]).verdict, 'UNPAYABLE', 'one green or blue source cannot cast {G}{U}');
  assert.equal(judge([pool, growth, valakut, forest('p4')], [vestige, genesis]).verdict, 'UNCERTAIN');
  const saved = judge([pool, growth, valakut], [vestige, grazer]);
  assert.equal(saved.verdict, 'UNCERTAIN');
  assert.match(saved.why, /only if the land you return to your hand is p2 Breeding Pool or p3 Valakut, the Molten Pinnacle, and p47 Arboreal Grazer adds mana/u);
  assert.doesNotMatch(saved.why, /isn't the land you return/u);
});

test('wanting to win is not evidence; a lethal attack on the board is', () => {
  const bear = { id: 'p20', name: 'Bear', card_types: ['Creature'], power: '3', toughness: '3', rules: [], tapped: false };
  const wall = { id: 'q1', name: 'Wall of Omens', card_types: ['Creature'], power: '0', toughness: '4', rules: [], tapped: false };
  const said = { choice: 'p1', why: 'I win this turn, so the payment never comes.' };
  assert.match(validateReply(said, main([forest('p2'), bear], { life: 4 })).error, /Meaning to win this turn doesn't change that/u);
  assert.equal(validateReply(said, main([forest('p2'), bear], { life: 3 })).ok, true);
  assert.match(underwritingLines(main([forest('p2'), bear], { life: 3 })).join(), /You lose next upkeep unless you win this turn.*LETHAL/u);
  // Slaughter Pact on the only blocker makes the attack lethal.
  const slaughter = { id: 'p1', name: 'Slaughter Pact', mana_cost: '{0}', card_types: ['Instant'], rules: ["Destroy target nonblack creature. : At the beginning of your next upkeep, pay {2}{B}. If you don't, you lose the game."] };
  assert.match(winEvidence(main([bear], { life: 3, theirs: [wall] }), slaughter), /With q1 Wall of Omens destroyed/u);
  assert.equal(validateReply({ choice: 'p1' }, main([bear], { hand: [slaughter], life: 3, theirs: [wall] })).ok, true);
  assert.equal(validateReply({ choice: 'p1' }, main([bear], { hand: [slaughter], life: 3, theirs: [wall, { ...wall, id: 'q2' }] })).ok, false);
});

const spell = { owner: 'Steve', name: "Summoner's Pact" };
const trigger = id => ({ owner: 'Steve', name: "Summoner's Pact", source_card: "Summoner's Pact", source_id: id, ability_text: BILL });
const forests = n => Array.from({ length: n }, (_, i) => forest(`p${i + 10}`));
const upkeep = (stack, extra = {}) => main(forests(4), { hand: [], context: 'T4 Beginning/Upkeep (Steve)', message: 'Play instants and activated abilities', stack, ...extra });
const ask = (stack, extra) => upkeep(stack, { action_type: 'GAME_ASK', response_type: 'boolean', message: 'Pay {2}{G}{G}?', choices: [], ...extra });
const events = list => list.map(e => e.event);

test('a debt exists only once the spell resolves', () => {
  const t = createObligations();
  assert.deepEqual(events(t.observe(main(forests(4)), {})), []);
  assert.deepEqual(events(t.observe(main(forests(4), { stack: [spell] }), {})), ['pending']);
  assert.equal(t.open()[0].status, 'pending');
  assert.deepEqual(events(t.observe(main(forests(4), { hand: [] }), { logText: '' })), ['created']);
  const c = createObligations();
  c.observe(main(forests(4), { stack: [spell] }), { logText: 'Steve cast it' });
  assert.deepEqual(events(c.observe(main(forests(4), { hand: [] }), { logText: "Steve cast itSummoner's Pact was countered" })), ['countered']);
  assert.deepEqual(c.open(), []);
  // The log often says only "A spell was countered": then it is neither owed for sure nor gone.
  const u = createObligations();
  u.observe(main(forests(4), { stack: [spell] }), {});
  assert.deepEqual(events(u.observe(main(forests(4), { hand: [] }), { logText: 'A spell was countered' })), ['unconfirmed']);
  assert.equal(assess([...u.open(), debt()], main(forests(4), { hand: [] })).verdict, 'UNCERTAIN');
  assert.equal(assess([...u.open(), debt()], main(forests(8), { hand: [] })).verdict, 'PAYABLE');
  assert.deepEqual(events(u.observe(upkeep([trigger('p1')]), {})), ['due'], 'its trigger settles the doubt');
});

test('a payment is submitted until the game confirms it', () => {
  const t = createObligations();
  t.observe(main(forests(4), { stack: [spell] }), {});
  t.observe(main(forests(4), { hand: [] }), {});
  assert.deepEqual(events(t.observe(upkeep([trigger('p1')]), {})), ['due']);
  const bill = { ...ask([trigger('p1')]), obligations: t.open() };
  assert.match(renderDecision(bill), /This is the payment for Summoner's Pact\. "no" means you lose the game\. "yes" pays \{2\}\{G\}\{G\}\. PAYABLE/u);
  assert.match(validateReply({ choice: 'no' }, bill).error, /"no" loses you the game/u);
  assert.equal(fallbackMove(bill).args.choice, 'yes');
  assert.deepEqual(events(t.answered(bill, { choice: 'yes' }, { n: 9 })), ['submitted']);
  assert.equal(t.open()[0].status, 'submitted');
  assert.deepEqual(events(t.observe(ask([trigger('p1')]), {})), [], 'still on the stack: not paid yet');
  assert.deepEqual(events(t.observe(upkeep([]), {})), ['discharged']);
  assert.equal(t.totals.discharged, 1);
  // Sent, and he lost anyway: that payment never went through.
  const lost = createObligations();
  lost.observe(upkeep([trigger('p1')]), {});
  lost.answered({ ...ask([trigger('p1')]) }, { choice: 'yes' }, {});
  assert.deepEqual(events(lost.finish({ winner: 'opponent' })), ['defaulted']);
});

test('two Pacts are two debts, billed one at a time', () => {
  const t = createObligations();
  t.observe(main(forests(8), { stack: [spell, spell] }), {});
  t.observe(main(forests(8), { hand: [] }), {});
  assert.match(obligationLines(main(forests(8), { hand: [], obligations: t.open() })).join('\n'), /All of it together: PAYABLE\. You owe 8 mana/u);
  t.observe(upkeep([trigger('p1'), trigger('p2')]), {});
  t.answered(ask([trigger('p1'), trigger('p2')]), { choice: 'yes' }, {});
  assert.deepEqual(events(t.observe(upkeep([trigger('p2')]), {})), ['discharged']);
  assert.equal(t.open().length, 1);
});

test('an echo is not paid with the mana a Pact due the same upkeep needs', () => {
  const owed = [debt("Summoner's Pact", '{2}{G}{G}', { id: 'o1', status: 'due', bill: 'p1' }),
    { id: 'o2', kind: 'echo', source: 'Uktabi Drake', cost: '{1}{G}{G}', status: 'due', permanent: 'p30', bill: 'p30', loss: 'sacrifice Uktabi Drake' }];
  const echo = (n, items = owed) => {
    const p = ask([{ owner: 'Steve', name: 'Uktabi Drake', source_id: 'p30', ability_text: 'Echo' }, trigger('p1')], { message: 'Pay {1}{G}{G}?', obligations: items });
    p.board[0].battlefield = forests(n);
    return p;
  };
  assert.match(validateReply({ choice: 'yes' }, echo(5)).error, /paying Uktabi Drake now would lose you the game: Summoner's Pact/u);
  assert.match(renderDecision(echo(5)), /Say "no" here\. Keep the mana for Summoner's Pact/u);
  assert.equal(validateReply({ choice: 'no' }, echo(5)).ok, true);
  assert.equal(validateReply({ choice: 'yes' }, echo(7)).ok, true, 'seven pays both');
  assert.equal(validateReply({ choice: 'yes' }, echo(3)).ok, true, 'the Pact is lost either way, so nothing is refused');
  assert.equal(validateReply({ choice: 'yes' }, echo(5, [{ ...owed[0], status: 'submitted' }, owed[1]])).ok, true, 'the Pact is already paid');
});

test('echo, cumulative upkeep and end-step exiles run their course', () => {
  const t = createObligations();
  const marshal = { id: 'p30', name: 'Mogg War Marshal', card_types: ['Creature'], power: '1', toughness: '1', rules: ['Echo {1}{R} (reminder)'], tapped: false };
  const remora = age => ({ id: 'p31', name: 'Mystic Remora', card_types: ['Enchantment'], rules: ['Cumulative upkeep {1}'], tapped: false, ...(age && { counters: { age } }) });
  assert.deepEqual(events(t.observe(main([marshal, remora()], { hand: [] }), {})), ['created', 'created']);
  t.observe(upkeep([], { board: main([marshal, remora()], { hand: [] }).board }), {});
  assert.equal(t.open().length, 2, 'the upkeep is not over');
  const later = main([marshal, remora(2)], { hand: [], context: 'T4 Precombat Main/Precombat Main (Steve) YOUR_MAIN' });
  assert.deepEqual(events(t.observe(later, {})).sort(), ['discharged', 'paid']);
  t.observe(later, {});
  assert.deepEqual(t.open().map(d => [d.source, d.cost]), [['Mystic Remora', '{3}']]);
  assert.deepEqual(events(t.observe(main([marshal], { hand: [], context: 'T4 Postcombat Main/Postcombat Main (Steve) YOUR_MAIN' }), {})), ['ended']);
  const twin = createObligations();
  const copy = { owner: 'Steve', name: 'Deceiver Exarch', source_id: 'p11', ability_text: "Create a token that's a copy of this creature, except it has haste. Exile that token at the beginning of the next end step." };
  twin.observe(main([], { stack: [copy] }), {});
  twin.observe(main([]), {});
  twin.observe(main([], { stack: [copy] }), {});
  twin.observe(main([]), {});
  assert.match(obligationLines(main([], { obligations: twin.open() })).join('\n'), /at the next end step, exile that token \(2 of these\)/u);
  assert.deepEqual(events(twin.observe(main([], { context: 'T4 Precombat Main/Precombat Main (Mage)' }), {})), ['ended']);
});

test('he sees the debt above his choices, a sequence stops at it, and giving up its mana is flagged', () => {
  const p = main([forest('p2')]);
  assert.match(renderDecision(p), /Summoner's Pact costs \{0\} now, and then: pay \{2\}\{G\}\{G\} at your next upkeep, or you lose the game\. UNPAYABLE.*Casting it now is refused/u);
  assert.equal(precondition({ do: 'cast', card: "Summoner's Pact" }, p).reason, 'unpayable_debt');
  assert.equal(precondition({ do: 'cast', card: "Summoner's Pact" }, main(forests(4))).status, 'ready');
  const owing = main([...forests(3), forest('p40', { rules: ['{T}: Add {G}.', '{T}, Sacrifice {this}: Draw a card.'] })], { hand: [], obligations: [debt()] });
  assert.match(renderDecision(owing), /=== OBLIGATIONS ===[\s\S]*pay \{2\}\{G\}\{G\} at your next upkeep, or you lose the game\.[\s\S]*PAYABLE/u);
  owing.choices = [{ id: 'p40', name: 'Forest', action: 'activate', playable_abilities: ['{T}, Sacrifice {this}: Draw a card.'] }];
  assert.match(threatLines(owing).join(), /Sacrificing p40 Forest changes .* from PAYABLE to UNPAYABLE/u);
});

test('twenty lands and a full hand are judged quickly', () => {
  const duals = Array.from({ length: 20 }, (_, i) => land(`p${i + 50}`, 'Any Land', 'WUBRG'));
  const started = Date.now();
  for (let i = 0; i < 20; i++) { capacity(main(duals)); verdict(duals, [debt(), debt(), debt('C', '{3}{U}{U}'), debt('D', '{2}{B}')]); }
  assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
});

test('a slow read of the game is asked again; a move never is', async () => {
  const calls = [];
  const post = failures => async (url, body, timeout) => {
    const m = JSON.parse(body);
    if (m.method !== 'tools/call') return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) };
    calls.push([m.params.name, timeout]);
    if (failures-- > 0) throw new Error(`no reply within ${timeout / 1000}s`);
    return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ text: '{"action_pending":true}' }] } }) };
  };
  assert.equal((await createBridge({ post: post(2) }).readChoice()).action_pending, true);
  assert.deepEqual(calls.map(c => c[1]), [2000, 5000, 15000]);
  calls.length = 0;
  await assert.rejects(createBridge({ post: post(9) }).readObservation(), /no reply within 40s/u);
  assert.equal(calls.length, 4);
  calls.length = 0;
  await assert.rejects(createBridge({ post: post(1) }).call('choose_action', { choice: 'p1' }), /no reply/u);
  assert.equal(calls.length, 1);
  await assert.rejects(createBridge({ post: async () => { throw new Error('connect ECONNREFUSED'); } }).readChoice(), /ECONNREFUSED/u);
});

test('a card the Pact would find is no way out if his mana cannot cast it (2026-12-30_00-07-58 #56)', () => {
  const growth = land('p32', 'Simic Growth Chamber', '', { tapped: true, rules: ["When {this} enters, return a land you control to its owner's hand.", '{T}: Add {G}{U}.'] });
  const judge = untapped => assess([debt()], main([untapped, growth], { hand: [pact('p1'), land('p25', 'Tolaria West', 'U')], lands_played: 1, deck_names: ['Arboreal Grazer', 'Dryad Arbor', 'Primeval Titan'] }), { casting: pact('p1') });
  assert.equal(judge(land('p11', 'Nykthos, Shrine to Nyx', 'C')).verdict, 'UNPAYABLE', 'colorless mana cannot cast a green creature');
  const green = judge(forest('p11'));
  assert.equal(green.verdict, 'UNCERTAIN');
  assert.match(green.why, /Arboreal Grazer, found with Summoner's Pact/u);
});
