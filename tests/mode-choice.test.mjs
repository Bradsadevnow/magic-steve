import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDecision } from '../server/magic/decide.mjs';
import { cleanLabel, modeChoice, ownTargetsLine, targetNote } from '../server/magic/mode-choice.mjs';

// Decisions 136-140 of 2026-12-19_23-17-34: Casualties of War's mode loop, and the required target that was only his.
const board = [
  { name: 'Steve', is_you: true, life: 12, battlefield: [
    { id: 'p71', name: 'Food Token', card_types: ['Artifact'], token: true },
    { id: 'p15', name: 'Squirrel Nest', card_types: ['Enchantment'] },
    { id: 'p49', name: 'Forest', card_types: ['Land'] },
  ] },
  { name: 'Mage', life: 40, battlefield: [
    { id: 'p72', name: 'Abomination of Llanowar', card_types: ['Creature'], power: '9', toughness: '9' },
    { id: 'p27', name: 'Forest', card_types: ['Land'] },
  ] },
];
const text = 'Choose one or more —\n• Destroy target artifact.\n• Destroy target creature.\n• Destroy target enchantment.\n• Destroy target land.\n• Destroy target planeswalker.';
const afterCreature = {
  message: 'Choose mode (selected 1 of 5, min 1): Casualties of War',
  action_type: 'GAME_CHOOSE_ABILITY',
  board,
  stack: [{ owner: 'Steve', name: 'Casualties of War' }],
  choices: [
    { index: 0, description: 'Destroy target artifact.' },
    { index: 1, description: '3. Destroy target enchantment.' },
    { index: 2, description: '4. Destroy target land.' },
    { index: 3, description: 'Done' },
    { index: 4, description: 'Cancel' },
  ],
};

test('the mode loop says what is chosen, what Done does, and which modes only hit his own things', () => {
  const m = modeChoice(afterCreature, text);
  assert.deepEqual(m.chosen, ['Destroy target creature.']);
  assert.match(m.lines.join('\n'), /Already chosen: Destroy target creature\./u);
  assert.match(m.lines.join('\n'), /"Done" casts the spell with the modes already chosen/u);
  assert.match(m.lines.join('\n'), /Not offered because nothing can be targeted: Destroy target planeswalker\./u);
  assert.equal(m.labels.get(1), 'Destroy target enchantment. (the only enchantment on the battlefield is yours: p15 Squirrel Nest)');
  assert.equal(m.labels.get(0), 'Destroy target artifact. (the only artifact on the battlefield is yours: p71 Food Token)');
  assert.equal(m.labels.get(2), 'Destroy target land.');
  assert.equal(cleanLabel('4. Destroy target land.'), 'Destroy target land.');
  assert.equal(targetNote('Destroy target creature.', board), null);
});

test('the rendered prompt carries the loop with clean labels', () => {
  const out = renderDecision(afterCreature);
  assert.match(out, /Already chosen: Destroy target creature\./u);
  assert.match(out, /Destroy target enchantment\. \(the only enchantment[^)]*\) -> "1"/u);
  assert.match(out, /Done -> "3"/u);
  assert.doesNotMatch(out, /3\. Destroy/u);
});

test('the first pick asks for the mode he wants most; an unknown card still says how many are chosen', () => {
  const first = modeChoice({ ...afterCreature, message: 'Choose mode (selected 0 of 5, min 1): Casualties of War',
    choices: [0, 1, 2, 3].map(i => ({ index: i, description: text.split('\n')[i + 1].slice(2) })).concat([{ index: 4, description: 'Cancel' }]) }, text);
  assert.match(first.lines.join('\n'), /Pick the mode you want most/u);
  const unknown = modeChoice(afterCreature, '');
  assert.equal(unknown.chosen, null);
  assert.match(unknown.lines.join('\n'), /1 mode is chosen already/u);
  assert.equal(modeChoice({ message: 'Play spells and abilities', choices: [] }, text), null);
});

test('a required target that is only his own says passing cancels the spell', () => {
  const p = { message: 'Select an artifact', action_type: 'GAME_TARGET', required: true, can_cancel: false, board,
    choices: [{ id: 'p71', name: 'Food Token', target_type: 'permanent', controller: 'Steve' }] };
  assert.match(ownTargetsLine(p), /passing cancels the whole spell/u);
  const onStack = { ...p, stack: [{ owner: 'Steve', name: 'Casualties of War' }] };
  assert.match(ownTargetsLine(onStack), /passing cancels your Casualties of War entirely, so none of its modes happen/u);
  assert.match(renderDecision(onStack), /Weigh losing this permanent against losing the spell/u);
  // A record without XMage's flags falls back to the wording.
  assert.equal(ownTargetsLine({ ...p, message: 'Select up to one artifact', required: undefined, can_cancel: undefined }), null);
  assert.equal(ownTargetsLine({ ...p, choices: [{ id: 'p72', name: 'Abomination of Llanowar', controller: 'Mage' }] }), null);
  // Environment 78: XMage's flag decides, and a block is never a spell target though both messages say "Select".
  assert.equal(ownTargetsLine({ ...p, required: false, can_cancel: true }), null);
  const block = { message: 'Select blockers', action_type: 'GAME_SELECT', response_type: 'select', board,
    choices: [{ id: 'p71', name: 'Food Token', choice_type: 'blocker' }] };
  assert.equal(ownTargetsLine(block), null);
});

test('a land that goes back to his hand is not called a loss (2026-12-30_00-07-58 #31)', () => {
  const lands = [{ id: 'p11', name: 'Nykthos, Shrine to Nyx', card_types: ['Land'] }, { id: 'p32', name: 'Simic Growth Chamber', card_types: ['Land'] }];
  const p = { message: 'Select a land you control', action_type: 'GAME_TARGET', required: true, can_cancel: false,
    board: [{ name: 'Steve', is_you: true, life: 20, battlefield: lands }, { name: 'Mage', life: 20, battlefield: [] }],
    choices: lands.map(c => ({ id: c.id, name: c.name, target_type: 'permanent', controller: 'Steve' })),
    stack: [{ owner: 'Steve', name: 'Simic Growth Chamber', source_id: 'p32', ability_text: "When Simic Growth Chamber enters, return a land you control to its owner's hand." }] };
  assert.equal(ownTargetsLine(p), "The one you pick goes back to your hand. It isn't lost: you can play it again on a later turn. Picking p32 Simic Growth Chamber itself undoes playing it.");
  assert.match(ownTargetsLine({ ...p, stack: [{ owner: 'Steve', name: 'Village Rites' }] }), /Weigh losing this permanent/u);
});
