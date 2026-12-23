// The bridge's loop guard (2026-12-19): compiles the guard and fingerprint from the mage-bench fork's magic-steve branch
// ($MAGIC_LAUNCHERS/mage-bench; they were scripts/bridge-src until 2026-12-23) with the JDK and runs
// tests/bridge/BridgeLoopGuardTest.java, including the Eldrazi busy turns of game 2026-12-19_23-42-03 as a trace.
// Skips when no JDK is found (JAVA_HOME, PATH, or the Adoptium JDK the XMage launchers use).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = path.join(process.env.MAGIC_LAUNCHERS || 'C:/Users/bradl/dev', 'mage-bench', 'Mage.Client.Bridge', 'src', 'main', 'java', 'mage', 'client', 'bridge', 'processor');

function jdkTool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, 'bin', exe),
    'C:/Program Files/Eclipse Adoptium/jdk-21.0.13.10002-hotspot/bin/' + exe,
    name,
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-version'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

/** The fixture as tab-separated lines; \u0001 separates list items and \u0002 fields inside an item. */
export function traceLines(fixture) {
  const clean = value => String(value ?? '').replace(/[\t\n\r\u0001\u0002]/gu, ' ');
  return fixture.prompts.map(p => [
    p.seq, p.turn, clean(p.step), clean(p.active), clean(p.method), clean(p.message),
    p.choices.map(clean).join(','),
    p.stack.map(clean).join('\u0001'),
    p.players.map(pl => [clean(pl.name), pl.life ?? 0, clean(pl.pool), pl.hand, pl.library, pl.graveyard].join('\u0002')).join('\u0001'),
    p.permanents.map(pm => [clean(pm.id), pm.tapped ? 1 : 0, pm.counters.map(clean).join(',')].join('\u0002')).join('\u0001'),
  ].join('\t')).join('\n');
}

const javac = jdkTool('javac');
const java = jdkTool('java');

test('the bridge loop guard passes its regression suite', { skip: (!(javac && java) && 'no JDK found') || (!fs.existsSync(SOURCES) && 'no mage-bench checkout') }, () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-guard-'));
  try {
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'eldrazi-busy-turns.json'), 'utf8'));
    const trace = path.join(work, 'eldrazi.tsv');
    fs.writeFileSync(trace, traceLines(fixture), 'utf8');
    const classes = path.join(work, 'classes');
    const compiled = spawnSync(javac, ['-encoding', 'UTF-8', '-d', classes,
      path.join(SOURCES, 'BridgeLoopGuard.java'), path.join(SOURCES, 'BridgeLoopFingerprint.java'),
      path.join(ROOT, 'tests', 'bridge', 'BridgeLoopGuardTest.java')], { encoding: 'utf8' });
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
    const ran = spawnSync(java, ['-cp', classes, 'BridgeLoopGuardTest', trace], { encoding: 'utf8' });
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /ALL PASS/u);
    assert.match(ran.stdout, /PASS the Eldrazi busy turns/u);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
