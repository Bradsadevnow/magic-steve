# Steve at the Magic table

Magic Steve plays Magic: The Gathering through [XMage](https://github.com/magefree/mage), using the bridge from [mage-bench](https://github.com/GregorStocks/mage-bench) (MIT licensed). The table exists to measure what each of Steve's cognitive pipes adds to his play. Status and plans are in [ROADMAP](../ROADMAP.md) (M-05 onward).

## Pieces

| Piece | Where | Role |
| --- | --- | --- |
| XMage server | `C:\Users\bradl\dev\mage-bench\Mage.Server`, port 17171 | Rules engine. |
| Headless table & bridge | `run-steve-bridge.sh` (MCP on port 19000, cached classpath in `bridge-cp.txt`) | Launches a single headless `BridgeClient` JVM that creates the `Two Player Duel` table, seats Steve (`HUMAN`) and Mage (`COMPUTER_MAD`), starts the match, and serves MCP tools. Exits when the game ends. |
| Steve's brain | [play.mjs](../server/magic/play.mjs) `playGame`, run by [runtime.mjs](../server/magic/runtime.mjs) inside Magic Steve's web server | Asks the local model for each decision and sends the move. One game at a time; the cockpit's Table tab and `play.mjs` on the command line are both clients of it. |

The launchers live in `C:\Users\bradl\dev`, outside the repo. All Java processes need `--add-opens=java.base/java.io=ALL-UNNAMED` on Java 21; without it, the client reports a misleading "wrong java version". The shared settings are in `xmage-env.sh`.

## Running games

1. Start Unsloth Studio with the model loaded. The key comes from `UNSLOTH_API_KEY` in `.env.local`.
2. Start the XMage server: `bash /c/Users/bradl/dev/run-xmage-server.sh`, or let `Start Steve.bat` do it (it starts one in a minimized window if none is running or starting, logging to `xmage-server.log`). It takes about a minute; wait for `Started MAGE server`.
3. Start Magic Steve's web server (`Start Steve.bat`, port 3740). Every game runs there: `play.mjs` asks it to start a game (`POST /api/magic/games`), then follows `GET /api/magic/state` and prints the moves and the same final line as before. `--server <url>` points it elsewhere; `--run-mode autonomous` marks a game as autonomous instead of benchmark.
4. Play a batch: `bash /c/Users/bradl/dev/run-steve-vs-cpu.sh 10 planning 0.2`. Arguments are the game count, the mode and the temperature. It ends by printing the summary.
5. Summarize at any time: `node server/magic/summarize.mjs` (add `--json` for the raw numbers).

To play Steve yourself, host a Two Player Duel (Constructed - Standard) in the XMage client and leave a Human seat open. Then run `run-steve-bridge.sh` and `play.mjs --opponent brad`. Those games are stamped and pooled apart from the controlled ones.

### Overnight: games into Steve's memory

`bash /c/Users/bradl/dev/run-steve-overnight.sh planning 0.2` plays until stopped (a third argument caps the game count). It also needs Magic Steve's web server on port 3740. To stop it gently, create `C:\Users\bradl\dev\STOP-OVERNIGHT`: it finishes the game in progress first. It keeps Windows awake while it runs, restarts the XMage server after two failed starts, stops after four failures in a row, and writes one line per game to `C:\Users\bradl\dev\overnight.log`.

After each game, `play.mjs --file-to` asks the web server for the postgame (`POST /api/magic/games/<id>/file`, local only; [debrief.mjs](../server/magic/debrief.mjs)). Only the server writes Steve's database. The game is replayed into its own chat session (`magic:<id>`, activity `magic_match`): the Table's record of each game turn as the other speaker, and Steve's reasons at the time as his own lines. Then the Table asks how it went, and Steve answers through the whole chat turn: appraisal, recall, mood shift, Warden, behavior trace and `chat_turn` receipt, like any chat. His answer is the recap (`recap.md`; `recap.json` names what he recalled). The session is then saved for training, so it waits in the cockpit's Memory tab with a 🃏 title (gold when he won). Nothing is extracted or admitted until you press Extract and review.

The postgame respects Bedtime: while he's due for bed, a game is saved but not filed. File it after he wakes with `node server/magic/play.mjs --file-only <game id>`.

How a filed game reads:

- **Table** turns (the "user" in the session) are XMage's record, plus a numbered list of what Steve was asked and his move in card names, each with its decision number ("2. #57 Select attackers -> …"). They are evidence: extraction can't quote them.
- **Steve** turns are the reasons he gave at the table (`in_game`), numbered to match ("2. (#57) Both attack…"), and his postgame answer (`recap`), which is interpretation.
- **Brad's ratings** (`scores.jsonl`, the latest per move) join as his coaching, after the turn they rate: "Brad (your coach, rating a move): move #57 (…): 0/4, Blunder. Tags: … Better play: …". Every saved turn keeps `decisions`, the numbers it covers.
- Extraction of a game is Steve-only: there's no user in a game, so every fact is about Steve (mistake, tendency, experience, opinion, preference), quoted from his own turns. For games, a quote that doesn't check out is dropped instead of failing the whole extraction.

The recap is the first place memory touches a game. Recall can echo a memory back into a recap, and extraction can then quote it as new support. Watch recall chips and `recap.json` for that loop.

### Steve's game mind

The fork has no emotions. Steve's mood is three dimensions, each 0 to 1, resting at 0.5 ([D-015](DECISIONS.md), [affect.mjs](../server/affect.mjs)):

| Dimension | Low end | High end |
| --- | --- | --- |
| ⚔️ Posture | careful | aggressive |
| 🌊 Momentum | losing ground | on a roll |
| ⭐ Confidence | doubtful | sure |

An appraisal picks from six reactions, two per dimension: **pressing** and **bracing** (posture), **surging** and **slipping** (momentum), **assured** and **doubting** (confidence), each with Magic moments such as `surging.won_it` or `doubting.reason_missed_move` ([feelings.mjs](../server/feelings.mjs)). The appraisal alone moves the three dimensions: its reactions set the direction (the second counts half) and its intensity (1–5) the size, so a hard loss read as slipping drops momentum by about 0.1. The reply carries no mood shift; and the mood names are on a roll, rattled, all-in, on the back foot, locked in, cautious and steady. Memories, dreams and recall describe a mood in the words of the ends it leans to ("losing ground, doubtful"). Bedtime returns all three to 0.5.

**No mind during a game** (cut 2026-12-13, [D-019](DECISIONS.md)). From 2026-12-13 until the cut, each finished game turn got its own appraisal that moved the three dimensions and was written to `mind.jsonl`. His decisions never saw it, so it cost a model call per turn and changed nothing he played. Games don't touch his mood any more: talk at the table and the postgame are chat turns, so they still move it the way chat does. Saved six-emotion moods from before 2026-12-12 read as no mood: they leave no stamp and match nothing.

Memories form from every game, and only the Memory rung reads them (below). Planning prompts never include memories or mood, so their measurements stay clean.

If a bridge logs "already owns active game", the server put Steve back into an older game that never finished. Deal restarts the XMage server by itself; for batch scripts, restart it by hand.

## How a decision works

1. `pass_priority` blocks until Steve has a decision. The bridge itself skips stretches where he has nothing to do.
2. [decide.mjs](../server/magic/decide.mjs) renders the decision: what's asked, the board with rules text, and the legal choices, each ending with its quoted id.
3. Gemma answers with one JSON object. The answer is parsed and checked against the legal choices.
4. The move becomes a nomination to the table's Warden ([table-boundary.mjs](../server/magic/table-boundary.mjs)). Only an accepted nomination reaches the bridge. Steve and `table_runtime` are separate principals. Concede is declared but not permitted.
5. A failed answer gets one retry, with the reason. After two failures the runtime passes where passing is legal (`invalid_fallback`), or takes the first legal option (`runtime_forced`).

Priority stops with nothing playable are auto-passed (`auto_passed`) without asking Steve.

With **📜 Rules on the table** ticked in Setup, each decision also opens with a RULES block: the official definition of every keyword on the cards in view (from `data/rules/rules.json`), plus the glossary's Target and Any Target when a target is being chosen or a card says "any target". The decision row records which rules it showed (`rules`), the game's meta says the switch was on, and the summary and Stats keep those games apart from games without it ([D-023](DECISIONS.md)). Dealing with it on fails fast if the rules aren't built.

## The Table, run modes and coaching

Commander Setup pins the current main-branch memory for Steve’s selected deck at Deal One or Run Batch. A batch keeps that revision for all of its games. Duplicate Setup copies the match inputs and pins the current memory when you start the new run. Branches and restores are managed in Workshop’s Deck Memory view.

In Commander, **Mind & Scoring → Planning ledger** shows the fixed game goal, strategy, objectives, plans, tasks, and independent policies. The decision history shows linked endings and their evidence beside the existing 0–4 rating controls. A task can be completed by a recorded cast, and a qualifying visible board can confirm an objective. An ending without qualifying evidence stays unverified. The same rating scale applies when a plan completes, fails, becomes infeasible, or is abandoned.

The cockpit's **🃏 Table** tab ([magic-table.js](../public/js/magic-table.js); Brad, 2026-12-13) shows the live game as a player at the table could see it: both battlefields with Scryfall card art (plus oracle text hover in deck setup via `/api/magic/card`), MTGA-style deck boxes with color-pip filters and **★ Favorites** / **🕘 Recent** quick-select trays, his hand, the stack, attackers coming at him, the decision and its choices, his goals and plans with open flags, his game mind, live knowledge & memory recall, and every decision with its outcome. **Deal** opens the headless match directly in one `BridgeClient` JVM ([launch.mjs](../server/magic/launch.mjs)), so the XMage server and active LLM brain (Local Unsloth or OpenAI toggle) must already be running. It first stops any bridge still holding the port, with its whole process tree, and stops it again after the game. If the bridge lands in an older game the server still holds Steve in ("already owns active game"), Deal restarts the XMage server and tries once more. A game that ends before XMage records a single event is refused (`failed.json`, no winner, never filed): that is an old bridge answering for a finished game. Card art and oracle metadata come from Scryfall the first time a card shows up and are cached in `data/magic/art/` ([card-art.mjs](../server/magic/card-art.mjs)); only the card name is sent. Steve never sees art.

Every game is stamped with a **run mode** in `meta.json`, separate from its rung:

| Run mode | What it is | Pooled with |
| --- | --- | --- |
| `benchmark` | Unassisted, fixed settings: no pausing, no review, no chat. The ablation's numbers. Batch scripts and `play.mjs` use it by default. | Other benchmark games (games from before run modes count as benchmark). |
| `autonomous` | Steve plays alone, but you may watch and chat. Chat never reaches his decisions. | Autonomous games only. |
| `coaching` | You at the table. | Coaching games only. |

In a coaching game you can **pause** (he stops before his next decision of any kind), let **one decision** through, **resume**, **stop** (saved as `stopped`, never filed) and turn on **review each move**. With review on, his real moves wait for you before they are sent: casting, activating, attacking, blocking and picking targets. Passes (including no attackers or no blockers) and land drops go straight in (Brad, 2026-12-13), and the game otherwise runs on its own:

- **Let him**: it goes through the Warden as usual (`coaching: approve` on the row).
- **Reconsider**, with an optional note: he is asked again ("Brad, your coach, asks you to reconsider…"). A reconsidered answer still counts as a legal first answer.
- **Play my pick instead**: you pick the move on the board or in the list. It is checked like his, sent through the Warden under its own principal `brad` (allowed to choose and pass, never to concede or chat), and recorded as `brad_chose` or `brad_passed` with `decided_by: brad` and what he had proposed.

If he fails twice, a reviewed game waits for your pick before the runtime's fallback. Each decision row keeps the review in `coaching`, and the prompt and raw answer are under "What he saw and said".

**Carrying intent between decisions** (table version 2). A spell's steps (its mode, targets, kicker, paying life) are separate decisions. While his own spell or ability is being put together, each step opens with "You're in the middle of casting your Boros Charm; your reason when you chose it: "…"" (`castingLine` in [play.mjs](../server/magic/play.mjs)). It clears at the next priority stop. In a coaching game a reconsider note counts as coaching: it joins your chat lines in "Brad, your coach, said this game:" for the decisions after it, marked "(asking you to reconsider)".

**Talking at the table.** In coaching and autonomous games you can chat with Steve (`POST /api/magic/chat`). Each message runs through the whole chat turn (appraisal, recall, Warden, receipt) in the game's live session `magic-live:<id>` with the `magic_table_talk` activity, and starts with the table as the engine sees it. Chat never makes a move and never edits his ledger. Both sides are written to `coach.jsonl` with the game turn and decision number. In a coaching game your last three lines open each later decision prompt as "Brad, your coach, said this game:". The live session is binned when the game is filed. Bedtime blocks chat as it blocks the postgame.

**Coaching in memory.** A filed game puts what you said at its game turn as `coach` turns that begin "Brad (your coach, during the game):", each followed by his answer (`coach_reply`). Extraction keeps three things apart (Brad, 2026-12-13): what you taught him is an **instruction** ("Brad advised Steve to …"), which must quote your words; what happened to him is an **experience** and what he concluded is a **reflection**, both quoted from his own turns. Your words back only an instruction, and the Table's turns still back nothing.

## The Planning rung

`--mode planning` (or `run-steve-vs-cpu.sh N planning 0.2`) gives Steve a ledger of goals and plans that lasts the game ([plans.mjs](../server/magic/plans.mjs); ROADMAP M-07, Brad 2026-12-13). Everything else is Baseline's: the same primer (plus a short section on the ledger), decision text, legality, fallbacks and Warden.

- **Goals and plans.** A goal is what he's going for ("race them before their landfall gets going"); a plan is a concrete way to reach one goal ("hold Burst Lightning for their first flier"). Each keeps its id for the whole game (`goal1`, `plan1`…, never reused). A revision adds a version under the same id. Statuses are active, achieved, abandoned (he dropped it) and invalidated (the game made it impossible). At most 3 active goals and 4 active plans, each under 120 characters.
- **The planning call.** At the first decision of each of his own turns, before he's asked anything, one extra call ([planning-call.md](../server/magic/prompts/planning-call.md)) shows him the board, XMage's history since his last planning, his active ledger, any flags and the next free ids. He answers `{"ops": [...]}` with `establish`, `keep`, `revise`, `achieve`, `abandon` or `invalidate`, each with a reason. Ops are checked one at a time (card ids must be his and in the right zone, ids must be active, limits hold). If any is refused, he's told why and sends the whole answer again; ops from the retry that still fail are dropped (`partial`), and a call with nothing usable leaves the ledger as it was (`plan_failed`). First-try answers are `planned`, and fixed ones `planned_after_retry`. Closing a goal closes its active plans (recorded as `cascade`). A revise that changes nothing counts as a keep, marked `unchanged_revise`: in the shakedown Gemma used it that way, and refusing it cost a retry in about four planning calls out of ten.
- **Plan kinds.** `hold` (keep these cards in hand), `use` (play or attack with them when he can), `protect` (keep these creatures out of combat) and `open` (anything else, no cards).
- **Flags.** When a card a plan names leaves his hand and battlefield, the runtime raises a flag. It stays in the ledger until he answers that plan with any op. The runtime never edits his ledger.
- **Decisions.** Each decision prompt starts with the active ledger only, latest versions and open flags. The full history stays in `plans.jsonl`, so the prompt doesn't grow as the game goes on (each decision records `ledger_tokens` to prove it). His reply may add `"serves": "plan2"` (or `"none"`).
- **Adherence.** After each of his moves, the runtime judges it against every active hold, use and protect plan: `consistent` (carried out or kept to), `contradicts` (went against a plan he hadn't revised or dropped) or `unrelated`. Hold: casting a held card contradicts, and holding it when it was castable is consistent. Use: playing or attacking with it is consistent, and passing or attacking without it when it was offered contradicts. Protect: attacking or blocking with it contradicts. Targeting a card is never casting it. His `serves` claim is recorded apart; a `claim_mismatch` is claiming a plan while going against one.
- **Postgame.** A filed planning game puts his plans for each turn ("My plans this turn: set plan1… because…") before his moves in his own lines, so extraction can quote them.

The summary adds a planning block: planning calls and their accuracy, extra tokens, goals and plans per game with their statuses, plan life in turns, revisions per plan, adherence (runtime verdicts), claims (his `serves`), flags answered, drift (plans kept through two or more planning calls that never showed in his play), and the ledger's size in the first and second halves of games. Closed plans are split by who closed them: Steve on his own, Steve answering a flag (a card the plan named had left play first), or the cascade from its goal. Planning latency is the median and 90th percentile time of a planning call. The runtime only measures; it never corrects his strategy.

## The Memory rung

`mode memory` (the Table's default rung; `run-steve-vs-cpu.sh N memory 0.2` needs the web server, since the search lives there) is Planning plus recall of his reviewed memories (ROADMAP M-08, Brad 2026-12-13: "make sure that shit be effective").

- **When he recalls.** Twice over: at each turn's planning call, searching with the cards in his hand and in play on both sides plus his active goals and plans (5 memories shown); and at every decision he's asked, searching with the question, the stack and the choices (3 shown).
- **The search** is the chat's own (`searchMemories`: words and meaning, salience, the score breakdown), with no appraisal and no mood: feelings don't shade a game's recall. Only memories the search matched are shown; one joined only by a link to a match is left out. Nothing recalled is saved back, and game recalls don't count toward chat's repetition.
- **What he reads.** "Things you remember from past games:", one line each: "Brad taught you: …" for an instruction (your teaching stays under your name, D-016), "your note (mistake): …" for his own. The primer gains a short section: use one when it fits the board, ignore it when it doesn't.
- **Records.** Every recall is a line in `recall.jsonl` (query, candidates, the memories shown, and the full selected / skipped / displaced breakdown), and on its decision or planning row as `recall`. `result.json` totals count recalls, memories shown and how often each memory id came up. The Table keeps the last 20 for the mind screen.

On the Table's Mind & Scoring screen, **Live recall** follows the newest prompt. Pick a numbered decision or planning prompt to hold it open while play continues. The panel groups recalled lessons and shared Magic knowledge, with the text Steve received, the retrieval scores and filters, and any recorded conversation, game, or knowledge evidence. The picker shows recent prompts and keeps the one you're inspecting available as new prompts arrive.

**Lessons and their sources** (Brad, 2026-12-13: Steve may learn from his own experience, but never treat his own interpretation as independently verified evidence; [lessons.mjs](../server/magic/lessons.mjs)). Each memory he recalls is labelled by where it came from:

| Source | What it establishes | He reads |
| --- | --- | --- |
| Game record | What actually happened | "In a past game: …" |
| His reflection | What he believes happened and why | "You thought after a game: …", plus "(the game record backs this up)" or "(… contradicts this)" once checked |
| Brad's coaching | What Brad taught him | "Brad taught you: …" |
| Later play | Whether following it worked | "[followed in N games: W won, L lost]" |

The source comes from the memory's category (`instruction` is coaching, `game_record` is the record, everything else is his reflection). His memory rows are never rewritten: checks and track records go to an append-only ledger, `data/magic/lessons.jsonl`.

- **Checking his reads.** "🔎 Check his reads against the records" on the Table runs each unchecked reflection against the record of the game it came from (XMage's history turn by turn, plus his moves in card names), one model call each, reasoning before the verdict: grounded, contradicted or not addressed.
- **Later play.** After every game with recalls, one model call judges each lesson shown at one of his decisions: followed, not followed or not relevant to it, next to the game's result. One verdict per lesson per game.
- **Talking a decision through.** "💬 Talk it through" on any decision opens its own chat (session `magic-review:<game>:<n>`, activity `magic_decision_review`), pinned to what he saw, what he did and why. "✨ Make lessons and close" compresses it into at most 4 lessons, reasoning first, and the code checks the evidence: coaching must cite one of your turns, a reflection one of his, a record lesson must quote the game record word for word. Checked lessons go straight in after a snapshot (the conversation is the evidence); the conversation's rows stay, binned. The pattern is Brad's shitpost-malone review loop.

**The record is the evidence; memories index it** (Brad, 2026-12-13: "Unify the evidence, not the interpretation"; [evidence.mjs](../server/magic/evidence.mjs)).

| Layer | Holds | Where |
| --- | --- | --- |
| Decision record | What he saw and could do, what he did, his reason, the result | `decisions.jsonl`, `result.json` |
| Brad's evaluation | Score, tags, the better play | `scores.jsonl` |
| His evaluation | Recap, reflections | the filed game, his memories |
| Episodic memory | What happened and how it was judged, pointing at its decisions | memories |
| Semantic knowledge | Principles, conditions, exceptions | the knowledge library |

- **A memory finds its decisions** through the turns and quotes it was extracted from: a quote on a numbered line names that decision; otherwise the turn's `decisions` stand. A lesson from talking a decision through names that decision.
- **Knowledge sleep reads the records.** Each memory brings its decision records, read from the game folder: the board he saw, the legal choices, the move and who made it, his reason then, how the game ended, Brad's ratings, and which memories index it. So an extraction error can't become a lasting misconception: the record sits beside the memory.
- **A rating enriches, never duplicates.** A rating given after extraction brings its decision's record back to the next night under a new ref (`decision:<game>:<n>@<rating>`), next to the rating itself. It makes no memory.
- **Recall shows the rating.** A recalled memory whose move Brad rated says so: "(Brad rated the move it came from 0/4, Blunder)", lowest first.

**Memory quality is the lever now.** A probe on a copy of his database (2026-12-13), before any Memory game: at a Boros Charm mode choice, his top recall is his own note "Steve values … Boros Charm's double strike option on key attackers", a lesson drawn in environment 1, when he couldn't tell whose creatures were whose. Recall works; what it recalls is only as good as what was reviewed in.

## Records

Each game gets a folder under `data/magic/games/<id>/` (ignored by Git):

- `meta.json`: environment version, mode, model, temperature, decks, opponent and the system prompt.
- `decisions.jsonl`: one row per decision, with the prompt, every attempt and its raw output, the outcome, `first_attempt_valid` and cost.
- `receipts.jsonl`: every Warden receipt.
- `data/magic/lessons.jsonl` (beside the games): each lesson's origin, its checks against the record and its later-play verdicts.
- `recall.jsonl` (Memory rung): every recall, with what it searched with, what came back and why.
- `mind.jsonl` (games from 2026-12-13 before the cut only): the game mind's reading of each finished game turn.
- `coach.jsonl` (coaching and autonomous games): what you and Steve said at the table, each line with its game turn and decision number.
- `failed.json`: written instead of `result.json` when a game fails, so the summary never counts it.
- `plans.jsonl` (Planning rung): every planning call, with its prompt, each attempt, the ops applied and refused, and the whole ledger after.
- `events.jsonl` and `game-log.txt`: XMage's own history and log. These are pulled after each decision, because the bridge disconnects when the game ends. They are evidence, and Steve never writes them.
- `result.json`: the winner, the end reason and the totals (planning calls counted apart from decision calls), plus the final ledger on the Planning rung.
- `recap.md` and `recap.json`: Steve's postgame answer and what that turn recalled, its reaction and his mood after. Written by the server's postgame, outside the game's totals.

`TABLE_ENV_VERSION` in `decide.mjs` names the environment: the primer, the rendering, the legality checks and the fallbacks. Bump it whenever any of them changes. The summary compares games only within the same environment version, mode, run mode, temperature, opponent and model. Games played before version 1 are in `data/magic/shakedown/`.

Version 2 (2026-12-13) shows whose spell each stack item is ("Shock (yours)", "Lightning Bolt (Mage's) → Steve (you)"), names his own spell in a target question ("You are choosing the target for your own Shock."), marks each permanent in a target list as his or the Mage's ("Llanowar Elves (1/1, Mage's permanent)"), and says what yes and no do on a yes/no question. In version 1 he aimed his own spell at himself in 99 of 138 targets, reading "Stack: Shock" as a spell coming at him. The target list keeps XMage's order (Steve first) on purpose: Brad wants to see whether the ownership alone fixes it before changing the order. In a coaching review, a move that aims his own spell at himself carries a red warning.

## Known limits

- Planning, Memory and Knowledge are the rungs. Affect and Full were cut on 2026-12-13 ([D-019](DECISIONS.md)). Baseline was dropped on 2026-12-13 ([D-017](DECISIONS.md)); its games stay on disk and in the summary under environment 1.
- Adherence covers hold, use and protect plans only. Open plans are measured by his `serves` claims alone.
- XMage shuffles randomly and can't be seeded from outside, so compare rates across many games rather than replaying the same game.
- The bridge reports `player_dead` when Steve dies. A game that ends on `game_over` with Steve alive is recorded as his win, unless XMage's log says he lost, conceded or left.
## Workshop

In **Play & history**, choose **Benchmark · empty deck memory** and Deal a saved version to run without Workshop playbook context or postgame filing. The Table shows the registered commanders and reports their command-zone presence when the bridge supplies it. Workshop decision records keep the bridge’s visible board and ordered legal choices for the evidence audit. See the [Commander learning roadmap](COMMANDER-ROADMAP.md).

Open a Workshop deck tile for the full editor. The art-first decklist uses the editor width and groups spells by mana value, with lands in their own group. Tap a card to inspect its text. Ask Steve to find cards in Brew, then drag a result into the list or use its Add button. Drag a deck card to the removal target or use its remove button. The commander target accepts eligible cards. Draft edits can be undone. The revision dropdown switches between the editable draft and a read-only saved list. Brew can discuss either view. Use **Use as draft** to start editing an old list again. **Play & history** holds Deal controls and completed games, filtered to the selected saved revision when one is open.

**Deck breakdown** below the editor reads the main list and the local catalog, excluding the commander. It shows coverage, land and nonland counts, printed mana value, primary front-face card types, colored cost symbols, and tagged roles when available. Colored symbols measure requirements, not mana sources. Hybrid symbols count for each listed color. Select a chart mark or use **Inspect** to see its contributing cards and open their art and rules. **Structure** offers a zoomable sunburst and treemap over the same hierarchy. **Mana curve** adds a cumulative line to the existing counts. **Color costs** uses a radial plot and Magic mana symbols. **Role constellation** links individual cards to catalog tags; its chord view counts copies that share each role pair. A role connection reflects co-tagging. Brew receives counts from the same server calculation. Game-derived performance remains a later pass.

The Workshop is a persistent Commander editor with one commander per deck. **Import from Table** copies a local Commander list into a new draft and records its starting list. Workshop uses a commander marked in the XMage sideboard. For an unmarked 100-card list, build the card catalog and select its commander when importing. Drafts and brew conversations are saved in SQLite as you work. Use **Build cards & rules** if those files are missing. Card search uses the local catalog and Steve’s brew replies can look up the official rules. His edits apply to the selected draft as one validated batch. Undo restores the prior draft. You can leave and reopen a deck to continue its chat.

**Save version** checks the 100-card count, color identity, format legality and copy limits. It pins the list and a playbook compressed from the preceding playbook and the brewing turns added since the previous save, with those new source turn IDs. The full transcript stays with the deck. The **Versions** list can restore an older list as a draft or deal it as saved. A saved list can play against a mirror or the latest saved version of another Workshop deck. The Commander launcher uses the existing XMage bridge and cached classpath. It resolves printing IDs from the current XMage sets and puts the commander in the deck file’s sideboard as XMage expects.

Table environment 4 freezes shared knowledge revisions at game start and adds combo recall when the active plan calls for it. At Deal, the game record pins the deck version, playbook, prior game references, and the shared MTG knowledge revisions used for recall. The rules switch separately pins the loaded rules data. Completed Workshop games appear in **Games** under their playing deck. Notes from these games are stored as interpretations beside the recorded evidence and are fed back to the matching deck. Workshop transcripts, ratings, and postgame notes stay out of the shared consolidation path. Broader promotion from Workshop evidence is a future step.
