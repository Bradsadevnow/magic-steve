# Commander learning roadmap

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
| **3** | **Next** | #2. Command Tower and its mana ability were in the prompt. The feasibility summary marked the nonbasic source uncertain, and Steve concluded there was no early green. Check the source for memory #174. | Replay with verified access to green and score the reason separately from the free-mulligan choice. |
| 4 | Open | #2–12. Steve kept four. One-land memory #136 was injected and cited with four lands at #2 and two at #5. #3 and #8 are keep-versus-mulligan cases. | Separate recall gating from hand judgment. Keep the better keep unresolved until it has evidence. |
| 5 | Open | #29–45. The planner treated Mage's Lathril as Steve's and marked Elf-count objectives complete while relevant spells were still on the stack. Completions were marked unverified. | Verify controller, zone and count against the committed observation. |
| 6 | Open | #13, #30, #31 and #45. A policy to preserve Marwyn after deployment became a hold-in-hand rule and flagged casting her on curve. The planner also confused card names with IDs and hand holds with battlefield protection. | Replay the original policy and check zone, effective time and applicability. |
| 7 | Open | #46, #48 and #75. Triggers at #46 were both displayed as **Ability**. Bottom-order reasoning at #48 overstated the value of putting Forest deepest. The block at #75 got credit for serving **Cast Ruthless Winnower**. | Review choice detail and whether attribution checks the relationship between the move and the task. |
| 8 | Open | The recap says Steve went to three and credits coaching. The record shows a keep at four in autonomous mode. #181 captures the survival pivot. #174 needs the Command Tower check. | Check each loss-derived lesson against its cited decisions and keep causal claims provisional. |
| 9 | Open | #76 and O293. The result says `player_dead`, but the last observation and event log stop after blockers. | Capture terminal damage and life totals in an isolated game and compare them with the result. |

Use local Gemma / Unsloth for a patch smoke when it can exercise the path. Evaluate pilot judgment and benchmark performance separately. The payment fix preserves constraints when supplied. Timely and reliable use of those constraints is part of item #2.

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

Objectives and tasks support observable criteria such as control of named permanents or a recorded cast. A type-dependent check needs evidence about the current permanent. Missing telemetry leaves the claim unverified. The recorded result settles the game goal. Completed, failed, invalidated, and abandoned are plan endings. Mind & Scoring shows the reason and supporting evidence, and the existing human 0–4 decision ratings remain the only numeric judgment.

Commander environment 6 restores the decision prompt's legal-choice and JSON instructions on Windows. Environment 5 games from affected Windows checkouts can record valid choices as formatting failures, including when Brad had to take over.

Commander environment 7 teaches and validates complete blocker assignments. Review shows attackers and blockers by name and lets the operator assign several blockers to the same creature.

### State between decisions

Commander environment 9 samples XMage's seat-visible `get_game_state` independently of priority. The runtime commits numbered observations, reconciles explicit battlefield requirements on plans, and marks old recall stale. Mind & Scoring shows the current seat revision. Decision attempts record their reasoning revision and distinguish move legality from the freshness of Steve's stated premises. If a stated premise changes, Steve gets a fresh prompt while the opportunity still exists.

XMage owns observations and legal actions. The runtime owns derived facts. Steve owns intent and judgment. The ledger links each derived change and decision to its observations. Memory remains the accumulated experience used when Steve reasons.

The [bridge telemetry patch](MAGIC.md#bridge-build) buffers up to 256 ordered state transitions paired with `BridgeLogEntry` events (`get_game_state(snapshot_id, include_transitions=true)`) and reports `transitions_truncated` + `earliest_transition_snapshot_id` on overflow (`107/107` Java tests); live XMage integration validation of transitions, commander tax/damage, attachments, and floating mana remains next before Workshop evidence-loop completion. Keep environment 9 runs separate from earlier baseline results.

### Current replay and planning tools

Environment 12 records memory citations. Commander environment 13 records shadow task scheduling and task dependencies. Mind & Scoring replays each decision from its own records. The separate Planner shows the live ledger. Setup offers **Latest** and **Empty** memory conditions.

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
