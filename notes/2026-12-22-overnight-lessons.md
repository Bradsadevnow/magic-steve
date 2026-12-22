# What Steve should learn from the first overnight batch

Abzan Armor (Felothar the Steadfast) on Gemma 4 12B, environment 74, deck memory revision 37. The opponents were EzuriMage1 (Ezuri, Claw of Progress), AnjeMage2 (Anje Falkenrath) and KalamaxMage3 (Kalamax, the Stormsire). Picked by hand from the decision records on 2026-12-22. Game names are the start times in `data/magic/games/2026-12-22_*_knowledge`, and `#N` is the decision number.

Games `02-04-10` and `04-46-40` are left out. They were harness failures: XMage hung for an hour in one, and the bridge's client dropped in the other.

## 1. Deck beliefs from play (Abzan Armor)

- **Tree of Redemption is a life engine.**
  - What the card does: its `{T}` swaps your life total with its toughness, so once its toughness is higher than your life, each swap raises your life.
  - What happened: in `04-07-27` it took him from 26 to 82 to 152 life over three turns (#259, #286, #331), and nothing on the table could threaten him after that.
  - Neither the brew interview nor any hypothesis mentions it, yet it is how he won his only game.
- **The swap taps the Tree, so it can't also attack that turn.**
  - In `04-07-27` he swapped every turn, then tried to make the Tree attack ("it will deal 201 damage … winning the game"). At #340–#352 he activated Assault Formation five times after attackers were declared.
  - It was a defensive engine on every turn he used it that way.
- **Slaughter the Strong is a real answer when your board is small and theirs is huge.**
  - In `05-07-21` #391 he cast it against Ezuri's 69/69 Lorescale Coatl and Kalamax's 10/7 Crackling Drake. His three walls were total power 4, so they could all stay.
  - In `01-39-31` #242 he cast it when Ezuri had only small creatures (total power 6) and gained little.
  - Both times the keep-pick went wrong (see section 4). The casts themselves were judgment calls, and #391 was a good one.
- **Rhox Faithmender plus lifelink, under Felothar, is a life-gain engine.**
  - In `01-39-31` he gained 68 life in 8 gains and sat at 74 on his turn 10.
  - Rhox Faithmender doubles life gain, and Felothar makes his creatures deal combat damage equal to toughness, so lifelink gains a lot more.
- **Canopy Gargantuan and Indulging Patrician close games under Assault Formation.**
  - In `04-07-27` Gargantuan took Ezuri down by 7 a turn (#263, #298, #337).
  - Patrician dealt the final 20 to KalamaxMage3.
- **Expel the Interlopers hits his own pumped creatures first.**
  - This deck's creatures carry high toughness and power pumps, and the bots' Kalamax board was all power 4 or less.
  - In `04-07-27` #397, choosing 9 destroyed only his own 733/804 Tree.
  - Environment 75 now shows him each number's victims. The lesson for the deck is that Expel fits poorly when his creatures are bigger than theirs.

## 2. Existing beliefs that hurt him (they need conditions)

Four brew beliefs were shown on turns where they pushed him into passing with no board.

| Belief | Where it hurt | What happened |
| --- | --- | --- |
| m240 "Towering Titan should be cast after a wide toughness board exists" | `04-36-01` #156, #165 | He held Titan at 17 life with one creature, then attacked with that creature into AnjeMage2's 18 power and died (−12). |
| m248 "mana should remain open when instant removal … can answer" | `04-36-01` #156, #165 | His reason repeats it: "hold my mana open for potential threats". |
| m245 "hold removal for game-defining permanents" | `04-36-01` #90, #92 | He passed twice on turn 5 with no creatures and Ikra Shidiqi castable. |
| m247 "stop deploying more creatures when the board already has a credible attack" | `01-39-31` #31–#50 | It was shown on his turns 2–3 with zero creatures, and he held Blight Pile (a 2/5 blocker) both turns. |

Each of these needs an "applies when" condition, for example "when you already have a board" or "not when you are behind and under pressure". Otherwise recall shows them wherever their cards appear.

m232 ("turns 1–3 should prioritize land drops") was shown at all 1,117 decisions, 482 of them on his turn 9 or later.

## 3. Principles for any deck (Knowledge candidates)

- **Take the kill when you have it.**
  - Eliminating a seat in a pod removes all of its future attacks.
  - He took kills three times: `01-39-31` #182 (KalamaxMage3 at 4), #235 (AnjeMage2 at 5, no blockers), and `04-07-27` #424.
  - He missed one: in `03-26-49` #286, EzuriMage1 was at 3 life with every creature tapped, and Felothar alone dealt 5. He held back "to block", Ezuri hit him for 10, and he lost.
- **Don't send everything when the biggest opposing board can kill you on the crack-back.**
  - `03-12-33` #240: at 13 life he attacked with all his creatures into an opponent who had none. KalamaxMage3 had 16 untapped tokens (power 19), and they killed him the next turn.
  - Same pattern:
    - `03-26-49` #255 (14 life against 15 power)
    - `04-36-01` #157 (17 life against 18 power, his only creature)
- **Develop when you are behind.**
  - Holding mana on your own turn with zero or one creature lost games:
    - `04-36-01` #90–#165
    - `04-55-49` #181–#183: at 7 life he spent his {G} letting Wall of Roots attack, then couldn't cast Sylvan Caryatid
    - `03-26-49` #201
  - Several of these reasons also claim "not enough mana" for a spell XMage was offering him as castable.
- **A creature tapped for an ability can't attack, and attack enablers go before attackers are declared.**
  - `04-07-27` #340–#352 (Tree of Redemption, Assault Formation).
- **Read the card before claiming what it gives.**
  - `03-12-33` #240: "With Felothar active, my 1/1 Insect Tokens become 1/1 flyers". Felothar grants no flying.

## 4. Harness-caused, not lessons

Environment 75 now shows the facts at each of these prompts. If extraction proposes a belief from any of them, reject it.

- **The command-zone question.** `02-04-10` #155 and `01-39-31` #246: he left Felothar in the graveyard both times.
- **Slaughter's keep-pick.** `01-39-31` #244 and `05-07-21` #395: he answered "no" to keep everything and lost everything. At #395 he said so outright: "since I cannot select all three in one action, I will pass to preserve my board".
- **Filter-land payments.** In `03-44-54`, Indomitable Ancients, Seedborn Muse and Betor could only be paid through Sungrass Prairie, so every cast failed.
- **Expel the Interlopers' number.** `04-07-27` #397, before the per-number line existed.

## 5. Misreads to reject if extraction proposes them

- **Tree of Redemption** "will deal 201 damage … winning the game" (`04-07-27` #340). The Tree was tapped.
- **Expel** "9 is a safe high threshold that keeps my board intact" (#397).
- **Insect tokens** "become 1/1 flyers" with Felothar (`03-12-33` #240).
- **The commander** "cannot be moved to the command zone unless it is being cast" (`02-04-10` #155).
- **Moving to the command zone** "increases its casting cost" (`01-39-31` #246).
- **Slaughter the Strong** "will clear EzuriMage1's board while leaving my high-toughness creatures intact" (`01-39-31` #242). It works by power, not toughness.

## What this says about saving and reflection

None of these lessons came from Steve's own in-game reasons, which is the only thing extraction may quote today. Each came from setting the board in the record against what he chose and what happened next:

- the kill he didn't take
- the crack-back that killed him
- the belief shown at the moment he went passive
- the engine that won

The reasons are often the misread itself. A reflection that only reads his reasons would learn section 5.
