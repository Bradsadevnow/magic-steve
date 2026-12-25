// Environment 93: sequences over transactions, receipts, preconditions and exceptions; layers that answer one question.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, closeSequence, createLedger, expireHolds, expireTurnPolicies, HOLD_ROUNDS, observeCommander, renderLedger } from '../server/magic/plans.mjs';
import { readSteps, stepKey } from '../server/magic/steps.mjs';
import { activeSequence, createSequenceRunner, fetchable, MAX_RETURNS, sequenceLines, sequenceReport } from '../server/magic/sequences.mjs';
import { continuedOps, ENV_VERSION, pinCommanderPrompts } from '../server/magic/decide.mjs';
import { commanderPlanningTrigger, playGame } from '../server/magic/play.mjs';
import { plannerModel } from '../public/js/planner-feed.js';

const FETCH = '{T}, Pay 1 life, Sacrifice {this}: Search your library for an Island or Mountain card, put it onto the battlefield, then shuffle.';
const C = {
  tarn: { id: 'p15', name: 'Scalding Tarn', is_land: true, card_types: ['Land'], rules: [FETCH] },
  vents: { id: 'p66', name: 'Steam Vents', is_land: true, card_types: ['Land'], rules: ['{T}: Add {U} or {R}.'] },
  mountain: { id: 'p67', name: 'Mountain', is_land: true, card_types: ['Land'], rules: ['{T}: Add {R}.'] },
  bolt: { id: 'p20', name: 'Lightning Bolt', mana_cost: '{R}', card_types: ['Instant'], rules: ['{this} deals 3 damage to any target.'] },
  goyf: { id: 'p21', name: 'Tarmogoyf', mana_cost: '{1}{G}', card_types: ['Creature'], power: '3', toughness: '4', rules: [] },
};
const pos = ({ hand = [], battlefield = [], graveyard = [], exile = [], stack = [], choices = [], life = 20, turn = 1, phase = 'Precombat Main/Precombat Main', mine = true, ...rest } = {}) => ({
  action_pending: true, action_type: 'GAME_SELECT', message: 'Play spells and abilities', response_type: 'select',
  context: `T${turn} ${phase} (${mine ? 'Steve' : 'Mage'})${mine && /main/iu.test(phase) ? ' YOUR_MAIN' : ''}`, stack, choices,
  board: [{ name: 'Steve', is_you: true, is_active: mine, life, hand, battlefield, graveyard, exile, mana_pool: {} },
    { name: 'Mage', is_you: false, is_active: !mine, life: 20, hand_size: 5, battlefield: [], graveyard: [], exile: [] }], ...rest });
const offer = (card, action, extra = {}) => ({ id: card.id, index: 0, name: card.name, action, ...extra });
const strategy = { op: 'establish', type: 'strategy', for: 'goal1', text: 'Burn them out' };
const start = (ops = [], p = pos({ hand: [C.tarn, C.bolt] }), opts = {}) =>
  applyOps(createLedger({ commander: true, sequences: true }), [strategy, ...ops], { turn: 1, planning: 1, decision: 1, board: p.board, ...opts });
const seq = (steps, extra = {}) => ({ op: 'establish', type: 'sequence', text: 'This turn', steps, ...extra });
const FULL = [{ do: 'play', card: 'Scalding Tarn' }, { do: 'fetch', card: 'Steam Vents' }, { do: 'cast', card: 'Lightning Bolt', target: 'Mage' }];

test('environment 93', () => assert.ok(ENV_VERSION >= 93));

test('ops written after an early closing bracket are kept; a second draft after prose is not guessed at', () => {
  const op = '{"op":"keep","id":"policy1","why":"a } in text"}';
  assert.equal(continuedOps(`{"ops":[${op}]} , ${op}, ${op}]}`).length, 2);
  assert.equal(continuedOps(`{"ops":[${op}]} , {"op":"establish","steps":[{"do":"play"}]}]}`)[0].steps.length, 1);
  assert.deepEqual(continuedOps(`{"ops":[${op}]}\n\nWait, I made a mistake:\n{"ops":[${op}]}`), []);
  assert.deepEqual(continuedOps(`{"ops":[${op}]}`), []);
});

test('steps are read into verbs, and "play a fetchland, fetch X" includes cracking it', () => {
  const read = readSteps(FULL, pos({ hand: [C.tarn, C.bolt] }).board);
  assert.deepEqual(read.steps.map(s => `${s.do} ${s.card}`), ['play Scalding Tarn', 'activate Scalding Tarn', 'fetch Steam Vents', 'cast Lightning Bolt']);
  assert.match(readSteps([{ do: 'cast', card: 'Tarmogoyf' }], pos({ hand: [C.bolt] }).board).error, /you do not have it/u);
  assert.deepEqual(readSteps([{ do: 'cast', card: 'Lightning Bolt', mana: { p1: 'R' } }], pos({ hand: [C.bolt] }).board).steps.map(s => Object.keys(s).join()), ['do,card,id']);
  assert.match(readSteps([], []).error, /"steps" is a list/u);
});

test('the planner is told what a fetchland finds in his own deck, leaving out copies he can see', () => {
  const deck = { cards: [{ name: 'Steam Vents', count: 1 }, { name: 'Island', count: 2 }, { name: 'Mountain', count: 1 }, { name: 'Forest', count: 1 }, { name: 'Lightning Bolt', count: 4 }] };
  const p = pos({ hand: [C.tarn], battlefield: [C.mountain], choices: [offer(C.tarn, 'land')] });
  assert.deepEqual(fetchable(p, deck), [{ name: 'Scalding Tarn', kind: 'Island or Mountain', down: false, finds: ['Steam Vents', 'Island'] }]);
  assert.equal(fetchable(pos({ battlefield: [C.tarn] }), deck)[0].down, true);
  assert.deepEqual(fetchable(pos({ battlefield: [C.vents] }), deck), []);
  assert.deepEqual(fetchable(p)[0].finds, []);
});

test('a refused objective does not take the sequence with it', () => {
  const made = start([{ op: 'establish', type: 'objective', id: 'o', for: 'strategy1', text: 'Control a land', criteria: [{ kind: 'nonsense' }] }, seq(FULL, { for: 'o' })]);
  assert.equal(made.rejected.length, 1);
  assert.equal(activeSequence(made.ledger).parent, 'strategy1');
  const bare = applyOps(createLedger({ commander: true, sequences: true }), [seq(FULL, { for: 'strat' })], { turn: 1, planning: 1, decision: 1, board: pos({ hand: [C.tarn, C.bolt] }).board });
  assert.equal(activeSequence(bare.ledger).parent, 'goal1');
});

test('extra words on a cast do not hide it from the failure history', () => {
  assert.equal(stepKey({ do: 'cast', card: 'Lightning Bolt', ability: 'for real this time' }), stepKey({ do: 'cast', card: 'Lightning Bolt' }));
  assert.notEqual(stepKey({ do: 'activate', card: 'Garruk', ability: '+1' }), stepKey({ do: 'activate', card: 'Garruk', ability: '-1' }));
  assert.equal(readSteps([{ do: 'cast', card: 'Lightning Bolt', ability: 'cast' }], pos({ hand: [C.bolt] }).board).steps[0].ability, undefined);
});

test('"card" on a goal check is the name it means', () => {
  const made = start([{ op: 'establish', type: 'objective', for: 'strategy1', text: 'Land a Tarmogoyf', criteria: [{ kind: 'control', card: 'Tarmogoyf', count: 1 }] }]);
  assert.deepEqual(made.rejected, []);
});

test('plans and tasks are pointed at sequences; a new sequence replaces the open one and keeps its record', () => {
  const made = start([{ op: 'establish', type: 'task', for: 'strategy1', text: 'Cast Bolt' }, seq(FULL)]);
  assert.match(made.rejected[0].error, /one "sequence" with "steps"/u);
  assert.equal(activeSequence(made.ledger).id, 'sequence1');
  const next = applyOps(made.ledger, [seq([{ do: 'cast', card: 'Lightning Bolt', target: 'Mage' }])], { turn: 1, planning: 2, decision: 2, board: pos({ hand: [C.bolt] }).board });
  assert.equal(activeSequence(next.ledger).id, 'sequence2');
  assert.equal(next.ledger.entries.find(e => e.id === 'sequence1').status, 'abandoned');
  const claimed = applyOps(made.ledger, [{ op: 'complete', id: 'sequence1', why: 'did it' }], { turn: 1, planning: 2, decision: 2, board: pos().board });
  assert.match(claimed.rejected[0].error, /completes when the game shows/u);
});

test('Tarn, crack it, fetch Steam Vents: each step waits for its receipt, and follow-ups are answered for him', () => {
  const { ledger } = start([seq(FULL.slice(0, 2))]);
  const run = createSequenceRunner();
  const p1 = pos({ hand: [C.tarn, C.bolt], choices: [offer(C.tarn, 'land'), offer(C.bolt, 'cast')] });
  run.planned(ledger, p1);
  assert.match(sequenceLines(ledger, p1).join('\n'), /▶ next: 1\. play Scalding Tarn → "p15"/u);
  assert.equal(run.moved(ledger, p1, { choice: 'p20' }, { n: 1, by: 'steve' }), null, 'another play is allowed and starts nothing');
  assert.equal(run.moved(ledger, p1, { choice: 'p15' }, { n: 2, by: 'steve' }).event, 'started');
  const crack = offer(C.tarn, 'activate', { playable_abilities: [FETCH] });
  const p2 = pos({ hand: [C.bolt], battlefield: [C.tarn], choices: [crack, offer(C.bolt, 'cast')] });
  assert.equal(run.observe(ledger, p2, { n: 3 })[0].status, 'done');
  run.moved(ledger, p2, { choice: 'p15' }, { n: 3, by: 'steve' });
  const ask = { ...p2, action_type: 'GAME_CHOOSE_ABILITY', message: 'Choose spell or ability to play: Scalding Tarn', choices: [{ index: 0, description: FETCH }] };
  run.observe(ledger, ask, { n: 4 });
  assert.equal(run.answer(ledger, ask).choice, '0');
  const other = createSequenceRunner(); const again = structuredClone(ledger); again.entries.find(e => e.id === 'sequence1').progress.cursor = 1;
  other.planned(again, p2); other.moved(again, p2, { choice: 'p15' }, { n: 3, by: 'steve' });
  assert.equal(other.answer(again, ask).choice, '0');
  other.refused();
  assert.equal(other.answer(again, ask), null, 'a refused answer is not sent again; the choice is his');
  const waiting = pos({ hand: [C.bolt], graveyard: [C.tarn], life: 19, stack: [{ id: null, name: 'Scalding Tarn', owner: 'Steve', source_id: 'p15' }], choices: [offer(C.bolt, 'cast')] });
  assert.deepEqual(run.observe(ledger, waiting, { n: 5 }), []);
  assert.equal(run.answer(ledger, waiting).choice, 'no', 'his own search resolves');
  const answered = { ...waiting, stack: [...waiting.stack, { name: 'Counterspell', owner: 'Mage' }] };
  assert.equal(run.answer(ledger, answered), null, 'an opponent\'s response gives priority back to him');
  const search = { ...waiting, stack: [], action_type: 'GAME_TARGET', message: 'Select an Island or Mountain card', choices: [{ id: 'p67', name: 'Mountain', target_type: 'card' }, { id: 'p66', name: 'Steam Vents', target_type: 'card' }] };
  assert.equal(run.answer(ledger, search).choice, 'p66');
  const events = run.observe(ledger, pos({ hand: [C.bolt], battlefield: [C.vents], graveyard: [C.tarn] }), { n: 7 });
  assert.deepEqual(events.map(e => e.event), ['receipt', 'receipt', 'completed']);
  assert.equal(ledger.entries.find(e => e.id === 'sequence1').status, 'completed');
});

test('finishing a sequence does not complete its objective', () => {
  const p = pos({ hand: [C.goyf], choices: [offer(C.goyf, 'cast')] });
  const { ledger, rejected } = start([{ op: 'establish', type: 'objective', id: 'o', for: 'strategy1', text: 'Control two creatures', criteria: [{ kind: 'control', type: 'Creature', count: 2 }] },
    seq([{ do: 'cast', card: 'Tarmogoyf' }], { for: 'o' })], p);
  assert.deepEqual(rejected, []);
  assert.equal(ledger.entries.find(e => e.id === 'objective1').status, 'active', 'an objective needs no plan under it');
  const run = createSequenceRunner(); run.planned(ledger, p);
  run.moved(ledger, p, { choice: 'p21' }, { n: 1, by: 'steve' });
  const after = pos({ battlefield: [C.goyf] });
  assert.match(run.observe(ledger, after, { n: 2 }).at(-1).text, /does not complete objective1/u);
  observeCommander(ledger, { board: after.board, turn: 1, decision: 2 });
  assert.equal(ledger.entries.find(e => e.id === 'objective1').status, 'active');
  assert.match(sequenceReport(ledger).join('\n'), /Finished steps are not a finished objective/u);
});

const failBolt = (ledger, run, n) => {
  const p = pos({ hand: [C.bolt], battlefield: [C.mountain], choices: [offer(C.bolt, 'cast')] });
  run.planned(ledger, p);
  run.moved(ledger, p, { choice: 'p20' }, { n, by: 'steve' });
  return run.observe(ledger, p, { n: n + 1 });
};

test('replanning cannot erase failures: the same step under a new id is refused and the turn is locked', () => {
  const bolt = seq([{ do: 'cast', card: 'Lightning Bolt', target: 'Mage' }]);
  const b = pos({ hand: [C.bolt], battlefield: [C.mountain] }).board;
  let { ledger } = start([bolt], { board: b });
  const run = createSequenceRunner();
  assert.deepEqual(failBolt(ledger, run, 1).map(e => e.event), ['receipt', 'stopped']);
  ledger = applyOps(ledger, [{ ...bolt, text: 'A completely different plan' }], { turn: 1, planning: 2, decision: 3, board: b }).ledger;
  assert.equal(activeSequence(ledger).id, 'sequence2');
  assert.deepEqual(failBolt(ledger, run, 3).map(e => e.event), ['receipt', 'stopped', 'loop_guard']);
  assert.equal(ledger.step_failures[0].count, 2);
  assert.equal(run.returning(ledger, pos({ hand: [C.bolt], choices: [offer(C.bolt, 'cast')] })), null, 'locked: no replanning');
  assert.match(applyOps(ledger, [bolt], { turn: 1, planning: 3, decision: 5, board: b }).rejected[0].error, /No new sequence this turn/u);
  const wiped = applyOps(ledger, [{ op: 'abandon', id: 'strategy1', why: 'reset' }, strategy], { turn: 2, planning: 4, decision: 6, board: b }).ledger;
  assert.equal(wiped.step_failures[0].count, 2, 'nothing he writes clears the history');
  assert.match(sequenceReport(wiped).join('\n'), /cast Lightning Bolt → Mage: failed 2 times/u);
  const read = readSteps([{ do: 'cast', card: 'Lightning Bolt', id: 'p20', target: 'Mage' }], b, { failures: ledger.step_failures, turn: 1 });
  assert.equal(read.code, 'failed_before');
  assert.equal(stepKey({ do: 'cast', card: 'Lightning Bolt', id: 'p99', target: { name: 'Mage' } }), stepKey({ do: 'cast', card: 'lightning bolt', target: { name: 'mage' } }));
});

test('a step that can no longer run stops the sequence; one that only has to wait does not', () => {
  const { ledger } = start([seq(FULL)]);
  const run = createSequenceRunner();
  const p = pos({ hand: [C.tarn, C.bolt], choices: [offer(C.bolt, 'cast')] });
  run.planned(ledger, p);
  assert.deepEqual(run.observe(ledger, { ...p, stack: [{ name: 'Opt', owner: 'Mage' }] }, { n: 2 }), [], 'an opponent\'s spell only makes it wait');
  const events = run.observe(ledger, p, { n: 3 });
  assert.equal(events.at(-1).event, 'stopped');
  assert.match(events.at(-1).text, /no land drop left/u);
});

test('a possible counter is unclear, and unclear is never done', () => {
  const p = pos({ hand: [C.bolt], choices: [offer(C.bolt, 'cast')] });
  const { ledger } = start([seq([{ do: 'cast', card: 'Lightning Bolt', target: 'Mage' }])], p);
  const run = createSequenceRunner(); run.planned(ledger, p);
  run.moved(ledger, p, { choice: 'p20' }, { n: 1, by: 'steve', logOffset: 0 });
  run.observe(ledger, pos({ stack: [{ id: 'p20', name: 'Lightning Bolt', owner: 'Steve' }] }), { n: 2, logText: '' });
  const events = run.observe(ledger, pos({ graveyard: [C.bolt] }), { n: 3, logText: 'A spell was countered' });
  assert.equal(events[0].status, 'unclear');
  assert.equal(events[1].event, 'stopped');
});

test('a new card stops a sequence part-way; the turn ending closes it without a failure', () => {
  const made = () => { const { ledger } = start([seq(FULL)]); const run = createSequenceRunner();
    const p = pos({ hand: [C.tarn, C.bolt], choices: [offer(C.tarn, 'land')] }); run.planned(ledger, p); run.observe(ledger, p, { n: 1 }); run.moved(ledger, p, { choice: 'p15' }, { n: 1, by: 'steve' }); return { ledger, run }; };
  const crack = offer(C.tarn, 'activate', { playable_abilities: [FETCH] });
  const a = made();
  assert.equal(a.run.observe(a.ledger, pos({ hand: [C.bolt, C.goyf], battlefield: [C.tarn], choices: [crack] }), { n: 2 }).at(-1).reason, 'new_cards');
  const b = made();
  assert.equal(b.run.observe(b.ledger, pos({ hand: [C.bolt], battlefield: [C.tarn], choices: [crack], mine: false, turn: 2, phase: 'Upkeep/Upkeep' }), { n: 2 }).at(-1).reason, 'turn_ended');
  assert.deepEqual(b.ledger.step_failures, []);
});

test('a finished sequence returns to the planner only with something to play, and only a few times a turn', () => {
  const { ledger } = start([seq(FULL)]);
  const run = createSequenceRunner();
  const open = pos({ hand: [C.bolt], choices: [offer(C.bolt, 'cast')] });
  for (let i = 0; i < MAX_RETURNS; i++) {
    ledger.sequence_state.waiting = { id: 'sequence1', status: 'completed', reason: 'completed', text: '', turn: 1 };
    if (!i) closeSequence(ledger, 'sequence1', 'completed', 'done', { turn: 1, decision: 1 });
    assert.equal(run.returning(ledger, pos({ hand: [C.bolt] })), null);
    assert.ok(run.returning(ledger, open));
    run.returned(ledger, open);
  }
  assert.equal(run.returning(ledger, open), null);
});

test('planning waits for his own main phase', () => {
  const { ledger } = start();
  const at = sequences => commanderPlanningTrigger(pos({ turn: 2 }), { ready: ledger, lastReview: 1, sequences }).reason;
  assert.notEqual(at({ point: false, open: false, back: null, busy: false, play: false }), 'scheduled_review');
  assert.equal(at({ point: true, open: false, back: null, busy: false, play: true }), 'scheduled_review');
  assert.equal(at({ point: true, open: true, back: null, busy: true, play: true }), 'step_in_progress');
});

const life = min => [{ kind: 'life', player: 'you', min }];
const goal = (text, criteria, extra = {}, p = pos({ life: 12 })) => start([{ op: 'establish', type: 'objective', for: 'strategy1', text, criteria, ...extra }], p);
test('a survival or stall goal that already holds means "keep it true"', () => {
  for (const text of ['Stall until I can cast a finisher', 'Survive the next two rounds of combat', 'Stay above 5 life']) {
    const made = goal(text, life(5));
    assert.deepEqual(made.rejected, [], text);
    assert.match(JSON.stringify(made.ledger.entries.find(e => e.type === 'objective').versions.at(-1)), /maintain/u, text);
  }
  assert.deepEqual(goal('Survive the next combat', life(15)).rejected, [], 'a floor above his life reads as staying alive');
  assert.equal(goal('Establish a creature', [{ kind: 'control', name: 'Tarmogoyf', count: 1 }], {}, pos({ battlefield: [C.goyf] })).rejected.length, 1, 'something to achieve must still be false');
});

test('holds run out after three rounds unless kept, and self-ending tags need no release', () => {
  const p = pos({ hand: [C.bolt] });
  const hold = extra => ({ op: 'establish', type: 'policy', kind: 'hold', text: 'Hold Bolt', cards: ['p20'], scope: { decisions: ['priority'] }, ...extra });
  assert.match(start([hold({ when: ['stack_active'] })], p).rejected[0].error, /release/u);
  const made = start([hold({ when: ['early_game'] })], p);
  assert.deepEqual(made.rejected, []);
  assert.deepEqual(expireHolds(made.ledger, HOLD_ROUNDS), []);
  assert.match(renderLedger(made.ledger, { turn: HOLD_ROUNDS }), /ends next round unless you keep it/u);
  const kept = applyOps(made.ledger, [{ op: 'keep', id: 'policy1', why: 'still needed' }], { turn: 3, planning: 2, decision: 9, board: p.board }).ledger;
  assert.deepEqual(expireHolds(kept, 4), [], 'renewed');
  assert.equal(expireHolds(made.ledger, 4)[0].id, 'policy1');
});

test('a "turn" policy made on his turn covers the opponent\'s next one', () => {
  const made = start([{ op: 'establish', type: 'policy', kind: 'hold', text: 'Hold Bolt', cards: ['p20'], scope: { decisions: ['priority'] }, when: ['early_game'], lifetime: { bind: 'turn' } }], pos({ hand: [C.bolt] })).ledger;
  assert.equal(expireTurnPolicies(made, 2, { ownTurn: false }).length, 0);
  assert.equal(expireTurnPolicies(made, 2, { ownTurn: true }).length, 1);
});

test('the older ledger, prompts and page model are untouched, and the page shows step progress', () => {
  assert.equal(createLedger({ commander: true }).sequences, undefined);
  assert.doesNotMatch(pinCommanderPrompts().planning, /"type":"sequence"/u);
  assert.match(pinCommanderPrompts({ sequences: true }).planning, /"type":"sequence"/u);
  const { ledger } = start([seq(FULL)]);
  activeSequence(ledger).progress = { cursor: 1, steps: [{ status: 'done', text: 'ok' }, { status: 'waiting' }, { status: 'waiting' }, { status: 'waiting' }] };
  assert.deepEqual(plannerModel(ledger).tree.find(e => e.type === 'sequence').steps.map(s => s.status), ['done', 'next', 'waiting', 'waiting']);
});

// The whole loop: one planning call, three choices of his, everything the steps fix answered for him.
test('the play loop runs the sequence end to end', async () => {
  const s = { hand: [C.tarn, C.bolt], battlefield: [], graveyard: [], stack: [], at: 'main', drop: true, won: false };
  const view = () => {
    if (s.won) return { game_over: true };
    const base = pos({ hand: s.hand, battlefield: s.battlefield, graveyard: s.graveyard, stack: s.stack });
    if (s.at === 'ability') return { ...base, action_type: 'GAME_CHOOSE_ABILITY', response_type: 'index', message: 'Choose spell or ability to play: Scalding Tarn', choices: [{ index: 0, description: FETCH }] };
    if (s.at === 'search') return { ...base, action_type: 'GAME_TARGET', message: 'Select an Island or Mountain card', choices: [{ id: 'p67', name: 'Mountain', target_type: 'card' }, { id: 'p66', name: 'Steam Vents', target_type: 'card' }] };
    if (s.at === 'target') return { ...base, action_type: 'GAME_TARGET', message: 'Select any target', required: true, choices: [{ id: 'p1', name: 'Steve', target_type: 'player', is_you: true }, { id: 'p2', name: 'Mage', target_type: 'player' }] };
    const choices = [];
    if (!s.stack.length && s.drop && s.hand.includes(C.tarn)) choices.push(offer(C.tarn, 'land'));
    if (s.battlefield.includes(C.tarn)) choices.push(offer(C.tarn, 'activate', { playable_abilities: [FETCH] }));
    if (s.battlefield.includes(C.vents) && s.hand.includes(C.bolt)) choices.push(offer(C.bolt, 'cast', { mana_cost: '{R}' }));
    return { ...base, choices };
  };
  const move = (list, card) => { for (const z of ['hand', 'battlefield', 'graveyard']) s[z] = s[z].filter(c => c !== card); if (list) s[list] = [...s[list], card]; };
  const pass = () => {
    const top = s.stack.at(-1); s.stack = [];
    if (top?.name === 'Scalding Tarn') s.at = 'search'; else if (top) move('graveyard', C.bolt); else s.won = true;
    return view();
  };
  let begun = false;
  const bridge = { async call(name, args = {}) {
    if (name === 'pass_priority') { if (!begun) { begun = true; return view(); } return pass(); }
    if (name === 'choose_action') {
      const c = String(args.choice ?? '');
      if (s.at === 'ability') { s.at = 'main'; move('graveyard', C.tarn); s.stack = [{ id: null, name: 'Scalding Tarn', owner: 'Steve', source_id: 'p15' }]; return view(); }
      if (s.at === 'search') { s.at = 'main'; move('battlefield', c === 'p66' ? C.vents : C.mountain); return view(); }
      if (s.at === 'target') { s.at = 'main'; s.target = c; return view(); }
      if (c === 'no' || args.answer === false) return pass();
      if (c === 'p15' && s.hand.includes(C.tarn)) { s.drop = false; move('battlefield', C.tarn); } else if (c === 'p15') s.at = 'ability';
      else if (c === 'p20') { move(null, C.bolt); s.stack = [{ id: 'p20', name: 'Lightning Bolt', owner: 'Steve' }]; s.at = 'target'; }
      return view();
    }
    if (name === 'get_action_choices') return view();
    if (name === 'get_game_history') return { history: '', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  const rows = []; const plans = []; const receipts = []; const asked = [];
  const r = await playGame({ bridge, commander: true, sequences: true, captureVisibleState: true, record: { observation() {}, decision: x => rows.push(x), plan: x => plans.push(x), receipt: x => receipts.push(x), events() {}, appendLog() {} },
    callModel: async ({ messages, phase }) => {
      const last = messages.at(-1).content;
      if (phase === 'planning' || /"ops"/u.test(messages[0].content)) return { content: JSON.stringify({ ops: [strategy, seq(FULL)] }) };
      asked.push(last);
      const next = /▶ next: .*→ "([^"]+)"/u.exec(last)?.[1];
      return { content: JSON.stringify({ choice: next ?? 'no', why: 'the next step', serves: 'sequence1' }) };
    } });
  const line = rows.map(x => `${x.outcome}:${x.decided_by}`);
  assert.equal(s.target, 'p2', JSON.stringify(line));
  assert.ok(s.battlefield.includes(C.vents));
  assert.equal(plans.length, 1, 'one planning call');
  assert.equal(asked.filter(x => /▶ next/u.test(x)).length, 3, 'he chose the three opening moves');
  assert.equal(rows.filter(x => x.outcome === 'sequence_step').length, 4, 'ability, resolve, search, target');
  assert.equal(r.totals.sequences.completed, 1);
  assert.equal(r.ledger.entries.find(e => e.id === 'sequence1').status, 'completed');
  assert.ok(receipts.some(x => x.type === 'sequence_step' && x.status === 'done'));
});
