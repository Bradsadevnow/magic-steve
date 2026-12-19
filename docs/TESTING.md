# Testing

Use Node.js 24 and install the locked dependencies with `npm ci`. Run `npm test` from the repository root. The integration tests need permission to bind localhost ports. [Package scripts](../package.json) · [Chat integration](../tests/chat-integration.test.mjs) · [Governance tests](../tests/governance-guards.test.mjs)

| Change | Focused check | What still needs a live check |
| --- | --- | --- |
| Chat or turn contracts | `node --test tests/chat-integration.test.mjs tests/streaming.test.mjs` | Provider account access and model output quality |
| Memory and consolidation | `node --test tests/governance-guards.test.mjs tests/magic-evidence.test.mjs` | Real-data consolidation |
| The cockpit layout or Steve's dock | `node --test tests/cockpit.test.mjs tests/steve-dock.test.mjs` | How the dock looks at your window size, and a live game handing Table talk forward |
| Table readability and decision feedback | `node --test tests/decision-feedback.test.mjs tests/cockpit.test.mjs tests/magic-runtime.test.mjs tests/magic-situation.test.mjs tests/magic-scores.test.mjs tests/memory-inspector.test.mjs tests/planner-feed.test.mjs` | Browser layout, pointer interaction, and live XMage play. Isolated tests cover turn/priority projection between decisions, stack order/hover, combat groups, held drafts, failed saves, history editing and game/decision identity across delayed replies. |
| Rules, card catalog, card and rules tools, the RULES block | `node --test tests/rules-catalog.test.mjs tests/tools-runtime.test.mjs` | A game dealt with **📜 Rules on the table** on; how the catalog's ranking reads for real deck questions |
| Workshop | `node --test tests/workshop.test.mjs tests/card-pool.test.mjs tests/brew-admission.test.mjs tests/pool-browser.test.mjs tests/considering.test.mjs tests/mana.test.mjs tests/experiments.test.mjs tests/cockpit.test.mjs tests/chat-integration.test.mjs` | A live Workshop brew on Gemma, reference downloads, and a Commander game via the actual Bridge JVM |
| Memory inspector, shadow task scheduler, Mind & Scoring pipeline | `node --test tests/memory-inspector.test.mjs tests/scheduler.test.mjs tests/mind-snapshot.test.mjs tests/planner-feed.test.mjs tests/magic.test.mjs` | The 🔮 Memory and 🗓️ Task scheduler screens in the live cockpit after a restart; a real GPT memory-use reading; the scheduler's lanes over a live Commander game |
| Situated domain knowledge (recall, learning from Commander games, examples, frozen batches) | `node --test tests/knowledge-situated.test.mjs tests/knowledge.test.mjs tests/magic-evidence.test.mjs tests/commander-runs.test.mjs tests/deck-memory.test.mjs` | A Commander game on environment 16 (Mind & Scoring's 📚 factors on a live decision), and the first learning pass after a reviewed practice game, read on the Knowledge page |
| Track records (the track-record score, Stats → Track records) | `node --test tests/track-records.test.mjs tests/magic-lessons.test.mjs tests/magic-runtime.test.mjs tests/deck-memory.test.mjs tests/cockpit.test.mjs` | The section against the live endpoint after a restart, at your window size |
| Stats, deck tools | `node --test tests/magic-stats.test.mjs tests/deck-tools.test.mjs tests/tools-runtime.test.mjs` | How Stats reads with many games; whether Gemma fills the `tool` field in a long chat |
| Post-review memory and the memory constellation | `node --test tests/governance-guards.test.mjs tests/memory-sleep.test.mjs tests/cockpit.test.mjs` | A scoped learning pass after review, using isolated data |
| The Magic table (`server/magic/`) and its rungs | `node --test tests/magic.test.mjs tests/magic-lessons.test.mjs tests/magic-planning.test.mjs tests/magic-runtime.test.mjs tests/magic-memory.test.mjs tests/governance-guards.test.mjs tests/cockpit.test.mjs` | A live game: `run-steve-vs-cpu.sh 1 baseline 0.2` against the XMage server ([MAGIC.md](MAGIC.md)). Bump `TABLE_ENV_VERSION` if the primer, rendering, legality or fallbacks changed. |
| Agent documentation | `python3 tools/check_docs.py` and `git diff --check` | Whether each claim accurately reflects its source |

Tests that need app state use temporary workspaces. Keep provider fakes and synthetic fixtures out of Steve's actual `data/`. For provider checks, use a synthetic prompt and report precisely which API path ran. See [local-data rules](../AGENTS.md#house-rules) and [security boundaries](SECURITY.md).

## Environment verification

`node --test tests/commander-runs.test.mjs` covers the selected batch mode, frozen prompts and recall settings, memory and knowledge revision pins across games, and stopping at a game boundary. Full suite after the batch change: 307 passed.

For automatic Workshop filing, the Setup suite covers practice and benchmark batch flags, retrieval calibration, and stock precon routing. The temporary-server test in `tests/chat-integration.test.mjs` verifies that a finished loss appears once in the deck’s extraction queue even if repeated recap requests fail.

The combat overlay fixture in `tests/cockpit.test.mjs` checks separate paths for two same-name blockers, a named planeswalker defender, a missing endpoint, and clearing older arrows when the current observation reports empty combat.

Run `node --test tests/planner-audit.test.mjs tests/planner-feed.test.mjs tests/workshop.test.mjs tests/cockpit.test.mjs` for the shared Planner timeline and Table replay. The fixtures cover stable replay selection during reconnect, exact ledger and observation matching, missing historical fields, retry and conflict surfacing, and a new game recording the Warden receipt and bridge response against its original choice.

The cockpit replay fixtures check that Planner targets the most recently focused idle Game Table, forwards the loaded board without fetching it again, and leaves other screens and live games alone. They also cover late replies, missing snapshots, and restoring the latest live state when replay ends.

December 17, 2026. The full Node suite passed 360 tests. A separate Chrome check on an isolated server used the archived Jund win to verify #42 and #115, the final Active plan above the pinned historical intent, the board update in an already open idle Table, and **Return to live game**. Live capture of the expanded Planner execution evidence in an XMage match remains open.

The cast-from-exile fixture in `tests/magic.test.mjs` covers Ragavan’s observed bridge shape, including an `activate` choice carrying a cast ability. It checks the prompt, ID-based submission through Warden to a scripted bridge, and the follow-up cast prompt. Resolving a stolen spell in live XMage remains a separate check.

The isolated suite passed **307 tests** after the feedback attribution and observation gap fixes on base `f7badd5`. The 307-test checkpoint used Commander environment 16 and legacy Table environment 12. The earlier 315-test pass covered the first Table and dock editor before Coach & Score and the newer Commander changes. Tests use isolated data. On Windows, use `npm.cmd test` if the PowerShell shim is blocked.

- Run `node --test tests/magic-situation.test.mjs tests/magic-runtime.test.mjs tests/cockpit.test.mjs` for isolated observation ordering and duplicate handling, seat privacy, Lathril leaving between choices without a model call, and reconsideration of a legal move after its premise changes.
- Run `node --test tests/magic.test.mjs tests/commander-runs.test.mjs tests/deck-memory.test.mjs tests/workshop.test.mjs` for Windows prompt formatting, blocker validation, pinned setup, deck scope, Brew catalog grounding, situated recall, and continuing Brew after a save.
- Run `node --test tests/magic-planning.test.mjs` for the planning ledger. It covers endings passed to children, an orphan from an older ledger closed before an answer is checked (the Urza Tron jam of game `2026-12-17_15-26-42`), a failed planning call held until a new turn or change, and land mana read from rules text (Tron, duals, unseen conditions, missing colors).
- Run `node --test tests/knowledge-scope.test.mjs tests/recall-scoring.test.mjs` for environment 24's knowledge gate on a populated synthetic library (never Steve's store): own and opponent archetype matches and misses, Commander vs Modern, an unknown opponent getting only opponent-independent lessons, one deck vs archetype-wide, themes, phase and decision type, a lesson under the score floor, scopes written from evidence and held when wider than it, scope storage and revert on a temporary database, decision typing from XMage's prompts, and deck memory gated by the opponent archetype it was learned against.
- Run `node tools/seed-modern-decks.mjs <lists.json>` (a dry run) before seeding Modern lists: it checks every card's Modern legality and XMage support and names duplicates. Add `--write` only after a snapshot.
- Run `node --test tests/magic-matrix.test.mjs` for the 10-scenario decision routing, situated recall filtering, safe monolithic fallback, and modular vs monolithic A/B comparison matrix.
- Run the full `npm test` suite for release verification. The December 14 environment 9 checkpoint passed 278 tests. The recorded menace position was also replayed against live Gemma with the earlier blocker fix. This confirms the model's submitted pairs, while the coaching-path test exercises execution against a fake bridge.
- The isolated environment 9 XMage shakedown verified an opponent-driven removal, a new seat revision, and plan invalidation before another model call. Environment 13 Mind & Scoring was checked against a real recorded game. Live named multi-block coaching and browser inspection of a populated freshness transition remain open.

## Recall rehearsal

Run `node --env-file=.env.local scripts/run-recall-rehearsal.mjs 3` for three live rounds of the name and subject-change cases. Each trial runs Steve's normal turn in a fresh temporary store seeded with synthetic facts. Each trial calls OpenAI for appraisal and composition. The report lists appraisal clues, the facts sent to composition, and whether the answer matched. The appraisal check can mark ambiguous wording for review. Compare repeated results before changing prompts or ranking. This setup exercises keyword recall and uses exact normalized answers, so use other checks for semantic ranking and open-ended dialogue. [Rehearsal script](../scripts/run-recall-rehearsal.mjs)

## Recall probes on Steve's real memory

Run `node --env-file-if-exists=.env.local tools/recall-probe.mjs --runs 10` to send each probe in `data/recall-probe/probes.json` (git-ignored, since its patterns name Steve's memories) as a real chat turn to a throwaway copy of Steve: his database is copied read-only with `VACUUM INTO`, and each probe gets a fresh copy served on port 3747, so recently used memories in one probe never lower another's. A probe can set a mood, require patterns among the recalled memories or in the reply, require a memory that came through a link, or be a quiet negative control that is logged, not graded. Each probe opens a fresh chat on its copy unless it sets `carryOver: true`. `--ref <commit>` runs the server code from a git commit, and `--port` lets two probes run side by side, to compare a change with what came before. Results are saved under `data/recall-probe/runs/`; `--report <file>` prints one again and `--only a,b` runs some probes. A probe with `messages` instead of `message` is a conversation in one chat: its checks grade the last turn, `everyTurn` patterns must be recalled on every turn, and the report shows how many of a turn's memories repeat from the turn before. `--tuning <file.json>` overrides any of the recall numbers in `RECALL_TUNING` for that run, and the report shows how many memories the modifiers pushed out per turn and how far they lifted the picks. The first baseline (2026-12-08) covers direct, indirect, emotional, associative and identity recall and a negative control; 2026-12-09 added feeling-in-the-words probes, a feeling without a topic, a deliberate revisit and a six-turn boxing conversation. [Probe tool](../tools/recall-probe.mjs)

## Decision replays

Run `node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs --scenarios <file.json> --out <folder>` to ask recorded Commander decisions again on the local model under each condition: deck memory (`--memory empty,recorded`, or a revision number, or `latest`) × recall (`--recall situated,semantic`) × prompt (`--prompt modular,monolithic`), with `--repeats` for sampling noise. With empty memory, recall is not varied, so the default grid is six conditions. The prompt is the recorded one with only its recalled lessons swapped (recall runs once per memory and recall style, so both prompt styles see the same lessons) and the game's coaching removed. A scenarios file lists `{id, game, n, correct, why, relevant_memories}`; `correct` holds the acceptable moves, written before the run. `--game <id> --decisions 2,3` replays without a key. `--model <name>` asks another model Unsloth serves (Studio's **Switch model by request** must be on to reach one that isn't loaded), and `--brain openai` asks the configured OpenAI model; each result records the model. For local models, `--thinking on|off` sets Unsloth's thinking switch, `--max-tokens N` the reply cap, and `--reasoning-effort low|medium|high` sends `reasoning_effort` (gpt-oss); each changes the recorded model name. Each decision is drawn again by the current renderer from the recorded state, with the recorded recent turns repaired; `--as-recorded` sends the text the game showed. The tool opens Steve's database read-only and creates a disposable database and state directory for the worker. Results live in a separate experiment folder. `results.jsonl` keeps every prompt, reply, recalled memory and score; `summary.md` counts right, wrong and legal answers, prompt tokens, and the roadmap's replay table per condition. `--memories 1,4` compares how many recalled memories a decision shows; recent turns and domain knowledge come from the recording, so their caps can't be varied. A scenario's `"split"` (`tune` or `held`) lets `--split` run one half, and `--prompt` also takes a path to a module library `.json` as a condition. [Replay tool](../tools/replay-decisions.mjs), [tests](../tests/replay-decisions.test.mjs)

Run `node tools/scorecard.mjs data/magic/games [prefix ...]` to score whether a model can drive the harness. It reads finished game records only and groups them by model and environment. Layers: **interface** (first-try valid decisions, planning calls that succeed, ops rejected), **recovery** (the same invalid reply or rejected op sent again), **executive** (what was established, strategies without a why, turns with more than one strategy), **continuity** (active plans and strategies that survive a planning call), **operational** (`serves` validity, including claims that name a goal or strategy instead of a plan or task; ready-task uptake; policy contradictions; divergences; verified tasks), **grounding** (a proxy: ids he cites that weren't visible to him; it doesn't catch a wrong read of a visible card), **domain** (wins, unused shockland life) and **performance** (latency and prompt tokens per call). The GPT baseline (2026-12-18, environment 34, 14 games) is 99% first-try valid decisions, 98% planning calls succeeding, and 65% continuity. [Scorecard](../tools/scorecard.mjs)

To have GPT rewrite the decision prompt, run `tools/rewrite-prompt.mjs --results <tune run>/results.jsonl --scenarios <file> --out <candidate.json>`. It sends the editable modules and the tune scenarios (answer key, his answers and reasons) and writes a candidate library beside them; results from a `held` scenario stop it. Edits that drop an answer key, exceed 1,500 characters a module or touch a fixed module are refused, and multi-word card names are flagged. Score the candidate with `--split held --prompt modular,<candidate.json>`. The live `server/magic/prompts/decision-modules.json` is only changed by copying a candidate over it. [Rewrite tool](../tools/rewrite-prompt.mjs)

In **Stats → Experiments**, **Inspect the one-land keep** opens the recorded Decision #3 and memory #136 in ThoughtRoute. **Replay on GPT** runs three trials in each of six arms at #3: control, executor memory cap 4→20, separate procedure/entity lanes, corrected planning trigger, mana feasibility, and all four together. Decision #4 checks the corrected planner's first operational stop from the recorded observation stream. The replay follows the recorded trajectory, so an experimental mulligan does not change the later hand. The checkpoint replays the planning trigger and a board-and-ledger planner prompt. The recorded shared-knowledge text remains fixed for the executor. The extra applicability gate used by the current live recall path is outside this matrix.

The exact 2026-12-16 first executor system message is missing, so the matrix reports a reconstructed control. New Commander turns capture the initial system message. Each trial records its observation, pins, settings, changed prompt sections and actual messages sent. Stats shows model errors separately from keep and mulligan counts. The CLI equivalent is:

```powershell
node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs --game 2026-12-16_16-00-08_knowledge --decisions 3,4 --opening-matrix --repeats 3 --brain openai --model gpt-5.6-terra
```

From Commander Setup, **Recorded games** opens the Stats replay picker. Pick a game and decision and select **Replay recorded prompt** to make three executor calls with the captured first messages, original legal choices and recorded model. Every recorded decision is inspectable. Exact replay requires captured messages and seat state. The CLI version uses `--recorded-decision` with the game, decision and model flags.

For executor-only replay with edited messages, use `--decision-prompt <file.json>` with `{"user":"replacement prompt"}` and optionally `"system"`. The source decision supplies the unchanged message, visible state and legal choices. Supply a system message if the original wasn't captured. Results default to a unique directory under `data/magic/experiments/` and are listed in Stats. Files in a custom output directory remain available to the CLI. [Replay tool](../tools/replay-decisions.mjs), [replay tests](../tests/replay-decisions.test.mjs)

## Manual checks

Check the cockpit at `http://127.0.0.1:3740/controls` in the in-app browser or an ordinary one. The in-app pane can appear frozen when idle. Reload for edits under `public/` and restart after edits under `server/`. On Windows, the launcher checks for an existing Magic Steve process on 3740 and restarts it. [Launcher](../Start%20Steve.bat)


### Strict mana payment

Run `node --test tests/magic-mana-payment.test.mjs` for payment preservation at the Warden boundary, live-source checks, cancellation evidence, and retry behavior. Since environment 49 the scope is fixed printed costs, a clear mana pool and untapped sources with exactly one fixed `{T}: Add` ability (lands, rocks, creatures that can tap); `node --test tests/env49-mana-sources.test.mjs` covers Brad's acceptance list and the #24 replay. Fixed-cost casts can include `mana_plan` and `auto_tap: false`. Verify the requested, validated, authorized, transmitted and observed stages in **Mind & Scoring → WireSteve**.

Run `node --test tests/mode-choice.test.mjs` for "choose one or more" mode loops (environment 50): what is chosen, what Done does, modes that only hit his own permanents, and a required target that is only his own.

December 16 live check used separate Freeform XMage fixtures with Marwyn and Wirewood Channeler. A strict four-Forest cast resolved, the four named lands tapped in order, and Marwyn remained untapped. A deliberately incomplete bridge call tapped one Forest, cancelled, then returned Channeler to hand and restored the land and mana pool. The incomplete call went directly to the bridge to exercise rollback after consumption. Magic Steve normally rejects a known incomplete plan before sending it.

#### Local Gemma / Unsloth payment smoke

December 16, 2026. Ran `gemma-4-E4B-it-GGUF` through local Unsloth Studio at `http://127.0.0.1:8888/v1`, using Node.js 24, temperature 0.2 and thinking disabled. Used separate Freeform XMage tables, temporary records and a passive Swamp-only opponent. All model calls went to Unsloth.

| Game | Setup | Result |
| --- | --- | --- |
| `2026-12-16_19-34-17_planning` | Gemma piloted from the opening choice | Turn-12 win, 129 stops, 44 executor calls. The required payment position never occurred. |
| `2026-12-16_19-34-42_planning` | Scripted opening to the target position with a soft Marwyn preservation objective | Turn-8 win, 51 stops, 11 executor calls. Gemma omitted explicit payment on both eligible casts. At #1, O3–O6 show three Forests and Marwyn tapped with the fourth Forest available. |
| `2026-12-16_19-36-31_planning` | Scripted opening with an explicit strict-payment directive | Turn-7 win, 44 stops, 10 executor calls. Gemma omitted the fields at #1. At #10 and #25, it used `p3,p4,p26,p28` with `auto_tap: false`. WireSteve matched all payment stages. Resolution observations O58 and O119 show Channeler on the battlefield with Marwyn untapped. |

An earlier strict attempt exposed the timed bridge wrapper dropping `readChoice` and `readObservation`. The fix forwards both to Warden. The regression test now exercises `playGame` as well as standalone Warden fulfillment.

Raw records were written to temporary folders `steve-gemma-game-F01m6l`, `steve-gemma-game-Oo38eI`, and `steve-gemma-game-0OzmX9`, respectively. To repeat the targeted smoke, start with untapped Marwyn and four basic lands in play with Channeler castable. Give the cast decision to the local pilot. Compare its raw JSON and WireSteve payment stages to the resolved battlefield, and record any omissions separately from game outcomes.

**325 Node tests passed.** Browser layout and automatic policy-driven payment remain unverified. [Payment tests](../tests/magic-mana-payment.test.mjs) · [Audit queue](COMMANDER-ROADMAP.md#elven-empire-loss-audit-queue)

### Grounded Workshop learning

The deck-memory integration test exercises the path from a Workshop game archive to proposal review. It covers Command Tower contradicting a false structured premise, an unanchored decision, prose that contradicts the board despite a valid structured check, rejection of legacy ungrounded pending proposals, and a checked hypothesis surviving an immutable revision with decision-type filtering.

The same fixture sends both model requests through the OpenAI adapter against a fake endpoint that enforces the JSON-mode message requirement. This covers the candidate extraction call and the grounding review call that runs only when a candidate survives the recorded-fact checks.

The fixture also checks that the reviewer receives the public board and chosen move for the cited decision, including a failed review followed by a retry. Candidate explanations persist across a reload. The cockpit test covers showing the report when no candidates were proposed or none survived.

December 16, 2026. An isolated copy of Elven Empire preserved 106 existing memories at revision 180 and cleared its copied main branch at revision 181. The grounded experiment branch began at revision 0. GPT-OSS 20B proposed the no-early-green explanation again on the focused source loss, and the separate review blocked it. The opening excerpt from win `2026-12-15_22-47-07_knowledge` also yielded zero admissible lessons. No lesson was admitted in either live-model extraction. The synthetic test covers a positive admission with simulated model replies.

Held-out empty-memory executor control, exact model `unsloth/gpt-oss-20b-GGUF`, temperature 0.2, no planner ledger, no shared knowledge. Two replies for `2026-12-16_16-00-08_knowledge` #3 and two for `2026-12-16_20-49-16_knowledge` #1 were legal. All four chose to mulligan. The single-Swamp replies identified the absence of a first-land cast. On the Forest/Forest/Swamp hand, one reply cited the commander being absent from hand. The keep choices were unscored. An experience-benefit comparison needs an admitted Steve-authored revision and the same held-out inputs.

### Phase II calibration

The one-game Setup batch is `bbd574fa-ab3f-4c45-bcf3-410509807169`. Its run settings pin Commander environment 21, prompt library 1, prompt SHA-256 `e579e79da63549a7b945fc2787cd492226988cc7463a79aa41e34a565d5ec034`, and Unsloth's exact `unsloth/gpt-oss-20b-GGUF` at 0.2. Both seats use the same stock Elven Empire list. See the [calibration protocol](COMMANDER-ROADMAP.md#phase-ii-calibration-game).

The first launch failed before XMage dealt a hand. The Windows launcher could not read the overlay selector after the build moved it from a private scratch directory. Republishing the same hash-verified JAR and selector from the output directory restored access. The retry logged `mage-steve-bridge-4f869043d4ea05fd.jar` and reached real mulligan callbacks. The build now stages both published files beside their destinations so they inherit the directory's Windows permissions.

### Setup and numeric recovery

December 16, 2026. Ran the exact Unsloth ID `unsloth/gpt-oss-20b-GGUF` through the Setup runner and shared game runtime with isolated live XMage tables. Scripted openings reached Numa's numeric callback without using a model. Auto game `2026-12-16_22-19-59_knowledge` sent amount 1 after a model retry. Coaching game `2026-12-16_22-20-12_knowledge` sent amount 3 on the first response after fixture approval. XMage advanced to priority in both. The fixture stopped the two games after the target callback. They persisted to the Stats catalog and matched on model, endpoint, environment, prompt bundle and other pinned settings. The test used Freeform tables and a passive opponent. Browser interaction and a full stock Commander game remain unverified.

The [play-loop tests](../tests/magic.test.mjs) exercise a valid numeric reply, two invalid replies followed by a legal minimum, missing bounds, a bridge refusal, and a recurring numeric choice even when its sequence increases. The full Node suite passed 327 tests, including the strict-payment regressions. Two OSS replays of Decision #2 from the earlier loss showed black or green in both prompts. Both replies were legal, with inconsistent reasoning about the hand.

### Launcher and loss audit fixtures

December 16, 2026. Used the real Commander launcher with isolated Freeform games, unique test seats, and zero model calls. JVM class-load logs showed the bridge using `mage-steve-bridge-4f869043d4ea05fd.jar` from Magic Steve's build directory. The upstream checkout and Steve's stored games were read-only during verification. Java reported a Windows ZIP cleanup error after emitting classes. The build completed and the emitted classes ran in all three fixtures.

| Fixture | Observed result |
| --- | --- |
| Jaspera payment | The unpatched run reached turn three with Elvish Mystic, Forest, Jungle Hollow and Jaspera Sentinel untapped. Masked Admirers remained on the stack while sequence 86 advanced to 445 and the bridge retried the same failed payment. The patched launcher reached the same four permanents on turn three. The same cast advanced from sequence 99 to 104 in five transitions, with the spell back in hand, the sources untapped, an empty stack and a fresh priority prompt. |
| Trigger ordering | Casting Sylvan Messenger while controlling Marwyn opened the trigger-order choice. The patched bridge returned Marwyn's Elf-entry counter and Messenger's reveal-four rules with their source names and distinct choice IDs. |
| Lethal combat | The passive seat took lethal damage from the CPU. `END_GAME_INFO` recorded -2 life and the engine returned `player_dead` with the opponent as winner. The last decision view showed 5 life, demonstrating why its sequence is insufficient evidence of terminal life. |

The exact historical board, memory provenance and limits are in the [recorded-loss audit](COMMANDER-ROADMAP.md#read-only-verification-of-the-recorded-loss). The full Node suite passed 329 tests, including the recorded four-card keep, stale terminal board, and strict-payment regressions.

#### Turn-five policy and feasibility matrix

Run `tools/replay-turn5-matrix.mjs` to replay frozen Decisions `#64–66` (and `#75` blocker-scope resolution) of `2026-12-16_18-06-26_knowledge` across five independently attributable arms (`A_control`, `B_turn_feasibility`, `C_policy_semantics`, `D_payment_guidance`, `E_combined`). Source game records remain read-only; results write to `data/magic/experiments/` or `--out`.

```powershell
node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-turn5-matrix.mjs --brain local --repeats 1
node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-turn5-matrix.mjs --brain openai --repeats 3
```

December 16 verification: `local:gemma-4-E4B-it-GGUF` passed `20/20` parsed and legal replies across the five arms, with `auditPolicyCompliance` recording `HOLD` on omitted payments. On `openai:gpt-5.6-terra` (`turn5-item2-3340e0ce`, 3 repeats/arm), `B` fixed `#66` land-drop feasibility (`0/3` → `3/3`), `C` fixed `#65`/`#75` WireSteve policy `MATCH` (`0/3` → `3/3`), `D` moved pinned-policy explicit basic-land `mana_plan` from `0/3` → `2/3`, and `E_combined` achieved `3/3` `#65`/`#75` `MATCH`, `3/3` `#66` feasible lines, `2/3` chained explicit basic-land `mana_plan`, and `HOLD` disposition on the `1/3` omission. [Turn-5 matrix tool](../tools/replay-turn5-matrix.mjs) · [Control-plane tests](../tests/wiresteve-control-plane.test.mjs)
