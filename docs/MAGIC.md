# Steve at the Magic table

Magic Steve plays Magic: The Gathering through [XMage](https://github.com/magefree/mage), using the bridge from [mage-bench](https://github.com/GregorStocks/mage-bench) (MIT licensed). The table exists to measure what each of Steve's cognitive pipes adds to his play. Status and plans are in [ROADMAP](../ROADMAP.md) (M-05 onward).

## Pieces

| Piece | Where | Role |
| --- | --- | --- |
| XMage server | `C:\Users\bradl\dev\mage-bench\Mage.Server`, port 17171 | Rules engine. |
| Headless table & bridge | `run-steve-bridge.sh` (MCP on port 19000, cached classpath in `bridge-cp.txt`) | Launches a single headless `BridgeClient` JVM that creates the `Two Player Duel` table, seats Steve (`HUMAN`) and Mage (`COMPUTER_MAD`), starts the match, and serves MCP tools. Exits when the game ends. |
| Steve's brain | [play.mjs](../server/magic/play.mjs) `playGame`, run by [runtime.mjs](../server/magic/runtime.mjs) inside Magic Steve's web server | Asks the local model for each decision and sends the move. One game at a time; the cockpit's Table tab and `play.mjs` on the command line are both clients of it. |

The launchers live in `C:\Users\bradl\dev`, outside the repo. All Java processes need `--add-opens=java.base/java.io=ALL-UNNAMED` on Java 21; without it, the client reports a misleading "wrong java version". The shared settings are in `xmage-env.sh`.

## Bridge build

The `vendor/mage-bench` submodule pins headless CPU match commit `82733b26e817d7a930be0735aed95c1ebf41d034`. The client also has a source patch for that exact commit covering seat telemetry and the ordered transition buffer. The patch captures the eight changed Java files from the separate bridge working tree. [Seat telemetry patch](patches/mage-bench-seat-telemetry.patch)

The Commander build includes [mana auto-tap](patches/mage-bench-mana-auto-tap.patch), [triggered ability choices](patches/mage-bench-trigger-choices.patch), and [terminal evidence](patches/mage-bench-terminal-evidence.patch). The payment patch checks for a second untapped creature before auto-tapping a source with that cost. The choice patch forwards source and rules from a pending ability. The result patch records final life from XMage’s `END_GAME_INFO` callback in the game directory.

Build the installed mage-bench bridge with the seat telemetry patch and its cached `bridge-cp.txt`. Then run `python scripts/build-bridge-overlay.py` from Magic Steve. It builds the additional source patches against the installed bridge and publishes a versioned JAR in `.bridge-build/`. New Commander games load the selected JAR first. Existing games keep the JAR they started with. `MAGIC_LAUNCHERS` can point the build at another installed checkout. The Commander launcher prints its loaded overlay path at startup. See the [live fixtures](TESTING.md#launcher-and-loss-audit-fixtures).

## Running games

In Table Setup, **Pilot** is **Local · Unsloth** or **OpenAI**; there is no model list (2026-12-18, Brad: Gemma only). Local plays the configured model when Unsloth lists it, else the only model Unsloth lists, else the only Gemma (`defaultLocalModel` in [llm.mjs](../server/llm.mjs)); with two candidates and neither configured, Setup says to keep one Gemma and won't deal. The status pill names the model. Deal One and Run Batch pin that exact ID and save each launched game in Stats. Autonomous and Coaching use the same game pipeline. Coaching adds the opportunity to pause, review, or intervene.

1. Start Unsloth Studio with the model loaded. The key comes from `UNSLOTH_API_KEY` in `.env.local`. On the 16 GB card, load the model with a small context and one slot (Studio's context length and parallel settings, or `max_seq_length` and `n_parallel` on `POST /v1/load`). With `--fit on` Studio otherwise picks the largest context that fits; for Gemma 4 26B A4B that was 132,864 tokens and 2 slots, which pushed about 10 GB of its experts into system RAM and slowed prompt reading to about 90 tokens a second. At 12,288 tokens and 1 slot it loads almost entirely on the GPU. Steve's prompts plus a reply fit in 12K.
2. Start the XMage server: `bash /c/Users/bradl/dev/run-xmage-server.sh`, or let `Start Steve.bat` do it (it starts one in a minimized window if none is running or starting, logging to `xmage-server.log`). It takes about a minute; wait for `Started MAGE server`.
3. Start Magic Steve's web server (`Start Steve.bat`, port 3740). Every game runs there: `play.mjs` asks it to start a game (`POST /api/magic/games`), then follows `GET /api/magic/state` and prints the moves and the same final line as before. `--server <url>` points it elsewhere; `--run-mode autonomous` marks a game as autonomous instead of benchmark.
4. Play a batch: `bash /c/Users/bradl/dev/run-steve-vs-cpu.sh 10 planning 0.2`. Arguments are the game count, the mode and the temperature. It ends by printing the summary.
5. Summarize at any time: `node server/magic/summarize.mjs` (add `--json` for the raw numbers).

To play Steve yourself, host a Two Player Duel (Constructed - Standard) in the XMage client and leave a Human seat open. Then run `run-steve-bridge.sh` and `play.mjs --opponent brad`. Those games are stamped and pooled apart from the controlled ones.

## Commander Setup

Open **Table → Setup** for a two-seat match at 40 life in Commander or 20 life in Modern. Select stock precons or saved Workshop lists and choose the pilot and game count. **Deal One** opens the selected live mode. **Run Batch** uses the selected mode from Match settings and pins the deck lists, pilot, environment, prompts, recall settings, deck memory and shared knowledge once. Completed practice games file automatically into the [piloted deck's Workshop archive](#workshop). **Stop After This Game** completes the current game before stopping. **Duplicate Setup** copies a past setup and pins the current memory, model, and shared knowledge when the new run starts. Setup automatically picks the latest saved deck memory revision for Steve's deck, or shows empty memory when no revision is available. **Deck memory → Empty** plays without the deck's memory even when it has some, for a play-to-learn arm beside a seeded one. Restore or train memory in Workshop before dealing. See the [Commander learning roadmap](COMMANDER-ROADMAP.md) for the comparison protocol.

### Overnight: games into Steve's memory

`bash /c/Users/bradl/dev/run-steve-overnight.sh planning 0.2` plays until stopped (a third argument caps the game count). It also needs Magic Steve's web server on port 3740. To stop it gently, create `C:\Users\bradl\dev\STOP-OVERNIGHT`: it finishes the game in progress first. It keeps Windows awake while it runs, restarts the XMage server after two failed starts, stops after four failures in a row, and writes one line per game to `C:\Users\bradl\dev\overnight.log`.

After each game, `play.mjs --file-to` asks the web server for the postgame (`POST /api/magic/games/<id>/file`, local only; [debrief.mjs](../server/magic/debrief.mjs)). Only the server writes Steve's database. The game is replayed into its own chat session (`magic:<id>`, activity `magic_match`): the Table's record of each game turn as the other speaker, and Steve's reasons at the time as his own lines. Then the Table asks how it went, and Steve answers through the whole chat turn: appraisal, recall, mood shift, Warden, behavior trace and `chat_turn` receipt, like any chat. His answer is the recap (`recap.md`; `recap.json` names what he recalled). The session is then saved for training, so it waits in the cockpit's Memory tab with a 🃏 title (gold when he won). Nothing is extracted or admitted until you press Extract and review.

File a saved game later with `node server/magic/play.mjs --file-only <game id>`.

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

An appraisal picks from six reactions, two per dimension: **pressing** and **bracing** (posture), **surging** and **slipping** (momentum), **assured** and **doubting** (confidence), each with Magic moments such as `surging.won_it` or `doubting.reason_missed_move` ([feelings.mjs](../server/feelings.mjs)). The appraisal alone moves the three dimensions: its reactions set the direction (the second counts half) and its intensity (1–5) the size, so a hard loss read as slipping drops momentum by about 0.1. The reply carries no mood shift; and the mood names are on a roll, rattled, all-in, on the back foot, locked in, cautious and steady. Recall describes the dimensions in words such as “losing ground, doubtful.”

**No mind during a game** (cut 2026-12-13, [D-019](DECISIONS.md)). From 2026-12-13 until the cut, each finished game turn got its own appraisal that moved the three dimensions and was written to `mind.jsonl`. His decisions never saw it, so it cost a model call per turn and changed nothing he played. Games don't touch his mood any more: talk at the table and the postgame are chat turns, so they still move it the way chat does. Saved six-emotion moods from before 2026-12-12 read as no mood: they leave no stamp and match nothing.

Memories form from every game, and only the Memory rung reads them (below). Planning prompts never include memories or mood, so their measurements stay clean.

If a bridge logs "already owns active game", the server put Steve back into an older game that never finished. Deal restarts the XMage server by itself; for batch scripts, restart it by hand.

## How a decision works

1. `pass_priority` blocks until Steve has a decision. The bridge itself skips stretches where he has nothing to do.
2. [decide.mjs](../server/magic/decide.mjs) renders the decision: what's asked, the board with rules text, and the legal choices, each ending with its quoted id.
3. The selected pilot answers with one JSON object. The answer is parsed and checked against the legal choices.
4. The move becomes a nomination to the table's Warden ([table-boundary.mjs](../server/magic/table-boundary.mjs)). Only an accepted nomination reaches the bridge. Steve and `table_runtime` are separate principals. Concede is declared but not permitted.
5. A failed answer gets one retry, with the reason. After two failures the runtime passes where passing is legal (`invalid_fallback`), or takes the first legal option (`runtime_forced`).

Priority stops with nothing playable are auto-passed (`auto_passed`) without asking Steve.

With **📜 Rules on the table** ticked in Setup, each decision also opens with a RULES block: the official definition of every keyword on the cards in view (from `data/rules/rules.json`), plus the glossary's Target and Any Target when a target is being chosen or a card says "any target". The decision row records which rules it showed (`rules`), the game's meta says the switch was on, and the summary and Stats keep those games apart from games without it ([D-023](DECISIONS.md)). Dealing with it on fails fast if the rules aren't built.

## The Table, run modes and coaching

In Commander, **Mind & Scoring → Plan** shows the ledger from the selected decision. Decision history shows linked endings and their evidence. Use **Feedback** to open the 0–4 editor. A task can be completed by a recorded cast, and a qualifying visible board can confirm an objective. An ending without qualifying evidence stays unverified. The same rating scale applies when a plan completes, fails, becomes infeasible, or is abandoned.

The cockpit's Table tab ([magic-table.js](../public/js/magic-table.js)) shows the seat-visible battlefield, hand, exile, turn, priority, stack and combat with card art. The **🖼 Cards / ▫ Compact** button in the Table's header (2026-12-18, Brad: follow the game and think about lines while they play) picks full-art faces or the old tiles, kept in local storage; the 🔍 slider beside it sets the faces' size on the battlefield and in the hand (35% to 100%, default 50%, also kept), through the `--card-scale` CSS variable. A face ([card-face.js](../public/js/card-face.js)) shows the catalog's Oracle text through `/api/magic/card`, falling back to XMage's rules cleaned of `&mdash;` and `ICON_` markers. Basic lands stay tiles. A stack ability is drawn as its source's ability with only its text, and an untargeted ability's controller is not shown as its target, as in environment 48's prompt line. The art is Scryfall's landscape art crop, so a portrait face shows its middle. Each player's exile is a faded, shimmering zone beside the battlefield; a card Steve can cast from exile lights up as a choice. A win sets off a one-time celebration (`celebrate` in `magic-table.js`, `victory` in `sparkle.js`). It is display only: nothing on the server waits for it, so filing, memory extraction, receipts and the next deal are unaffected. The dock holds the current decision, coaching and feedback; Mind & Scoring replays decisions and the separate Planner follows the live ledger. See [Commander Setup](#commander-setup) for dealing. Card art and oracle metadata come from Scryfall and are cached in `data/magic/art/` ([card-art.mjs](../server/magic/card-art.mjs)); only the card name is sent. Steve never sees art.

Pink battlefield arrows point from unblocked attackers to the observed defender. Dashed blue arrows point from each blocker to its attacker. An attacker that remains blocked after its blockers leave is labeled on the table. The arrows clear when XMage reports combat has ended.

When XMage offers an explicit cast choice tied to a visible card in exile, Steve's legal-choice line identifies the spell as a cast from exile and includes its visible rules text. This covers offers such as Ragavan's hit trigger even when the bridge classifies the option as an activation. Follow-up decisions carry that description, and the Warden submits the original choice ID. XMage controls permission, timing and payment.

Every game is stamped with a **run mode** in `meta.json`, separate from its rung:

| Run mode | What it is | Pooled with |
| --- | --- | --- |
| `benchmark` | Unassisted, fixed settings: no pausing, no review, no chat. The ablation's numbers. Batch scripts and `play.mjs` use it by default. | Other benchmark games (games from before run modes count as benchmark). |
| `autonomous` | Steve plays alone, but you may watch and chat. Chat never reaches his decisions. | Autonomous games only. |
| `coaching` | You at the table. | Coaching games only. |

In a coaching game you can **pause** (he stops before his next decision of any kind), let **one decision** through, **resume**, **stop** (saved as `stopped`, never filed) and turn on **review each move**. With review on, his real moves wait for you before they are sent: casting, activating, attacking, blocking and picking targets. Ordinary passes and land drops go straight in. A no-block decision with available blockers remains reviewable.

- **Let him**: it goes through the Warden as usual (`coaching: approve` on the row).
- **Reconsider**, with an optional note: he is asked again ("Brad, your coach, asks you to reconsider…"). A reconsidered answer still counts as a legal first answer.
- **Play my pick instead**: you pick the move on the board or in the list. It is checked like his, sent through the Warden under its own principal `brad` (allowed to choose and pass, never to concede or chat), and recorded as `brad_chose` or `brad_passed` with `decided_by: brad` and what he had proposed.

If he fails twice, a reviewed game waits for your pick before the runtime's fallback. Each decision row keeps the review in `coaching`, and the prompt and raw answer are under "What he saw and said".

**Carrying intent between decisions** (table version 2). A spell's steps (its mode, targets, kicker, paying life) are separate decisions. While his own spell or ability is being put together, each step opens with "You're in the middle of casting your Boros Charm; your reason when you chose it: "…"" (`castingLine` in [play.mjs](../server/magic/play.mjs)). It clears at the next priority stop. In a coaching game a reconsider note counts as coaching: it joins your chat lines in "Brad, your coach, said this game:" for the decisions after it, marked "(asking you to reconsider)".

**Talking at the table.** In coaching and autonomous games you can chat with Steve (`POST /api/magic/chat`). Each message runs through the whole chat turn (appraisal, recall, Warden, receipt) in the game's live session `magic-live:<id>` with the `magic_table_talk` activity, and starts with the table as the engine sees it. Chat never makes a move and never edits his ledger. Both sides are written to `coach.jsonl` with the game turn and decision number. In a coaching game your last three lines open each later decision prompt as "Brad, your coach, said this game:". The live session is binned when the game is filed.

**Coaching in memory.** A filed game puts what you said at its game turn as `coach` turns that begin "Brad (your coach, during the game):", each followed by his answer (`coach_reply`). Extraction keeps three things apart (Brad, 2026-12-13): what you taught him is an **instruction** ("Brad advised Steve to …"), which must quote your words; what happened to him is an **experience** and what he concluded is a **reflection**, both quoted from his own turns. Your words back only an instruction, and the Table's turns still back nothing.

### Blockers and priority

The stack appears in a rail on the board's left edge while it holds anything, and slides away when it empties; in a narrow window the rail overlays the board instead. Each item lists its order, owner, ability and targets (card targets as art chips, players as 🎯 pills). Targets glow gold on the board with a 🎯 badge; XMage reports a player target as `{name: "Steve (you)", id: "p2"}`, an id no card carries, so players are matched by name. A stack item whose text makes a player discard or reveal their hand also flags that player's hand count, and Steve's visible hand. Recorded audits keep only a stack item's name, owner and targets, so a replay fills the text in from the card catalog. Hovering a stack item brightens its targets; hover a stack item to see its specific ability when XMage supplies the text, along with its owner and any targets. A recorded board without a captured stack says so in the rail.

In coaching with Review enabled, assign each creature under the attacker it should block, then choose **Play my pick instead**. The same attacker may have several assigned blockers. Menace requires two or more distinct blockers on that attacker, or it goes unblocked. The model receives the same grouping rule and the runtime checks the complete declaration before submission. XMage handles combat legality. Proposed and recorded assignments show both creature names when available. The review can stay open when Steve chooses no blocks and blockers are available.

## The Planning rung

`--mode planning` (or `run-steve-vs-cpu.sh N planning 0.2`) gives Steve a ledger of goals and plans that lasts the game ([plans.mjs](../server/magic/plans.mjs); ROADMAP M-07, Brad 2026-12-13). Everything else is Baseline's: the same primer (plus a short section on the ledger), decision text, legality, fallbacks and Warden.

- **Goals and plans.** A goal is what he's going for ("race them before their landfall gets going"); a plan is a concrete way to reach one goal ("hold Burst Lightning for their first flier"). Each keeps its id for the whole game (`goal1`, `plan1`…, never reused). A revision adds a version under the same id. Statuses are active, achieved, abandoned (he dropped it) and invalidated (the game made it impossible). At most 3 active goals and 4 active plans, each under 120 characters.
- **The planning call.** At the first decision of each of his own turns, before he's asked anything, one extra call ([planning-call.md](../server/magic/prompts/planning-call.md)) shows him the board, XMage's history since his last planning, his active ledger, any flags and the next free ids. He answers `{"ops": [...]}` with `establish`, `keep`, `revise`, `achieve`, `abandon` or `invalidate`, each with a reason. Ops are checked one at a time (card ids must be his and in the right zone, ids must be active, limits hold). If any is refused, he's told why and sends the whole answer again; ops from the retry that still fail are dropped (`partial`), and a call with nothing usable leaves the ledger as it was (`plan_failed`). First-try answers are `planned`, and fixed ones `planned_after_retry`. Closing a goal closes its active plans (recorded as `cascade`). A revise that changes nothing counts as a keep, marked `unchanged_revise`: in the shakedown Gemma used it that way, and refusing it cost a retry in about four planning calls out of ten.
- **Plan kinds.** `hold` (keep these cards in hand), `use` (play or attack with them when he can), `protect` (keep these creatures out of combat), `defend` (keep these creatures home to block: attacking goes against it, blocking carries it out; environment 29) and `open` (anything else, no cards).
- **Flags.** When a card a plan names leaves his hand and battlefield, the runtime raises a flag. It stays in the ledger until he answers that plan with any op. The runtime never edits his ledger.
- **Decisions.** Each decision prompt starts with the active ledger only, latest versions and open flags. The full history stays in `plans.jsonl`, so the prompt doesn't grow as the game goes on (each decision records `ledger_tokens` to prove it). His reply may add `"serves": "plan2"` (or `"none"`).
- **Adherence.** After each of his moves, the runtime judges it against every active hold, use, protect and defend plan: `consistent` (carried out or kept to), `contradicts` (went against a plan he hadn't revised or dropped) or `unrelated`. Hold: casting a held card contradicts, and holding it when it was castable is consistent. Use: playing or attacking with it is consistent, and passing or attacking without it when it was offered contradicts. Protect: attacking or blocking with it contradicts. Targeting a card is never casting it. His `serves` claim is recorded apart; a `claim_mismatch` is claiming a plan while going against one.
- **Postgame.** A filed planning game puts his plans for each turn ("My plans this turn: set plan1… because…") before his moves in his own lines, so extraction can quote them.

The summary adds a planning block: planning calls and their accuracy, extra tokens, goals and plans per game with their statuses, plan life in turns, revisions per plan, adherence (runtime verdicts), claims (his `serves`), flags answered, drift (plans kept through two or more planning calls that never showed in his play), and the ledger's size in the first and second halves of games. Closed plans are split by who closed them: Steve on his own, Steve answering a flag (a card the plan named had left play first), or the cascade from its goal. Planning latency is the median and 90th percentile time of a planning call. The runtime only measures; it never corrects his strategy.

## The Memory rung

`mode memory` adds recall of reviewed memories to Planning. The Table defaults to `knowledge`, which also retrieves shared domain knowledge. Both run through the web server.

- **When he recalls.** Twice over: at each turn's planning call, searching with the cards in his hand and in play on both sides plus his active goals and plans (5 memories shown); and at every decision he's asked, searching with the question, the stack and the choices (3 shown).
- **The search** is the chat's own (`searchMemories`: words and meaning, salience, the score breakdown), with no appraisal and no mood: feelings don't shade a game's recall. Only memories the search matched are shown; one joined only by a link to a match is left out. Nothing recalled is saved back, and game recalls don't count toward chat's repetition.
- **What he reads.** "Things you remember from past games:", one line each: "Brad taught you: …" for an instruction (your teaching stays under your name, D-016), "your note (mistake): …" for his own. The primer gains a short section: use one when it fits the board, ignore it when it doesn't.
- **Records.** Every recall is a line in `recall.jsonl` (query, candidates, the memories shown, and the full selected / skipped / displaced breakdown), and on its decision or planning row as `recall`. `result.json` totals count recalls, memories shown and how often each memory id came up. The Table keeps the last 20 for the mind screen.

On the Table's Memory screen, **Live recall** follows the newest prompt. Pick a numbered decision or planning prompt to hold it open while play continues. The panel groups recalled lessons and shared Magic knowledge, with the text Steve received, the retrieval scores and filters, and any recorded conversation, game, or knowledge evidence. The picker shows recent prompts and keeps the one you're inspecting available as new prompts arrive.

### Situated domain knowledge

Shared Magic knowledge is one library for every deck and is recalled the way memories are (Brad, 2026-12-15; [D-028](DECISIONS.md#d-028-domain-knowledge-is-global-situated-and-learns-from-commander-practice-games-2026-12-15-status-accepted)). At each planning call and decision, knowledge recall gets the same situated context as memory: the decision type, his active strategy and objectives, and the board.

- **The matchup (environment 24).** Every deck has an archetype (Aggro, Tempo, Midrange, Control, Ramp, Combo) and secondary themes (graveyard, artifacts, tribal, tokens, sacrifice, …; [archetypes.mjs](../server/magic/archetypes.mjs)). Seeded decks take the archetype from their seed strategy ("Toolbox" plays as Midrange) and curated themes; an unlabelled deck is unknown, never guessed. Each game's `meta.json` records `matchup`: Steve's labels, the opponent's actual labels, and what Steve was told (`disclosed`, `disclosure: "given"`; today the same as actual). Every planning and decision prompt opens with `=== MATCHUP ===` ("This is a Modern game: two players, 20 life each. You are playing Ramp (Urza Tron; themes: …) against Aggro (Boros Energy; …)"). Since environment 25 that line is where Steve learns the format: his identity line is format-neutral ("a Magic: The Gathering player"); before, every Modern game told him he was "a Commander player". Setup shows the chips and filters by archetype; the Table shows the matchup banner.
- **Scope, checked first (environment 24).** Each principle carries a scope ([knowledge-scope.mjs](../server/knowledge-scope.mjs)): format, his archetypes, opponent archetypes, his themes, opponent themes, one deck, phases (opening hand, development, combat, end game) and decision types. Empty means any. The gate checks them one at a time before any scoring and records the first that fails ("for a different opponent archetype", "Modern only", …). **Unknown never means any**: when the opponent's archetype wasn't disclosed, only lessons that name no opponent archetype or theme pass. Planning skips the phase check (it plans the whole turn) but keeps the decision-type check. A principle with no scope (from before environment 24) falls back to the topic gate below.
- **The topic gate.** For a principle without phases or decision types, a topic that doesn't fit the decision is kept out: opening-hand principles appear only at a mulligan, and only mulligan topics (opening hand, mana and curve, top end, combo requirements) appear there.
- **Decision types** come from what XMage asks, not its action type alone (environment 24): casting is `priority`; bottoming cards for a London mulligan is `mulligan`; `mode`, `x_value`, `target` (a "target" or a player), `library` (scry, ordering, searching), `discard`, `declare_attackers`/`declare_blockers`, and `choice` for the rest.
- **A floor.** A principle that passed the gate still has to score at least 0.43 of the most it could (3 of 7 at default weights; `min_share` in the knowledge weights). Before, the best four always filled the slots.
- **Situation tags** come off the board: early, mid or late game; his life or the opponent's low (12 or less); ahead or behind on board (4 power or 3 creatures apart); a wide board (5 creatures) on either side; an open board; an empty or full hand; short on lands or flush with them; attackers coming; something on the stack.
- **Seven factors**, each 0–1 times its weight (`knowledgeWeights` in the recall config, set with the 📚 sliders in Recall tuning): shared words; decision fit (racing is made for declaring attackers); his objectives; conditions, meaning the tags the principle's "Applies when" and the situations it was learned in name, and how many hold now, lowered when one of its exceptions holds; how closely it is aimed (a matchup lesson 0.85, an archetype lesson 0.7, a fundamental 0.55; a principle from before scopes keeps the old guess from his strategy's words); standing (supported 1, hypothesis 0.7, contested 0.5); and evidence for against evidence against. A principle nothing in the moment speaks to is kept out and recorded.
- **Examples, not repeats.** When a recalled deck memory is the example a recalled principle was learned from, it is shown under the principle as "Your example with this deck: [m96] …" instead of in RECALLED LESSONS. It still counts as shown, so he can cite it.
- **Where a learned lesson applies (environment 24).** Each piece of evidence carries its game's matchup. The runtime writes the scope from it; Steve only says how far a lesson reaches (`reach`: this matchup, his archetype against anyone, anyone against this archetype, or everyone), which themes it is about, and when it applies. A lesson wider than its evidence stays a hypothesis until games across two archetypes on the widened side, or Brad's coaching or ratings, back it. Deck-memory lessons from a game record the opponent archetype they were learned against and Steve's reach (`matchup` by default, or `any`); recall keeps a `matchup` lesson away from other opponents and from an undisclosed one.
- **Learning from play.** Once a Commander practice game's conversation is reviewed, the deck memories drawn from it, the decision records they index and Brad's ratings teach the library (the transcript isn't read again: it was read once, to make the memories), each stamped with its deck and each decision with its situation. Brew conversations and the memories from them stay deck memory; benchmark games never teach. Knowledge holds general principles only: no card names, and nothing a card's rules text already says. A principle drawn from one deck's games stays a hypothesis until Brad coaches or rates it, or a second deck's games back it.
- **Frozen for experiments.** A game snapshots the library at Deal and records each principle's revision; a batch reads one snapshot for all its games. **Shared knowledge** off in Setup plays with none.
- **Where to look.** Mind & Scoring's Recall stage lists the principles below the memories: the situation it was checked against, each principle's scope ("Applies: Ramp vs Aggro · combat"), factors, which conditions hold, the memory folded under it, and what was kept out and why (with the score against the floor). The Knowledge page groups the library by his archetype, then by opponent archetype ("Fundamentals · any deck" first), with theme, phase and format pills, and shows each principle's decks, examples and the situations behind it.

**Lessons and their sources** (Brad, 2026-12-13: Steve may learn from his own experience, but never treat his own interpretation as independently verified evidence; [lessons.mjs](../server/magic/lessons.mjs)). Each memory he recalls is labelled by where it came from:

| Source | What it establishes | He reads |
| --- | --- | --- |
| Game record | What actually happened | "In a past game: …" |
| His reflection | What he believes happened and why | "You thought after a game: …", plus "(the game record backs this up)" or "(… contradicts this)" once checked |
| Brad's coaching | What Brad taught him | "Brad taught you: …" |
| Later play | Retired 2026-12-15 (a model's guess, below) | nothing |

The source comes from the memory's category (`instruction` is coaching, `game_record` is the record, everything else is his reflection). His memory rows are never rewritten: checks and track records go to an append-only ledger, `data/magic/lessons.jsonl`.

- **Checking his reads.** "🔎 Check his reads against the records" on the Table runs each unchecked reflection against the record of the game it came from (XMage's history turn by turn, plus his moves in card names), one model call each, reasoning before the verdict: grounded, contradicted or not addressed.
- **Later play (retired 2026-12-15).** A model used to judge, after each game, whether each move "followed" each lesson shown for it, and credit the game's result to every lesson it said he followed; Steve read the count ("[followed in 2 games: 1 won, 1 lost]"). Brad retired it the day Commander games started feeding it: "that's theater". The judge sees one line of a move, vague lessons pass every time, and one game's result lands on every lesson at once. Old rows stay in `lessons.jsonl` and nothing reads them. Whether a memory changes a move belongs to replaying the decision without it ([decision replays](TESTING.md#decision-replays)).
- **The track-record factor** in situated recall mixes Brad's ratings of the moves a memory came from and the record check of a reflection (grounded 0.8, contradicted 0.15), each weighted by how much of it there is; 0.5 when nothing is known (`trackRecordScore` in [lessons.mjs](../server/magic/lessons.mjs)). Before environment 16 it read both under the wrong field names, so every memory scored 0.5.
- **A belief from play** (a deck memory extracted from a game) reads "From your games with this deck: …", not "While brewing this deck you worked out … (untested in play)".
- **Talking a decision through.** "💬 Talk it through" on any decision opens its own chat (session `magic-review:<game>:<n>`, activity `magic_decision_review`), pinned to what he saw, what he did and why. "✨ Make lessons and close" compresses it into at most 4 lessons, reasoning first, and the code checks the evidence: coaching must cite one of your turns, a reflection one of his, a record lesson must quote the game record word for word. Checked lessons go straight in after a snapshot (the conversation is the evidence); the conversation's rows stay, binned. The pattern is Brad's shitpost-malone review loop.

**The record is the evidence; memories index it** (Brad, 2026-12-13: "Unify the evidence, not the interpretation"; [evidence.mjs](../server/magic/evidence.mjs)).

| Layer | Holds | Where |
| --- | --- | --- |
| Decision record | What he saw and could do, what he did, his reason, the result | `decisions.jsonl`, `result.json` |
| Brad's evaluation | Score, tags, the better play | `scores.jsonl` |
| His evaluation | Recap, reflections | the filed game, his memories |
| Episodic memory | What happened and how it was judged, pointing at its decisions | memories |
| Semantic knowledge | Principles, conditions, exceptions, the decks and situations behind them | the knowledge library |

- **A memory finds its decisions** through the turns and quotes it was extracted from: a quote on a numbered line names that decision; otherwise the turn's `decisions` stand. A lesson from talking a decision through names that decision.
- **Knowledge sleep reads the records.** Each memory brings its decision records, read from the game folder: the board he saw, the legal choices, the move and who made it, his reason then, how the game ended, Brad's ratings, and which memories index it. So an extraction error can't become a lasting misconception: the record sits beside the memory.
- **A rating enriches, never duplicates.** A rating given after extraction brings its decision's record back to the next night under a new ref (`decision:<game>:<n>@<rating>`), next to the rating itself. It makes no memory.
- **Recall shows the rating.** A recalled memory whose move Brad rated says so: "(Brad rated the move it came from 0/4, Blunder)", lowest first.

**Memory quality is the lever now.** A probe on a copy of his database (2026-12-13), before any Memory game: at a Boros Charm mode choice, his top recall is his own note "Steve values … Boros Charm's double strike option on key attackers", a lesson drawn in environment 1, when he couldn't tell whose creatures were whose. Recall works; what it recalls is only as good as what was reviewed in.

## Strict mana payment

For a fixed-cost cast, Steve can specify an ordered list of untapped mana sources in `mana_plan` with `auto_tap: false` (any source with a usable mana ability since environment 49; see [Mana sources by ability](#mana-sources-by-ability)). The Warden path checks the fresh seat state and legal cast before sending payment. **Mind & Scoring → WireSteve → Delegated payment** shows each stage and the observed taps or discrepancy. [Local smoke](TESTING.md#local-gemma--unsloth-payment-smoke)

## Planner and decision replay

Open **Planner** to follow the latest recorded decision or pin a decision from the same timeline in **Replay**. The newest turn is at the top, and the newest decision is first within each turn. The selected decision controls the intent, board, policy trace, execution, and recall panels. Routine passes are grouped, and rows with retries, failures, conflicts, or strategy changes stay visible. The board before the choice, the bridge response, and the events recorded afterward each have their own source. **Inspect decision** links on grounded game lessons open that game and decision directly. Older records show gaps where the necessary evidence was never captured.

**Active plan** at the top shows the current game’s strategy and active or proposed ledger entries while a game is running, including while you inspect an earlier decision. When the table is idle it summarizes the selected game’s final ledger or last recorded plan and labels the source. **Intent at this decision** stays pinned to the decision below.

Use **Send to open Game Table** under **Before Steve decided** to draw the recorded position with the Table’s card art, hand, stack, and combat arrows. Keep **Game Table** selected in an idle cockpit tab. The most recently focused idle Game Table receives the snapshot and follows Planner selections. **Return to live game** stops following.

For the grounded extraction experiment, run one **Autonomous** game with **Deck memory → Empty** and shared knowledge enabled. Use a one-game **Run Batch** to preserve the Setup settings and game record. The finished game files automatically under the piloted deck in **Workshop → Deck Memory**. Select that game when you’re ready to extract. [Commander learning roadmap](COMMANDER-ROADMAP.md#phase-ii-calibration-game)

Open **Extraction details** on the game to see the latest attempt’s candidates, checked decision numbers and reasons each candidate was sent to review or rejected. The report also shows when Steve proposed zero lessons or the run failed. Use **Extract again** on older games to record a report under the current prompts.

For a per-move retrieval session, choose **Coaching → Calibrate retrieval** in Match settings and use **Deal One**. It starts paused and uses one deck memory revision, shared-knowledge snapshot, and prompt and recall configuration. **Step** asks Steve for the next model decision and holds the proposal before submitting a move. Forced passes still advance by themselves. **Mind & Scoring → Live** shows the held decision and its recall. Use **Coach & Score** to submit the reviewed move. Memory, knowledge and scoring changes are blocked while the session is active, and the session skips postgame filing.

The `calibration.jsonl` record makes a held proposal available to the replay tool before XMage receives it. Use `--as-recorded --prompt recorded --memory recorded` to preserve the captured system prompt, board and legal choices while replacing deck recall. `--memories` compares context caps, and `--recall-config <file.json>` overlays retrieval settings such as the memory weights on the recorded configuration. The replay keeps the recorded shared-knowledge text. See the [calibration protocol](COMMANDER-ROADMAP.md#experience-and-retrieval-calibration).

Rate a move in **Table ? Coach & Score** or use **Feedback** on a reviewable decision in history. The editor holds the move, reasoning and draft until you save or dismiss. If you draft on a proposal, save after XMage records the same attempt. If the proposal changes, dismiss that draft and rate the completed move. Notes come from the feedback fields.

**Table → Memory** follows the active match by default. The timeline puts new actions at the top as they arrive. Citations appear once Steve records his decision. Choosing a saved game holds that view open. Use **Live game** beside the dropdown to resume following play.

Use [**Planner**](#planner-and-decision-replay) for the shared decision timeline. **Mind & Scoring → Replay** shows the recorded pipeline stages, including task feasibility from the scheduler. Since environment 33 Steve also sees that schedule, as the TASK TRACKER block in each decision prompt (`trackerLines` in [scheduler.mjs](../server/magic/scheduler.mjs)):
- **Ready** tasks, each with the choice that carries it out and the tasks it came after. All of them are listed, in plan order, which is not a priority.
- **Blocked** tasks with the reason, **pursuing** tasks, and the last three **done** tasks. A task counts as done only when the game's evidence confirmed it, never because he chose its action.
- A ready task whose card a matching policy covers carries a ⚠ line. Readiness never overrides a policy or the Warden; the block is information, and the Warden still checks every move.
- Ready is an option, not an order. When he picks something else, he may add `"defer"`: `threat`, `better`, `save` or `changed`. The outcome records it, keeps an unrecognized reason as `defer_raw`, and flags a move that casts a task still waiting on another (`dependency_violation`).

The Planner shows the tracker at each decision as a glowing **Task tracker** card above the ledger: ready rows pulse green, policy warnings are amber, completed tasks are gold. Under it, "Exact text in his prompt" holds the lines verbatim, so poor judgment can be told from missing information, followed by what his move did. The timeline marks each decision ▶ (took a task) or ⏭ (deferred, with his reason), and flags "Ahead of plan". The Active plan panel ends with the game's task numbers as chips. Each game's `totals.tasks` keeps the numbers: ready decisions, ready-task uptake, deferrals with and without a reason, dependency violations, verified completions, tasks he abandoned, and decisions that name a task in `serves`. Uptake is a baseline, not a target: before the tracker it was 28 of 41 (68%) over seven games, and a justified deferral is good play.

### Execution attempts

Environment 34 (2026-12-18) separates three task states: **ready** (the intended action is offered now), **in progress** (an attempt has started and has no result yet) and **completed** (the game's evidence meets the criteria). It came from the first environment 33 games: tasks like "Grist -2 on Tamiyo" sat at "pursuing" for 199 decisions, while Grist's abilities were on offer 16 of those times.

- **Exact ability and copy.** A task may carry `"uses": {"card", "id", "ability"}`, validated when the plan is made. It is ready only when that permanent offers an ability starting with `ability`; "-1" does not match "-10". It means what to do, while the criteria still decide completion, so "+1" and "-2" are separate tasks. Without an id, two qualifying copies are shown as "either copy".
- **Grounded reasons.** "Grist, the Hunger Tide (p23)'s -2 isn't offered now", plus "(you used it at #140 this turn)" only when an attempt in the record shows it.
- **Attempts** ([attempts.mjs](../server/magic/attempts.mjs)). Taking a ready task, or naming a `uses` task in `serves` while activating another permanent, starts an attempt with its own id (`x1`, `x2`; a retry is a new one). Follow-up decisions (ability, target, payment, cancel) join it until the next priority stop. Attempts live apart from the ledger: an abandoned task marks them `parent_closed` and they keep being followed.
- **Divergence.** Picking a different ability, or another permanent, than the task intended is recorded with both and the chain is not credited. It shows live as a red ⚠ chip in the Table dock, as a "Task divergence" flag in the Planner timeline, and in `totals.tasks.divergences`.
- **Results.** `canceled` (nothing logged, not on the stack), `activated` (logged, never on the stack, as with mana abilities), `effect_observed` (the task completed on evidence while the attempt was open), and `unknown`. XMage's stack entries carry only owner and name, and its log names neither the ability nor what "A spell was countered" countered, so `resolved` and `countered` wait for a bridge that reports them. Identical stack entries make attempts `ambiguous`, and none of them closes until all have left.
- **Authority.** Attempts are bookkeeping. Nothing consults them for permission; a task in progress offers no option, and every follow-up still goes through validation, policies and the Warden.

`totals.tasks` adds `attempts`, `attempt_results`, `divergences`, `ambiguous` and `parent_closed_while_open`. The Planner's tracker card shows the attempt a decision belongs to (amber, red when diverged) and attempts that closed there; the timeline marks each step ⏳ and each result ◆.

### Static facts and planning coherence

Environment 35 (2026-12-18) came from three mistakes in last night's games, all on GPT with no knowledge or memory in the prompt. He made Ketramose a blocker with 3 cards in exile (it needs 7), set a policy "Keep Ketramose home; it cannot block yet", and played around a basic Island while his Hallowed Fountain and Undercity Sewers were already Islands for the Merfolk's islandwalk. Each time the rule was in the prompt and he worked it out wrong, so the board now works it out ([static-facts.mjs](../server/magic/static-facts.mjs)).

- **Restrictions.** A creature with "can't attack or block unless there are N or more cards in exile" carries "can't attack or block now: 6 of 7 cards in exile" (or "can attack and block now (7 of 7)"). In hand it reads "if cast now: …". Exile is counted across every zone, and XMage's own count line wins when the card shows one. "Now" matters: the count can change before the next combat.
- **Land types.** Nonbasic lands show their basic types from the catalog, "p29 Hallowed Fountain (Plains Island)"; a "nonbasic lands are Islands" effect (Harbinger of the Seas) overrides them.
- **Landwalk.** An attacker with islandwalk carries "can't be blocked by you: islandwalk, and you control Islands (Hallowed Fountain, Undercity Sewers)", or says it can be blocked when he has none.
- **Defend commitments**, in three cases:
  - *Immediate* (bound to this turn): refused when the creature can't block now, with its status as the reason.
  - *Conditional*: allowed when `"prerequisite"` says how this turn sets up what it needs; recorded as `defend_condition`.
  - *Future* (a longer bind): allowed, and rechecked at each combat window. A COMMITMENTS RECHECKED block says "keeping it home blocks nothing this combat" when it still can't block; the lines are kept as `defend_recheck` on the decision row.
- **No planning mid-cast.** While a spell or ability is being put together (alternative costs, targets, payment), flags and planning wait for the next priority stop, recorded as `planning_trigger: deferred, spell_in_progress`. In game 03-09 the planner ran during Solitude's evoke, read "Solitude is no longer available", and threw out a working plan.
- **Strategy changes.** A new strategy after the first needs a `why` saying what changed. Churn stays observational: two changes in a turn can be right. `totals.strategy_changes` keeps the count, the count per turn and the reasons, and the Planner timeline flags "Strategy churn (N this turn)".

### Shocklands and decision context

Environment 36 (2026-12-18) came from shocklands. XMage asks "pay 2 life? (otherwise Hallowed Fountain becomes tapped)" outside priority, and that prompt had no hand and no lands. He paid 34 of 38 times that day; 16 of those lands were never tapped before his next untap, 32 life with no observed use. His reasons were guesses, such as "enables casting Tarmogoyf this turn" with one land.

- **The question now carries its facts** (`landEntryLines` in [decide.mjs](../server/magic/decide.mjs)): what the land adds, his other untapped lands, which known spells only it makes castable (instant speed marked, sorceries on the opponent's turn marked as waiting), which are castable either way or neither, and costs not counted (X, alternatives). When nothing changes it says "No additional currently known spells become castable by entering untapped." It always names what isn't counted: activated abilities, draws, another land drop, bluffing. These are facts, not a verdict.
- **Exact land payment.** `landPaymentGap` used to spend Hallowed Fountain on {W} and then find Godless Shrine unable to make {U}, so No More Lies read as unpayable. It now searches exactly before saying no. This also corrects turn feasibility.
- **Telemetry** ([land-entries.mjs](../server/magic/land-entries.mjs)) follows each payment to his next untap. `totals.land_entries` holds `asked`, `paid`, `declined`, `life_spent`, `used_before_untap`, `unused` and `unused_life` (unutilized, not necessarily wasted: held-up interaction has value), `enabled_observed` (every land tapped at once, so the payment's mana was demonstrably spent), `necessity_unknown` (used while another land stayed untapped), and `paid_when_prompt_said_none`. Replayed over the day's games: 34 paid, 68 life, 18 enabled, 16 unused.

**Context audit (2026-12-18, all that day's games).** Priority prompts carry hand, board and mana. Most other decision types carry the board but no hand. Where the hand matters to the choice, that is a gap. The next case is library searches: fetchland targets ("Select a Swamp or Forest card", about 37 that day) and tutors are picked without seeing the hand, though which land to fetch depends on it. The aim is a decision-context contract: every prompt has what is needed to judge its choices, not the whole game.

### Card references and fetchlands

Environment 37 (2026-12-18) came from the first Gemma 4 12B game (2026-12-18_16-30-00, Burn against Scapeshift). Its plan to cast Dragon's Rage Channeler on turn 1 was coherent; the harness stalled it twice.

- **Card references keep their identity** (`cardReference` in [plans.mjs](../server/magic/plans.mjs)). Gemma wrote `{"name": "p10 Arid Mesa"}`. No card has that name, so "Play p10 Arid Mesa" never completed, and "Cast DRC", set to follow it, stayed blocked all game. Now:
  - an id with the card's own name, "p10 Arid Mesa" or "Arid Mesa (p10)", becomes `{name: "Arid Mesa", instance: "p10", ref_from: "p10 Arid Mesa"}`, and that criterion counts only p10;
  - an id that isn't visible, or that names another card, is refused with what the id is;
  - a bare name means any copy and must be a visible card, a catalog card or a token.

  Card ids persist from hand to battlefield, so instance matching holds. A `cast` criterion keeps its instance on record, but the log names only the card, so it is confirmed by name.
- **Direct and accessible mana.** MANA AVAILABLE now adds "Immediately producible mana from untapped lands: 0" and lists each fetch under "Available fetch activations", e.g. "p10 Arid Mesa: direct mana none. Available action: tap, pay 1 life, sacrifice to search for a Mountain or Plains card. Potential mana: depends on the land fetched and how it enters." It never says the fetched land enters untapped. In the Gemma game, "Untapped lands (2)" for two uncracked fetches read as two mana, and Channeler waited until a Barbarian Ring arrived on turn 3.

### Life objectives and planner recovery

Environment 38 (2026-12-18) came from two Gemma 4 12B Burn games (16-46-03 and 16-52-40) whose planners never got past turn 1. Gemma's objective in every planning call was "Reduce Mage's life to 0", and nothing could express it.

- **Life criterion.** `{"kind": "life", "player": "opponent", "max": 0}`, or `"min"` for "stay at or above". It is checked against the visible life totals; the scheduler treats a life task as pursued, not as a card to cast. The planning prompt shows a Burn example.
- **"count": 0 means none.** It is read as `"max": 0`, recorded as `normalized: "count 0 read as max 0"`, instead of refused.
- **Broken ops don't sink the reply** (`salvageOps` in [play.mjs](../server/magic/play.mjs)). Gemma wrote `{"kind":"control","player":"opponent","life_total","max":0}`, a key without a value, so the whole reply failed. It sent the same reply 8 times, because the retry only quoted the parser's position. Now the ops list is split op by op: the ops that parse are applied, each broken one is quoted with what's wrong and the shape he probably meant ('"life_total" has no value…; a life total is its own criterion: {"kind": "life", …}'), and a reply identical to one that already failed is named as a repeat. Attempts record `salvaged`, `broken` and `repeat`; the scorecard counts salvaged replies and identical resubmissions.
- **Other ways to cast.** A cast option names the card's alternatives from its rules: "Rift Bolt (cast, {2}{R}, or suspend 1 for {R}: cast free at your next upkeep, not now)", plus evoke, spectacle, dash, overload, blitz and emerge. Gemma passed on turn 1 with "cannot cast Rift Bolt", and later expected a suspended Bolt to "win the game immediately".

### Op normalization

Environment 39 (2026-12-18) came from the first Gemma 4 12B game that drove the planner (16-59-14: 14 of 21 planning calls succeeded, lost to Merfolk). Its top refusal, 12 times, was closing an entry with `"reason"` where the contract says `"why"`.

- **Normalized before validation** (`normalizeOp` in [plans.mjs](../server/magic/plans.mjs)), then every existing check runs on the result:
  - `"reason"` → `"why"`;
  - `"note"` → `"why"` only on a closing op where it is the only text;
  - `"update"` → `revise`, `"remove"` → `abandon`;
  - `{"op": "task", ...}` (or another entry type) → establishing one, only when it has no other `"type"` and names no existing id.
- **Conflicts and ambiguity are refused, not guessed:**
  - a `"why"` and a `"reason"` with different text;
  - `"op": "task"` with `"type": "cast"`;
  - `"op": "task"` naming an existing task4.

  Each refusal names the field and the op to send instead. `{"report": "task4", ...}` is pointed to `complete`, and "Explain why" names the entry and the op.
- **Provenance.** Each applied or refused item a normalization touched carries `normalization: {original, normalized, transforms, outcome}`. The scorecard counts normalized ops that applied and that were still refused.
- **Also from the replay:**
  - Closing an entry that the same answer already closed by cascade (abandon plan1, then abandon its task4) is a recorded no-op. Before, it was refused and failed the reply.
  - A bare id such as `"p53"` names the visible card it is.
- **Duplicate active tasks.** Tasks under one parent with the same criteria (card instance included) and `uses` are flagged in the ledger: "[duplicate of task2: same criteria; keep one, abandon the rest]". The planning row records `duplicate_tasks`. Nothing is merged.

Replayed against the game's recorded ledgers and boards, refusals fell from 45 to 27. All of the "reason", "update", "remove" and cascade refusals resolved. The rest are real contract violations: references to closed or missing parents, ambiguous ops, completion claimed without evidence, and cards not where he says.

### Reply-local labels

Environment 40 (2026-12-18) came from Gemma 12B's win 17-15-35. 13 of its 21 refusals were one pattern: he numbered his own new entries and pointed at them. He wrote `{"type": "objective", "id": "objective3"}` then `{"type": "plan", "for": "objective3"}`, but the ledger numbered the new objective objective5. objective3 was an old, closed entry, so the plan and its tasks were refused.

- **Labels last one reply.** An `"id"` on an establish is a label for that reply only. Later `"for"`, `"id"`, `"after"` and `"bind"` in the same reply resolve to the entry it created, or to the entry deduplication reused. The ledger still assigns every persistent id.
- **Failure isolation.** If the labelled establish is refused, every later reference to the label is refused too ("names the entry this reply tried to establish as objective2, which was refused. It does not mean objective2 from earlier in the game"). A failed establish never authorizes an op against an unrelated historical entry.
- **Refused:**
  - the same label on two establishes in one reply;
  - a label equal to an entry that was active before the reply (use revise, or leave "id" out);
  - a reference to a label established later in the reply.

  A label equal to an id the ledger just assigned to another of his new entries in the same reply is not a collision. Inside his reply, his label wins.
- **`"after"` a card id.** `"after": ["p45"]` resolves to the task whose criteria name instance p45. The task must be in the same plan, and exactly one must match; otherwise the op is refused with the candidates. The stored dependency is the task id, and it is met only when that task is `completed` from XMage evidence. Seeing the card leave his hand doesn't count.
- **Provenance.** An establish with a label carries `label: {label, assigned, reused?}`. An op with a resolved reference carries `resolution: [{field, original, resolved, outcome, op_outcome}]`. The outcomes are label_resolved, label_resolved_to_existing, label_failed, label_later, card_resolved, card_ambiguous and card_unmatched.

Replayed from the recorded ledgers and boards, refusals fell from 21 to 11 in 17-15-35 and from 45 to 13 in 16-59-14. What's left are real violations:
- a policy with no `scope.decisions`;
- `"kind": "prefer"`;
- `requires` naming a card in hand;
- the plan cap;
- completion claimed without evidence;
- cards not where he says.

### No silently dropped fields

Environment 41 (2026-12-18) came from Gemma 12B's 2-to-1 win, 17-47-36. Seven of its ops carried `"requirements"`, which nothing read: they were accepted and the constraint vanished. Brad's point: a refused op is observable, but an accepted op that silently loses a constraint misrepresents what Steve meant.

- **Read tracking.** Each op of a commander ledger is wrapped in a Proxy (`trackReads` in [plans.mjs](../server/magic/plans.mjs)) that records every field read, nested objects by path (`scope.decisions`).
  - If the op applied but a non-empty field was never read, the ledger is rolled back to before the op and the op is refused. The refusal names the field, gives a hint where one exists (`source`, `steps`, `authority`, …), lists the fields that were read, and sets `unread_fields`.
  - A field that repeats the target entry (`"text"` on `abandon task7` equal to task7's text) is an echo, not a loss.
- **Criteria** are copied before they are read, so they have an explicit schema per kind: life, cast, and control. A cast criterion with `"player"` is refused, because a cast counts only his own casts. When a criterion names more than one selector, the ones not counted are recorded in `normalized`.
- **Aliases read where unambiguous:**
  - `"requirements"` → `"requires"`;
  - `"plan_id"` on a plan establish → its label;
  - `"objective_id"` on a plan → `"for"`;
  - an establish with no `"type"` and an id such as `objective5` → that type.

  Conflicting pairs are refused. `"lessons"` on an op is kept on the applied item and counts with the reply's citations.
- **Changed guard.** A planner op claiming `"authority": "operator"` used to be accepted with the claim ignored. It is now refused, naming `"authority"`. Authority is still stamped only by the runtime.
- **Audit over every recorded game.**
  - GPT never sent an unread field (71 games).
  - Gemma's unread fields, once the aliases are read: `source` 37 (free text such as "standard_burn_play"), `note` beside a `why` 5, `steps` 2, a nested `tasks` list 1.

### No speculative ids

The planning prompt ended with "Next free ids: objective5, plan7, …", and the system prompt said to "establish entries in parent order using the next free IDs". That encouraged him to guess how the ledger would number new entries, and the runtime can't guarantee that guess.

- **The prompt** now says the ledger numbers new entries, and to point at one added in the same reply by its label.
- **A guessed id** is an id that wasn't in the ledger before the reply and isn't a label.
  - It is refused, with outcome `speculative_id`, once an establish of its type has been refused earlier in the same reply, because the numbering has shifted.
  - Otherwise it is accepted and recorded as `unlabelled_new_entry`.
  - With no establish of that type in the reply, it's just a wrong id. The parent refusal says what the named entry is ("objective1 is completed (T1)") and lists the open ones.
- **Cost, from replaying every recorded game.** 1 of 1,605 speculative references would have bound to an existing entry: 17-21-32 P14, which is plausibly what GPT meant. The other 1,604 were refused before as well; they now get a message pointing to labels.

### Examples that teach labels

Environment 42 (2026-12-18) came from Gemma 12B's win 18-51-27. Only 46% of its planning calls succeeded, because it numbered its new entries from 1 within each reply. It established two objectives (the ledger made them objective3 and objective4) and pointed plans at `objective1` and `objective2`. The planning prompt's examples taught that: every establish example chained new entries by predicted id (`"for": "objective1"`, `"for": "plan1"`, `"after": ["task1"]`). Environment 41 removed "Next free ids" but left these.

- **Examples.** Environment 42 rewrote the establish examples as one labelled reply. Environment 43 cut them entirely (see below).
- **The policy example was invalid.** It had no `scope.decisions` and no `when`.
- **`"source"` → `"sources"`.** Read only when every item is a source id. In 18-51 he wrote `"source": ["m98"]`; free text such as `"standard_burn_play"` is still refused as unread.
- **Knowledge ids** must start with `k` and a digit or underscore (`k3@r1`, `k_7ab7f9f0-818@r5`). Before, any word starting with k passed, including Gemma's bare `"knowledge"`, the only recorded citation this now rejects.

### No examples

Environment 43 (2026-12-18), Brad's call: the models latch onto examples, and nothing we build can tell a copied value from an intended one. Across the recorded games:
- GPT wrote the example objective "Control two creatures" 63 times.
- Gemma copied the example policy shape (`"priority": 1`, `"bind": "turn"`) and the example memory id (`"source": ["m98"]`).

The planning prompt now carries no example ops, ids or labels:
- **Operations are described by field** (establish, revise, keep, and the closing ops).
- **The policy schema** names what goes in `"cards"`, `"bind"` and `"sources"` instead of showing sample ids.
- **The allowed-value lists stay:** decisions, phases, `when` tags, kinds and strengths.
- **The planning prompt's last line** says to give a new entry "a label of your own".

A test refuses any example op, entry id, card id, memory or knowledge id, or `new_` label in the prompt. When he gets a field wrong, the refusal tells him the exact shape. Those hints stay, because they arrive only after the mistake they describe.

### Shapes, not examples

Environment 44 (2026-12-18) came from 19-09-02, a win in which planning went 0 for 6. With the examples gone, nothing in the prompt said that `"criteria"` is a list of objects, each with `"kind"`. Gemma sent `{"life": {"player": "opponent", "max": 4}}` and `{"cast": "p14"}`. Every objective was refused with the bare "Supply one to three observable criteria.", and everything labelled under it was refused too. Labels themselves worked: from his second planning call he labelled every new entry and pointed at the labels.

- **The prompt** now states the criteria shape in words. Brad's call: examples are back, but only as shapes. Every value is a `<slot>` ("<what will be true>", "<card name>", "<strategy ID or label>"), with no text, ids, cards or tags to copy.
- **Copied slots are refused.** Any field whose whole value is a `<slot>` is refused, naming the field. A test fails if the shapes ever carry a value other than a slot or a fixed token (an op name, a type, goal1, a criterion kind, opponent).
- **Keyed criteria are read** where the shape fixes the meaning:
  - one known kind holding its fields, `{"life": {...}}`;
  - a cast with a card name or id, `{"cast": "p14"}` or `{"cast": {"card": "p29"}}`;
  - a single criterion object instead of a list.

  The reading is recorded. Everything still goes through the criterion schema, so `{"life": {..., "by": "burn"}}` is refused for `"by"`. Anything else, like `{"count": {...}, "min": 1}`, is left as sent.
- **Criteria refusals** name the problem:
  - what was sent: "You sent an object with "count", "min"";
  - a criterion with no `"kind"`: "Criterion 1 has no "kind" (it has "name")";
  - a cast criterion on an objective: "cast criteria are for tasks; an objective is checked on the board".
- **Replay of 19-09-02.** Refusals fell from 45 to 30. The life objectives in planning calls 3 to 6 apply with their labelled plans and tasks.

### Suspend, and how the game ended

Environment 45 (2026-12-18) came from 19-19-15, a win against Merfolk. On turn 4 the Mage was at 3, and Steve had Rift Bolt and one untapped Mountain. He passed twice ("no direct damage spells in hand that can be cast this turn"), though suspending for {R} would have dealt 3 at his next upkeep. On turn 5 he chose Rift Bolt with two Mountains as "a direct win condition if cast now". XMage suspended it, the only mode he could pay. Nothing said so: the record called it "chose", and his exile listed p20 with its rules. The game then ended with the Mage at 2 in our record. The bridge's log says the Mage cracked Scalding Tarn, fetched Steam Vents, paid 2 life to have it enter untapped, and died.

- **Payable modes.** A card with another way to cast it (suspend, evoke, spectacle, dash, overload, blitz, emerge) says, for each cost, whether his untapped lands pay it: "Rift Bolt (cast, {2}{R} — not payable from your untapped lands (they make 2), or suspend 1 for {R} — payable from your untapped lands: ...)". Other mana sources are named as not counted, never assumed. X, hybrid and Phyrexian costs get no note. Plain spells read as before.
- **Suspends recorded** (`suspends.mjs`). When he or Brad chooses a card with suspend from his hand, the loop watches where it goes. If it lands in his exile, the next decision row carries `suspend: {id, name, chosen_at, outcome: "suspended", note, inferred}`. If it reaches the stack or the graveyard, the outcome is `cast`; if it returns to hand, `cancelled`. While it sits in exile, his exile line reads "[suspended by you on turn 5 (inferred: XMage sends no time counters); comes off at your next upkeep and is cast free then, not now]".
- **The ending, from the bridge's log** (`bridge-ending.mjs`). Without keepAlive, the bridge leaves its main loop when the client stops at GAME_OVER, and the JVM exits within about a second. Our last `get_game_history` call lost that race, and so did END_GAME_INFO, which comes after GAME_OVER: 40 of 44 games since December 17 have no final life. When the final pull fails, the loop reads the tail of `steve-bridge-game-<port>.log` (in `MAGIC_BRIDGE_LOG_DIR`, else `MAGIC_LAUNCHERS`). It takes XMage's GAME lines and the last life totals after the last pull that answered, up to GAME_OVER. They go to `result.json` as `terminal.ending` (and `terminal.final_life` when END_GAME_INFO gave none), to `events.jsonl` with `source: "bridge_log"`, and to `game-log.txt` under a labelled heading. When the log has nothing, `terminal.ending` says `unrecorded` and why. The winner check reads these lines too.
- **Replay of 19-19-15.** Decisions 61 and 63 now show suspend as payable and the hard cast as not payable. Decision 77's choice settles as `suspended` at 78, and 78's exile shows the mark. The ending read from the real bridge log gives the Tarn, Steam Vents for 2, Mage at 0 and "Steve has won the game".

### Zone counts and alternative costs

Environment 46 (2026-12-18) came from 19-40-40, Jund over Dredge on turn 6. His strategy was "Stabilize against Dredge by … punishing their graveyard interaction". On turn 4 he found Nihil Spellbomb with Urza's Saga, "a better choice than Haywire Mite … against the opponent's Dredge strategy", and exiled the Mage's graveyard. That was 5 of the 11 cards in their exile; Ragavan's hits and the Mage's own Lava Dart and Creeping Chill made the rest. His objective "Maintain board presence and limit opponent's graveyard access" closed on "control a Nethergoyf", because no criterion could count a graveyard. Across games since December 17, 84 planner ops mention the graveyard.

- **zone_count criterion.** `{"kind": "zone_count", "player": "opponent" or "you", "zone": "graveyard" or "exile", "max" or "min"}`, with an optional `"name"` to count one card. Allowed on objectives and tasks.
  - `"player"` is required. A removal objective without it read as his own board in the same game.
  - Hands and libraries are refused: their cards are hidden. The battlefield is `control`'s.
  - Both bounds, no bound, an out-of-range bound, or a field nothing reads is refused. A card id given as `"name"` is counted by name, and the record says so.
  - **Checked on the visible board.** Evidence records the player, zone, name filter, count and cards. A zone missing from the observation never counts as zero, so the entry stays open.
  - **Completion only.** Once met, the entry is done, and a graveyard that refills doesn't reopen it; the prompt says so. Keeping a zone empty ("maintenance") is not modelled yet.
  - For the scheduler it is an outcome, like life: no single choice is the task action.
- **Alternative-cost question.** XMage asks "You may choose an alternative cost" after a cast option is picked. At decision 23 the cast option had said dash was "not payable (they make 1)". This question said nothing, he picked dash, and XMage cancelled the spell. Each line now carries the same note: payable, not payable (naming what isn't counted), or not checked for X, hybrid and Phyrexian costs. Nothing is refused, and XMage's payment check still decides.
  - **Telemetry.** The pick is recorded as `alt_cost: {cost, label}`. At the next priority stop, `alt_cost_result` records `accepted`, `cancelled` or `unknown`, and whether the label disagreed with the outcome. For a cancel, `cost_of_cancel` records lands tapped and whether the card is back in hand. In 19-40-40 the cancel cost nothing: Blood Crypt stayed untapped and Ragavan returned to hand.
- **Removal without "player".** `{"kind": "control", "name": "Exhibition Tidecaller", "max": 0}` on a card only the opponent has was told it lacked a gain-control intent. He dropped the objective, and the labelled plan and task under it fell too. All 8 reply-local label refusals in 19-40-40 were correct cascades from refused parents, with no resolver defect. The refusal now says: without "player" the count is yours, so "max": 0 is already true; to remove it, add "player": "opponent".
- **Criteria advisory.** An objective or task whose text names a graveyard or exile, with no zone_count criterion, gets `advisories` on its version. The cockpit planner shows it in amber. It is never shown to Steve and never changes verification.
- **Scorecard.**
  - Serves is now reported as what he named (plan or task, goal/strategy/objective, unknown id, none), not as a validity percentage. It checks the reference, not whether the move served the strategy.
  - New counters: zone_count established, verified (closed by the engine on evidence) and unverified; criteria advisories; and alternative costs picked, labelled not payable, cancelled, and label/outcome mismatches.
- **Replay of the env 45 games.** All 198 recorded decisions render. Both of 19-40-40's alternative-cost questions get labels: dash not payable at 23, payable at 48. Planning refusals replayed: 17 → 15 in 19-40-40 and 10 → 9 in 19-19-15. obj_stabilize's refusal now gives the removal fix.

### Flashback, land drops and hold actions

Environment 47 (2026-12-18) came from the first Steve vs. Steven match (2026-12-18_20-36-40), Jund over Dredge.

- **Flashback is a cast.** XMage offers a flashback cast as an activated ability with only its cost: `Lava Dart (activate: Flashback sacrifice a Mountain)`. Steven held four Lava Darts through 103 decisions that offered them, saying there were "no immediate targets", with Steve's 1/1 Orc Army and Bowmasters on the board. The option now reads `Cast Lava Dart from your graveyard by flashback (sacrifice a Mountain) · Lava Dart deals 1 damage to any target.` Jump-start, escape, retrace and harmonize are read the same way, and jump-start and retrace add the card's mana cost. The shared reader is [action-kinds.mjs](../server/magic/action-kinds.mjs), so the prompt and the hold verifier agree that this is a cast. Replayed, all 103 of Steven's affected decisions show the new line, and no game keeps the old one.
- **Land drop line.** A decision that offers a land play says `Land drop: unused this turn. Playing p14 Mountain costs no mana.` In the second main phase it adds `This is your last main phase this turn.` When one of his own active holds names an offered land, it adds which one: `(policy2 holds p78 Bloodstained Mire, p8 Verdant Catacombs from play_land.)` These are facts, not advice. Steven passed six land drops in a row (turns 3 to 8) with Mountain in hand, and no decision prompt had said the drop was unused.
- **Dredge note.** "Dredge Life from the Loam?" says `"yes" = mill 3 and return Life from the Loam from your graveyard to your hand instead of drawing; casting it is a separate play.` Steven's task was "Cast Life from the Loam from the graveyard". He dredged it back four times and never cast it.
- **Hold actions** (Brad: scope the policy, don't refuse it). A hold policy can say which actions it holds in `"actions"`: `play_land`, `cast`, `activate` or `spend_mana`.
  - `play_land` and `cast` name cards in hand. `activate` names a card in hand (channel, cycling) or a permanent. `spend_mana` names a permanent and reuses protect's protected-mana payment check. A zone that doesn't fit the action, `actions` on another kind, or a word outside the list is refused with the reason.
  - Without `actions`, the ledger records `actions_source: "defaulted"` and the line shows `(default)`, so we can see how often he doesn't say. In environment 47 the default was all three hand actions. From environment 48 it follows the card: a land (`is_land`) defaults to `play_land`, a spell (it has a mana cost) to `cast/activate`, and a mix, or any card with neither, keeps all three, so a land is never left unheld by a guess. Steve's Fatal Push hold in 2026-12-18_21-12-41 had read `hold play_land/cast/activate (default)`.
  - So "keep the fetchland's mana for later" is a hold with `actions: ["activate"]` on the played fetchland, which leaves the land drop free. A hold that delays a land drop is allowed. Whether it was a good idea is for the record to show.
- **Land drop evidence.** Each decision that offers a land play records `land_drop: {offered, played, held_by: [{policy, cards, actions_source}]}`. The scorecard counts turns where a land play was offered and none was made, and how many of those had his own hold on an offered land. Older games are counted from their choices and moves, without the holds. In the match: Steven left it unused on 9 of 11 turns, and Steve on 3 of 12, each under `policy2`, which named only 2 of his 4 fetchlands.
- **Winner with two bridges.** Both bridges report `player_dead` when either player dies, and `decideWinner` used to read that as "I died". So both seats of Steve's win were recorded `winner: "opponent"`, even though the bridge log said "Steven has lost the game. Steve has won the game". The winner now comes first from XMage's own words for the seat's name ("... has won the game", "... has lost the game"), then from the final life read from the bridge log, then the last board, and only then from `player_dead`. Re-scored read-only, 1 of 84 finished games changes: Steve's seat of 20-36-40, from opponent to steve. Its `result.json` and Workshop recap still say he lost, because game records are not rewritten.

### Abilities on the stack and cancelled casts

Environment 48 (2026-12-18) came from the second Steve vs. Steven match (2026-12-18_21-12-41), which Steve won on one land.

- **An ability is not its card.** On Steven's turn 8, two Arclight Phoenix return triggers were on the stack. The line drew them as `Arclight Phoenix (Steven's) → Steven — Flying, haste / At the beginning of combat…`, which reads like the Phoenix itself. Steve cast Fatal Push "to remove the Phoenix", but the Phoenix was in the graveyard, so the only target XMage offered was his own Nethergoyf. He passed the target, XMage gave priority back, and he cast it again: 11 times (#80 to #101). A stack item with `ability_text` now reads `Arclight Phoenix's ability (Steven's) — At the beginning of combat on your turn, …`, with only the ability's text. XMage lists the controller as the target of an ability whose text says no "target"; that target is left out.
- **Cancelled-cast note.** When he starts a spell or ability and passes a choice inside it, the next priority prompt opens with `=== LAST ATTEMPT ===`: `You started casting p3 Fatal Push and passed at "Select a creature", so it was cancelled. The only choice offered was p4 Nethergoyf (your permanent). That is 2 times this turn.` It never blocks the cast. That priority row records `cancelled_cast`. The scorecard counts casts cancelled this way and loops (the same card 3 or more times in a turn), read from mid-cast rows he passed, so older games count too: this match had Steve's 11-time loop and 2 cancels by Steven.
- **Token floor setting.** Every Magic model call asks for at least `MAGIC_MIN_TOKENS` tokens (in `.env.local` or the shell; 1024 to 32768, default 4096), and the call timeout grows with it (120 s at 4096, 240 s at 8192), because Gemma 12B took 93 s to spend 4096 on a runaway planning call. Workshop games record it as `max_tokens`, and the scorecard groups a non-default floor apart (`token floor 8192`). See [llm.mjs](../server/llm.mjs).

### Mana sources by ability

Environment 49 (2026-12-19, Brad: "Legality and authorization belong to the harness"; efficiency belongs to Steve) judges a strict payment's sources by their mana abilities instead of requiring basic lands. In game 2026-12-19_17-14-13, decision #24 named Sea Gate Wreckage and Wastes for Mind Stone and was refused as non-basic, and the lock then refused his retry without a plan. That decision is now a test fixture ([env49-mana-sources.test.mjs](../tests/env49-mana-sources.test.mjs)).

[mana-payment.mjs](../server/magic/mana-payment.mjs) reads each `{T}: Add …` rules line of a source as one mana ability (`manaAbilities`, `manaSource`, `checkPayment`):

| Plan | Result |
| --- | --- |
| Sources whose mana pays the cost | Accepted. Mana beyond the cost (Worn Powerstone for a {1}) stays in the pool and is recorded as `payment.expected.excess`. |
| Too little mana, the wrong color, a tapped or summoning-sick source, a duplicate, or an id he doesn't control | **Not legal**, refused before anything reaches XMage. |
| A source after the cost is already paid | Legal, but not supported: XMage would never tap it. |
| A cost beyond {T} (Horizon Canopy), variable output (Everflowing Chalice, Tron lands), restricted mana (Eldrazi Temple's {C}{C}), "any color" or other choices, or a mana pool that isn't empty | **Legal, but not supported by strict payment yet.** The refusal says so, so he doesn't learn that the play itself is illegal. |
| A source with several mana abilities (Blood Crypt) | Legal, but not supported yet (`ABILITY_ORDER_VERIFIED = false`). |

Each refusal ends with the sources strict payment can use now. The payment hint, the protected-mana guidance and the scheduler's preservation audit (`planFromSources`, shortest plan then least excess) use the same rules. A failed strict payment still can't become an automatic payment on the retry (no silent substitution); the lock now lists the usable sources.

**Payment fixture (2026-12-19).** A throwaway Freeform table on its own bridge (port 19007, user `PayFixture`) drove raw plans and read XMage's game log:
- Mind Stone (one mana ability plus a draw ability) paid Sol Ring with no ability question, so a single mana ability next to non-mana abilities is safe.
- Worn Powerstone paid Sol Ring and left {C} in the pool, as expected.
- Blood Crypt `p10:0` and `p10:1` both paid Goblin Guide's {R}: XMage picked the ability that fits the colored pip and never asked, so the index was not consulted. The order of XMage's ability question (for a generic pip) was never shown, so multi-ability sources stay unsupported. The {B} trials were void, because the driver declined Thoughtseize's target.
- The bridge keeps a strict plan with auto-tap off after it pays, and cancelled the next ordinary cast as "incorrect or incomplete". The Warden now adds `auto_tap: true` to the first selection after a strict payment, which makes the bridge drop the leftover plan.

## Steve vs. Steven

Steven is a second instance of Steve's loop, not a second architecture. He gives Steve a steadier opponent than XMage's AI and doubles the records each game produces. In **Commander Setup**, set **Opponent pilot** to **Steven ✦**. Steven plays the opponent deck with the same model, temperature, environment and prompts as Steve. It works for Workshop deals (Modern or Commander) only.

**Seating.** Steve's bridge hosts an XMage table with two human seats and prints its id. Steven's bridge joins that table by id on port 19001, and the host starts the match once both seats are filled. This is the same pattern mage-bench uses for its pilots. The host mode is a local patch to the bridge, [mage-bench-bridge-host.patch](patches/mage-bench-bridge-host.patch), built into the overlay jar by `scripts/build-bridge-overlay.py`. The launcher is `seatPair` / `openPair` in [launch.mjs](../server/magic/launch.mjs). Bridge logs are `steve-bridge.log` and `steven-bridge.log` in the launchers folder, and the ending of each seat is read from that seat's own `steve-bridge-game-<port>.log`.

**Seat isolation.** Each seat has its own bridge JVM, its own game record, ledger, Warden, receipts, terminal evidence and loop. The only thing the two seats share is the pair watch in [pair.mjs](../server/magic/pair.mjs), which knows whether the match is still healthy and nothing about either seat's state. Steven's record has the same files as Steve's (symmetrical instrumentation). His meta carries `seat: "steven"` and `match: {id, seat, opponent_seat}`, where `id` is Steve's game id, and Steve's meta has the same block with `opponent: "steven"`.

**No hidden state across.** Each seat's prompt is built from its own bridge's view, so Steven never sees Steve's hand and Steve never sees Steven's. The cockpit sees both: a glowing **✦ vs Steven** strip in the top line shows Steven's turn, last move, plan revision and status, with his last reason and ledger in its tooltip. Click the chip, or **⇆ Steve | Steven** in the Planner's header, to open `/planner.html?split=1`: both Planners side by side, Steve's on the left and Steven's in lilac on the right, each with its own live plan and timeline. `/planner.html?seat=steven` is Steven's half on its own. The strip and the split come from the cockpit snapshot and the game records, which never go into either prompt.

**Coordinated termination.** If either seat's loop throws, ends on `bridge_errors` or `decision_cap`, or neither seat decides for 15 minutes (a pause or a pending review doesn't count), the match is aborted. Both loops stop at their next decision, and both bridges are closed 20 seconds later so a loop waiting on the other seat is released. Both records are kept. Each `result.json` (or `failed.json`) gets a `match` block. It is `status: "complete"` only when both seats ended on the game's own end. Otherwise it is `"incomplete"`, with `reason`, `failed_seat`, `failure_kind` (`bridge`, `model`, `harness`, `stall` or `stopped`) and `attribution` from that seat's point of view: its own failure kind, or `opposing_seat` when the failure came from across the table. An incomplete match has no winner, so it is never scored as a loss.

**Memory.** Steven has no deck memory and writes nothing: his recall is empty, his game has no `workshop` block (so it never joins the deck's history), and it is never filed. Steve's game is filed as usual, but only when the match is complete.

**Scorecard.** `node tools/scorecard.mjs data/magic/games <prefix> --match` also picks up the other seat of each matched game. Each seat is its own group ("Steve seat (vs Steven)", "Steven seat (vs Steve)"), and the FAILURES line counts model call errors and incomplete matches by attribution.

## Commander state between decisions

Commander environment 9 polls XMage's seat-visible snapshots independently of decision requests (environment 10, 2026-12-15, keeps that and fixes what the prompt shows: nonbasic lands that XMage leaves unflagged on the battlefield count as mana by the card catalog's type, a spell on the stack shows its rules text, and recent turns keep one event a line; the legacy table moved to 11). Environment 12 (both tables, 2026-12-15) puts each recalled memory's id in front of it (`[m96]`) and lets a reply list the ones he relied on (`"lessons": ["m96"]`), recorded as `lessons_cited` on the decision or planning row, with ids that weren't in the prompt kept apart as `lessons_cited_unknown`. Commander environment 13 lets a task wait on other tasks (`"after": ["task1"]`, shown as `| after task1`) and adds the shadow task scheduler (`server/magic/scheduler.mjs`): at each decision with more than a pass on offer it sorts his active tasks into ready (a legal choice advances it, named by id), blocked (waiting on a task, not in hand, short of mana by untapped lands, or not castable now) and pursuing (a board outcome not reached yet), records that as `schedule` on the decision row with what his move did (`took_ready`, `passed`, `other_move`, `none_ready`), and records `scheduler: "shadow"` in the game's meta. It establishes feasibility only: nothing reaches his prompt, and deferring a ready task is his call, not an error. A new observation can invalidate an active plan with an explicit battlefield requirement, record the loss against a seat revision, and mark earlier recall stale. Existing objective and task criteria can still be checked against observed board state. The deterministic update requires no model call. Steve reasons about his next action when XMage offers a decision.

**Mind & Scoring** shows the seat revision and plan evidence. In **Prompt & Raw**, look for the revision each attempt used and separate legality and freshness results. A detected change to a stated premise such as life totals or a required permanent may trigger a new prompt while the same opportunity remains. XMage retains authority over the submitted move. The human rating stays separate from plan endings and freshness checks.

The bridge offers a sampled view and separate history text. An observed absence is evidence that a permanent left the visible battlefield between samples. Its exact cause or destination can remain unknown. Fast intermediate states can be missed. See [the architecture contract](ARCHITECTURE.md#commander-observations-and-decisions).

## Records

Each game gets a folder under `data/magic/games/<id>/` (ignored by Git):

- `meta.json`: environment version, mode, model, temperature, decks, opponent and the system prompt.
- `decisions.jsonl` contains one row per decision with the prompt, attempts, raw outputs, outcome, `first_attempt_valid` and cost. New rows include the pre-decision state in `audit.before` and linked submission evidence in `audit.execution`.
- `receipts.jsonl`: every Warden receipt.
- `data/magic/lessons.jsonl` (beside the games): each lesson's origin, its checks against the record and its later-play verdicts.
- `recall.jsonl` (Memory rung): every recall, with what it searched with, what came back and why.
- `mind.jsonl` (games from 2026-12-13 before the cut only): the game mind's reading of each finished game turn.
- `coach.jsonl` (coaching and autonomous games): what you and Steve said at the table, each line with its game turn and decision number.
- `cancelled_cast` (in `decisions.jsonl`, environment 48): on the priority row after he passed a choice inside his own spell, the spell, the question, what was offered (with `yours` on his permanents) and how many times this turn.
- `land_drop` (in `decisions.jsonl`, environment 47): on a decision that offered a land play, what was offered, what was played and which of his holds named an offered land.
- `failed.json`: written instead of `result.json` when a game fails, so the summary never counts it.
- `match` (in `meta.json`, and in `result.json` or `failed.json`): Steve vs. Steven games only. See [Steve vs. Steven](#steve-vs-steven).
- `plans.jsonl` (Planning rung): every planning call, with its prompt, each attempt, the ops applied and refused, and the whole ledger after.
- `events.jsonl` and `game-log.txt`: XMage's own history and log. These are pulled after each decision, because the bridge disconnects when the game ends. What happened after the last pull that answered is read from the bridge's log file and labelled `bridge_log` (environment 45). They are evidence, and Steve never writes them.
- `observations.jsonl`: Commander seat snapshots, observation IDs, prior snapshot IDs, detected gaps, and deterministic plan changes with evidence. A decision attempt can cite the committed seat revision used for reasoning.
- `result.json`: the winner, the end reason and the totals (planning calls counted apart from decision calls), plus the final ledger on the Planning rung.
- `recap.md` and `recap.json`: Steve's postgame answer and what that turn recalled, its reaction and his mood after. Written by the server's postgame, outside the game's totals.

`ENV_VERSION` and `TABLE_ENV_VERSION` in `decide.mjs` identify the decision environment, including prompts, rendering, legality checks, and fallbacks. `ENV_VERSION` covers every format game, Modern and Commander alike (it was `COMMANDER_TABLE_ENV_VERSION` until December 17, when Brad moved to Modern for 2-player balance; older notes say "Commander environment N" for the same counter). Current versions are 49, and 32 for the legacy Table (the planner sections above cover 35 to 49). Environment 34 adds ability tasks and execution attempts (see [Execution attempts](#execution-attempts)). Environment 33 shows Steve his task tracker (see the Planner section below); the legacy Table runs no scheduler, so its version stays at 27. Environment 32 lists what an activate option can do now: "Shadowspear (activate: Equip {2} · {1}: Permanents your opponents control lose hexproof and indestructible until end of turn.)" instead of "Shadowspear (activate)". XMage cuts the ability text at about 50 characters, so the full text is completed from the card's rules. Steve never equipped in 77 games. Equip {2} was offered 25 times in five Jund games, but he only ever clicked into Shadowspear for its hexproof ability. Across all games, 1,357 activate options had hidden their abilities. Environment 31 shows what X and exiled cards cost. XMage sends no cost for exiled cards or cast-from-exile options, so they now take the catalog's. An "Announce the value for {X}{X}" question says what each point of X costs, the mana Steve can see (untapped lands, the pool, and untapped nonland sources that aren't summoning-sick creatures) and the most X can be. In game 2026-12-17_23-15-39, Steve cast the Mage's Walking Ballista from exile "for free" off a Ragavan hit, announced X = 1 with one Treasure, and XMage cancelled it. Environment 30 makes library searches safe: XMage's "Select up to one Swamp or Mountain card" lists the whole library and silently asks again when a card doesn't fit. In game 2026-12-17_23-00-50, no Swamp or Mountain was left, so Steve picked Fatal Push, Haywire Mite and Forest 19 times until XMage resolved the fetch with nothing. The prompt now says which offered cards fit the search, or that none do, using the card catalog's type lines. A pick that doesn't fit is refused before XMage sees it, so the normal retry and fallback apply. Filters other than supertypes, card types and basic land types (colors, mana values) are left alone. Environment 29 changes the planner contract after 70 planning calls in four Jund games (2026-12-17), where the retry rescued most refusals but each cost a call. A policy's strength has its own prompt line, and a kind put in strength (20 refusals, always `"strength":"protect","kind":"protect"` or the like) is named as one in the refusal. A control criterion takes `"max"` (at most, so `"max": 0` means none) and `"player": "opponent"` to count their permanents, so "remove their Voice of Victory" is an objective the engine can verify. When a criterion gives a name, subtype and type together, the narrowest one counts. Replayed, 10 of the 13 recorded control refusals are now accepted. The new `defend` kind covers "keep Ragavan home to block", which hold (a hand card) and protect (no blocking either) had refused 9 times. Environment 28 opens each payment step ("Choose which mana to produce from Stomping Ground", "Pay {B} and draw a card?") with a PAYING block: the spell's cost, the lands tapped for it so far, what is still owed, and for each color choice whether the rest can still be paid. XMage's own prompts show none of that, and Steve twice tapped Stomping Ground for {R} toward Wrenn and Six with only Blood Crypt left for the {G} (game 2026-12-17_22-03-23); decisions record the block as `paying`. Environment 27 lists each player's exile with ids and rules, like the battlefield, instead of one line of names (Agatha's Soul Cauldron grants exiled creatures' abilities, and foretold cards are cast from exile). Keep measurements by environment and pinned run conditions. Games before version 1 remain in `data/magic/shakedown/`.

Version 2 (2026-12-13) shows whose spell each stack item is ("Shock (yours)", "Lightning Bolt (Mage's) → Steve (you)"), names his own spell in a target question ("You are choosing the target for your own Shock."), marks each permanent in a target list as his or the Mage's ("Llanowar Elves (1/1, Mage's permanent)"), and says what yes and no do on a yes/no question. In version 1 he aimed his own spell at himself in 99 of 138 targets, reading "Stack: Shock" as a spell coming at him. The target list keeps XMage's order (Steve first) on purpose: Brad wants to see whether the ownership alone fixes it before changing the order. In a coaching review, a move that aims his own spell at himself carries a red warning.

## Known limits

- Planning, Memory and Knowledge are the rungs. Affect and Full were cut on 2026-12-13 ([D-019](DECISIONS.md)). Baseline was dropped on 2026-12-13 ([D-017](DECISIONS.md)); its games stay on disk and in the summary under environment 1.
- Adherence covers hold, use, protect and defend plans only. Open plans are measured by his `serves` claims alone.
- XMage shuffles randomly and can't be seeded from outside, so compare rates across many games rather than replaying the same game.
- The bridge reports `player_dead` when Steve dies. A game that ends on `game_over` with Steve alive is recorded as his win, unless XMage's log says he lost, conceded or left.
## Workshop

Use **Play & history** to deal a saved Workshop version or inspect its games. The Workshop's **Benchmark · empty deck memory** mode gives an explicit empty-memory run and skips postgame filing. Commander Setup pins the latest revision automatically. Benchmark batches keep their pinned conditions across games. The Table displays commander names and command-zone presence when XMage supplies it.

Open a Workshop deck tile for the full editor. The art-first decklist uses the editor width and groups spells by mana value, with lands in their own group. Tap a card to inspect its text. Ask Steve to find cards in Brew, then drag a result into the list or use its Add button. Drag a deck card to the removal target or use its remove button. The commander target accepts eligible cards. Draft edits can be undone. The revision dropdown switches between the editable draft and a read-only saved list. Brew can discuss either view. Use **Use as draft** to start editing an old list again. **Play & history** holds Deal controls and completed games, filtered to the selected saved revision when one is open.

**The card pool** ([card-pool.mjs](../server/magic/card-pool.mjs), Workshop version 1, 2026-12-19) is the one service the Workshop's checks, Brew's card lookup and Steve's card search read. It keeps four questions apart and answers them in order: is the card in the catalog, does XMage implement it, does the deck's format permit it, and do the deck's rules allow it (color identity, copy limit, not the commander itself). A refusal names its layer: "Sol Ring: it is not legal in Modern.", "Lightning Bolt: it is outside Atraxa, Praetors' Voice's color identity." Unknown XMage support (a catalog built without XMage's card list) counts as unsupported. Brew's lookup searches the open deck's pool: a Modern deck searches Modern, and a Commander deck stays inside its commander's identity (it searched Commander for every deck before). Whether Steve can pilot a card is not a pool layer and never shrinks it. Brew turns record `workshop` (the Workshop's version) and `catalog_revision` (the catalog's build and Scryfall date), apart from deck versions and the play environment. Your own edits may break identity for a moment (the checks list it and saving refuses); a card the engine or the format can't have, or a copy past its limit, is refused at once. [Pool tests](../tests/card-pool.test.mjs)

**Grounded suggestions** ([brew-admission.mjs](../server/magic/brew-admission.mjs), Workshop version 2, 2026-12-19). Every Brew card search is kept in the deck's research log with an id (`r1`, `r2`, …), the pool it searched, the catalog revision and the cards it returned. **Clear Brew** wipes the conversation but keeps the research (the newest 500 searches), and Steve's prompt lists his last 10. Memories shown to him in Brew carry their ids (`m96`). Each add or commander change Steve makes must say where he found the card: `"from": "r12"` (a search whose results listed it), `"from": "m96"` (a memory shown to him that names it) or `"from": "deck"` (a card already in the draft; Workshop version 3). Grounding says which card he means; only the pool says whether it may go in, so a fifth Lightning Bolt from the deck is refused for its copy limit. An add with no `from` is refused. The card must also pass every pool layer against the deck as it would be after the edit, so a card found under another commander or an older catalog is checked again. A refusal says what failed and which research did list the card, and it goes back into his conversation history. An admitted card's change line reads "+1 Ponder (from r12)", and `cardProvenance` on the deck keeps its source, turn, and catalog and Workshop revisions. Your own edits need no provenance. [Admission tests](../tests/brew-admission.test.mjs)

**Proposals and outcomes** (Workshop version 3, 2026-12-19, Brad: his success claims "shouldn't be presented as confirmed outcomes"). A Brew turn keeps what Steve proposed (`proposal`: his edits with their sources) apart from what the Workshop did (`outcome`: `applied` with the change lines, or `refused` with the reasons). The transcript tags his text **Steve's proposal** and draws the outcome under it as its own card: green "✓ Applied to the draft" or pink "✗ Not applied — the draft is unchanged". His next prompt opens with the Workshop's note on that outcome, never folded into his own words, and he is told to write edits as proposals. An answer that is only a thinking wrapper (Gemma 12B once returned 44,665 characters of `<|channel>thought` after an Unsloth runtime update) is retried, not shown as his reply.

**Recommendations are checked too** (Workshop version 4, 2026-12-19, Brad: "require sources and cite the card in the database"). Every card Steve recommends, not only the ones he edits in, goes in a `cards` list with a `from` source and a short why, and he may search up to three times a turn to find them, each search filed as research. The Workshop checks each card ([brew-admission.mjs](../server/magic/brew-admission.mjs) `checkRecommendations`) and gives it a verdict: **grounded** (its source names it and this deck's pool allows it), **unverified** (no source, or one that doesn't name it) or **ineligible** (the pool refuses it, with the reason). A bolded card name in his reply that he didn't list is caught as unverified, and a card his edit adds counts as listed with the edit's source. Nothing is refused, since it is advice. Under his text a "Checked against the pool" box shows each card as a chip with its art: green ✓, amber ⚠ or pink ✗. His next prompt opens with the Workshop's verdicts. On Gemma 12B with a copy of the Golgari Sacrifice deck, asked what could replace Shambling Ghast, he searched "sacrifice" (r1), recommended Viscera Seer and Mirkwood Bats (both ✓ r1), and on "swap two" the edit "+2 Viscera Seer (from r1)" was applied.

**The pool browser and sideboard** (Workshop version 5, 2026-12-19, Stage 3). A **🔎 Card pool** panel above the decklist searches this deck's pool with the same engine Steve uses. It has color chips (◇ colorless on its own, ✦ multicolored: two or more colors in its identity, sharing a picked color when any are on), type, a mana-value range, rarity chips, **Can be commander** (Commander decks) and **Show all cards**. It opens browseable with no search, pages 40 at a time in a fixed order (score, rank, name, oracle id), and lazy-loads art. Each card has one state ([card-pool.mjs](../server/magic/card-pool.mjs) `poolCard`), keeping whether the deck may hold it apart from whether there is room for another copy: **addable**; **full** (at its copy limit: still listed, with ＋ off and − on); **ineligible** (dimmed, with the pool's reason; only shown with Show all cards); or the commander. Badges show main-deck and sideboard copies separately. Buttons keep fixed places (greyed out when they don't apply), so clicking ＋ four times adds four. The search and filters live in the page's memory, so Brew, the decklist and switching decks don't reset them; a page reload does. The **🔬 Steve's research** tab lists his searches newest first, exactly as filed (query, filters, pool, catalog revision, cards found), with each card's state under the deck as it is now beside it. A commander change re-checks those cards without rewriting what he found. Both views read only (`GET /api/workshop/<id>/pool` and `/research`); the unused `/api/workshop-cards` route is gone.

Modern decks edit their sideboard: `"zone": "side"` on an add or remove, and `{"action":"move","to":"side"|"main"}`, which moves copies in one edit, so it is checked, refused and undone whole (a batch of edits is one change too). The copy limit counts main deck and sideboard together, and a 16th sideboard card is refused. The checks report a deck as **✎ Draft** (a 59-card list is fine while brewing) or **✓ Ready to play**, which is what saving requires. The decklist takes drags from the pool, between the zones, and onto **Drop here to sideboard**. If you change the deck while Steve is answering in Brew, his reply and research are kept and any edit he proposed is refused ("Brad changed the deck while you were answering…"); before, the whole reply was lost to a "draft changed" error. [Pool browser tests](../tests/pool-browser.test.mjs)

**The Considering board** (Workshop version 6, 2026-12-19, Stage 4; [considering.mjs](../server/magic/considering.mjs)). Steve no longer changes a deck. Every change he wants is a swap on the board: `"swaps":[{"out":[…],"in":[{"name","count","zone","from"}],"rationale","improvement","tradeoffs"}]`, a hypothesis Brad accepts or rejects. Brad's words: every swap should carry "the outgoing card, incoming card, rationale, intended improvement, potential tradeoffs, and research provenance". When he proposes a swap, the Workshop checks its three text fields, each incoming card's source (the Stage 2 rules) and a dry run on the draft (copy limits, identity, the 15-card sideboard, outgoing copies present). A swap that passes is filed as `c1`, `c2`… with its turn, draft generation, catalog revision, Workshop version and a preview of its changes; one that fails is refused with reasons. An old-style `edits` list is treated as a swap without its fields. Brew shows "📋 On the Considering board — the deck is unchanged until you accept". The 🤔 Considering panel above the decklist opens when a new swap arrives. Each swap shows out → in as chips (a research chip opens that search in Steve's research), the why, the expected improvement and the tradeoffs, with **Accept** and **Reject** and an optional note for Steve. Accepting checks the swap again against the draft as it is then: if the deck has moved past it, it becomes ⚠ No longer applies with the reason; otherwise it applies as one change, its cards get provenance with the swap id, and one Undo puts it back on the board as pending. His prompt carries `consideringBoard` (pending swaps, then recent decisions with Brad's notes), and the Workshop's note tells him what was filed or refused. **Save version** records the swaps accepted since the last version (`version.swaps`) for Stage 6 to test. On Gemma 12B with a copy of Golgari Sacrifice, asked what could replace Shambling Ghast, he searched "sacrifice" (r1), recommended Viscera Seer and Carrion Feeder (✓ r1), and filed c1 (4 Ghast → 4 Seer); on "swap two" he filed c2 (2 → 2) with all fields. Two Gemma habits are handled where his answers are read: his native tool-call syntax (`<|tool_call>call:research{…}`) runs as a lookup, and a swap inside JSON that doesn't parse gets one repair round instead of being dropped. "Sac fodder" now searches by function (death triggers, bodies left behind, self-recursion). [Considering tests](../tests/considering.test.mjs)

**Search by function** (Workshop version 3). One search ([catalog.mjs](../server/magic/catalog.mjs) `searchCards`) serves Brew, Steve's card search and the coming pool browser. An exact card name returns that card. Function phrases match Scryfall Tagger tags: burn, ramp (mana dorks, rocks, land ramp), board wipe / wrath / sweeper, graveyard hate, protection (protection, hexproof, indestructible, counterspells), removal and its kinds, card draw, counterspell, tutor, reanimate, blink, self-mill, lifegain, sacrifice outlet, cantrip and recursion; a tag's own name works too. Then come whole name words, the type line, part of a tag, part of a name and rules text, and filler words ("cheap", "good", "spell") are ignored. "1-drop" or "2 drops" means that mana value. An exact name comes first without hiding the rest (a card is named Sacrifice, and a Golgari creature search for "sacrifice" once came back empty). On the real catalog, "burn" in Modern now leads with Abrade and Lightning Bolt instead of Burnished Hart, and "board wipe" with Blasphemous Act and Toxic Deluge.

**Deck breakdown** below the editor reads the main list and the local catalog, excluding the commander. It shows coverage, land and nonland counts, printed mana value, primary front-face card types, colored cost symbols, and tagged roles when available. Colored symbols measure requirements, not mana sources. Hybrid symbols count for each listed color. Select a chart mark or use **Inspect** to see its contributing cards and open their art and rules. **Structure** offers a zoomable sunburst and treemap over the same hierarchy. **Mana curve** adds a cumulative line to the existing counts. **Color costs** uses a radial plot and Magic mana symbols. **Role constellation** links individual cards to catalog tags; its chord view counts copies that share each role pair. A role connection reflects co-tagging. Brew receives counts from the same server calculation. Game-derived performance remains a later pass.

Workshop keeps persistent Commander and Modern lists. **Open in Workshop** in Setup opens the selected deck. **Import from Table** copies a local Commander list into a new draft and records its starting list. For an unmarked 100-card list, build the card catalog and select its commander when importing. Modern lists can carry a sideboard. Drafts and brew conversations are saved in SQLite as you work. Use **Build cards & rules** if those files are missing. Card search uses the local catalog and Steve’s brew replies can look up the official rules. His edits apply to the selected draft as one validated batch. Undo restores the prior draft. You can leave and reopen a deck to continue its chat.

**Save version** validates the Commander list and stores an immutable revision. Brew history stays with the deck. Use **Extract to Deck Memory** to process new conversation turns into source-linked memory proposals, then review them through the existing memory machinery. **Deck Memory** manages snapshots, branches, and rollback. Use **Use as draft** to edit a copy of an older saved list. The Commander launcher exports the XMage list with its commander in the sideboard.

At Deal, the game records the selected list and the memory and shared knowledge revisions supplied for that run. In **Deal One** and **Run Batch**, completed Autonomous and Coaching games file into the piloted deck’s memory scope, including wins and losses played with Empty memory. When a practice game uses a stock precon, Setup finds or creates its Workshop deck for filing and plays the stock list. Benchmark, retrieval calibration, and interrupted or capped games skip automatic filing. Filing saves the evidence before any generated recap. A single game can generate a recap, and batch recaps are available on request from game history.

In **Deck Memory**, use **Extract memories** to propose lessons and **Extraction details** to inspect checked decisions, rejection reasons, or a zero-candidate result. An eligible proposal enters review. Approving it adds a deck memory. The shared library can learn from approved game memories and their cited decisions or from recorded operator ratings, subject to the knowledge scope and evidence checks. Brew and benchmark records stay out of that path. [Situated domain knowledge](#situated-domain-knowledge)
