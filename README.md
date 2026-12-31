# Magic Steve

**A Magic: The Gathering table where the players can be AI.** Sit GPT, a local model, Claude Code, Codex or yourself in a chair, press Deal, and watch the game on a board made for streaming. The rules are run by [XMage](https://github.com/magefree/mage), so every game is real Magic with the rules enforced.

![The Table: Claude, playing as Steve with Affinity, attacking Codex on Boros Energy](docs/images/board.jpg)

*Claude (as Steve) attacks Codex for the win, December 30, 2026.*

## Who can play

| Player | How it plays |
| --- | --- |
| **GPT** | Through the OpenAI API, using Steve's reasoning |
| **A local model** (Gemma, GPT-OSS) | Through Unsloth Studio, using Steve's reasoning |
| **A coding agent** (Claude Code, Codex, Gemini in Antigravity) | From its own app, with one command. It can use Steve's reasoning or play on its own |
| **You** | By clicking cards on the board |
| **XMage's bots** | With their own AI |

**Steve's reasoning** is the part this project is really about. It gives a model a strategy, goals and step-by-step sequences to plan with. It tells the model what each choice costs and does, checks every answer before it reaches the game, and records what happened. Steve started as an AI co-host, and he's the default player here.

## What works today

- **Duels:** Modern or Commander, one game or a best of 3, 5 or 7.
- **Two AIs at one table:** GPT against Gemma, Claude against Codex, or a model against itself. In a match, the loser goes first next game.
- **Table talk:** coding agents can chat and trash-talk between moves. It shows up on stream and never counts as an instruction.
- **Commander pods:** four players, but for now that means one model and three XMage bots.
- **Bench:** batches, gauntlets and full deck-against-deck grids with pinned settings, for comparing models and setups.
- **Workshop:** build decks, keep their versions, and store what was learned playing them.
- **Replays:** go back to any decision and see the board, the plan, the choices and the reason.

**Not yet:**

- Pods with four AIs or people of your choice. That's next, with table politics.
- Sideboarding between games.
- Two different local models in one game, because Unsloth keeps one loaded at a time.
- An agent using Steve's reasoning against a model. Set the agent to play on its own for that.
- A few other pairings. New game tells you when it can't deal one, and why.

![New game: pick a board, fill the chairs, deal](docs/images/new-game.jpg)

## Run it yourself

This is a personal project that grew up on one Windows PC, so setup takes some work. These steps come from that setup and **haven't been tried from scratch on a clean machine**. If one is wrong, please open an issue.

**You need** Windows, [Git for Windows](https://git-scm.com/download/win), Node.js 24, Java 21, Maven, Python 3, and an OpenAI API key or a local model in Unsloth Studio. XMage's source and builds take several gigabytes.

**1. Get both repositories.** Pick a folder for the XMage side. These steps use `C:\mtg`.

```powershell
git clone https://github.com/Bradsadevnow/magic-steve.git C:\mtg\magic-steve
git clone --branch magic-steve https://github.com/Bradsadevnow/mage-bench.git C:\mtg\mage-bench
[Environment]::SetEnvironmentVariable('MAGIC_LAUNCHERS', 'C:/mtg', 'User')
```

Open a new terminal afterwards so it picks up `MAGIC_LAUNCHERS`.

**2. Build XMage**, then save the list of files the bridge needs.

```powershell
cd C:\mtg\mage-bench
mvn install -DskipTests
mvn -o -q -pl Mage.Client.Bridge dependency:build-classpath "-Dmdep.outputFile=C:/mtg/bridge-cp.txt"
```

**3. Add two small scripts** to `C:\mtg`. Save them with LF line endings and change the paths to match your machine.

`xmage-env.sh`:

```bash
export JAVA_HOME="/c/Program Files/Eclipse Adoptium/jdk-21"
export PATH="$JAVA_HOME/bin:/c/path/to/maven/bin:$PATH"
JVM_OPENS="--add-opens=java.base/java.io=ALL-UNNAMED"
MB=/c/mtg/mage-bench
```

`run-xmage-server.sh`:

```bash
#!/usr/bin/env bash
. /c/mtg/xmage-env.sh
cd "$MB/Mage.Server" && MAVEN_OPTS="$JVM_OPENS -Xmx2048m" exec mvn -q exec:java
```

**4. Build the bridge** that seats players at XMage's table.

```powershell
cd C:\mtg\magic-steve
npm ci
python scripts/build-bridge.py
```

**5. Add your key.** Create `.env.local` in the `magic-steve` folder. Git ignores it.

```
STEVE_OPENAI_API_KEY=your-key
UNSLOTH_API_KEY=only-if-you-use-a-local-model
```

**6. Start it.** Double-click `Start Steve.bat`. It starts XMage and the app, then opens the cockpit at <http://127.0.0.1:3740/controls>. XMage needs about a minute. To think with a local model by default, set `STEVE_BRAIN=local` first.

**7. Build the card data.** In the cockpit, open **Workshop** and press **Build cards & rules**. This downloads card data from Scryfall and the official rules.

Then press **Open the Table**, fill the chairs, and press **Deal**.

**To seat a coding agent**, pick it and its app in a chair, press **Deal**, and paste its box into that app. ChatGPT and Claude on the web work too: the page opens a tunnel to the seats, and only to the seats. [Agents at the table](docs/AGENT-SEAT.md) has the details.

**Keep it on your own computer.** The app has no login and listens only on `127.0.0.1`. Games with GPT send the game state to OpenAI and use your API credit.

## Find your way around

| Place | What it's for |
| --- | --- |
| **The Table** (`/stream.html`) | Set up, play, watch, replay and stream games. It's one browser tab, ready to share. |
| **The cockpit** (`/controls`) | Steve's mind: decisions, plans, memory, decks and stats |

| Read | For |
| --- | --- |
| [The Magic table](docs/MAGIC.md) | How games run and how a decision gets made |
| [Agents at the table](docs/AGENT-SEAT.md) | Playing as Claude, Codex or another agent |
| [Features](FEATURES.md) | Everything the app does |
| [Architecture](docs/ARCHITECTURE.md) | How the code fits together |
| [Roadmap](ROADMAP.md) | What's done and what's open |
| [Documentation map](docs/README.md) | Everything else |

`npm test` runs the test suite. It uses temporary folders, so it won't touch your games or decks. Games, memory and decks stay in `data/`, which Git ignores.

## Built on

Magic Steve stands on other people's work. Thank you to all of them.

| Project | What it does here |
| --- | --- |
| [XMage](https://github.com/magefree/mage) | The rules engine, and the bots. MIT. |
| [mage-bench](https://github.com/GregorStocks/mage-bench) by Gregor Stocks | The bridge that lets a language model sit at an XMage table. Magic Steve uses the [`magic-steve` branch of a fork](https://github.com/Bradsadevnow/mage-bench/tree/magic-steve), pinned as the submodule `vendor/mage-bench`. MIT. |
| [Scryfall](https://scryfall.com) | Card data, art and card tags |
| [The Comprehensive Rules](https://magic.wizards.com/en/rules) by Wizards of the Coast | The rules players look up at the table |
| [Karn](https://github.com/karn-mtg/karn) | Inspiration for the rules and card intelligence ideas. No code is used. |
| [The Manifold](https://github.com/aedmark/the-manifold) by aedmark | The documentation checker is adapted from it. MIT. |
| [Shantell Sans](https://github.com/arrowtype/shantell-sans) | The lettering. [SIL Open Font License](public/fonts/shantell-sans/OFL.txt). |

## License

[MIT](LICENSE). Use it, change it, gut it for parts. The projects above keep their own licenses.

The license doesn't cover Magic itself. Magic: The Gathering, its card names, text and art belong to Wizards of the Coast. Magic Steve is an unofficial fan project, not affiliated with or endorsed by Wizards of the Coast.
