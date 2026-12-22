# From a finished game to a memory: audit (December 22, 2026)

**Status: built (December 22, 2026), [D-044](../docs/DECISIONS.md#d-044-every-finished-game-goes-through-one-learning-lifecycle-and-belief-changes-wait-for-review).** Brad's four final refinements, built with the design below:
1. Evidence admission and belief modification are different operations. Attaching verified evidence is automatic; an exception or any other belief change is proposed for review.
2. Knowledge mutations are transactional: the revision check, the mutation, the receipt and the job's completion commit together, effectively once (`server/commit-gate.mjs`).
3. Commits are serialized, not inference. Model calls run outside the transaction; a read that went stale is planned again.
4. Operational completion is separate from epistemic approval. A game waiting for review holds no worker.

Brad asked why there are so many options, folders, stores and friction. This audit maps every path a finished game can take today, from code and from the records in `data/magic/`, and then proposes one path.

## What exists today

### 1. Filing: four triggers, two routes

**Triggers.**
- The runtime files automatically when a game ends, except in a batch, which files with no postgame. The `recap: !workshop?.batchId` switch in `runtime.mjs` decides this.
- The Workshop's per-game reflect button, which also files.
- `POST /api/magic/games/<id>/file`, used by `play.mjs --file-to` and `--file-only`.
- Deck Memory's queue shows whatever was filed. It never files anything itself.

**Routes,** chosen by whether `meta.workshop` is set:
- **Workshop game:** `fileWorkshopGameExchange` copies the game conversation into `training_exchanges` with no model call.
- **Plain game:** `debriefGame` replays the game into a chat session and runs the whole chat turn (mood, Warden, receipt). The last plain game was December 18. Every game since then has been a Workshop game, so this route is dead code in practice.

### 2. Postgame interpretation: four versions, three files, sometimes none

| Version | When it runs | Writes |
| --- | --- | --- |
| Chat debrief | plain games | `recap.md`, `recap.json` |
| Old Workshop note (last 45 turns) | an automatic non-batch game, before reflection existed | `workshop-recap.json` |
| Moment-by-moment reflection | the reflect button only | `moments.json`, `reflections.json`, a new `workshop-recap.json`, and `workshop-recap.before-reflection.json` |
| Nothing | every batch game, and any game where nobody pressed the button | — |

The reflect button lives under each game in the Workshop's **Play & history**. Nothing points from Deck Memory to it.

### 3. Extraction: six prompts behind one Extract button

`extractMemoryExchange` picks a prompt from hidden state:
- chat
- self (consolidation's own pass)
- `gamePrompt` (plain games)
- Workshop board-field lessons with a model screen (Workshop games with no reflection)
- moment lessons (reflected Workshop games)
- Brew, as one call or turn by turn on Gemma

The person pressing Extract can't see which one will run. On December 22, game 1 was extracted without reflection, so it took the board-field route. That route reworded Steve's in-game reasons, and all three candidates were rejected.

**Extract buttons:**
- the Memory tab
- Deck Memory (the same component, scoped to the deck)
- the Workshop's "🧠 Extract to Deck Memory" (Brew interviews)

Consolidation also runs self-extraction on its own.

### 4. Stores

**Per game folder,** counted across 187 games:
- the record: meta, decisions, plans, observations, events, receipts, recall, game log, result, bridge interventions, failed, terminal evidence
- interpretation: `workshop-recap.json` (87), `recap.md`/`recap.json` (2), `mind.jsonl` (3, retired December 13), and now `moments.json`/`reflections.json`
- coaching: `coach.jsonl` (6)

**Elsewhere:**
- `data/magic/scores.jsonl`: Brad's move ratings.
- `steve.db`: game turns are copied into `stm_turns` and again into `training_exchanges.turns_json`, plus `memory_extractions` (diagnostics), `memory_proposals`, `ltm_facts` and the deck-memory revisions.
- `data/magic/workshop.sqlite` is empty (0 bytes, December 17) and unused. The Workshop's decks live in `steve.db`.

**The same game in different places:**
- **Three copies of the conversation:** rebuilt from the folder by `gameConversation`, copied into `stm_turns`, and copied again into `turns_json`.
- **Up to three postgame texts:** a recap, a note and reflections.

## Why it feels bad

- **Two buttons in two panels, in an order nobody can see.** You reflect in the Workshop and extract in Deck Memory, and doing it in the wrong order silently takes an old route.
- **A batch game gets no postgame at all,** and nothing says so.
- **Which prompt runs depends on how the game started and what was pressed before.**
- **Old routes stay live.** The chat debrief and the board-field lessons both still run, each for one leftover case.

## Proposal: one path

**One trigger: Learn from this game.** It's one button on each game card in the Workshop, and Deck Memory's queue shows the same games with the same button. It runs every step, and each step is skipped if it has already run:
1. **File:** copy the game into the review queue, if it isn't there yet.
2. **Moments:** compute them and write `moments.json` (facts).
3. **Reflection:** Steve reflects on each moment and episode, written to `reflections.json` (his words, persona on). The short note becomes part of `reflections.json`, so there's no separate recap file.
4. **Lessons:** extraction without the persona. Each lesson cites a moment and his reflection, is written as a plain rule ("When…, …, because…"), and passes a check against first-person wording and decision numbers.
5. **Review:** the proposals wait in Deck Memory as now.

**For batches:** games are only filed at the end, so overnight runs don't wait on postgames. A "Learn from all" button on the batch runs the same five steps game by game.

**One status per game,** shown on its card: Played → Reflected → Lessons to review → Done. Games marked by a harness failure say so.

**What gets retired** (old files stay readable, nothing on disk is deleted):
- the chat debrief for games (`debriefGame`, `recap.md`/`recap.json`)
- the old 45-turn note
- `gamePrompt`
- the board-field lesson route and its model screen, for new extractions; approved lessons from it stay valid
- `workshop-recap.before-reflection.json`
- the separate reflect button
- the empty `workshop.sqlite`, deleted December 22 at Brad's request

**What stays:** chat extraction, Brew extraction and consolidation, which aren't game paths.

**Not changed here:** copying turns into `stm_turns` and `turns_json`. Approval and evidence links point at those turn ids. Collapsing them is a bigger change with its own risk, worth its own decision.

## Revised design, against Brad's six requirements (December 22)

Brad set six requirements before approving the design.

### 1. One canonical lifecycle

Every game, Workshop or plain, passes through the same five stages:

| Stage | Output | Where |
| --- | --- | --- |
| `filed` | the filed conversation | `training_exchanges` (deck-scoped for a Workshop game; unscoped, into Steve's general memory, for a plain one) |
| `moments` | evidence | `moments.json` |
| `reflected` | Steve's reflections plus his short note | `reflections.json` |
| `extracted` | proposals | `memory_proposals` |
| `reviewed` | approvals | `ltm_facts` and the deck memory |

The state of each stage lives in one place, `learning.json` in the game folder. Each stage records its status (`done`, `failed` or `pending`), the version that produced it, timestamps, its error if it failed, and its ids (exchange, extraction). The cards and Deck Memory read this file, and nothing else, to show the game's status.

### 2. One implementation of each operation

`server/magic/learn.mjs` holds one function per stage and `learnFromGame(id, { through })` to run them in order. Every entry point calls it:
- the runtime at game end, with `through: 'filed'`
- **Learn** on a game card
- **Learn from all** on a batch
- Deck Memory's **Extract** on a game's conversation
- `play.mjs --file-only`
- the file API

No entry point has its own copy of a stage.

### 3. Idempotent

- A stage that is done at the current version is skipped.
- Filing is keyed by the game.
- Moments are keyed by detector version.
- Reflections are keyed by unit, and a unit whose moments haven't changed keeps its reflection.
- Extraction is reserved once per filed conversation.

Pressing **Learn** twice changes nothing the second time.

### 4. Explicit failure and recovery

- **A failed stage stops the run.** It is saved as `failed` with its error, and the card shows "Reflection failed: …".
- **The next Learn resumes from that stage.** A reflection that failed for two of eight units re-asks only those two.
- **No fallbacks.** No stage falls back to another method. With the old routes deleted, there is nothing left to fall back to.

### 5. Version-aware reprocessing

Each stage has a version constant: `MOMENTS_VERSION`, `REFLECTION_VERSION` and `LESSONS_VERSION`. **Reprocess from moments** (or from reflection, or from lessons) is a deliberate action, on one game or on all of a deck's games. It reruns that stage and the stages after it, at the new versions:
- **Earlier reflections are reused** for every unit whose moments read the same.
- **A new filed conversation per reprocess.** Its source key carries the reflection version, so turn ids that approved lessons point at never change.
- **Pending proposals from the older version** are marked `superseded`, and stay visible in history.
- **Approved lessons stay exactly as they are.** The new extraction gets them as existing memories, and may only support or correct them. A lesson that restates one already approved from that game is dropped, with the reason shown.

### 6. Actual retirement: the code is deleted

**Deleted:**
- **The chat debrief for games.** `debriefGame`, its session and `recap.md`/`recap.json` writing go. Table talk (`talkAtTable`) is chat, not a postgame, so it stays and moves out of `debrief.mjs`.
- **The old 45-turn Workshop note** (`writeWorkshopGameRecap`'s fallback), along with the `recap` action and the "postgame note" and reflect buttons. **Learn** replaces them.
- **`gamePrompt`**, along with the board-field Workshop lesson prompt, `screenGameLessons` and the creation side of `checkGameLesson`.
- **`workshop-recap.before-reflection.json`.**
- **The tests for deleted routes,** which are removed or rewritten against the lifecycle.

**Kept as readers only.** Approved lessons from the old routes stay valid, and approval, recall and consolidation still read their stored grounding. Old `recap.md` and `workshop-recap.json` files stay on disk. Workshop history shows them as "note from before Learn".

### Build order, each step with its tests

1. **The lifecycle.** `learn.mjs` and `learning.json`, with entry points rewired to it. The automatic filing at game end and `--file-only` now go through it.
2. **The stages** move into it: moments and reflection, and persona-free lessons with the wording check.
3. **Versions and reprocessing,** including supersede and no duplicate approved lessons.
4. **The UI.** One **Learn** button and a status chip on each game card, **Learn from all** on a batch, the same chip in Deck Memory, and the failure text with **Resume**.
5. **Deletion** of the retired routes and their tests.
6. **Last night's games,** whose state is filed and unextracted except game 1. Game 1's empty extraction has no proposals, so Learn starts it from moments.

## Adding domain knowledge and deck sleep (December 22)

Brad asked to fold the general memory and domain knowledge pipeline into the same lifecycle.

### What happens after review today

When the last pending proposal of a game's conversation is reviewed, `server/index.mjs` fires two jobs without waiting on them:
- **Post-review sleep** (`sleepAfterReview`): `sleepOnMemories` reorganizes the deck memory around that conversation.
- **Learning** (`learnFromReviewedGame`): `learnFromReviewedGames` gathers evidence and calls `consolidateDomainKnowledge`. The evidence is every approved game memory, the decision records each one indexes, and Brad's ratings.

**On failure,** each job writes a `console.warn` and nothing more. The evidence is kept for the next pass, but nothing on screen says it failed.

**Other entry points:**
- Consolidation's `knowledge` step calls `consolidateDomainKnowledge` again, with its own evidence scope.
- `admitKnowledgeFromEvidence` (coaching admission) has no caller left.

**State on December 22:**
- The `mtg` domain has 11 nodes, all superseded, so Steve has no active domain knowledge.
- There are 37 active memories, all deck-scoped. None are general.
- Every game since December 18 is a Workshop game.

So "general memory" from games is, in practice, the domain knowledge library: principles that apply across decks.

### Proposal: two more lifecycle stages

| Stage | Output | Implementation |
| --- | --- | --- |
| `reviewed` | approvals | memory review (unchanged) |
| `slept` | the deck memory reorganized around this game's lessons | `sleepOnMemories` for this game's conversation |
| `learned` | domain knowledge updated from this game's approved lessons, their decision records and ratings | `consolidateDomainKnowledge`, with evidence gathered for this game only |

**Against the six requirements:**
- **One lifecycle.** Both stages run in order after the last review, through `learnFromGame`. The card shows "Learned" when they are done.
- **One implementation.** Consolidation's knowledge step stays as a catch-up for evidence that wasn't processed. It calls the same stage function. Its separate gathering scope goes away.
- **Idempotent.** It already is: `knowledge_processed_evidence` records every memory, decision and rating ref it has learned from.
- **Explicit failure.** A failed sleep or learn is saved to `learning.json` with its error and shows on the card, with **Resume**. No more silent console warnings.
- **Versions.** `KNOWLEDGE_VERSION` joins the stage versions. On reprocess, only newly approved lessons and their decisions are new evidence, because already processed refs are skipped. Brad's corrections arrive as new memories that correct the old one, which the knowledge pass reads as contradicting evidence.
- **Actual retirement.** `admitKnowledgeFromEvidence` and its coaching path are deleted. Post-review sleep and learning stop being fire-and-forget hooks on the review route.

**Not changed:**
- **Chat memories** (general memories from conversation, self-extraction) are not game paths and stay out of this lifecycle.
- **What counts as evidence.** Benchmark arms never teach, and brew memories stay with their deck. Both rules are kept as they are.

## After review: Brad's three requirements, checked against today's code (December 22)

Brad's requirements:
1. **Review is the boundary.** Everything before it proposes; everything after it only integrates what was approved. Generalizing a lesson is itself an inference that needs validation.
2. **Sleep preserves epistemic integrity:** provenance, contradictory evidence, and evidentiary status.
3. **Shared knowledge mutations are serialized.**

### What the code does today

**Domain learning applies the model's inferences directly, with no review** (`knowledge.mjs`, `applyKnowledgeOp`):
- `establish` takes the standing the model names, so a new principle can be born `supported`.
- `reinforce` promotes `hypothesis` to `supported` on one more piece of evidence, unless the model says otherwise.
- `refine` may set any standing and rewrite the principle.
- `supersede` and `merge` retire nodes.

All of these are the model generalizing, and none is validated. This breaks requirement 1.

**Sleep's merge drops a lesson's deck and grounding** (`memory.mjs`, `mergeMemoryRows`). It calls `admitFact` without `deckId`, `memoryBranch`, `evidenceStatus` or `catalogCheck`. Two merged deck lessons become one memory that:
- belongs to no deck, so it lands in general memory
- loses the game, moment and review reason it was approved on
- gets the column default `untested_hypothesis`, whatever the originals had

On top of that:
- **Retirement:** sleep may retire a memory "plainly outdated by another memory", which can discard contradictory evidence.
- **Mood-based merge check:** sleep's merge guard is about moods, which lessons don't carry.

This breaks requirement 2. (Inference: no deck lesson has been merged yet, because post-review sleep has not run on game lessons since the December 22 reset. The code path is the problem, not existing data.)

**Concurrency is guarded by in-process flags that skip, not wait** (`reviewSleepRunning`, `learning`):
- **Skipped sleeps are lost.** A second game finishing review while a sleep runs gets no sleep at all.
- **Plans can go stale.** Both jobs read, then spend minutes in a model call, then apply. `BEGIN IMMEDIATE` serializes the write, but the plan can be built on a library another job changed in the meantime. Only `mergeMemoryRows` rechecks that its rows are still active.
- **Separate processes aren't covered.** The flags live in one process, so several processes would have no guard at all. Whether tournament agents will share one server process is not decided.

This breaks requirement 3.

### Revised design

**1. The review boundary.**
- **Before review:** stages propose (moments, reflection, lessons).
- **After review, two stages:**
  - **`integrated`:** approved lessons are placed into the deck memory, which is sleep restricted to meaning-preserving changes (see 2).
  - **`generalized`:** domain learning *proposes* knowledge changes.
- **What may apply without review:** only changes that add evidence or lower certainty.
  - `reinforce` adds an evidence ref, with no promotion.
  - `contest` and `add_exception` record a counter-case.
- **What goes to Brad's review,** in the Library, the same way lessons do: anything that raises certainty or changes meaning.
  - `establish`: a new principle is always born `hypothesis`, and the runtime ignores any standing the model names.
  - promotion to `supported`
  - `refine`, `merge` and `supersede`
- **Promotion is a rule, never a model's say-so.** Ideally Brad approves it.

**2. Sleep's invariants for lessons,** enforced by the runtime and covered by tests:
- **A merge keeps everything.** It keeps the deck, branch and every source's grounding (a list, never one winner). It also keeps all quotes and moments, and the least-certain evidence status of the group.
- **Merging contradictions is refused.** Lessons with different evidence statuses, or that contradict each other, are linked with `contradicts` instead.
- **Contradictory evidence is never retired** for being outdated. Only exact restatements may rest.
- **Rewording can't change certainty** (no hedges added or removed), conditions (`when`) or exceptions. The wording check covers these.
- **Receipts stay.** Every change keeps its receipt and can be undone, as it can today.

**3. One serialized writer.**
- **Durable queue.** Every mutation of shared memory or knowledge (integrate, generalize, consolidation's steps, review approvals that write the library) goes through one queue table in `steve.db`, with one worker. The queue survives a restart and is visible across processes. A job waits; it is never skipped.
- **Revision check at apply.** Each job records the revision of every node and memory it read. At apply, a changed revision means the job re-plans against the current library, up to a set number of times. After that it fails and shows on the card.
- **The flags are retired.** The skip-if-busy flags are replaced by the queue.

### Lifecycle, final

| Stage | Output |
| --- | --- |
| filed | conversation filed |
| moments | evidence |
| reflected | Steve's reflections |
| extracted | proposed lessons |
| reviewed | Brad's approvals (the boundary) |
| integrated | deck memory placed, meaning preserved |
| generalized | knowledge proposals (Brad reviews raises; adds/lowers apply) |

Every stage records its status, version and error in `learning.json`, runs through `learnFromGame`, and, after review, through the queue.

**Build order,** each step with tests:
1. the lifecycle and entry points
2. the queue and revision checks
3. the pre-review stages
4. the sleep invariants
5. the generalization review
6. versions and reprocessing
7. the UI
8. deleting the retired routes
9. last night's games
