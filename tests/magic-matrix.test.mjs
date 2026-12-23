import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { playGame } from '../server/magic/play.mjs';

function makeTempMemory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steve-matrix-'));
  fs.cpSync(path.resolve('server'), path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  let onCleanup = null;
  t.after(() => {
    try { onCleanup?.(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return {
    load: (rel) => import(pathToFileURL(path.join(root, 'server', rel)).href),
    setCleanup: (fn) => { onCleanup = fn; },
  };
}

function makeRecord(rows) {
  return {
    observation: row => rows.observations.push(row),
    decision: row => rows.decisions.push(row),
    plan: row => rows.plans.push(row),
    receipt() {},
    events() {},
    appendLog() {},
  };
}

const elvenBoard = [
  {
    is_you: true,
    name: 'Steve',
    life: 40,
    hand: [{ id: 'p2', name: 'Elvish Mystic', mana_cost: '{G}', power: 1, toughness: 1 }],
    battlefield: [
      { id: 'p5', name: 'Elvish Archdruid', power: 2, toughness: 2, tapped: false },
      { id: 'p6', name: 'Forest', is_land: true, tapped: false },
    ],
    mana_pool: { G: 1 },
  },
  {
    name: 'Mage',
    life: 40,
    hand_size: 4,
    battlefield: [{ id: 'p1', name: 'Grizzly Bears', power: 2, toughness: 2, tapped: false }],
  },
];

const SCENARIOS = [
  {
    name: 'mulligan',
    prompt: {
      action_pending: true, game_seq: 1, action_type: 'GAME_MULLIGAN', context: 'T1 Mulligan',
      response_type: 'boolean', message: 'Mulligan down to 6 cards?', board: elvenBoard,
      choices: [{ id: 'yes', name: 'Yes' }, { id: 'no', name: 'No' }],
    },
    reply: '{"choice":"no","why":"Keep Elvish Archdruid and Forest."}',
    expectedModules: ['core', 'commander', 'mulligan'],
    forbiddenModules: ['declare_blockers', 'declare_attackers', 'mana'],
    // Environment 77: the keep-or-mulligan question recalls nothing, so there is no situated filter to see.
    expectRecallSkipped: 'mulligan_question',
  },
  {
    name: 'priority',
    prompt: {
      action_pending: true, game_seq: 2, action_type: 'GAME_SELECT', context: 'T1 Main',
      response_type: 'select', message: 'Play spells and abilities', board: elvenBoard,
      choices: [{ id: 'p2', name: 'Elvish Mystic', action: 'cast', mana_cost: '{G}' }],
    },
    reply: '{"choice":"p2","why":"Deploy Elvish Mystic for ramp."}',
    expectedModules: ['core', 'commander', 'priority'],
    forbiddenModules: ['mulligan', 'declare_blockers'],
    expectFilteredReason: 'mulligan_only',
  },
  {
    name: 'mana',
    prompt: {
      action_pending: true, game_seq: 3, action_type: 'GAME_PLAY_MANA', context: 'T1 Main',
      response_type: 'select', message: 'Pay {G}', board: elvenBoard,
      choices: [{ index: 0, description: 'Forest: Add {G}' }],
    },
    reply: '{"choice":"0","why":"Tap Forest for green mana."}',
    expectedModules: ['core', 'commander', 'mana'],
    forbiddenModules: ['mulligan', 'declare_blockers'],
  },
  {
    name: 'declare_attackers',
    prompt: {
      action_pending: true, game_seq: 4, action_type: 'GAME_DECLARE_ATTACKERS', context: 'T2 Combat',
      response_type: 'select', message: 'Select attackers', board: elvenBoard,
      choices: [{ id: 'p5', name: 'Elvish Archdruid', choice_type: 'attacker', power: 2, toughness: 2 }],
    },
    reply: '{"attackers":"p5","why":"Attack with Elvish Archdruid."}',
    expectedModules: ['core', 'commander', 'declare_attackers'],
    forbiddenModules: ['mulligan', 'declare_blockers'],
  },
  {
    name: 'declare_blockers_with_target',
    prompt: {
      action_pending: true, game_seq: 5, action_type: 'GAME_DECLARE_BLOCKERS', context: 'T2 Combat',
      response_type: 'select', message: 'Select blockers', board: elvenBoard,
      incoming_attackers: [{ id: 'p1', name: 'Grizzly Bears', power: 2, toughness: 2 }],
      choices: [{ id: 'p5', name: 'Elvish Archdruid', choice_type: 'blocker', target_type: 'permanent', power: 2, toughness: 2 }],
    },
    reply: '{"blockers":"no","why":"Preserve Elvish Archdruid engine."}',
    expectedModules: ['core', 'commander', 'declare_blockers', 'target'],
    forbiddenModules: ['mulligan', 'declare_attackers'],
    expectFilteredReason: 'mulligan_only',
  },
  {
    name: 'target',
    prompt: {
      action_pending: true, game_seq: 6, action_type: 'GAME_TARGET', context: 'T3 Main',
      response_type: 'select', message: 'Select target creature', board: elvenBoard,
      stack: [{ name: 'Elvish Charm', owner: 'Steve' }],
      choices: [{ id: 'p1', name: 'Grizzly Bears', target_type: 'permanent', power: 2, toughness: 2 }],
    },
    reply: '{"choice":"p1","why":"Target opponent creature."}',
    expectedModules: ['core', 'commander', 'target'],
    forbiddenModules: ['mulligan', 'declare_blockers'],
  },
  {
    name: 'boolean',
    prompt: {
      action_pending: true, game_seq: 7, action_type: 'GAME_ASK', context: 'T3 Main',
      response_type: 'boolean', message: 'Draw a card?', board: elvenBoard,
    },
    reply: '{"choice":"yes","why":"Always take card draw."}',
    expectedModules: ['core', 'commander', 'boolean'],
    forbiddenModules: ['mulligan', 'priority'],
  },
  {
    name: 'amount',
    prompt: {
      action_pending: true, game_seq: 8, action_type: 'GAME_GET_AMOUNT', context: 'T4 Main',
      response_type: 'amount', min: 1, max: 3, message: 'Choose X', board: elvenBoard,
    },
    reply: '{"amount":2,"why":"Spend 2 mana for X."}',
    expectedModules: ['core', 'commander', 'amount'],
    forbiddenModules: ['mulligan', 'multi_amount'],
  },
  {
    name: 'multi_amount',
    prompt: {
      action_pending: true, game_seq: 9, action_type: 'GAME_GET_MULTI_AMOUNT', context: 'T4 Combat',
      response_type: 'multi_amount', total_min: 2, total_max: 2, message: 'Assign combat damage', board: elvenBoard,
      items: [{ description: 'Grizzly Bears', min: 0, max: 2 }, { description: 'Mage', min: 0, max: 2 }],
    },
    reply: '{"amounts":[2,0],"why":"Kill Grizzly Bears."}',
    expectedModules: ['core', 'commander', 'multi_amount'],
    forbiddenModules: ['mulligan', 'amount'],
  },
  {
    name: 'unknown_fallback',
    prompt: {
      action_pending: true, game_seq: 10, action_type: 'GAME_UNKNOWN_PROMPT', context: 'T5 Special',
      response_type: 'custom_unknown', message: 'Special prompt', board: elvenBoard,
      choices: [{ id: 'p5', name: 'Elvish Archdruid' }],
    },
    reply: '{"choice":"p5","why":"Fallback handles unknown prompt safely."}',
    expectMonolithicFallback: true,
  },
];

test('situational matrix exercises all decision types, modular composition, safe fallback, and A/B experimental controls', async (t) => {
  const { load, setCleanup } = makeTempMemory(t);
  const { initMemoryStore, closeMemoryStore, admitFact } = await load('memory.mjs');
  const { searchMemories } = await load('memory-recall.mjs');
  initMemoryStore();
  setCleanup(() => closeMemoryStore());

  admitFact({
    key: 'mulligan_elf_keep',
    category: 'mulligan',
    fact: 'Keep hands with Elvish Archdruid and Forest.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Elvish Archdruid', 'Forest'],
    provenance: 'operator',
    evidenceStatus: 'untested_instruction',
    confidence: 0.45,
  });
  admitFact({
    key: 'tactics_preserve_archdruid',
    category: 'tactics',
    fact: 'Protect Elvish Archdruid in combat; avoid chump-blocking with it.',
    deckId: 'deck-elves',
    deckVersion: 1,
    cardNames: ['Elvish Archdruid'],
    provenance: 'authoritative',
    evidenceStatus: 'verified',
    confidence: 0.9,
  });

  async function runMatrix({ promptMode, algorithm, reportUsage }) {
    let idx = 0;
    const rows = { observations: [], decisions: [], plans: [] };
    const bridge = {
      readObservation: async () => ({
        available: true,
        snapshot_id: idx + 1,
        game_seq: idx + 1,
        turn: 1,
        players: elvenBoard,
      }),
      async call(name) {
        if (name === 'pass_priority') return SCENARIOS[0].prompt;
        if (name === 'choose_action') {
          idx += 1;
          return idx < SCENARIOS.length ? SCENARIOS[idx].prompt : { game_over: true };
        }
        return {};
      },
    };
    await playGame({
      bridge,
      mode: 'knowledge',
      commander: true,
      promptMode,
      record: makeRecord(rows),
      recall: async (text, extra = {}) => searchMemories(text, null, null, null, {
        ...extra,
        deckId: 'deck-elves',
        memoryBranch: 'main',
        recallConfig: { algorithm },
      }),
      callModel: async ({ messages }) => {
        if (messages[0].content.includes('set goals')) return { content: '{"ops":[]}' };
        const scenario = SCENARIOS[idx];
        return {
          content: scenario.reply,
          ...(reportUsage ? { usage: { prompt_tokens: 123, completion_tokens: 18 } } : {}),
        };
      },
    });
    return rows;
  }

  const modularRun = await runMatrix({ promptMode: 'modular', algorithm: 'situated', reportUsage: true });
  const controlRun = await runMatrix({ promptMode: 'monolithic', algorithm: 'semantic', reportUsage: false });

  assert.equal(modularRun.decisions.length, SCENARIOS.length);
  assert.equal(controlRun.decisions.length, SCENARIOS.length);

  for (let i = 0; i < SCENARIOS.length; i++) {
    const s = SCENARIOS[i];
    const modRow = modularRun.decisions[i];
    const ctlRow = controlRun.decisions[i];

    assert.equal(modRow.prompt_meta.prompt_library_version, 1);
    assert.equal(modRow.prompt_meta.measured_prompt_tokens, 123);
    assert.equal(ctlRow.prompt_meta.measured_prompt_tokens, null, 'never conflates estimates with measured usage');
    assert.equal(ctlRow.prompt_meta.prompt_mode, 'monolithic');

    if (s.expectMonolithicFallback) {
      assert.equal(modRow.prompt_meta.fallback_to_monolithic, true, `${s.name} falls back safely`);
      assert.match(modRow.prompt_meta.fallback_reason, /unrecognized decision type/);
    } else {
      assert.equal(modRow.prompt_meta.fallback_to_monolithic, false, `${s.name} routed cleanly`);
      for (const m of s.expectedModules) {
        assert.ok(modRow.prompt_meta.selected_modules.includes(m), `${s.name} includes ${m}`);
        assert.ok(modRow.prompt_meta.estimated_module_tokens[m] > 0);
      }
      for (const m of s.forbiddenModules) {
        assert.ok(!modRow.prompt_meta.selected_modules.includes(m), `${s.name} excludes ${m}`);
      }
      assert.ok(modRow.prompt_meta.estimated_system_tokens < ctlRow.prompt_meta.estimated_system_tokens,
        `${s.name} modular system prompt is smaller than monolithic`);
    }

    if (s.expectRecallSkipped) {
      assert.equal(modRow.recall_skipped, s.expectRecallSkipped, `${s.name} recalls no lessons`);
      assert.equal(modRow.recall, undefined, `${s.name} ran no recall`);
    }
    if (s.expectFilteredReason) {
      assert.ok(modRow.recall?.filtered_out?.some(f => f.reason === s.expectFilteredReason),
        `${s.name} situated recall filtered ${s.expectFilteredReason}`);
      assert.equal(ctlRow.recall?.filtered_out ?? undefined, undefined,
        `${s.name} semantic control applies no situated filter`);
    }
  }
});

test('spatial board preserves independent tapped + summoning sick states and shared planner/executor investigation respects cache, budget, and epistemic boundaries', async () => {
  const { renderDecision } = await import('../server/magic/decide.mjs');
  const { searchVisibleHistory } = await import('../server/magic/investigate.mjs');

  const boardWithBothFlags = [
    {
      is_you: true,
      name: 'Steve',
      life: 38,
      hand: [],
      battlefield: [
        { id: 'p12', name: 'Arcane Signet', tapped: false, rules: ['{T}: Add one mana of any color.'] },
        { id: 'p112', name: 'Timberwatch Elf', power: 1, toughness: 2, tapped: true, summoning_sick: true },
        { id: 'p50', name: 'Forest', is_land: true, tapped: false },
      ],
    },
    {
      name: 'Mage',
      life: 18,
      hand_size: 2,
      command_zone: [{ name: 'Lathril, Blade of the Elves' }],
      battlefield: [
        { id: 'p3', name: 'Lathril, Blade of the Elves', power: 3, toughness: 4, tapped: false, summoning_sick: true },
      ],
    },
  ];

  const rendered = renderDecision({
    action_pending: true,
    action_type: 'GAME_SELECT',
    context: 'T5 Main',
    response_type: 'select',
    message: 'Play spells and abilities',
    board: boardWithBothFlags,
    choices: [{ id: 'p12', name: 'Arcane Signet', action: 'activate' }],
  });
  // Environment 65: his own side first, each side under a divider.
  assert.ok(rendered.indexOf('══ YOUR SIDE: Steve (you) ══ life 38') < rendered.indexOf('══ OPPONENT: Mage ══ life 18'), 'Steve ordered above the opponent');
  assert.match(rendered, /Commander:\n  Lathril, Blade of the Elves/);
  assert.match(rendered, /\[TAPPED, SUMMONING SICK: can't attack or use \{T\} abilities this turn\] p112 Timberwatch Elf \{2\}\{G\} \(MV 3\) 1\/2/);
  assert.match(rendered, /\(Mage\) \[UNTAPPED, SUMMONING SICK: can still block\] p3 Lathril, Blade of the Elves \{2\}\{B\}\{G\} \(MV 4\) 3\/4/);
  assert.match(rendered, /Nonland mana sources \(1\):\n\s+\[UNTAPPED\] p12 Arcane Signet/);

  const safeHistory = searchVisibleHistory('Turn 1: Steve cast Forest\nPrivate hand: Mage holds Murder', 'Murder Forest');
  assert.doesNotMatch(safeHistory.injected_text, /Private hand/);
  assert.match(safeHistory.injected_text, /Steve cast Forest/);

  const rows = { observations: [], decisions: [], plans: [] };
  let turnPhase = 0;
  const bridge = {
    async call(name) {
      if (name === 'pass_priority') return SCENARIOS[1].prompt;
      if (name === 'choose_action') {
        turnPhase += 1;
        return { game_over: true };
      }
      if (name === 'get_game_history') return { history: 'Turn 1 (Steve):\n  - Steve cast Elvish Mystic\n', cursor: 1, event_count: 1 };
      return {};
    },
  };

  let callCount = 0;
  await playGame({
    bridge,
    mode: 'knowledge',
    commander: true,
    retrievalMode: 'active',
    recall: async () => ({ memories: [] }),
    record: makeRecord(rows),
    investigateHandlers: {
      searchOracle: async (q) => ({
        ok: true,
        results: [{ name: q }],
        source_ids: [`oracle:${q}`],
        rankings: [{ id: q, rank: 1 }],
        injected_text: `${q}: Destroy up to one of each.`,
      }),
    },
    callModel: async ({ messages }) => {
      callCount += 1;
      const sys = messages[0].content;
      if (sys.includes('Update your ledger') || sys.includes('set goals')) {
        if (callCount === 1) {
          return { content: '{"queries":[{"source":"oracle","query":"Casualties of War"}]}', usage: { prompt_tokens: 100, completion_tokens: 12 } };
        }
        return { content: '{"ops":[]}', usage: { prompt_tokens: 110, completion_tokens: 8 } };
      }
      // Executor: hop 1 (cache hit on Casualties of War + history), hop 2 (bad source), hop 3 (budget exhausted), hop 4 (action).
      const userMsgs = messages.filter(m => m.role === 'user');
      if (userMsgs.length === 1) {
        assert.ok(!userMsgs[0].content.includes('=== RECALLED LESSONS ==='), 'active mode skips automatic pre-injection');
        return { content: '{"queries":[{"source":"oracle","query":"Casualties of War"},{"source":"history","query":"Elvish Mystic"}]}', usage: { prompt_tokens: 200, completion_tokens: 20 } };
      }
      if (userMsgs.length === 2) {
        return { content: '{"queries":[{"source":"bogus_source","query":"x"}]}', usage: { prompt_tokens: 220, completion_tokens: 15 } };
      }
      if (userMsgs.length === 3) {
        return { content: '{"queries":[{"source":"oracle","query":"Forest"}]}', usage: { prompt_tokens: 230, completion_tokens: 15 } };
      }
      return { content: '{"choice":"p2","why":"Cast Elvish Mystic."}', usage: { prompt_tokens: 240, completion_tokens: 14 } };
    },
  });

  assert.equal(rows.plans[0].investigations.length, 1);
  assert.equal(rows.plans[0].investigations[0].stage, 'planner');
  assert.equal(rows.plans[0].investigations[0].queries[0].cache_hit, false);

  const execInv = rows.decisions[0].investigations;
  assert.equal(execInv.length, 3);
  assert.equal(execInv[0].stage, 'executor');
  assert.equal(execInv[0].queries[0].cache_hit, true, 'executor reuses planner evidence cache');
  assert.match(execInv[0].queries[1].injected_text, /Steve cast Elvish Mystic/);
  assert.equal(execInv[1].queries[0].ok, false, 'invalid source recorded cleanly');
  assert.equal(execInv[2].budget_exhausted, true, '2-hop budget enforced and instrumented');
});
