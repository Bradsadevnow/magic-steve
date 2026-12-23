// Slaughter the Strong (Brad, 2026-12-23): five casts, five lost boards. XMage asks for one creature at a time, un-picks
// one picked twice, then asks "Creature selection" with yes = End the selection, no = Continue (SlaughterTheStrong.java).
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepPowerLines, renderDecision, validateReply } from '../server/magic/decide.mjs';

const mine = [
  { id: 'p86', name: 'Bird Token', power: '1', toughness: '1' }, { id: 'p87', name: 'Bird Token', power: '1', toughness: '1' },
  { id: 'p53', name: 'Indomitable Ancients', power: '2', toughness: '10' }, { id: 'p26', name: 'Overgrown Battlement', power: '0', toughness: '4' },
  { id: 'p40', name: 'Wall of Omens', power: '0', toughness: '4' }, { id: 'p28', name: 'Wingmantle Chaplain', power: '0', toughness: '3' },
];
const pick = (selected = 0) => ({
  action_pending: true, action_type: 'GAME_TARGET', response_type: 'index', required: false, can_cancel: true,
  message: `Select up to one any number of creatures you control with total power 4 or less (already selected total power ${selected})`,
  respond_with: 'choice=pN, or choice=no to cancel', context: 'T7 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
  board: [{ is_you: true, name: 'Steve', life: 36, battlefield: mine }, { name: 'Teval', life: 31, battlefield: [] }],
  choices: mine.map((c, index) => ({ ...c, index, target_type: 'permanent' })),
});

test('the keep-pick states the totals, asks for the whole list, and drops "no to cancel"', () => {
  const text = keepPowerLines(pick()).join('\n');
  assert.match(text, /Together: total power 4, within 4: you can keep all 6\./u);
  assert.match(text, /Nothing is kept yet: "no" now sacrifices all 6 of your creatures\./u);
  assert.match(text, /\{"keep": \["pA", "pB"\]/u);
  const later = keepPowerLines(pick(2), { picked: ['p53'] }).join('\n');
  assert.match(later, /Kept so far: p53 \(total power 2\)\. Picking one of them again un-picks it\./u);
  const rendered = renderDecision(pick());
  assert.match(rendered, /Answer format: \{"keep": \[ids to keep\]/u);
  assert.doesNotMatch(rendered, /choice=no to cancel/u);
});

test('a keep list is checked against the choices and the power limit, and its first id goes now', () => {
  const all = validateReply({ keep: ['p86', 'p87', 'p53', 'p26', 'p40', 'p28'], why: 'all fit' }, pick());
  assert.equal(all.ok, true);
  assert.deepEqual(all.args, { choice: 'p86' });
  assert.equal(all.keep.length, 6);
  assert.match(validateReply({ keep: ['p53', 'p99'] }, pick()).error, /p99, which is not among your creatures/u);
  const over = { ...pick(), choices: [...pick().choices, { id: 'p9', name: 'Ogre', power: '3', toughness: '3', index: 6 }] };
  assert.match(validateReply({ keep: ['p53', 'p9'] }, over).error, /total power 5, over 4/u);
  assert.equal(validateReply({ keep: [] }, pick()).ok, true, 'an empty list keeps none');
});

test('a yes/no question shows XMage\'s own buttons and detail when the bridge sends them', () => {
  const ask = { action_pending: true, action_type: 'GAME_ASK', response_type: 'boolean', message: 'Creature selection',
    yes_label: 'End the selection', no_label: 'Continue the selection', detail: 'Selected: Wall of Omens',
    context: 'T7 Precombat Main/Precombat Main (Steve) YOUR_MAIN', board: [{ is_you: true, name: 'Steve', life: 36, battlefield: mine }], choices: [] };
  assert.match(renderDecision(ask), /"yes" = End the selection\. "no" = Continue the selection\. \(Selected: Wall of Omens\)/u);
  const bare = { ...ask, yes_label: undefined, no_label: undefined, detail: undefined };
  assert.match(renderDecision(bare), /"yes" = Creature selection\. "no" = don't\./u, 'older bridges still render');
});
