// Environment 80 (Brad, 2026-12-23): the decision prompt trimmed for a small model, from the Jund gauntlet review.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readableHistory } from '../server/magic/table-view.mjs';
import { reachesSideboard } from '../server/magic/play.mjs';
import { systemPrompt, assembleDecisionSystemPrompt, parseReply } from '../server/magic/decide.mjs';

test('opening hands and mulligans are not turn-1 draws in the history; real pre-turn events stay', () => {
  const text = ['Turn 1:', '    - Mage drew a card', '    - Steve drew Thoughtseize', '    - Steve drew Ragavan, Nimble Pilferer',
    'Turn 1:', '    - Steve drew Six', '    - Mage drew a card',
    'Turn 1:', '    - Mage drew a card', '  Precombat Main:', "    - Mage played Urza's Saga",
    'Turn 1 (Mage):', '  Precombat Main:', '    - Mage cast Mox Opal',
    'Turn 2 (Steve):', '  Draw:', '    - Steve drew Forest'].join('\n');
  const out = readableHistory(text, { you: 'Steve' });
  assert.doesNotMatch(out, /Thoughtseize|Ragavan|Six|Mage drew a card/u);
  assert.equal(out.split('\n').filter(l => l === 'Turn 1:').length, 1, 'only the block with a real event keeps its header');
  assert.match(out, /Turn 1:\n {2}Precombat Main:\n {4}- Mage played Urza's Saga/u);
  assert.match(out, /Turn 2 \(Steve\):\n {2}Draw:\n {4}- Steve \(you\) drew Forest|Turn 2 \(Steve\):\n {2}Draw:\n {4}- Steve drew Forest/u, 'a draw in a turn stays');
});

test('a decision lists the sideboard only when a card in view reaches outside the game', () => {
  const p = cards => ({ board: [{ is_you: true, hand: cards, battlefield: [] }, { battlefield: [] }] });
  assert.equal(reachesSideboard(p([{ name: 'Thoughtseize', rules: ['Target player reveals their hand.'] }])), false);
  assert.equal(reachesSideboard(p([{ name: 'Karn, the Great Creator', rules: ['-2: You may reveal an artifact card you own from outside the game or choose a face-up artifact card you own in exile.'] }])), true);
  assert.equal(reachesSideboard(p([{ name: 'Burning Wish', rules: ['You may reveal a sorcery card you own from outside the game and put it into your hand.'] }])), true);
});

test('the reply writes its reason before its choice, and both orders still parse', () => {
  for (const system of [systemPrompt('knowledge', { commander: true }), assembleDecisionSystemPrompt({ action_type: 'GAME_SELECT', message: 'Play spells' }, { commander: true }).system]) {
    const at = system.indexOf('{"why"');
    assert.ok(at >= 0 && at < system.indexOf('"choice": "<an id'), 'why comes first in the format');
    assert.doesNotMatch(system, /one short sentence/u);
  }
  assert.equal(parseReply('{"why": "Blood Crypt makes R, so Ragavan is payable.", "choice": "p25"}').reply.choice, 'p25');
  assert.equal(parseReply('{"choice": "no", "why": "Nothing to do."}').reply.choice, 'no');
});
