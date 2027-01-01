# Decisions

Append a new entry when a consequential choice changes. Keep the original decision and mark it superseded. Record the source of an inherited choice and leave its date or rationale unknown when there is no evidence for it.

This is the Magic Steve fork. D-001 to D-014 were made for main Steve and came with the fork. Those about the body, stage, voice, gestures and shows on stage (such as D-008 and D-013) describe code this fork removed (ROADMAP M-01); the six-emotion parts are superseded here by [D-015](#d-015-magic-steves-mood-is-a-three-dimension-game-mind-2026-12-12-status-accepted).

## D-001 Reuse chat delivery for Dream Theater (2026-12-05, status: accepted, inherited)

**Context.** A show needs its voice, gestures, and facial delivery to line up with audible sentences. The [original Dream Theater spec](../notes/dream-theater.md) records the shared performance path.

**Decision.** Feed pre-recorded scenes into the live chat voice and cue delivery path. Keep the sentence anchors and shared cue limit in [Architecture](ARCHITECTURE.md).

**Consequence.** Changes to voice or cue events may affect both chat and Dream Theater.

## D-002 Keep tool authority in the gate (2026-12-05, status: accepted, inherited)

**Context.** Steve's tools need to evaluate model nominations and perform an authorized read without giving the model a write path. The [tool spec](../notes/steve-tools.md) and [tool handoff](../notes/handoff-2026-12-05-tools.md) record the design.

**Decision.** Use the synchronous Warden gate for authorization and tool state writes. The coordinator performs network I/O after authorization. Steve's memory, identity, and dreams sit outside the tool boundary.

**Consequence.** A new verb must fit the boundary, and a new external read must preserve the gate's synchronous write contract. [Current contracts](ARCHITECTURE.md#contracts-to-preserve)

## D-003 Use Manifold's base documentation scheme (2026-12-05, status: accepted)

**Context.** The maintainer asked to adopt Manifold's schema selectively and prioritize verified facts. Steve already has dated handoffs and subsystem specs with useful provenance.

**Decision.** Use one agent entry point, a rewritten current handoff, numbered decisions, stable roadmap IDs, a documentation map with update triggers, and a local checker. Preserve the original notes and link to them where they support a claim.

**Consequence.** Current architecture can change as the code changes. Earlier notes retain the date and context of their claims. The [documentation map](README.md) defines the files maintained in this fork.

## D-004 Expand persistent affect to 6 independent emotive parameters (2026-12-06, status: accepted)

**Context.** The 3-axis model (`valence`, `arousal`, `irritation`) collapsed distinct reactions (`curious`, `confused`, `nervous`) onto `arousal` and could not represent mixed emotions cleanly.

**Decision.** Replace the 3 axes with 6 independent `[0, 1]` parameters (`joy`, `sadness`, `anger`, `anxiety`, `excitement`, `curiosity`) across `server/affect.mjs`, `reactions.mjs`, `appraisal.mjs`, `turn.mjs`, `ltm_facts.affect_json` (capturing source-turn `affect_events`), bounded mood-congruent recall ranking, 6-emotion UI meters/sliders, idle/facial/pupil motion, and read-only Whimsy modulation.

**Consequence.** Reaction families map cleanly without overriding semantic recall; legacy `ltm_facts` rows without `affect_json` receive `0` emotional bonus.

## D-005 Consolidate live stage, Whimsy, and Move library onto Stage tab (2026-12-06, status: accepted)

**Context.** Stage appearance settings lived in **Settings**, Whimsy bed music lived in Chat’s sidebar, and the Move library split into a side preview card.

**Decision.** Rename **Reactions** to **Stage** (preserving `data-view="reactions"`), move stage controls and Whimsy bed music there, fold Move library controls into an inline **Selected Move Dock**, and trigger the `/stage` Mood demo dialog from the **Stage** header.

**Consequence.** Live show controls sit in one place while keeping Chat focused on conversation and the YouTube Music Deck.

## D-006 Mood tints all recall instead of running separate feeling searches (2026-12-08, status: accepted)

**Context.** Recall ran a topic search plus two searches that matched the appraisal's reaction labels, so feeling was a separate lane of up to 8 memories that needed no topic at all, and Steve's own 6-emotion mood only nudged ties. Brad wanted his emotional state to shape the whole recall.

**Decision.** One search in `server/memory-recall.mjs`: only memories with a topic match are candidates; their topic score is multiplied by how closely the memory's lean from resting matches Steve's lean now, scaled by how far he is from resting (up to ×2 when strongly moved, ×1 at rest), with a small bonus for memories saved in a big feeling. Up to 8 by score plus 2 by approved links. The search text adds the end of Steve's last reply; the appraisal's situation joins its search phrases for scoring, but only a word from the message or the search phrases (or a close meaning) can make a memory a candidate, and filler words never count (2026-12-09, from the recall probe: single coincidental words filled every slot). Each recalled memory tells the model how Steve felt then.

**Consequence.** Mood can no longer bring up an unrelated memory, and the appraisal's reactions drive only the stage reaction and affect. Dreams' callback search gets the tint automatically from the dreamed turns' mood. Older turn traces keep their feeling buckets in the cockpit. `MOOD_TILT` and `STRONG_MOOD` are the tuning knobs.

## D-007 One reaction family per emotion (2026-12-08, status: accepted)

**Context.** Reactions had ten families (eight offered to the appraiser) while affect had six emotions, so the NerdStats heatmap, chips and memory colours used eight colours and names that matched nothing else in the cockpit, and Anger and Excitement could never be the moment's reaction.

**Decision.** Six families named after the emotions (`joy`, `excitement`, `curiosity`, `anger`, `anxiety`, `sadness`), all offered to the appraiser. Each old family's sub-reactions and cues moved into its emotion (happy + amused → joy, excited + surprised → excitement, curious + confused → curiosity, annoyed + angry → anger, nervous → anxiety, sad → sadness), one cue file per family. Colours and glyphs come from the emotion colours in `public/js/feelings.js`. Saved data is not rewritten: `LEGACY_REACTION_FAMILIES` and `parseWithCurrentReactions` in `server/reactions.mjs`, and `feelingOf` in `public/js/feelings.js`, read old names as the new family.

**Consequence.** One vocabulary and palette from the radar to the heatmap. Joy and Curiosity carry 18 cues, the rest 9, until Brad re-records and re-balances them. Voice delivery, speaking motion, dream-scene entrances and Whimsy genres are keyed by the six families; Joy speaks with the old Happy delivery, so the Amused "trying not to laugh" style is gone. Pose ids (happy, excited, annoyed…) are a separate system and are unchanged.

## D-008 Generous performance budgets, feeling moves live, holds on most moves (2026-12-08, status: accepted)

**Context.** Live, Steve chose from 16 of the 70 moves, at most 9 per reply (about three sentences of 2–3 moves), and only glances, head turns and brow raises could hold (2.2 s). Longer replies went still apart from the automatic speaking sway. Brad found the moves expressive enough and asked for very generous budgets rather than re-recording.

**Decision.** Up to 60 moves over 40 sentences per reply or dream scene, starts up to 20 s into a sentence, and 4,096 reply tokens (4,800 thinking) so a long reply plus its moves fit. Each turn's menu adds the moves of his primary and secondary reaction families. Any move that settles into one peak can hold up to 6 s; the hold freezes every track at that peak.

**Consequence.** The reaction now changes what Steve does onstage, not just affect and voice. The stage can get busy; the prompt wording ("2–4 moves on every sentence") is the knob, and the caps rarely bind. Prompt layout version 22.

## D-009 Steve names the conversation, and the name seeds the bed music (2026-12-08, status: accepted)

**Context.** The same bed tune played every session, and saved conversations were hard to tell apart in **Memory**.

**Decision.** Steve's reply may carry a `"title"`: 2 to 6 words naming the conversation, or a rename when the talk has clearly moved on. The prompt tells him the current name (or that there is none). A title needs a letter and is cut to 60 characters; the same name in other case is not a rename. The latest name is stored on the turn (`stm_turns.conversation_title`) and kept in the saved exchange. A rename sets the Whimsy bed phrase (`score_conversation`) and picks a random style, never the one playing, from the group of the turn's reaction (`WHIMSY_GENRES_BY_FEELING` in `server/tools/steve-boundary.mjs`: 22 styles in six groups; without an appraisal, his strongest lifted mood; resting, any group). Volume and playing state stay the operator's. **Score from conversation name** off leaves the music alone; the stage crossfades between bed pieces.

**Consequence.** Each conversation gets its own tune, in a style that fits how he felt, and a readable name. A style the operator picks by hand lasts until his next rename. Clearing the chat starts unnamed. Prompt layout version 23.

## D-010 Merge memories that say the same thing, keeping every tag and mood (2026-12-08, status: accepted)

**Context.** Seeding and, later, weeks of chat produce memories that say the same thing in different words. Brad wanted like memories combined through the existing link suggestions, keeping the emotion tags as they are.

**Decision.** The link finder's one GPT call also returns `merges` (2 to 4 memory ids with the same subject, a merged wording, a reason), stored in `memory_merges` and reviewed by the operator. Approving one calls `mergeMemories` in `server/memory.mjs`: admitFact writes the merged memory under the earliest key with the union of source turns, the originals become superseded by it (so links follow), evidence moves to it, and every distinct mood stamp is kept (`affect_json` the strongest, `moods_json` the rest). Recall's mood match uses the best stamp; the map shows the union of reaction tags and stamp feelings.

**Consequence.** One memory per idea instead of near-duplicates, with nothing lost. Merging pulls against one-idea-per-entry precision, so it is a review decision, not automatic. Unmerge is not built; a snapshot is the undo.

## D-011 Recall weighs word placement, how the message moves him, and repetition as factors (2026-12-09, status: accepted)

**Context.** Recall counted shared words the same wherever they sat in a memory, ignored the search phrases saved with each memory, used only Steve's mood before the message (the appraisal already knows how the message is moving him, but affect changes after the reply), and subtracted a flat repetition penalty that would quietly weaken as scores grew. Brad workshopped the model with ChatGPT and greenlit it, asking for per-factor breakdowns in NerdStats, tunable numbers, the existing relevance gate, and the relevance-only ranking next to the final one.

**Decision.** `score = relevance × min(2, mood × feeling) × salience × (1 − repetition)` in `server/memory-recall.mjs`. Relevance adds label 3 + fact 2 + saved search phrases 1 per query word (the imagination sampler's scoring, Brad's call), plus meaning. Feeling comes from the appraisal's predicted push (`feelingDelta`), never applied to affect. Mood and feeling together are capped so feelings shade the topic. Repetition is a share, not a subtraction, and uses what recall injected (what Steve actually said is not detected). The gate is unchanged: a word from the message or search phrases in the label or fact, or meaning ≥ 0.42. All numbers live in `RECALL_TUNING`; probe runs override them with `--tuning`.

**Consequence.** Each recalled memory carries its breakdown and relevance-only rank, and each recall event lists what the modifiers displaced, shown in NerdStats and the turn drawer. Older turns show their older numbers. A memory with no shared word and low meaning (Taylor for "missing my kid") still cannot be recalled: that is the gate, not the weighting.

## D-012 Consolidation waits for bedtime instead of running on its own (2026-12-09, status: accepted)

**Context.** Consolidation started by itself in the background once 5 reviewed conversations piled up, so nobody saw Steve sleep or dream, and chat carried on while his memory was being reworked. Brad wanted it to still be required, but visible: an event with fanfare.

**Decision.** At 5 reviewed conversations Steve is **due for bed** (`isBedtimeDue` in `server/consolidation.mjs`); nothing starts. `/api/chat` answers 423 while he's due or asleep, and the cockpit and stage chat lock. `POST /api/bedtime` (and Memory's Consolidate) starts the same snapshot-first run; each step is announced (`onRunStep`) and reaches the cockpit and stage through `brain.bedtime`. A run that fails outright unlocks chat for 30 minutes before bedtime returns, so nobody is stuck.

**Consequence.** Bedtime is a show: night sky and live steps in the cockpit (`public/js/bedtime.js`), night, sleep, lullaby and morning on the stage (`public/js/stage-bedtime.js`, `setSleeping` in the runtime, `lullabyFor` in Whimsy). Without a GPT connection he is never due, since the run couldn't go. The trigger is recorded as `bedtime` or `manual`.

## D-013 Dream shows turn the stage into the dream, and GPT casts who appears when (2026-12-09, status: accepted)

**Context.** Shows played as a framed slideshow in the bottom third while Steve stood in his usual set. Brad wanted the stage itself to become a window into his imagination, with characters and things materializing beside him as he names them. Steve's narration rarely uses world names ("this auditor guy", "a giant finance sword"), so name matching alone found nothing in a real show.

**Decision.** `public/js/dream-window.js` replaces `dream-frame.js`: the scene picture fills the stage behind him (3D set and props hidden), and painted anchors appear in thought bubbles on his sentences, characters on one side, things on the other, places as the backdrop. Which pieces each sentence brings up comes from `castShow`, one GPT chat call per show (no pictures), saved as `cast` on each scene; until it exists, names and the dream's own pieces' telling words decide.

**Consequence.** The slideshow frame is gone with no toggle. A piece without a painted anchor never appears, so a show is only as populated as its anchors. Older shows are cast once, in the background, on their first play.

## D-014 Steve's sleep reorganizes his memory itself, checked by the runtime (2026-12-09, status: accepted)

**Correction pass (2026-12-10).** Bedtime can supersede an active fact when a recent saved turn, a pending correction's turn, or the fact's original turn directly supports the correction. The citation must match the source turn verbatim and come from the person the fact describes. The wording check considers the cited turn and original sources. The runtime rechecks the target before writing, respects dismissed corrections, and leaves the original fact and its evidence in history. The receipt carries the new wording and source quote. Pending corrections can go to Bedtime without holding up the reviewed-conversation count.

**Context.** His memory grew to 412 near-duplicate-heavy memories (32 starting "Steve likes…"). The link finder only ever saw slices picked by similarity scores, capped merges at 6 a pass, and every link and merge waited for Brad's review. Brad: "rather than build one that does it, we need to let the model do it." His conditions: merge duplicate knowledge, not distinct experiences; retiring is not forgetting; validate the whole plan at the execution boundary, transactionally, with receipts; the snapshot is for recovery, not enforcement; no caps on what the model reads.

**Decision.** Bedtime's catch-up link pass is replaced by `sleepOnMemories` (`server/memory-sleep.mjs`): one GPT call with his whole memory returns merges, rewordings, retirements, links and unlinks. These apply without review once `checkSleepPlan`, the wording check and the apply-time invariants pass. A merge across moods less than 35% alike is refused; a rewording may not grow; a memory two changes reach is left alone by both. Retired memories get their own status, out of recall, and can be brought back.

**Consequence.** Memory tidies itself every bedtime with an audit trail (`memory_sleep_changes`, the morning card) instead of review queues. Review-time links and merge suggestions are unchanged for now. A bad night is undone from the bedtime snapshot. Test nights on a copy of his real memory (2026-12-09) merged 4 → 2, finished two memories cut off at 400 characters by the archive reader at their last full thought, and added 8–15 links; nothing was refused wrongly.

**Amendment (2026-12-09, Brad).** A night on his real memory left 226 of 410 memories unlinked. Asked why, in the same conversation, the model said it held back on 175 real relatives because of the 20-link cap and the "small, sure night" wording; thinking turned on made it hold back more (4 links). Links now have no limit, and the prompt sends each memory's link count and asks for every memory with none to be connected to its real relatives. A copy's night then went from 226 to 10 unlinked memories (184 links; 12 refused for naming a replaced memory's id by mistake). A judge found 175 of the 184 reasons fit both memories and 9 stretched, A link-reason judge was added for that, then removed the same day at Brad's call: it was the same model grading itself (two runs of it disagreed on 4 of 9 links), it went beyond his rules (a link changes no memory's text), and the model's own judgment of what belongs together is the point. Links pass only the boundary checks. How many links one night proposes varies run to run (202 vs 120 with the same prompt), and a second night proposed only 10 while the model still named 53 relatives it left out. So every memory still without a usable link after the plan is now asked about by id until the model answers for each: its relatives, or it rests (no limit on rests). On his real memory that took unlinked memories from 216 to 0.

## D-015 Magic Steve's mood is a three-dimension game mind (2026-12-12, status: accepted)

**Context.** The fork plays Magic, not chat. The six emotions (joy, sadness, anger, anxiety, excitement, curiosity) and their reactions described a conversation, so a postgame could only say Steve was happy or sad about a game.

**Decision.** Brad (2026-12-12): replace the six emotions everywhere in the fork with three dimensions, each `[0, 1]` resting at 0.5: posture (careful→aggressive), momentum (losing ground→on a roll) and confidence (doubtful→sure). The appraisal's six reaction families are two per dimension: pressing/bracing, surging/slipping, assured/doubting. The decay, clamp, recall tint, mood stamps and Bedtime reset work as before on the new keys. Moods are described by the ends they lean to, in words. Brad's words: "we don't need to keep half a runtime."

**Consequence.** Mood, nerd stats, recall and memory stamps speak Magic. Saved six-emotion moods no longer count as moods (no backfill). Baseline and Planning in-game prompts stay mood-free; the game mind moves only at the postgame until the Affect rung (M-09). `tools/read-archive.mjs`, a chat-era tool, still has its own six-emotion copy.

**Amendment (2026-12-13, Brad).** The game mind is per game: "those are per game feelings." It resets to rest at the start of every game, and each finished game turn is appraised (XMage's account of the turn, one small call) and moves it, beside the game and recorded in `mind.jsonl`. Table talk and the postgame move it too; the next game starts fresh, so feelings no longer carry from game to game. Decisions still never see it until the Affect rung.

**Amendment (2026-12-12, Brad).** Mood now comes from the appraisal alone (`moodFromAppraisal`); the reply's `affect_shift` was removed. Before, Gemma's own shift counted 70% and the reaction 30%. Over 10 games every reaction matched the result (8 losses read as slipping, 2 wins as surging), yet half the losses pushed momentum up, and momentum ended at 0.79 after 8 losses in 10.

## D-016 Coaching is a run mode, kept apart from the benchmark, and Brad's teaching stays his in memory (2026-12-13, status: accepted)

**Context.** Brad, 2026-12-13: "we're letting him play, and we have the mechanisms for him to learn. i need to be able to teach, and i need to be able to tune the system." His notes (after his earlier bob build) asked for a runtime with REST controls, a Table in the cockpit, chat through the governed pipeline, and decision-level coaching, with one rule: "The application provides the environment, observations, controls, and records. Steve provides the decisions."

**Decision.** The game loop runs inside the web server ([runtime.mjs](../server/magic/runtime.mjs)); batch scripts are its clients. Every game carries a run mode, separate from its rung: benchmark (unassisted), autonomous (chat, no effect on decisions) or coaching (pause, step, review each move, reconsider with a note, Brad's own pick through his own Warden principal). The summary pools run modes apart. Chat runs through the governed turn and never acts or edits the ledger; in coaching games Brad's words reach later decisions, recorded on each row. In memory, Brad's preserved distinction: an **instruction** ("Brad advised me to reserve removal for evasive creatures") quotes Brad; an **experience** ("reserving removal let me eliminate a threatening flier") and a **reflection** ("I should evaluate future threats before spending removal") quote Steve.

**Consequence.** Benchmark numbers stay comparable: Baseline's primer and decision text are unchanged and checked by test. A coached game is a different experiment, never mixed into the ablation. A Memory rung that recalls instructions will be recalling Brad's teaching under his name, not as Steve's own idea.

## D-017 Baseline is dropped; Planning is the first rung (2026-12-13, status: accepted)

**Context.** Coaching a Baseline game, Brad reconsidered Steve's Boros Charm; Steve agreed to cast it "for direct damage", then chose double strike at the mode step, because each decision was asked with no memory of the last. Brad: "i don't think that baseline should even be an option ... we'll have zero reason to do shit with baseline."

**Decision.** Baseline is removed from the code, the Table and the batch scripts' defaults (`MODES` starts at `planning`). The decision primer (`prompts/primer.md`, the old `baseline.md`, unchanged) stays the base of every rung's prompt. In table version 2, a spell's later steps carry why he started it, and in coaching a reconsider note reaches later decisions like chat.

**Consequence.** Planning is the floor every later rung is measured against. The Baseline games (environment 1) stay on disk and in the summary as a record, but nothing new can run on it. Comparisons with them cross an environment version, so they're context, not a controlled measurement.

## D-018 Steve's lessons carry their source; his own reads stay beliefs (2026-12-13, status: accepted)

**Context.** Every memory the Memory rung could recall was Steve's own postgame read, admitted as a plain fact, from games he misread (he couldn't tell whose spells and creatures were whose). The top recall at a Boros Charm mode choice pushed him toward the double-strike habit Brad was coaching out. Brad shared the training loop of his shitpost-malone project and drew the line: "I wouldn't universally prohibit Steve from learning from his own experiences. I'd prohibit him from treating his own interpretations as independently verified evidence."

**Decision.** Four sources: the game record (what happened), Steve's reflection (what he believes), Brad's coaching (what Brad taught), and later play (whether following it worked). Recall labels every lesson by its source. Reflections are checked against their game's record. After each game, lessons shown at his decisions are judged followed or not beside the result. Talking a decision through compresses into lessons whose evidence the code checks (coaching cites Brad, a reflection cites Steve, the record is quoted word for word) and admits them straight in after a snapshot, as Brad chose.

**Consequence.** No memory row is rewritten: standing lives in `data/magic/lessons.jsonl`. Recall doesn't yet weigh a lesson's track record or a contradicted read; that is a tuning knob for later, once real games give it numbers.

## D-019 No game mind during a game; the Affect and Full rungs are cut (2026-12-13, status: accepted)

**Context.** Since D-015's amendment, every finished game turn got its own appraisal: about one model call and 770 tokens per turn on the same local Gemma that plays, writing `mind.jsonl` and moving posture, momentum and confidence. His decisions never saw it; reading it into them was the Affect rung, never built. Across the games on disk it read 21 turns, 14 of them "assured". Brad: "i suspect they don't do shit, and we can just cut them."

**Decision.** Cut the per-turn reading, the reset at a game's start, `mind.jsonl`, the Table's mind card, and the Affect and Full rungs. Keep the token and call counters ("those are good"). Chat keeps its moods: talk at the table and the postgame are still chat turns.

**Consequence.** Gemma only plays during a game. Memories filed from a game carry whatever mood the postgame leaves, as chat memories do. Old games keep their `mind.jsonl`.

## D-020 The decision record is the evidence; memories index it (2026-12-13, status: accepted)

**Context.** Extraction never saw Brad's scores, and knowledge sleep read memories plus every score as loose lines. A wrong memory was all the night ever saw of a decision. Brad: "Unify the evidence, not the interpretation… Let memories serve as the index, but allow consolidation to inspect the underlying decision record… scoring a decision after extraction should enrich its existing evidence rather than create a duplicate memory."

**Decision.** Filed games number every decision and carry Brad's ratings as coaching. A memory resolves to its decisions through its cited turns. Knowledge sleep reads each decision record beside the memories and ratings that point at it. A rating made after extraction re-presents the record under a new ref; it never makes a memory. Recall labels memories with their move's rating.

**Consequence.** Sleep evidence grows by one record per indexed decision (capped at 1400 characters each). Memories from games filed earlier index nothing until they are re-extracted, which is fine while memories are disposable. ([MAGIC.md](MAGIC.md))

## D-021 Starters, dreams and imagination are cut; Magic Steve becomes a Magic client (2026-12-13, status: accepted)

**Context.** The fork plays Magic. The starter decks, the Daydream deck, dreams, Dream Theater and the imagination world were chat-era content pipelines, kept only because tests leaned on them (M-04). Brad: "we can cut the chat feature and just make it that. we can cut the starters, dreams, and imagination. i can add content pipelines later."

**Decision.** Remove the starter and premise decks with their content, the Card Round deck, daydreams, the dream step's dead code, Dream Theater, imagination, their routes, panels and tests, and the Stream Deck "draw" command. Old sessions that still point at a starter keep working (`isStarterActivity` knows the retired ids). The database tables stay, so Steve's data is untouched. Bedtime's night is self, sleep, knowledge, identity.

**Consequence.** The cockpit is free to become a Magic client: chat in a side column beside the Table, Memory, Knowledge and Stats. The session sleep's "dream" summary (its log of a consolidation batch) stays. ([FEATURES.md](../FEATURES.md))

## D-022 The deck tools are on by default; the outward tools stay opt-in (2026-12-13, status: accepted)

**Context.** Tools were all off unless `STEVE_TOOLS` was on, because web search reads a hostile edge and the rickroll acts on Brad's screen. Brad wants Steve to help pick decks and set up matches from chat ("make it ai native"), and his launcher never sets `STEVE_TOOLS`.

**Decision.** `find_decks` and `suggest_match` are on unless `STEVE_TOOLS` is off. They only read the deck folders, and a suggestion is a card that fills the Table's setup when Brad clicks it; Brad still deals. `web_search` and `rickroll` keep the old rule: off unless `STEVE_TOOLS` is on (`liveSpec`). Every nomination still goes through the gate. The chat's brain follows the Table's Local/OpenAI toggle; background jobs keep their own. (2026-12-20: Brad asked for chat to be pinnable apart from the Table; **Follow table** keeps this behavior and stays the default. See [architecture](ARCHITECTURE.md).)

**Consequence.** Steve's chat prompt now carries a short tools section and a `tool` key by default. `STEVE_TOOLS=off` restores the tool-free prompt exactly. ([FEATURES.md](../FEATURES.md#steves-tools-his-hands), [ARCHITECTURE.md](ARCHITECTURE.md))

## D-023 The rules and the card catalog are local JSON; the RULES block is an agent switch (2026-12-13, status: accepted)

**Context.** Brad wants a deck builder (Commander first, 60-card decks to prove it out) where Steve can find cards and quote the rules, and he wants the rules as JSON with exact keyword lookups rather than a semantic database. He looked at Karn and decided not to reuse its code or add an MCP dependency. He also wants deck development kept apart from agent development, so changes to a deck and changes to how Steve plays can be judged on their own.

**Decision.** `scripts/build-rules.mjs` parses Wizards' Comprehensive Rules text into `data/rules/rules.json` (rules with parent and children, the glossary, a keyword index for 701.x and 702.x). `scripts/build-catalog.mjs` slims Scryfall's Oracle Cards file into `data/cards/catalog.json`, adding whether XMage can play each card (names from `Mage.Sets`), whether it can be a commander, and Scryfall Tagger's function tags. Both live in `data/` and stay out of Git. The chat gets `search_cards` and `rules_lookup`, which read those files and are on with the deck tools. The Table's hover reads the catalog before Scryfall. The **📜 Rules on the table** switch in Setup adds a RULES block to each decision (each keyword's definition, plus Target and Any Target when they apply); it is off by default, recorded as `meta.rules`, and pooled apart by `conditionKey` and Stats.

**Consequence.** With the switch off and the files unbuilt, the Table prompt is unchanged. Undo is reverting the commit and deleting `data/rules` and `data/cards`. ([MAGIC.md](MAGIC.md#how-a-decision-works), [FEATURES.md](../FEATURES.md#steves-tools-his-hands))

## D-024 Workshop decks keep their own history (2026-12-13, status: accepted)

**Context.** Brad wants Steve to edit a draft while they brew together and to pick up the same conversation when the deck is reopened. Players share Magic rules and learned domain principles, while each deck carries its own brewing and play experience.

**Decision.** The Workshop writes draft changes with generation checks and saves immutable versions with source-linked playbooks. Workshop game records bind a deck ID and version to the playbook and shared knowledge revisions captured at Deal. A postgame note stays with its game as Steve’s interpretation. Shared consolidation excludes Workshop game ratings and Workshop transcripts.

**Consequence.** A later brew can build on earlier conversations and evidence without altering the context of a game already dealt. The shared library still learns through existing consolidation outside Workshop. Promotion from Workshop deck evidence into the shared library awaits its own evidence and review path. See [Workshop](MAGIC.md#workshop).

**Update (2026-12-14).** Saved lists and Brew transcripts remain durable. Deck-scoped extraction and memory revisions supersede playbook generation and gameplay injection. At Deal, Commander Setup pins the selected deck's latest memory revision. Workshop manages memory training and rollback. See the [current Workshop flow](MAGIC.md#workshop).

**Update (2026-12-15).** The promotion path exists: reviewed Commander practice games teach the shared library with their deck and situation on the evidence, and Brew conversations and benchmark games stay out ([D-028](#d-028-domain-knowledge-is-global-situated-and-learns-from-commander-practice-games-2026-12-15-status-accepted)).

## D-025 Brew extracts Steve's deck beliefs, kept as untested until play (2026-12-14, status: accepted)

**Context.** Brad seeds a deck's memory with the Brew starter interview. Brew conversations used the chat extractor, which looks for facts about the user and about Steve, so a nine-answer interview yielded four facts about Brad and nothing about the deck. Strict checking also threw away a whole extraction when one suggestion pointed at a memory the new deck did not have. Brad's rule stands: Steve's reads are beliefs, never verified facts.

**Decision.** A Workshop conversation (deck id `workshop:…`) gets its own prompt in `memory-extraction.mjs`: beliefs about piloting the deck (up to 16 until 2026-12-15, when Brad removed the limit because runs kept stopping at exactly 16) in the categories `synergy`, `mulligan`, `game_plan`, `tactics` and `threats`, quoted from Steve's turns, plus `instruction` for Brad's own coaching, quoted from Brad. Facts about Brad are skipped. Checking is lenient, like games. A quote copied without Steve's markdown is found again and stored as the turn really reads (`findMarkdownQuote`). Each suggestion carries the deck cards it names, found by the same matcher that draws card chips in the chat (`public/js/card-mentions.js`), and approval copies them onto the memory. These categories are the lesson source `brew` (`lessons.mjs`): Steve reads one as "While brewing this deck you worked out: … (untested in play)" until a game has followed it, after which its track record replaces the label.

**Consequence.** Replays of the interview on a database copy gave 15 to 16 deck beliefs a run with 0 to 1 dropped, against 4 facts about Brad before. Ordinary chat and game extraction are unchanged. Undo is reverting the commit; suggestions already staged keep their extra column. ([FEATURES.md](../FEATURES.md))

## D-026 Steve learns from each reviewed game; evidence is consumed atomically and disagreement is kept (2026-12-14, status: accepted)

**Context.** Bedtime never runs in this fork (`isBedtimeDue` returns false), so its knowledge step never did, and games never became domain knowledge. Brad wanted only the learning part, run after review, with two rules: evidence is consumed only when the knowledge update commits, so a failed inference never uses it up; and a game that disagrees with a principle keeps that tension instead of replacing the understanding with the latest experience.

**Decision.** Once a game's conversation has nothing left to review, `learnFromReviewedGames` (`server/consolidation.mjs`) gathers every reviewed game's evidence not yet learned from (Workshop conversations and games stay out, D-024), up to 40 items a call, oldest first, and runs the knowledge update on the jobs' brain; then the link pass runs. `proposeKnowledgeOps` makes the model call and throws on an unreadable or cut-off reply; `consolidateDomainKnowledge` applies every change and marks the evidence processed in one transaction (`runInTx` becomes a savepoint inside it), and a reply whose changes all fail rolls back. A clean empty reply consumes its evidence. `refine` may rewrite a supported or contested principle only when it cites Brad's coaching; otherwise disagreement comes in as `contest` or `add_exception`, `reinforce` tags its evidence supporting and never lifts a contested node, and Steve's knowledge block shows "Evidence: N for, M against. Against: …" for a principle with contradicting evidence.

**Consequence.** Knowledge grows game by game without bedtime, and a failed pass is retried by the next one. Changes still apply without review; every node keeps its revisions and **↺ Revert here**. The first pass on a copy of Steve's database (Gemma) learned from 40 of 89 waiting items in 11 s: 4 changes, none rejected. The rest of bedtime stays off. Undo is reverting the commit.

## D-027 Commander state advances with observations (2026-12-14, status: accepted)

**Context.** A decision request creates an opportunity to act. The world can change while the pilot is waiting. A move can stay legal after its reasoning becomes stale.

**Decision.** XMage owns environmental facts and legal actions. The bridge supplies seat-visible observations. The runtime projects committed revisions and computes deterministic consequences. Steve owns interpretation, intent, and judgment. The ledger links observations, derived state, and decisions. Memory provides accumulated experience for later retrieval.

**Invariants.** Apply observations in order, deduplicate repeated updates, isolate each seat's information, bind decisions to committed state where the observation can be correlated, and preserve uncertainty in causal references. Check legality and situational freshness independently. A changed premise can warrant reconsideration without treating the old proposal as illegal. Snapshot-based environment 9 meets this through serialized sampling and explicit uncertainty. An isolated XMage game verified an opponent-driven update before priority returned. The lossless observation feed remains open. [Architecture](ARCHITECTURE.md#commander-observations-and-decisions)

## D-028 Domain knowledge is global, situated, and learns from Commander practice games (2026-12-15, status: accepted)

**Context.** Brad asked to make domain knowledge global so it can later tie in with Steve's memory and a tutor, and to keep it "contextual as well using the system we already designed". Knowledge recall guessed topics from words in XMage's prompt, searched every game as aggro, and never saw the decision type, his strategy or the board. Commander games never fed the library (D-024). Brad's review added three requirements: generalization keeps deck memory, domain knowledge and the rules apart; memory and knowledge must not inject the same advice twice; knowledge stays frozen during benchmarks.

**Decision.** Knowledge recall takes the same situated context as memory recall (`knowledge-context.mjs`, `knowledge-recall.mjs`). A decision-type gate keeps out topics that don't fit (opening-hand principles only at a mulligan; only mulligan topics at a mulligan). Seven factors, each 0–1 and weighted from the recall config's `knowledgeWeights`, score the rest: shared words, decision fit, his objectives, conditions (the principle's "Applies when" and the situations it was learned in, checked against tags read off the board), the archetype his active strategy describes, standing, and evidence for and against. A principle nothing in the moment speaks to is kept out and recorded. Reviewed Commander games teach the shared library through the deck memories drawn from them, the decision records those memories index and Brad's ratings, each stamped with its deck and each decision with the situation it was made in ([consolidation.mjs](../server/consolidation.mjs) `gatherKnowledgeEvidence`). Transcripts are not read again: they were processed when the memories were made (Brad, 2026-12-15), and his coaching in them arrives as instruction memories. Brew conversations and the memories drawn from them stay deck memory, and benchmark games never teach. The admission prompt keeps the three layers apart and writes conditions from the situations. A principle whose deck-stamped evidence comes from one deck, with no coaching or rating from Brad, stays a hypothesis whatever the model proposes (`holdOneDeckLessons`). A principle's supporting `memory:<id>` evidence makes that memory its example: when both are recalled for one prompt, the memory is shown under the principle ("Your example with this deck: [m96] …") instead of in RECALLED LESSONS, and still counts as shown for citations. A batch already pins one knowledge snapshot for all its games; that is now tested. Commander environment 14, then 15 after the first live game corrected two phrase patterns (the archetype now comes from his strategy first).

**Consequence.** Knowledge learns from play across decks, and a principle's evidence shows which decks it held for: that is how transfer becomes visible (the Knowledge page's transfer strip). The first review after this lands will also learn from the reviewed memories still waiting, 40 pieces of evidence a pass. Tags are coarse thresholds for Commander at 40 life, and the archetype is read from his strategy because Workshop decks store none. Undo: knowledge nodes keep their revisions (↺ Revert here), and reverting the commit restores keyword recall and the Workshop exclusion. [Roadmap M-17](../ROADMAP.md), [operator guide](MAGIC.md#situated-domain-knowledge)

## D-029 Preserve constraints on delegated execution (2026-12-16, status: accepted)

**Context.** At Decision #65 of the Elven Empire mirror loss, XMage auto-paid a legal Channeler cast by tapping Marwyn. The bridge already exposed strict payment, but the validator dropped its fields and the game-loop wrapper initially omitted the necessary live reads.

**Decision.** Preserve authorized execution constraints across delegation. Verify current state before delegating and decline when the constraint cannot be enforced. Record the requested, validated, authorized, transmitted, and observed effects. Acknowledgment and observed execution are separate evidence.

**Scope.** This contract is implemented for strict basic-land payments on fixed-cost spells. Other integrations need their own enforceable constraints and observation path. Pilot adoption is measured separately. [Architecture](ARCHITECTURE.md#constraints-on-delegated-execution) · [Verification](TESTING.md#local-gemma--unsloth-payment-smoke)

## D-030 Calibrate extraction before measuring learning (2026-12-16, status: accepted)

**Context.** The #174 probe showed that Steve's mistaken account of a hand could become a lesson when a quote was treated as enough evidence. Brad requested a clean calibration game while retaining the shared domain library.

**Decision.** Archive the prior game and memory evidence, clear active personal and deck memory, and collect one autonomous game with the current shared knowledge pinned. Use its fixed record to inspect and tune how Steve authors lessons. Check decision utility, factual grounding, applicability, general knowledge lineage and revisability. Zero qualifying lessons is a valid result.

**Consequence.** Freeze the extraction pipeline before starting fresh learning games. The calibration game supplies extraction evidence. Evidence of improved play must come from subsequent decisions. [Protocol](COMMANDER-ROADMAP.md#phase-ii-calibration-game)

## D-031 Knowledge applies by archetype and matchup (2026-12-17, status: accepted)

**Context.** In Urza Tron game `2026-12-17_15-26-42_knowledge`, 8 of the library's 11 principles were injected at nearly every one of 248 recalls. All of them were learned from Commander Elf games, so Tron was told to preserve blockers and convert a creature board into pressure. The gate and seven factors filtered almost nothing: lessons said nothing about which deck or opponent they were for, and "priority" covered modes, X values, targets and library picks.

**Decision.** Brad, 2026-12-17: "inject only relevant knowledge for that archetype and matchup … so if the opp uses an aggro deck, he has the knowledge for his archetype and aggro, and all the other shit stays out." Decks carry an archetype and secondary themes ("graveyard, artifacts, tribal, tokens and sacrifice, etc."), which also prepare for Steve reading an opponent's archetype himself later. Each lesson's scope keeps independent dimensions (format, own and opponent archetype, own and opponent themes, deck, phase, decision type) in one JSON column, so a new dimension needs no migration; conditions, provenance and standing stay where they were. Steve is told the opponent's archetype for now; the record keeps the actual and disclosed labels apart. An unknown opponent never means any. The game fills in archetypes from the record; Steve only states reach, themes and timing; a lesson wider than its evidence stays a hypothesis. Deck memory takes the same "against" from the game it came from. The library restarts empty: the 11 Commander Elf lessons were retired (superseded, history kept) after snapshot `2026-12-17T17-11-10-823Z-before-env24-knowledge-reset`.

**Consequence.** Environment 24. The gate was proven on a populated synthetic library (`tests/knowledge-scope.test.mjs`) before any live game, because an empty library only shows that empty retrieval doesn't crash. Live verification of matchup-specific learning needs reviewed games across several archetypes. Undo: revert the commits; restore the snapshot to bring back the retired lessons.

## D-032 Use one Planner timeline for live and recorded decision audits (2026-12-17, status: accepted)

**Context.** Brad wanted one place to audit the game's board, intent, policy and recall, and to view the position at the selected decision on a Game Table tab he already had open.

**Decision.** Live and Replay share the same audit projection. Each selected decision binds to its own recorded observation, intent, policy and recall. The audit identifies Steve's request, the Warden authorization and the bridge response separately. When evidence is missing, the inspector marks the gap and can show the original prompt where available. The current plan remains visible above the timeline. Sending the board reuses the recorded pre-decision frame and targets an idle Game Table.

**Consequence.** Grounded lessons can link to their cited decision. Older records can lack an exact ledger, linked receipt or confirmed post-move board. New submissions record their execution evidence at decision time. [Operator guide](MAGIC.md#planner-and-decision-replay)

**Amendment (2026-12-30, Brad).** "We don't need three places to see the same game." The board is drawn in one tab, `/stream.html`, and the cockpit shows only Steve's side. A decision links to its board there instead of being sent to an open Game Table. Coach & Score is gone from the cockpit; the coaching and lesson code stays in the server for a per-player memory later. Undo: revert the commit.

Step 2 the same day: Brad plays on that same tab, so the Play page is gone. Its Peek button went with it, because the cockpit already shows Steve's hand, plan and reasons.

Step 3 the same day: the cockpit's Setup and the deal form are gone too, replaced by **New game** at the Table. Steve is one saved player there and no chair is special, but the server still has one seat for his reasoning, so the page turns the chairs into that seat and the guest's. Brad's rule: a model never plays without Steve's reasoning, so the page has no switch for it. Combinations the server can't deal say so and never fall back to something weaker.

Later that day the second chair got its own brain: two different models can play each other, each through Steve's reasoning. It reuses Steve vs. Steven, where the seats were already apart.

## D-033 Evaluate resource trades independently of sequencing (2026-12-20, status: accepted)

**Context.** In `2026-12-20_16-26-48_knowledge`, Steve gave up Zhulodok to prevent two damage at 32 life, missed a survivable block at nine life, and activated Drawbridge before Kozilek resolved.

**Decision.** Carry ordered lines checked against later observations. Separately, show combat survival, what capabilities a trade loses and the visible plays those capabilities enable. Life and permanents have contextual value. Compare the two arms independently and together in replay or any live run mode.

**Consequence.** Both tracks start enabled in all live run modes and Planner Replay. The selector supports one track or Off for comparison. The first valuation comparison covers simple blocks. Other combat and hypothetical future turns require judgment. [Operator guide](MAGIC.md#tactical-review)

## D-034 Deck design intent reaches strategy; experience still doesn't reach the planner (2026-12-20, status: accepted)

**Context.** Brad's project-management reading separated the deck's charter (what it is built to do, what it leaves out, when to switch routes) from experience learned in play. The planner had neither the deck's intent nor any way to notice that a strategy's premise had broken.

**Decision.** Keep four sources apart by role. The rules say what is legal, and the board says what is true. Deck design intent, meaning Brew beliefs in design, game_plan and threats from the pinned deck memory revision, gives direction on strategic formulation and reconsideration calls only. Experiential memory never reaches the planner (environment 22 still holds). The starter interview asks for exclusions and switch signals inside existing deck memory categories, with no new charter object. A strategy may state assumptions. One that stops holding raises a reconsideration, never an automatic close. Objectives gain temporal modes (environment 57).

**Consequence.** Commander environment 58. A benchmark run with empty memory sees no intent. [Operator guide](MAGIC.md#deck-design-intent-and-strategy-assumptions)

## D-035 Game interpretation stays out of Brew while lessons are held back (2026-12-20, status: accepted)

**Context.** Game lessons are kept out of memory until the harness is clean. A Brew reply still leaned on a postgame recap and called Kozilek "the primary engine" in a matchup where Kozilek never appeared. Recaps reached Brew directly from the deck's game history.

**Decision.** Brew shows each recent game's version, opponent and result, which come from the record, and leaves out the recap (`BREW_GAME_RECAPS = false`). Recaps are still written and shown to Brad.

**Consequence.** Flip the switch when game lessons are let in. Any other route that carries game interpretation into a prompt falls under the same hold.

## D-036 Brew card claims are grounded in Oracle text; opinions stay Steve's (2026-12-20, status: accepted)

**Context.** Brew showed Steve card names only. Gemma described cards from its weights and believed itself. The Eldrazi Unbound interview called Darksteel Monolith, an 8-mana artifact with no mana ability, a mana engine. An instruction to look cards up couldn't fix this, because he only looks up what he knows he doesn't know. The extraction check passed the claim because Monolith's text contains the word "mana".

**Decision.** Use three layers with separate authority: a deck sheet of names, costs and types from the catalog; exact Oracle text for what a card does; and the discussion as Steve's hypotheses. Reading is a prerequisite the app enforces. Named cards are read before the answer, and a reply naming an unread deck card goes back once with its text. Read cards are cached per deck and catalog revision. Card text was not put in the memory system: recall picks a few matches and memory holds beliefs, while card text is complete and authoritative. Extraction uses two standards. A mechanical claim is checked against the Oracle text of the card it is about and dropped if unsupported. A strategic judgment is kept as a hypothesis.

**Consequence.** Workshop 9. A grounded turn on Gemma 12B took three model calls in the live check. On OpenAI the whole deck is read up front instead, because the check sent back all 10 replies of the first OpenAI interview; a turn then takes one call. Grounding fixes his card reading, not his judgment: he still called a two-land hand with Monolith keepable. [Operator guide](MAGIC.md#workshop)

## D-037 Playtests measure with deck-agnostic probes, name their evidence, and keep the original question (2026-12-20, status: accepted)

**Context.** The Eldrazi Unbound pilot's guide ended with 12 assumptions to test. Brad wanted the machinery to serve the next deck or a scratch brew. He set three rules: every value says how good its evidence is, counts are adjusted for opportunity, and hypotheses are versioned so the goalposts can't move.

**Decision.** Measurements are probes that take card names as parameters and know nothing about a deck; questions are data on the deck. Every probe value carries a quality (recorded event, last recorded snapshot, estimate, unresolved). A card's casts are reported with how often it was drawn and affordable and what was cast instead. A question's first revision is never edited, and a revision records how many games had been counted. Probes read only the game records, never memory, so they work while game lessons are held back ([D-035](#d-035-game-interpretation-stays-out-of-brew-while-lessons-are-held-back-2026-12-20-status-accepted)). Swaps stay experiments for now and gained the opportunity counts; folding them into questions is left for later.

**Consequence.** Workshop 10. Draft games record their list, so a deck with no saved version still gets counted games. "Mana available" is an estimate and says so. The record can't yet tell a cast from the library top from one from exile; that needs the bridge to record the source zone. [Operator guide](MAGIC.md#workshop)

## D-038 Hypotheses are linked by id, not by card; only Brad's verdict changes a belief's status (2026-12-20, status: accepted)

**Context.** Brad wanted hypotheses formulated at the end of the primer and present in the memory tree, so play data attaches to them. A link by card name would conflate distinct claims: "Monolith arrives too late", "Monolith is huge after an untap" and "Monolith is redundant beside Forsaken Monument" are three hypotheses about one card.

**Decision.** A hypothesis gets its id when the playtest is filed, and that id is carried through extraction and approval. Extraction may claim it only for a belief quoting the turn that filed it, naming one of its cards, with no rival claim; otherwise the belief stays unlinked for Brad's review. Roles: Steve formulates and interprets, the runtime collects evidence, Brad authorizes validation status. A verdict is recorded with the hypothesis revision and the games, opponents and lists it judged: supported means supported under those conditions. The link and status live in the belief's catalog check and evidence status, which every deck-memory revision snapshots.

**Consequence.** Workshop 11. A verdict writes to Deck Memory, which is Brad's act rather than the infrastructure filing a game lesson, so it doesn't lift the hold of [D-035](#d-035-game-interpretation-stays-out-of-brew-while-lessons-are-held-back-2026-12-20-status-accepted). A belief matched to an existing duplicate at approval keeps the duplicate's link (none); Brad links it by hand. [Operator guide](MAGIC.md#workshop)

## D-039 Expected and actual are compared only as the same measurement, and each side says what it measures (2026-12-20, status: accepted)

**Context.** Brad, on the deck dashboard: the chance of six mana sources by turn six is a different quantity from the median number of lands seen on turn six. Both are useful, but setting one beside the other as "expected versus actual" invites a false comparison.

**Decision.** A dashboard comparison pairs a probability with an observed share of games for the same event: the land-drop odds (at least t lands among the cards seen by his turn t, fresh 7, no mulligans, averaged over the seats actually played) against the share of games where he had at least t lands in hand or on the battlefield at the end of his turn t. Each side carries a sentence saying what it measures and one saying what the gap also includes (mulligans, ramped or fetched lands, lands lost). A quantity with no equivalent on the other side (median lands, battlefield-only "on curve") is shown apart, never as the other half of a comparison.

**Consequence.** Workshop 12. `parseGame` records his seat and his hand each turn; lands in hand are named from the catalog because hand cards in the record carry no type. New comparisons on the dashboard follow the same rule. [Operator guide](MAGIC.md#workshop)

## D-040 In a pod, "opponent" in a criterion means any one opponent; a named opponent is one seat (2026-12-21, status: accepted)

**Context.** Four-player Commander (Brad's greenlight): with three opponents, criteria that read "the opponent" picked the first seat, and control counts summed every opponent's battlefield. Brad: an unspecified opponent should mean any opponent satisfies the criterion, which is different from Steve choosing an opponent when he acts.

**Decision.** `"player": "opponent"` is judged seat by seat over the opponents still in, and holds when one of them meets it alone (the highest value for "count"/"min", the lowest for "max"). `"opponent": "<name>"` names one seat and is checked against the table. A criterion only observes; an action still names its own target. Steve wins only as the last player standing; eliminations re-plan and are recorded with his placement.

**Consequence.** Environment 63. Duels read the same as before (one opponent). Three bots' deck choice, opponent-specific beliefs and politics are left to the planner and to later work. [Operator guide](MAGIC.md#four-player-commander)

## D-041 The planner is anchored to the table, to its danger, and to discipline (2026-12-21, status: accepted)

**Context.** In `2026-12-21_22-33-51_knowledge` (environment 65) Steve's objective "Survive Saskia's focused aggression: life min 35" at 20 life failed and was never replaced. A task then tapped his only creature for Hearthhull's Station at 15 life, while Saskia hit him for about 7 a round. He died the next round. About 45% of the planner's ops in the previous game were "keep", and one game carried 10 hold policies, three of them on Sylvan Messenger.

**Decision.** Brad approved three anchors with these adjustments.

- **Table read.** Facts come from the game (TABLE AT A GLANCE). An assessment is Steve's belief (`{"op":"assess","player","threat":"high|medium|low","why"}`). An intent is what he means to do (`{"op":"intend","player","intent":"attack|disrupt|avoid|ignore","why"}`). Threat and target are separate. The read is kept per opponent in `ledger.table` and shown, labelled as beliefs, to the planner and with every decision.
- **Pressure.** These are estimates, not a death clock.
  - *Immediate:* could every opponent's creature power reach his life before his next turn?
  - *Sustained:* at the combat damage of the last two rounds, how many rounds are left?
  - Two rounds or fewer, or immediate lethal, means he is in danger. In danger, the planner is told which active tasks spend his untapped creatures.
  - A decision that taps or sacrifices his creatures (a pick of one, or an ability whose cost does) says so.
  - The plan is guidance, not authority: the executor may decline it with `"defer": "survival"`.
- **Discipline.**
  - Keep only answers a flag. Elsewhere it is a recorded no-op, not a refusal.
  - A `maintain`/`until` life threshold must already hold; an achieve (recovery) target may be above current life (this check was already in `temporalSpec`).
  - Every hold needs a `release`: `{"mana": N}` (N lands untapped) and/or `{"tags": [...]}`. Once a release holds, the hold no longer binds.
  - A card already held by another active hold can't be held again; revise the first hold. An exact repeat still deduplicates.

**Consequence.** Environment 66. Environment 67 adds two fixes. A hold made on cards in hand ends when they leave the hand: the engine closes it, and the planner can't keep it. A release that names its own `when` tag is refused. Both came from `2026-12-21_23-34-54_knowledge`, where policy4 held a cast Binding the Old Gods and could never have bound. Older ledgers' holds without a release keep binding until revised. The pressure rate counts combat damage only, inferred from whose turn it was. Replaying #137–138 of the Saskia game shows the danger and names Station as spending p138, his only blocker. Whether Gemma heeds it needs a live game.

## D-042 A planner reply is repaired op by op, not resent whole (2026-12-21, status: accepted)

**Context.** Over 16 Gemma 4 12B games, 64% of planner ops were valid on the first pass, but only 33% of whole replies were. The retry ("send your whole answer again") threw away 546 valid ops, and 87 of 230 retries brought errors that weren't in the first reply. ChatGPT proposed targeted repair, and Brad approved it with three safeguards: provenance, frozen accepted ops, and a replay eval.

**Decision.** In Commander planning, a first reply that has both accepted and refused ops goes through repair. Its accepted ops are staged on a copy of the ledger.
- **Groups.** The refused ops go back to Gemma. Any refused op that pointed at a refused establish's label goes back in that establish's group.
- **Replies.** Gemma answers with replacements only. These are applied onto the staged ledger, with the first pass's labels still resolving, so applyOps' consistency checks run on the whole. Resent accepted ops are ignored.
- **Escalation.** A repair op that would revise, keep, close or re-read an accepted entry escalates. Nothing staged commits, and one whole-answer retry runs from the original ledger.
- **Fallback.** An unusable repair reply commits the staged pass.
- **Provenance.** Each committed op records its source (`first_pass`, `syntax_repaired`, `targeted_repair`, or `engine` for lifecycle changes), along with the original refused ops and their reasons and how many were left unreplaced.

**Consequence.** Environment 68. A reply with nothing valid, or one the engine rolled back, still gets the whole-answer retry. The planning outcome `planned_after_repair` is new. Duels are unchanged.

## D-043 A game's evidence, Steve's reflection and the lessons stay in three layers (2026-12-22, status: accepted)

**Context.** After the first overnight learning batch, Brad was unhappy with how games were saved and reflected on:
- A filed game dropped every board and life total.
- The postgame was one open question.
- Extraction could quote only Steve's in-game reasons, which mixed his best reads with his worst misreads.

A hand review of the batch found that every useful lesson came from setting the recorded board against what he chose and what happened next.

**Decision.** Three layers, each pointing back to the one below:
- **Evidence.** Key moments and episodes are computed by code from the decision records and written to `moments.json`.
  - Facts are in neutral words, guarded by a test against judgment words.
  - An offensive window is graded `confirmed`, `apparent` or `investigate`, with what the board can't show.
  - Positive moments are found as well as failures.
  - Contamination is marked per decision. A failed game keeps its moments, with its outcome excluded. Marked moments wait for Brad and are never dropped.
- **Interpretation.** Steve reflects on each episode or moment in his own words. The reflections are kept in `reflections.json` and filed as his turns, carrying the moment ids.
- **Lessons.** Each lesson cites one unmarked moment and quotes his reflection on it, plus when it applies.

**Consequence.** `server/magic/moments.mjs` and `server/magic/reflection.mjs`. In the Workshop, **Ask Steve to reflect on the game** replaces the single postgame note. Games filed before reflection, or never reflected on, are extracted as before. [Operator guide](MAGIC.md#the-memory-rung)

## D-044 Every finished game goes through one learning lifecycle, and belief changes wait for review (2026-12-22, status: accepted)

*Retired by D-058 (December 31, 2026).*

**Context.** An audit ([notes](../notes/2026-12-22-game-to-memory-audit.md)) found four filing triggers, two filing routes, four postgame versions, six extraction prompts behind one Extract button, and duplicated stores. Busy flags skipped jobs instead of queueing them. Domain learning applied the model's promotions with no review. Merging two lessons dropped their deck, grounding and evidence status. Brad set six requirements: one lifecycle, one implementation per operation, idempotent, explicit failure and recovery, version-aware reprocessing, and actual retirement. He then added four refinements:
- Evidence admission and belief modification are different operations.
- Knowledge mutations are transactional and effectively once.
- Serialize commits, not inference.
- Operational completion stays separate from epistemic approval.

**Decision.**
- **One lifecycle.** Every game goes filed → moments → reflected → extracted → reviewed → integrated → generalized (`server/game-learning.mjs`, runner `server/magic/learn.mjs`).
  - Its state lives in the game folder's `learning.json`: per stage, a status, version, time, error and ids.
  - Learn resumes at the first stage not done. A stage that fails stops the run with its error. Review is a waiting state, not a running worker.
  - Every entry point (end of game, Workshop, Extract, `POST /api/magic/games/<id>/file`) calls the same runner.
- **Lessons are written as plain rules.** The lesson prompt is an analyst, not Steve, and `lessonWording` refuses first person, Steve's name, and turn or decision numbers outside quotes. Reflection stays in his voice.
- **The commit gate** (`server/commit-gate.mjs`). Inference runs outside any transaction. A shared write then runs in one `BEGIN IMMEDIATE` transaction that checks what was read (a fingerprint), applies, and records the job key in `committed_jobs`. A retried job replays its result. A stale read is planned again, up to three times.
- **Evidence attaches; beliefs wait for Brad.** From a game's reviewed lessons, attaching supporting or contradictory evidence to a principle happens on its own. Every belief change goes to `knowledge_proposals` for Brad to approve in the Knowledge Library:
  - a new principle, always born a hypothesis
  - a refinement
  - an exception
  - a contest
  - a promotion

  A proposal whose principle changed since it was made is marked stale, not applied.
- **Sleep keeps reviewed lessons as they were reviewed.** Sleep never rewords, corrects or rests a lesson. It merges lessons only with the same deck, branch and evidence status, and keeps every source's grounding. A `contradicts` link keeps disagreeing lessons side by side.
- **Versions.** Each stage records its version. Reprocess is deliberate, from a chosen stage. A redo that changes the filed turns files a new revision (`:r<n>`) and supersedes the older revision's unreviewed proposals. Approved knowledge is never duplicated or removed.

**Consequence.**
- Retired:
  - `server/magic/debrief.mjs` (its table talk moved to `table-talk.mjs`)
  - the board-field extraction prompt and `checkGameLesson`
  - `fileWorkshopGameExchange`
  - the Workshop's `recap` action
  - `learnFromReviewedGames`
  - `admitKnowledgeFromEvidence` and `applyKnowledgeOps`
  - `data/magic/workshop.sqlite`
- A game not filed by the lifecycle can't be extracted. Learn files it first.
- [Operator guide](MAGIC.md#learning-from-a-game)

## D-045 Memories carry structured applicability; meaning ranks, applicability decides eligibility (2026-12-22, status: accepted)

**Context.** In the Felothar pod game (`2026-12-22_17-05-04_knowledge`, Gemma 4 12B) Steve was overrun by EdgarMage2's board from turn 3 and died on turn 8. Recall showed the same 17 brew memories at all 34 decisions, matched on words only: the fork had no embedding model, and nothing said so. The moment finder had no defense detectors, so the reflection only saw a life trend. Brad (December 22): defense moments must follow a threat while it builds, and separate damage taken from net life; meaning search must show its status, index new memories, say when it falls back, and be proven by a test; and turn ranges must not be read out of prose — "develop mana in turns 1–3" and "if you failed to develop mana in turns 1–3" name the same turns and apply at different times.

**Decision.**
- **Defense moments** (`MOMENTS_VERSION` 2): `board_gap` follows an opponent's board turn by turn once it is 4 power or 3 creatures ahead; `under_attack` is each block he declares, with attackers, pairings and combat damage; `damage_taken` is a round where gross damage reached a quarter of his starting life, with gained and net beside it and split by seat. Defense moments group into one episode per opposing seat. Lethal is a fact on a row, never the trigger.
- **Applicability** (`server/memory-applicability.mjs`): a memory may carry `{all, none, decision_types}` built only from the situation tags (`SITUATION_TAGS`) and decision types. Extraction writes it; unknown words are dropped and listed; review shows it; approval, merge, reword, correction, deck snapshots, branches and restores keep it. Memories with different conditions don't merge. Support and correction never change conditions (Brad, December 22, superseding an earlier same-day rule): a support only adds evidence, a correction keeps its target's conditions, and different conditions become a separate **conditions** suggestion that shows old → new and is refused if the memory's conditions changed since.
- **Recall checks conditions before ranking.** A memory whose conditions don't hold is filtered out with reason `not_applicable`; if the board couldn't be read it is `situation_unknown` (unknown never means any). Planning ignores decision types (it covers the turn) but not tags. Unconditioned memories stay eligible and are counted in each recall row.
- **Meaning search is visible.** `GET /api/magic/meaning-status` and the Recall tuning panel show model, indexed/total and the reason it is off. Every recall row records `meaning: {used, reason, unindexed}`; the game's totals count words-only recalls. Approved memories are indexed in the background. A query embedding has 1.5 s before recall falls back to words, saying so.

**Consequence.**
- `memory_proposals`, `ltm_facts` and `deck_memory_revision_items` gain `applicability_json`.
- A test embeds with the real model and requires a memory sharing no words with the question to rank first; it skips loudly when the model is absent.
- Old memories have no conditions until re-extracted.
- [Operator guide](MAGIC.md#the-memory-rung)

## D-046 Trajectory conditions, complete turn evidence, and reflection by budget (2026-12-22, status: accepted)

**Context.** Re-running the Felothar pod game on GPT gave a reflection that named the real mistake but said it could not judge alternatives: the moments had no hand, mana or legal plays. A lesson about life falling was conditioned on `low_life` (12 or less), which fires too late. A support would have narrowed a brew memory's conditions. And 6 of 11 moments, his plans and turn-7 blocks among them, were never reflected on. Brad (December 22): recognize trajectories, not just thresholds; reinforcement must not modify applicability; include hand, mana, legal opportunities, plans and executed decisions; let meaningful episodes set the reflection workload within a configurable budget.

**Decision.**
- **Trajectory tags** (`server/magic/trajectory.mjs`): `life_falling` (life now at least a fifth of starting life below the start of his turn before last: 40 → 36 → 27 fires at 27) and `board_gap_growing` (an opponent's power lead of 4 or more grew at each of his last two turn starts). Each game keeps the history; without it a condition naming these tags is `situation_unknown`.
- **Turn evidence** (moments v3): each board-gap turn records his hand, what the bridge marked castable, untapped and total lands, every play he was offered, what he did at each of his decisions, casts the bridge cancelled, and his active strategy, plans and tasks. Plan outcomes (each of his turns from set to close) and the life trend carry the same turn records plus the table at the start of each turn. Blocks and damage rounds record his hand and mana at that decision. A commander offered as "activate" with the ability "Cast …" reads as a cast from the command zone. The lesson prompt names the exact categories, and a rejection quotes the one that failed. A game lesson never corrects another memory (Brad, December 22: "as long as the lesson is practical"): one offered as a correction is saved as a new lesson with its own conditions, and its rationale names the memory it was offered against. Support still only adds evidence.
- **Cancelled casts are a note.** `payment_failed_this_turn` no longer holds a moment out of reflection; the moment says the cast was cancelled and not his choice. Game failures still hold moments out.
- **Reflection budget.** Every usable episode and moment is a unit, ranked with plans right after offensive windows, up to `reflectionBudget` in `data/llm_config.json` (default 12). Units past it are listed in `reflections.json` as `over_budget`.

**Consequence.** On the Felothar game the units go from 3 to 6 (both opponents' sides, both plans, Saheeli's gap, the life trend). Older games need Reprocess → Redo from key moments to get v3 evidence.

## D-047 A memory is tagged only with cards its wording names (2026-12-22, status: accepted)

**Context.** A card tag gates recall: a tactic comes up only while one of its cards is in view. Extraction tagged cards from the lesson and its quotes, so lesson #463 ("deploy the cheap blockers…", conditioned on `behind_on_board` + `life_falling`) was tagged Arboreal Grazer and stayed hidden through a whole losing game. A tactic that named no card was also always held out (`no_visible_entity_match`), conditions or not.

**Decision.**
- **Tags come from the fact only.** Quotes are evidence, not subject.
- **Short names count.** "Felothar" matches Felothar the Steadfast: the part of a legend's name before a comma, or one word before "the"; never a name another card uses or two cards share.
- **A no-card memory with conditions is a rule for a situation.** It joins the procedure lane and its conditions decide it. Without conditions it stays card-gated: unknown never means any.
- **Existing memories repaired** after a snapshot, with a deck revision (214).

**Consequence.** Replaying `2026-12-23_01-28-53` recalls: #419 comes up at 39 of 69. Brew memories that name no card but carry conditions can now come up too.

## D-048 Mulligan economics live in the harness, and mulligan beliefs need a keep rule (2026-12-23, status: accepted)

**Context.** In the overnight Abzan Armor batch Gemma kept 2, 3, 4 and 4 cards in four of five games. The prompt said only "Mulligan down to 5 cards?" (he read it holding 6 as a way back to 7), the opening-hand check counted no mana rocks and marked most spells uncertain, and the deck's mulligan beliefs, re-extracted on Gemma, kept the ideal hand and every reason to mulligan but no keep rule. The re-extraction ran while the old keep rules (#228, #229) were active and was told to skip beliefs it already had; retiring the old set then removed the only copies.

**Decision.**
- **The cost of a mulligan is stated, not learned** (environment 76): hand held, hand left, cards lost, the free first mulligan.
- **Mana is assessed by turn**, guaranteed apart from conditional, from the hand's own cards (`opening-mana.mjs`).
- **Mulligan thresholds are separate beliefs**: the Brew extraction prompt asks for the ideal hand, the weakest keep, what forces a mulligan and how the bar moves at six or five cards; a keep rule is never covered by an ideal-hand belief. The starter interview asks the last two outright.
- **Gemma's turn-by-turn Brew extraction no longer sees existing memories.** Its short reply shape can't say "support", so a match could only make it leave a belief out. Exact repeats are still caught in code.
- **A Brew conversation's review shows what the deck's mulligan beliefs leave out** (a word check, so a note, not a gate).
- **#398 retired** ("mulligan hands containing Felothar": the commander is never in the opening hand), after a snapshot, deck revision 215.

**Consequence.** Scored against a hand-written answer key (`magic-steve-experiments/mulligan-replay-2026-12-23/answer-key.json`), the recorded choices were right on 11 of 13 clear calls before the re-extraction and 9 of 19 after; every error was a hand that should have been kept. A four-way replay (original, harness, corrected beliefs, both) is set up in the same folder.

**Follow-up (2026-12-23, environment 77).** After the replay on Gemma and Terra (harness without recall 93 and 95 of 96; with 5 consolidated beliefs 81 and 73), Brad turned recall off for the keep-or-mulligan question and set a 10-game Gemma batch to test it in play. The mulligan beliefs stay in memory; they just aren't shown at that question.

## D-049 Combat is stated as facts, and requests are classified by structure (2026-12-23, status: accepted)

**Context.** Turn 10 of `2026-12-23_15-19-45` (decision 302): Gemma blocked Bespoke Battlewagon (5/6) with Felothar (0/5), "toughness 5 is enough", and lost his commander to save 5 life. The block estimate skipped every game with more than two players, and every block prompt carried a warning written for required spell targets ("passing cancels the whole spell"), because both messages start with "Select". His read of Satya ("many are currently tapped", seen at 6 power) was formed before Satya attacked him with 14; over the game 36% of opponent reads were behind the board.

**Decision.**
- **Combat consequences are facts the harness computes; the choice is Steve's** (Brad). No ranking or advice. The supported mechanics are modelled; anything else is named, never guessed.
- **Classify requests by what XMage sends** (action type, choice types, required/can_cancel, step); wording only where nothing else exists, and the classifier says which it used.
- **A read carries its drift**, and a big drift triggers one re-read, so instant-speed and combat decisions see a current belief.

**Consequence.** Replayed on decision 302, the estimate shows Felothar dies blocking the Battlewagon (37 → 28) and survives while killing Woe Strider or Aethergeode Miner (37 → 26). The commander tax line was also wrong by {2} and is fixed. Message-based classification remains in the scheduler and stats (analytics, both prefer action type) and in attempt kinds; they don't speak to Steve.

## D-050 XMage's own button labels reach Steve, and a keep-pick is one answer (2026-12-23, status: accepted)

**Context.** Round 7 of `2026-12-23_16-16-50`: Steve cast Slaughter the Strong to keep his six creatures (total power 4) and lost all six. XMage asks for one creature at a time, un-picks one picked twice, and then asks "Creature selection" with buttons "End the selection" (yes) and "Continue the selection" (no) (`SlaughterTheStrong.java`). The bridge dropped the button labels and the "Selected:" line, so the prompt read `"yes" = Creature selection. "no" = don't.`; the pick prompt's answer format said "choice=no to cancel" beside the harness's warning that "no" sacrifices everything. All five recorded Slaughters lost his board.

**Decision.**
- **The bridge passes XMage's two-button labels and second line through** for every yes/no question, and the prompt uses them before any wording-based guess.
- **A keep-pick is one answer** (Brad: "Fix both"). The harness states the facts (each creature's power, the total, whether all fit, what is kept) and takes `{"keep": [...]}`; the table feeds XMage the picks and ends the selection. A single-id answer still works and is tracked.

**Consequence.** Any card with a labelled yes/no question gains the labels, not just Slaughter. The bridge change lives in `mage-bench`, outside this repo.

## D-051 The bridge is one branch of the fork, not an overlay (2026-12-23, status: accepted)

**Context.** The bridge Magic Steve ran was three layers: a commit on the fork (`82733b26`), uncommitted changes in the mage-bench checkout compiled into its `target/classes`, and an overlay jar built from ten patch files and two copied classes that shadowed classes of the same name. A change compiled into the checkout met the overlay's older `ActionResult` and the bridge died at the first yes/no question. Plain duels ran a fourth thing: the checkout's classes with no overlay.

**Decision** (Brad: "establish a single authoritative bridge implementation on the fork").
- **Every bridge change is a commit on `magic-steve` of Bradsadevnow/mage-bench**, reconciled where changes overlap rather than applied blindly, and built with Maven so the bridge's tests and lint run.
- **Games load one jar**, copied out of the build with its commit and SHA-256, and **every record stamps the jar, the commit and the hash of the file it ran**.
- **The running binaries were preserved first** for rollback.

**Consequence.** One copy of every class; a mismatch is a compile error, not a dead game. Pulling upstream is a merge on the branch. The fork's `magic-steve` branch must be pushed for the submodule pin to resolve.

## D-052 Sequences replace plans and tasks, over a transaction layer (2026-12-25, status: accepted)

**Context.** In the environment-90 batch (82 games) the planner's layers had drifted together: objectives were plays, tasks were states, and 98 goals were refused as already met. Half of the scheduled reviews ran in the opponent's turn, before Steve had drawn.

**Decision** (Brad: "separate plans, goals, objectives, policy … give his planner the ability to sequence plays").
- **Each layer answers one question**, and only a sequence holds plays.
- **The transaction layer stays underneath** (Brad): sequence, transaction, receipt, precondition, exception. Then back to the planner on completion or interruption.
- **Replanning cannot erase failure history, and finishing a sequence does not satisfy an objective** (Brad's two safeguards).
- **A step is a plan, not an order.** Steve still chooses every opening move.

**Consequence.** The older ledger and prompts stay behind a switch, so the two can be compared and old games stay readable. Whether he plays better is unmeasured until a batch runs.

## D-053 Obligations are kept by the runtime and stand above plans (2026-12-26, status: accepted)

**Context.** Steve lost 12 games in one batch to Summoner's Pact. A guard for that card alone would miss every other action that costs something later.

**Decision** (Brad: "An action taken now can create a mandatory constraint on future actions").
- **Projected payment capacity** counts colors, untap restrictions, mana creatures and what he already owes.
- **Debts due together are judged together**, never each against the same mana.
- **Only the game creates or discharges a debt.** A countered Pact owes nothing; a submitted payment isn't a paid one.
- **Uncertainty is explicit.** Failing to show he can pay is not proof that he can't.
- **A lethal exception needs evidence on the board**, not Steve's word that he will win.

**Consequence.** Only fatal, provably unpayable debts are refused; the rest are priced and left to him. A risky Pact can still lose him the game.

## D-054 Loops are judged by net change per lap (2026-12-26, status: accepted)

**Context.** Steve burned 10 or more life a turn on a sacrifice loop with no payoff, and twice sacrificed the card that made it win. Refusing loops that look unchanged would also stop storm, death-trigger and counter decks.

**Decision** (Brad: "Don't equate activity with productivity").
- **Net change per completed lap** is what counts, after its triggers resolve.
- **A counter is progress only if something he can reach uses it.** In the library is mentioned, not counted.
- **Nothing is carried over.** A win is worked out again at every prompt; a missing piece ends it.
- **Pieces are protected by a question, not a ban.** Sometimes giving one up is right.
- **What can't be read is never stopped.**

**Consequence.** Two wasted laps are always possible before a stop, and a loop outside the shape `readLoop` knows gets lap numbers but no win math.

## D-055 Table talk is public, optional, and kept apart from what was meant (2026-12-31, status: accepted)

**Context.** Two-seat talk stayed out of every model's prompt. Commander needs politics, and later each player will remember the others. A model that rereads its own bluff could take it for what it believed.

**Decision** (Brad).
- **Everything said is public.** No whispers, and nothing enforces a deal.
- **A speaker may record what they meant.** Only they see it, and it counts as their word, not as fact.
- **Talk now reaches the models' prompts** at a shared table, as conversation and never as instructions. This replaces the duel rule for pods only.
- **Chances to talk follow events**, beside a decision that was being asked anyway. A call only for talking is rare and capped.

**Consequence.** Talk can change how a model plays, which is the point, so it changed the environment (115) and can be turned off for a comparison.

## D-056 MCP exposes seats, not the application (2026-12-31, status: accepted)

**Context.** ChatGPT and other apps without a shell need a way to play, and ChatGPT needs a tunnel from the internet to this computer.

**Decision** (Brad).
- **MCP is another way to sit down.** It shares the command line's seat code. It has no rules or views of its own.
- **It has its own port with one address**, so a tunnel can't expose the cockpit by mistake.
- **A seat key is the only authority.** It travels as a tool argument, since ChatGPT can't send a custom header. The key therefore shows in that chat; it opens one chair for one game or match.
- **The tunnel is Brad's to open and close.** The server never starts one. The launcher asks each time, and no answer means no. *Replaced the same day by D-057.*

**Consequence.** Anyone holding a seat key while a tunnel is open can play that chair. They can't see another hand or stop the table.

## D-057 Players keep their own memories, and seating a web player opens the door (2026-12-31, status: accepted)

**Context.** Deck memory taught cards, not people. Pasting commands and opening a tunnel by hand made every game a chore.

**Decision** (Brad).
- **Memory belongs to a persistent player**, off, read-only or read and write. Deck memory is parked, not deleted. *Its code was removed the same day by D-058.*
- **A reflection sits on its evidence.** What was said, meant, happened and concluded stay apart, and the lines are kept with it.
- **Saved without review**, apart from Steve's mind, with a page to read and delete.
- **The runner gives each player its paste box.** Pick players and seats, deal, paste.
- **Seating a web player is the yes to a tunnel.** It reaches only the seats' port, and the page shows it and can close it.

**Consequence.** The free address changes each session, and the page says so. A player can be wrong about another and carry it into the next game, which is the point.

## D-058 Deck memory is retired, and memory belongs to the players (2026-12-31, status: accepted)

**Context.** Steve had two kinds of Magic memory: notes on each deck, and a library of principles shared by all of them. Both had been parked out of games since the players got memories of their own (D-057), and still cost pages, prompts, a review queue and about 130 tests. The players are now a cast of characters, and what they carry between games is each other.

**Decision** (Brad: "we can retire the deck memory and rip that out and just keep the stats and shit for the decks/cards, then scope a per agent memory").
- **Out:** deck memories with their branches and pinned versions, lesson extraction and its review queue, brew notes and design intent in prompts, track records, and the shared principles.
- **Kept:** win rates, matchups, card stats, ratings, game records, decks and the Workshop, and Steve's own chat memory.
- **The code goes, the data stays.** No row was changed or deleted, and an old game still shows what it recalled.
- **One kind of memory for games:** a player's own (`player-memory.mjs`), with real recall over about 100 notes.

**Consequence.** Environment 122, Workshop 13. Games between environments 121 and 122 differ only where a deck memory or principle would have been shown, and New game had already stopped asking for them. This replaces the learning loop of D-024, D-026, D-028, D-035, D-036's extraction check, D-044, D-045 and D-048's belief rule. A return would start from Git and the copy in `data/backups/2026-12-31-before-retiring-deck-memory/`.

## D-059 The cockpit is a few pages with one job each, and Steve is its helper (2026-12-31, status: accepted)

**Context.** The cockpit grew while Steve was the only player. It had a live page for him, a Laboratory for measuring him, and a chat that took up every screen, while the games moved to the Table and the players got names of their own.

**Decision** (Brad).
- **One job each.** Table plays and watches. Cognition shows plans, for any player who uses the planner. Memory shows what players remember. Workshop has decks and win records. Bug reports lists what went wrong. Settings holds every setting except a game's own setup, which stays at the Table.
- **Steve is the app's helper in chat**, hidden until opened, on GPT or Gemma as set in Settings, with no thinking level. The players' prompts didn't change, and his memories stay.
- **The harness report and experiments leave the page.** They are still commands.
- **The episode file is a contract** ([EPISODES.md](EPISODES.md)) for the animation that comes later.

**Consequence.** No saved data was changed or deleted, and there is no new environment number. Each piece is its own commit, so any one can be undone alone. A new page should say which one it replaces.

## D-060 Each Commander player keeps a Beef Ledger (2026-12-31, status: accepted)

**Context.** Brad wanted to show where a player's grudges come from. A separate memory server and a recall display were designed and dropped as not worth building, and a ledger filed after the game was turned down as reactive.

**Decision** (Brad). A live read of every other player, like the planner's table read but about people, carried into planning, moves and table talk. Commander only. Each claim names the line or memory it rests on, and the server checks that it exists, that its player could see it, and that it concerns the player named.

**Consequence.** Environment 124. The reason is on the record before the move, but nothing claims it caused the move. It is private, unscored and never corrected, and it dies with the game unless the player makes a memory of it. Episode files gain a `beef` beat; the version stays 1, since nothing old changed.

## D-061 Deals are public handshakes with a cap, and beef can be squashed (2026-12-31, status: accepted)

**Context.** In the first pod with the Beef Ledger, players signed deal after deal and nobody attacked. Ten quarrels were settled, and the board showed none of it.

**Decision** (Brad: cap the deals, let beefs be resolved). One live deal per player, one lap long, and a full lap off before the same two shake again. None with two players left. A squashed beef stays visible with its story, and a player is told when its ledger is behind.

**Consequence.** Environment 125. The game counts handshakes and still enforces no terms. Promises in ordinary talk can't be capped, so a model could make one without a handshake. Episode files gain a `deal` beat; the version stays 1, since nothing old changed.

## D-062 Whoever deals and doesn't play is the DM (2027-01-01, status: accepted)

**Context.** Brad wanted to egg the players on while watching, be somebody they can have beef with, and defend himself. "Think of it like if you had beef with the dm."

**Decision.** The dealer's key may talk, and do nothing else at a seat. The DM is never a fifth player: no cards, no deals, no turn. A ledger entry about the DM takes any line as its receipt, because the DM dealt every card.

**Consequence.** Environment 126. Every pod Brad only watches gives its players one more ledger row and one more line in their invites. A poke is an extra call to that model, without the limit that calls from other players have, since a person typed it. In an episode file a `said` or `beef` beat can name Brad, who is not in `cast`; the version stays 1.

## D-063 Talk, deals and beef are three different things (2027-01-01, status: accepted)

**Decision (Brad).** Table talk is natural language, with ambiguity, bluffing and nonsense welcome. A deal is formal: explicit players, terms, acceptance and an end. Beef is one player's interpretation, kept beside evidence that was recorded independently of it. Nobody, person or model, has to follow a format to use any of them.

**Why.** Brad had to keep a typed line in shape to offer a deal, and a small model had to fill in nested JSON with line numbers. Loosening that must not turn talk into promises or opinions into facts.

**What follows.** Words are read loosely, but only when they can mean one thing. A deal is never guessed: it takes a tap or the deal field, one open offer, and terms that player had read. A beef entry may rest on nothing, which D-060 refused; the record then says it pointed to nothing. What the game saw is attached by the game and labelled as the game's.

**Since environment 128** a person's chair keeps a ledger too, by tapping. It follows the same rules: private, and an interpretation beside the record.

**To undo.** Revert the commit. Older records stay readable either way.
