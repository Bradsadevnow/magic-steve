# Magic Steve

Magic Steve is a lean fork of Steve, Brad's catgirl co-host, built to play Magic: The Gathering. He thinks with a local model (Gemma 4 E4B in Unsloth Studio) and plays against XMage's AI through the bridge from [mage-bench](https://github.com/GregorStocks/mage-bench). The goal is to measure what each of Steve's cognitive pipes adds to his play, one rung at a time: Baseline, then Planning, Memory, Affect, and full Steve with sleep.

There's no avatar, stage or voice here; those live on main Steve's `main` branch. What stays is the mind: the turn pipeline, memory, a three-dimension game mind (posture, momentum, confidence), Bedtime, and the cockpit to watch it all.

## Run Magic Steve

Use Node.js 24. Load the model in Unsloth Studio and put `UNSLOTH_API_KEY` in `.env.local` (the main repo's `.env.local` is read first, then this folder's). An OpenAI key (`STEVE_OPENAI_API_KEY`) is only needed for pictures and web search, or if you give jobs to GPT with `STEVE_JOBS_BRAIN=openai`.

~~~sh
npm ci
PORT=3740 STEVE_BRAIN=local node --env-file-if-exists=../../.env.local --env-file-if-exists=.env.local server/index.mjs
~~~

On Windows, `Start Steve.bat` does the same and opens the [cockpit](http://127.0.0.1:3740/controls). Magic Steve uses port 3740, so he can run beside main Steve on 3737.

## Play Magic

The XMage server, mage-bench and the launchers live in `C:\Users\bradl\dev`, outside the repo. The full guide is [the Magic table](docs/MAGIC.md).

1. Start the XMage server: `bash /c/Users/bradl/dev/run-xmage-server.sh` and wait for `Started MAGE server`.
2. Play a batch against XMage's AI: `bash /c/Users/bradl/dev/run-steve-vs-cpu.sh 10 planning 0.2` (game count, rung, temperature). It prints a summary at the end.
3. Or play overnight and file each game into his memory: `bash /c/Users/bradl/dev/run-steve-overnight.sh planning 0.2`. This one needs the web server on 3740.
4. Summarize any time with `node server/magic/summarize.mjs`.
5. Build the rules and the card catalog once (and again when a set comes out): `node scripts/build-rules.mjs` and `node scripts/build-catalog.mjs`. They download from Wizards and Scryfall (about 33 MB) into `data/rules` and `data/cards`.

After a filed game, Steve talks through how it went in a real chat turn: he reacts, recalls, and his game mind moves. The game waits in the cockpit's **Memory** tab with a 🃏 title until you extract and review it. Nothing becomes a memory without your review.

## What's in the cockpit

| Tab | What it's for |
| --- | --- |
| **Steve's dock** (right side, every tab) | Chat with Steve, Table talk during a game, and his **Mood Prism**: a holographic triangle of posture ⚔️, momentum 🌊 and confidence ⭐. Click it for his **Game Mind** river over time. |
| **Memory** | His memory sky, filed games waiting for review, identity notes, Bedtime, and snapshots. |
| **Stats** | His record by deck, rung, run and colour, first-try and recovery rates, and your scores over time; every turn's story is folded underneath. |
| **Settings** | Model, sparkle level, and chat and memory preferences. |

## Built on

Magic Steve stands on other people's work. Thank you to all of them.

| Project | What Steve uses it for |
| --- | --- |
| [XMage](https://github.com/magefree/mage) ([fork](https://github.com/Bradsadevnow/mage)) | The rules engine Steve plays in, and the AI he plays against. MIT. |
| [mage-bench](https://github.com/GregorStocks/mage-bench) by Gregor Stocks ([fork](https://github.com/Bradsadevnow/mage-bench)) | The bridge that lets a language model sit at an XMage table. Steve runs on the fork's [`headless-cpu-match`](https://github.com/Bradsadevnow/mage-bench/tree/headless-cpu-match) branch, which lets the bridge deal its own match against the CPU. MIT. Linked here as the submodule `vendor/mage-bench`, pinned to the commit Steve plays on. |
| [Scryfall](https://scryfall.com) | Card data, art and community function tags for the card catalog (`scripts/build-catalog.mjs`). |
| [The Comprehensive Rules](https://magic.wizards.com/en/rules) by Wizards of the Coast | The rules Steve looks up and reads at the table (`scripts/build-rules.mjs`). |
| [Karn](https://github.com/karn-mtg/karn) ([fork](https://github.com/Bradsadevnow/karn)) | Inspiration for the rules-as-JSON and card intelligence ideas. No code is used. |

Magic: The Gathering is a trademark of Wizards of the Coast. Magic Steve is an unofficial fan project, not affiliated with or endorsed by Wizards of the Coast.

The submodule is only a pointer: `npm ci` and the app never download it. To fetch the bridge's source, run `git submodule update --init vendor/mage-bench` (it is the whole XMage tree, several gigabytes).

## Project details

- [The Magic table](docs/MAGIC.md): running games, how a decision works, records, and his game mind
- [Roadmap](ROADMAP.md): the ablation ladder (M-01 onward)
- [Detailed features](FEATURES.md)
- [Documentation map](docs/README.md)
- [Guide for coding agents](AGENTS.md)

Runtime data, game records (`data/magic/`), memory and storybook pictures stay local under `data/`, which Git ignores. Run `npm test` to check the turn pipeline, memory, Bedtime, storybooks, the tool gate and the Magic table. Tests run in temporary workspaces and never touch `data/`.
