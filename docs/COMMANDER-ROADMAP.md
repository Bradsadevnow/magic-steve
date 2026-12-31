# Commander learning roadmap

**Parked (December 31, 2026).** The learning loop this roadmap was built around is retired ([D-058](DECISIONS.md)). It stays as a record of what was tried and measured; the pages and commands it names for deck memory are gone.

The [experience and retrieval calibration sequence](#experience-and-retrieval-calibration) is the current plan, agreed December 15, 2026. The December 14 sequence below records how the Workshop, deck memory and early Commander tests were built.

| Step | Work | Acceptance |
| --- | --- | --- |
| 2. Commander Table and stock baseline | Adapt the two-seat table, show public command-zone cards and any engine-reported tax or commander damage, then verify a game from Deal through the saved result. Run a small stock Elven Empire batch with an empty deck memory and the same opponent and pilot settings. | Open a recorded game and reconstruct a decision from the visible state and ordered legal choices. Note which prospective metrics lack telemetry. |
| 3. Train existing memory under a deck ID | Remove the Workshop playbook generation and injection path. Reuse Steve's extraction, evaluation, admission, indexing, and retrieval machinery with deck scope. Save Deck versions the list. Train learns from Brew conversations. Pin the deck memory revision for each run. | Teach Steve something about the stock deck without changing its list. Trace an admitted memory to the message that supports it. |
| 4. Replay and run the trained batch | Compare selected baseline decisions using identical visible state, ordered legal choices, and model settings. Compare empty deck memory with the trained revision, then run full games under the same conditions. | Record retrieved memory and score the decision against the chosen evaluation criteria. Full games also record their observed outcomes. |
| 5. Review evidence in Workshop and repeat | Link decisions and outcomes back to retrieval and training evidence. Reinforce, revise, or invalidate deck memories through the existing review machinery. Brew upgrades, save the new list, retrain from the discussion, and compare again. | A decision can be opened from a game and traced to the memory and original conversation. Each game shows the deck and memory revisions it used. |
| 6. Stats and more seats | Build trends and experiment comparisons from the same records. Then expand to four-player Commander with configurable human and Steve seats. | Each seat sees its own legal view, keeps separate game state, and retrieves only the memory for the deck it pilots. Shared Magic knowledge and searchable rules remain available. |

## Elven Empire loss audit queue

Work from the top, one item at a time. Source game `2026-12-16_18-06-26_knowledge` was an autonomous stock mirror on Commander environment 17, deck memory r129. The record has 76 stops, 10 planning calls and 293 observations. All 24 executor choices were legal on the first try.

| # | Status | Source and finding | Verification |
| --- | --- | --- | --- |
| 1 | Fixed and live-smoked | #65, O244–O249. Channeler auto-payment tapped Marwyn with two Swamps available. The validator discarded explicit payment fields. The first Gemma smoke also caught the game loop's timed bridge wrapper dropping live reads. Both defects are fixed in environment 18. | [Local Gemma / Unsloth smoke](TESTING.md#local-gemma--unsloth-payment-smoke) verifies model-authored payment and the resolution board. |
| 2 | Fixed and 5-arm replayed | #64–66. The planner saw lethal pressure but kept rebuilding toward Lathril drain. WireSteve skipped Marwyn's protection at #65 because the cast was a priority decision and `facing_attack` was false. The survival pivot came after payment. The new plan proposed another land drop after Steve had already made his. Fixed in environment 19 (`turnFeasibility`, `opponent_raw_lethal_pressure`, lifecycle/scope semantics, `priority` JSON payment contract + protected-mana guidance, and `auditPolicyCompliance` `ALLOW`/`HOLD`/`ADVISORY`). | [Turn-5 5-arm attribution matrix](TESTING.md#turn-five-policy-and-feasibility-matrix): local Gemma smoke (`20/20` legal) + `gpt-5.6-terra` (`turn5-item2-3340e0ce`, 3 repeats/arm): `B` fixed `#66` 2nd-land-drop (`0/3` → `3/3`), `C` fixed `#65`/`#75` WireSteve `MATCH` (`0/3` → `3/3`), `D` enabled explicit basic-land `mana_plan` (`0/3` → `2/3`), `E` combined achieved `3/3` `#65`/`#75` `MATCH`, `3/3` `#66` feasible, `2/3` chained explicit basic-land `mana_plan` (`p31,p58,p39,p40,p49`), and `HOLD` disposition catching the `1/3` omission. |
| 3 | Mana and provenance checked | #2. Command Tower and its mana ability were in the prompt. The feasibility summary marked the nonbasic source uncertain, and Steve concluded there was no early green. Check the source for memory #174. | Replay with verified access to green and score the reason separately from the free-mulligan choice. |
| 4 | Citation and hand evidence checked. Keep judgment open | #2–12. Steve kept four. One-land memory #136 was injected and cited with four lands at #2 and two at #5. #3 and #8 are keep-versus-mulligan cases. | Separate recall gating from hand judgment. Keep the better keep unresolved until it has evidence. |
| 5 | Frozen board and completion check verified | #29–45. The planner treated Mage's Lathril as Steve's and marked Elf-count objectives complete while relevant spells were still on the stack. Completions were marked unverified. | Verify controller, zone and count against the committed observation. |
| 6 | Historical encoding verified. Policy authoring open | #13, #30, #31 and #45. A policy to preserve Marwyn after deployment became a hold-in-hand rule and flagged casting her on curve. The planner also confused card names with IDs and hand holds with battlefield protection. | Replay the original policy and check zone, effective time and applicability. |
| 7 | Trigger metadata live-verified. Block attribution replayed | #46, #48 and #75. Triggers at #46 were both displayed as **Ability**. Bottom-order reasoning at #48 overstated the value of putting Forest deepest. The block at #75 got credit for serving **Cast Ruthless Winnower**. | Review choice detail and whether attribution checks the relationship between the move and the task. |
| 8 | Recorded facts and all seven extracted hypotheses checked | The recap says Steve went to three and credits coaching. The record shows a keep at four in autonomous mode. #181 captures the survival pivot. #174 needs the Command Tower check. | Check each loss-derived lesson against its cited decisions and keep causal claims provisional. |
| 9 | Terminal capture live-verified. Historical final life unavailable | #76 and O293. The result says `player_dead`, but the last observation and event log stop after blockers. | Capture terminal damage and life totals in an isolated game and compare them with the result. |

Use local Gemma / Unsloth for a patch smoke when it can exercise the path. Evaluate pilot judgment and benchmark performance separately. The payment fix preserves constraints when supplied. Timely and reliable use of those constraints is part of item #2.

## December 16 Gemma playtest follow-ups

Brad reported these observations from live games. Times are approximate local time. Game IDs, decision receipts, and causes still need confirmation. These follow-ups sit alongside the loss audit for the earlier recorded game.

| Source | Open follow-up | What to check |
| --- | --- | --- |
| Across the Gemma games | Compare Gemma with `gpt-oss-20b` on the current harness. Some decisions may reflect model judgment. | Replay the same recorded cases with both models using the same visible state, legal choices, prompt version, memory and knowledge revisions, and decode settings where supported. Then smoke-test live play under matching setups. Record judgment, runtime interventions, and stalls separately. The December 15 model comparison in the [handoff](HANDOFF.md#verification) predates these games. |
| Table Setup runner | Verify that Auto and Coaching exercise the same current decision architecture. | Start both through Setup with matching conditions. Compare the recorded environment, planning and recall, policy evaluation, and Warden receipts. Exercise Coaching's pause and review controls and check that coach input is attributed. |
| About 3:40 p.m. | Kicker and foretell each looped. Brad also saw the runtime make decisions during this session. | Trace each sequence through the choice, model attempts, runtime outcome, receipt, and next engine state. Check whether the recurring choice advanced and what triggered each runtime-owned move. |
| About 3:40 p.m. | Show plan changes and revisions as resolved line items. | Follow a revised plan from its prior wording through the change and its eventual status. Show the reason and recorded decision or observation when available. |
| About 3:40 p.m. | Show which domain knowledge informed a policy. Consider surfacing WireSteve in the Planner. | From a policy, trace any cited shared principle to its pinned revision and evidence. Where available, show the decision-level WireSteve applicability and compliance evidence. Planner placement remains a design question. |
| About 3:49 p.m., turn 7 | A plan revision implied Steve was ahead while Brad saw him losing the board. Review what Steve meant by “generate board advantage.” | Compare the revision with the recorded life totals, threats, blockers, available actions, and what would count as progress in that position. |
| About 4:27 and 4:31 p.m. | Jaspera payment loop reproduced and verified fixed through the Commander launcher. The Gemma offline indicator after the restart remains open. | See the [launcher fixture](TESTING.md#launcher-and-loss-audit-fixtures). Compare cockpit readiness with actual model reachability if the indicator recurs. |
| About 4:34 p.m. | A game stopped during mulligans. | Find the last opening-hand choice and check the model response, runtime and bridge state, and any stop or error record. |
| Extraction from two losses | Some proposed memories were too basic to help in each loss. | Review the proposals against their cited decisions. Check which ones would change a future choice in a specific situation and which repeat basic knowledge already available to Steve. |

### Infrastructure pass

Commander environment 21 pins the same Setup configuration in Auto and Coaching. The [OSS numeric smoke](TESTING.md#setup-and-numeric-recovery) reached the live callback in both modes and found both records in Stats. A no-inference Jaspera fixture reproduced the payment loop with Masked Admirers on the stack. The bridge repeatedly tapped Sentinel, cancelled its missing second-creature target, and resumed the same unpaid cost. The bridge source patch checks the current battlefield for that additional cost. The Commander launcher loaded the patched class and returned from the same cast at priority after a clean cancellation and full payment rollback. Kicker and foretell remain separate open reports. See the [launcher fixture](TESTING.md#launcher-and-loss-audit-fixtures).

Decision #2's opening projection now shows black or green from Command Tower when the visible commander's catalog identity contains both. Two OSS replay answers were legal. One recognized Command Tower and misstated Wood Elves as immediately playable. The other claimed the hand had no spells. The keep judgment remains unscored. The provenance check below traces how Steve’s explanation became #174.

Objective and task completions now require XMage evidence. A hold or protect constraint checks its required zone, and a block is flagged when claimed as fulfillment of a cast-only task. Filing shows the recorded run mode and keep size beside Steve's recap. Terminal capture distinguishes final life totals supplied by the engine from the latest non-terminal sample. Historical records stay as filed.

### Read-only verification of the recorded loss

- Decisions #2, #5, and #8 retrieved and cited #136, a one-land lesson. Steve had four, two, and one land respectively. #3 had Forest and Swamp and cited #137. #8 had Jungle Hollow, Sol Ring, Miara, Prowess of the Fair, and Wood Elves. Hollow enters tapped, so Ring was an available later line and the hand had no immediate untapped mana. The record establishes exposure and citation. It leaves counterfactual choices unknown.
- At #12, the prompt offered a mulligan **to three** and Steve declined. His seat showed four cards at #12 and again at #13 before the first land drop. The run was autonomous and had no coaching turns. The historical recap said he went to three and credited Brad. New recap evidence reads the keep size from the seat.
- At #31/O108, the only Lathril was Mage's p3, and Steve's Marwyn was on the stack. At #45/O169, Steve controlled Marwyn and had Messenger on the stack, below the stated Elf count. Applying the old completion claim to the current reducer refused it, and observation found no completion. For policy2, the old ledger encoded a hand **hold**. It matches p41 in hand before #30 and skips after p41 is on the battlefield. The text described protection after deployment. The mismatch remains evidence about policy authoring.
- The #46 archive offered two unlabeled **Ability** choices. A new live fixture on the patched launcher exposed distinct Marwyn and Sylvan Messenger source names and rules. At #48, Steve chose Swamp first when ordering cards on the bottom and supplied no observed reason that Forest being deepest would improve green access. At #75, the current attribution check flags the block as a mismatch for the cast-only task7.
- O293 shows p64 blocking Mage's p11 and 37 displayed power on unblocked attackers against 28 life. The engine recorded `player_dead` and an opponent win. The archived game has no terminal life message. An isolated lethal game verified the new terminal callback path with -2 final life and 5 in the last nonterminal observation. Historical policy compliance was diagnostic. Live Warden policy enforcement is outside this pass.

The seven extracted hypotheses were admitted after the source game's pinned revision r129. Read-only provenance ties #174-176 to exchange 55 turn 1166 and #177-181 to turn 1174. #180 was superseded by #181.

| Memory | Recorded support and limits |
| --- | --- |
| #174 | #2 supplied the claim about lacking early green, but Command Tower supplied green under Lathril's identity. The game learned this claim from Steve's explanation afterward. #174 was absent from r129. |
| #175 | #10 and #11 bottomed Roots of Wisdom and Bounty of Skemfar. The four-card keep and later Marwyn establish what the choices preserved. Alternative bottom choices were untested. |
| #176 | #12 kept Forest, Forest, Swamp, and Marwyn. #30 cast Marwyn and #34 showed her in play. This confirms the curve and leaves the keep quality open. |
| #177 | #64-65 describe keeping Marwyn available, but O249 and O288 show her tapped after payment. The evidence records the intended policy and the actual execution. |
| #178 | #65 and O288 establish that Channeler joined the battlefield. A later mana gain from that Channeler is absent from the recorded turns. |
| #179 | #75 and O293 establish the Channeler block and the opposing 4-power Channeler. The archive stops before damage and leaves actual prevention unmeasured. |
| #180 / #181 | #66 records the survival pivot after the Channeler cast. The engine recorded the loss. The record supports the pivot under pressure and contains no successful reset or survival result. |

## Grounded learning pilot

This phase tests whether Steve can produce useful knowledge from his own play. Keep the original transcripts and historical memory revisions as research evidence. The first pilot uses an isolated database and a clean deck-memory branch.

| Property | First mechanism | Experiment limit |
| --- | --- | --- |
| Grounding | Route recorded Workshop games through game extraction. Verify typed premises against the saved seat and run a separate review of the wording against the same observations. | A checked premise and a model review are evidence for a hypothesis. They cannot establish strategic utility. |
| Utility | Require a decision implication and keep the admitted belief an untested hypothesis. | Replay the same held-out decisions with an empty revision and with a nonempty revision generated by Steve. Score legal action, factual reasoning, and decision quality separately. |
| Applicability | Store the conditions Steve gives and gate recall to decision types backed by a checked source. | This gate verifies decision type. Context within that decision type still needs validation. |
| Provenance | Preserve exact quotes, original decision and observation IDs, optional cited principle revisions that were shown in the game, and reviewer attribution. | A missing snapshot or unsupported principle cannot fill a gap in the record. |
| Revisability | Require evidence that would weaken the lesson and permit a grounded correction to a specific earlier memory through review. | The criteria are available for later trials. They do not automatically revise a lesson. |

The #174 probe used the opening decision that supplied the original claim. GPT-OSS 20B reproduced the no-green explanation in a candidate and the separate checker rejected it against the recorded first-land colors. A sampled opening from an archived win also produced no admissible candidates. No candidate was needed to complete either extraction. The isolated copy preserved 106 old Elven Empire memories at revision 180 and started the grounded branch at revision 0. The live library and shared knowledge remain as they were.

An empty-memory, no-shared-knowledge executor baseline made four legal replies across two frozen decisions from other games. No trained arm exists yet, so this is a baseline calculation and a grounding check. It measures no experience benefit. See [Testing](TESTING.md#grounded-workshop-learning).

### Phase II calibration game

Brad authorized a live reset on December 16, 2026. The pre-reset SQLite backup and 55 historical game directories are in the ignored archive `data/snapshots/2026-12-16T23-39-59-300Z-before-commander-phase-ii/`. The reset retired 14 personal and 120 deck memories across all active scopes. Elven Empire's 106 memories are also preserved in immutable main revision 180. Main revision 181 is empty. The 11 shared Magic knowledge nodes and their revisions were preserved.

Calibration is one autonomous stock Elven Empire mirror against XMage on Commander environment 21, with the exact Unsloth model `unsloth/gpt-oss-20b-GGUF`, temperature 0.2, empty deck recall (pinned revision 0), the 11 existing shared knowledge revisions pinned, and the current situated/modular/hybrid settings. Policy enforcement is in shadow mode and Planner and Executor both receive eligible knowledge. The game is `2026-12-16_23-41-27_knowledge`. [Verification](TESTING.md#phase-ii-calibration)

Use this game as the fixed input to the grounded extractor. Inspect every proposed and rejected lesson for decision utility, grounding, applicability, general knowledge lineage and revisability. A run can yield zero lessons. Tune and freeze extraction on the fixed record before collecting fresh learning games. Measure subsequent decisions under the frozen pipeline, keeping gameplay and extraction calibration evidence separate. No manual lesson authoring or admissions during calibration. [Decision](DECISIONS.md#d-030-calibrate-extraction-before-measuring-learning-2026-12-16-status-accepted)

### Modern extraction calibration

The turn-six Jund win over Hammer Time (`2026-12-17_20-12-45_knowledge`, Workshop exchange 60) verified that a completed Autonomous game played with Empty memory reaches the piloted deck. Brad's extraction completed with zero proposals before the diagnostic report was added. Use the same archive to check candidate utility and grounding once the provider is reachable. **Extraction details** records the latest attempt, and **Inspect decision** opens the cited board, intent and execution evidence in Planner. Keep the Jund and Elven Empire calibration records separate. Their matchups, formats and pinned knowledge differ. [Handoff verification](HANDOFF.md#verification)

## Replay scoring

| Relevant memory retrieved | Correct decision | Interpretation |
| --- | --- | --- |
| No | No | Investigate acquisition or retrieval |
| Yes | No | Investigate reasoning or memory quality |
| No | Yes | Decision succeeded independently |
| Yes | Yes | Candidate evidence of successful transfer |

Preserve the chain from source conversation to admitted memory and revision, retrieval receipt, decision, and observed outcome. Track unknowns when evidence is missing. Hold the decision state and conditions fixed when testing a retrieval change.

## Experience and retrieval calibration

1. Run ten autonomous Elven Empire games under one pinned setup. Keep the deck lists, environment, model, prompts, recall configuration, deck memory and shared knowledge fixed. Keep decisions, receipts and outcomes for every game. The original December 15 batch filed its wins. For later reviews, extract from completed wins and losses, and check lessons against their cited decisions.
2. Review Steve's proposals through the normal memory pipeline. Approve representative beliefs grounded in play, including broad, redundant or mediocre beliefs. Pin the resulting library for calibration.
3. Run a per-move calibration game in coaching mode. Pause at each meaningful decision and inspect the retrieval pipeline using the table below. Disable consolidation for the calibration session and keep deck memory and shared knowledge fixed. Change a weight, gate, threshold or context cap between replay runs, then replay the same frozen decision and compare what reached the prompt and what Steve chose.
4. Validate the selected configuration on held-out decisions and fresh autonomous games. Calibration succeeds when the information Steve needs consistently reaches the prompt at the right time. The calibration game's win or loss is evidence about play. Retrieval has its own acceptance criteria.

| Inspect | Question |
| --- | --- |
| Situated context | Does Steve understand the situation he's in? |
| Candidate memories | Did the relevant beliefs surface? |
| Gating | Were irrelevant beliefs excluded? |
| Factor scores | Why did one belief outrank another? |
| Knowledge recall | Are the principles applicable? |
| Context assembly | Is Steve receiving redundant or conflicting advice? |
| Decision | Did the retrieved information appear to inform his choice? |

Record the game and decision IDs, the library revisions, and the settings and results of each replay. Confirm consolidation is suspended before calibration begins. The experience batch and calibration session are separate runs.

## Current checkpoint

### Commander identity and planning

Steve has a short Commander identity and operational instructions for conversation, brew, gameplay, review, and learning. The charter describes how he uses evidence and leaves strategic choices to the deck and game.

Commander environment 5 starts with the fixed goal of winning. The versioned ledger nests strategy, objective, plan, and task under that goal. Policies can survive a strategy change. Actions are the ordered legal choices from XMage. Mana, timing, and available targets remain engine constraints.

Objectives and tasks support observable criteria such as control of named permanents or a recorded cast. A type-dependent check needs evidence about the current permanent. Missing telemetry leaves the claim unverified. The recorded result settles the game goal. Completed, failed, invalidated, and abandoned are plan endings, and they stay distinct: when an entry closes, its open plans and tasks end with the same outcome, marked `cascade` and unverified because they carry no evidence of their own (environment 22, both formats). Before that, Steve's own closes abandoned the children and the engine's evidence-based completions left them open. Mind & Scoring shows the reason and supporting evidence, and the existing human 0–4 decision ratings remain the only numeric judgment.

Commander environment 6 restores the decision prompt's legal-choice and JSON instructions on Windows. Environment 5 games from affected Windows checkouts can record valid choices as formatting failures, including when Brad had to take over.

Commander environment 7 teaches and validates complete blocker assignments. Review shows attackers and blockers by name and lets the operator assign several blockers to the same creature.

### State between decisions

Commander environment 9 samples XMage's seat-visible `get_game_state` independently of priority. The runtime commits numbered observations, reconciles explicit battlefield requirements on plans, and marks old recall stale. Mind & Scoring shows the current seat revision. Decision attempts record their reasoning revision and distinguish move legality from the freshness of Steve's stated premises. If a stated premise changes, Steve gets a fresh prompt while the opportunity still exists.

XMage owns observations and legal actions. The runtime owns derived facts. Steve owns intent and judgment. The ledger links each derived change and decision to its observations. Memory remains the accumulated experience used when Steve reasons.

The [bridge telemetry patch](MAGIC.md#bridge-build) buffers up to 256 ordered state transitions paired with `BridgeLogEntry` events (`get_game_state(snapshot_id, include_transitions=true)`) and reports `transitions_truncated` + `earliest_transition_snapshot_id` on overflow (`107/107` Java tests); live XMage integration validation of transitions, commander tax/damage, attachments, and floating mana remains next before Workshop evidence-loop completion. Keep environment 9 runs separate from earlier baseline results.

### Current replay and planning tools

Environment 12 records memory citations. Commander environment 13 records shadow task scheduling and task dependencies. Mind & Scoring replays each decision from its own records. Planner combines the active ledger with a newest-first decision timeline for Live and Replay and can send the selected recorded board to an idle Game Table. Setup offers **Latest** and **Empty** memory conditions. [Planner guide](MAGIC.md#planner-and-decision-replay)

### Step 3 implementation checkpoint

Deck-scoped memory implementation verified on December 14, 2026 (`tests/deck-memory.test.mjs`, `tests/workshop.test.mjs`, `tests/commander-runs.test.mjs`, `tests/cockpit.test.mjs`):
- **Deck-scoped memory, branches, and snapshots:** `ltm_facts`, `memory_proposals`, `training_exchanges`, immutable `deck_memory_revisions`, and per-deck/branch snapshots (`snapshotDeckMemory` / `restoreDeckMemoryRevision`) are scoped to `(deck_id, branch)` with server-side `403` enforcement.
- **116 Commander decks imported & Setup↔Workshop↔Game unified:** All 116 Commander `.dck` lists are imported in `workshop_decks`, sorted/filtered by color identity, and linked to `workshop:<id>` on Setup; Brew chat recalls active deck memories and extracts new turns incrementally per branch; interactive games dealt from Setup auto-file `workshop-recap.json` and scoped `training_exchanges` (`fileWorkshopGameExchange`). Gameplay `enableThinking` is disabled for responsiveness.

The isolated environment 9 shakedown verified an opponent-driven removal before priority returned. Subsequent GPT replays and four environment 10 benchmark games explored seeded versus empty memory. Both arms recorded two mirror losses. The current environment 13 autonomous win and coaching loss are practice evidence under different modes and memory revisions. Use matching pinned conditions on one Commander environment for the next controlled batch.

### Step 2 implementation checkpoint

The Table displays each Workshop deck's registered commander and any command-zone presence reported by the bridge. **Benchmark · empty deck memory** starts without deck memory and skips postgame filing for the run. Each Workshop decision saves the visible board, stack and combat data as supplied, along with ordered legal choices, model attempts, Warden receipts, and engine events.

The isolated runner used Gemma 4 E4B at temperature 0.2 with thinking enabled and a 4,096-token request cap, stock Elven Empire v1 on both seats, and XMage piloting the opposing seat. Deck memory and the shared knowledge snapshot were empty. Rules on the Table was off. Two earlier runs reached saved engine results with authentication errors on their model calls. The comparison uses the two authenticated runs listed below.

| Game ID | Result | Decisions recorded | Engine events | Model decisions legal on the first attempt |
| --- | --- | ---: | ---: | ---: |
| `2026-12-14_13-31-52_knowledge` | XMage won on round 7 | 80 | 84 | 14 of 20 |
| `2026-12-14_13-37-16_knowledge` | XMage won on round 8 | 105 | 95 | 17 of 19 |

Both authenticated games had zero model call errors. All 185 decision snapshots included Steve's hand and kept the opposing hand hidden. The captured opening board displayed both Lathrils in their command zones with 40 life per seat in the browser. The bridge sent no commander tax, commander damage or floating mana values in these decisions. Curve analysis still needs evidence of available mana. The two results establish that the pipeline records complete games and provide replay examples.

Replay candidate: decision 29 of the first game. Roots of Wisdom was on the stack. The bridge offered Beast Whisperer (`p46`), Forest (`p47`), and Marwyn, the Nurturer (`p48`) in that order. Gemma selected Marwyn on the first attempt, and Warden receipt `794da645` accepted the move. Decision 30 shows Marwyn in Steve's hand. The event stream had no corresponding selection event, so the next visible hand is the evidence of the result.

The authenticated records and exported deck list are stored beside this checkout in `../magic-steve-experiments/commander-elven-empire-2026-12-14/`. Rules and shared knowledge can be enabled in later experiments at a fixed revision across both arms.

The comparison baseline was stopped at Brad's request after three completed games. XMage won all three. The completed games recorded 449 decisions, 147 model decision opportunities, 117 first-attempt valid decisions, eight runtime interventions, and 647,701 provider-reported tokens across decision and planning calls. The planned target was ten. `baseline-10/baseline.json` records the batch separately from the two smoke-test games. Two bridge stalls, one operator-excluded game, and the partial game at shutdown have separate records.

Comparison-batch replay candidate: game `2026-12-14_14-09-02_knowledge`, decisions 77 and 79. Steve targeted the opponent with Pact of the Serpent when offered himself (`p2`) and the opponent (`p1`), in that order. The later creature-type prompt is a separate decision. Keep both records for individual replay and score each against the state visible at that prompt.

The operator-excluded game records repeated Voice of the Woods payment selections, both legal activations and cancel-and-restart sequences. Its partial trace used 1,036,050 tokens. `baseline-10/voice-of-the-woods-review.md` pins examples for an interface replay with explicit cost, cancellation, and one-ID wording.

### Step 3 implementation constraints

- **Deck-scoped memory (`deck_id`):** Add a nullable `deck_id` column on `ltm_facts` (and `memory_proposals` / `training_exchanges` where applicable). Global memories stay `deck_id IS NULL`; Commander deck memories use the deck's stable ID (`workshop:<uuid>` or `stock:<slug>`). Scope `admitFact` deduplication, review targets, vector/keyword indexes, retrieval candidates, and memory links to `deck_id` so deck memories never leak across decks or into global memories.
- **Brew conversations → deck training:** Reuse Steve's existing extraction/review/admission machinery for Workshop Brew `turns`, stamped with `deck_id` (and `deck_version`) so every admitted memory traces back to the supporting Brew message.
- **Memory revisions & explicit branching:** Track a `memory_revision` (and optional memory branch) per `deck_id` that increments on admission/edit/retire, and record `(deck_id, deck_version, memory_revision)` plus per-decision retrieved item IDs/revisions on every game and batch. Do **not** auto-wipe memory on `v1 → v2` deck-list edits; memory stays attached to `deck_id` (tagged with the `deck_version` it was learned on) and supports explicit branching when testing an alternate build or clean slate.
- **Legacy playbook:** New list saves carry no generated playbook. Old saved data can still contain a playbook field. Gameplay uses scoped retrieval from the pinned memory revision.
