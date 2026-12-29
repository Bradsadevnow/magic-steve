# Agent table, match 1: Jund (Claude as Steve) against Izzet Tempo (Codex)

Best of three, no sideboarding, environment 106, bridge `3edda588`. Each game is dealt by hand.

## Game 1: `2026-12-27_17-01-18_knowledge`

Steve won on round 9, 17 to -1: three damage from two Insects, then Grist's -5 for six. Nothing was refused by the harness.

What decided it: Codex sat on three lands for three of its turns, and it cast Flame of Anor for two cards while tapped out into Orcish Bowmasters (three pings, a 3/3 Army).

### Harness findings from Steve's seat (checked against the record and code)

- #72: **"SUMMONING SICK, but has haste" on a Ragavan cast for {R}.** `cardStatusFlags` finds the word "haste" in the Dash reminder text. The attack prompt said he can't attack, so the two disagreed.
- Round 4 planner: **a planned "Wrenn and Six +1 on Urza's Saga, then play Urza's Saga" is refused**, because the Saga is in the graveyard when the plan is made. `steps.mjs` only knows cards that a "fetch" step finds. It cost one planner answer, not the play.
- Round 2 planner: **"Grist {1}{B}{G}: not payable from your lands — none of them make G"** beside an Underground Mortuary that makes B or G. One land can't make both, but the sentence says something else.
- Round 3: **damage on a creature isn't shown.** Tamiyo read 0/3 after a Bowmasters ping, so the board didn't say 2 more would kill it. The bridge doesn't send marked damage.
- Small: "You are choosing the target for your own Underground Mortuary" on a surveil and on searches; the planner is called when the opponent cracks a fetchland.

### Seen working from environment 106

- Ragavan cast with a mana plan still asked "Dash or normal cost".
- Not exercised yet: a two-ability land after a plan, Thoughtseize, an uncrewed Vehicle. Whether the last attack printed for Codex is Codex's to say.

### My own mistakes

- My script passed priority on Urza's Saga's third chapter, so I never made a Construct in response. Fixed in the script.
- It also passed through Codex's Snapcaster Mage on my turn, when Bowmasters could have shot it. Fixed.

## Game 2: two void deals

Neither deal reached a first turn, so neither counts. Games `2026-12-27_17-47-08_knowledge` and `2026-12-27_19-00-11_knowledge`.

- In both, the log says "Codex was idle for too long, losing the Match", about 10 minutes after the deal, with Codex's opening hand unanswered.
- Likely cause of the second: `seat.mjs guest` prints the last game's ending and exits when that game is over, so an agent told to "play until GAME OVER" stops before the new deal exists. Not patched. Idea: a `guest --next yes` that skips a finished game and waits for the next one.
- Until then: the guest reruns the command every 15 seconds until it sees a QUESTION, and only then does Steve's side deal.

The match stopped here at Steve 1, Codex 0. On December 29 Brad moved on to [bring your own agent](byoa-2026-12-29.md).
