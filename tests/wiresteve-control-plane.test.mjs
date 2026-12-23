import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyOps, checkAdherence, checkServes, createLedger, expireTurnPolicies,
  renderFilteredLedger, renderLedger,
} from '../server/magic/plans.mjs';
import {
  auditPolicyCompliance, observeDecisionTypes, resolvePolicies, verifyExceptionRequest, WIRESTEVE_VERSION,
} from '../server/magic/scheduler.mjs';
import { protectedManaGuidance, renderTurnFeasibility, turnFeasibility } from '../server/magic/decide.mjs';
import { boardFacts, situationTags } from '../server/knowledge-context.mjs';
import { playGame } from '../server/magic/play.mjs';
import { decisionSnapshot } from '../public/js/mind-snapshot.js';
import { plannerModel } from '../public/js/planner-feed.js';
import { renderWireSteve } from '../public/js/task-scheduler.js';

const baseBoard = ({ oppLife = 40, myLife = 40 } = {}) => [
  {
    is_you: true,
    name: 'Steve',
    life: myLife,
    hand: [{ id: 'p25', name: 'Poison the Cup', mana_cost: '{1}{B}{B}' }],
    battlefield: [
      { id: 'p4', name: 'Lathril, Blade of the Elves', power: 2, toughness: 3, tapped: false },
      { id: 'p10', name: 'Imperious Perfect', power: 2, toughness: 2, tapped: false },
      { id: 'p90', name: 'Forest', is_land: true, tapped: false },
    ],
    graveyard: [],
    exile: [],
  },
  {
    is_you: false,
    name: 'Mage',
    life: oppLife,
    hand_size: 4,
    battlefield: [],
  },
];

test('authority tiers are stamped by runtime, resist planner self-escalation, and block planner edits to Tier-1 operator policies', () => {
  let ledger = createLedger({ commander: true });
  assert.equal(ledger.revision, 1);

  // Operator establishes a Tier-1 policy (locked by default).
  const opRes = applyOps(ledger, [
    {
      op: 'establish', type: 'policy', text: 'Do not attack with Imperious Perfect',
      kind: 'protect', cards: ['p10'], priority: 5, why: 'Operator lock',
      scope: { decisions: ['declare_attackers'] }, when: ['early_game'],
    },
  ], { turn: 1, board: baseBoard(), issuer: 'operator' });
  assert.deepEqual(opRes.rejected, []);
  ledger = opRes.ledger;
  assert.equal(ledger.revision, 2);
  const p1 = ledger.entries.find(e => e.id === 'policy1');
  assert.equal(p1.authority, 'operator');
  assert.equal(p1.authority_tier, 1);
  assert.equal(p1.versions.at(-1).exception.overridable, false);

  // Planner attempts to self-assign operator authority AND abandon policy1 -> self-escalation ignored, abandon refused.
  const planRes = applyOps(ledger, [
    { op: 'abandon', id: 'policy1', why: 'I want to attack anyway' },
    {
      op: 'establish', type: 'policy', text: 'All-out swing',
      authority: 'operator', strength: 'require', kind: 'use', cards: ['p10'], priority: 1,
      scope: { decisions: ['declare_attackers'] }, when: ['ahead_on_board'],
      sources: ['k_aggro@r2', 'm42'],
    },
    {
      op: 'establish', type: 'policy', text: 'All-out swing',
      strength: 'require', kind: 'use', cards: ['p10'], priority: 1,
      scope: { decisions: ['declare_attackers'] }, when: ['ahead_on_board'],
      sources: ['k_aggro@r2', 'm42'],
    },
    {
      op: 'establish', type: 'policy', text: 'Evaluate target before land drops',
      strength: 'prefer', kind: 'open', scope: { phases: ['precombat_main'], decisions: ['target'] }, when: ['early_game'],
    },
  ], { turn: 1, board: baseBoard(), issuer: 'steve' });

  // Environment 41: the claimed "authority" is no longer silently ignored; the op is refused, naming the field.
  assert.equal(planRes.rejected.length, 2);
  assert.match(planRes.rejected[0].error, /Tier-1 operator policy/);
  assert.match(planRes.rejected[1].error, /"authority" was not read .*authority is stamped by the runtime/);
  assert.deepEqual(planRes.rejected[1].unread_fields, ['authority']);
  ledger = planRes.ledger;
  assert.equal(ledger.revision, 3);

  const p2 = ledger.entries.find(e => e.id === 'policy2');
  assert.equal(p2.authority, 'planner', 'model cannot escalate its own authority to operator');
  assert.equal(p2.authority_tier, 2);
  assert.deepEqual(p2.versions.at(-1).provenance.sources, ['k_aggro@r2', 'm42']);

  const p3 = ledger.entries.find(e => e.id === 'policy3');
  assert.equal(p3.authority, 'preference');
  assert.equal(p3.authority_tier, 3);
});

test('WireSteve resolves MATCH, SKIP, and UNKNOWN without collapsing missing telemetry to false', () => {
  const built = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Elf swarm' },
    {
      op: 'establish', type: 'policy', text: 'Protect Lathril in combat unless opponent low',
      kind: 'protect', cards: ['p4'], priority: 3,
      scope: { decisions: ['declare_attackers', 'declare_blockers'], phases: ['combat'] },
      when: ['mid_game'],
      unless_tags: ['opponent_low_life'],
      sources: ['m98'],
    },
    {
      op: 'establish', type: 'policy', text: 'Sequence target selection in precombat main',
      strength: 'prefer', kind: 'open',
      scope: { phases: ['precombat_main'], decisions: ['target'] },
      when: ['early_game'],
    },
    {
      op: 'establish', type: 'policy', text: 'Press lethal when opponent is at low life',
      strength: 'require', kind: 'open', priority: 1,
      when: ['opponent_low_life'],
      scope: { decisions: ['declare_attackers'] },
      sources: ['k_lethal@r1'],
    },
    {
      op: 'establish', type: 'policy', text: ' prefer wide attacks when opponent wide',
      strength: 'prefer', kind: 'open',
      scope: { decisions: ['declare_attackers'] },
      when: ['opponent_wide'],
    },
  ], { turn: 4, board: baseBoard() });
  assert.deepEqual(built.rejected, []);
  const ledger = built.ledger;

  // Declare attackers where opponent life AND opponent battlefield are omitted (missing telemetry -> UNKNOWN, not SKIP!).
  const incompleteBoard = [
    baseBoard()[0],
    { is_you: false, name: 'Mage', life: null, battlefield: null },
  ];
  const decision = {
    action_type: 'GAME_DECLARE_ATTACKERS',
    context: 'T4 Declare Attackers (Steve)',
    message: 'Select attackers',
    board: incompleteBoard,
    choices: [{ id: 'p4', name: 'Lathril, Blade of the Elves', choice_type: 'attacker' }],
  };

  const trace = resolvePolicies(ledger, decision, {
    stateRevision: 12,
    observation: 'O12',
    snapshotId: 8801,
    gameSeq: 44,
    policyMode: 'filtered',
    knowledgeRouting: 'planner_only',
    deckMemoryRevision: 84,
    knowledgeRevisions: [{ id: 'k_lethal', revision: 1 }],
  });

  assert.equal(trace.resolver_version, WIRESTEVE_VERSION);
  assert.equal(trace.versions.state_revision, 12);
  assert.equal(trace.versions.ledger_revision, ledger.revision);
  assert.equal(trace.versions.deck_memory_revision, 84);

  const byId = Object.fromEntries(trace.entries.map(e => [e.id, e]));
  assert.equal(byId.policy1.outcome, 'MATCH', 'combat + declare_attackers + p4 visible all established');
  assert.equal(byId.policy2.outcome, 'SKIP', 'precombat_main + priority authoritatively disproven');
  assert.equal(byId.policy3.outcome, 'UNKNOWN', 'opponent_low_life is UNKNOWN when opponent life is null');
  assert.equal(byId.policy4.outcome, 'UNKNOWN', 'opponent_wide is UNKNOWN when opponent battlefield is null');

  // In filtered mode: MATCH (policy1) and mandatory Tier-2 UNKNOWN (policy3) stay in prompt; SKIP (policy2) and Tier-3 UNKNOWN (policy4) are omitted.
  const filteredText = renderFilteredLedger(ledger, trace);
  assert.match(filteredText, /policy1 /);
  assert.match(filteredText, /policy3 .*applicability unverified/);
  assert.ok(!filteredText.includes('policy2'), 'SKIPped policy excluded from filtered executor prompt');
  assert.ok(!filteredText.includes('policy4'), 'Tier-3 preference with UNKNOWN applicability excluded');
});

test('exception requests are independently verified: verified vs unverified vs denied (including Tier-1 vs Tier-2 boundary)', () => {
  let ledger = createLedger({ commander: true });
  // policy1: Tier-1 operator lock on p10 (overridable: false, priority 5)
  ledger = applyOps(ledger, [
    { op: 'establish', type: 'policy', text: 'Keep Imperious Perfect out of combat', kind: 'protect', cards: ['p10'], priority: 5, scope: { decisions: ['declare_attackers'] }, when: ['mid_game'] },
  ], { turn: 5, board: baseBoard({ oppLife: 6 }), issuer: 'operator' }).ledger;

  // policy2: Tier-2 protect Lathril (p4), priority 3
  // policy3: Tier-2 require attacking with Lathril (p4) when opponent_low_life, priority 1
  // policy4: Tier-2 open heuristic priority 1 ("Eliminate opponent when lethal line exists")
  // policy5: Tier-2 open policy priority 4 (lower precedence than policy2!)
  const planRes = applyOps(ledger, [
    { op: 'establish', type: 'policy', text: 'Protect Lathril in combat', kind: 'protect', cards: ['p4'], priority: 3, scope: { decisions: ['declare_attackers'] }, when: ['mid_game'] },
    { op: 'establish', type: 'policy', text: 'Attack with Lathril to finish low opponent', kind: 'use', cards: ['p4'], priority: 1, when: ['opponent_low_life'], scope: { decisions: ['declare_attackers'] } },
    { op: 'establish', type: 'policy', text: 'Close the game when lethal combat line exists', strength: 'require', kind: 'open', priority: 1, scope: { decisions: ['declare_attackers'] }, when: ['opponent_low_life'] },
    { op: 'establish', type: 'policy', text: 'Chip in for Elf tokens', strength: 'require', kind: 'open', priority: 4, scope: { decisions: ['declare_attackers'] }, when: ['mid_game'] },
  ], { turn: 5, board: baseBoard({ oppLife: 6 }), issuer: 'steve' });
  assert.deepEqual(planRes.rejected, []);
  ledger = planRes.ledger;

  const attackPrompt = {
    action_type: 'GAME_DECLARE_ATTACKERS',
    context: 'T5 Declare Attackers (Steve)',
    message: 'Select attackers',
    board: baseBoard({ oppLife: 6 }),
    choices: [
      { id: 'p4', name: 'Lathril, Blade of the Elves', choice_type: 'attacker' },
      { id: 'p10', name: 'Imperious Perfect', choice_type: 'attacker' },
    ],
  };
  const trace = resolvePolicies(ledger, attackPrompt, { stateRevision: 20 });

  // 1. VERIFIED: Attacking with Lathril (violates policy2 P3), citing policy3 (P1, mechanical 'use p4' satisfied!).
  const moveLathril = { verb: 'mtg_attack', args: { attackers: 'p4' } };
  const verified = verifyExceptionRequest(
    { policy: 'policy2', by: 'policy3', why: 'Mage is at 6 life; press with Lathril' },
    { ledger, policyTrace: trace, p: attackPrompt, move: moveLathril },
  );
  assert.equal(verified.status, 'verified');
  const verdictsVerified = checkAdherence(ledger, attackPrompt, moveLathril, { policyTrace: trace, exceptionAudit: verified });
  assert.equal(verdictsVerified.find(v => v.plan === 'policy2').verdict, 'exception_verified');
  assert.equal(checkServes(ledger, 'none', verdictsVerified).claim_mismatch, false);

  // 2. UNVERIFIED: Attacking with Lathril (violates policy2 P3), citing policy4 (P1, heuristic 'open' — valid precedence, unprovable satisfaction).
  const unverified = verifyExceptionRequest(
    { policy: 'policy2', by: 'policy4', why: 'Heuristic lethal line' },
    { ledger, policyTrace: trace, p: attackPrompt, move: moveLathril },
  );
  assert.equal(unverified.status, 'unverified', 'heuristic citing policy never becomes verified on Steve\'s word alone');
  const verdictsUnverified = checkAdherence(ledger, attackPrompt, moveLathril, { policyTrace: trace, exceptionAudit: unverified });
  assert.equal(verdictsUnverified.find(v => v.plan === 'policy2').verdict, 'exception_unverified');

  // 3. DENIED (lower priority): Attacking with Lathril (P3) citing policy5 (P4).
  const deniedLow = verifyExceptionRequest(
    { policy: 'policy2', by: 'policy5', why: 'Want tokens' },
    { ledger, policyTrace: trace, p: attackPrompt, move: moveLathril },
  );
  assert.equal(deniedLow.status, 'denied');
  const verdictsDenied = checkAdherence(ledger, attackPrompt, moveLathril, { policyTrace: trace, exceptionAudit: deniedLow });
  assert.equal(verdictsDenied.find(v => v.plan === 'policy2').verdict, 'exception_denied');

  // 4. DENIED (authority boundary): Tier-2 P1 policy3 CANNOT override Tier-1 P5 operator policy1!
  const moveImperious = { verb: 'mtg_attack', args: { attackers: 'p10,p4' } };
  const deniedTier = verifyExceptionRequest(
    { policy: 'policy1', by: 'policy3', why: 'My P1 policy says swing!' },
    { ledger, policyTrace: trace, p: attackPrompt, move: moveImperious },
  );
  assert.equal(deniedTier.status, 'denied', 'priority 1 in Tier 2 never overrides Tier 1 operator policy');
});

test('lifetime cascades bound policies and expires turn policies, incrementing ledger revision', () => {
  let ledger = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Elf board' },
    { op: 'establish', type: 'objective', for: 'strategy1', text: 'Three creatures', criteria: [{ kind: 'control', type: 'creature', count: 3 }] },
    { op: 'establish', type: 'plan', for: 'objective1', text: 'Play Elves onto the board' },
    { op: 'establish', type: 'policy', text: 'Hold Poison while building board', kind: 'hold', release: { mana: 20 }, cards: ['p25'], bind: 'objective1', scope: { decisions: ['priority'] }, when: ['early_game'] },
    { op: 'establish', type: 'policy', text: 'Hold mana this turn only', kind: 'open', bind: 'turn', scope: { decisions: ['mana'] }, when: ['early_game'] },
  ], { turn: 2, board: baseBoard() }).ledger;

  const revBefore = ledger.revision;
  const expired = expireTurnPolicies(ledger, 3);
  assert.equal(expired.length, 1);
  assert.equal(expired[0].id, 'policy2');
  assert.equal(ledger.revision, revBefore + 1);

  const afterAbandon = applyOps(ledger, [
    { op: 'abandon', id: 'objective1', why: 'Pivoting off wide board' },
  ], { turn: 3, board: baseBoard() }).ledger;
  assert.equal(afterAbandon.entries.find(e => e.id === 'policy1').status, 'abandoned', 'objective-bound policy closed in cascade');
});

test('playGame routes domain knowledge exclusively to Planner when knowledgeRouting is planner_only and filters Executor policies in filtered mode', async () => {
  const rows = { observations: [], decisions: [], plans: [] };
  const record = {
    observation: r => rows.observations.push(r),
    decision: r => rows.decisions.push(r),
    plan: r => rows.plans.push(r),
    receipt() {},
    events() {},
    appendLog() {},
  };

  const step1 = {
    action_pending: true, game_seq: 1, action_type: 'GAME_SELECT',
    context: 'T2 Precombat Main (Steve) YOUR_MAIN', response_type: 'select',
    message: 'Play spells and abilities',
    board: baseBoard({ oppLife: 38 }),
    choices: [{ id: 'p25', name: 'Poison the Cup', action: 'cast' }],
  };
  let moves = 0;
  const bridge = {
    async call(name) {
      if (name === 'pass_priority') return moves ? { game_over: true } : step1;
      if (name === 'choose_action') { moves += 1; return { game_over: true }; }
      if (name === 'get_game_history') return { history: '', event_count: 1, cursor: 1 };
      if (name === 'get_game_log') return { log: 'Steve won', cursor: 1 };
      return {};
    },
  };

  const seenPrompts = [];
  const recallCalls = [];
  const replies = [
    JSON.stringify({
      ops: [
        { op: 'establish', type: 'strategy', for: 'goal1', text: 'Build Elf board' },
        {
          op: 'establish', type: 'policy', text: 'Hold Poison the Cup for a real threat',
          kind: 'hold', release: { mana: 20 }, cards: ['p25'], priority: 2,
          scope: { decisions: ['priority'], phases: ['precombat_main'] },
          when: ['early_game'],
          sources: ['k_hold@r3'],
        },
        {
          op: 'establish', type: 'policy', text: 'Trade favorably when blocking',
          strength: 'prefer', kind: 'open',
          scope: { decisions: ['declare_blockers'], phases: ['combat'] },
          when: ['early_game'],
          sources: ['k_combat@r1'],
        },
      ],
    }),
    JSON.stringify({ choice: 'no', why: 'Hold Poison the Cup per policy1', serves: 'none' }),
  ];

  await playGame({
    bridge,
    record,
    mode: 'knowledge',
    commander: true,
    sideboard: [{ count: 1, name: 'Ensnaring Bridge' }],
    policyMode: 'filtered',
    knowledgeRouting: 'planner_only',
    deckMemoryRevision: 15,
    knowledgeRevisions: [{ id: 'k_hold', revision: 3 }],
    callModel: async ({ messages }) => {
      seenPrompts.push(messages.at(-1).content);
      return { content: replies.shift() };
    },
    recall: async (_q, opts) => {
      recallCalls.push(opts?.situated?.decisionType ?? 'unknown');
      return { memories: [], details: [] };
    },
    recallKnowledge: async () => ({
      nodes: [{ id: 'k_hold', revision: 3, title: 'Hold removal', principle: 'Save removal for high-impact threats.', standing: 'supported' }],
      rendered: 'Domain knowledge you have learned:\n- [k_hold@r3 · SUPPORTED · r3] Hold removal: Save removal for high-impact threats.',
      details: [{ id: 'k_hold', rank: 1 }],
    }),
  });

  assert.equal(seenPrompts.length, 2);
  // Environment 24: casting at priority is typed priority (it was "choice" because XMage asks it through GAME_SELECT).
  assert.deepEqual(recallCalls, ['priority'], 'Commander Planner never calls experiential deck memory; only Decision Engine does');
  assert.equal(rows.plans[0].recall, undefined, 'Commander planning row records no deck memory recall');
  const [plannerUserPrompt, executorUserPrompt] = seenPrompts;
  assert.match(plannerUserPrompt, /=== SIDEBOARD \/ WISHBOARD ===[\s\S]*1× Ensnaring Bridge/, 'Planner sees sideboard wishboard targets');
  // Environment 80: a decision lists the sideboard only when a card in view reaches outside the game.
  assert.doesNotMatch(executorUserPrompt, /=== SIDEBOARD \/ WISHBOARD ===/, 'Executor has no card that reaches the sideboard');
  assert.match(plannerUserPrompt, /=== DOMAIN KNOWLEDGE ===/, 'Planner receives domain knowledge');
  assert.ok(!executorUserPrompt.includes('=== DOMAIN KNOWLEDGE ==='), 'Executor does NOT receive raw domain knowledge in planner_only mode');
  assert.match(executorUserPrompt, /policy1 \[T2 P2 forbid .*src k_hold@r3\]: Hold Poison the Cup/, 'MATCHed policy1 routed to Executor');
  assert.ok(!executorUserPrompt.includes('policy2'), 'SKIPped blocking policy2 omitted from precombat main Executor prompt');

  const d = rows.decisions[0];
  assert.ok(d.policy_trace);
  assert.equal(d.policy_trace.policy_mode, 'filtered');
  assert.equal(d.policy_trace.knowledge_routing, 'planner_only');
  assert.deepEqual(d.policy_trace.counts, { match: 1, skip: 1, unknown: 0, total: 2 });
  assert.equal(d.plan_check[0].verdict, 'consistent');
  assert.deepEqual(d.plan_check[0].sources, ['k_hold@r3']);

  // Verify MindSnapshot + WireSteve UI renderer read the decision row cleanly.
  const snap = decisionSnapshot({ decisions: rows.decisions, plans: rows.plans, recalls: [] }, 1);
  assert.equal(snap.stages.find(s => s.key === 'schedule').label, 'WireSteve');
  assert.equal(snap.stages.find(s => s.key === 'schedule').shadow, false);

  const mockNode = (tag) => ({
    tag, className: '', textContent: '', children: [],
    append(...kids) { this.children.push(...kids); },
  });
  const panel = renderWireSteve({ createElement: mockNode }, d.policy_trace, { decisionN: 1, turn: 2 });
  const flatText = (n) => [n.textContent, ...(n.children || []).map(flatText)].join(' ');
  const rendered = flatText(panel);
  assert.match(rendered, /WireSteve Policy Trace/);
  assert.match(rendered, /policy1@v1/);
  assert.match(rendered, /MATCH/);
  assert.match(rendered, /SKIP/);
  assert.match(rendered, /k_hold@r3/);

  // Verify inline Planner model binds WireSteve outcomes + adherence verdicts directly onto policy entries.
  const pm = plannerModel(rows.plans[0]?.ledger_after ?? createLedger({ commander: true }), rows.decisions, 1);
  assert.equal(pm.activeTrace.n, 1);
  assert.equal(pm.activeTrace.trace.counts.match, 1);
});

test('Item #2: turnFeasibility, opponent_raw_lethal_pressure, discard routing, and pre-execution cast-payment compliance audit', () => {
  // Cleanup discard and starting-player choices do not masquerade as spell targeting.
  assert.deepEqual(observeDecisionTypes({ action_type: 'GAME_TARGET', message: 'Select a card to discard' }), ['discard', 'choice']);
  assert.deepEqual(observeDecisionTypes({ action_type: 'GAME_TARGET', message: 'Select a starting player' }), ['choice']);
  assert.deepEqual(observeDecisionTypes({ action_type: 'GAME_TARGET', message: 'Select target creature' }), ['target', 'choice']);

  const marwyn = {
    id: 'p41', name: 'Marwyn, the Nurturer', power: 2, toughness: 2, tapped: false,
    rules: ['Whenever another Elf you control enters, put a +1/+1 counter on {this}.', '{T}: Add an amount of {G} equal to {this}\'s power.'],
  };
  const oppArmy = Array.from({ length: 8 }, (_, i) => ({
    id: `p${70 + i}`, name: 'Elf Warrior Token', power: 4, toughness: 1, tapped: i >= 5,
  }));

  // #64-shaped pre-land stop: 4 untapped basic lands, Swamp + Forest + Channeler + Winnower in hand, 32 raw power vs 28 life.
  const stop64 = {
    action_type: 'GAME_SELECT',
    context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
    message: 'Play spells and abilities',
    board: [
      {
        is_you: true, is_active: true, name: 'Steve', life: 28,
        hand: [
          { id: 'p58', name: 'Swamp', is_land: true },
          { id: 'p78', name: 'Forest', is_land: true },
          { id: 'p64', name: 'Wirewood Channeler', mana_cost: '{3}{G}', power: 2, toughness: 2 },
          { id: 'p63', name: 'Ruthless Winnower', mana_cost: '{3}{B}{B}', power: 4, toughness: 4 },
        ],
        battlefield: [
          marwyn,
          { id: 'p39', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p40', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p49', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p31', name: 'Swamp', is_land: true, tapped: false, rules: ['{T}: Add {B}.'] },
        ],
      },
      { is_you: false, name: 'Mage', life: 40, battlefield: oppArmy },
    ],
    choices: [
      { id: 'p78', name: 'Forest', action: 'land' },
      { id: 'p58', name: 'Swamp', action: 'land' },
      { id: 'p64', name: 'Wirewood Channeler', action: 'cast', mana_cost: '{3}{G}' },
    ],
  };

  const tags = situationTags(boardFacts(stop64));
  assert.ok(tags.includes('opponent_raw_lethal_pressure'), '32 opposing printed power vs 28 life emits opponent_raw_lethal_pressure');
  const f64 = turnFeasibility(stop64);
  assert.equal(f64.landPlay.status, 'available_now');
  assert.equal(f64.spellChecks.find(s => s.id === 'p64').status, 'available_now');
  assert.equal(f64.spellChecks.find(s => s.id === 'p63').status, 'conditional_on_land_play');
  const text64 = renderTurnFeasibility(stop64);
  assert.match(text64, /Raw opposing board pressure \(printed power only; blockers, summoning sickness, and combat abilities not simulated\): Mage controls 8 creatures totaling 32 printed power/);
  assert.doesNotMatch(text64, /verified lethal|guaranteed lethal/i);

  // #65-shaped cast stop (after Swamp p58 played: 5 untapped basics + untapped Marwyn).
  const stop65 = {
    action_type: 'GAME_SELECT',
    context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
    message: 'Play spells and abilities',
    board: [
      {
        is_you: true, is_active: true, name: 'Steve', life: 28,
        hand: [
          { id: 'p78', name: 'Forest', is_land: true },
          { id: 'p64', name: 'Wirewood Channeler', mana_cost: '{3}{G}', power: 2, toughness: 2 },
          { id: 'p63', name: 'Ruthless Winnower', mana_cost: '{3}{B}{B}', power: 4, toughness: 4 },
        ],
        battlefield: [
          marwyn,
          { id: 'p39', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p40', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p49', name: 'Forest', is_land: true, tapped: false, rules: ['{T}: Add {G}.'] },
          { id: 'p31', name: 'Swamp', is_land: true, tapped: false, rules: ['{T}: Add {B}.'] },
          { id: 'p58', name: 'Swamp', is_land: true, tapped: false, rules: ['{T}: Add {B}.'] },
        ],
      },
      { is_you: false, name: 'Mage', life: 40, battlefield: oppArmy },
    ],
    choices: [
      { id: 'p63', name: 'Ruthless Winnower', action: 'cast', mana_cost: '{3}{B}{B}' },
      { id: 'p64', name: 'Wirewood Channeler', action: 'cast', mana_cost: '{3}{G}' },
    ],
  };

  // Establish mandatory Tier-2 policy + advisory Tier-3 policy using opponent_raw_lethal_pressure (NOT facing_attack!).
  const built = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'strategy', for: 'goal1', text: 'Survive next combat' },
    {
      op: 'establish', type: 'policy', text: 'Keep Marwyn untapped to block',
      strength: 'require', kind: 'protect', cards: ['p41'], priority: 1,
      scope: { decisions: ['priority', 'declare_attackers', 'declare_blockers'] },
      when: ['opponent_raw_lethal_pressure'], bind: 'turn',
    },
  ], { turn: 5, board: stop65.board });
  assert.deepEqual(built.rejected, []);
  const ledger = built.ledger;
  const trace65 = resolvePolicies(ledger, stop65, { stateRevision: 244 });
  assert.equal(trace65.entries[0].outcome, 'MATCH', 'Marwyn protection MATCHes during main-phase priority cast');

  const guidance = protectedManaGuidance(stop65, trace65);
  assert.match(guidance, /p41 Marwyn, the Nurturer/);
  assert.match(guidance, /Wirewood Channeler \(p64\) -> "mana_plan": "p39,p40,p49,p31", "auto_tap": false/);

  // Noncompliant auto-tap proposal -> WOULD HOLD on mandatory Tier-2 constraint.
  const noncompliant = auditPolicyCompliance({
    ledger, policyTrace: trace65, p: stop65,
    reply: { choice: 'p64', why: 'Cast Channeler' },
    move: { verb: 'mtg_choose', args: { choice: 'p64' } },
  });
  assert.equal(noncompliant.enforced, false);
  assert.equal(noncompliant.overall_disposition, 'HOLD');
  assert.equal(noncompliant.entries[0].status, 'noncompliant');

  // Compliant explicit basic-land payment -> ALLOW.
  const compliant = auditPolicyCompliance({
    ledger, policyTrace: trace65, p: stop65,
    reply: { choice: 'p64', mana_plan: 'p39,p40,p49,p31', auto_tap: false, why: 'Cast Channeler with basics' },
    move: { verb: 'mtg_choose', args: { choice: 'p64', mana_plan: 'p39,p40,p49,p31', auto_tap: false } },
  });
  assert.equal(compliant.overall_disposition, 'ALLOW');
  assert.equal(compliant.entries[0].status, 'compliant');

  // Advisory Tier-3 preference -> ADVISORY, never silently promoted to HOLD.
  const advLedger = applyOps(createLedger({ commander: true }), [
    { op: 'establish', type: 'policy', text: 'Prefer keeping Marwyn open', strength: 'prefer', kind: 'protect', cards: ['p41'], scope: { decisions: ['priority'] }, when: ['mid_game'] },
  ], { turn: 5, board: stop65.board }).ledger;
  const advTrace = resolvePolicies(advLedger, stop65, { stateRevision: 244 });
  const advisory = auditPolicyCompliance({
    ledger: advLedger, policyTrace: advTrace, p: stop65,
    reply: { choice: 'p64' }, move: { verb: 'mtg_choose', args: { choice: 'p64' } },
  });
  assert.equal(advisory.overall_disposition, 'ADVISORY');

  // #66-shaped post-cast stop (stack active, Swamp already played in Turn 9 recent history, Marwyn tapped).
  const stop66 = {
    action_type: 'GAME_SELECT',
    context: 'T5 Precombat Main/Precombat Main (Steve) YOUR_MAIN',
    message: 'Play instants and activated abilities',
    stack: [{ owner: 'Steve', name: 'Wirewood Channeler' }],
    board: [
      {
        is_you: true, is_active: true, name: 'Steve', life: 28,
        hand: [
          { id: 'p78', name: 'Forest', is_land: true },
          { id: 'p63', name: 'Ruthless Winnower', mana_cost: '{3}{B}{B}', power: 4, toughness: 4 },
        ],
        battlefield: [
          { ...marwyn, tapped: true },
          { id: 'p31', name: 'Swamp', is_land: true, tapped: false, rules: ['{T}: Add {B}.'] },
          { id: 'p58', name: 'Swamp', is_land: true, tapped: false, rules: ['{T}: Add {B}.'] },
          { id: 'p39', name: 'Forest', is_land: true, tapped: true, rules: ['{T}: Add {G}.'] },
        ],
      },
      { is_you: false, name: 'Mage', life: 40, battlefield: oppArmy },
    ],
    choices: [],
  };
  const f66 = turnFeasibility(stop66, { recent: 'Turn 9 (Steve):\n  Precombat Main:\n    - Steve played Swamp\n    - Steve cast Wirewood Channeler' });
  assert.equal(f66.landPlay.status, 'spent_unless_extra_allowed');
  assert.match(renderTurnFeasibility(stop66, { recent: 'Turn 9 (Steve):\n  Precombat Main:\n    - Steve played Swamp' }), /already played Swamp this turn/);
});
