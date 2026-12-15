# Testing

Use Node.js 24 and install the locked dependencies with `npm ci`. Run `npm test` from the repository root. The integration tests need permission to bind localhost ports. [Package scripts](../package.json) · [Chat integration](../tests/chat-integration.test.mjs) · [Governance tests](../tests/governance-guards.test.mjs)

| Change | Focused check | What still needs a live check |
| --- | --- | --- |
| Chat or turn contracts | `node --test tests/chat-integration.test.mjs tests/streaming.test.mjs` | Provider account access and model output quality |
| Memory and consolidation | `node --test tests/governance-guards.test.mjs tests/magic-evidence.test.mjs` | Real-data consolidation |
| The cockpit layout or Steve's dock | `node --test tests/cockpit.test.mjs tests/steve-dock.test.mjs` | How the dock looks at your window size, and a live game handing Table talk forward |
| Rules, card catalog, card and rules tools, the RULES block | `node --test tests/rules-catalog.test.mjs tests/tools-runtime.test.mjs` | A game dealt with **📜 Rules on the table** on; how the catalog's ranking reads for real deck questions |
| Workshop | `node --test tests/workshop.test.mjs tests/cockpit.test.mjs tests/chat-integration.test.mjs` | A live Workshop brew on Gemma, reference downloads, and a Commander game via the actual Bridge JVM |
| Stats, deck tools | `node --test tests/magic-stats.test.mjs tests/deck-tools.test.mjs tests/tools-runtime.test.mjs` | How Stats reads with many games; whether Gemma fills the `tool` field in a long chat |
| Bedtime or the memory constellation | `node --test tests/governance-guards.test.mjs tests/memory-sleep.test.mjs tests/cockpit.test.mjs` | Whether a real night's plan is wise (try it on a database copy and read the receipts), a moon's shooting-star arrival |
| The Magic table (`server/magic/`) and its rungs | `node --test tests/magic.test.mjs tests/magic-lessons.test.mjs tests/magic-planning.test.mjs tests/magic-runtime.test.mjs tests/magic-memory.test.mjs tests/governance-guards.test.mjs tests/cockpit.test.mjs` | A live game: `run-steve-vs-cpu.sh 1 baseline 0.2` against the XMage server ([MAGIC.md](MAGIC.md)). Bump `TABLE_ENV_VERSION` if the primer, rendering, legality or fallbacks changed. |
| Agent documentation | `python3 tools/check_docs.py` and `git diff --check` | Whether each claim accurately reflects its source |

Tests that need app state use temporary workspaces. Keep provider fakes and synthetic fixtures out of Steve's actual `data/`. For provider checks, use a synthetic prompt and report precisely which API path ran. See [local-data rules](../AGENTS.md#house-rules) and [security boundaries](SECURITY.md).

## Commander environment 9

- Run `node --test tests/magic-situation.test.mjs tests/magic-runtime.test.mjs tests/cockpit.test.mjs` for isolated observation ordering and duplicate handling, seat privacy, Lathril leaving between choices without a model call, and reconsideration of a legal move after its premise changes.
- Run `node --test tests/magic.test.mjs tests/commander-runs.test.mjs tests/deck-memory.test.mjs tests/workshop.test.mjs` for Windows prompt formatting, blocker validation, pinned setup, deck scope, Brew catalog grounding, situated recall, and continuing Brew after a save.
- Run `node --test tests/magic-matrix.test.mjs` for the 10-scenario decision routing, situated recall filtering, safe monolithic fallback, and modular vs monolithic A/B comparison matrix.
- Run the full `npm test` suite for release verification. The December 14 environment 9 checkpoint passed 278 tests. The recorded menace position was also replayed against live Gemma with the earlier blocker fix. This confirms the model's submitted pairs, while the coaching-path test exercises execution against a fake bridge.
- Live acceptance is still open. On an isolated table, observe opponent-driven commander removal while Steve has no pending choice. Confirm a new `observations.jsonl` row, a linked plan invalidation and zero new model calls before priority returns. Then inspect a decision's revision, legality and freshness in the cockpit. Run a fresh stock baseline only after this path is checked. Polling can miss intermediate states, so a missing causal event remains unknown.

## Recall rehearsal

Run `node --env-file=.env.local scripts/run-recall-rehearsal.mjs 3` for three live rounds of the name and subject-change cases. Each trial runs Steve's normal turn in a fresh temporary store seeded with synthetic facts. Each trial calls OpenAI for appraisal and composition. The report lists appraisal clues, the facts sent to composition, and whether the answer matched. The appraisal check can mark ambiguous wording for review. Compare repeated results before changing prompts or ranking. This setup exercises keyword recall and uses exact normalized answers, so use other checks for semantic ranking and open-ended dialogue. [Rehearsal script](../scripts/run-recall-rehearsal.mjs)

## Recall probes on Steve's real memory

Run `node --env-file-if-exists=.env.local tools/recall-probe.mjs --runs 10` to send each probe in `data/recall-probe/probes.json` (git-ignored, since its patterns name Steve's memories) as a real chat turn to a throwaway copy of Steve: his database is copied read-only with `VACUUM INTO`, and each probe gets a fresh copy served on port 3747, so recently used memories in one probe never lower another's. A probe can set a mood, require patterns among the recalled memories or in the reply, require a memory that came through a link, or be a quiet negative control that is logged, not graded. Each probe opens a fresh chat on its copy unless it sets `carryOver: true`. `--ref <commit>` runs the server code from a git commit, and `--port` lets two probes run side by side, to compare a change with what came before. Results are saved under `data/recall-probe/runs/`; `--report <file>` prints one again and `--only a,b` runs some probes. A probe with `messages` instead of `message` is a conversation in one chat: its checks grade the last turn, `everyTurn` patterns must be recalled on every turn, and the report shows how many of a turn's memories repeat from the turn before. `--tuning <file.json>` overrides any of the recall numbers in `RECALL_TUNING` for that run, and the report shows how many memories the modifiers pushed out per turn and how far they lifted the picks. The first baseline (2026-12-08) covers direct, indirect, emotional, associative and identity recall and a negative control; 2026-12-09 added feeling-in-the-words probes, a feeling without a topic, a deliberate revisit and a six-turn boxing conversation. [Probe tool](../tools/recall-probe.mjs)

## Manual checks

Check the cockpit at `http://127.0.0.1:3740/controls` in the in-app browser or an ordinary one. The in-app pane can appear frozen when idle. Reload for edits under `public/` and restart after edits under `server/`. On Windows, the launcher checks for an existing Magic Steve process on 3740 and restarts it. [Launcher](../Start%20Steve.bat)
