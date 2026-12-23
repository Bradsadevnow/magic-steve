# Magic Steve

Magic Steve is a Commander and Modern client and brewing partner. He plays Magic: The Gathering through XMage and the [mage-bench](https://github.com/GregorStocks/mage-bench) bridge. The project measures what planning, deck-scoped memory, and shared Magic knowledge add to his play. The Windows launcher defaults to GPT. Gemma remains available through local Unsloth Studio.

The cockpit includes the Game Table, Workshop, Mind & Scoring, and a Planner window with one timeline for Live and Replay.

## Run Magic Steve

Use Node.js 24. Put `STEVE_OPENAI_API_KEY` in `.env.local` (the main repo's `.env.local` is read first, then this folder's): since 2026-12-15 Steve plays and runs his background jobs on GPT (`gpt-5.6-terra`). For the local model instead, load it in Unsloth Studio, add `UNSLOTH_API_KEY`, and start with `STEVE_BRAIN=local`.

~~~sh
npm ci
PORT=3740 STEVE_BRAIN=openai node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local server/index.mjs
~~~

On Windows, `Start Steve.bat` does the same and opens the [cockpit](http://127.0.0.1:3740/controls). Magic Steve uses port 3740, so he can run beside main Steve on 3737.

## Play Magic

The XMage server, mage-bench and launchers live in `C:\Users\bradl\dev`. Open **Table → Setup**, choose a format and two decks, and press **▶ Deal** for one live game, or pick a Batch, Gauntlet, Roulette or Matrix and **▶ Run** to pin settings across games. Finish the current game before restarting Steve after a server change. [Setup guide](docs/MAGIC.md#run-setup)

Completed Autonomous and Coaching games appear under the piloted deck in **Workshop → Deck Memory**. You can extract lessons, see why candidates were kept or rejected, and review eligible proposals there. Open **Planner** from the Game Table to see Steve's active plan or inspect a recorded decision. You can send that decision's board to an already open idle Game Table. [Workshop guide](docs/MAGIC.md#workshop) · [Planner guide](docs/MAGIC.md#planner-and-decision-replay)

**Build cards & rules** in Workshop prepares the local card catalog and searchable rules. The [command-line guide](docs/MAGIC.md#running-games) covers the existing launcher scripts and `node server/magic/summarize.mjs`.

## What's in the cockpit

| Tab | What it's for |
| --- | --- |
| **Table** | Commander and Modern setup, live play, coaching, live Memory and Mind & Scoring. |
| **Planner** | Active strategy and plan, with a decision timeline for board, policy, execution and recall evidence. |
| **Workshop** | Brew and edit decks, save list versions, inspect deck analytics, and train deck memory. |
| **Steve's dock** | Chat and the Mood Prism beside most views. On the Table, **Coach & Score** puts coaching and feedback in its own workspace, and **Game** gives the board the full width. |
| **Memory** | Memory map, saved conversations and games to review, identity notes, and snapshots. |
| **Stats** | His record by deck, rung, run and colour, first-try and recovery rates, and your scores over time; every turn's story is folded underneath. |
| **Settings** | Model, sparkle level, and chat and memory preferences. |

## Built on

Magic Steve stands on other people's work. Thank you to all of them.

| Project | What Steve uses it for |
| --- | --- |
| [XMage](https://github.com/magefree/mage) ([fork](https://github.com/Bradsadevnow/mage)) | The rules engine Steve plays in, and the AI he plays against. MIT. |
| [mage-bench](https://github.com/GregorStocks/mage-bench) by Gregor Stocks ([fork](https://github.com/Bradsadevnow/mage-bench)) | The bridge that lets a language model sit at an XMage table. Steve runs on the fork's [`headless-cpu-match`](https://github.com/Bradsadevnow/mage-bench/tree/headless-cpu-match) branch, which lets the bridge deal its own match against the CPU. MIT. Linked here as the submodule `vendor/mage-bench`, pinned to the headless CPU match base. |
| [Scryfall](https://scryfall.com) | Card data, art and community function tags for the card catalog (`scripts/build-catalog.mjs`). |
| [The Comprehensive Rules](https://magic.wizards.com/en/rules) by Wizards of the Coast | The rules Steve looks up and reads at the table (`scripts/build-rules.mjs`). |
| [Karn](https://github.com/karn-mtg/karn) ([fork](https://github.com/Bradsadevnow/karn)) | Inspiration for the rules-as-JSON and card intelligence ideas. No code is used. |

Magic: The Gathering is a trademark of Wizards of the Coast. Magic Steve is an unofficial fan project, not affiliated with or endorsed by Wizards of the Coast.

The [bridge build notes](docs/MAGIC.md#bridge-build) identify the patch for the newer seat telemetry. The submodule is only a pointer: `npm ci` and the app never download it. To fetch the bridge's source, run `git submodule update --init vendor/mage-bench` (it is the whole XMage tree, several gigabytes).

## Project details

- [The Magic table](docs/MAGIC.md): running games, how a decision works, records, and his game mind
- [Roadmap](ROADMAP.md): the ablation ladder (M-01 onward)
- [Detailed features](FEATURES.md)
- [Documentation map](docs/README.md)
- [Guide for coding agents](AGENTS.md)

Runtime data, game records (`data/magic/`), memory and storybook pictures stay local under `data/`, which Git ignores. Run `npm test` for the turn pipeline, memory, Workshop, and the Magic table. Tests use temporary workspaces. See [Testing](docs/TESTING.md) for the live checks that still need a game.
