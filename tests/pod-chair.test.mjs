import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chairGrid, landColors, landsMatter } from '../public/js/pod-chair.js';

const pod = (...more) => ['Codex', 'Gemini', 'GPT', 'Brad'].map((name, i) => ({ name, yours: name === 'Brad', out: false, ...more[i] }));

test('a pod nobody plays by hand has no chair, so it keeps its corners', () => {
  assert.equal(chairGrid(pod().map(p => ({ ...p, yours: false }))), null);
});

test('from a chair the others stand across the top and the person has the whole width', () => {
  const g = chairGrid(pod());
  assert.deepEqual(g.seats.map(s => s.area), ['1 / 1', '1 / 2', '1 / 3', '3 / 1 / 4 / -1']);
  assert.ok(g.seats[3].full && g.seats[3].w > 2.9 * g.seats[0].w && g.seats[0].h > g.seats[3].h, 'three boards share the top, so it is the taller row');
  assert.ok(g.seats.slice(0, 3).every(s => !s.full && !s.slim));
  const two = chairGrid(pod().slice(2));
  assert.deepEqual(two.seats.map(s => s.area), ['1 / 1', '3 / 1 / 4 / -1'], 'two players share the width');
});

test('an opened-up opponent gets most of the row, and someone who is out gives room away', () => {
  const g = chairGrid(pod(), { big: 'Gemini' });
  assert.equal(g.open, 1);
  assert.ok(g.seats[1].full && g.seats[0].slim && g.seats[2].slim && g.seats[1].w > 2 * g.seats[0].w);
  const out = chairGrid(pod({}, { out: true }), { big: 'Gemini' });
  assert.equal(out.open, null, 'a player who is out cannot stay opened up');
  assert.ok(out.seats[1].slim && out.seats[0].w > chairGrid(pod()).seats[0].w);
});

test('lands fold into what they make, and come back as cards when one matters', () => {
  const lands = [{ n: 'Forest', x: 3, mana: '{G}' }, { n: 'Overgrown Tomb', mana: '{B}{G}' }, { n: 'Command Tower', lines: ['{T}: Add one mana of any color.'] }, { n: 'Maze of Ith', mana: '' }];
  assert.deepEqual(landColors(lands), { colors: [['B', 1], ['G', 4]], any: 1, other: 1 });
  assert.equal(landsMatter(lands), false);
  assert.equal(landsMatter([...lands, { n: 'Mutavault', mark: { aim: true } }]), true);
});

test('the board page’s own script parses', () => {
  // It is inside the page, so no other test loads it, and a name used twice leaves an empty board (2027-01-01).
  const script = /<script type="module">([\s\S]*?)<\/script>/u.exec(readFileSync(new URL('../public/stream.html', import.meta.url), 'utf8'))[1];
  const dir = mkdtempSync(path.join(tmpdir(), 'stream-page-')), file = path.join(dir, 'page.mjs');
  try {
    writeFileSync(file, script);
    const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
