// Key moments and episodes (Brad, 2026-12-22): facts for reflection, never verdicts. Synthetic games only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { momentsFromRecords, JUDGMENT_WORDS, ownWords } from '../server/magic/moments.mjs';

const FELOTHAR = { id: 'p8', name: 'Felothar the Steadfast', power: '0', toughness: '5', rules: ['Each creature you control assigns combat damage equal to its toughness rather than its power.'] };
const ikra = { id: 'p9', name: 'Ikra Shidiqi, the Usurper', power: '3', toughness: '7' };
const seats = ({ me = 20, mine = [FELOTHAR, ikra], ezuri = 3, ezuriBoard = [{ id: 'e1', name: 'Snake Token', power: '1', toughness: '1', tapped: true }], kalamax = 30, kalamaxBoard = [] } = {}) => [
  { name: 'Steve', is_you: true, life: me, hand_size: 2, battlefield: mine },
  { name: 'EzuriMage1', life: ezuri, hand_size: 2, battlefield: ezuriBoard },
  { name: 'KalamaxMage3', life: kalamax, hand_size: 1, battlefield: kalamaxBoard },
];
let next = 1;
const row = (turn, active, message, board, { choices = [], parsed = {}, stack = [], context } = {}) => ({
  n: next++, turn, context: context ?? `T${turn} Main (${active})${active === 'Steve' ? ' YOUR_MAIN' : ''}`, message, choices, decided_by: 'steve',
  visible_state: { board, stack }, attempts: [{ result: 'ok', parsed, move: { args: parsed } }],
});
const attackChoices = [{ id: 'p8', name: FELOTHAR.name, choice_type: 'attacker' }, { id: 'p9', name: ikra.name, choice_type: 'attacker' }];
const finished = { end_reason: 'player_dead', winner: 'opponent', terminal: { final_life: { life: [{ seat: 'Steve', life: -3 }] }, ending: { events: ['Steve lost the game due life is 0 or less'] } } };

test('an offensive window is graded, lists what it cannot see, and carries no verdict', () => {
  next = 1;
  const decisions = [
    row(12, 'Steve', 'Select attackers', seats(), { choices: attackChoices, parsed: { choice: 'no', why: 'keep blockers' }, context: 'T12 Combat/Declare Attackers (Steve)' }),
    row(12, 'EzuriMage1', 'Select blockers', seats({ me: 10 }), { context: 'T12 Combat (EzuriMage1)' }),
    row(13, 'Steve', 'Play spells and abilities', seats({ me: 10 })),
  ];
  const { moments } = momentsFromRecords({ meta: { env_version: 75 }, result: finished, decisions });
  const w = moments.find(m => m.kind === 'offensive_window' && m.target === 'EzuriMage1');
  assert.equal(w.grade, 'apparent');
  assert.equal(w.facts.total_damage, 12, 'damage by toughness under Felothar');
  assert.match(w.facts.unknowns.join('; '), /EzuriMage1 held 2 cards/u);
  assert.equal(w.choice, 'passed');
  assert.equal(w.reason, 'keep blockers');
  assert.equal(w.aftermath.life_change.Steve, -10);
  assert.ok(!moments.some(m => m.kind === 'offensive_window' && m.target === 'KalamaxMage3'), 'no window where damage falls short of life');
});

test('a window is confirmed only when the record shows the opponent fell, and "investigate" when blockers stood', () => {
  next = 1;
  const blocker = { id: 'e2', name: 'Wall', power: '0', toughness: '4' };
  const decisions = [
    row(9, 'Steve', 'Select attackers', seats({ ezuriBoard: [blocker] }), { choices: attackChoices, parsed: { attackers: 'all' }, context: 'T9 Combat (Steve)' }),
    row(10, 'Steve', 'Play spells and abilities', seats({ ezuri: -9 })),
  ];
  assert.equal(momentsFromRecords({ result: finished, decisions }).moments.find(m => m.kind === 'offensive_window').grade, 'confirmed');
  next = 1;
  const held = [row(9, 'Steve', 'Select attackers', seats({ ezuriBoard: [blocker] }), { choices: attackChoices, parsed: { choice: 'no' }, context: 'T9 Combat (Steve)' }),
    row(10, 'Steve', 'Play spells and abilities', seats())];
  assert.equal(momentsFromRecords({ result: finished, decisions: held }).moments.find(m => m.kind === 'offensive_window').grade, 'investigate');
});

test('exposure after an all-in attack, and a quiet turn with creature spells in hand', () => {
  next = 1;
  const big = [{ id: 'k1', name: 'Goblin Token', power: '9', toughness: '9' }, { id: 'k2', name: 'Elf Token', power: '6', toughness: '6' }];
  const decisions = [
    row(5, 'Steve', 'Play spells and abilities', seats({ me: 14, mine: [ikra], ezuri: 30, kalamaxBoard: big }), { choices: [{ id: 'h1', name: 'Towering Titan', action: 'cast', mana_cost: '{4}{G}{G}', power: '0', toughness: '0' }], parsed: { choice: 'no', why: 'hold mana open' } }),
    row(5, 'Steve', 'Select attackers', seats({ me: 14, mine: [ikra], ezuri: 30, kalamaxBoard: big }), { choices: [attackChoices[1]], parsed: { attackers: 'all' }, context: 'T5 Combat (Steve)' }),
    row(6, 'Steve', 'Play spells and abilities', seats({ me: -1, mine: [], ezuri: 30, kalamaxBoard: big })),
  ];
  const { moments } = momentsFromRecords({ result: finished, decisions });
  const quiet = moments.find(m => m.kind === 'quiet_turn');
  assert.deepEqual(quiet.facts.castable, ['Towering Titan {4}{G}{G}']);
  assert.equal(quiet.reason, 'hold mana open');
  const exposed = moments.find(m => m.kind === 'exposure');
  assert.equal(exposed.facts.largest_board.power, 15);
  assert.equal(exposed.facts.kept_back.length, 0);
});

test('a spell that clears creatures counts each side by id, and carries the decisions in between', () => {
  next = 1;
  const tree = { id: 'p3', name: 'Tree of Redemption', power: '733', toughness: '804' };
  const before = seats({ mine: [tree, ikra], ezuri: 30, kalamaxBoard: [{ id: 'k1', name: 'Drake', power: '4', toughness: '4' }] });
  const decisions = [
    row(14, 'Steve', 'Play spells and abilities', before, { choices: [{ id: 'h9', name: 'Expel the Interlopers', action: 'cast' }], parsed: { choice: 'h9' } }),
    row(14, 'Steve', 'Choose a number between 0 and 10 (source: Expel the Interlopers)', before, { stack: [{ name: 'Expel the Interlopers' }] }),
    row(14, 'Steve', 'Play spells and abilities', seats({ mine: [ikra], ezuri: 30, kalamaxBoard: [{ id: 'k1', name: 'Drake', power: '4', toughness: '4' }] })),
  ];
  const effect = momentsFromRecords({ meta: { env_version: 74 }, result: finished, decisions }).moments.find(m => m.kind === 'spell_effect');
  assert.deepEqual(effect.facts.left, [{ seat: 'you', creatures: ['Tree of Redemption 733/804'] }]);
  assert.deepEqual(effect.decisions, [1, 2, 3]);
  assert.deepEqual(effect.flags.map(f => f.gap), ['choose_number_sweep'], 'a known harness gap before environment 75 is marked');
  assert.equal(effect.needs_review, true);
});

test('repeated use, life trends, closed plans and episodes are found; same-turn plans are routine', () => {
  next = 1;
  const tree = { id: 'p3', name: 'Tree of Redemption', power: '0', toughness: '13' };
  const activate = { id: 'p3', name: 'Tree of Redemption', action: 'activate', playable_abilities: ['{T}: Exchange your life total with Tree of Redemption\'s toughness.'] };
  const decisions = [10, 11, 12].flatMap((turn, i) => [
    row(turn, 'Steve', 'Play spells and abilities', seats({ me: [22, 71, 152][i], mine: [tree], ezuri: 30 }), { choices: [activate], parsed: { choice: 'p3', why: 'raise my life' }, context: `T${turn} Main (Steve) YOUR_MAIN` }),
  ]).map(r => ({ ...r, serves: 'plan9' }));
  const plans = [{ ledger_after: { entries: [
    { id: 'plan9', type: 'plan', status: 'failed', established_turn: 9, closed_turn: 14, versions: [{ text: 'Maintain Tree of Redemption as a buffer.' }] },
    { id: 'task1', type: 'task', status: 'completed', established_turn: 3, closed_turn: 3, versions: [{ text: 'Cast Selesnya Signet' }] },
  ] } }];
  const { moments, episodes } = momentsFromRecords({ result: { ...finished, winner: 'steve' }, decisions, plans });
  assert.match(moments.find(m => m.kind === 'repeated_use').summary, /22 → 71 → 152/u);
  assert.match(moments.find(m => m.kind === 'life_trend').summary, /turns 10, 11, 12: 22 → 71 → 152/u);
  assert.ok(moments.some(m => m.kind === 'plan_outcome' && m.plan === 'plan9'));
  assert.ok(!moments.some(m => m.plan === 'task1'), 'a plan closed the turn it was set is left out');
  const tEpisode = episodes.find(e => /Tree of Redemption/u.test(e.name));
  assert.ok(tEpisode && tEpisode.moments.length >= 2);
});

test('harness failure marks every moment but keeps it; a normal loss marks nothing', () => {
  next = 1;
  const decisions = [row(12, 'Steve', 'Select attackers', seats(), { choices: attackChoices, parsed: { choice: 'no' }, context: 'T12 Combat (Steve)' })];
  const hung = momentsFromRecords({ result: { end_reason: 'player_dead', winner: 'opponent', terminal: { last_observed_life: [{ seat: 'Steve', life: 34 }] } }, decisions });
  assert.match(hung.game_failure.reason, /player_dead/u);
  assert.equal(hung.outcome, null, 'outcome-based learning skips a failed game');
  assert.ok(hung.moments.length && hung.moments.every(m => m.flags.some(f => f.kind === 'game_failure') && m.needs_review));
  const lost = momentsFromRecords({ result: finished, decisions });
  assert.equal(lost.game_failure, null);
  assert.equal(lost.outcome, 'opponent');
  assert.ok(lost.moments.every(m => !m.needs_review));
});

test('summaries hold facts only: no judgment words outside his own quoted words', () => {
  assert.doesNotMatch(ownWords('plan plan6 "wait for a better board state" was marked failed'), JUDGMENT_WORDS);
  assert.match(ownWords('this was a missed lethal'), JUDGMENT_WORDS);
  next = 1;
  const decisions = [
    row(12, 'Steve', 'Select attackers', seats(), { choices: attackChoices, parsed: { choice: 'no' }, context: 'T12 Combat (Steve)' }),
    row(13, 'Steve', 'Play spells and abilities', seats({ me: 10 })),
  ];
  for (const m of momentsFromRecords({ result: finished, decisions }).moments) assert.doesNotMatch(ownWords(m.summary), JUDGMENT_WORDS, m.summary);
});

test('a card that stops attacks shows, each opponent turn, what could attack under it and what it held back', () => {
  next = 1;
  const bridge = { id: 'p47', name: 'Ensnaring Bridge', card_types: ['Artifact'], rules: ["Creatures with power greater than the number of cards in your hand can't attack."] };
  const theirs = [{ id: 'o1', name: "Detective's Phoenix", power: '2', toughness: '2' }, { id: 'o2', name: "Death's Shadow", power: '5', toughness: '5' }];
  const board = (life, hand) => [{ name: 'Steve', is_you: true, life, hand_size: hand, battlefield: [bridge] }, { name: 'Mage', life: 15, hand_size: 2, battlefield: theirs }];
  const decisions = [
    row(5, 'Mage', 'Play instants and activated abilities', board(12, 2), { context: 'T5 Combat (Mage)' }),
    row(6, 'Steve', 'Play spells and abilities', board(10, 3)),
    row(6, 'Mage', 'Play instants and activated abilities', board(10, 1), { context: 'T6 Combat (Mage)' }),
    row(7, 'Steve', 'Play spells and abilities', board(10, 2)),
  ];
  const lock = momentsFromRecords({ result: finished, decisions }).moments.find(m => m.kind === 'attack_lock');
  assert.equal(lock.facts.evaluated, true);
  assert.deepEqual(lock.facts.turns.map(t => [t.turn, t.hand, t.could_attack, t.held_back, t.lost]), [
    [5, 2, ["Detective's Phoenix 2/2"], ["Death's Shadow 5/5"], 2],
    [6, 1, [], ["Detective's Phoenix 2/2", "Death's Shadow 5/5"], 0],
  ]);
  assert.match(lock.summary, /^Ensnaring Bridge \("Creatures with power greater/u);
  assert.doesNotMatch(ownWords(lock.summary), JUDGMENT_WORDS);
});
