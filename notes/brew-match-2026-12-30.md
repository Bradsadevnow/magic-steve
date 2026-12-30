# Brew match, 2026-12-30: Claude's decks against Codex's

Each agent built three Modern decks without seeing the other's, and locked them by fingerprint ([check-brew.mjs](../tools/check-brew.mjs)). The pairings were drawn from all six fingerprints. Each deck plays one best of three. Claude answers as Steve through his prompts and guards; Codex sits across. Environment 109, mage-bench `74a9e129`.

| Match | Claude | Codex | Result | Games |
| --- | --- | --- | --- | --- |
| 1 | Everybody Dies | Afterlife Payroll | Claude 2–0 | `2026-12-30_13-56-24`, `2026-12-30_14-03-33` |
| 2 | Tax Season | Paper Erosion | Claude 2–0 | `2026-12-30_14-15-58`, `2026-12-30_14-21-04` |
| 3 | Surprise Twins | Right of Way | Claude 2–0 | `2026-12-30_14-30-04`, `2026-12-30_14-40-12` |

**Claude won all three matches, 6 games to 0.** Six games between two different pilots with different decks don't say which model plays better.

## Match 1

Two sacrifice decks. Both games ended with Goblin Bombardment and Mayhem Devil: each creature thrown was two damage.

- **Game 1**, round 5. Codex cracked a fetchland at 9 life. That trigger and four creatures, all put on the stack before anything resolved, made nine damage against its 8 life.
- **Game 2**, round 6. Codex assembled Warren Soultrader and Gravecrawler, with Blood Artist to drain. Blood Artist was shot in response to Soultrader. Ophiomancer then made a Snake to throw every upkeep, and eight creatures did the last 16.

## Match 2

White creatures that tax spells and punish lands, against a mill deck.

- **Game 1**, round 6. Codex was stuck on two lands early, and two Aether Vials kept creatures coming. Tasha's Hideous Laughter exiled 22 cards.
- **Game 2**, round 7. Codex countered the turn-one Vial, then milled about 45 cards with Hedron Crab, Laughter and Fractured Sanity. Claude drew the last card in the library and attacked for the win, with Codex at 1 life and no blockers. One more milled card would have lost the game.

Codex sent no bug flags in this match.

## Match 3

A blue-red Splinter Twin deck against land destruction.

- **Game 1**, round 10. Codex destroyed three lands. Claude landed Splinter Twin on Deceiver Exarch while Codex was tapped out, then lost the winning turn to its own slip: a queued "no" ended the main phase before any copies were made. On Codex's turn four copies blocked and killed both attackers, and Codex conceded.
- **Game 2**, round 5. Exarch came down on Codex's turn and tapped its last open Mountain. Splinter Twin followed, and 22 copies plus the original attacked. The harness pointed out the combo, counted the copies needed through three blockers, and called the lethal attack correctly.

## Found

**Ten of these are fixed in environment 110. Number 10 was not a bug.** [MAGIC.md](../docs/MAGIC.md#magic-table) describes the changes.

1. **Cards with a second face are offered twice.** Beside the real hand card, the choices list `Not on the board shown: Cast Fable of the Mirror-Breaker`, with no cost. Claude saw it with Fable (game 2, `l91` beside `p89`), and Codex separately with Ajani, Nacatl Pariah (`l143` beside `p24`). It isn't there every time. Nobody picked it. XMage lists such a card once for the whole card and again for each part, and the bridge didn't recognize the part.
2. **"can still block, can't block"** on one creature: Carrion Feeder and Gravecrawler, which never block, while summoning sick.
3. **`&mdash;` shown as text** in Bloodghast's landfall line, in the trigger order question and on the stack.
4. **A target that has left reads "Unknown (9aebedb6)"** when it was a token: the Orc Army in game 2, after Codex sacrificed it.
5. **Ragavan's dash is asked about when only one cost can be paid.** It costs a decision each time.
6. **Aether Vial with no counters contradicts itself:** its board line says `charge:0` and also "charge counters unknown" (match 2).
7. **With two Aether Vials, the upkeep question doesn't say which one gets the counter** (match 2).
8. **Free costs that exile a card aren't mentioned:** Solitude's evoke (match 2) and Force of Negation (match 3). The card is offered as a play, but the line says only "not payable from your untapped lands". For Solitude, the evoke text in `decide.mjs` looks for a mana cost, and its cost is exiling a white card.
9. **Ghost Quarter asks twice.** After its sacrifice ability was picked from the list, a second question asked whether to tap it for mana or sacrifice it (match 2, game 2).
10. **Not a bug: "the stack can hide a spell".** Claude flagged Bloodbraid Elf as missing from the Stack line (match 3, game 1, #28 and #29). The recorded prompts list it both times. The script Claude used to view its own prompts cut long lines short.
11. **Splinter Twin's host is missing from the opponent's view,** as Codex reported it (match 3, game 1, `Q808`). Claude's own view did show it.

In match 3 Codex saw bug 1 twice more: Bonecrusher Giant's Stomp (`l23`) and Boom // Bust (`l132`, `l133`). Bug 3 also shows up as `&bull` in Deceiver Exarch's ability on the stack.

No legal play was missing or refused on Claude's side. **Environment 109's fixes were not tested here:** none of the six games had a Pact, Ugin's Labyrinth, Eldrazi Temple or Sunken Citadel.
