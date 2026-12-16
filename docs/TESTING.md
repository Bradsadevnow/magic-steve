# Testing

Use Node.js 24 and install the locked dependencies with `npm ci`. Run `npm test` from the repository root. The integration tests need permission to bind localhost ports. [Package scripts](../package.json) · [Chat integration](../tests/chat-integration.test.mjs) · [Governance tests](../tests/governance-guards.test.mjs)

| Change | Focused check | What still needs a live check |
| --- | --- | --- |
| Chat or turn contracts | `node --test tests/chat-integration.test.mjs tests/streaming.test.mjs` | Provider account access and model output quality |
| Memory and consolidation | `node --test tests/governance-guards.test.mjs tests/magic-evidence.test.mjs` | Real-data consolidation |
| The cockpit layout or Steve's dock | `node --test tests/cockpit.test.mjs tests/steve-dock.test.mjs` | How the dock looks at your window size, and a live game handing Table talk forward |
| Table readability and decision feedback | `node --test tests/decision-feedback.test.mjs tests/cockpit.test.mjs tests/magic-runtime.test.mjs tests/magic-situation.test.mjs tests/magic-scores.test.mjs tests/memory-inspector.test.mjs tests/planner-feed.test.mjs` | Browser layout, pointer interaction, and live XMage play. Isolated tests cover turn/priority projection between decisions, stack order/hover, combat groups, held drafts, failed saves, history editing and game/decision identity across delayed replies. |
| Rules, card catalog, card and rules tools, the RULES block | `node --test tests/rules-catalog.test.mjs tests/tools-runtime.test.mjs` | A game dealt with **📜 Rules on the table** on; how the catalog's ranking reads for real deck questions |
| Workshop | `node --test tests/workshop.test.mjs tests/cockpit.test.mjs tests/chat-integration.test.mjs` | A live Workshop brew on Gemma, reference downloads, and a Commander game via the actual Bridge JVM |
| Memory inspector, shadow task scheduler, Mind & Scoring pipeline | `node --test tests/memory-inspector.test.mjs tests/scheduler.test.mjs tests/mind-snapshot.test.mjs tests/planner-feed.test.mjs tests/magic.test.mjs` | The 🔮 Memory and 🗓️ Task scheduler screens in the live cockpit after a restart; a real GPT memory-use reading; the scheduler's lanes over a live Commander game |
| Situated domain knowledge (recall, learning from Commander games, examples, frozen batches) | `node --test tests/knowledge-situated.test.mjs tests/knowledge.test.mjs tests/magic-evidence.test.mjs tests/commander-runs.test.mjs tests/deck-memory.test.mjs` | A Commander game on environment 16 (Mind & Scoring's 📚 factors on a live decision), and the first learning pass after a reviewed practice game, read on the Knowledge page |
| Track records (the track-record score, Stats → Track records) | `node --test tests/track-records.test.mjs tests/magic-lessons.test.mjs tests/magic-runtime.test.mjs tests/deck-memory.test.mjs tests/cockpit.test.mjs` | The section against the live endpoint after a restart, at your window size |
| Stats, deck tools | `node --test tests/magic-stats.test.mjs tests/deck-tools.test.mjs tests/tools-runtime.test.mjs` | How Stats reads with many games; whether Gemma fills the `tool` field in a long chat |
| Post-review memory and the memory constellation | `node --test tests/governance-guards.test.mjs tests/memory-sleep.test.mjs tests/cockpit.test.mjs` | A scoped learning pass after review, using isolated data |
| The Magic table (`server/magic/`) and its rungs | `node --test tests/magic.test.mjs tests/magic-lessons.test.mjs tests/magic-planning.test.mjs tests/magic-runtime.test.mjs tests/magic-memory.test.mjs tests/governance-guards.test.mjs tests/cockpit.test.mjs` | A live game: `run-steve-vs-cpu.sh 1 baseline 0.2` against the XMage server ([MAGIC.md](MAGIC.md)). Bump `TABLE_ENV_VERSION` if the primer, rendering, legality or fallbacks changed. |
| Agent documentation | `python3 tools/check_docs.py` and `git diff --check` | Whether each claim accurately reflects its source |

Tests that need app state use temporary workspaces. Keep provider fakes and synthetic fixtures out of Steve's actual `data/`. For provider checks, use a synthetic prompt and report precisely which API path ran. See [local-data rules](../AGENTS.md#house-rules) and [security boundaries](SECURITY.md).

## Commander environment verification

`node --test tests/commander-runs.test.mjs` covers the selected batch mode, frozen prompts and recall settings, memory and knowledge revision pins across games, and stopping at a game boundary. Full suite after the batch change: 307 passed.

The isolated suite passed **307 tests** after the feedback attribution and observation gap fixes on base `f7badd5`. The 307-test checkpoint used Commander environment 16 and legacy Table environment 12. The earlier 315-test pass covered the first Table and dock editor before Coach & Score and the newer Commander changes. Tests use isolated data. On Windows, use `npm.cmd test` if the PowerShell shim is blocked.

- Run `node --test tests/magic-situation.test.mjs tests/magic-runtime.test.mjs tests/cockpit.test.mjs` for isolated observation ordering and duplicate handling, seat privacy, Lathril leaving between choices without a model call, and reconsideration of a legal move after its premise changes.
- Run `node --test tests/magic.test.mjs tests/commander-runs.test.mjs tests/deck-memory.test.mjs tests/workshop.test.mjs` for Windows prompt formatting, blocker validation, pinned setup, deck scope, Brew catalog grounding, situated recall, and continuing Brew after a save.
- Run `node --test tests/magic-matrix.test.mjs` for the 10-scenario decision routing, situated recall filtering, safe monolithic fallback, and modular vs monolithic A/B comparison matrix.
- Run the full `npm test` suite for release verification. The December 14 environment 9 checkpoint passed 278 tests. The recorded menace position was also replayed against live Gemma with the earlier blocker fix. This confirms the model's submitted pairs, while the coaching-path test exercises execution against a fake bridge.
- The isolated environment 9 XMage shakedown verified an opponent-driven removal, a new seat revision, and plan invalidation before another model call. Environment 13 Mind & Scoring was checked against a real recorded game. Live named multi-block coaching and browser inspection of a populated freshness transition remain open.

## Recall rehearsal

Run `node --env-file=.env.local scripts/run-recall-rehearsal.mjs 3` for three live rounds of the name and subject-change cases. Each trial runs Steve's normal turn in a fresh temporary store seeded with synthetic facts. Each trial calls OpenAI for appraisal and composition. The report lists appraisal clues, the facts sent to composition, and whether the answer matched. The appraisal check can mark ambiguous wording for review. Compare repeated results before changing prompts or ranking. This setup exercises keyword recall and uses exact normalized answers, so use other checks for semantic ranking and open-ended dialogue. [Rehearsal script](../scripts/run-recall-rehearsal.mjs)

## Recall probes on Steve's real memory

Run `node --env-file-if-exists=.env.local tools/recall-probe.mjs --runs 10` to send each probe in `data/recall-probe/probes.json` (git-ignored, since its patterns name Steve's memories) as a real chat turn to a throwaway copy of Steve: his database is copied read-only with `VACUUM INTO`, and each probe gets a fresh copy served on port 3747, so recently used memories in one probe never lower another's. A probe can set a mood, require patterns among the recalled memories or in the reply, require a memory that came through a link, or be a quiet negative control that is logged, not graded. Each probe opens a fresh chat on its copy unless it sets `carryOver: true`. `--ref <commit>` runs the server code from a git commit, and `--port` lets two probes run side by side, to compare a change with what came before. Results are saved under `data/recall-probe/runs/`; `--report <file>` prints one again and `--only a,b` runs some probes. A probe with `messages` instead of `message` is a conversation in one chat: its checks grade the last turn, `everyTurn` patterns must be recalled on every turn, and the report shows how many of a turn's memories repeat from the turn before. `--tuning <file.json>` overrides any of the recall numbers in `RECALL_TUNING` for that run, and the report shows how many memories the modifiers pushed out per turn and how far they lifted the picks. The first baseline (2026-12-08) covers direct, indirect, emotional, associative and identity recall and a negative control; 2026-12-09 added feeling-in-the-words probes, a feeling without a topic, a deliberate revisit and a six-turn boxing conversation. [Probe tool](../tools/recall-probe.mjs)

## Decision replays

Run `node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-decisions.mjs --scenarios <file.json> --out <folder>` to ask recorded Commander decisions again on the local model under each condition: deck memory (`--memory empty,recorded`, or a revision number, or `latest`) × recall (`--recall situated,semantic`) × prompt (`--prompt modular,monolithic`), with `--repeats` for sampling noise. With empty memory, recall is not varied, so the default grid is six conditions. The prompt is the recorded one with only its recalled lessons swapped (recall runs once per memory and recall style, so both prompt styles see the same lessons) and the game's coaching removed. A scenarios file lists `{id, game, n, correct, why, relevant_memories}`; `correct` holds the acceptable moves, written before the run. `--game <id> --decisions 2,3` replays without a key. `--model <name>` asks another model Unsloth serves (Studio's **Switch model by request** must be on to reach one that isn't loaded), and `--brain openai` asks the configured OpenAI model; each result records the model. Each decision is drawn again by the current renderer from the recorded state, with the recorded recent turns repaired; `--as-recorded` sends the text the game showed. The tool opens Steve's database read-only and creates a disposable database and state directory for the worker. Results live in a separate experiment folder. `results.jsonl` keeps every prompt, reply, recalled memory and score; `summary.md` counts right, wrong and legal answers, prompt tokens, and the roadmap's replay table per condition. `--memories 1,4` compares how many recalled memories a decision shows; recent turns and domain knowledge come from the recording, so their caps can't be varied. A scenario's `"split"` (`tune` or `held`) lets `--split` run one half, and `--prompt` also takes a path to a module library `.json` as a condition. [Replay tool](../tools/replay-decisions.mjs), [tests](../tests/replay-decisions.test.mjs)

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

Run `node --test tests/magic-mana-payment.test.mjs` for payment preservation at the Warden boundary, live-source checks, cancellation evidence, and retry behavior. The strict initial scope is fixed printed costs, a clear mana pool and untapped basic lands with a single mana ability. Fixed-cost casts can include `mana_plan` and `auto_tap: false`. Verify the requested, validated, authorized, transmitted and observed stages in **Mind & Scoring → WireSteve**.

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

#### Turn-five policy and feasibility matrix

Run `tools/replay-turn5-matrix.mjs` to replay frozen Decisions `#64–66` (and `#75` blocker-scope resolution) of `2026-12-16_18-06-26_knowledge` across five independently attributable arms (`A_control`, `B_turn_feasibility`, `C_policy_semantics`, `D_payment_guidance`, `E_combined`). Source game records remain read-only; results write to `data/magic/experiments/` or `--out`.

```powershell
node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-turn5-matrix.mjs --brain local --repeats 1
node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local tools/replay-turn5-matrix.mjs --brain openai --repeats 3
```

December 16 verification: `local:gemma-4-E4B-it-GGUF` passed `20/20` parsed and legal replies across the five arms, with `auditPolicyCompliance` recording `HOLD` on omitted payments. On `openai:gpt-5.6-terra` (`turn5-item2-3340e0ce`, 3 repeats/arm), `B` fixed `#66` land-drop feasibility (`0/3` → `3/3`), `C` fixed `#65`/`#75` WireSteve policy `MATCH` (`0/3` → `3/3`), `D` moved pinned-policy explicit basic-land `mana_plan` from `0/3` → `2/3`, and `E_combined` achieved `3/3` `#65`/`#75` `MATCH`, `3/3` `#66` feasible lines, `2/3` chained explicit basic-land `mana_plan`, and `HOLD` disposition on the `1/3` omission. [Turn-5 matrix tool](../tools/replay-turn5-matrix.mjs) · [Control-plane tests](../tests/wiresteve-control-plane.test.mjs)
