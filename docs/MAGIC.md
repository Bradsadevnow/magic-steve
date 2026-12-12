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

If a bridge logs "already owns active game", the server put Steve back into an older game that never finished. Restart the XMage server.

## How a decision works

1. `pass_priority` blocks until Steve has a decision. The bridge itself skips stretches where he has nothing to do.
2. [decide.mjs](../server/magic/decide.mjs) renders the decision: what's asked, the board with rules text, and the legal choices, each ending with its quoted id.
3. Gemma answers with one JSON object. The answer is parsed and checked against the legal choices.
4. The move becomes a nomination to the table's Warden ([table-boundary.mjs](../server/magic/table-boundary.mjs)). Only an accepted nomination reaches the bridge. Steve and `table_runtime` are separate principals. Concede is declared but not permitted.
5. A failed answer gets one retry, with the reason. After two failures the runtime passes where passing is legal (`invalid_fallback`), or takes the first legal option (`runtime_forced`).

Priority stops with nothing playable are auto-passed (`auto_passed`) without asking Steve.

## Records

Each game gets a folder under `data/magic/games/<id>/` (ignored by Git):

- `meta.json`: environment version, mode, model, temperature, decks, opponent and the system prompt.
- `decisions.jsonl`: one row per decision, with the prompt, every attempt and its raw output, the outcome, `first_attempt_valid` and cost.
- `receipts.jsonl`: every Warden receipt.
- `events.jsonl` and `game-log.txt`: XMage's own history and log. These are pulled after each decision, because the bridge disconnects when the game ends. They are evidence, and Steve never writes them.
- `result.json`: the winner, the end reason and the totals.

`TABLE_ENV_VERSION` in `decide.mjs` names the environment: the primer, the rendering, the legality checks and the fallbacks. Bump it whenever any of them changes. The summary compares games only within the same environment version, mode, temperature, opponent and model. Games played before version 1 are in `data/magic/shakedown/`.

## Known limits

- Only the Baseline rung is built.
- XMage shuffles randomly and can't be seeded from outside, so compare rates across many games rather than replaying the same game.
- When a game ends on `game_over` without Steve dying, the winner comes from the last board or the log. If neither settles it, it's recorded as `unknown`.
