# Handoff

Updated December 14, 2026. Resume in the **Magic Steve** checkout on branch `magic-steve`. From the parent Steve repo, open `local-forks/magic-steve`. Read [AGENTS.md](../AGENTS.md) and the [Commander learning roadmap](COMMANDER-ROADMAP.md).

## Current state

Last updated: 2026-12-14

**Commander environment 9** is implemented in the working tree. Legacy table games use environment 8. Preserve the existing work in progress and restart via [Start Steve.bat](../Start%20Steve.bat) before dealing with the new server code. The launcher uses port 3740 and starts XMage on 17171 if needed. The bridge normally serves on 19000. This checkpoint left the existing live table untouched.

| Area | Current implementation |
| --- | --- |
| Commander Setup | Stock precons and saved Workshop lists, two seats, 40 life, model and pilot settings, Deal One, Run Batch, Stop After This Game, and Duplicate Setup. Setup automatically pins the latest saved memory for Steve's deck on the main branch, or uses empty deck memory. |
| Workshop | Persistent Brew, validated draft edits, immutable list saves, deck arts and list analytics, incremental training from new conversation turns, scoped memory recall, and snapshot/rollback in Deck Memory. New saves carry no generated playbook. |
| Table review | Named multi-block assignments, menace checks, Windows-compatible JSON decision instructions, and plan endings with evidence alongside the operator's 0–4 ratings. |
| Mind & Scoring | Current seat revision, Live Recall keyed by planning or decision prompt, 7-factor situated recall score breakdown chips, tunable recall weights, `situated`/`semantic` recall toggle, `modular`/`monolithic` prompt toggle (`/api/magic/recall-config`), injection text, retrieval diagnostics and provenance, and separate legality and freshness in Prompt & Raw. |
| Memory & Brew grounding | Brew extraction validates card claims against catalog Oracle text (`groundBrewProposals`), flags multi-card interactions for human review (`uncertain_interaction`), keeps untested hypotheses/instructions at `0.45` confidence with independent `evidence_status` (`untested_hypothesis` vs `untested_instruction`), classifies deck memories as `about: 'deck'` on `main` (with **Delete deck memories** clear button), and pins `recall_config` and `prompt_mode` at match start. |
| State during play | `situation.mjs` samples the bridge between decisions. `observations.jsonl` records seat revisions and deterministic changes. An explicitly required permanent leaving can invalidate a plan without inference. A changed stated premise can trigger reconsideration of a still-legal move. |

See the [operator guide](MAGIC.md), [state contract](ARCHITECTURE.md#commander-observations-and-decisions), and [testing guide](TESTING.md#commander-environment-9).

## Verification

| Check | Evidence |
| --- | --- |
| Environment 9 isolated suite | 278 tests passed. The Lathril replay closed an activation plan and marked recall stale before a new decision, with zero extra model calls. A life-total replay reconsidered a still-legal move. Duplicate and older samples and the opposing hand were covered in [the situation tests](../tests/magic-situation.test.mjs). |
| Bridge read-only check | The running bridge returned a seat snapshot and omitted the opposing hand. The Table was waiting at Declare Blockers during the sample. An opponent-driven transition was not observed in that check. |
| Gemma combat replay | In Elven Empire game `2026-12-14_21-46-01_knowledge`, decision 58 originally assigned Elvish Mystic alone to Abomination of Llanowar. With the blocker prompt fix, Gemma returned both Elvish Mystic and Lys Alana Scarblade on the first reply. A scripted coaching game verified the named assignments and bridge arguments. |
| Windows output regression | A prior Elven Empire game had six manual decisions after both replies failed parsing. CRLF had dropped the legal-choice and JSON instructions. The test verifies that the Commander prompt retains them with both LF and CRLF inputs. |
| Environment 9 live XMage shakedown | Isolated headless Commander match (`SteveIso` `Isamaru, Hound of Konda` vs `MageIso` removal on port `19002` against `17171`): `MageIso` cast `Go for the Throat` while `SteveIso` had no pending choice, `observations.jsonl` (`O13`, `revision: 13`, `game_seq: 48`, `gap: true`, `causality: "unknown"`) recorded `left_battlefield: ["p4"]`, invalidated `plan1` (`status: "invalidated"`, `by: "engine"`, `verification: "confirmed"`) with 0 model calls before priority returned, and `decisions.jsonl` (`n: 12`, `n: 16`) omitted the invalidated plan. Live `3740` cockpit `Mind & Scoring` rendered cleanly (`active: false, game: null`); live named multi-block coaching and inspecting populated `3740` decision freshness remain open. |
| Earlier Commander baseline | Two authenticated headless smoke games completed. The later ten-game attempt ended after three completed losses at Brad's request, with partial, stalled, and excluded records retained separately. See [the earlier baseline evidence](COMMANDER-ROADMAP.md#step-2-implementation-checkpoint). |
| Situated recall & Brew grounding (2026-12-14) | Audited `Elven Empire (BG)` memories (`r22` preserved in `deck_memory_revisions`; `#56` superseded at `r23` with catalog-verified Prowess of the Fair text; `#57` superseded at `r24` as conditional operator mulligan instruction; `#54–#55`, `#58–#65` lowered to `0.45` `untested_hypothesis`). Added `evidence_status` + `catalog_check_json` schema, eligibility filtering, 7-factor situated ranking + `semantic` control, pinned `recall_config`, and Live Recall tuning/breakdown UI. Verified 73/73 tests across `deck-memory`, `magic-situation`, `magic-runtime`, `magic`, `commander-runs`, `cockpit`, and `memory-snapshots`. |
| Contextual decision prompts (2026-12-14) | Added modular decision prompt library (`server/magic/prompts/decision-modules.json`), structured-field routing with safe monolithic fallback on unknown decision types (`assembleDecisionSystemPrompt`), planning/execution/memory separation, per-module estimated token counts vs backend-reported `measured_prompt_tokens` in `row.prompt_meta`, and `modular` / `monolithic` control toggle in Recall & Prompt Tuning. |
| Deck Memory cleanup & situational matrix (2026-12-14) | Fixed `describeMemory` so deck-scoped memories classify as `about: 'deck'` (centered constellation, no `About you` split), stripped branch UI theater in favor of `main` + **Revision** + **Delete deck memories** (`POST /api/commander/memory/:deckId/clear`), normalized LaTeX arrows (`$\rightarrow$`, `\r`-mangled `ightarrow$`) in `chat-markdown.js`, and added the 10-scenario A/B situational test matrix (`tests/magic-matrix.test.mjs`, 76/76 passing across the 8 Magic/memory suites). |

## Resume from here

1. Keep the current polling limit explicit. The bridge exposes the latest seat snapshot and separate history text. A lossless ordered observation feed would allow replay of intermediate states and direct links to engine events. For now, snapshot differences carry unknown causality.
2. Run a fresh stock Elven Empire baseline under environment 9. Pin the matchup and pilot settings. Brew and train on the unchanged list, replay selected baseline decisions with the trained memory revision, then run the trained batch. Record interruptions, exclusions, retries, and planning and decision tokens. (Verify named multi-block coaching and populated `Mind & Scoring` freshness during/after live play.)
3. Continue version-linked Workshop analytics and evidence review after the controlled comparison. Promotion from a deck into shared knowledge, automated in-game appraisal from observations, and additional Commander seats remain later work.

## Working references

- The earlier experiment records are beside the repo in `../magic-steve-experiments/commander-elven-empire-2026-12-14/`. Keep those out of code changes and use isolated data for new tests.
- The Java bridge checkout and launchers are under `C:\Users\bradl\dev`. Current state work is in Magic Steve's Node checkout.
- The [handoff archive](archive/handoff-sessions.md#magic-steve-handoff-through-december-14-2026) retains the prior session logs and historical implementation notes.
