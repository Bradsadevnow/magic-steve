# Steve at the Magic table

Magic Steve plays Magic: The Gathering through [XMage](https://github.com/magefree/mage), using the bridge from [mage-bench](https://github.com/GregorStocks/mage-bench) (MIT licensed). The table exists to measure what each of Steve's cognitive pipes adds to his play. Status and plans are in [ROADMAP](../ROADMAP.md) (M-05 onward).

## Pieces

| Piece | Where | Role |
| --- | --- | --- |
| XMage server | `C:\Users\bradl\dev\mage-bench\Mage.Server`, port 17171 | Rules engine. |
| Match client | `run-cpu-match.sh` (players in `steve-vs-cpu.json`) | Creates a table with a reserved seat for Steve and XMage's AI (COMPUTER_MAD), then shows the game. |
| Steve's bridge | `run-steve-bridge.sh` (MCP on port 19000) | Takes the reserved seat and serves the game as tools. Exits when the game ends. |
| Steve's brain | [play.mjs](../server/magic/play.mjs) | Asks the local model for each decision and sends the move. |

The launchers live in `C:\Users\bradl\dev`, outside the repo. All Java processes need `--add-opens=java.base/java.io=ALL-UNNAMED` on Java 21; without it, the client reports a misleading "wrong java version". The shared settings are in `xmage-env.sh`.

## Running games

1. Start Unsloth Studio with the model loaded. The key comes from `UNSLOTH_API_KEY` in `.env.local`.
2. Start the server: `bash /c/Users/bradl/dev/run-xmage-server.sh`. Wait for `Started MAGE server`.
3. Play a batch: `bash /c/Users/bradl/dev/run-steve-vs-cpu.sh 10 baseline 0.2`. Arguments are the game count, the mode and the temperature. It ends by printing the summary.
4. Summarize at any time: `node server/magic/summarize.mjs` (add `--json` for the raw numbers).

To play Steve yourself, host a Two Player Duel (Constructed - Standard) in the XMage client and leave a Human seat open. Then run `run-steve-bridge.sh` and `play.mjs --opponent brad`. Those games are stamped and pooled apart from the controlled ones.

### Overnight: games into Steve's memory

`bash /c/Users/bradl/dev/run-steve-overnight.sh baseline 0.2` plays until stopped (a third argument caps the game count). It also needs Magic Steve's web server on port 3740. To stop it gently, create `C:\Users\bradl\dev\STOP-OVERNIGHT`: it finishes the game in progress first. It keeps Windows awake while it runs, restarts the XMage server after two failed starts, stops after four failures in a row, and writes one line per game to `C:\Users\bradl\dev\overnight.log`.

After each game, `play.mjs --file-to` asks the web server for the postgame (`POST /api/magic/games/<id>/file`, local only; [debrief.mjs](../server/magic/debrief.mjs)). Only the server writes Steve's database. The game is replayed into its own chat session (`magic:<id>`, activity `magic_match`): the Table's record of each game turn as the other speaker, and Steve's reasons at the time as his own lines. Then the Table asks how it went, and Steve answers through the whole chat turn: appraisal, recall, mood shift, Warden, behavior trace and `chat_turn` receipt, like any chat. His answer is the recap (`recap.md`; `recap.json` names what he recalled). The session is then saved for training, so it waits in the cockpit's Memory tab with a 🃏 title (gold when he won). Nothing is extracted or admitted until you press Extract and review.

The postgame respects Bedtime: while he's due for bed, a game is saved but not filed. File it after he wakes with `node server/magic/play.mjs --file-only <game id>`.

How a filed game reads:

- **Table** turns (the "user" in the session) are XMage's record, plus a numbered list of what Steve was asked and his move in card names. They are evidence: extraction can't quote them.
- **Steve** turns are the reasons he gave at the table (`in_game`), numbered to match, and his postgame answer (`recap`), which is interpretation.
- Extraction of a game is Steve-only: there's no user in a game, so every fact is about Steve (mistake, tendency, experience, opinion, preference), quoted from his own turns. For games, a quote that doesn't check out is dropped instead of failing the whole extraction.

The recap is the first place memory touches a game. Recall can echo a memory back into a recap, and extraction can then quote it as new support. Watch recall chips and `recap.json` for that loop.

### Steve's game mind

The fork has no emotions. Steve's mood is three dimensions, each 0 to 1, resting at 0.5 ([D-015](DECISIONS.md), [affect.mjs](../server/affect.mjs)):

| Dimension | Low end | High end |
| --- | --- | --- |
| ⚔️ Posture | careful | aggressive |
| 🌊 Momentum | losing ground | on a roll |
| ⭐ Confidence | doubtful | sure |

The postgame appraisal picks from six reactions, two per dimension: **pressing** and **bracing** (posture), **surging** and **slipping** (momentum), **assured** and **doubting** (confidence), each with Magic moments such as `surging.won_it` or `doubting.reason_missed_move` ([feelings.mjs](../server/feelings.mjs)). The appraisal alone moves the three dimensions: its reactions set the direction (the second counts half) and its intensity (1–5) the size, so a hard loss read as slipping drops momentum by about 0.1. The reply carries no mood shift; and the mood names are on a roll, rattled, all-in, on the back foot, locked in, cautious and steady. Memories, dreams and recall describe a mood in the words of the ends it leans to ("losing ground, doubtful"). Bedtime returns all three to 0.5.

The mood moves only at the postgame for now; in-game updating waits for the Affect rung (M-09). Saved six-emotion moods from before 2026-12-12 read as no mood: they leave no stamp and match nothing.

Memories form from every game, but only the Memory rung will read them. Baseline and Planning prompts never include memories or mood, so their measurements stay clean.

If a bridge logs "already owns active game", the server put Steve back into an older game that never finished. Restart the XMage server.

## How a decision works

1. `pass_priority` blocks until Steve has a decision. The bridge itself skips stretches where he has nothing to do.
2. [decide.mjs](../server/magic/decide.mjs) renders the decision: what's asked, the board with rules text, and the legal choices, each ending with its quoted id.
3. Gemma answers with one JSON object. The answer is parsed and checked against the legal choices.
4. The move becomes a nomination to the table's Warden ([table-boundary.mjs](../server/magic/table-boundary.mjs)). Only an accepted nomination reaches the bridge. Steve and `table_runtime` are separate principals. Concede is declared but not permitted.
5. A failed answer gets one retry, with the reason. After two failures the runtime passes where passing is legal (`invalid_fallback`), or takes the first legal option (`runtime_forced`).

Priority stops with nothing playable are auto-passed (`auto_passed`) without asking Steve.

## The Planning rung

`--mode planning` (or `run-steve-vs-cpu.sh N planning 0.2`) gives Steve a ledger of goals and plans that lasts the game ([plans.mjs](../server/magic/plans.mjs); ROADMAP M-07, Brad 2026-12-13). Everything else is Baseline's: the same primer (plus a short section on the ledger), decision text, legality, fallbacks and Warden.

- **Goals and plans.** A goal is what he's going for ("race them before their landfall gets going"); a plan is a concrete way to reach one goal ("hold Burst Lightning for their first flier"). Each keeps its id for the whole game (`goal1`, `plan1`…, never reused). A revision adds a version under the same id. Statuses are active, achieved, abandoned (he dropped it) and invalidated (the game made it impossible). At most 3 active goals and 4 active plans, each under 120 characters.
- **The planning call.** At the first decision of each of his own turns, before he's asked anything, one extra call ([planning-call.md](../server/magic/prompts/planning-call.md)) shows him the board, XMage's history since his last planning, his active ledger, any flags and the next free ids. He answers `{"ops": [...]}` with `establish`, `keep`, `revise`, `achieve`, `abandon` or `invalidate`, each with a reason. Ops are checked one at a time (card ids must be his and in the right zone, ids must be active, limits hold). If any is refused, he's told why and sends the whole answer again; ops from the retry that still fail are dropped (`partial`), and a call with nothing usable leaves the ledger as it was (`plan_failed`). First-try answers are `planned`, and fixed ones `planned_after_retry`. Closing a goal closes its active plans (recorded as `cascade`). A revise that changes nothing counts as a keep, marked `unchanged_revise`: in the shakedown Gemma used it that way, and refusing it cost a retry in about four planning calls out of ten.
- **Plan kinds.** `hold` (keep these cards in hand), `use` (play or attack with them when he can), `protect` (keep these creatures out of combat) and `open` (anything else, no cards).
- **Flags.** When a card a plan names leaves his hand and battlefield, the runtime raises a flag. It stays in the ledger until he answers that plan with any op. The runtime never edits his ledger.
- **Decisions.** Each decision prompt starts with the active ledger only, latest versions and open flags. The full history stays in `plans.jsonl`, so the prompt doesn't grow as the game goes on (each decision records `ledger_tokens` to prove it). His reply may add `"serves": "plan2"` (or `"none"`).
- **Adherence.** After each of his moves, the runtime judges it against every active hold, use and protect plan: `consistent` (carried out or kept to), `contradicts` (went against a plan he hadn't revised or dropped) or `unrelated`. Hold: casting a held card contradicts, and holding it when it was castable is consistent. Use: playing or attacking with it is consistent, and passing or attacking without it when it was offered contradicts. Protect: attacking or blocking with it contradicts. Targeting a card is never casting it. His `serves` claim is recorded apart; a `claim_mismatch` is claiming a plan while going against one.
- **Postgame.** A filed planning game puts his plans for each turn ("My plans this turn: set plan1… because…") before his moves in his own lines, so extraction can quote them.

The summary adds a planning block: planning calls and their accuracy, extra tokens, goals and plans per game with their statuses, plan life in turns, revisions per plan, adherence (runtime verdicts), claims (his `serves`), flags answered, drift (plans kept through two or more planning calls that never showed in his play), and the ledger's size in the first and second halves of games.

## Records

Each game gets a folder under `data/magic/games/<id>/` (ignored by Git):

- `meta.json`: environment version, mode, model, temperature, decks, opponent and the system prompt.
- `decisions.jsonl`: one row per decision, with the prompt, every attempt and its raw output, the outcome, `first_attempt_valid` and cost.
- `receipts.jsonl`: every Warden receipt.
- `plans.jsonl` (Planning rung): every planning call, with its prompt, each attempt, the ops applied and refused, and the whole ledger after.
- `events.jsonl` and `game-log.txt`: XMage's own history and log. These are pulled after each decision, because the bridge disconnects when the game ends. They are evidence, and Steve never writes them.
- `result.json`: the winner, the end reason and the totals (planning calls counted apart from decision calls), plus the final ledger on the Planning rung.
- `recap.md` and `recap.json`: Steve's postgame answer and what that turn recalled, its reaction and his mood after. Written by the server's postgame, outside the game's totals.

`TABLE_ENV_VERSION` in `decide.mjs` names the environment: the primer, the rendering, the legality checks and the fallbacks. Bump it whenever any of them changes. The summary compares games only within the same environment version, mode, temperature, opponent and model. Games played before version 1 are in `data/magic/shakedown/`.

## Known limits

- Baseline and Planning are built; Memory, Affect and Full are not.
- Adherence covers hold, use and protect plans only. Open plans are measured by his `serves` claims alone.
- XMage shuffles randomly and can't be seeded from outside, so compare rates across many games rather than replaying the same game.
- The bridge reports `player_dead` when Steve dies. A game that ends on `game_over` with Steve alive is recorded as his win, unless XMage's log says he lost, conceded or left.
