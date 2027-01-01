// Plain words for deals and beef (2027-01-01): close is good enough, and whatever could mean two things is handed back.
import assert from 'node:assert/strict';
import test from 'node:test';
import { beefTab, dealAnswers, dealCards, dealHint, offerStrip } from '../public/js/beef-board.js';
import { createBeefLedger } from '../server/magic/beef-ledger.mjs';
import { feelingIn, mentioned, readBeef, readDeal, whoIs } from '../server/magic/plain-words.mjs';
import { createPacts } from '../server/magic/table-pacts.mjs';

const ALL = ['Brad', 'Craig', 'Codex', 'ClaudeWeb', 'Claude'];
test('a name is understood when it can only be one player', () => {
  for (const [text, want] of [['brad', 'Brad'], ['@Brad', 'Brad'], ['Brad (the rabbit)', 'Brad'], ['claudeweb', 'ClaudeWeb'], ['Claude', 'Claude'], ['Brad and Codex', null], ['Bradley', null], ['everybody', null], ['', null]]) assert.equal(whoIs(text, ALL), want, text);
  assert.deepEqual(mentioned('Claude Web and claude', ['Claude', 'Claude Web']), ['Claude', 'Claude Web']); assert.deepEqual(mentioned('only Claude Web', ['Claude', 'Claude Web']), ['Claude Web']);
});

test('a deal field is an answer, an offer, or sent back', () => {
  const them = ALL.filter(n => n !== 'Craig'), read = x => { const { who, answer, terms } = readDeal(x, them); return [who, answer, answer ? '' : terms]; };
  for (const x of ['yes', 'Yes!', 'ok', 'Deal.', 'I accept', true]) assert.deepEqual(read(x), [null, 'yes', ''], String(x));
  for (const x of ['no', 'Nah.', 'no deal', 'no thanks']) assert.deepEqual(read(x), [null, 'no', ''], x);
  assert.deepEqual(read('yes, Brad'), ['Brad', 'yes', '']); assert.deepEqual(read('no to Codex'), ['Codex', 'no', '']); assert.deepEqual(read({ with: '@brad', terms: 'yes' }), ['Brad', 'yes', '']); assert.deepEqual(read({ with: 'Brad' }), ['Brad', 'yes', '']);
  assert.deepEqual(read('Codex: leave me alone and I hit Brad'), ['Codex', null, 'leave me alone and I hit Brad']); assert.deepEqual(read({ with: 'Codex', terms: ['peace', 'one lap'] }), ['Codex', null, 'peace; one lap']);
  // Conditions, doubts and two names are not an answer.
  for (const x of ['yes if you kill Codex', 'maybe', 'Brad', 'Brad or Codex: peace?', 'I would rather not say yes', { with: 'Brad and Codex', terms: 'peace' }, { terms: 'peace' }]) assert.throws(() => read(x), /clear|Say whom/u, JSON.stringify(x));
});

function pacts() {
  const at = { turn: 3, active: 'Brad' }, said = [], players = ['Brad', 'Craig', 'Codex', 'Claude'];
  return { at, said, ...createPacts({ players, seated: () => players, now: () => at, say: (who, text) => { said.push(`${who}: ${text}`); return { n: said.length }; } }) };
}
test('a plain yes shakes on the one offer he read, and never on two, a changed one or none', () => {
  const p = pacts(), on = () => p.list().filter(d => d.state === 'on').map(d => [d.from, d.to, d.terms]);
  p.tried('Craig', 'yes'); assert.match(p.block('Craig'), /didn't happen\. Nobody has offered/u);
  p.propose('Brad', { with: 'Craig', terms: 'no attacks' });
  p.tried('Craig', 'yes'); assert.deepEqual(on(), [], 'he hasn’t read it yet'); assert.match(p.block('Craig'), /changed before you answered[\s\S]*$/u); assert.match(p.block('Craig'), /OFFERED TO YOU by Brad: "no attacks"\. If you shake now it runs until Brad's turn in round 4/u);
  p.propose('Brad', { with: 'Craig', terms: 'you give me your lands' }); p.tried('Craig', 'yes'); assert.deepEqual(on(), [], 'the terms changed after he read them');
  p.propose('Codex', { with: 'Craig', terms: 'kill Brad' }); p.block('Craig');
  p.tried('Craig', 'yes'); assert.deepEqual(on(), []); assert.match(p.block('Craig'), /both offered you one\. Say whose/u);
  p.tried('Craig', 'no, Brad'); assert.equal(p.said.at(-1), 'Craig: 🤝 No deal, Brad.'); assert.deepEqual(p.list().map(d => d.from), ['Codex']);
  p.at.active = 'Craig'; assert.deepEqual(p.list()[0].until, { round: 4, player: 'Craig' }, 'an offer says when it would end if shaken now');
  p.tried('Craig', 'yes'); assert.deepEqual(on(), [['Codex', 'Craig', 'kill Brad']]);
  for (const nothing of [null, '', 'none', 'N/A', false, {}, { with: '', terms: '' }]) p.tried('Claude', nothing);
  p.tried('Claude', 'no'); assert.doesNotMatch(p.block('Claude'), /didn't happen/u);
});
test('a tap answers the offer that was on the screen', () => {
  const p = pacts(); p.propose('Codex', { with: 'Brad', terms: 'peace' }); p.propose('Codex', { with: 'Brad', terms: 'peace, and you concede' });
  assert.throws(() => p.propose('Brad', { with: 'Codex', n: 1 }), /changed before you answered/u); assert.throws(() => p.propose('Brad', { with: 'Codex', n: 1, terms: 'no' }), /changed/u);
  assert.equal(p.propose('Brad', { with: 'Codex', n: 2, terms: 'no' }).state, 'declined');
});

test('feelings are read from his own words, unless they could mean two things', () => {
  for (const [text, want] of [['pissed', 'beef'], ['I hate them', 'beef'], ['allied', 'allies'], ['they owe me', 'they_owe_me'], ['I owe him one', 'i_owe_them'], ['neutral', 'even'], ['let it go', 'squashed'], ['not mad', null], ['mad at a friend', null], ['hungry', null]]) assert.equal(feelingIn(text), want, text);
  assert.deepEqual(readBeef('Pissed at Codex: he hit me after our deal', ALL), [{ player: 'Codex', stands: 'beef', why: 'he hit me after our deal' }]); assert.deepEqual(readBeef(['none', null], ALL), []);
});
test('a ledger keeps the opinion, what he pointed to and what the game saw apart', () => {
  const log = [{ n: 1, type: 'talk', line: 1, player: 'Codex', text: 'Craig, you are next', round: 3 }, { n: 2, type: 'log', text: 'Craig lost 7 life', turn: 14, active: 'Codex' }, { n: 3, type: 'log', text: 'Craig drew a card', turn: 14, active: 'Codex' }, { n: 4, type: 'talk', line: 2, player: 'Codex', text: '🤝 Deal, Craig: peace', round: 4 }];
  const heard = [], l = createBeefLedger({ players: ['Craig', 'Codex', 'Brad'], history: () => log, onEntry: e => heard.push(e) });
  assert.deepEqual(l.write('Craig', 'Pissed at Codex: he is a snake', { loose: true }).saved, ['Codex']);
  assert.deepEqual([heard[0].why, heard[0].because], ['he is a snake', []], 'he pointed to nothing, and nothing is put in his mouth');
  assert.deepEqual(heard[0].saw.map(s => s.text), ["on Codex's turn: Craig lost 7 life", 'Codex, round 4: "🤝 Deal, Craig: peace"'], 'the game and the handshake, not the talk or his own draws');
  // He can't write the record himself.
  l.write('Craig', [{ player: 'Brad', stands: 'beef', why: 'vibes', saw: [{ ref: 'L1', text: 'Brad cheated' }] }], { loose: true }); assert.deepEqual(heard[1].saw, []);
  assert.match(l.write('Craig', { player: 'Codex', stands: 'beef', why: 'x', because: 'L99' }).refused[0], /no L99/u, 'an agent is told at once');
  assert.deepEqual(l.write('Craig', { player: 'Codex', stands: 'beef', why: 'hit me', because: 'L99, L2' }, { loose: true }).saved, ['Codex']); assert.equal(heard.at(-1).because.length, 1); assert.match(l.block('Craig'), /kept without the lines that don't hold up\. Codex: there is no L99/u);
  assert.match(l.write('Craig', 'hates Codex and Brad', { loose: true }).refused[0], /name one of/u);
});

test('the page shows both, offers both answers, and only suggests a deal', () => {
  const who = i => ({ name: ['<b>A', 'B'][i], xmage: ['Ann', 'Bob'][i], c: '#fff', face: 'x' }), row = { who: 1, stands: 'beef', why: 'vibes', because: [], saw: [{ ref: 'L2', text: '<img>' }] };
  const html = beefTab({ on: true, open: true, rows: [[row], null], news: [] }, [], who, [{ name: 'B', xmage: 'Bob' }]); assert.match(html, /pointed to nothing[\s\S]*The game saw/u); assert.doesNotMatch(html, /<img>|<b>A/u); assert.match(html, /data-offer="Bob">B</u);
  assert.doesNotMatch(beefTab({ on: true, open: true, rows: [[{ ...row, saw: undefined }], null], news: [] }, [], who), /game saw|pointed to/u, 'older games never kept it');
  const d = { n: 7, a: 0, b: 1, terms: '<img>', state: 'offered', mine: true, until: { round: 4, player: 'Ann' } };
  for (const s of [offerStrip([d], who), dealCards([d], who)]) { assert.match(s, /Ann’s turn, round 4/u); assert.match(s, /data-shake="Ann" data-n="7"[\s\S]*data-nah="Ann"/u); assert.doesNotMatch(s, /<img>|<b>A/u); }
  assert.equal(offerStrip([{ ...d, mine: false }, { ...d, state: 'on' }], who), ''); assert.match(dealAnswers(d, 'Ann'), /Nah/u);
  const offer = [{ name: 'Codex', xmage: 'Codex' }, { name: 'Gemini', xmage: 'Gemini' }], hint = t => dealHint(t, offer)?.name ?? null;
  assert.deepEqual(['codex, truce this turn?', 'nice hit Codex', 'codex and gemini, peace?', 'truce anyone?', "gemini don't attack me"].map(hint), ['Codex', null, null, null, 'Gemini']);
});
