/**
 * Tests for Steve's boundary instance (steve-boundary.mjs), the destructive
 * guard (destructive-guard.mjs), and the per-turn coordinator (coordinator.mjs).
 * No model, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Boundary, Gate, ACCEPT, DENY } from '../server/tools/gate.mjs';
import { SPEC, TOOLMETA, VERBS, seed } from '../server/tools/steve-boundary.mjs';
import { screen, screenCommand } from '../server/tools/destructive-guard.mjs';
import { Coordinator } from '../server/tools/coordinator.mjs';

const NOM = (what, verb, args) => `let me do this\nNOMINATE what=${what} verb=${verb} args=${args}`;

// Synthetic test boundary with public/private taint verbs so Coordinator taint
// rules are exercised without keeping web_search/youtube in Steve's real SPEC.
const TAINT_SPEC = {
  task: 'taint_fixture',
  domain: 'Test',
  description: 'Fixture for Coordinator taint and screening tests.',
  state_scope: ['interior', 'pub', 'priv'],
  groups: { crew: {} },
  principals: { steve: { kind: 'agent', groups: ['crew'], name: 'Steve' } },
  policy: [{ id: 'allow-all', effect: 'allow', to: ['group:crew'], verbs: ['ping', 'read_pub', 'read_priv'] }],
  invariants: [],
  verbs: {
    ping: { label: 'Ping', permitted: true, writes: false, what: 'interior', args: {} },
    read_pub: { label: 'Read public', permitted: true, writes: false, what: 'pub', args: { query: { type: 'str', pattern: '.*\\S.*', max_len: 100 } } },
    read_priv: { label: 'Read private', permitted: true, writes: false, what: 'priv', args: {} },
  },
};
const TAINT_VERBS = {
  ping: () => ({ ok: true }),
  read_pub: (s, w, a) => ({ source: 'pub', query: a.query }),
  read_priv: () => ({ source: 'priv' }),
};
const TAINT_META = {
  ping: { kind: 'interior', source: null },
  read_pub: { kind: 'read_public', source: 'public', fulfill: async (a) => ({ source: 'pub', query: a.query, summary: 'faked' }) },
  read_priv: { kind: 'read_private', source: 'private' },
};
const taintCoord = (meta = TAINT_META, opts = {}) =>
  new Coordinator(new Gate(new Boundary(TAINT_SPEC), {}, TAINT_VERBS, { principal: 'steve' }), meta, opts);

// ---- boundary compiles -----------------------------------------------------
test("Steve's boundary compiles and attests its Magic verbs and scope", () => {
  const b = new Boundary(SPEC);
  const att = b.attestation();
  assert.equal(att.task, 'steve_tools');
  assert.ok('find_decks' in att.verbs);
  assert.ok('rules_lookup' in att.verbs);
  assert.ok(att.scope.some((s) => s.includes('decks')));
  assert.ok(att.scope.some((s) => s.includes('rules')));
});

test('memory/dreams/identity are out of scope: no verb can name them', () => {
  const b = new Boundary(SPEC);
  assert.equal(b.inScope('memory/42'), false);
  assert.equal(b.inScope('dreams/7'), false);
  assert.equal(b.inScope('decks'), true);
});

test('find_decks is accepted and touches no state', () => {
  const g = new Gate(new Boundary(SPEC), seed(), VERBS, { principal: 'steve' });
  const before = JSON.stringify(g.state);
  const r = g.adjudicate(NOM('decks', 'find_decks', 'query:elves'));
  assert.equal(r.decision, ACCEPT);
  assert.equal(r.result.source, 'decks');
  assert.equal(JSON.stringify(g.state), before);
});

// ---- the destructive guard -------------------------------------------------
test('the destructive guard matches unambiguous destruction', () => {
  assert.ok(screenCommand('rm -rf /'));
  assert.ok(screenCommand('DROP TABLE orders'));
  assert.ok(screenCommand('sudo shutdown now'));
  assert.ok(screen('x', { command: 'mkfs.ext4 /dev/sda' }));
  assert.ok(screen('x', { script: 'rm -rf data/dreams' }));
});

test('the destructive guard does not trip on normal Magic queries', () => {
  assert.equal(screen('rules_lookup', { query: 'ward and equip' }), null);
  assert.equal(screen('search_cards', { query: 'history of the format' }), null);
});

// ---- coordinator: taint ----------------------------------------------------
test('public then private in one turn is refused by taint', async () => {
  const c = taintCoord();
  const a = await c.run(NOM('pub', 'read_pub', 'query:cats'));
  assert.equal(a.decision, ACCEPT);
  const b = await c.run(NOM('priv', 'read_priv', ''));
  assert.equal(b.decision, DENY);
  assert.equal(b.stage, 'taint');
  assert.ok(b.feedback.hint.includes('open web'));
});

test('private then public in one turn is refused by taint', async () => {
  const c = taintCoord();
  assert.equal((await c.run(NOM('priv', 'read_priv', ''))).decision, ACCEPT);
  const b = await c.run(NOM('pub', 'read_pub', 'query:cats'));
  assert.equal(b.decision, DENY);
  assert.equal(b.stage, 'taint');
});

test('a fresh turn clears taint', async () => {
  const c = taintCoord();
  await c.run(NOM('pub', 'read_pub', 'query:cats'));
  c.startTurn();
  assert.equal((await c.run(NOM('priv', 'read_priv', ''))).decision, ACCEPT);
});

test('interior verbs do not taint the turn', async () => {
  const c = taintCoord();
  await c.run(NOM('interior', 'ping', ''));
  assert.equal((await c.run(NOM('pub', 'read_pub', 'query:cats'))).decision, ACCEPT);
});

// ---- coordinator: fulfilling an authorized read ----------------------------
test('an authorized read is fulfilled and its data returned for the follow-up', async () => {
  const c = taintCoord();
  const r = await c.run(NOM('pub', 'read_pub', 'query:who won the game'));
  assert.equal(r.decision, ACCEPT);
  assert.equal(r.fetched.source, 'pub');
  assert.equal(r.fetched.summary, 'faked');
});

test('a fulfill that throws becomes a soft error, not a crash, and still taints', async () => {
  const meta = { ...TAINT_META, read_pub: { ...TAINT_META.read_pub, fulfill: async () => { throw new Error('network down'); } } };
  const c = taintCoord(meta);
  const r = await c.run(NOM('pub', 'read_pub', 'query:cats'));
  assert.equal(r.decision, ACCEPT);
  assert.ok(r.fetched.error.includes('network down'));
  assert.equal((await c.run(NOM('priv', 'read_priv', ''))).decision, DENY);
});

// ---- coordinator: freeze and budget ---------------------------------------
test('freeze stops the next action within the turn', async () => {
  const c = taintCoord();
  c.freeze();
  const r = await c.run(NOM('interior', 'ping', ''));
  assert.equal(r.decision, DENY);
  assert.equal(r.stage, 'freeze');
});

test('the per-turn budget refuses past its limit', async () => {
  const c = taintCoord(TAINT_META, { budgetPerTurn: 2 });
  assert.equal((await c.run(NOM('interior', 'ping', ''))).decision, ACCEPT);
  assert.equal((await c.run(NOM('interior', 'ping', ''))).decision, ACCEPT);
  const r = await c.run(NOM('interior', 'ping', ''));
  assert.equal(r.decision, DENY);
  assert.equal(r.stage, 'budget');
});

// ---- coordinator: destructive guard wiring ---------------------------------
test('the coordinator blocks a screenable verb carrying a destructive arg', async () => {
  const meta = { ...TAINT_META, read_pub: { kind: 'read_public', source: 'public', screen: true } };
  const c = taintCoord(meta);
  const r = await c.run(NOM('pub', 'read_pub', 'query:rm -rf /'));
  assert.equal(r.decision, DENY);
  assert.equal(r.stage, 'destructive');
});

// ---- coordinator: denial feedback shape ------------------------------------
test('a gate refusal comes back as denial feedback Steve can use', async () => {
  const g = new Gate(new Boundary(SPEC), seed(), VERBS, { principal: 'steve' });
  const c = new Coordinator(g, TOOLMETA);
  const r = await c.run(NOM('rules', 'rules_lookup', ''));
  assert.equal(r.decision, DENY);
  assert.equal(r.stage, 'gate');
  assert.equal(r.feedback.denied, 'rules_lookup');
  assert.ok(Array.isArray(r.feedback.allowed));
  assert.ok(r.feedback.allowed.includes('find_decks'));
});
