# Handoff

Updated December 29, 2026. Resume in the **Magic Steve** checkout on branch `agent-table`. Verify the Git root and preserve the working tree. Read [AGENTS.md](../AGENTS.md) and use the [documentation map](README.md) to find the owning guide.

## Next session

**Start here, December 29: Brad is back on the desktop, and the work moves there from the laptop.**

*Where it stands:* the agent table worked as a proof of concept. Brad is now exploring **bring your own agent**: 1v1 or multiplayer Magic, with the wrapper undecided. Read [the BYOA notes](../notes/byoa-2026-12-29.md). Talk it through with him; he hasn't asked for a build.

*Getting the desktop current:*
1. Check `git status` and `git remote -v` first, and keep anything uncommitted. The December 27 notes call this repository's remote `github` on the desktop; on the laptop it is `origin`.
2. Fetch, then switch to `agent-table`. It is ahead of `main` and not merged.
3. Pull mage-bench `magic-steve` from Brad's fork (`3edda588`), then run `python scripts/build-bridge.py` here and restart Steve. Never push to GregorStocks/mage-bench.

*Environment 107 and table talk, built December 29 on the desktop. Live on the desktop since that day.* From [the first full match](../notes/agent-table-2026-12-29-match.md): Claude as Steve beat Codex 2-1.
- **Bridge:** mage-bench `20cd288a`, built on the desktop. On the laptop, pull it and run `python scripts/build-bridge.py` before starting this version: the server sends mana plans like `p15:R`, which an older bridge can't read.
- **Checked:** both test suites, the page in a browser, and [a live best of 3](../notes/agent-table-2026-12-29-match-2.md) with both agents talking: Steve (Grixis Reanimator) beat Codex (Boros Energy) 2-0. **Not checked:** Gemma on 107.
- **Environment 108** (December 29, server only, needs a restart, not committed) fixes most of what that match found; see the note. Live on the desktop for Codex 2-0 Gemma, Claude 2-1 Antigravity, Gemma 2-1 Antigravity and Claude 2-0 GPT. The second of those found a mana plan bug and two wrong lines; the repairs are live, and the plan repair has not been exercised in a game yet. A game against GPT ended itself (`payment_held`) when no mana choice could finish a payment; that is fixed in the files, and so is a dead model being passed through its turns (`model_unreachable`); both need a restart before the next bench. The suite passes, 1103 tests. Energy and a split attack were both seen live.
- **Next:** Brad wants the agents (Claude, Codex, Antigravity) and Gemma playing each other through the day, one table at a time, then four seats. Tonight: Gemma's set again on 108, one OSS medium best of 3, then OSS's full set if that goes clean.

*Matches between seats, built December 29 on the desktop* (branch `agent-table`; [MAGIC.md](MAGIC.md#agents-at-the-table)). **Needs a server restart; no environment number, no bridge change.** This is part 1 of Brad's order: a solid two-player loop, then table talk with a shared ledger, then four seats.
- **Built:** best of 1, 3, 5 or 7 with an agent or Brad in the chairs, a check-in before every deal, void games replayed, question numbers that never repeat, and `flag`.
- **Played** on scratch XMage games with two brainless scripts using only `seat.mjs`: a best of 3 finished 2-1 with no help. The Play page's score, ending and "Ready for game 2" were checked in the browser.
- **Going quiet:** XMage never dropped a seat that ignored "Select a starting player", so agents have our own twelve-minute clock. Set to 45 seconds, it voided a game whose guest vanished at its opening hand; the guest came back, and the replay was scored.
- **Idle limit:** XMage's went from five minutes to ten (`maxSecondsIdle` in mage-bench's `Mage.Server/config/config.xml`), so hard thinking isn't taken for silence. It is a server setting: restart XMage, and the bridge needs no rebuild.
- **`seat-drive.mjs` hides parts of Steve's prompt unless `FULL=1`**, such as the mana list and what his moves do. Use the full view for any game meant to measure the harness.
- **Played for real:** Claude against Codex, best of 3, the same day. Not tried against Gemma or GPT.

*Left open:*
- Claude and Codex's best-of-three stopped at Steve 1, Codex 0. Of the harness findings from game 1 in [the match notes](../notes/agent-table-2026-12-27-match-1.md), environment 107 fixed the "none of them make G" wording. Still open: Ragavan's haste read from his Dash text, planning a card out of the graveyard before it's there, and marked damage that isn't shown.
- Gemma hasn't answered on 105 or 106. Brad's rule: patches from agent games must not make local play worse, or cut off frontier options.
- The OSS medium match below is still waiting.

*Only on the laptop:* the recorded games of December 27 (`data/magic/games`), Claude's saved memories, and three stashes of older laptop edits, the newest called "Laptop leftovers from env 94". Don't apply those unasked. Claude's quick script for answering as Steve is now [seat-drive.mjs](../tools/seat-drive.mjs).

**From December 27, when Brad left with the laptop.** The desktop was off the job, so no Gemma or OSS until he was back. OpenAI games work from the laptop. This section has the state; a longer copy with the desktop's notes, decklists and test results is on his flash drive, in `magic-steve-handoff-2026-12-27`.

*Before playing on the laptop:* pull both repositories (Magic Steve from `github`, mage-bench `magic-steve` from Brad's fork, at `1b8584bf`), run `python scripts/build-bridge.py` if that bridge isn't built there yet, then start with `Start Steve.bat`. Git carries neither the Workshop decks (`data/`) nor the OpenAI key (`.env.local`), so check that the laptop has both. Memory stays off for these games.

*Gemma's set on 104* (`1f46de9f`, thinking off, temperature 0.2): 3-6 in matches, 7-14 in games.

| Opponent | Song of Creation | Indomitable Creativity | Valakut Titan | Games |
|---|---|---|---|---|
| Azorius Control | 2-1 | 2-0 | 2-1 | 6-2 (GPT on 103: 6-1) |
| Jund | 0-2 | 0-2 | 0-2 | 0-6 |
| Urza Tron | 1-2 | 0-2 | 0-2 | 1-6 |

GPT has not played Jund or Tron. Playing them would show how much of those losses is the matchup and how much is Gemma.

*Thinking test* (26 recorded decisions, most picked because he missed them, so read it as a comparison and not as his skill):

| Setup | Right | Typical time | Ran out of tokens |
|---|---|---|---|
| Gemma, thinking off (four runs, 676 answers) | 64% | 1-2 s | 0 |
| Gemma, thinking on, temperature 1.0 | 55 of 78 (71%) | 90 s | 10 |
| OSS low | 47 of 78 (60%) | 1 s | 0 |
| OSS medium | 53 of 78 (68%) | 9 s | 0 |
| OSS high | 51 of 78 (65%) | 36 s | 5 |

- **No setup is a proven improvement.** Every gap to Gemma without thinking is within what luck could do with 26 decisions.
- **Temperature:** 1.0 and 0.2 came out even with thinking off (168 and 166 of 260; same play as GPT 256 and 262 of 300). Gemma stays at 0.2. Thinking at 0.2 repeated itself until its tokens ran out.
- **OSS** also gave answers the game couldn't use: 5 on low, 7 on medium, 7 on high (five of those ran out of tokens). Two each on low and medium named the right card and wrote the answer or payment wrong.
- **Next on the desktop:** one best-of-three with OSS on medium, Song of Creation against Azorius, then its full set. After that, maybe Ministral 3 14B Reasoning (Brad downloads it; nothing about it is tried).

*Environment 106, built December 27 on the laptop* (branch `agent-table`; from [the game 2 notes](../notes/agent-table-2026-12-27-game-2.md)). **Live on the laptop; one full game played on it** (Claude as Steve, Jund, beat Codex's Izzet Tempo 17 to -1 on round 9; findings, not patched, in [the match notes](../notes/agent-table-2026-12-27-match-1.md)). The best-of-three stopped at 1-0: Brad moved on to four-player Commander on December 29. The bridge is mage-bench `3edda588`, pushed to Brad's fork on `magic-steve`. The desktop needs both repositories pulled (this one on `agent-table`), then `python scripts/build-bridge.py` and a restart.
- **Bridge:** a kept mana plan answers only for the source it just tapped. It used to answer every ability question with the first option: Codex's Spymaster's Vault made mana instead of conniving, and Shambling Ghast's mode was probably chosen the same way. Steve's seat uses the same bridge. The bridge also sends revealed cards and a Vehicle's crewed size.
- **Prompts:** warp costs and a warped card in exile are priced; casting Engineered Explosives no longer reads as destroying his board; sunburst and converge say a new color adds one; a tapped creature isn't "can still block"; a revealed hand is shown whole.
- **The other chair:** the last attack is printed before GAME OVER, and the revealed hand is shown.
- **Compared** with 105 on 34,555 recorded decisions: only those lines changed, and no spell's payable status moved. **Not tried:** Gemma's answers to the new text.
- **Left alone:** a mana plan on an activated ability isn't refused for the other chair, since the bridge now asks which ability. Phyrexian Tower's sacrifice is still hidden from both chairs.

*Environment 105, built December 27 on the laptop* (branch `agent-table`). **Live on the laptop since game 2 (restarted December 27); no bridge change.** Brad lifted the 104 freeze. OSS has not played 104; commit `e65dc27` still has it.
- **Four wrong facts** from Claude's first game as Steve: affinity in the planner's costs, what a mana-value sweep really hits, fetchlands and Urza's Saga in opening hands, and an attack marked done before its target was chosen. No play is refused or added.
- **The other chair** (found by Codex): a used mana plan made the bridge pick a planeswalker's first ability by itself, a refused block was never shown, one event printed twice, stack targets were missing, and rounds were labeled as turns. Brad's own chair on the Play page had the first three.
- **Compared** on 247 recorded games: 153 of 257 opening hands show more mana and none less. Affinity and sweep lines changed only in the new game. **Not tried:** Gemma's answers to the new text (Tuesday at the earliest), or a live game on 105.

*Written down and not built.*
- **Agreed:** warn him when a draw would empty his library. Gemma (`2026-12-26_23-17-31`) and GPT (`21-52-45`) both decked themselves with Song of Creation.
- **Proposed:** permanents marked "Can't use activated abilities" (Karn, the Great Creator) still count as mana. Two casts were cancelled by it in `2026-12-26_23-42-38` (#139, #165).
- **Proposed:** a Pact bill shows no payment section, and mana that only pays for land abilities (Sunken Citadel) isn't flagged. It cost him `2026-12-27_00-35-54` (#52).
- **Recheck first:** the eight cancels in `2026-12-26_21-02-21` were put down to Castle Garenbrig (its six mana costs {2}{G}{G}, and the bridge taps the other lands first); Karn and Sunken Citadel are now suspects too.
- **Proposed:** XMage marks a condition true or false (`ICON_GOOD`, `ICON_BAD`), and the harness strips the mark and the first word. Fatal Push's "A permanent left the battlefield this turn" reads the same either way.
- **Proposed:** show the card a look or a surveil revealed (Mishra's Bauble), and fix "must pick a target" on trigger ordering. Both probably need the bridge.
- **Smaller:** say what Indomitable Creativity's targets are; a clearer note for Claws of Gix loops; the prompt's history counts turns while the decision counts rounds; Setup doesn't refresh when a batch starts elsewhere.

*Agents at the table* (built December 27 on the laptop, branch `agent-table`; [AGENT-SEAT.md](AGENT-SEAT.md)). **Needs a server restart; no environment number, no bridge change.** Claude answers as Steve through his own harness, and Codex or Gemini plays the other chair.
- **Why this way:** the agent feels the guards from inside, so a good line the harness blocks shows up as one. Brad's worry is that guards tuned on Gemma cost frontier models options; patches from these games must not make local play worse either.
- **Played:** game `2026-12-27_16-00-05_knowledge`, Claude as Steve (Song of Creation) beat Codex (Jund) 16 to -2 on turn 5. Findings from both chairs are in [the notes](../notes/agent-table-2026-12-27.md). **Not tried:** Antigravity.
- **Played:** game `2026-12-27_16-30-43_knowledge` on environment 105, Claude as Steve (Song of Creation) beat Codex (Golgari Sacrifice) 16 to -5 on round 8. Findings, and what became environment 106, are in [the game 2 notes](../notes/agent-table-2026-12-27-game-2.md).

*A seat for Claude* (Brad's idea, December 27; the section above replaces it, and named seats are built). The Play Steve seat already takes moves over HTTP, so a Claude session on the same machine can sit in it: deal from `/play.html`, read `GET /api/play/state`, answer with `POST /api/play/act` `{id, reply}`. The reply shapes are in `answerArgs` ([human-seat.mjs](../server/magic/human-seat.mjs)).
- **Fair play:** no `GET /api/play/peek`, no Planner, and no reading that game's folder until it ends. All of them show Steve's hand or plan.
- **To add if it sticks:** the seat is always called "Brad" and its games are saved as `opponent: "brad"`. Claude's games need their own name so they aren't read as Brad's play.

Environment 104, mana plans that cost him the spell (December 26; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart; no bridge change.** From GPT's set `d96cc3d4` on 103 (6-1 against Azorius Control): 42 payment refusals, and seven decisions lost to them (Persist, Bitter Triumph, Krang, Emry).
- **Built:** two-color lands pay generic mana in a plan. A payable cast whose plan strict payment can't carry goes to auto-tap; it is recorded, counted apart in the model bench, and told to him.
- **Kept:** when a working strict plan exists he is still handed that one, because a plan may be keeping a land untapped.
- **Replayed:** all 42. 39 now go through (16 with his plan, 23 set aside), including all seven lost decisions; 3 stay refused. No plan accepted before changed, over 376 games.
- **Live, scratch XMage games:** two-color plans matched in every order, with nothing cancelled, and Emry was cast at her affinity cost. Not tried: a game with a model.
- **Bench:** GPT's set ran on 103; Gemma's (`1f46de9f`, thinking off) ran on 104. OSS has not played.

Model bench: failure evidence and thinking levels (December 26; [MAGIC.md](MAGIC.md#model-bench)). **Needs a server restart; no environment number, no bridge change.** Built before freezing 103 to compare GPT, Gemma and OSS.
- **Checked:** with no thinking setting, the planner and executor requests are byte for byte the ones 103 sent, on both the local and OpenAI paths.
- **Not tried:** a live call with thinking on, whether Gemma obeys Unsloth's thinking limit, and OSS at any level.
- **Order:** GPT set, Gemma on 103, swap to OSS, OSS test game, then its set. No play changes until the bench is done; write fixes down.
- **Still missing:** recorded planner prompts can't be replayed yet. `tools/replay-decisions.mjs` covers executor decisions only, and doesn't print thinking spent.

Environment 103, "yes" to a Pact bill is never refused (December 26; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart; no bridge change.**
- **Why:** "no" loses the game anyway, so refusing "yes" for short visible mana could only turn a wrong mana count into a loss. It fired in seven games on environment 95, all lost at that upkeep.
- **The rule behind it (Brad):** an edge case failure can be acceptable, because preventing it can throw away the behavior that made it possible. Name what a guard takes away before adding one.
- **Loosen first for GPT:** the refusal to cast a Pact he can't pay for. It also blocks combo wins, protecting a win, and surviving a turn.

Environment 102, Pacts on the opponent's turn and X against affinity (December 26; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart; no bridge change.** From run `72a3d790`, 1-6 against Affinity on environment 100; Kappa Cannoneer finished five of the six losses.
- **The Pact:** refused three times on his own turns, then allowed on the Mage's turn at 20 life (`18-37-48` #23), because the guard counted a land drop and sorcery-speed cards he couldn't use before his upkeep.
- **The X:** Emry's affinity on the Mage's side made his own Indomitable Creativity "unverified", so X = 3 with three lands went through and was cancelled (`18-29-36` #75).
- **Next batch:** `e3850f47` (the same three decks against Azorius Control, Jund and Urza Tron) runs on environment 100, without 101 or 102.

Environment 101, conditional Moxen (December 26; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart; no bridge change.** Mox Amber and Mox Opal were unread, so a spell one mana short said "maybe payable".
- **Why:** in run `72a3d790`, Kappa Cannoneer was cancelled twice with five mana's worth on the table (`18-11-19` #132, #148), and Urza's Saga's token once with only a Mox Amber left (`18-04-37` #77).
- **Replayed:** games since December 23 with an untapped Mox. No cast that went through now reads "not payable". Pinnacle Emissary did, because XMage offers its warp cast with the full cost attached; the line now shows and checks the warp cost, and the payment steps owe that.
- **Not tried:** a live game. A cast that reads "not payable" is still allowed, because a cost reduction the reader misses may pay it; an activation that can't be paid is refused.
- **Also seen:** both times he could have cast the Cannoneer, and cast Tamiyo or Emry first. Nothing was built for that.

Environment 100, convoke and delve (December 26; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart.** The bridge is mage-bench `1b8584bf`, built on the desktop; the laptop has to pull both repositories and run `python scripts/build-bridge.py` before it restarts. This covers environment 99 too. The bridge pays convoke (lands first, then the weakest creatures) and delve (graveyard first, cards he can still use last), and the cast line, the plan check and the most X can be count them. In scratch games on XMage, Stoke the Flames resolved on turn 2 with one Mountain and three creatures, Murktide Regent and Treasure Cruise resolved for their colored mana, and March of the Multitudes resolved at X = 2 with every land tapped. Recorded games say little: one had a castable convoke spell and none a delve one. Not tried: a real game with Gemma choosing, and convoke or delve given by another card.

The batch started at 16:21 UTC on December 26 is a mix: environment 98's server with environment 99's bridge (`5475df84`), so improvise is paid but the cast line and the Pact pick guard are the old ones. Don't score it as environment 99. Brad had it stopped early.

Environment 99, improvise and the Pact pick (December 26; from run `01838331`, 0-6 against Affinity; [MAGIC.md](MAGIC.md#magic-table)). **Needs a server restart.** The bridge is mage-bench `5475df84`, built on the desktop; the laptop has to pull both repositories and run `python scripts/build-bridge.py` before it restarts, or the cast line will promise payments its old bridge cancels.
- **Why:** Kappa Cannoneer was cancelled 4 of 4 times with artifacts untapped, because the bridge never sent XMage's "special" payment. In `15-21-27` he cast Summoner's Pact with a way to pay (fetch Dryad Arbor), took Primeval Titan, and lost at 20 life.
- **Built, bridge:** `ImprovisePayment.java` plans mana and artifacts together. Artifacts that make no mana go first, creatures last, a Treasure is tapped instead of sacrificed unless its color is needed, and nothing is tapped unless it all pays.
- **Built, Magic Steve:** the cast line counts artifacts for improvise. While a fatal debt is owed, a library search shows what each card does to paying it and refuses the ones that can't. "Put a land from your hand" counts only with a land in hand, and a land already played this turn counts.
- **Recorded Pact games (18, December 24-26, read-only):** no errors. Three picks refused, all Primeval Titan in games he lost. No cast newly refused in a game where he went on to pay and play.
- **Live, scratch XMage games on a test jar:** Kappa Cannoneer resolved on turn 4 from four Islands and artifacts, and again on later turns. Gemma took the card that pays in each game where the pick mattered (3 of 3); playing on by himself in one of them, he cast it and put the land down.
- **Not done:** convoke and delve have the same gap in the bridge (Chord of Calling, Dig Through Time, Murktide Regent and others in his decks). Improvise granted by another card is not read.
- **Not known:** whether he wins more. The six losses also had plain misplays (Indomitable Creativity aimed at the opponent's artifacts, his own Goblin killed to "stop" Engineered Explosives).

The server ran out of memory and died seconds after starting (December 26). Not an environment change.
- **Cause:** the Stats tab and `GET /api/magic/setup-status` loaded every recorded game whole, prompts and boards included. At 334 games (3.7 GB) that passed Node's 4 GB limit.
- **Fix:** `GET /api/magic/setup-status` no longer opens games (nothing used that part), and deck stats are off (Brad: they aren't used yet). `MAGIC_DECK_STATS=on` brings them back through `readGameStats`, which keeps only the fields stats use: 119 MB and 11 seconds the first time, and the same numbers as before on 28 real games.

Environment 98, loop accounting (December 26; from run `040b41a8`; [MAGIC.md](MAGIC.md#magic-table), [D-054](DECISIONS.md)). Needs a server restart; no bridge change.
- **Why:** in 6 of 20 Golgari Sacrifice games Steve paid 10 or more life in one turn to Warren Soultrader and Gravecrawler. Twice he had Marionette Apprentice, which makes the same loop win, and sacrificed it.
- **Built:** `loops.mjs`: net change per lap (resources, life, board, counters, triggers, objective), a win worked out again at every prompt, a stop and a planning call after two laps that only cost, and one question before a combo piece is given up. Wired into moves, the planner and sequences.
- **Recorded games (December 24-26, read-only):** 36,559 decisions, no errors, about 0.1 ms each. It stops laps in 9 games: Soultrader in 6, Phoenix Fleet Airship crews that did nothing in 3 (one game has both), Glint Hawk Idol in 1. It warns in 2, both the sacrificed Apprentices. Those two are the only wins it shows.
- **Found on the way:** the first version counted cancelled activations as laps and three Treetop Villages as one loop. Fixed before any use.
- **Gemma, replayed twice each:** at both Apprentice sacrifices he picked it again 4 of 4 times, was asked, and backed out 4 of 4. At three draining turns he passed 5 of 6 times unprompted; the sixth was refused and he passed.
- **Live, scratch XMage games:** with a deck of only the combo and an opponent of 60 Mountains, Gemma ran the loop on turn 5 from 10 life to 2 (four laps, 4 life paid), then attacked for the win. An earlier game showed combo pieces were not protected during combat; they are now. With a deck that has no payoff, a scripted pilot that always repeats was stopped after two empty laps each turn and the planner got the numbers.
- **By design:** paying for Gravecrawler with lands while keeping the Treasures counts as `unclear`, not draining, so those laps are allowed; they cost 1 life per Treasure kept.
- **Not known:** whether he wins more; `laps_for` has only been used in tests; the win math reads one shape of loop (sacrifice for mana, recast from the graveyard, something that hits when things die).

Environment 97, card naming and misplaced blocks (December 26; from run `040b41a8`). Needs a server restart; no bridge change.
- **Card naming:** "Choose a nonland card name" listed 31,683 cards (440,000 tokens). All nine Phyrexian Revoker prompts failed and the runtime named "Ach! Hans, Run!". `card-names.mjs` now lists the opponent's decklist and shown cards, quotes what the naming card does, and leaves out names without an activated ability when only those can be stopped. Replayed on Gemma once each: 9 of 9 name a card the Revoker affects.
- **Blocks:** 15 of 103 block answers were refused on the first try, 9 of them to the end. Re-read by `writtenBlocks`, 14 of the 15 are accepted; the last sends one creature to block two.
- **Steven:** his seat now gets his own decklist, not Steve's.
- **Not known:** no live game yet with either fix.

Environment 96, obligations, and a slow bridge no longer ends a batch (December 26; [MAGIC.md](MAGIC.md#magic-table), [D-053](DECISIONS.md)). Needs a server restart; no bridge change.
- **Why:** in overnight run `040b41a8` Steve lost 12 games to Summoner's Pact, cast on turns 1-3 with 0-3 lands. The run then ended in game 129 of 192 because one read of the bridge got no answer in 2 seconds.
- **Built:** `obligations.mjs` (terms, joint affordability, tracker, refusals, prompt lines), wired into moves, the planner and sequences. Bridge reads are retried for about a minute; moves are never sent twice. A game that breaks under way is recorded as interrupted and the run goes on; a failed launch, or two breaks in a row, still stops it.
- **Recorded games (December 24-26, read-only):** 36,559 decisions, no errors, about 0.07 ms each. The only card refused was Summoner's Pact, in 11 games. The twelfth (`2026-12-26_07-36-10`) is `UNCERTAIN` and allowed: the Pact could find a land creature. Both Pacts he could afford stay allowed.
- **Gemma, replayed:** with `UNPAYABLE` in the prompt he still chose the Pact 2 of 2 times, and the refusal stopped it. In the `UNCERTAIN` game he cast it 2 of 2 times.
- **Live, scripted pilot, scratch XMage games:** refused on turns 1-3, allowed with four Forests, paid, and discharged only after XMage resolved the trigger; echo and cumulative upkeep followed their real costs. One game was lost by paying an echo with the mana a Pact needed the same upkeep. That is now refused, and the next game paid every Pact it took.
- **Not known:** whether he wins more; why the bridge went quiet; Gemma playing a whole game with it.

Environment 95, the environment-94 harness report (December 25; run `ec12459b`, 13 games, 6-7 against Boros Hammer; [MAGIC.md](MAGIC.md#magic-table)). Needs a server restart; no bridge change.
- **Why:** both Splinter Twin losses were won games. In `2026-12-25_19-50-04` Steve skipped a lethal attack twice (#184, #208-#209), then paid 2 life six times to redirect a creature spell that has no target, the last time at 2 life (#219-#236). In `2026-12-25_19-36-26` he tapped the Mage's permanent instead of untapping his Twinned Exarch three times (#152, #177, #212).
- **Built:** `line-facts.mjs` (life payments, dead redirects, lethal attacks, the untap combo, X = 0, Blood Moon for the planner), the convoke check in `startedCasting`, and fetch steps that accept a dual of the named type.
- **Lethal claims, checked on recorded games (December 23-25, read-only):** 37 at the attack prompt. He attacked on 35 and won all 35; the other two are the skipped ones above. The main-phase version agreed with the attack prompt on 35 of 44 turns; the other 9 were games won another way, creatures tapped or spent first, or a board he changed before combat.
- **Replayed on Gemma, 3 tries each:** untap the Exarch 9 of 9, attack with everything 6 of 6, no wasted Creativity 3 of 3 (#34; #91 answered with an uncastable Fatal Push, an older slip the retry handles).
- **Wording mattered:** the first version said "LOOP: untap..." and Gemma tapped the Mage's permanent 6 of 6 times "to break the potential loop". It now says "YOUR WINNING COMBO".
- **Live:** on a scratch XMage game with a Splinter Twin test deck, Gemma made every combo and attack choice and a script made the rest. He cast Twin on turn 4, made 20 copies in about 2.5 minutes and attacked for the win against a bot that only plays lands. Two earlier tries failed and led to fixes: he untapped the Twin enchantment instead of the Exarch (now refused, `uselessUntap`), and the lethal line went silent past 14 attackers.
- **Not known:** whether he wins more. The refusals of repeated Spellskite activations and fatal payments are tested, not seen live.

Environments 92 and 93, sequences (December 25; [MAGIC.md](MAGIC.md#magic-table), [D-052](DECISIONS.md)). Needs a server restart.
- **Built:** `steps.mjs`, `sequences.mjs`, `land-facts.mjs`, two sequence prompts, the `sequence` ledger type, hold expiry, keep-it-true goals, and glowing step trails in the Planner. `MAGIC_SEQUENCES=off` gives environment 91's planner back.
- **Receipts, checked on the 82 recorded games (read-only):** 1,482 land plays, casts and activations with a later row: 1,422 done, 77 cancelled (all five I traced were real failures), 9 unclear. No crash.
- **Goals and holds:** every refused first try from the same games, re-applied: goals refused fell from 103 to 59 of 144, holds from 40 to 33 of 40.
- **Found on live test games:** Gemma left the sequence out on 4 of the first 7 turns until the request for it moved to the end of the prompt; a good sequence was lost when its objective was refused; ops written after an early closing bracket were dropped without a word (19 of 1,971 recorded replies); and he left cracking a fetchland out of the sequence until the prompt named what it finds.
- **Environment 94 (needs a restart):** the X question for spells like Syncopate says X is the other player's bill, that 0 does nothing, and how much mana they have open; one attack declaration settles every attack step in a row.
- **Six games on 93, same three matchups:** Gemma 2-1 (one win was the bot dying to its own Summoner's Pact), GPT 1-2. Too few to compare strength.
- **Kicker plans (94):** all 6 kicked casts with a `mana_plan` in 88 recorded games were cancelled. The plan may now name the kicker's sources too, and auto-tap pays what it leaves out. Checked on live XMage with a scripted Bushwhacker deck.
- **Repeat reconsiderations (94):** 122 of 143 `strategy_reconsideration` plans in the same games repeated a broken assumption he had already been told about. It is now raised once, and again only after the board has shown it holding.
- **Not known:** whether he plays better. Run a batch, ideally one on environment 91 first as the comparison.
- **Watch for:** planning calls per turn (`totals.sequences.returns`), sequences that are only a land with a payable spell in hand, and `loop_guard` receipts.

Environment 91, the environment-90 harness report (December 25; desktop, 82 games, 26-56; [MAGIC.md](MAGIC.md#magic-table)).
- **Main finding:** 72 casts and activations were cancelled during payment, 49 of them with Quick 'n Toast (2-15). Steve was asked 372 questions about which land or color to tap, and color questions named neither the spell nor its cost. Replayed from the recordings, all 40 lost spells were payable; the other 14 attempts, 13 of them Treetop Village, were not.
- **Fixed:** the bridge solves the payment. Dead activations are refused (he had read the warning and picked them anyway 26 times). Cast-or-cycle labels from bridge bc9fe1a3 keep their cost. Five planner spellings are read.
- **Checked:** 5,133 recorded replies: 27 verdicts changed, all dead activations. 1,606 planning calls: none newly refused, refusals down from 460 to 358. The solver also played short scripted games on live XMage. They caught three things the recordings can't show: ability names XMage cuts short, one unreadable land stopping the whole plan (Eldrazi), and a spell on the stack having a new id, which had switched off the counts-colors guard.
- **Still open:** 19 skipped land drops.

Matrix save fix (December 25; code in [commander-runs.mjs](../server/magic/commander-runs.mjs), needs a server restart). The December 24 desktop matrix ended after 82 games because Windows refused one rename of its run file (EPERM; what held the file is unknown). A blocked save is now retried while the games go on. A full disk still stops the run. Check: `node --test tests/run-save-retry.test.mjs`.

Environment 90, the environment-89 harness report (December 24; 11 games, 1,278 decisions, Doran Rock 4-6 in finished games; [MAGIC.md](MAGIC.md#magic-table)).
- **Main finding:** 10 creature-removal casts while the opponent had no creature, in 6 of 11 games. Shriekmaw was cast that way 6 times (it killed his own Ohran Viper and Llanowar Elves), and Nameless Inversion was aimed at Gideon three times, then at his own Elves. No refusal marked these, so the report had missed them; `removal-without-target` now counts them.
- **Also fixed:** the attack prompt never showed how to send only some attackers; a revealed hand didn't say whose it was, and the refusal called his pick unplayable; two replies with a clear choice were refused over JSON.
- **Checked:** 5,645 recorded replies re-read: 3 verdicts changed, all from refused to what he meant. This measures the harness, not better play; only new games show that.
- **Still open:** plans hung on a strategy with no objective, goals already met, and many passes over lands' abilities he can't use (54 model calls in `2026-12-24_14-47-09`).

Play Steve page (December 24, Brad: "sitting across the table from steve … when he goes to do something stupid i can see and debug it in the moment"; [MAGIC.md](MAGIC.md)).
- **Built:** `public/play.html`, `public/js/play.js`, `public/js/play-prompt.js`, `public/js/planner-cover.js`, `server/magic/human-seat.mjs`, the `/api/play/*` routes, `tests/play-page.test.mjs`. Approved mockup: `public/mockups/play.html`. Steve's prompts didn't change, so there is no new environment number.
- **Checked:** the page against a scripted bridge covering every prompt type (1920×1080, and a crowded board at 1366×768 and 1024×768); a whole game with fake bridges in the tests; full suite 875/875.
- **Not checked:** a live game against XMage. Watch for: which stack item is on top (assumed first), the color a two-color land taps for under "I'll pick my lands", Commander, and long pauses.
- **Also:** a crash in the Game Table's ending text (`endingDetail`) is fixed.

XMage sample decks and deck colors (December 23, Brad: "bring them in a few at a time, renaming them, making sure they aren't duplicates, and classifying them correctly"; [MODERN-METAGAME.md](MODERN-METAGAME.md#xmage-sample-decks-2026-12-23)).
- **Built:** `tools/import-xmage-decks.mjs` with labels in `tools/xmage-deck-labels.json`; `deckColors` in workshop.mjs (Modern colors from spell costs: Mono-Red Kuldotha now R, Infect UG, Tron G); `tests/xmage-decks.test.mjs`.
- **Dry run on the real database (read-only):** XMage's 30 Modern files give 4 new decks; 5 duplicates; 21 not playable as shipped (short main decks, or cards the catalog lists as not legal in Modern). 
- **Classics batch:** 39 old Standard decks from Decks to Beat and the Pro Tour / Worlds Top 8s in `tools/xmage-deck-labels-classics.json`; the tool now walks subfolders and only writes decks that have a label.
- **Written 2026-12-23 at Brad's go-ahead ("Import all 43"):** 4 Modern + 39 classics, after copies `data/backups/steve-before-xmage-decks-2026-12-24T00-54-26-323Z.db` and `…T00-54-29-843Z.db`. The live server lists 95 Modern decks (24 aggro, 17 midrange, 16 control, 13 combo, 13 tempo, 10 ramp, 2 unlabeled). Every imported deck carries `source.kind: "xmage_sample"`.
- **Unlabeled seeds still open:** "White-Black-Red Burn - Phillip Gorz" (plays UBR by cost) and "Eldrazi" have no archetype.

Harness report, step A (December 23, Brad: four buckets, opportunities apart from incidents, causal chains, symptom apart from cause, engineering cards; [MAGIC.md](MAGIC.md#harness-report)).
- **Built:** `server/magic/harness-report.mjs` (`buildReport`, `reportMarkdown`, `listGames`), 14 new audit rules, `tests/harness-report.test.mjs`. Full suite 800/800. Not committed.
- **Checked on real games (read-only):** gauntlet: 69 unused main phases (31 suspected, 34 strategic), 8 missed land drops (matches the hand count); all 37 environment 79–80 games: 3,010 decisions in about 3 s. The roulette game shows Ragavan's dash refused 26 times as one execution incident, a live bug to fix.
- **Couldn't check:** the December 20 audit table (its games are gone from `data/magic/games`).
- **Step B built (same day):** `Harness Report.bat` (double-click, or drop a laptop export zip on it), `tools/harness-report.mjs`, intake into `data/magic/imports/` ([MAGIC.md](MAGIC.md#harness-report)). The audit library moved to `server/magic/harness-audit.mjs`; `tools/harness-audit.mjs` is its command line. Checked: all 37 local games in 2 s; a real run export (roulette, 2 games) imported into a scratch folder and reported with its source. Suite 805/805. Not committed. The `.bat` itself was not double-clicked.
- **Step C built (same day):** Laboratory → 🔧 Harness report, with label review written to `data/magic/harness-review.json` and zip import from the page. Checked in the browser on the live server: 37 games in about 6 s (worker thread), 496 items to review, a label saved, shown under Labelled, then cleared (the empty labels file it left was removed). Suite 807/807. Not committed. Not checked: the page's zip import (the same intake is tested), and Inspect from a problem card.

Environment 89, mana sources on cast lines (December 24, the environment-88 matrix's harness report; 11 games, 1,456 decisions; [MAGIC.md](MAGIC.md#magic-table)). Cast lines ignored Gemstone Mine, Horizon Canopy and mana creatures, then said "not payable". In `2026-12-24_12-37-01` Steve passed on a turn-one Birds of Paradise with Gemstone Mine untapped, then on Nameless Inversion for 13 decisions. Replayed over 270 recorded cast options, 110 of 118 "not payable" lines now read payable; the other 8 are Shriekmaw, offered for its evoke cost. Treetop Village activated again while already on the stack, or payable only by tapping itself (the bridge refuses that), now says so: the source of the 17 `bridge-mana_no_source` incidents. Known and not changed: after such a cancel the bridge also leaves that land out of auto-tap (`failedManaCast`). Not live until a restart.

Also in environment 89: each blocker's line says what it can and can't block (6 ground-on-flyer blocks in 11 games; one lost its block entirely), and the planner reads slips whose meaning is fixed ([MAGIC.md](MAGIC.md#magic-table)). Replaying the first reply of all 213 recorded planning calls, refused ops fell from 136 to 64 and replies with nothing refused rose from 143 to 166. That measures admission, not better plans. Still refused on purpose: goals already met, "close" (which ending is his call; the refusal now names the three), a hold with no release, and a named permanent of his own that isn't there. The next report should show whether plans get better.

Environment 88, the environment-87 harness report (December 23; 3 Eldrazi games, 347 decisions; [MAGIC.md](MAGIC.md#magic-table)). Payment held: no bridge "no mana source" cancels (5 in environment 83), and the environment-85 refusal steered Thought-Knot Seer to Temple's {C}{C} on the retry (#37). Two reply shapes now read as meant: the right trample assignment written as JSON inside "choice" (refused twice, then forced, `2026-12-24_02-30-28` #47 and #73), and "blockers": "no" with "choice": "no" (`2026-12-24_02-24-49` #109). The rest is planner shape slips (15 incidents, mostly repaired) and two flying blocks the harness refused correctly.

Environment 87, restricted mana on cast lines (December 23, Brad: "he keeps saying he lacks red mana, but he can use the cavern of souls … and the courtyard"; [MAGIC.md](MAGIC.md#magic-table)). In game `2026-12-24_02-19-19` every Eldrazi Linebreaker {1}{C}{R} read "not payable … missing {R}" with Cavern of Souls and Secluded Courtyard on Eldrazi untapped, and Steve passed with three in hand. Cast lines and MANA AVAILABLE now judge each land's restricted mana against that card; replayed on decisions 15, 32, 38 and 45, Linebreaker reads payable and Lightning Bolt still missing {R}. Not live until a restart.

Environment 85, payment gaps from the environment-83 harness report (December 23; [MAGIC.md](MAGIC.md#magic-table)). The report on 4 Eldrazi games: kicker answers were right every time (environment 83 held), but the bridge cancelled 5 casts for "no mana source". Three traced: two Unclaimed Territories made every mana mode "unverified" (same-name lands), and Steve tapped both for colored mana a {1}{C} Battlemage couldn't use; X = 2 on Kozilek's Command and X = 1 on Chalice with too few lands went through because It That Heralds the End's "mana value 7 or greater" discount marked every cost uncertain. Replayed after the fix, all three are refused with the reason and the answer that works. Not live yet (the batch is still running on 83).

Narration prototype (December 23, for streaming; [MAGIC.md](MAGIC.md#action-voice)): the action voice's 💭 Say why adds Steve's reason to each confirmed move, attached by decision number (Brad's requirement, so retries, cancelled casts and triggers can't cross reasons) with a turn-bounded queue. Replaying game `2026-12-24_01-44-06` through it: 15 moves spoken with their own reasons, 2 never confirmed and dropped. Also fixed: "My turn" repeated with every history chunk (8 times in one turn), and the voice panel opening under the sidebar. Robot voice for now; the voice is one `say` function, so a GPT or local voice replaces only that. Not seen in a live game yet.

Environment 83, one payment context (December 23, from Wastescape Battlemage in game `2026-12-24_01-09-18`; [MAGIC.md](MAGIC.md#magic-table)). Replaying that game's recorded decisions 16–44 through the new code: all four kicked-cast attempts are refused at "Pay Kicker {G}?" with the total and the missing {G}; every Temple and Courtyard mode states whether it keeps the spell payable; Courtyard's any-color mana is named as unusable for a non-Drone; and the creature-type question lists Eldrazi 29 first with `{"text": "Eldrazi"}`. The bridge's deck-type trim matched XMage's labels, which carry "(me)" for types the player holds, so it dropped exactly those (Eldrazi here); it now matches the type name too. That bridge fix is mage-bench `60194fc5`, built as `mage-bench-bridge-60194fc5ba33-e8b1a289ff8d9310.jar` (Java tests passed). Multikicker accumulation is tested on a synthetic ask; XMage's real multikicker wording is unverified. Suite passes; no live game yet.

Environment 82, the harness report's environment-80 tickets (December 23; [MAGIC.md](MAGIC.md#magic-table)): ten planner and move fixes, each from a recorded case. Gemma's recorded first-try planning replies from the two environment-80 games, fed through the new code: 7 of 13 refused calls now go through. Suite 811/811. Not committed; no live game yet.

Environment 81, the dash loop (December 23, from the harness report; [MAGIC.md](MAGIC.md#magic-table)). A choose-choice question no longer offers a pass the bridge can't send, and pay notes count floating mana. Replaying decision 276 of `2026-12-23_22-39-11` on Gemma: with only the pass fix, 5 of 6 arms still answered "no" (refused before the bridge now); with the floating-mana note too, 6 of 6 picked dash ("the opponent is at 2 life", haste). Not yet seen in a live game.

Run Setup redesign (December 23, Brad: "redesign it around what we can do currently and want to add"). Every run is a list of (Steve deck, opponent deck) pairings: Single game, Batch, Gauntlet, Roulette, Matrix, best of N or N games, Repeat until stopped, a summary bar, a win-rate grid and 📦 Export ([MAGIC.md](MAGIC.md#run-setup)).
- **Built:** `startPairings` / `playPairings` replace the gauntlet path; `public/js/run-setup.js` and `css/table/run-setup.css` replace `commander-setup.js` and `gauntlet.css`; export zips a run with Windows `tar.exe`; `/api/commander` POST bodies may be 32 KB. Mockup kept at `public/mockups/run-setup.html`. Full suite 795/795.
- **Checked live:** the screen loads the real runs (the Jund gauntlet's grid reads 6–11, 35%); the gauntlet's export downloaded as a 15 MB zip of its run file and 17 game folders; a Gemma roulette (Jund and Boros Energy vs. Izzet Tempo, Bo1, clean benchmark) started from the new screen.
- **Dropped:** "Mirror Steve's deck" (put the same deck in both lanes), the pod's hand-picked seats 3 and 4 (dealt at random), recent-deck trays, commander hover text in Setup.
- **Not verified:** Repeat until stopped on a live run; Matrix and pods from the new screen live.

Prompts for a small model (December 23, Brad, environment 80). From the Jund gauntlet (run `23ecb5ca`, Gemma, 6 of 17 games won, 2 of 7 matches): 77 main-phase passes with a castable sorcery-speed spell, 21 of them "one untapped land, no mana" with a Swamp, Blood Crypt or Urza's Saga untapped; all 56 policies he wrote were holds (49 hold, 5 protect, 2 defend), several made at turn-1 planning before his land drop, when TURN FEASIBILITY called everything unpayable (it ignores what a fetchland in hand finds); 8 missed land drops; mulliganed hands read as turn-1 draws.
- **Built:** reason-first replies (`why` before `choice`, `think` before `ops`), a payability note on every cast option and a line naming what each untapped land makes, DECISION moved above the legal choices without its Life line, RULES scoped to the battlefield, stack and choices, SEQUENCING only while a line is set, the sideboard only when a card reaches outside the game, opening hands out of the history, planning headers and bullets ([MAGIC.md](MAGIC.md)). Full suite 793/793.
- **Found:** Magic calls hard-code thinking off (`server/index.mjs`), so the cockpit's Thinking setting never reached him. Thinking on, replayed: every call spent the 4,096-token cap and returned no answer.
- **Replay (scratch, `prompt-replay.mjs`, the 77 bad passes and 24 right passes):** recorded prompts as they were, Gemma passed again on 75 of 77 (16 "no mana") and on all 24 controls. The think-first, trimmed and environment-80 arms were still running at commit.
- **Not done:** the TURN FEASIBILITY fix for fetchlands at turn-1 planning (a separate cause of the holds); a live environment-80 game.

Gauntlet (December 23, Brad). Back to two-player Modern: Gemma on Jund against Hardened Scales, Izzet Tempo, Mardu Energy, Hammer Time, Red Deck Wins / Burn, Esper Control, Dredge and Eldrazi Ramp, two out of three, memory ignored (Benchmark, Deck memory Empty) while the harness still exposes issues. Clean games may be extracted from later.
- **Built:** the gauntlet in Setup and the batch runner ([MAGIC.md](MAGIC.md#run-setup)). Tests 789/789.
- **Live check:** run `79ccc3b3` (Jund vs. Hardened Scales and Izzet Tempo, best of 1, Gemma, benchmark, memory empty) seated game `18-49-59` with the right decks, then was stopped: the match recorded `undecided` with one interrupted game, the second `pending`. No gauntlet has played to the end live.

One bridge (December 23, Brad, [D-051](DECISIONS.md#d-051-the-bridge-is-one-branch-of-the-fork-not-an-overlay)).
- **Built:** branch `magic-steve` on Bradsadevnow/mage-bench (13 commits on `82733b26`, head `1b694f93`), `scripts/build-bridge.py`, one launcher for every table, records stamped with jar, commit and SHA-256. The overlay builder, `docs/patches` and `scripts/bridge-src` are gone.
- **Reconciled:** no patch conflicted in intent; the bridge's own test stand-in lacked the loop guard's `guardPrompt`, and two methods were dead (`snapshotGameStateForRead`, `logLoopDetected`). The overlay never compiled the bridge's tests or ran its lint, so none of that showed. Plain two-player tables had been running the checkout's stock classes without any patch; they now run the same jar.
- **Proved:** disassembled, all 123 bridge classes match the old runtime (stock classes plus overlay `0e465ad7`) except the two dead methods. Bridge tests 108/108, PMD clean, Magic Steve 786/786.
- **Live launches (benchmark, stopped early):** plain duel `17-15-56` (Terra), four-player pods `17-11-58` and `17-18-06`, Commander duel `17-19-58`, Steve vs. Steven `17-25-54` (+`-1`). Each stamped `mage-bench-bridge-1b694f93d0d1-74f6b6629f9b7e2f.jar`, verified, no bridge errors; the mulligan showed `"yes" = Mulligan. "no" = Keep.`. Failed starts `17-11-20` (a `\r` in `current`, fixed) and `17-21-57` (Steve's bridge was handed the stopped duel; see below).
- **Rollback:** `C:/Users/bradl/dev/bridge-rollback-2026-12-23` (ROLLBACK.md there).
- **Found, then fixed:** stopping a game left XMage's CPU seats playing it, and a quick re-deal could hand the new bridge that game (`17-21-57`); enough of them ran XMage out of heap (12:23:51). Stop did not end a Steve vs. Steven game while one seat waited on the other.
- **Stop fix (bridge `dfca5481`, jar `mage-bench-bridge-dfca54814ee3-f5bb8050d01d005f.jar`):** the bridge's `close_table` removes the table it created, and Stop calls it first; XMage ends the game. A bridge call that fails after Stop is the stop. Live (benchmark): pod `18-04-43` (GPT) ended in XMage 23 s after Stop and recorded `stopped`; Steve vs. Steven `18-13-56` (+`-1`) ended in 5 s with both seats `stopped`; Gemma pod `18-16-56` ended in XMage 27 s after Stop. Earlier tries `18-09-12` and `18-11-19` show the two intermediate failures (a seat's call failing as the bridge shut down) the fix now covers. Bridge 109/109, Magic Steve 787/787.
- **Not verified live:** the bridge's start-up removal of leftover tables. In `18-15-23` I killed the bridge to leave one, but the next deal restarted XMage after the failed game, which cleared it first.

Slaughter the Strong (December 23, Brad, [D-050](DECISIONS.md#d-050-xmages-own-button-labels-reach-steve-and-a-keep-pick-is-one-answer)).
- **Why.** Env-78 batch game 2 (`2026-12-23_16-16-50`), round 7: his own Slaughter (his six creatures were total power 4, all keepable) sacrificed all six. He answered "no" at the first pick, then "yes" to a bare "Creature selection", which in XMage means End the selection. All 5 recorded Slaughters lost his board (3 by "no", 2 by picking one creature 15 times, which toggles it).
- **Built (environment 79):** bridge fields `yes_label`/`no_label`/`detail`, the labels in the prompt, keep-pick facts and the `{"keep": [...]}` answer run by the table. Full suite 786/786.
- **Bridge lesson.** The first build compiled the two files into mage-bench's `target/classes`; the overlay jar's older `ActionResult` shadowed the new one, `NoSuchFieldError` killed `bridge-processor-Steve` at the first mulligan, and game `2026-12-23_16-41-00` hung at seating. That led to D-051.
- **Not verified in play yet:** a live Slaughter.

Combat facts and a current read (December 23, Brad, [D-049](DECISIONS.md#d-049-combat-is-stated-as-facts-and-requests-are-classified-by-structure)).
- **Why.** Env-77 batch game 1 (`15-19-45`), turn 10: Felothar chump-blocked a 5/6. The env-77 batch was stopped after it: the replay had already shown the mulligan gain.
- **Built (environment 78):** multiplayer block facts, `request-kind.mjs`, the commander tax fix, drift beside each read and the `table_read_stale` trigger. Full suite 782/782.
- **Not verified in play yet:** how often `table_read_stale` fires and what it costs in planning time; whether Gemma uses the block facts.

Mulligans (December 23, Brad, [D-048](DECISIONS.md#d-048-mulligan-economics-live-in-the-harness-and-mulligan-beliefs-need-a-keep-rule)).
- **Why.** Overnight batch (`2026-12-23_01-54-14` to `13-37-19`, Gemma): kept hands of 3, 4, 4 and 3 cards; he sent back Plains + Overgrown Farmland + Sol Ring and 4 lands + Sol Ring + Felothar on turn 3. Batch game 3 (`01-59-59`) hung 11 hours at TevalMage3's begin combat (XMage AI) and was recorded as `player_dead` with Steve at 32.
- **Built:** environment 76 (MULLIGAN section, turn-by-turn opening mana), the extraction fixes and coverage note, two starter-interview questions. #398 retired after snapshot `before retiring 398` (revision 215).
- **Answer key** for all 43 recorded Abzan mulligans (K/M/E, my judgment, for Brad to check): recorded play 11/13 clear calls right before the re-extract, 9/19 after, 12 wrong mulligans and no wrong keeps.
- **Not run yet:** the four-way replay (`magic-steve-experiments/mulligan-replay-2026-12-23/run.mjs`), which needs Gemma free. Recall rerun in the sandbox matches the recorded list in 33/43 decisions (all post-D-045 games; the older ones differ only in non-mulligan filler).
- **Replay run (same 33 Gemma-extracted beliefs for both models, 3 repeats, clear calls right of 96):** Gemma original 56, harness 72, beliefs 15, both 53; Terra original 55, harness 76, beliefs 50, both 67. Always-keep scores 81 on this key. The extra beliefs hurt both models (Gemma far more), every model mulligans 1-land 3–4 card hands, and no configuration made a bad keep except Gemma's harness run (6). Further arms: harness with no recall, Gemma 93 and Terra 95 (all five bad hands mulliganed, no bad keeps); harness plus 5 consolidated beliefs from Steve's guide, Gemma 81 and Terra 73; no harness, no recall, Gemma 51 and Terra 69. Every belief set lowers both models; the 33-belief set hurts Gemma far more. The remaining misses are 1-land 3–4 card hands, the most debatable labels, and some disagreements are between the answer key and Steve's own guide (four lands with too little development). Files: `results-*.json` and `.prompts.json` in the replay folder. Architecture changes wait on Brad.
- **Known limit:** the coverage note is a word check; the live set passes "weakest keep" only through #312's "acceptable".
- **Full suite:** 779/779.

Card tags from a lesson's own wording (December 22, Brad, [D-047](DECISIONS.md#d-047-a-memory-is-tagged-only-with-cards-its-wording-names)).
- **Why.** In `2026-12-23_01-28-53_knowledge` (Gemma 4 12B, lost turn 8 to KaaliaMage2's flyers) lesson #463 (memory #419, "deploy the cheap blockers…") never came up although `behind_on_board` + `life_falling` held from decision #135: it was tagged Arboreal Grazer from its quote, and Grazer was never in view.
- **Built:** extraction tags only cards named in the fact; the matcher knows legends' short names ("Felothar", "Baldin"); a no-card memory with conditions joins the procedure lane and is gated by its conditions.
- **Real data:** snapshot `before card tag repair`, then 21 memories lost tags their wording doesn't name (deck revision 214). #341 ("Wall of Lim_Limbs") kept its tag as a typo of the card.
- **Replay** of the game's 69 recalls on a sandbox copy, revision 213 vs 214: #419 comes up at 39 decisions from #135; brew memories #292 and #382 (removal held for real threats) join once at #84; #316 dropped once. The block at #151 still shows nothing (#419 is priority-only, #422 needs `low_life`).
- **Seen in that game, not fixed:** the Table read's opponent opinions are rewritten only at planning calls (last at #130, while Kaalia went 39→69 life and 15→24 power); Gemma called ObMage3 the immediate threat and said Kaalia was "on her turn" during Ob's turn, from a correct board.
- **Full suite:** 772/772.

Trajectory conditions, turn evidence, reflection budget (December 22, Brad, [D-046](DECISIONS.md#d-046-trajectory-conditions-complete-turn-evidence-and-reflection-by-budget)).
- **Why.** On GPT the Felothar game's reflection named the snowball but couldn't judge alternatives; lesson #446 used `low_life`; support #445 would have narrowed brew memory #255; 6 of 11 moments were held out by a cancelled-cast flag (the limit was 8, not 3 as first reported).
- **Also fixed:** the Workshop route never accepted `learn`, `reprocess` or `learn_all`, so those card buttons always failed.
- **Real data so far:** brew re-extracted (166 memories, the original 37 retired with receipts, deck revision 206, snapshot `before-retiring-old-brew`); the chat brain is on GPT.
- **Fixed while reprocessing:** a commander cast read as "activated Felothar"; GPT invented a lesson category, dropping the two snowball lessons; plan and life-trend moments had no turn records.
- **Reprocess runs (GPT):** #445–447 and #448–450 superseded; #451–457 were waiting. Brad's read: support/conditions splits work, reject #452 and #454 (they'd narrow brew memories #255 and #301 to losing positions).
- **Then:** with turn records everywhere, all 6 reflections judged the passive opening a mistake, but GPT filed lessons #458 and #460 as corrections of brew memories #301 and #399. Game lessons can no longer correct; they are saved as new.
- **Result:** the last reprocess gave 4 new lessons (#463–466), none correcting a memory; #463 is conditioned on `life_falling`. Waiting for review. The chat brain is on GPT.
- **Full suite:** 770/770.

Defense moments, visible meaning search, and memory applicability (December 22, Brad, [D-045](DECISIONS.md#d-045-memories-carry-structured-applicability-meaning-ranks-applicability-decides-eligibility)).
- **Why.** In `2026-12-22_17-05-04_knowledge` (Gemma 4 12B, pod) EdgarMage2's board outgrew his from turn 3 and he died on turn 8. Recall showed the same 17 brew memories at all 34 decisions on words alone (no embedding model in the fork). The bridge also cancelled his turn-5 and turn-7 casts (`mana_no_source`).
- **Built:** `board_gap`, `under_attack`, `damage_taken` moments; meaning status in Recall tuning and in every recall row; background indexing; `applicability_json` on proposals and memories, checked before ranking.
- **Checked read-only on that game:** the gap opens on turn 3 (creatures 2→10, power 4→20, life 40→7); the turn-8 block lost 32 life; one episode for Edgar's side.
- **Copied** `data/embedding-model` from the main Steve (git-ignored).
- **Next:** snapshot, then re-extract the Abzan brew (exchange 135, 37 memories, extracted by GPT) so its memories get conditions; then Reprocess → Redo from key moments on the game.
- **Full suite:** 765/765, including the real-model retrieval test.

One learning lifecycle for every game (December 22, Brad, [D-044](DECISIONS.md#d-044-every-finished-game-goes-through-one-learning-lifecycle-and-belief-changes-wait-for-review)). Not committed.
- **Why.** Game 1 of the overnight Felothar batch (`2026-12-22_01-39-31_knowledge`) was extracted without reflection. Gemma made 3 candidates, all rejected, too specific, in mixed first and third person. The audit ([notes](../notes/2026-12-22-game-to-memory-audit.md)) found seven-odd paths from a game to a memory.
- **Built:**
  - one runner with `learning.json` per game
  - a commit gate (`committed_jobs`)
  - persona-free plain-rule lessons
  - sleep rules for reviewed lessons
  - knowledge proposals with Approve/Reject in the Knowledge Library
  - Learn, Resume, Reprocess and Learn from all on Workshop game cards
- **Real bugs found by the new tests:**
  - A learn result read "running" after it finished.
  - The revision log refused the new `attach`/`promote` ops. Startup now widens the old table in place, keeping its rows.
  - One evidence ref counted twice when two ops ordered its fields differently.
  - Sleep treated every chat memory as a locked lesson, because evidence status defaults to `untested_hypothesis`.
- **Not yet tried on real data or in the browser.** The UI was checked with `node --check` only.
- **Next for Brad:** restart. In the Workshop, press **✨ Learn from this game** on the Felothar game. Then review its lessons, and any proposed changes in the Knowledge Library. The Urza Tron game (`2026-12-21_13-53-05`) stays pinned for later.
- **Full suite:** 756/756.

The Urza Tron Bridge grind, ready to reflect on (December 22, Brad). Game `2026-12-21_13-53-05` (GPT, environment 58) beat Death's Shadow on turn 20 at 2 life.
- **What he did:**
  - Karn wished for Ensnaring Bridge on turn 4, empty-handed at 17 life (#130–135).
  - Kozilek's Command exiled the Phoenixes and their graveyard copies twice (#166, #191).
  - Walking Ballista for X=6 took the opponent to 8 (#232).
  - Death's Shadow's own fetches and shocks finished it.
- **The misread.** From turn 6 he kept 2 cards in hand "for Bridge" (#178, #222), but the Bridge stops power greater than hand size. The 2/2 Phoenixes hit him on turns 4, 5, 14 and 15 (life 17 → 2). On every turn he held 0–1 cards, everything was held back.
- **The old note.** It repeated the misread and credited it to Brad's coaching, though the game has no coaching record.
- **Built:**
  - A lock detector (`attack_lock` in moments.mjs) lays the turn-by-turn facts out for him.
  - A game with an old note can now be reflected on.
- **The game:** it was moved back from `data/magic/archive/2026-12-22-before-overnight/games/` into `data/magic/games/` with Brad's approval. It is listed under Urza Tron, unfiled.
- **Next for Brad:** restart, then **Ask Steve to reflect on the game** in Urza Tron.
- **Full suite:** 752/752.

Postgame redesign, step 1: the evidence layer (December 22, Brad). Brad is unhappy with how games are saved and reflected on.
- **The problem:**
  - A filed game keeps XMage's event lines and his moves but drops every board and life total.
  - The postgame is one open question.
  - Extraction may only quote Steve's reasons, so his misreads are evidence and the board facts that disprove them aren't.
- **The design (Brad's five points):**
  - Detection surfaces evidence and never concludes. Offensive windows are graded `confirmed`, `apparent` or `investigate`, with their unknowns.
  - Positive moments are found as well as failures.
  - Related moments group into episodes.
  - Contamination is marked per decision and nothing is dropped.
  - Evidence stays apart from interpretation: facts in the evidence file, Steve's reflection stored separately and pointing at moment ids, and each lesson citing both.
- **Built:** `server/magic/moments.mjs` with `tests/moments.test.mjs` (7 tests).
- **Filing fixes:**
  - Plans no longer render "assess undefined" (threat reads now say "read X as a low threat").
  - A pod game's title and result name every opponent.
- **Checked:**
  - On the 11 games of December 22, every lesson in [the overnight lessons note](../notes/2026-12-22-overnight-lessons.md) surfaces as a moment: #286 "apparent", the crack-back deaths, the quiet turns, both Slaughters, Expel killing the Tree, the Tree and Assault Formation engines, and 22 → 71 → 152 and 40 → 64.
  - Games `02-04-10` and `04-46-40` are marked as failed.
  - The full suite passes, 745/745.
- **Step 2 built the same day:** `server/magic/reflection.mjs` and `tests/reflection.test.mjs` (6 tests, one end to end in a sandbox database: file, reflect, append, extract, approve). In the Workshop, **Ask Steve to reflect on the game** writes `moments.json` and `reflections.json`, adds each moment and his reflection to the filed game, and writes the note from them. Extraction of a reflected game keeps only lessons citing an unmarked moment plus his reflection ([D-043](DECISIONS.md)).
- **Tightened after a dry run on copies of games 4 and 6:**
  - Attackers no longer tie moments into episodes; the commander attacks in most of them.
  - Plans completed within a turn are left out.
  - Game 6 reflects on the Tree episode first (the plan, then the swaps 28 → 22 → 71 with his reason).
- **Not verified:**
  - No real model reflection has run yet; the dry run used a stand-in model, to leave the local model to Brad's game.
  - The renamed button hasn't been clicked.
- **To try next:** last night's filed games (exchanges 136–146) are unextracted, so the button can reflect on them. Games `02-04-10` and `04-46-40` have only marked moments.
- **Full suite:** 751/751.

Environment 75, what each answer does (December 22, Brad). This builds the four harness fixes from the overnight batch below. Each new line states facts only, and a test guards each against advice wording ("should", "best", "choose N").
- **The command-zone question** gives the recast cost and tax, and that a graveyard commander can't be cast.
- **Slaughter the Strong** counts each player's creatures and total power on the cast. Its keep-pick says that unpicked creatures are sacrificed, and that finishing with none picked sacrifices all of his.
- **Expel the Interlopers** lists, for each range of numbers, what it destroys on every side.
- **A spell payable only through a filter land** (Sungrass Prairie) says the harness can't pay that way yet. The line stays quiet if any other mana source is untapped, since payment can't be judged then. Paying through filter lands remains a separate mana-engine item.
- **Checked:**
  - Replayed against `02-04-10` #155, `01-39-31` #242/#244/#246, `04-07-27` #397 and `03-44-54` #121/#160; every count was checked against the recorded board.
  - In the `03-44-54` replay, Betor and Seedborn Muse get the filter-land line too: neither is payable without Sungrass Prairie.
  - The full suite passes, 738/738.
  - Not seen in a live game yet.
- **Next:** environment 76, knowledge delivery. The planner gets deck beliefs, card-less beliefs can be recalled, and opening-game beliefs expire. Acceptance: m249 surfaces when relevant, m232 drops out after the early turns, and the beliefs are checked in the planner's actual prompt text.

First learning loop, overnight batch (December 22, Brad). The run was Abzan Armor (Felothar) on Gemma 4 12B, Autonomous, against the same pod each game (EzuriMage1, AnjeMage2, KalamaxMage3), with deck memory revision 37 (37 beliefs from a GPT starter interview, 9 tracked hypotheses). Before it, game history was archived to `data/magic/archive/2026-12-22-before-overnight/` and filed games, proposals and chat were cleared; the snapshot is `2026-12-22T01-20-01-378Z-before-overnight-reset`. Result: 1 win, 7 losses, 2 harness failures. Filed games are exchanges 136–145.
- **Harness failures, keep out of lessons.** Game `02-04-10` (exchange 137): XMage sent nothing for exactly an hour after KalamaxMage3 cast Ravenous Gigantotherium, then reported Steve dead at 34 life and "Steve has reconnected". Game `04-46-40` (exchange 143): the bridge's client stopped mid-turn (`clientRunning=false`, nobody dead) without XMage's GAME_OVER, and game 9's launch had to restart the XMage server.
- **Fixed in environment 75: the command-zone question.** At #155 of `02-04-10` he answered no to "Move Felothar the Steadfast to the command zone…?", believing a commander moves there only when cast, and lost his commander for the game.
- **Fix: the command-zone question, again.** At #246 of `01-39-31` he kept Felothar in the graveyard a second time ("moving it to the command zone increases its casting cost").
- **Fix: "up to … total power 4 or less" selection.** At #244 of `01-39-31` (Slaughter the Strong, at 74 life) he answered no, meaning to keep all four creatures, and lost Felothar. He also misread the card as wiping only EzuriMage1.
- **Fix: a white double-pip cast that fell apart.** In `03-44-54` (#121–123, #160–162) he chose Indomitable Ancients ({2}{W}{W}) on two turns, and each time the cast died at "Choose which mana to produce from Woodland Cemetery"; he died with it, Seedborn Muse and Betor in hand on 7 lands.
- **Close losses, his decisions.** `03-26-49` #286: EzuriMage1 at 3 life with every creature tapped, and he held back Felothar (5 damage) "to block". `03-12-33` #240: at 13 life he attacked with everything (claiming Felothar gives his Insects flying) and died to KalamaxMage3's 16 tokens. `04-55-49` T7: at 7 life he spent {G} letting Wall of Roots attack instead of casting Sylvan Caryatid.
- **The win (`04-07-27`).** The winning line was Tree of Redemption, which no belief or hypothesis names. From his turn 10 he swapped life with its toughness each turn (26 → 82 → 152), while Canopy Gargantuan and Indulging Patrician under Assault Formation finished EzuriMage1 and KalamaxMage3. AnjeMage2 died to the others. Misplays inside it: the Tree's swap taps it, so the "201 damage" Tree never attacked (at #340–352 he activated Assault Formation five times after attackers were declared). Expel the Interlopers (#397) on 9 destroyed only his own 733/804 Tree, with every KalamaxMage3 creature at power 4 or less.
- **Hypotheses can't be judged yet.** The probes count all 10 games, the two harness failures included. Most cards were drawn in 1–3 games: Tower Defense cast once, Overgrown Battlement twice, Axebane Guardian, Wingmantle Chaplain, Will of the Abzan and Colfenor's Urn once each, Reunion of the House never. Felothar was cast in 7 games, median turn 5.
- **Fix: the Commander planner gets no deck memory.** `play.mjs` skips memory recall for Commander planning (the environment 22 boundary: "never experiential deck memories"). The library is empty, so the 37 beliefs reached only single decisions. Brad means to revoke that boundary.
- **Fix: beliefs that can't be recalled.** 6 of 37 were never shown. m249 (the four-player threat read), m250 and m222/224/225/227 sit in the entity lane, which needs a named card on the board, and they name none (`no_visible_entity_match`).
- **Fix: one belief shown everywhere.** m232 ("turns 1–3 should prioritize land drops…") was shown in all 1,117 recalls, 482 of them at his turn 9 or later. In 916 of 1,117 recalls the set was identical to the previous decision's.
- **Fix: the header.** The block reads "Things you remember from past games:" while every belief is from the brew interview, untested in play.

Pod seat cleanup (December 22, Brad). The four-player seats had three scroll boxes each and clipped cards.
- **The new layout.** Each seat now shows its command zone, then small land-sized tiles bunched by type with copies stacked. The ×N count is a bright pink-gold pill.
- **Geared creatures.** A creature wearing an aura or equipment keeps its full card, with the gear fanned behind it. Equipment is grouped for the pod board only, so the duel table is unchanged.
- **Drawers.** Lands, Graveyard and Exile are drawer chips; open, each floats as a tray over the field, one per seat.
- **Checked.** In the crowded preview, read-only: names readable, Steve's board on one row, trays not displacing the field. Not checked with a live game.

Environment 74, two fixes (December 22, Brad). `2026-12-22_00-37-24_knowledge` (environment 72, GPT) was stopped with Steve at 9 life against YshtolaMage1 at 70.
- **The repeated-pass note misfired.** It counted priority windows ("Play instants and activated abilities"), so it fired through YshtolaMage1's whole turn 8 (#250–#259). At #430, after it, he activated Tyrite Sanctum on Y'shtola herself and gave her commander a counter. Now it counts only a non-priority prompt back in the same step with the same stack, and asks him to choose only if an option is acceptable.
- **The whom-to-attack line never fired.** He declared attackers as `{"attackers": "p6,p156"}`, which the tracker didn't read. Now it does.
- **Worked.** The mulligan land line (a 3-land keep), and read checks in 14 of 63 planning calls, each answered with fresh assessments.
- **Checked.** Both fixes against this game's records and the Jaspera loop from `2026-12-21_23-34-54`.

Environment 73 and the pod command zone (December 22, Brad). In `2026-12-22_00-37-24_knowledge` (environment 72, GPT), Steve built a huge board after Calamity of the Titans.
- **The Vault.** At #375 he activated Perilous Vault "to clear Y'shtola's board". It exiled all nonland permanents: his 11 (Zhulodok 9/6, a 5/5 with Kaldra Compleat, his engines) went with her 14, and his reasoning never mentioned his side.
- **The fix.** A spell or ability that exiles, destroys or returns all or each permanent of a type now counts both sides: how many of his, the biggest first, and each live opponent's. One limited to opponents' permanents says nothing. Calamity's mana-value condition is stated but not resolved.
- **The command zone.** The cockpit's pod board never drew the command zone. Each seat now shows a crowned, glowing Command slot first in its field, with the tax.
- **Checked.** Re-rendering #375 and #188 from the record, and the pod sample in the browser.

Environment 72, becoming a copy (December 22, Brad). In `2026-12-22_00-20-39_knowledge` (environment 69), Steve misread Mirage Mirror ("{2}: {this} becomes a copy of target … until end of turn").
- **What he did.** He read it as making "a second artifact" for Metalwork Colossus. At #166–#173 he stacked three activations on Forge of Heroes for 6 mana, and a fourth failed for lack of mana. At #185 and #196 he spent two more on opponents' turns.
- **The fix.** The activation now says it changes the Mirror itself and makes nothing new; while it copies a non-artifact, it isn't an artifact. The target pick says the same, and copy activations already on the stack are counted by target.
- **Checked.** Re-rendering #166, #167, #169, #172 and #186 from the record.

Environment 71, the hand and the read plainly (December 22, Brad). Steve died in `2026-12-22_00-06-58_knowledge` (environment 69).
- **The keep.** At #1, on a free mulligan, he kept a one-land hand: Arch of Orazca and six spells costing 3 to 7. He wrote "a solid mana base", stayed on three lands into round 5, and lost his only blockers early.
- **What the prompt showed.** The opening-hand section said "Lands in hand: 1", then listed all six spells as "unknown". It couldn't read Arch's {C}.
- **The read.** From round 3 to round 7 he rated InspiritMage2 "low, small board" while their thopters dealt him the most. The pop-out's belief check flagged it; the planner never saw that.
- **The fix.** The mulligan prompt now opens with the land count and what it means, and notes the free mulligan. A nonbasic land's "{T}: Add …" counts as mana. The planner gets the belief and staleness checks as questions to answer with a fresh assess.
- **Checked.** Re-rendering #1 and the read checks at planning calls #92, #115, #143 and #174 from the record.

Environment 70, combat in context (December 22, Brad). In `2026-12-22_00-06-58_knowledge` (environment 69), Steve's attack at #48–#49 didn't match his reasoning.
- **What happened.** He chose "All attack" with Stonecoil Serpent. Asked whom to attack, he wrote "I am choosing not to attack anyone yet" and had to pick LeinoreMage1.
- **Why the prompt misled him.** It showed three players, nothing about the attack he had already declared (the bridge sends `combat: null` there), and not his table read. That read said IxhelMage3 "disrupt" and "ignore" for the other two, and Ixhel had no creatures.
- **The fix.** The target pick now names the declared attackers and says not attacking is no longer an option. Both combat prompts list his intents.
- **RECENT TURNS.** Empty step headers (a dozen "Precombat Main:" lines at #49) are gone, and repeated headers merge.
- **Checked.** Re-rendering #48 and #49 from the record shows all three.

Environment 69, a cost is not a target (December 21, Brad). `2026-12-21_23-34-54_knowledge` stalled at #352.
- **The payment.** Every land was tapped, so casting Farhaven Elf at #344 went through Jaspera Sentinel ("{T}, Tap an untapped creature you control: Add one mana of any color").
- **The misleading prompt.** XMage asked "Select an untapped creature you control". Our prompt called it "the target for your own Farhaven Elf" and said passing would cancel the spell, which was wrong (`required: false`).
- **The loop.** Steve reasoned that Farhaven targets nothing and passed. The payment asked again, eight times, until the bridge called the game stalled.
- **The fix.** `costBeingPaid` recognises the cost from the tapped source's rules text and names it. A prompt passed twice in a row and returned unchanged now says passing isn't ending it.
- **Checked.** Re-rendering #345 and #352 from the record shows both. Untested: what XMage does after he picks a creature there.

Environment 68, targeted planner repair (December 21, Brad, [D-042](DECISIONS.md)). The replay eval took 40 of the 145 Gemma first-pass failures that current code can still repair (of 230: 33 are now valid outright, 52 had nothing valid to keep). It gave Gemma 4 12B the same first reply, ledger and board, and compared the two recovery prompts:

| | Whole retry | Targeted repair |
| --- | --- | --- |
| Valid first-pass ops lost | 30 | 0 |
| Ops committed | 141 | 156 |
| Calls with a refusal the first reply didn't have | 15 | 17 |
| Calls ending with nothing refused | 16 | 18 |
| Output tokens | 8,094 | 4,834 |
| Model time | 249 s | 87 s |

- **Escalations and rollbacks:** none in either arm.
- **Per call:** the repair committed more ops in 11 calls, fewer in 7 and the same in 22.
- **New errors didn't drop.** The repair's new errors fall only on the replacement ops, while the whole retry's can land anywhere, but the count is the same.
- **Not checked in the eval:** the system prompt was today's, not the one each game had.
- **Unexplained:** `2026-12-21_23-34-54_knowledge` (environment 66) ended `stalled` at 23:49.

Environment 67 (December 21, Brad). In `2026-12-21_23-34-54_knowledge` (environment 66, still running at the time), Steve cast Binding the Old Gods at #136.
- **The stale hold.** At #137 the engine flagged that the card had left his hand. The planner answered with keep, so policy4 stayed active on a saga on the battlefield.
- **A hold that could never bind.** policy4 also named `opponent_raw_lethal_pressure` as both its `when` and its `release`.
- **The fix.** `closeSpentHolds` now has the engine close a hold made on cards in hand once none of them is still in hand. A release that repeats its own `when` tag is refused.
- **Replay.** Replaying P10 and #137 from the record gives the refusal and the closure ("Nothing left to hold: p47 Binding the Old Gods has left your hand").

Environment 66, the planner anchored (December 21, Brad, [D-041](DECISIONS.md)). This change comes from the Saskia game below. In that game a task tapped Steve's only blocker for Hearthhull's Station at 15 life, and he died the next round.
- **Table read.** The planner now keeps a per-opponent table read: `assess` threat and `intend` attack/disrupt/avoid/ignore, kept apart from the facts.
- **PRESSURE.** A new block gives immediate danger and rounds left, as estimates, to the planner and with decisions. It names work and abilities that spend his blockers. The executor may decline a plan with `"defer": "survival"`.
- **Discipline.** Keep only answers a flag (otherwise a no-op). Every hold needs a `release`, and a card can't be held twice.
- **Replay.** Rendering decisions #137–138 again gives: "24 damage against your 15 life: you could die before your next turn", "about 2 rounds", and Station named as spending p138 Centaur Vinecrasher.
- **Planner Table read.** Each decision records a frozen `table_read` snapshot. The pop-out shows it per decision and in the overview. Its checks come in five kinds (Brad's split of danger from disagreement). Older games have no snapshot, so the panel stays hidden for them.
- **Verified.** `node --test`: 716/716. The panel was checked in a browser against the real #138 position with a sample read; the live pop-out needs a server restart. Not yet seen in a live game: whether Gemma writes table reads, carries a defence when in danger, or defers with "survival".

First environment 65 pod game (December 21, Brad): `2026-12-21_22-33-51_knowledge`, Gemma 4 12B on World Shaper (BRG) against OsgirMage1 (lorehold), SaskiaMage2 (Open Hostility) and RikuMage3 (Mirror Mastery). Steve mulliganed to five, was knocked out first in round 7 (placement 4, 164 decisions), and every opponent stayed near 40. Saskia's attacks dealt him about 10 a round from round 4; Osgir finished him. The glance worked as meant: at #103 it read `SaskiaMage2: ... attacks dealt this game: you 20; last round: you 10`. At #105 he aimed Binding the Old Gods at Saskia because "Saskia is the primary threat to my life total", and destroyed her. At #137 he tapped Centaur Vinecrasher, his only creature, to station Hearthhull at 16 life, which left nothing to block Saskia and Osgir. Planner: 16 calls, 62 ops applied, 9 refused, no call refused whole; still no criterion named an opponent. The spell-target prompt (#105, "Select a nonland permanent an opponent controls") has no glance; only combat and priority decisions get it.

Environment 65, the table made plain (December 21, Brad). In `2026-12-21_22-03-20_knowledge`, the attack-target prompts had no history, combat damage carried no attacker, and "All attack" hid that Lathril was summoning sick (#216). The prompts now open with a per-player glance and whose attacks hit whom. His side comes first, and opponent permanents carry their controller. Identical tokens are grouped. The history names attackers with totals, and the planner sees a whole round. Re-rendering that game's #181 and #216 with the new code: #181 now shows `AesiMage1's attack: PerrieMage3 lost 28 life (7 hits)` and Aesi's 52 combat damage this game. #216 says only the Elf token can attack and why Lathril can't, at 7.3k characters (11.2k before). Not yet played live.

Four-player Commander live (December 21, environments 63 and 64, Brad). Setup's Commander tab deals a pod: Steve plus three stacked XMage seats; seats 3 and 4 pick or stay random. A benchmark duel on the new bridge (`2026-12-21_21-39-14_knowledge`, 66 decisions) played as before. The first pod game, `2026-12-21_21-42-38_knowledge` (Gemma 4 12B, Elven Empire against Power Hungry, Built from Scratch and Jump Scare), ran 399 decisions to round 11 and has no result: stopping the batch ended it. ZimoneMage3 knocked out ProsshMage1 in round 9; the elimination called a `pod_changed` re-plan with a correct THE TABLE block, which the reply ignored. Every attack from round 7 went at Zimone, always "lowest life"; Daretti's board and planeswalker were never weighed, and no criterion named an opponent. Plans stayed about Steve's own board. The planning prompt averaged 12.2k characters against 6.8k in a duel, and 22 of 33 planning calls had ops refused as missing "op": Gemma wrote `{"keep": {...}}` and `{"keep": "strategy1", ...}`. Environment 64 reads those shapes; replaying that game's refused ops, 74 of 79 now read (the rest are "report", which has its own hint). Not yet seen live: a named-opponent criterion, the shorter prompt.

First finished pod game (December 21, environment 64, Brad): `2026-12-21_22-03-20_knowledge`, Gemma 4 12B on Elven Empire against AesiMage1 (Reap the Tides), AnowonMage2 (Sneak Attack) and PerrieMage3 (Bedecked Brokers). Steve placed second: `totals.pod` recorded Perrie out at turn 7 (decision 174), Anowon at turn 8 (decision 209), then Aesi, at 41 life, killed Steve in round 11 (player_dead, 283 decisions). Planner: 35 calls, 122 ops applied and 34 refused; only 2 calls had nothing applied (17 of 32 in the stopped game). The op-as-key reader rewrote 34 ops. Prompts averaged 9.6k characters. Both `pod_changed` re-plans only kept the defensive plan. No criterion named an opponent. Threat assessment: Steve attacked Perrie for lowest life, then Anowon for the smaller board. Aesi dealt nearly all the damage that knocked out both, and Steve's attacks dealt 1 a turn. Steve never treated the player doing the killing as the threat. At #216 his reason credits Lathril's menace when only an Elf token could attack.

Docked Planner (December 21). Game Table reuses the standalone Planner in the right dock for games and samples. Isolated Chrome showed the crowded table and Planner together in split mode, opened the standalone Planner and folded the dock, reopened it in side-panel mode, and returned to the idle Table. Cockpit tests cover the live and finished board states and archived board replay. No fresh XMage match was run for this UI change.

Four-player Table preview (December 21). The idle Game Table now has **Preview 4-player board**, with the recorded turn-five Lathril attack and a synthetic crowded table. Isolated Chrome showed all four seats and Steve's hand in one desktop view, including with the split dock open. The narrow board focuses one opponent and keeps the other life totals visible. Clicked through opponent focus, all three stack entries, and the return to the idle Table. This UI uses sample positions only. The live launcher and board still use the duel path.

Four-player Commander smoke (December 21, Brad). A disposable bridge host on 19027 seated Steve and three XMage bots on a separate local server (17181). Local Gemma 12B piloted Elven Empire. Both trace segments in `.bridge-build/commander-pod-smoke/games/` (20-46-01 and 20-48-49) showed all four seats and kept opponents' hands private. Steve's Putrefy selected and destroyed JundMage's Wight, then Lathril chose DemonMage from three players plus Ob Nixilis and dealt 2, creating two Elves. The short smoke added a pod-format line to the model prompt, with no production runner or cockpit changes. The cockpit displays one opponent, and some planner criteria still select the first opponent. Elimination and game completion remain untested.

Table review (December 21). Elven Empire game `2026-12-21_18-04-44_knowledge` paid for Rhys at #35 with Archdruid and Swamp, then Beast Whisperer at #46 with two floating green and two untapped lands. Planner call 15 wrote the same pass instruction into three plans that call 17 kept. Power Hungry game `2026-12-21_18-32-15_knowledge` shows XMage bottoming before the next mulligan offer, Bombardment reconsidering its 5/5 Demon target at #79, and Prossh offered as activate at #93 before repeated Opal Palace prompts. The Table hover preview now lets you scroll long rules text.

Environment 62 (legacy Table 38, December 21). The Table places attached Auras beside their exact host in live and recorded boards. The scripted Prossh replay sends the original cast ID and the Palace colorless choice through the Warden, after rejecting the filter and the model's pass. The plan sees source-by-source payment and the stack, and the Bombardment target shows its one damage against a 5/5. An isolated Chrome fixture showed cross-controller Aura grouping and scrolled to the final line of the hover preview. No new XMage game has run on this build.

Blocker choices (December 21, environments 61 and 37). XMage's `Select blockers` callback only handles block selection and confirmation. The bridge also listed Blast Zone as an activation in game `2026-12-20_01-21-54` decision 102. The executor now filters those menus to blockers. The former TODO replays the archived prompt and checks that an ordinary priority prompt still offers the activation. Verified offline.

Double-sided token art (December 21). Game `2026-12-21_15-23-12_knowledge` recorded Ob Nixilis of the Black Oath's token as a flying 5/5 Demon in XMage and both model prompts. The old Table cache held the Angel face of Scryfall's Angel // Demon printing. Artwork and metadata now select the exact named face with fresh token cache keys. The regression test seeds the stale cache and verifies the Demon face wins.

Attachment visibility (December 21, environment 60). In game `2026-12-21_15-23-12_knowledge`, Steve's prompt showed the Reaver's Hexproof and Haste but omitted that Swiftfoot Boots was attached. Both model prompts now render the links in both directions, including for enchanted lands. Offline replay checks the Boots on the Reaver at #79 and on the Zombie at #90. Aura rendering and moves between same-named hosts have regression coverage. A new XMage game has yet to exercise the prompts.

Planner pause (December 21). The live Planner header can now hold an Autonomous match at Steve's next choice and resume it. Runtime and Planner client tests cover queued pause, forced passes, resuming, stopping while held, and a stale game selection. The running cockpit had an active game during verification, so its server was left running the previous build.

OpenAI planner cache trial (December 21). Two live Terra Modern Burn mirrors verified the 3,341-token planner prefix. Implicit caching also reused the full prior planning request on seven follow-ups and cost less per input token than the explicit planner arm. The executor had zero reads across 69 calls. The completed records are `2026-12-21_14-44-47_knowledge` and `2026-12-21_14-46-55_knowledge` in the ignored `.bridge-build/burn-cache-20261221-144117` trial folder. [Trial setup and measurements](MAGIC.md#openai-planner-cache-trial)

Executor cache audit (December 21). The 67 adjacent pairs in the Burn mirrors share a median 492 visible tokens. All 68 writes ended at the changing user message. Reusing the existing matchup, sideboard and selected rules before the changing context clears 1,024 tokens on only four repeat requests. A fixed pack of definitions already seen in Burn reaches 1,044 tokens but changes when those rules appear. Replaying the same input kept all 69 renders byte-identical. Reordering object keys changed the raw combat JSON in two probes and neither change affected the first divergence. The per-call evidence is in `prefix-audit.json` and `serialization-audit.json` beside the trial records.

Environment 59 (December 21). The 20-turn Tron win over Death's Shadow, game `2026-12-21_13-53-05_knowledge`, is preserved in the [regression fixture](../tests/fixtures/tron-bridge-sylex.json). The replay records the turn-four Command cancellations, rejects P41's Leveler attack under Bridge, and keeps the Sylex pivot and six oil separate from the final fetch into Blood Crypt. The patched behavior is verified offline. The next live check is whether Steve adapts when his prompt reports the cancellation or the attack restriction.

Harness audit (December 20): all 8 autonomous Commander games, every refusal, retry, fallback and bridge action given one responsible party ([report](../notes/harness-audit-2026-12-20.md), `tools/harness-audit.mjs`). Terra's failures are mostly schema gaps (strict payment can't name a source and 5 casts were lost; no policy kind for "leave this permanent unused"); Gemma's are mostly format slips it writes itself (escaped quotes, unclosed strings), made worse by a retry hint that names the wrong problem. No game ran on the `source_id` bridge yet.

Environment 56 (December 20, Brad's P0 and P1 order) fixes six of those: strict payment with multi-ability lands and a working plan in every refusal, flying/shadow blocks refused before the bridge, a block the game refuses no longer retried and now told, JSON repair with honest retry hints, the atomic-task check, and policy revises after a card left ([what changed, replayed](MAGIC.md#harness-audit-fixes)). Suite 623/623 with one `todo` (the Blast Zone blockers case). Live check, benchmark game `2026-12-20_19-38-07_knowledge` (Gemma 4 12B, World Shaper vs Devour for Power, empty memory, not filed): Steve won 25–7 on turn 10. The record names the patched jar, and 427 of 427 stack abilities carry `source_id`, so P0 is verified. JSON repair rescued 6 decision replies (no runtime fallback all game) and 7 planner replies; 260 of 262 first tries were valid. Strict payment, blocks and policy revises were not exercised: Gemma never named a mana plan, the opponent never attacked into a block, and no policy lost a card. One more atomic-task false positive from the game ("Cast Korvold … to establish a second threat and draw cards") is fixed afterward. The bridge still cancelled 5 casts as `mana_no_source`, the open item from the audit. Nothing is committed.

Hypotheses (December 20, Brad's plan, Workshop 11, pass 1 of 2). The primer's pilot's guide files its assumptions as playtests; extraction carries each hypothesis id into the beliefs that state it, only when unambiguous; Brad links the rest and gives verdicts that set a belief supported or refuted in play, recorded with the revision and games judged. Pass 2, the 📈 deck dashboard (Workshop 12), is in: on the Eldrazi deck it shows land access falling below the odds from turn 3 (3 of 5 games against 82% expected) with no unplayed lands in hand. Next for Brad: re-run the starter interview so the guide files its hypotheses, then extract it. Known gap: a belief approved as a duplicate of an existing one keeps the existing belief's link (none), so link it by hand on the playtest card. The expected-versus-actual rule is [D-039](DECISIONS.md).

Playtests (December 20, Brad's plan, Workshop 10). The Considering board's 🔬 Playtests tab: deck-agnostic probes count from the game records, every value tagged recorded, snapshot, estimate or can't tell; opportunity counts (drawn, affordable, waited, cast instead) also reach swap experiments; questions Steve proposes are versioned and Brad tracks them. New games record their list. Checked on the 7 Eldrazi Unbound games read-only and in the browser pane; no question has been proposed on real data yet. Next for Brad: ask Steve in Brew to turn the pilot's guide's 12 open questions into playtests. Gemma Brew extraction now asks for a short quote-first shape; a scratch run kept 133 beliefs (up from 4) and dropped 71, 36 of which the empty-evidence fix since recovers.

Card grounding for Brew (December 20, Brad's plan). Brew has a deck sheet, exact Oracle reads into a per-deck cache, and a reply naming an unread deck card goes back once with its text. Extraction drops mechanical claims the Oracle text can't support and keeps strategic ones as hypotheses. Two live Gemma 12B turns ran on a scratch copy of the database. Mechanics came out right (Monolith as a free cast, Monument doubling {C}, Scaretiller putting lands in). Each turn took 3 model calls, because he didn't look cards up himself and the check did the reading. His judgment is still weak: he called a two-land hand with the 8-mana Monolith keepable. That is strategy, which grounding leaves to him. The Eldrazi interview from before this change still has the misreads. Re-run it before extracting.

Memory jobs follow the Chat brain choice (December 20, Brad). Extraction, links, learning and sleep used to stay on `STEVE_JOBS_BRAIN`/`STEVE_BRAIN`, which is OpenAI by default, even with chat pinned to Local. Brad wants to extract and tune on Gemma without paying for tokens. `STEVE_JOBS_BRAIN`, when set, still wins.

Brew on OpenAI reads the whole deck up front (December 20, Brad). Brad re-ran the Eldrazi interview on OpenAI (gpt-5.6-terra). Its card reading was right throughout: Monolith listed as expensive, rocks quoted with their real costs, and facts kept apart from judgment. But the check sent back all 10 replies, so each was written twice. With the whole deck in the prompt, a live turn on a scratch copy took one call and 11 seconds. On Gemma, the same interview's later turns misused text that was already in its prompt ("Forsaken Memory", unsupported pivots). That is a model-capacity limit, so Brew belongs on OpenAI. Separately, the local server sometimes loops `<|channel>thought` on a first call with thinking off. Brad called it an inference bug; the retry usually recovers.

Brew no longer sees postgame recaps (December 20, Brad). A reply on Eldrazi Unbound leaned on the recap of `2026-12-19_17-14-13` and called Kozilek the primary engine, although Kozilek never appeared in that game. Recaps bypassed the hold on game lessons. Brew still sees each game's result. Flip `BREW_GAME_RECAPS` when lessons are let in.

Chat brain picker (December 20): Settings → Chat & memory picks Follow table, Local or OpenAI for Steve's chat and Brew, saved in `data/llm_config.json`. Before this, flipping the Table to Local for a Gemma game moved chat to Gemma too. Tested (`brain-switch`, `cockpit`); the panel was checked in the browser.

Setup now offers 12 more stock precons (97, was 85): XMage lists that put their commander in the main deck, with face commanders from a table in `decks.mjs`. The real sample folder was checked read-only (all 12 resolve, and each XMage file comes out as 99 + 1). Not yet dealt in a live game.

Environment 58 (December 20, Brad's greenlight): deck design intent reaches the planner on strategy formation and reconsideration, and strategies carry assumptions ([Deck design intent and strategy assumptions](MAGIC.md#deck-design-intent-and-strategy-assumptions)). Tested offline only. No deck has design intent yet: every deck's memory is empty on purpose. To see it work, run the 🎓 interview on one deck, extract it, approve the beliefs, and deal a game with that revision pinned (not benchmark, which plays with empty memory). Whether Gemma writes assumptions without a nudge is open. Also fixed: a revise that changed only `mode`/`until` was read as an unchanged keep.

Environment 57 (December 20, P2 as proposed): objectives take `"mode"` achieve, maintain, until or verify, with `"until"` events read from the observation stream ([Temporal objectives](MAGIC.md#temporal-objectives)). Tested offline (`tests/temporal-criteria.test.mjs`, 8 tests) and seen live once. In benchmark game `2026-12-20_20-18-24_knowledge` (Gemma, lost 13–33), the planner sent "Maintain health while developing" as achieve. The refusal named `until`, and the retry set `"mode": "until", "until": "end_of_opponent_combat"`. objective7 was anchored on his turn 9 main phase and completed at Mage's End Combat with life 30 and the event as evidence. Gemma still sets "establish engine" objectives on cards already in play (8 refusals) and never used maintain unprompted. All 924 stack abilities carried `source_id`. The same game showed `{"blockers": "no"}` refused as an invalid assignment, and the retry blocked with the creature his reason said to keep home (#59). That reply now reads as no blocks.

Activation transactions (December 20, picked up from Codex's unfinished pass): Groundskeeper's land return is followed from the click to the result, and a repeat at the same card is held while the first is on the stack. The recorded turn from `2026-12-20_17-55-48_knowledge` (four activations at one Swamp) replays with no model (`tests/activation-replay.test.mjs`). One fix on the way: the PENDING ACTIVATIONS note never reached the prompt (a wrong argument always returned an empty note). Not checked live. In the next Groundskeeper game, look for the held repeat, the note and the receipts in Planner. Codex's pass is uncommitted, along with the other environment 54 work. [Activation transactions](MAGIC.md#activation-transactions)

Full suite 606/606 (`node --test tests/*.test.mjs`, Node 24, December 20). The 11 planner tests that had failed since `ff96dfc` used criteria already true on their boards, which environment 52 now refuses, or counted the criterion kinds before `counters`. Their fixtures now use goals still ahead; the planner code is unchanged apart from the refusal's grammar ("your life is already 20", "the opponent already controls 0 creatures").

Environment 54 starts both tactical review tracks in all live run modes and Planner Replay. The recorded Eldrazi game `2026-12-20_16-26-48_knowledge` supplies four checkpoints. #103 compares 24 life with Zhulodok alive against 26 with double cascade lost. #165 waits for Kozilek to resolve. #220 counts only two usable mana outside Passage. #244 shows the Mortivore block surviving at three. The fixture and scripted games verify the projections and sequence transitions. Compare both arms with a model and check the panel on a live game. [Tactical review](MAGIC.md#tactical-review)

Environment 53 (December 20) replays `2026-12-20_03-53-56_knowledge` with corrected per-ability mana. #28 shows Hangarback at X=0 only. #48 accepts the two-counter tap for Steel Hellkite. #77 refuses the empty storage tap for Zhulodok and accepts the ordinary {C} tap. Coach feedback now carries the pending decision and attempt. Restart before the next live coaching game. The bridge's failed-cast filter still suppresses cancelled spells for the rest of the turn. Verify what XMage offers before the filter after a cancel and after mana changes. [Mana sources by ability](MAGIC.md#mana-sources-by-ability)

1. Use Jund exchange 60 as a fixed extraction input. It completed with zero proposals before the diagnostic report existed. Run extraction again with a reachable provider, then open **Workshop → Deck Memory → Extraction details** to review the latest attempt. The [Elven Empire Phase II calibration](COMMANDER-ROADMAP.md#phase-ii-calibration-game) is a separate recorded input.
2. Check citations with **Inspect decision #N** in Planner. Judge whether the recorded position supports the wording, and whether the lesson would change a future choice under stated conditions. Tune extraction on the same input before collecting fresh training games. [Calibration decision](DECISIONS.md#d-030-calibrate-extraction-before-measuring-learning-2026-12-16-status-accepted)
3. On a new match, verify a linked execution receipt in Planner and confirm an offered cast from exile through resolution. The existing Ragavan replay covers the offered choice and the scripted boundary covers submission.
4. Steve vs. Steven ran live once (2026-12-18_20-36-40, Jund over Dredge on turn 12, Steven at −1). Seating, the shared `match.id`, the bridge-log ending on port 19001 and the split Planner worked. Both seats recorded the wrong winner, fixed in environment 47. That game's `result.json` and Workshop recap still call it a loss. The second match (2026-12-18_21-12-41, environment 47) recorded the winner right on both seats; Steven flashed back Lava Dart 5 times and left 1 of 8 land drops unused. Steve won on one land after a one-land keep and passed Wooded Foothills three times with the land-drop line showing (Gemma's call, recorded). Next: one or two games with `MAGIC_MIN_TOKENS=8192` against the 4096 games, comparing cap hits, runaway latency and recoveries. [Steve vs. Steven](MAGIC.md#steve-vs-steven)
5. Watch how the planner pairs a task's `uses` with its criteria. In the first environment 34 game (2026-12-18_01-33-59, a win over Mardu Energy), "Use Wrenn and Six -1 targeting Mage" had the criterion "the opponent controls no creatures". That was met at #102, before he used the -1 at #110–112, so the task completed before its ability was used. If this repeats, have the planning prompt pair each `uses` ability with criteria that only its effect can satisfy.
6. Workshop Stages 1 and 2 (2026-12-19) are in: the shared card pool ([card-pool.mjs](../server/magic/card-pool.mjs)) with format-aware Brew search, and grounded suggestions ([brew-admission.mjs](../server/magic/brew-admission.mjs)): Brew searches are a research log (r1, r2, …) that survives Clear Brew, and a card Steve adds must cite a search or a memory and pass the pool against the edited deck. On Gemma 12B (2026-12-19, throwaway Workshop): every add carried a `from`, a cited memory and searched cards were admitted, an invented `r1` was refused, and "try again" after a refusal searched and cited correctly. Workshop version 3 then added function search, `"from": "deck"`, and proposal/outcome cards; version 4 checks every card he recommends (grounded, unverified, ineligible) and allows three searches a turn. Version 5 is Stage 3: the pool browser, Steve's research tab and Modern sideboard edits, checked in the browser pane against a throwaway server on copies of Golgari Sacrifice and Elven Empire (four ＋ clicks reach ×4 and stop; a move to the sideboard and one Undo; Show all cards dims off-identity and XMage-missing cards with reasons). Browsing with no search sorts by EDHREC rank, so Commander staples lead even in Modern. Drag from the pool was not exercised by hand. The outcome card and the checked-cards box have not been looked at in the running app yet. Gemma rarely takes a second search even when he says he will. One Gemma answer after the Unsloth runtime update was a 44,665-character thinking loop; it is now retried, but watch for it. Version 6 is Stage 4, the Considering board: Steve's changes are swaps Brad accepts or rejects, checked in the browser pane on a throwaway copy (accept applied −2 Ghast +2 Seer, reject kept its note, the Decided tab shows both) and on Gemma 12B (he filed swaps with all fields after two parsing fixes for his native tool calls and broken JSON). Gemma's tradeoffs can be wrong about card text (he said Shambling Ghast draws a card). Version 7 is Stage 5, mana analysis: Deck and Odds reach Brew, Pilot is Brad's only, checked in the browser pane on a throwaway copy of Eldrazi Ramp (Deck, Odds with the play/draw toggle, Pilot showing 6 strict supported, 15 unsupported, 4 conditional). Steve has not been asked about mana on Gemma or GPT yet, so whether he uses the estimates well is unknown. Version 8 is Stage 6, experiments: accepted swaps collect evidence from the games played with them (exposure ladder and record), Steve's reads stay beliefs, and Brad's verdict can file a linked revert. Checked in the browser pane and on Gemma with synthetic games; no real deck has an accepted swap with games yet, so the first real experiment is untested. Opportunity, Resolved and Observed effect are not measured. All six Workshop stages are in. [Workshop](MAGIC.md#workshop)
7. Strict payment by mana ability (environment 49, 2026-12-19) is tested offline and its bridge behavior checked on a fixture table, but not yet in a real game. In the next game, look for accepted plans with rocks or nonbasic lands in **Mind & Scoring → WireSteve → Delegated payment**, and check that the cast after a strict one isn't cancelled. Multi-ability sources (shocklands) stay unsupported until XMage's ability-question order is observed for a generic pip. [Mana sources by ability](MAGIC.md#mana-sources-by-ability)
8. The bridge loop guard (environment 51, 2026-12-19) replaces the 25-interaction cap that skipped two Eldrazi attacks. Its Java tests and the Eldrazi busy-turn trace pass. The first smoke game (2026-12-20_01-21-54, Eldrazi Unbound vs Elven Empire on GPT, lost on turn 12 to End-Raze Forerunners) had 27 and 30 decisions on turns 9 and 10, past the old cap, and both his attack prompts reached him (#123, #146); the guard answered nothing. It also found a delivery gap: the bridge's six `mana_no_source` cancels (Dreamstone Hedron's ability, retried five times on turns 12–13 with nothing to pay for it) waited in the outbox, because the choose_action wakeups Steve chains never carried it, and reached the server only at the end, so he was never told. Jar `2ad3ee296bca98f1` attaches the records to every choose_action wakeup and names the mana prompt, and the server now merges logged records at every game end. The second smoke game on that jar (2026-12-20_01-33-36, World Shaper on GPT, a turn-10 win) had 40, 48 and 73 decisions on turns 8–10 and five attack prompts, all his (three of them all-in or three-creature swings); the guard answered nothing, and its one `interaction_volume` diagnostic reached the server mid-game, so the wakeup delivery works. The bridge cancelled nothing that game, so a record reaching his prompt as "THE BRIDGE ACTED FOR YOU" is still unseen live (it is covered by `tests/magic.test.mjs`). Watch for it in the next game with a mana cancel. [Bridge loop guard](MAGIC.md#bridge-loop-guard)
9. Strategic review (environment 52, 2026-12-20) is tested offline (`tests/strategic-review.test.mjs`) and replayed on GPT against game 2026-12-20_01-33-36: plan 1 now names Hearthhull's land-sacrifice engine on turn 1, and the #102 review keeps the strategy rather than revising it for mana. Live game `2026-12-20_02-05-40_knowledge` (Gemma 12B, World Shaper) showed three planner gaps, now fixed and unit-tested (`tests/magic-planning.test.mjs`, 63/63): `establish` rejects already-met board criteria instead of auto-closing objectives (`control Hearthhull >= 1` had wiped every objective/plan/task from Turn 3 onward); a new `counters` criterion tracks Station/charge/loyalty thresholds in `plans.mjs` and `scheduler.mjs`; and `strategic_opportunity` reviews clear after partial replies so commander-enter triggers don't repeat. Also fixed `"Open strategys:"` → `"Open strategies:"`. Policy mode is now filtered and Rules on the Table on by default; Brad must restart the server. [Strategic review](MAGIC.md#strategic-review)
10. Deck intelligence v1 (`server/magic/deck-intel.mjs`, `source: "deck"` in `investigate.mjs`, `MAGIC_DECK_INTEL` toggle off by default) and the three-phase cockpit renovation (`public/js/cockpit-state.js`, `shell.js`, `cognition-workspace.js`, `planner-coach.js`, `public/css/shell.css`, `cognition.css`, `planner-portrait.css`, `workspaces.css`) are in and tested (`113/113`). Latest additions (2026-12-19): Monitor 2 Coach panel embedded above `#planner-app` (keeps input focus across re-renders, renders `proposal.describe` / Thinking / failed state, resolves raw indexed choices like `chose 0`, renders legal override pills including Yes/No), top clutter bar removed, right dock auto-hidden on Play for full-width Table, `mana_pool` floating mana shown in `manaBlock()` and on the Table seat header, `landLabel()` surfaces zero counters on counter-dependent lands (e.g. `Mage-Ring Network [counters {"storage":0}]`), strict payment no longer deadlocks when a cast needs an unsupported mana source (e.g. `Ugin {6}` with `Mage-Ring Network`), and actionable coaching chat triggers `coach_chat` planning reviews in coaching mode only (never persistent memory). Upgrading attempt results beyond `unknown` still needs the XMage bridge (`mtg-core`) to send stack ids, chosen ability/targets, and resolution/counter/fizzle logs.

## Current state

Last updated: 2026-12-20

The working tree has Modern and Commander environment 54 and legacy Table environment 34 (December 20: 54 enables tactical review in every live mode; 53 grounds mana production and X affordability in live state and binds Coach feedback to the pending proposal; 52 shows commanders in full, gives the planner a digest of his moves and a strategic-opportunity trigger, and makes filtered policies and Rules on the Table the default; December 19: 51 replaces the bridge's per-turn cap with a loop guard and tells Steve what the bridge answered for him; 50 reads a "choose one or more" mode loop back to Steve, with what is chosen, what Done does and which modes only hit his own things; 49 judges strict payment sources by their mana abilities, accepts extra mana, and separates illegal plans from unsupported ones; December 18: 48 draws stack abilities as abilities, tells him when a cast he started was cancelled from inside, defaults holds by card type, and makes the Magic token floor a setting, `MAGIC_MIN_TOKENS`; 47 shows flashback as a cast from the graveyard with the spell's text, says when an offered land drop is unused and which of his holds names it, notes that dredge returns a card to hand, scopes hold policies by "actions" with land_drop evidence, and reads the winner right when both bridges report player_dead; 46 adds zone_count criteria, labels XMage's alternative-cost question with what his lands pay and records the result, and tells removal without "player" to add it; 45 says which cast mode his lands pay, records a suspend as a suspend, and reads the game's ending from the bridge log; 44 states the criteria shape, shows slot-only operation shapes and reads criteria keyed by kind; 43 cut every example from the planning prompt; 42 rewrote its examples with labels; 41 refuses ops with unread fields instead of dropping them and stops advertising speculative ids; 40 resolves reply-local labels and card-id "after" with failure isolation; 39 normalizes planner op aliases with provenance and flags duplicate tasks; 38 adds a life criterion, salvages broken planner ops with actionable retries, and names alternative casting modes; 37 keeps card identity in criteria and separates direct mana from fetch activations, from the first Gemma 12B game; 36 gives the shockland question its hand and mana facts and follows each payment to the next untap; 35 works out restrictions, land types and landwalk from the board, checks defend commitments, holds planning until a cast finishes, and asks a why for each new strategy; 34 adds ability tasks with exact-ability readiness and execution attempts; December 17: 33 shows Steve the task tracker, with optional deferral reasons and per-game task numbers; 32 lists what activate options can do, so Equip is visible; 31 shows exiled cards' costs and what X costs; 30 makes library searches name the cards that fit and refuse the rest; 29 is the planner contract, with strength separated from kind, control `max` and `player`, and a defend kind; 28 shows the cost and what's owed at payment steps; 27 brought exile with ids and rules). The checked-in base is `3431d93`. The Windows launcher uses port 3740 and defaults to GPT when configured. Set `STEVE_BRAIN=local` to use Unsloth. XMage uses port 17171 and the bridge normally uses 19000.

Recent games, all Jund on GPT:
- **Environment 31** (2026-12-17_23-15-39): a 5-turn win, 54 of 54 decisions valid first try. It found the X-cost gap: a Walking Ballista cast "for free" from exile with X = 1.
- **Environment 33** (23-43 and 00-04): two wins over Izzet Tempo.
  - Steve equipped Shadowspear for the first time in 78 games, at decisions 249–251 of the 23-43 game.
  - The tracker said "pursuing" for 199 decisions while Grist's and Wrenn's abilities were on offer, which led to environment 34.
  - The 23-51 game stopped after the mulligan.
- **Environment 34** (2026-12-18_01-33-59): a 6-turn win over Mardu Energy.
  - 54 of 54 decisions valid first try, 0 interventions.
  - The planner wrote `uses` on its own, for Wrenn and Six's +1 and -1, pinned to p16.
  - 3 attempts (Tarmogoyf, Ragavan, Wrenn casts) all closed `effect_observed`, with 0 divergences.

| Area | Where to look |
| --- | --- |
| Setup and filing | **Deal One** and **Run Batch** file completed Autonomous and Coaching games into the piloted deck, including Empty-memory runs. Extraction, review and recap generation are separate. [Operator guide](MAGIC.md#workshop) |
| Workshop extraction | JSON mode is explicit in both model prompts. The grounding check uses the cited public board, stack, combat and recorded move. **Extraction details** keeps candidates, reasons and errors from the latest attempt. [Testing](TESTING.md#grounded-workshop-learning) |
| Shared knowledge | Approved game memories and their cited decisions, or operator ratings, can feed scope-checked shared knowledge. At the Jund check, the original 11 principles were superseded, with zero active and no evidence from exchange 60. [Scope decision](DECISIONS.md#d-031-knowledge-applies-by-archetype-and-matchup-2026-12-17-status-accepted) |
| Planner | **Active plan** follows the running ledger while the shared Live and Replay timeline pins decision evidence below. Newer turns and decisions appear first. At idle the overview labels the selected game's final or latest recorded ledger. Missing historical evidence is explicit. [Planner guide](MAGIC.md#planner-and-decision-replay) |
| Game Table | Combat arrows use XMage's assignments. **Send to open Game Table** forwards the loaded pre-decision board to the most recently focused idle Game Table. **Return to live game** stops following. Starting a game also releases the replay board. [Planner guide](MAGIC.md#planner-and-decision-replay) |

## Verification

| Check | Evidence |
| --- | --- |
| Live Jund filing | `2026-12-17_20-12-45_knowledge` won against Hammer Time on turn six with Empty deck memory. All 48 asked decisions were first-attempt valid, with zero runtime interventions. The game and recap were present as Workshop exchange 60. The first extraction hit the provider's JSON-mode error. After the prompt fix, Brad's retry completed with zero proposals. |
| Jund grounding | A scripted model on a copy of the archived win checked the public board and move at #42. A candidate that matched the selected target passed, and a candidate naming the wrong target was rejected. A fresh provider run with durable diagnostics remains open because the isolated connection returned `EACCES`. |
| Historical Planner and Table | Chrome on an isolated server verified Jund #42 at O139 with ledger r12, the Ornithopter choice and Fatal Push on the Table stack. #43 contains the recorded cast event. #42 lacks a directly linked Warden receipt. #115 uses the recorded prompt for intent and shows two 6/7 Tarmogoyfs on the Table. **Active plan** showed final ledger r30 while the historical selection changed. The same idle tab followed both selections and returned to idle. |
| Cast from exile | In `2026-12-17_17-54-24_knowledge` #102, Ragavan exposed Voice of Victory as an `activate` choice. Steve passed. Re-rendering labeled it as a cast from exile and preserved `p105`. The scripted bridge verified submission under that choice ID. Live resolution remains open. |
| Automated suite | 360 tests passed. Coverage includes auto-filing with failed recaps, extraction diagnostics, replay selection, evidence gaps, tab targeting, and combat arrows. [Testing guide](TESTING.md) |

The Windows process on port 3740 could not be restarted from the session because Windows denied access. Browser verification used an isolated server. After a server change, finish any live match before relaunching `Start Steve.bat`.

## Working references

- The [handoff archive](archive/handoff-sessions.md#magic-steve-handoff-through-december-17-2026) preserves the earlier recorded model comparisons, payment fixtures, Modern launch notes and environment checkpoints.
- The Commander [loss audit](COMMANDER-ROADMAP.md#read-only-verification-of-the-recorded-loss) and [Gemma follow-ups](COMMANDER-ROADMAP.md#december-16-gemma-playtest-follow-ups) retain the historical evidence and unresolved gameplay reports.
- Earlier experiment records are in `../magic-steve-experiments/`. The Java bridge checkout and launchers are in `C:\Users\bradl\dev`. Keep tests on temporary copies of Steve's data.

Environment 84 is implemented locally after the laptop harness report. It adds live parent-ID guidance to planning, distinguishes legal action IDs from visible objects, and explains unique blocker assignment with specific rejection feedback. Targeted tests passed 110/110. Live/model effectiveness remains unverified. The report crash on JSON payment choices is fixed with a regression test. These changes are uncommitted.

Environment 86, laptop: pending fixed-damage targeting summary and counted adjacent duplicate stack entries. Investigated Scapeshift vs. Mono-Red Kuldotha (2026-12-24_01-56-51_knowledge): 18 Valakut triggers on one 1/1 while Mage was at 11 life. Verified the new prompt on four recorded decisions. It adds conditional pending-damage arithmetic and retains every legal target. No inference replay or new live game has verified an improvement in Gemma's choices yet.
