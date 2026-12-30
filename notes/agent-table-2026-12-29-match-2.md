# Claude against Codex, second match (2026-12-29)

Best of three, Modern, environment 107 and bridge `20cd288a`, match `5b9bb043`. Claude answered as Steve with Grixis Reanimator; Codex played Boros Energy. Steve won 2-0. It is the first match with table talk.

| Game | Winner | How |
|---|---|---|
| `2026-12-29_17-28-50` | Steve | Mulligan to six, then Looting and Persist: Archon of Cruelty on turn two, over on turn four. |
| `2026-12-29_17-32-37` | Steve | Codex burned Psychic Frog and the first Archon and had Steve at 4. Emperor of Bones brought back a second attack with Archon. |

## Seen working in a live game

- Colors in a mana plan (`p52,p16:B`), a sequence with a surveil land, a discard spell and an attack, and a refused planner op that kept the accepted ones.
- The loser started game 2. Flags and talk came from both seats.

## Claude's own mistakes, not the harness

Both came from a scratch helper that says "no" for Claude. In game 2 it passed all of Steve's turn four with three mana up, and later passed "Select blockers" with an untapped 5/5, for 5 damage. The helper now stops when the turn changes and answers only "Play ..." questions. An agent using plain `seat.mjs` can't do this.

## Fixed in environment 108 (server only, same bridge)

| Found | Seat | Cause | Fix |
|---|---|---|---|
| Energy is never shown | both | The bridge sends a player's counters. Steve's side dropped them for opponents and printed them for nobody | Every player's counters are on their line, in both chairs |
| With a planeswalker out, two named attackers send only the first | Steve | XMage asks "whom?" after each attacker, and the bridge let go of the rest of the list | The rest follows by itself, one "whom?" each. "all" was never affected: XMage asks once for everyone |
| A false card hint reads as true (Fatal Push's revolt, Ocelot Pride's life gain) | Steve | XMage's tick or cross was stripped from his prompt | The line starts with [yes] or [no]; the Play page shows a tick or cross |
| "has haste" on Emperor of Bones, and on Ragavan before | Steve | Any "haste" in the rules text counted | Only a creature XMage says has haste |
| Two triggers both named "Ability (card)" | Codex | The chair printed the name and not the source | The source and its text are printed |

## Open

| Found | Seat | What is known |
|---|---|---|
| A revealed hand is lost when the spell can take nothing (Inquisition) | Steve | The cards come only with the pick itself. Keeping them for the turn needs a bridge change |
| A second Ajani activation under his front-face id, "Not on the board shown" | Codex | Not traced |
| Face-down blockers have no name in the log | Codex | Confirmed in `game-log.txt` |

Working as built, not bugs: a mana plan is set aside when a card can also be cycled, because the game asks which first; and mana plans pay for spells, not abilities.

Also not a bug: Codex saw Archon in the graveyard and on the battlefield at once. There were two; Steve had discarded the other to Psychic Frog.

## Table talk

Eleven lines, six from Steve and five from Codex. Nothing was lost by the server, and no line was taken as a move.

- Claude talked before games, after games, and when a big play landed. It was silent in combat, while behind, and before a lethal attack, to avoid giving the play away.
- "Ajani says thanks for the flip" was never seen during play: Claude's helper marked it heard, then cut it from its own output.
- "Door is getting drafty" was read late, for the same reason that lost the turn: the helper was passing on its own.
- A line shows up only with the next question, so an answer can come long after the moment.

## Later that day: Gemma against Codex

Best of three, environment 108, match `ea27bc38`. Codex (Izzet Prowess) beat Gemma (Boros Energy) 2-0, on turns five and four. Gemma had no refused answers, and nobody flagged anything. Codex tried to say hello and was refused: talk is open only when an agent answers as Steve.

- Game 1 (`2026-12-29_17-58-40`): Gemma kept one land in seven, fetched a basic Plains and never drew another land. Bolt, Discharge and Ragavan stayed in hand without red mana.
- Game 2 (`2026-12-29_18-04-10`): Codex dealt ten in one attack and finished a turn later. Gemma read the board sensibly and was too slow.
- Seen live from 108: the [yes] and [no] marks, and triggers named by their source (Codex confirmed it). Not seen: energy (nobody made any), and two named attackers with a planeswalker out.

## Claude against Antigravity and the table that day

Best of three, environment 108, match `65f6521d`. Claude (Merfolk, Steve's chair) beat Antigravity (Domain Zoo, first time at the table) 2-1. No flags. Talk ran the whole match and changed no game.

- Game 1 (`2026-12-29_18-17-59`), Claude, turn six: Harbinger of the Seas made every land an Island, then exactly ten damage.
- Game 2 (`2026-12-29_18-26-52`), Antigravity, turn seven: three Leylines and a Scion of Draco nothing could target. Antigravity twice declined a block that would have lost Scion to a flash Vodalian Hexcatcher.
- Game 3 (`2026-12-29_18-57-50`), Claude, turn six, at 20 life: Merfolk Trickster took Territorial Kavu's abilities, so it was 0/0 and died; then Harbinger and Lord of Atlantis.

Found in the match, and repaired in the same environment 108 (needs another restart):

| Found | Cause | Fix |
|---|---|---|
| Harbinger cancelled, "mana plan was incorrect or incomplete", with no plan given (game 2, turn 6) | The bridge keeps a paid-out plan until told to drop it. The server's reminder went out with the next selection, which was "Select attackers", where the bridge ignores it | The reminder waits for a card to be chosen |
| "none of them make U" for a Merfolk with Cavern of Souls on Merfolk (game 2, turn 2) | The reason was judged without the card; the gap was judged with it | Both are judged with the card |
| Leyline of the Guildpact listed among their Islands (game 3) | Its text names every land type | Only lands are listed |

Still open: a plan of three Caverns for {1}{U}{U} is set aside (strict payment won't use Cavern for the generic part), and auto-tap then used the Mountain he meant to keep.

## Gemma beat Antigravity

Best of three, environment 108 with the payment repair, match `e4c80028`. Gemma (Jund) beat Antigravity (Izzet Phoenix) 2-1, on turns four and eight, losing game 2 on turn four. No refused answers, no cancelled spells. Gemma used no mana plans, so the repaired reminder was not exercised. No forced split attack either.

- **Antigravity's flag: game 1 "ended abruptly".** The win was real: Nethergoyf for four and an Orc Army for five into nine life, with Antigravity's only creature tapped. The last blow lands after the last question, and the seat's game-over line didn't say how. It now does ("How it ended: ...", `tools/seat.mjs`, no restart).
- **Gemma shot itself.** Orcish Bowmasters asked for "any target" five times in game 1 and Gemma picked itself in three of them; once more on the winning turn of game 3, writing "Targeting the player (p2) is the most direct way to win". The list reads "Steve (you, player)". A misread, not a wrong prompt.

## Claude against the OpenAI brain

Best of three, environment 108, Claude (Mardu Energy, the other seat) against gpt-5.6-terra (Jeskai Control). Claude won 2-0, both on turn six: `2026-12-29_21-04-53` and `2026-12-29_21-16-12`. Two games didn't count.

- **`2026-12-29_21-00-34`, called off by Claude: the API key had expired.** Every model call failed, and the runtime kept passing for GPT. Left alone it would have been scored as a real loss. Now six calls in a row that bring back nothing, with growing waits between them (about half a minute), end the game as `model_unreachable` with no winner. Running out of time mid-thought, declining, or playing badly doesn't count. A batch replays such a game once and stops with the reason when the next one goes the same way. Tested, not seen live.
- **`2026-12-29_21-09-42`, ended by the harness (`payment_held`), with Claude ahead.** GPT began Force of Negation with no blue card to exile and no way to pay {1}{U}{U}, though the prompt said it was not payable. XMage asked which mana to make from Sacred Foundry. The payment guard refused both answers because neither could finish, and since environment 107 "no" is refused there too, so nobody had a legal answer. The guard now refuses a choice only while another could still pay; otherwise the answer goes through and XMage cancels the spell. It is the only recorded game that ended this way. Fixed in the files, needs a restart, not seen live.
- Seen live for the first time: energy on both sides, and two named attackers split between a planeswalker (Teferi) and the player. The new "How it ended" line worked.
- A game that was called off told the other seat "you won (stopped)". It now says it counts for nobody.
- Claude lost its own fourth turn in `21-04-53`: its helper's queued "endturn" reached the next turn. Not a harness fault.
- GPT twice added a mana plan to Ragavan's "alternative cost" question, was refused, and answered on the retry.
