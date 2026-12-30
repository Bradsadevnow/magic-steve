# Night bench, 2026-12-30: Claude against Gemma and OSS

Claude sat in the guest chair and played all three benchmark opponents by hand, in place of the XMage AI. Steve's chair ran Gemma, then OSS. Every match was best of three on environment 108: Magic Steve `813980c`, mage-bench `1ae18a59`. Nothing was changed between matches.

| Steve's deck | Gemma vs Azorius / Jund / Tron | OSS vs Azorius / Jund / Tron |
| --- | --- | --- |
| Valakut Titan | 0-2 / 0-2 / 0-2 | 0-2 / 0-2 / 0-2 |
| Song of Creation | 1-2 / 0-2 / 0-2 | 0-2 / 0-2 / 0-2 |
| Indomitable Creativity | 0-2 / 0-2 / 0-2 | 0-2 / 0-2 / 0-2 |
| **Set** | **0-9 matches, 1-18 games** | **0-9 matches, 0-18 games** |

OSS also lost a trial match first, Song against Azorius, 0-2. Gemma's win was game 2 of Song against Azorius (`2026-12-30_03-02-09`): Kappa Cannoneer on turn three.

**How to read it.** Don't set these beside Gemma's 3-6 on 104. That was against the XMage AI; this opponent plays to win and knows the decks. With one game won between them, the results can't rank the two models. The answers and misplays below say more.

| | Gemma 4 12B (Q4_K_M) | gpt-oss-20b (Q4_K_S) |
| --- | --- | --- |
| Setup | thinking off, temperature 0.2 | medium, temperature 1.0, 65,536 context |
| Games | 19 | 20, with the trial |
| Questions put to the model | 900 | 847 |
| First answer usable | 890 (98.9%) | 785 (92.7%) |
| Given up on, fallback used | 0 | 8 |
| Tokens | 2.6 million | 3.2 million |

Games ran from `2026-12-30_01-43-09` to `04-25-06` (Gemma) and `04-38-38` to `09-20-47` (OSS). No timeouts. A busy OSS turn took about three minutes, the longest about eight.

## Harness bugs, most costly first

**Fixed the next morning, as environment 109** (tests only, not played yet): 1, 2 and 3. The rest are open.

- **1.** Three causes, all fixed. Auto-pay couldn't read Sunken Citadel's chosen color, so it gave up and asked. The questions didn't name the Pact. The right answer was refused over its quotes. Now auto-pay reads the color, the questions name the bill, and when only one ability can pay it, he isn't asked.
- **2.** Extra quotes come off, and `p40,U,p68,U` and `p10:pU` are read as colors. Plans with more than one reading are still refused.
- **3.** Two causes, both in XMage's own list of what can be cast. A loaded Ugin's Labyrinth always counted as one mana there. Eldrazi Temple's second mana counted for anything, which is why Karn was listed. Temple is not the reason Devourer was missing: the note below blamed it too.
- **Not covered by 3:** Eldrazi Temple named in a mana plan paying only one, and the improvise over-count.

1. **OSS lost a game to a Pact it could pay** (`05-29-32`, #90 to #92). Four lands could pay it exactly.
   - It answered `"\"0\""`, the right option in extra quotes. That was refused, and the retry picked the wrong one.
   - The mana question never named the Pact or its cost, so OSS thought it was casting Leyline of the Guildpact.
   - It offered mana that can't pay a Pact: Castle Garenbrig's creature-only green and Sunken Citadel's ability-only green.
2. **OSS's answers are refused over their form.** Extra quotes around a legal id were refused again and again, and cost one whole decision (`06-02-15` #39). Payment plans written `p40,U,p68,U` or `p10:pU` were the largest group of format errors, and part of most fallbacks. Gemma does neither. Stripping quotes is safe; plans need more care.
3. **Lands that make two mana can count as one.** This hides legal plays.
   - `09-20-47`, turn three: two Ugin's Labyrinths with cards exiled, Eldrazi Temple and a Talisman make exactly the seven for Devourer of Destiny. It wasn't offered. It was, two turns later, with seven sources in play.
   - Temple was missed again and again for Eldrazi spells. Labyrinth is sometimes right: Ulamog and a turn-three Karn were offered.
   - The reverse happens too: Karn was listed off Temple mana that can't pay for him, and an improvise spell was listed with too little mana.
   - The cause isn't known. All of it was seen from the guest chair, on Tron.
4. **Floating mana and Eldrazi Spawn don't combine** (`09-06-34`, round seven). With three colorless floating and four Spawn, Devourer wasn't offered. Walking Ballista for three was cancelled with no message, then vanished from the list.
5. **Questions that don't say what they are for.** Each of these cost OSS or Gemma something:
   - A fetch land's search says "Select a Swamp or Mountain card". OSS answered no and lost its first land (`08-57-57` #8). It should name the land, say it is already paid, and say that "no" finds nothing.
   - Vesuva's "Use effect?" doesn't say what the effect is (`06-11-53` #26).
   - Planar Genesis doesn't mark which looked-at cards are lands (`06-11-53` #17).
   - Transmute doesn't say "from your library".
   - Payment advice said Grazer "adds mana before then"; Gemma held it and died (`02-21-11` #23). "Cast it this turn" would be plainer.
6. **X costs don't show the largest X.** Gemma cast Indomitable Creativity expecting X=1, saw only X=0 was payable, and couldn't back out (`04-16-57` #28 and #29).
7. **The guest chair misses two windows:** the opponent's end step, and its own Saga's last chapter. It also has no command for stops; the play page's `Main` stop was switched on for the night and put back after.

## How they played

**Both:** hit face or a creature it couldn't kill while a planeswalker sat on low loyalty; fetched a second Nykthos into the legend rule; drew cards into Narset; cast a second copy of a legend.

**Gemma:**
- Believed Claws of Gix "thins the deck" and fed it its own lands. Its own plan said so on turn one and was repeated in about 100 later prompts. No deck note says it.
- Aimed Fatal Push at creatures too big for it.
- Good: Archon of Cruelty discarded and brought back with Persist by turn five; Saga used in response to its last chapter; Explosives in response to Teferi.

**OSS:**
- **Uses things because they are offered.** Engineered Explosives went off three times without hitting anything of Claude's. Once it wrote that nothing would die, then did it because it was "the only available action".
- **Thinks generic mana must be colorless** (`05-43-11` #88, #98, #166). It held Primeval Titan with six lands in play.
- **Mulligans to find its combo and never counts the cards it gives up.** It mulliganed in 10 of 20 games, once to two cards and once to one. Gemma kept every hand.
- Cracked Tormod's Crypt at an empty graveyard twice.
- Good: Pithing Needle on Boseiju to protect its Saga; discarding Archon to Claude's own Sanitarium and reviving it the same turn; Haywire Mite on Isochron Scepter at once; Emry with three Moxen on turn one.

## Seen working live

- Prismatic Ending counted all its colors from the lands (Gemma, Azorius).
- Castle Garenbrig paid for Primeval Titan (Gemma, `01-43-09`).

## Not covered

- The guest's own slips are in the games too: a skipped land drop, a declined fetch, a Solitude thrown away.
- Bugs 3 and 4 have not been checked from Steve's chair.
