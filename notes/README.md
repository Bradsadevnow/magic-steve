# Steve project notes

Keep project decisions and measurements here so another session can pick up the work. These files are human project notes, not Steve's model memory.

This checkout is the Magic Steve fork, so most notes here describe main Steve before the fork (the stage, voice and gestures were removed). For the current checkout, start with the [handoff](../docs/HANDOFF.md), [the Magic table](../docs/MAGIC.md) and [documentation map](../docs/README.md). The dated notes below record what was known at the time.

- [Harness audit (Dec 20, 2026)](harness-audit-2026-12-20.md) — eight Commander games, each failure given one responsible party (observation, reasoning, expression, validation, execution, consequence, continuity), what it cost, and seven regression cases to fix against.
- [README outline](readme-outline.md) — draft structure for the repository README.
- [Feature inventory](../FEATURES.md) — current cockpit, stage, activity, memory, and model behavior.
- [Guide for coding agents](../AGENTS.md) — house rules, run and test, where code and art live.
- [Session handoff (Dec 5, 2026) — Steve's tools](handoff-2026-12-05-tools.md) — the governance gate, web search, the two-pass tool turn, and the Tools cockpit tab. Built and wired behind `STEVE_TOOLS` (off by default); 150 tests, one live end-to-end run. Open thread: flag-on tuning.
- [Steve's tools spec](steve-tools.md) — Steve's tools as a **Warden boundary instance**: the model emits one literal nomination, a deny-by-default gate adjudicates it (schema → what → verb → args → bind → policy → precondition → hold → trial-then-commit with footprint and aggregate invariants), every attempt is receipted, and held actions need Brad's Ed25519 signature on his device. Steve's one extension over Warden is taint, because he reads the open internet. **Built through web search and the Tools tab, behind `STEVE_TOOLS`;** the music player and YouTube taste are still to come. Spine from Brad's Warden; refinements from Halcyon, runtime_swarm_stack and Chelys.
- [Earlier session handoff (Dec 5, 2026) — Dream Theater](handoff-2026-12-05-dream-theater.md) — expressiveness fixes, sentence-anchored gestures, sparkle, Dream Theater, and open threads for the art pass.
- [Dream Theater spec](dream-theater.md) — how dreams become four-picture shows Steve performs, and Brad's decisions.
- [Independent movement handoff (Dec 5, 2026)](handoff-2026-12-05-independent-movement.md) — independent gestures, holds, and the stacking benchmark.
- [Session handoff (Dec 4, 2026)](handoff-2026-12-04.md) — saved conversation extraction, memory map, verified behavior, and restart checkpoint.
- [Session handoff (Dec 3, 2026)](handoff-2026-12-03.md) — earlier cockpit state, deck and chat controls, comedy feedback, and voice experiments.
- [Voice handoff (Dec 2, 2026)](handoff-2026-12-02.md): ready voice assets and startup steps for Phase 4.
- [Cockpit art needs](art-needs.md) — every sticker, label and icon set the cockpit needs for the art consistency pass (2026-12-08).
- [Working agreement](working-agreement.md): how Brad wants changes evaluated and explained.
- [Working with Brad](working-with-brad.md): who Brad is, how he likes to work, Steve's house rules that bit before, lessons from mistakes, and laptop setup (written for a fresh Claude, 2026-12-11).
- [Deferred review findings](review-backlog.md): findings from the initial AI pipeline and stage review. Parked, not approved for implementation.
- [Inference investigation](inference-investigation.md): measurements, recommendations, and their tradeoffs.
- [Activities and source records](activities.md): unified chat, the activity registry, and the memory trail.
- [Reaction and performance plan](reaction-performance-plan.md): shared reaction labels, mood-driven movement, memory recall, and cockpit changes.
- [Local voice setup](voice-implementation.md): earlier voice notes (Chatterbox). Steve now uses a local VoxCPM2 engine; see the voice section of [FEATURES.md](../FEATURES.md#steves-voice).
- [Streaming implementation](streaming-implementation.md): historical notes on streaming and the original thinking controls.
- [Debate premise deck](../content/debate/README.md): the 66-card deck, draw order, and retired SSP frontend.
- `measurements/`: machine-readable benchmark results supporting the investigation.

The feature inventory describes the current build. Dated handoffs preserve earlier snapshots of the project.
