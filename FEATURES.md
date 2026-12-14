# Magic Steve features

Magic Steve is the lean fork of Steve that plays Magic: The Gathering on a local model ([the Magic table](docs/MAGIC.md)). He has no avatar, stage or voice. He remembers the games he plays, sleeps on his memories, and learns what they teach about the game. The cockpit is where you watch and review all of it. Many chat-era features below are still in the code because a cognitive pipe or a test leans on them; [ROADMAP M-04](ROADMAP.md) lists what goes when.

## Cockpit at a glance

The cockpit uses a left navigation rail on wide screens and a top navigation bar in smaller windows. The **Table** opens first (`?view=memory` and the like open another tab).

**Steve's dock** sits on the right beside every tab: his holographic **Mood Prism** (click it for his **Game Mind**) and three channels, each keeping its own session.

- **💬 Chat**: his main conversation, saved for review as before, with a card for each search or rickroll and the token pressure bar above the composer.
- **🃏 Table talk**: the live game's chat, his proposals and your coaching. It comes forward when a game starts and hands back to Chat when it ends.
- **🔎 Talk it through**: one past decision, shown only while a talk-through is open.

A channel that speaks while you're elsewhere gets a twinkling dot. The ◂ Steve handle folds the dock to a slim glowing strip (a floating bubble on narrow screens); it remembers being folded and its channel.

| Tab | What you can do |
| --- | --- |
| **Table** | Set up a match in three full-width tabs: **🃏 Steve's deck** and **😈 the Mage's deck** as grids of glowing deck boxes with their cover card's art (search, folder, mana-pip filters, **★ Favorites** / **🕘 Recent**, decklist with oracle-text hover), and **⚔️ Match**, a versus screen with the rules; a **Deal** bar on every tab; toggle Local vs OpenAI brain; watch/coach live XMage games, review moves, inspect prompts, and see Live Knowledge & Memory Recall. |
| **Memory** | Browse the memory sky (each star glows in the feeling Steve had in the chat it came from; a seeded memory with no chat glows in its mood stamp's strongest lean; links are quiet threads until you pick a star or feeling), extract conversations with **✦ Extract memories** (which also triggers unified consolidation), review suggestions and links, approve **Identity** notes, and manage snapshots. |
| **Knowledge** | Browse Steve's semantic domain knowledge library (MTG buckets: Fundamentals, Aggro, Midrange, Control), inspect principles, conditions, exceptions, standing (`hypothesis`/`supported`/`contested`/`gap`), evidence references, revision history, and application track records. |
| **Stats** | Steve's record, counted fresh from his filed games: four glowing tiles (**🏆 Record**, **🎯 First try**, **🩹 Recovery** of the answers that failed first time, **⭐ Your score** out of 4), his decks with their cover art and a win/loss bar, your scores game by game as a glowing line, the split by rung, run mode and colour, and his recent games. Auto-passes and your own picks don't count as his; a move the runtime had to make does. Under it, folded: tool receipts and attestation, then **Turn by turn** (how Steve reads, remembers, feels and speaks). |
| **Settings** | Set Sparkle level, model, and chat and memory preferences. |

**Cockpit charm.** His strongest feeling softly tints the observatory art and eases in over a few seconds. An empty chat has a chibi Steve peeking up from the bottom edge (ears twitch, he blinks) under a rotating line. While a reply is on its way, paw prints step along in his mood colour, or a tail swishes while he thinks. A cat at the end of the token pressure bar gets drowsy past 60%, then curls up asleep with floating z's when bedtime is recommended; clicking it then points you to **Tuck him in** (it never starts bedtime itself). A new memory proposal from chat sends a star from his words to the Memory tab. All of it follows Sparkle Off and reduced motion.

**Action sparkle.** With Sparkle on, cockpit page switches sweep stars across the new view, and ordinary button presses sparkle from the pointer or keyboard focus. Actions with custom effects use those instead. Sending a chat message launches the paper-plane sticker and the first reply text gets a gold star. Confirmed memory approvals send a star to the memory on the map when it is visible, with the Memory tab as a fallback. These effects honor reduced motion.

## Chat and model behavior

- **One continuous conversation.** Activities supply a premise, objective, or rules for the current exchange. Steve keeps the same identity, short-term history, long-term memory, and running mood across activity changes.
- **Live text streaming.** The cockpit shows Steve’s dialogue as it arrives. The model replies with JSON holding his words and an optional conversation title. The server validates it before committing the turn and can fall back on a malformed reply. His mood comes from the appraisal, not the reply.
- **Retry a provider failure.** Chat shows the error beside **Retry reply**. Turn Details records the failed attempt. Retrying reuses the original message while its activity is current. The successful attempt is the one that joins the conversation.
- **Thinking on demand.** Chat remembers the selected level across activities and reloads. The six Steve labels map to Off, Low, Medium, High, Extra High, and Max on GPT-5.6 Terra. The local fallback receives a single on/off thinking flag, so its non-Off choices behave the same. Thinking-enabled OpenAI chat requests a reasoning summary alongside the reply. Live summaries appear separately in the cockpit and are saved in Turn Details. The conversation history uses Steve’s dialogue.
- **Chat provider.** `STEVE_BRAIN=local` sends chat to the model loaded in Unsloth Studio (Gemma 4 E4B); otherwise a configured OpenAI key selects `gpt-5.6-terra`. `STEVE_JOBS_BRAIN` picks the brain for background jobs the same way. The cockpit shows the configured provider and the model used on the latest reply.
- **Browser microphone input.** **Mic** uses the browser’s speech recognition where supported. Start it to dictate into the chat field, then press it again to send. Magic Steve has no voice of his own.
- **Exchange controls.** **Save for training** stores a local review copy with activity and generation references, then clears the active exchange. **Bin exchange** clears it without creating that training copy. Both actions leave structured turn observations and private feedback available. Internal receipts can still hold details from a binned exchange.
- **Conversation budget.** The default is 10,000 estimated conversation tokens, adjustable in Settings. A short conversation uses the history it has. When the budget fills, older messages fall out of the prompt window and stay in local storage.
- **Mood Prism and Game Mind.** The Chat sidebar draws Steve's game mind (posture, momentum, confidence) as a holographic sticker triangle that morphs when a turn moves him, with a glitter pop on the dimension that moved most; the three values sit underneath. Clicking it opens his **Game Mind**: his mood over time as a glowing three-stream river, sparkle stars and hearts (momentum) on peaks, moon markers where he slept, chips to hide a dimension, and a scrubber showing what was said at each point. **🍝 Rainbow Spaghetti** (one neon line per dimension) is behind a toggle. It reads `GET /api/affect/history` (local-only) and never changes his mood; Sparkle **Off** and reduced motion stop the animation. See [the prism](public/js/mood-prism.js) and [the universe](public/js/mood-universe.js).

See the [turn pipeline](server/turn.mjs), [model providers](server/llm.mjs), and [cockpit controls](public/js/controls.js).

## Conversation activities

### Open Conversation

Type a message and start talking. The starter decks (questions, positions) and the Daydream deck were cut on 2026-12-13; the activity framework stays for table talk and talking a decision through.

The same activity identifiers follow a turn into receipts, archived exchanges, and memory sources. The activity registry gives new activities a place to define their own start behavior and actions. [Activity registry](server/activity-registry.mjs) · [Activity records](notes/activities.md)

## Reaction and game mind

| Term | What it means in Magic Steve |
| --- | --- |
| **Appraisal** | How Steve reads the latest event, usually the Table's account of a game he just played. It picks a primary reaction, a distinct secondary reaction, an intensity (1–5) and two search phrases before he replies. |
| **Game mind** | Three persistent dimensions (`0..1`, resting at 0.5): ⚔️ **posture** (careful → aggressive), 🌊 **momentum** (losing ground → on a roll) and ⭐ **confidence** (doubtful → sure). Each turn pulls them 18% back toward rest, then the appraisal moves them. |
| **Mood name** | One of on a roll, rattled, all-in, on the back foot, locked in, cautious or steady, read from the three dimensions. |

- **Six game reactions, two per dimension.** Pressing and bracing (posture), surging and slipping (momentum), assured and doubting (confidence), each with four Magic moments such as `surging.won_it` or `doubting.reason_missed_move`.
- **The appraisal moves his mood.** Its two reactions set the direction (the second counts half) and its intensity sets the size: a hard loss read as slipping and doubting at 4/5 drops momentum by 0.1 and confidence by 0.08. The reply carries no mood shift of its own ([D-015](docs/DECISIONS.md)).
- **Where it shows.** The Mood Prism and Game Mind river in Chat, star colours in the memory sky, and the "you felt losing ground, doubtful" line on each recalled memory. Saved six-emotion moods from before 2026-12-12 read as no mood.

See [appraisal](server/appraisal.mjs), [the game mind](server/affect.mjs) and [reactions](server/feelings.mjs).

## The Table (Magic)

- **🃏 Table tab.** The live game: both battlefields with Scryfall card art (tapped cards turned, playable ones glowing gold), his hand, the stack, incoming attackers, the decision, his goals and plans, his game mind and every decision with its outcome. Deck setup features MTGA-style Scryfall deck-box banners, Spells/Lands/Sideboard art strips with Scryfall oracle-text hover, clickable mana pip filters, and **★ Favorites** / **🕘 Recent** quick-select trays. **Deal** opens a headless XMage match directly; pick the run mode, temperature, start paused, review and filing.
- **Coaching.** Pause, one decision at a time, resume, stop, and review each move: let him, ask him to reconsider with a note, or play your own pick by clicking a card or a choice. Only real moves wait for review; passes and land drops go straight through. Your picks are tagged in the history.
- **Memory rung (the Table's default).** He recalls his reviewed memories at each turn's planning and at every decision, and reads the matches as "Things you remember from past games" (your teaching as "Brad taught you"). Every recall, with its score breakdown, is kept in the game's `recall.jsonl`.
- **💬 Talk it through.** Any decision opens its own chat with Steve beside what he saw and did; closing it turns the conversation into lessons, each with its source and checked evidence.
- **📚 His lessons.** Every lesson with where it came from (your teaching, his own read, the game record), whether the record backs his reads, and how it went when he followed it.
- **Talk to Steve.** Chat during coaching and autonomous games, through his whole chat turn. It never moves a card or changes his plans; in coaching games he hears your last words at his next decisions. Filed games keep what you taught him as instructions, apart from what he experienced or concluded ([MAGIC.md](docs/MAGIC.md#the-table-run-modes-and-coaching)).

## Workshop

- Open a deck tile for the full-screen, commander-art editor. The decklist is an art grid grouped by mana value. Search in Brew and drag results into the draft. The deck breakdown charts land count, printed mana value, types, and color requirements before a game is played. Explore a sunburst or treemap of deck structure, a layered mana curve, radial color costs, and role networks or overlap chords. Select a mark to open its cards. Steve sees the same counts in Brew.

- Open **Workshop** to start a Commander draft, reopen a deck, or use **Import from Table** to brew from a local precon. Pick a commander and add cards through Brew. Steve sees the draft in **Brew** and can search cards, look up rules and make requested edits. **Undo edit** rolls back the last draft change. **🎓 Starter interview** sends Steve a scripted set of Brew questions (archetype and identity, mulligans on three real dealt hands, game plan, card relationships, tactics) and ends with a pilot's guide; Stop pauses after the current answer and Resume carries on. The questions live in `server/magic/starter-interview.json`, with `{commander}`, `{deck}` and `{hand}` slots. **🧹 Start fresh** clears the deck's Brew conversation after a confirmation that counts unextracted turns.
- **Save version** checks the list and preserves it with a playbook updated from the previous playbook and any new brewing turns. Keep chatting after Save, restore an earlier list as your draft, or **Deal version** against a saved Workshop deck or a mirror.
- **Play & history** keeps each result and Steve’s postgame note under the deck and exact version that played it. If the reference files are missing, **Build cards & rules** prepares them from the Workshop.

## Body, stage and voice (removed in this fork)

Magic Steve has no avatar, 3D stage, gestures, voice or stage music. Those features live in main Steve (the `main` branch). Here Steve plays Magic; see [the Magic table](docs/MAGIC.md).

## Sparkle

- **Cockpit.** Drifting glitter dust, shimmer on buttons, a dense cursor trail of stars, bursts when things happen (a memory approved, a game won), feeling chips with their own colours and glyphs, and cat-themed empty states.
- **Levels.** Settings → Sparkle: Off, Cozy, or Max, stored per browser. Reduced-motion users start at Off.

See [cockpit sparkle](public/js/sparkle.js).

## Memory and identity

- **Pinned and learned identity notes.** Pinned notes carry through conversations. Learned notes have a separate history and can develop through Sleep. Both are visible under **Memory & Identity**.
- **Facts need review.** Steve can nominate material from an exchange. The operator can approve or reject proposals, add a fact directly, correct an existing fact, or retire one. Exact normalized duplicates can merge source references. Corrections can supersede a previous version.
- **Memory corrections at Bedtime.** When you correct Steve in a saved conversation, or a memory's original source clearly contradicts it, he can check the exact quote and replace the mistaken version during sleep. The original stays in memory history, and the Good morning card shows the old wording, the correction, and the quote. A pending correction can still be reviewed in Conversations and does not hold up Bedtime.
- **Episodes come from real turns.** Use **Keep an episode** in a committed turn’s details to write a short summary worth recalling. It keeps the underlying turn and activity references. If its only source is binned, it becomes ineligible for recall.
- **Search the library.** Filter by keyword, day, reaction, activity, or record type. Open a saved fact or episode to see its sources and recent recall.
- **Local meaning search.** SQLite holds the library. The optional local MiniLM embedding model and sqlite-vec add semantic similarity. Keyword recall works when the index is missing or unavailable. The turn trace shows which retrieval path was used.
- **Emotional memory context & mood-congruent recall.** New facts record an `affect_json` snapshot: Steve's strongest feeling across their `sourceTurnIds`, so memories approved after Sleep keep the conversation's mood rather than the post-Sleep reset. Recall is one search: each memory is scored on topic, and only on-topic memories can come back: one needs a word from your message or the search phrases, or a close meaning, and filler words (about, help, favorite, loves, vibe) never count. A word earns points for each part of a memory it is in (label 3, fact 2, the search phrases saved with it 1), and "boxers" finds "boxer". Two feelings then multiply the score: Steve's mood now (a memory saved in a mood that leans the same way counts more, up to ×2 when he is strongly moved) and how your message is moving him, read from the appraisal before he replies (a memory saved feeling that way counts up to ×1.5 at full intensity). Together they count at most ×2. A memory saved in a big feeling gets up to +15%, and one recalled on the last turn loses up to 30%, fading over five turns. Up to 8 come back, then up to 2 by approved links. The search text is your message plus the end of Steve's last reply. Each memory in his prompt says how he felt then ("you felt losing ground, doubtful"). Every recalled memory in a turn's NerdStats card and in the turn drawer shows a glowing bar and the arithmetic behind its score (relevance → ×mood → ×feeling now → ×salience → ×repetition, which words hit which part, and how far the feelings moved it from its rank on relevance alone), and **Pushed out by the modifiers** lists memories that were in the top 8 on relevance and why they lost their place.
- **Links after review.** When the last suggestion in a conversation is decided, Steve looks for links between that conversation's new memories and the rest of his library, in the background. GPT sees only the new memories and up to 20 likely partners each (closest in meaning by the local index, then shared words, nudged by a shared mood), is told which pairs were saved in nearly the same mood, and returns up to 8 links rated by strength; weak ones are dropped. Suggested links wait for review like before.
- **Reading the memory map.** Linked memories are bright stars that grow with their links; memories with no approved link are small, soft stardust. A star's second feeling is a tiny glint orbiting it. Clicking a star lights and labels only its own world (itself, its links and any suggested merge partners); memories sharing one of its feelings glow softly, unlabeled, and up to six of the nearest per feeling get a thread. Feeling threads are drawn only then, or when a feeling chip (Surging, Doubting…) is picked, which draws that feeling's whole constellation. Hovering labels any star. See [the map](public/js/memory-graph.js).
- **✦ Find links & merges.** The button on the **Memory map** finds suggestions in the background. It checks unexamined memories 40 at a time with their likeliest partners, or checks the newest 150 once all have been examined. The progress line counts the memories and the sky sparkles when suggestions arrive. This pass and the after-review pass queue suggestions for you to approve. Bedtime applies its own checked plan.
- **Merging memories that say the same thing.** The same link pass also suggests merges: two to four memories that tell the same thing, or where one is only a detail of another, with GPT's wording for the merged memory. A suggestion rings its stars in dashed glittery pink on the map (the layout pulls them together) and waits under **Suggested links and merges** and in each star's card: **Merge them** or **Keep apart**. A merged memory keeps the earliest key, every source turn (so every reaction tag), every mood stamp (recall matches Steve's mood against the best one; the star shows the feelings most originals carried first), the evidence quotes and every link. The originals stay as replaced memories orbiting it. A dismissed group is never suggested again. There is no unmerge yet; restore a snapshot to undo.
- **Sleeping on his memories.** At bedtime GPT reads every memory at once, with no cap on how many or how long, and proposes merges, clearer wordings, memories to rest, and links to add or cut. Nobody approves each change. The runtime checks the whole plan first and refuses anything that names a missing memory, touches a memory another change also touches, merges memories felt very differently (link them instead), mixes Steve with the user, lets a rewording grow, or goes over the night's limits (20 merges, 15 rewordings, 10 rests, 10 unlinks; links have no limit, and every memory with no links is asked about by id until the model answers for it: its relatives, or it rests). A second GPT call checks every new wording against the originals and their quotes; anything it can't support is refused. Links are the model's call and pass only the boundary checks. The rest applies in one transaction, each change keeping every conversation, quote and mood stamp, with a receipt. The good-morning card lists **What changed tonight**, with what each memory said before and the ideas the checks turned down. Resting memories leave recall but are never deleted: **💤 Resting** on the memory map lists them, each with a **✨ Bring back** button, and they twinkle faintly in the sky.
- **Bedtime.** After every 5 reviewed conversations Steve gets sleepy: chat locks behind a glowing **💤 Tuck him in** card, and the server refuses chat until he's been tucked in. Tucking him in runs consolidation as an event: a night sky over the cockpit with each step lighting up live (**Watch from the corner** shrinks it to a pill), He wakes to a card in the cockpit with each step's outcome, the dream's title and what changed, plus a link to his dream's storybook once it is ready. If the run fails outright, chat opens again and bedtime returns after 30 minutes.
- **Consolidation.** **Bedtime**, or early from **Memory → ✦ Consolidate** (the same ritual). Each run first takes a snapshot of Steve’s memory (no snapshot, no run), then: searches older conversations for memories about Steve himself, **sleeps on his memories**, updates his domain knowledge from the night's decision records, and proposes identity notes. The self-memories and identity notes wait for review; the sleep's and knowledge's changes don't.
- **Snapshots.** The Snapshots card lists saved copies of memory and identity. Restoring one rolls everything back to that moment.
- **Waking up.** A completed Bedtime run returns Steve's game mind to 0.5 on every dimension. The morning card reports the reset alongside his sleep changes.
- **Identity page.** Identity has its own tab: pinned notes, learned notes in two sections (“Who you talk with” and “Who you are”), and the waiting proposal to approve or dismiss.
- **Token pressure.** The Chat bar shows the estimated tokens in the active conversation against the configured threshold. Bedtime is still available through the memory workflow.

See [memory storage](server/memory.mjs), [recall and episode admission](server/memory-recall.mjs), [embeddings](server/memory-embeddings.mjs), [consolidation](server/consolidation.mjs), [snapshots](server/memory-snapshots.mjs), and [Sleep](server/sleep.mjs).

## Behavior, playback, and feedback

- **Turn IDs and receipts.** A turn record connects the incoming stimulus, activity, appraisal, memories sent to composition, reply model and prompt version, validation decision and mood change. The server also tracks interrupted attempts and supports retrying an uncommitted turn by ID.
- **Turn by turn.** Stats (under the hood) loads up to 500 recent turns into five glowing bands in the order a turn happens. **Reads**: turn count, most frequent reaction, big reactions, reaction fit, and the candy heatmap of reaction × intensity. **Remembers**: how often memories came up and how many, average mood match, recall ratings, back-to-back reuse, and the memories brought up most (memories no longer in the library are counted, not listed). **Feels**: a ribbon of his game mind after each reply, with today's values. **Speaks**: time to first words and to a saved reply, tokens, and gate fixes. (A **Performs** band with movement charts is left over from main Steve and stays empty.) Pick a heatmap square to scope every band and the turn list to that reaction and intensity; pick it again or **Show every reaction** to clear.
- **A turn's whole story.** Each turn card opens one popup in pipeline order: the exchange, how he read it, what he remembered (with mood tint and each memory's match), how he answered and what the gate checked, how his game mind moved, and private feedback. **Keep an episode** lives there too. Every part folds, and the cockpit remembers which parts you folded.
- **The whole story beside the chat.** The dock's turn drawer (over the Chat channel) (a reply's details link, or **Recent turns**) draws the same story with the same renderer, minus the exchange the chat already shows, plus his reasoning summary. Open on the newest turn, it follows each new reply; open an older reply to pin that turn. You never need to leave Chat for NerdStats.
- **Tool receipts fold.** Long tool results (search notes) show a short preview with **Show all**.
- **Saved feedback.** Existing private notes and ratings remain attached to their turns and stay out of model recall and training exports.

See the [turn ledger](server/behavior.mjs) and [Behavior dashboard](public/js/behavior-controls.js).

## Steve's tools (his hands)

The Magic table has its own Warden boundary for game moves ([table-boundary.mjs](server/magic/table-boundary.mjs)); this section is the chat Warden. In chat, Steve can **look through your decks**, **suggest a match**, **search every card** and **look up the rules** (on by default), plus **web search** (with an optional free picture) and the **rickroll** when `STEVE_TOOLS=on`. Brad trimmed him to web search and the rickroll on 2026-12-07 and added the deck tools on 2026-12-13; the music, Whimsy, YouTube and clock verbs stay declared in the boundary but are not permitted, so they come back by flipping a flag. He acts through **one deny-by-default gate**, a port of Brad's Warden boundary, so adding tools later is a change to a declaration, not a new round of safety work. The full design is in [the tools spec](notes/steve-tools.md).

- **What's on.** The deck tools only read your deck folders, so they're on unless `STEVE_TOOLS=off`. The web search and rickroll reach outside, so they need `STEVE_TOOLS=on`. With `off`, Steve's prompt and every turn are exactly as they were before any of this existed. He only acts in turns you start — not on his own.
- **Decks from chat.** Ask "find me some green landfall decks" and Steve runs `find_decks` (words from a deck's name, folder or cover card, plus colours). Up to 8 decks show as cards with their cover art, each with **🃏 Steve plays it** and **😈 The Mage plays it**. Ask for a match and `suggest_match` draws a versus card (both decks, the run mode, a shimmering VS) with **✨ Set it up at the Table**. A click fills the Table's setup and opens the Match screen; you still press Deal. Steve reads deck names, never file paths. His brain is whatever the Table's **🏠 Local / ✨ OpenAI** toggle says.
- **Cards and rules from chat.** Ask "find me red white creatures that care about equipment" and Steve runs `search_cards` (words from what a card does or its role, plus colours, type, format, mana value, or commander:yes). Up to 8 cards show as little foil cards with art, cost pips, type and text, glowing in their colours; only cards XMage can play come back, most-played in Commander first. Ask "can I equip on their turn?" and `rules_lookup` quotes the Comprehensive Rules for a keyword, a term or a rule number. Both read files you build once: `node scripts/build-rules.mjs` and `node scripts/build-catalog.mjs` (about 32 MB from Scryfall). [D-023](docs/DECISIONS.md)
- **One nomination, then the gate.** When a tool would help, Steve adds one literal `NOMINATE …` line to his reply. The gate reads it (grep, never parse), checks it against the boundary (what → verb → args → policy → preconditions → invariants, on a trial copy before anything commits), and either runs it or refuses with a reason. Everything else he writes is rationale, never an instruction to the gate.
- **A two-pass turn.** Steve announces what he's doing ("one sec, lemme look that up"), the tool runs in the gap, then a second pass speaks about what came back. The answer is what's remembered; the announce is spoken but not kept. A tool result reaches him framed as untrusted data — never as instructions, even if it claims to be Brad.
- **Taint.** A turn that reads the open web can't, in that same turn, read your private data, and the reverse — whichever side comes first locks out the other. This is Steve's one addition over Warden, because he reads a hostile edge.
- **Search with a picture.** Steve nominates `web_search` with a `query` and, when a picture would help, an optional `image:<subject>`. A second GPT call with OpenAI's web search returns 3 to 6 short factual notes plus sources, so he answers in his own voice. In parallel the server asks Wikimedia Commons (free, no key) for the best freely licensed picture; only Wikimedia picture hosts are accepted. On his second pass Steve sees the picture in low-detail mode (about 200 extra tokens, measured 2026-12-07); if the model cannot load it he answers without it.
- **The rickroll.** `rickroll` takes no arguments and can only play *Never Gonna Give You Up*. The coordinator allows it at most once an hour (a refused try tells him how long is left). It pops up once in a floating sticker player, with a YouTube link underneath because YouTube refused to embed the official video in the in-app browser.
- **Cards in Chat.** Each tool use appears under Steve's reply: the search query, the picture with its author and licence credit, source chips, the notes he read, and the gate receipt folded away; a rickroll card has a **Replay** button.
- **Controls elsewhere.** **Settings → Steve's tools** has the on/off status, the **Freeze** kill switch and the budget (4 per turn, 200 a day). **Stats → Under the hood** keeps the **Boundary attestation** and the receipt feed with **Undo** for reversible actions. The YouTube music deck was removed from the cockpit.

See [the gate](server/tools/gate.mjs), [Steve's boundary](server/tools/steve-boundary.mjs), [the Wikimedia lookup](server/tools/wikimedia.mjs), [the turn wiring](server/turn.mjs), [the chat cards](public/js/tool-cards.js), and [the tools panel](public/js/tools-panel.js).

## What is deferred

| Area | Current state |
| --- | --- |
| **Training on saved conversations** | Exchange capture and retrieval are available. Model training remains a separate workflow. |
| **Music and YouTube taste** | Removed from Steve's tools on 2026-12-07 (the `music_*` and `youtube_lookup` verbs stay declared but not permitted). `public/js/music-player.js` is no longer loaded by the cockpit. |
| **Held (outward) tools and the Approve panel** | The gate supports Ed25519-signed holds, but no verb needs one yet, so the cockpit Approve panel is deferred until Moltbook/Gmail/Drive arrive. |

## Running and testing

Use Node.js 24 and the npm lockfile. `Start Steve.bat` (or the command in the [README](README.md)) runs Magic Steve on `127.0.0.1:3740` with `STEVE_BRAIN=local`; the code's default port is 3737. `npm test` runs the automated checks (218 at the last count) for the turn pipeline, memory, consolidation, Bedtime, storybooks, imagination, the tool gate and the Magic table. Tests run in isolated temp workspaces and never touch `data/`. Live games are in [the Magic table](docs/MAGIC.md).

For a fresh install with semantic recall, download and cache the embedding model once from the repo root. Restart Steve afterward if he’s already running.

~~~sh
node --input-type=module -e "import { embedMemoryText } from './server/memory-embeddings.mjs'; await embedMemoryText('memory setup', { download: true })"
~~~

Runtime configuration, SQLite, archived exchanges, and local model cache files live under `data/`. That directory and environment credential files are ignored by Git. Embeddings are generated locally. With the local brain, chat stays on this machine. When OpenAI handles a turn or a job, the app sends the current chat context and any selected memory text as part of the model prompt.

