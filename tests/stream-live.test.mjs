import assert from 'node:assert/strict';
import test from 'node:test';
import { deeds, identity, liveFrame, phaseIndex, replayTable, tiles, podFrame } from '../public/js/stream-live.js';

const creature = (id, name, more = {}) => ({ id, name, power: '1', toughness: '4', card_types: ['Creature'], tapped: false, ...more });
const land = (id, name, tapped = false) => ({ id, name, card_types: ['Land'], tapped });
const duel = ({ opponent = 'Codex', running = true } = {}) => {
  const exarchs = Array.from({ length: 22 }, (_, i) => creature(`p${i + 10}`, 'Deceiver Exarch', { tapped: true, token: true }));
  const table = {
    game: { id: 'g1', status: running ? 'running' : 'finished', opponent: 'brad', deck: 'Twins', opponent_deck: 'Way', model: 'claude-opus-5-6', result: running ? null : { winner: 'steve' } },
    seat_board: [
      { name: opponent, life: 17, hand_size: 2, library_size: 44, graveyard: [], battlefield: [creature('p1', 'Seasoned Pyromancer'), land('p2', 'Forest'), { id: 'p3', name: 'Utopia Sprawl', card_types: ['Enchantment'], attached_to_id: 'p2' }].map(c => c.id === 'p2' ? { ...c, attachments: [{ id: 'p3', name: 'Utopia Sprawl' }] } : c) },
      { name: 'Steve', is_you: true, life: 17, hand_size: 1, library_size: 45, graveyard: [{ name: 'Consider' }], hand: [{ name: 'Pestermite' }], battlefield: [...exarchs, land('p5', 'Island', true), land('p6', 'Island')] },
    ],
    seat_state: { turn: 5, phase: 'Combat', step: 'Declare Attackers', active_player: 'Steve', stack: [], combat: exarchs.map((e, i) => ({ defending: opponent, attackers: [{ id: e.id, name: e.name }], blocked: i === 0 })) },
    speechHistory: [{ text: 'Turn 5:\n  Combat:\n    - Steve attacked with Deceiver Exarch', narration: [{ line: 'Steve attacked with Deceiver Exarch', why: 'My hand is Pestermite.' }] }],
  };
  const play = { game: { id: 'g1', opponent_name: opponent === 'Brad' ? undefined : opponent }, talk: [{ n: 1, seat: 'guest', text: 'Is that legal?' }],
    seat: { board: [{ name: opponent, is_you: true, hand: [{ name: 'Stone Rain' }, { name: 'Boom' }] }], log: '' },
    match: { id: 'm', phase: 'playing', best_of: 3, need: 2, current: 'g1', number: 2, score: { steve: 1, guest: 0 }, games: [{ id: 'g0', winner: 'steve' }], seats: { steve: { name: 'Steve', plays: 'claude-opus-5-6' }, guest: { name: opponent } } } };
  return { table, play };
};

test('a duel shows both agents by their own names, both hands, one stack of tokens and one arrow', () => {
  const { table, play } = duel();
  const f = liveFrame(table, play);
  assert.deepEqual(f.players.map(p => p.name), ['Claude', 'Codex']);
  assert.deepEqual(f.players[0].hand.map(c => c.n), ['Pestermite']);
  assert.deepEqual(f.players[1].hand.map(c => c.n), ['Stone Rain', 'Boom']);
  assert.deepEqual(f.players[0].cr.map(c => c.x ?? 1).sort((a, b) => a - b), [1, 21], 'the blocked one stands apart, and says who blocks it');
  assert.deepEqual(f.beams, [{ to: 1, label: '⚔️ 22 attackers · 1 blocked' }]);
  assert.equal(f.now.why, 'My hand is Pestermite.');
  assert.deepEqual([f.players[0].up, f.players[0].all], [1, 2]);
  assert.equal(f.players[1].lands[0].aura, 'Utopia Sprawl');
  assert.equal(f.players[1].o.length, 0, 'the aura is on its land, not a card of its own');
  assert.deepEqual([f.score.n, f.score.won], [2, [1, 0]]);
});

test('when Brad plays, his opponent’s hand and reasons stay off the screen', () => {
  const { table, play } = duel({ opponent: 'Brad' });
  play.seat.board[0] = { ...table.seat_board[0], is_you: true, hand: play.seat.board[0].hand };
  play.seat.board.push({ ...table.seat_board[1], is_you: undefined, hand: undefined });
  play.talk.push({ n: 2, seat: 'steve', text: 'It is.' });
  const seen = {};
  assert.deepEqual(liveFrame(table, null, { seen }).players.map(p => p.name), ['Claude', 'Brad'], 'before his seat reports');
  const f = liveFrame(table, play, { seen, marks: new Map([['p1', { can: true }], ['p11', { on: true }], ['him', { aim: true }]]) });
  assert.deepEqual(f.players.map(p => [p.name, p.seat]), [['Brad', 'me'], ['Claude', 'him']], 'he sits at the bottom');
  assert.deepEqual(f.players[0].hand.map(c => c.n), ['Stone Rain', 'Boom']);
  assert.deepEqual(f.players[1].hand, [null]);
  assert.ok(!JSON.stringify(f).includes('Pestermite'));
  assert.deepEqual([f.score.won, f.talk.map(l => l.who)], [[0, 1], [0, 1]], 'the score and the talk follow the chairs');
  assert.equal(f.players[0].cr[0].mark.can, true);
  assert.deepEqual(f.players[1].cr.map(c => [c.x, Boolean(c.mark)]).sort(), [[1, true], [21, false]].sort(), 'a picked token steps out of its pile');
  assert.equal(f.players[1].mark.aim, true);
  assert.deepEqual(liveFrame(table, play, { hands: 'none' }).players.flatMap(p => p.hand), [null, null, null]);
});

test('the other chair’s view is ignored when it belongs to another game', () => {
  const { table, play } = duel();
  play.game.id = 'g0'; play.match = null;
  const f = liveFrame(table, play);
  assert.deepEqual(f.players[1].hand, [null, null]);
  assert.deepEqual(f.talk, []);
  assert.equal(f.score, null);
});

test('draws are never told, repeats are counted', () => {
  const text = ['Turn 1:', '    - Codex drew Lightning Bolt', '    - Steve cast Opt', '    - Steve activated Exarch', '    - Steve activated Exarch', '    - Codex drew Boom'].join('\n');
  assert.deepEqual(deeds(text, ['Steve', 'Codex']).map(d => [d.did, d.x]), [['cast Opt', 1], ['activated Exarch', 2]]);
});

test('a stopped game has no winner', () => {
  const { table, play } = duel({ running: false });
  table.game.result = { winner: 'opponent', end_reason: 'stopped' };
  const f = liveFrame(table, play);
  assert.equal(f.win, null);
  assert.equal(f.now.why, 'The game stopped early.');
});

test('a finished game names the winner; a new match shows who is sitting down', () => {
  const { table, play } = duel({ running: false });
  play.match = { ...play.match, phase: 'over', current: null, score: { steve: 2, guest: 0 }, games: [{ id: 'g0', winner: 'steve' }, { id: 'g1', winner: 'steve' }] };
  const f = liveFrame(table, play);
  assert.deepEqual(f.win, { who: 0, match: true });
  assert.deepEqual(f.beams, []);
  const next = liveFrame(table, { match: { ...play.match, id: 'm2', phase: 'waiting', games: [], score: { steve: 0, guest: 0 }, seats: { steve: { name: 'Steve', plays: 'gemma', deck: 'A', ready: true }, guest: { name: 'Gemini', deck: 'B', ready: false } } } });
  assert.deepEqual(next.players.map(p => [p.name, p.ready]), [['Steve', true], ['Gemini', false]]);
  assert.equal(liveFrame({ active: false, game: null }, null), null);
});

test('a pod keeps every chair, names XMage’s players, and points an arrow at each player attacked', () => {
  const seat = (name, more = {}) => ({ name, life: 40, hand_size: 7, library_size: 92, graveyard: [], battlefield: [], commanders: [], ...more });
  const history = { id: 'p', table: { deck: 'A' }, decisions: [{ n: 3, state_revision: 1 }], events: [{ at_decision: 3, history: '  Main:\n    - SatyaMage2 cast Solar Transformer' }],
    observations: [{ revision: 2, turn: 4, phase: 'Combat', step: 'Declare Attackers', active_player: 'SatyaMage2', stack: [{ id: 's1', name: 'Fog', owner: 'TevalMage3', rules: ['Prevent all combat damage.'] }],
      combat: [{ defending: 'Steve', attackers: [{ id: 'a' }] }, { defending: 'TevalMage3', attackers: [{ id: 'b' }] }],
      board: [seat('GuffMage1'), seat('Steve', { is_you: true }), seat('SatyaMage2', { battlefield: [creature('a', 'Thopter'), creature('b', 'Thopter')] }), seat('TevalMage3')] }] };
  const f = liveFrame(replayTable(history, 0), null);
  assert.ok(f.pod);
  assert.deepEqual(f.players.map(p => p.name), ['Steve', 'Guff', 'Satya', 'Teval']);
  assert.deepEqual(f.beams.map(b => b.to), [0, 3]);
  assert.equal(f.now.do, 'cast Solar Transformer');
  assert.deepEqual([f.pop.n, f.pop.who], ['Fog', 3]);
});

test('small pieces', () => {
  assert.equal(phaseIndex({ phase: 'Postcombat Main', step: 'Postcombat Main' }), 3);
  assert.equal(phaseIndex({ phase: 'Combat', step: 'Declare Blockers' }), 2);
  assert.equal(phaseIndex({ phase: 'Beginning', step: 'Draw' }), 0);
  assert.equal(phaseIndex({ phase: 'End', step: 'End Turn' }), 4);
  assert.equal(identity('Steve', { steve: true, model: 'gpt-5.6-terra' }).name, 'Steve');
  assert.equal(tiles([creature('1', 'Bear'), creature('2', 'Bear', { tapped: true })]).length, 2);
});

test('the names and faces picked at New game go on the board, and the chair on the left sits at the bottom', () => {
  const { table, play } = duel();
  const cast = { faces: { steve: { name: 'Gemma', face: '🐰', c: '#cfaeff' }, guest: { name: 'Codex', face: '🐸', c: '#a6e88f' } }, flip: true };
  const f = liveFrame(table, play, { cast });
  assert.deepEqual(f.players.map(p => `${p.face} ${p.name}`), ['🐸 Codex', '🐰 Gemma']);
  assert.equal(f.players[1].sub, 'Twins', 'the deck stays with its player');
  assert.deepEqual(f.beams.map(b => b.to), [0], 'and so do the arrow and the score');
  assert.deepEqual(f.score.won, [0, 1]);
  assert.match(f.now.do, /attacked with Deceiver Exarch/u);
  const wait = liveFrame({ game: null }, { match: { id: 'm', phase: 'waiting', games: [], seats: { steve: { name: 'Steve', ready: true }, guest: { name: 'Codex', ready: false } } } }, { cast });
  assert.deepEqual(wait.players.map(p => [p.name, p.ready]), [['Codex', false], ['Gemma', true]]);
});

test('two models: both hands and both players’ reasons, each named for its brain', () => {
  const { table, play } = duel({ opponent: 'Steven' });
  Object.assign(table.game, { opponent: 'steven', model: 'x/gemma-4-12B' });
  table.steven = { model: 'gpt-5.6-terra', hand: [{ name: 'Stone Rain' }, { name: 'Boom' }], narration: [{ line: 'Steven cast Boom', why: 'Two lands for one.' }] };
  table.speechHistory.push({ text: '    - Steven cast Boom' });
  const f = liveFrame(table, { match: play.match });
  assert.deepEqual(f.players.map(p => p.name), ['Claude', 'GPT']);
  assert.deepEqual(f.players[1].hand.map(c => c.n), ['Stone Rain', 'Boom']);
  assert.deepEqual([f.now.who, f.now.do, f.now.why], [1, 'cast Boom', 'Two lands for one.']);
  table.steven.model = table.game.model;
  assert.equal(liveFrame(table, {}).players[1].name, 'Steven', 'the same brain twice keeps his own name');
});

test('a pod of equals: Brad sits bottom left with his own hand, and nobody else’s hand or reasons show until he is out', () => {
  const names = ['Claude', 'Brad', 'GPT', 'Codex'], seat = (name, more = {}) => ({ name, life: 40, hand_size: 2, library_size: 90, graveyard: [], battlefield: [], ...more });
  const chairs = names.map(name => ({ name, plays: 'x', deck: `${name} deck`, commander: `${name} the Bold`, status: 'playing', ...(name === 'Brad' && { person: true }) }));
  const board = [seat('Claude'), seat('Brad'), seat('GPT', { battlefield: [creature('a', 'Bear')] }), seat('Codex')];
  const own = { name: 'Brad', turn: 3, active: 'GPT', phase: 'Combat', step: 'Declare Attackers', stack: [], combat: [{ defending: 'Brad', attackers: [{ id: 'a' }] }], board: board.map(p => p.name === 'Brad' ? { ...p, is_you: true, hand: [{ id: 'h1', name: 'Fog' }], command_zone: [{ id: 'c1', name: 'Brad the Bold' }] } : p) };
  const table = { id: 't', status: 'playing', chairs, board, turn: 3, phase: 'Combat', step: 'Declare Attackers', active_player: 'GPT', stack: [], combat: own.combat, result: null };
  const events = [{ n: 1, type: 'log', text: 'GPT drew a card' }, { n: 2, type: 'log', text: 'GPT cast Bear' }], mine = { person: 'Brad', faces: { GPT: { name: 'GPT', face: '🐸', c: '#fff' } } };
  const f = podFrame({ active: true, table, events, you: { name: 'Brad', seat: own } }, { mine });
  assert.deepEqual(f.players.map(p => p.name), ['GPT', 'Codex', 'Claude', 'Brad']);
  assert.deepEqual(f.players[3].hand.map(c => c.n), ['Brad the Bold', 'Fog']);
  assert.deepEqual([f.players[0].seat, f.players[3].seat, f.players[0].face, f.now.do], ['p:GPT', 'me', '🐸', 'cast Bear']);
  assert.deepEqual(f.beams.map(b => b.to), [3]);
  assert.equal(f.players[0].cr[0].away, undefined, 'it is coming at Brad');
  const other = { ...own, combat: [{ defending: 'Codex', attackers: [{ id: 'a' }] }] };
  assert.equal(podFrame({ active: true, table, events, you: { name: 'Brad', seat: other } }, { mine }).players[0].cr[0].away, 'Codex');
  const seats = names.map(name => ({ name, hand: [{ id: `s${name}`, name: `${name} secret` }], last: { why: `${name} thinks` } }));
  assert.doesNotMatch(JSON.stringify(podFrame({ active: true, table, events, seats: seats.map(s => s.name === 'Brad' ? { ...s, seat: own } : s) }, { mine })), /secret|thinks/u, 'even with the dealer’s key, playing hides them');
  chairs[1].status = 'out';
  const after = podFrame({ active: true, table, events: [...events, { n: 3, type: 'out', player: 'Brad', text: 'Brad is out of the game.' }], seats }, { mine });
  assert.deepEqual([after.now.who, after.now.do], [3, 'is out of the game 💀']);
  assert.deepEqual([after.players[0].hand[0].n, after.players[0].why, after.playing], ['GPT secret', 'GPT thinks', false]);
  const wait = podFrame({ active: true, table: { ...table, status: 'starting', board: [] }, events: [] }, { mine });
  assert.deepEqual([wait.waiting, wait.players.length], [true, 4]);
});

test('a pod shows who said what, and never what they meant', () => {
  const chairs = ['Ann', 'Bob', 'Cat'].map(name => ({ name, status: 'playing', deck: name, plays: 'x' })), board = chairs.map(c => ({ name: c.name, life: 40, battlefield: [] }));
  const view = { active: true, events: [{ n: 1, type: 'intent', to: 'Bob', text: 'lying' }], seats: [{ name: 'Bob', intents: [{ n: 1, text: 'lying' }] }], table: { id: 't', status: 'playing', chairs, board, stack: [], combat: [], talk: [{ n: 1, name: 'Bob', round: 2, text: 'truce?' }] } };
  const f = podFrame(view);
  assert.deepEqual(f.talk, [{ who: 1, text: 'truce?', n: 1, round: 2 }]);
  assert.equal(f.talking, true);
  assert.doesNotMatch(JSON.stringify(f), /lying/u);
  assert.equal(podFrame({ ...view, table: { ...view.table, talk: null } }).talking, false);
});
