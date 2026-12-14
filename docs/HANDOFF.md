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
| Mind & Scoring | Current seat revision, Live Recall keyed by planning or decision prompt, injection text, retrieval diagnostics and provenance, and separate legality and freshness in Prompt & Raw. |
| State during play | `situation.mjs` samples the bridge between decisions. `observations.jsonl` records seat revisions and deterministic changes. An explicitly required permanent leaving can invalidate a plan without inference. A changed stated premise can trigger reconsideration of a still-legal move. |

See the [operator guide](MAGIC.md), [state contract](ARCHITECTURE.md#commander-observations-and-decisions), and [testing guide](TESTING.md#commander-environment-9).

## Verification

| Check | Evidence |
| --- | --- |
| Environment 9 isolated suite | 278 tests passed. The Lathril replay closed an activation plan and marked recall stale before a new decision, with zero extra model calls. A life-total replay reconsidered a still-legal move. Duplicate and older samples and the opposing hand were covered in [the situation tests](../tests/magic-situation.test.mjs). |
| Bridge read-only check | The running bridge returned a seat snapshot and omitted the opposing hand. The Table was waiting at Declare Blockers during the sample. An opponent-driven transition was not observed in that check. |
| Gemma combat replay | In Elven Empire game `2026-12-14_21-46-01_knowledge`, decision 58 originally assigned Elvish Mystic alone to Abomination of Llanowar. With the blocker prompt fix, Gemma returned both Elvish Mystic and Lys Alana Scarblade on the first reply. A scripted coaching game verified the named assignments and bridge arguments. |
| Windows output regression | A prior Elven Empire game had six manual decisions after both replies failed parsing. CRLF had dropped the legal-choice and JSON instructions. The test verifies that the Commander prompt retains them with both LF and CRLF inputs. |
| Earlier Commander baseline | Two authenticated headless smoke games completed. The later ten-game attempt ended after three completed losses at Brad's request, with partial, stalled, and excluded records retained separately. See [the earlier baseline evidence](COMMANDER-ROADMAP.md#step-2-implementation-checkpoint). |

## Resume from here

1. Verify an opponent-driven board update in an isolated XMage game under environment 9. Confirm the seat revision advances and a recorded battlefield requirement invalidates the plan before Steve receives another choice. Verify named multi-block coaching live in the same shakedown when possible.
2. Keep the current polling limit explicit. The bridge exposes the latest seat snapshot and separate history text. A lossless ordered observation feed would allow replay of intermediate states and direct links to engine events. For now, snapshot differences carry unknown causality.
3. Run a fresh stock Elven Empire baseline under the current environment. Pin the matchup and pilot settings. Brew and train on the unchanged list, replay selected baseline decisions with the trained memory revision, then run the trained batch. Record interruptions, exclusions, retries, and planning and decision tokens.
4. Continue version-linked Workshop analytics and evidence review after the controlled comparison. Promotion from a deck into shared knowledge, automated in-game appraisal from observations, and additional Commander seats remain later work.

## Working references

- The earlier experiment records are beside the repo in `../magic-steve-experiments/commander-elven-empire-2026-12-14/`. Keep those out of code changes and use isolated data for new tests.
- The Java bridge checkout and launchers are under `C:\Users\bradl\dev`. Current state work is in Magic Steve's Node checkout.
- The [handoff archive](archive/handoff-sessions.md#magic-steve-handoff-through-december-14-2026) retains the prior session logs and historical implementation notes.
