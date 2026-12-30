import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrew, fingerprint, readBrew } from '../tools/check-brew.mjs';
import { loadCatalog } from '../server/magic/catalog.mjs';

const catalog = loadCatalog();
const list = '# note\n4 Lightning Bolt\n56 Mountain\nSideboard\n15 Island';
test('a brew is 60 and 15 legal cards, and its fingerprint is about the cards alone', { skip: !catalog && 'no card catalog here' }, () => {
  const brew = readBrew(list, catalog);
  assert.deepEqual(checkBrew(brew, 'x', catalog), []);
  assert.equal(fingerprint(brew), fingerprint(readBrew('56x Mountain\n4 lightning bolt\n\nsideboard:\n15 Island', catalog)));
  assert.notEqual(fingerprint(brew), fingerprint(readBrew(list.replace('56 Mountain', '56 Swamp'), catalog)));
  assert.match(checkBrew(readBrew('4 Lightning Bolt', catalog), 'x', catalog).join(), /4 main, not 60.*0 sideboard, not 15/u);
  assert.ok(checkBrew(readBrew(list.replace('4 Lightning Bolt', '4 Black Lotus'), catalog), 'x', catalog).length);
});
