// Environment 98: loop accounting. What a lap costs and gives, a win worked out again at every prompt, drains sent back
// to the planner, and one question before a combo piece goes (Brad's design, 2026-12-26).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { createLoops, loopLines, loopRefusal, pieceWarning, projection, readLoop, weigh } from '../server/magic/loops.mjs';
import { precondition } from '../server/magic/sequences.mjs';
import { playGame } from '../server/magic/play.mjs';

const PAY = 'Pay 1 life, Sacrifice another creature: Create a Treasure token. (It\'s an artifact with "{T}, Sacrifice this token: Add one mana of any color.")';
const creature = (id, name, rules, extra = {}) => ({ id, name, card_types: ['Creature'], power: '1', toughness: '1', tapped: false, rules, ...extra });
const trader = creature('p16', 'Warren Soultrader', [PAY], { power: '3', toughness: '3' });
const crawler = creature('p10', 'Gravecrawler', ["{this} can't block.", 'You may cast this card from your graveyard as long as you control a Zombie.'], { mana_cost: '{B}' });
const apprentice = creature('p12', 'Marionette Apprentice', ['Whenever another creature or artifact you control is put into a graveyard from the battlefield, each opponent loses 1 life.']);
const servo = creature('p20', 'Servo Token', [], { token: true });
const treasure = id => ({ id, name: 'Treasure Token', card_types: ['Artifact'], token: true, tapped: false, rules: ['{T}, Sacrifice {this}: Add one mana of any color.'] });
const CTX = 'T6 Precombat Main/Precombat Main (Steve) YOUR_MAIN';
const at = (battlefield, { life = 15, foe = 14, hand = [], graveyard = [], stack = [], theirs = [], context = CTX, loops, ...rest } = {}) => ({
  action_pending: true, action_type: 'GAME_SELECT', response_type: 'select', message: 'Play spells and abilities', context, stack, obligations: [], loops,
  choices: battlefield.filter(c => c.id === 'p16').map(c => ({ id: c.id, name: c.name, action: 'activate', playable_abilities: ['Pay 1 life, Sacrifice another creature: Create a Trea...'] }))
    .concat(graveyard.filter(c => c.name === 'Gravecrawler').map(c => ({ id: c.id, name: c.name, action: 'cast', mana_cost: '{B}' }))),
  board: [{ name: 'Steve', is_you: true, life, hand, graveyard, battlefield, library_size: 40 }, { name: 'Mage', life: foe, battlefield: theirs, graveyard: [], library_size: 40 }], ...rest });
const fresh = () => createLoops().view;
const sacrifice = (field, choices, opts) => ({ ...at(field, opts), action_type: 'GAME_TARGET', response_type: 'select', message: 'Select another creature (to sacrifice)', can_cancel: true, choices: choices.map(c => ({ id: c.id, name: c.name, target_type: 'permanent' })) });

// One real lap: activate, sacrifice the crawler, the ability resolves, recast it with the Treasure.
function lap(t, state, field = [trader, crawler]) {
  const p = at(field, { life: state.life, foe: state.foe, ...state.extra });
  const events = t.observe(p); p.loops = t.view;
  const refused = loopRefusal(p, { choice: 'p16' });
  t.answered(p, { choice: 'p16' });
  const pick = sacrifice(field, [crawler], { life: --state.life, foe: state.foe, stack: [{ name: 'Warren Soultrader', owner: 'Steve', source_card: 'Warren Soultrader', ability_text: PAY }], ...state.extra });
  t.observe(pick); t.answered(pick, { choice: 'p10' });
  const back = at([...field.filter(c => c.id !== 'p10'), treasure('p90')], { life: state.life, foe: state.foe -= state.hits ?? 0, ...state.extra, graveyard: [crawler, ...(state.extra?.graveyard ?? [])] });
  t.observe(back); t.answered(back, { choice: 'p10' });
  return { events, refused };
}
const settle = (t, state, field = [trader, crawler]) => { const p = at(field, { life: state.life, foe: state.foe, ...state.extra }); t.observe(p); p.loops = t.view; return p; };

test('a winning loop is read from the cards, with its math and its pieces', () => {
  const p = at([trader, crawler, apprentice], { loops: fresh() });
  const loop = readLoop(p);
  assert.deepEqual([loop.hits, loop.loses, loop.pieces.map(c => c.id)], [2, 1, ['p16', 'p12']]);
  assert.deepEqual([projection(p).need, projection(p).afford, projection(p).wins], [7, 14, true]);
  assert.match(loopLines(p).join('\n'), /YOUR WINNING COMBO: .*You lose 1 life, each opponent loses 2\. 7 laps win and you can afford 14\. Now: activate p16 Warren Soultrader and sacrifice p10 Gravecrawler/u);
  assert.match(renderDecision(p, {}), /YOUR WINNING COMBO/u);
});

test('the math is worked out again from the board at every prompt', () => {
  assert.equal(projection(at([trader, crawler, apprentice], { foe: 20 })).need, 10);
  assert.equal(projection(at([trader, crawler, apprentice], { foe: 20, life: 10 })).wins, false, 'nine laps are not ten');
  const cage = { id: 'p80', name: "Grafdigger's Cage", card_types: ['Artifact'], rules: ["Creature cards in graveyards and libraries can't enter the battlefield.", "Players can't cast spells from graveyards or libraries."] };
  assert.equal(projection(at([trader, crawler, apprentice], { theirs: [cage] })).wins, false);
  assert.equal(readLoop(at([crawler, apprentice])), null);
});

test('losing the Apprentice ends the claim at once and calls the planner', () => {
  const t = createLoops();
  assert.equal(t.observe(at([trader, crawler, apprentice]))[0].event, 'win_projected');
  assert.equal(t.takeInterrupt(), null);
  const p = at([trader, crawler]);
  const events = t.observe(p); p.loops = t.view;
  assert.deepEqual(events.map(e => e.event), ['win_ended']);
  assert.match(t.takeInterrupt().text, /Marionette Apprentice is gone/u);
  assert.equal(t.takeInterrupt(), null, 'once');
  assert.doesNotMatch(loopLines(p).join('\n'), /WINNING/u);
  assert.match(loopLines(p).join('\n'), /The winning loop is off/u);
});

test('an opponent gaining life only changes the count', () => {
  const t = createLoops();
  t.observe(at([trader, crawler, apprentice]));
  const events = t.observe(at([trader, crawler, apprentice], { foe: 18 }));
  assert.deepEqual(events.map(e => [e.event, e.laps]), [['win_projected', 9]]);
  assert.equal(t.interrupt, null);
});

test('two laps that only cost life stop the loop, with the numbers', () => {
  const t = createLoops(); const s = { life: 15, foe: 14 };
  assert.equal(lap(t, s).refused, null);
  assert.equal(lap(t, s).refused, null);
  const p = settle(t, s);
  const v = validateReply({ choice: 'p16' }, p);
  assert.equal(v.ok, false);
  assert.match(v.error, /last 2 laps only cost you: you lose 2 life.*spells cast this turn up 2.*nothing you can reach uses that/u);
  assert.equal(t.takeInterrupt().reason, 'loop_draining');
  assert.equal(precondition({ do: 'activate', card: 'Warren Soultrader' }, p).reason, 'draining_loop');
});

test('a storm count is progress only with something in reach that uses it', () => {
  const grapeshot = { id: 'p30', name: 'Grapeshot', card_types: ['Sorcery'], mana_cost: '{1}{R}', rules: ['{this} deals 1 damage to any target.', 'Storm'] };
  const run = extra => { const t = createLoops(); const s = { life: 15, foe: 14, extra }; lap(t, s); lap(t, s); const p = settle(t, s); return { p, r: loopRefusal(p, { choice: 'p16' }) }; };
  assert.equal(run({ hand: [grapeshot] }).r, null);
  assert.ok(run({}).r.error);
  const library = run({ deck_names: ['Grapeshot'] }).r;
  assert.match(library.error, /Grapeshot would, and is still in your library/u);
});

test('experience counters count only when something uses them', () => {
  const user = creature('p40', 'Meren of Clan Nel Toth', ['At the beginning of your end step, choose target creature card in your graveyard. If its mana value is less than or equal to the number of experience counters you have, return it to the battlefield.']);
  const diff = { 'counter:you:experience': 2 };
  assert.equal(weigh(at([user]), diff).gains.length, 1);
  assert.equal(weigh(at([trader]), diff).gains.length, 0);
});

test('triggers still on the stack are not counted against a lap', () => {
  const t = createLoops();
  const wait = n => Array.from({ length: n }, () => ({ name: 'Marionette Apprentice', owner: 'Steve', source_card: 'Marionette Apprentice', ability_text: 'each opponent loses 1 life.' }));
  for (let i = 0; i < 4; i++) {
    const p = at([trader, crawler], { life: 15 - i, stack: wait(i) });
    t.observe(p); p.loops = t.view;
    assert.equal(loopRefusal(p, { choice: 'p16' }), null, `lap ${i}`);
    t.answered(p, { choice: 'p16' });
  }
  const p = at([trader, crawler], { life: 11, foe: 10 });
  t.observe(p);
  assert.equal(Object.values(t.view.verdicts)[0].verdict, 'productive', 'the pings arrived');
});

test('a card whose text is not known leaves the loop unclear, never stopped', () => {
  const t = createLoops(); const s = { life: 15, foe: 14, extra: { hand: [{ id: 'p55', name: 'Zzyzx Unknown Card' }] } };
  lap(t, s); lap(t, s);
  const p = settle(t, s);
  assert.equal(loopRefusal(p, { choice: 'p16' }), null);
  assert.match(loopLines(p).join('\n'), /isn't known/u);
});

test('naming what the laps are for allows more, and they are checked again', () => {
  const t = createLoops(); const s = { life: 15, foe: 14, extra: { hand: [{ id: 'p31', name: 'Village Rites', card_types: ['Instant'], rules: ['As an additional cost to cast this spell, sacrifice a creature.', 'Draw two cards.'] }] } };
  lap(t, s); lap(t, s);
  let p = settle(t, s);
  assert.ok(loopRefusal(p, { choice: 'p16', laps_for: 'value' }).error, 'not a card he can reach');
  const go = loopRefusal(p, { choice: 'p16', laps_for: 'Village Rites' });
  assert.equal(go.purpose.laps_for, 'Village Rites');
  assert.equal(validateReply({ choice: 'p16', laps_for: 'Village Rites' }, p).ok, true);
  t.allow(go.purpose);
  lap(t, s); lap(t, s);
  p = settle(t, s);
  assert.match(loopRefusal(p, { choice: 'p16', laps_for: 'Village Rites' }).error, /You said the laps were for Village Rites, and nothing came of it/u);
});

test('giving up a combo piece is asked once, then it is his call', () => {
  const t = createLoops();
  const field = [trader, crawler, apprentice, servo];
  const p = sacrifice(field, [apprentice, crawler, servo], {});
  t.observe(p); p.loops = t.view;
  assert.equal(pieceWarning(p, { choice: 'p10' }), null, 'the crawler is what the loop eats');
  const v = validateReply({ choice: 'p12' }, p);
  assert.match(v.error, /Giving up p12 Marionette Apprentice ends a loop that wins in 7 laps.*p10 Gravecrawler, p20 Servo Token instead/u);
  t.refused(v);
  assert.equal(validateReply({ choice: 'p12', why: 'It dies to the Bolt anyway.' }, p).ok, true);
  const [e] = t.answered(p, { choice: 'p12' }, { reply: { why: 'It dies to the Bolt anyway.' } });
  assert.deepEqual([e.event, e.why], ['piece_given_up', 'It dies to the Bolt anyway.']);
});

test('no warning when a second copy keeps the win, or when there is no win to protect', () => {
  const two = [trader, crawler, apprentice, { ...apprentice, id: 'p13' }];
  assert.equal(pieceWarning(sacrifice(two, [apprentice], { loops: fresh() }), { choice: 'p12' }), null);
  const combat = who => ({ loops: fresh(), context: `T6 Combat/Declare Attackers (${who})` });
  assert.ok(pieceWarning(sacrifice([trader, crawler, apprentice], [apprentice], combat('Steve')), { choice: 'p12' }), 'his second main phase is still to come');
  assert.equal(pieceWarning(sacrifice([trader, crawler, apprentice], [apprentice], combat('Mage')), { choice: 'p12' }), null);
  assert.equal(pieceWarning(sacrifice([trader, crawler, apprentice], [apprentice], { loops: fresh(), life: 2, foe: 20 }), { choice: 'p12' }), null);
});

test('an activation he backs out of is not a lap, and one that does nothing twice is stopped', () => {
  const tries = answer => {
    const t = createLoops(); let p;
    for (let i = 0; i < 3; i++) {
      p = at([trader, crawler]); t.observe(p); p.loops = t.view;
      if (i === 2) break;
      t.answered(p, { choice: 'p16' });
      if (answer) t.answered(sacrifice([trader, crawler], [crawler]), { choice: answer });
    }
    return loopRefusal(p, { choice: 'p16' });
  };
  assert.equal(tries('no'), null);
  assert.match(tries(null).error, /tried this 2 times and nothing happened/u);
});

test('a new turn starts clean, and without the tracker nothing is shown or refused', () => {
  const t = createLoops(); const s = { life: 15, foe: 14 };
  lap(t, s); lap(t, s); settle(t, s);
  const next = at([trader, crawler], { context: 'T8 Precombat Main/Precombat Main (Steve) YOUR_MAIN' });
  t.observe(next); next.loops = t.view;
  assert.equal(loopRefusal(next, { choice: 'p16' }), null);
  const off = sacrifice([trader, crawler, apprentice], [apprentice], {});
  assert.deepEqual(loopLines(off), []);
  assert.equal(validateReply({ choice: 'p12' }, off).ok, true);
});

// The real play loop: he keeps paying, is stopped after two laps, and the planner hears why.
const play = async loops => {
  const s = { life: 15, yard: false, stack: false, pick: false, done: false, sent: [] };
  const view = () => {
    if (s.done || s.life < 5) return { game_over: true };
    const field = [trader, ...(s.yard ? [] : [crawler]), ...(s.yard && !s.stack ? [treasure('p90')] : [])];
    const opts = { life: s.life, graveyard: s.yard ? [crawler] : [], stack: s.stack || s.pick ? [{ name: 'Warren Soultrader', owner: 'Steve', source_card: 'Warren Soultrader', ability_text: PAY }] : [] };
    return s.pick ? sacrifice([trader, crawler], [crawler, trader], opts) : { ...at(field, opts), ...(s.yard && { choices: s.stack ? [] : [{ id: 'p10', name: 'Gravecrawler', action: 'cast', mana_cost: '{B}' }] }) };
  };
  let begun = false;
  const bridge = { async call(name, args = {}) {
    if (name === 'pass_priority') { if (!begun) begun = true; else if (s.stack) s.stack = false; else s.done = true; return view(); }
    if (name === 'choose_action') {
      const c = String(args.choice ?? ''); s.sent.push(c);
      if (s.pick) { s.pick = false; s.yard = true; s.stack = true; } else if (c === 'p16') { s.life--; s.pick = true; } else if (c === 'p10') s.yard = false; else if (s.stack) s.stack = false; else s.done = true;
      return view();
    }
    if (name === 'get_action_choices') return view();
    if (name === 'get_game_history') return { history: '', event_count: 1, cursor: 1 };
    if (name === 'get_game_log') return { log: '', cursor: 1 };
    return {};
  } };
  const receipts = [], plans = [], noop = () => {};
  await playGame({ bridge, commander: true, loops, record: { decision: noop, observation: noop, receipt: r => receipts.push(r), plan: r => plans.push(r), events: noop, appendLog: noop, finish: noop },
    callModel: async ({ messages, phase }) => {
      if (phase === 'planning' || /"ops"/u.test(messages[0].content)) return { content: '{"ops":[]}' };
      const last = messages.at(-1).content;
      if (/last 2 laps only cost you/u.test(last) && /Pick something else/u.test(last)) return { content: '{"why":"stop","choice":"no"}' };
      return { content: JSON.stringify({ why: 'go', choice: s.pick || s.yard ? 'p10' : 'p16' }) };
    } });
  return { s, receipts: receipts.filter(r => r.type === 'loop'), plans };
};
test('the play loop stops the drain and the planner gets the numbers', async () => {
  const on = await play(true);
  assert.equal(on.s.life, 13);
  assert.ok(on.receipts.some(r => r.event === 'stopped'));
  const plan = on.plans.find(x => x.trigger?.reason === 'loop_draining');
  assert.match(plan.prompt, /LOOP STOPPED[\s\S]*last 2 laps only cost you/u);
  const off = await play(false);
  assert.ok(off.s.life < 13);
  assert.equal(off.receipts.length, 0);
});
