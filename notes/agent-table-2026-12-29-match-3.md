# Agent table, 2026-12-29: Affinity against Gemma, Izzet Prowess against GPT

Both matches ran on environment 108 at commit `659586f`. Claude sat in the guest chair and won both 2–0.

| Match | Steve's chair | Games |
| --- | --- | --- |
| Affinity vs Valakut Titan | Gemma 4 12B | `2026-12-29_22-11-12`, `2026-12-29_22-16-09` |
| Izzet Prowess vs Yawgmoth / Creatures Toolbox | GPT (`openai`) | `2026-12-29_22-24-30`, `2026-12-29_22-29-13` |

GPT's two games: 103 calls, about 306,000 tokens in and 7,000 out. 102 of its 103 first answers were legal.

## Found and fixed (in the files, needs a restart)

1. **A Pact that couldn't be paid got through** (Gemma game 1, #33 to #56). The debt check had refused Summoner's Pact seven times. With Simic Growth Chamber's trigger on the stack it called the payment uncertain, which was right: fetching Arboreal Grazer could pay it. But the advice was impossible ("only if" none of the three lands goes back), and taking Primeval Titan wasn't refused, because Planar Genesis ({G}{U}) counted as a way out with one green or blue source and a red one. Now a card counts only if its colors can be paid, and the advice names the land to return. Replayed on the recorded decision: Titan is refused, Grazer is offered.
2. **Carrion Feeder was offered as a blocker** (GPT game 2, #70). The prompt said "can block p159 Monk Token" and counted it as the one creature able to block, beside its own "can't block". GPT tried it and XMage refused. Such a creature is no longer described or counted as a blocker.
3. The guest seat can name a color in `--mana` (`p5:U`), as Steve's chair already could.

## Left alone

- GPT sacrificed two Gilded Geese to Carrion Feeder to "dodge" a Lava Dart aimed at its own face. The prompt showed the target ("→ Steve (you)"), so this is a misread. It cost GPT its only flying blockers.
- GPT sacrificed or blocked with its Cat on purpose in both games to flip Ajani.
- Gemma paid its Pact in game 2, after fetching Dryad Arbor with Green Sun's Zenith.
- Claude's cast of a second Kappa Cannoneer was cancelled because the guest's `--mana` list named artifacts for improvise. That list takes mana sources only.

Still not seen live: the dead-model stop, the payment dead-end repair, and the three fixes above.

## Claude against Codex, third match

Best of three, commit `9c10702`, match `ede630c2`. Claude answered as Steve with Valakut Titan; Codex played Hammer Time and won 2-0, both on Codex's second turn.

- Game 1 (`2026-12-29_22-45-42`): Battlefield Improvisation put Colossus Hammer and Leyline Axe on an unblocked Esper Sentinel. Steve had tapped everything for Planar Genesis.
- Game 2 (`2026-12-29_22-48-25`): Steve destroyed the Hammer with Boseiju in response to its equip. Codex cast a second Hammer with the Plains Boseiju gave it. Destroying Lavaspur Boots instead would have stopped that turn's attack.
- Table talk worked both ways.

**Open: the Pact check doesn't count Nykthos.** In game 1 (#25 to #32) it said "at most 3" with Breeding Pool, Dryad Arbor, Nykthos and Leyline of the Guildpact in play, which make four green. `mostFrom` reads devotion, but the shared mana reader drops "Choose a color. Add an amount…" before that. The refusal is wrong on paper. Left alone before the bench: paying this way means making the mana by hand while the bill is on the stack, and that has not been seen to work through the bridge. Try it live first.

The repaired Pact check and the "can't block" repair did not come up in this match.

## Claude against Codex, fourth match

Best of three, commit `9c10702`, match `b2c48957`. Claude answered as Steve with Valakut Titan; Codex played Azorius Control. Claude won 2-1.

- Game 1 (`2026-12-29_22-55-51`): Steve won on turn four with 21 Valakut damage.
- Game 2 (`2026-12-29_23-02-57`): Codex won at 25 life. Ten damage attacked into 7 life; Dryad Arbor as a surprise blocker would have left Steve one short.
- Game 3 (`2026-12-29_23-24-51`): Codex's Day's Undoing gave Steve Green Sun's Zenith and Primeval Titan. Zenith fetched Dryad, and three lands made 18 Valakut damage in one turn.

Found, not fixed at the time (the first is now, see [the payment fixes](#payment-fixes-before-the-bench)):

1. **Castle Garenbrig can strand Primeval Titan** (game 2, turn five; bridge). The bridge's payment solver only reads filters that cost one mana, so it has no plan for {2}{G}{G},{T}: six green. It then taps lands in battlefield order. With Dryad out and Battlements ahead of Castle, Castle came up one mana short. Answering "no" only asked again, and the failed payment hid Titan for the rest of the turn. It works when Castle is the first untapped land and the pilot picks the filter. This is the likely one to cost Gemma games with Valakut Titan.
2. **The Pact check trusted a creature** (game 2, turn three). It said PAYABLE "in the right colors" when the green came from Dryad of the Ilysian Grove. Codex bounced Dryad on its next turn, so that Pact would have lost the game. It should name what the payment depends on.
3. The Nykthos finding from the third match still stands.

Seen working live: two Pact payments, explicit payment plans, Castle's filter, and the payment check refusing Castle's one-mana ability when it could not finish Titan (game 3, #686). The filter's number on that question changes with the board, so it must be read each time.

## The same decks, seats swapped

Claude in the guest chair with Azorius Control, against Valakut Titan. Commit `9c10702`.

- **Against Codex** (match `b6b64624`): Codex won game 1 (`2026-12-29_23-33-11`). Codex ran out of usage in game 2 (`2026-12-29_23-41-46`), so the match was stopped at 1-0. It has no winner. Stopping the run only takes effect after the current game; ending the game needed its own stop.
- **Against Gemma 4 12B**: Claude won 2-0 (`2026-12-29_23-57-33`, `2026-12-30_00-07-58`). In game 2 Gemma lost to a Summoner's Pact it couldn't pay.

Claude skipped a whole turn in each Codex game by passing without reading which turn the next question belonged to. That was Claude's scripting, not the seat's: `--q` prevents it when it is used.

Fixed in the files (needs a restart):

1. **The Pact check offered a way out that couldn't be cast** (Gemma game 2, #56). It counted Arboreal Grazer, which the Pact could find, but the only untapped land made colorless mana. A found card now has to be castable with the colors he has. Replayed on the recorded decision: the cast is refused.
2. **A bounce land's question called the pick a loss** (Gemma game 2, #31, #55). On turn four Gemma returned Simic Growth Chamber to its own trigger to avoid "sacrificing" Nykthos, and on turn six it called the pick a sacrifice again. (On turns one and two it played the bounce land as its only land, with Castle Garenbrig and Nykthos in hand, so it had to return itself. That was a misplay.) The line now says the land goes back to hand, and that picking the bounce land itself undoes playing it.

Open:

1. **Prismatic Ending counts too few colors** (XMage; both seats; fixed, see [the payment fixes](#payment-fixes-before-the-bench)). In Codex game 1 it was paid from four lands making white, blue, black and red and did not exile a four-mana Leyline. Repeated against Gemma with three colors. XMage picks a dual land's first color by itself for a generic cost, unless `CardImpl.caresAboutManaColor` says the card cares. That list has sunburst and "if {R} was spent" but not converge. It decided Codex game 1: without Leyline, the last Forest would not have triggered Valakut.
2. **No stop in the opponent's upkeep or draw step** (bridge; both seats). XMage's default skip settings are used. Silence and Orim's Chant can only answer something already cast or triggered. A Pact's trigger does open a window.

## Show match: Claude 2, Codex 1

Claude in Steve's chair with Affinity, Codex as the guest with Boros Energy, best of 3, played for an audience. Commit `9c10702` was live. Games `2026-12-30_01-07-09` (Claude), `2026-12-30_01-15-14` (Codex), `2026-12-30_01-19-53` (Claude). No crash or stall, and table talk ran both ways throughout.

Open when this was written:

1. **Automatic payment can pick colorless for a card that counts colors** (game 1, #16; fixed, see below). Engineered Explosives for X=1 was paid from Urza's Saga's {C} with Mox Opal untapped, so it entered with no counters. Payment plans don't cover X costs, and the seat was told the plan was set aside. Same family as Prismatic Ending: the payment should favor colors for sunburst and converge.
2. **The stack doesn't say which mode was chosen.** Captain James T. Kirk's trigger showed all its modes, for a choice the opponent has already made in public. The bridge sends only the ability's full text.
3. Payment plans don't cover abilities (Urza's Saga, equip), and a painland can't be named for a generic cost even with a color given. Both are refused with a reason. Automatic payment was right each time here.

Seen working: Pithing Needle offered the flipped Ajani's name, Metallic Rebuke with improvise, Welding Jar regenerating a Construct through Thraben Charm, the legend rule on Mox Opal, warp and recasting from exile being offered, and trample assignment.

## Payment fixes before the bench

Written the same evening in mage-bench, for both seats. **Installed on the desktop that night; the laptop still needs a rebuilt bridge, the changed XMage engine and both servers restarted.** Castle Garenbrig and converge were then seen working in live games ([the night bench](night-bench-2026-12-30.md)). Sunburst has only been tested with a scripted XMage.

1. **Castle Garenbrig pays for creatures.** The payment solver now reads a land whose own cost is several mana, and sets aside the lands that pay it. For Titan with the Castle, a Forest, a Growth Chamber and Urza's Saga, the Castle is started first and the other three feed it. The six green count only when a creature is being paid for. With six or more lands it now uses the Castle and four others, which leaves one untapped.
2. **Spells that count colors get as many as the lands allow.** For converge and sunburst, each tap picks a new color before a repeat or colorless, and the bridge answers which color a dual makes. A mana plan that names its sources still comes first. The cost of this: it will spend a Treasure or a point of life for one more color, and the pilot no longer picks which colors go to a sunburst spell without a plan.
3. **XMage asks before it picks a dual's color for a converge spell** (`AbilityImpl.caresAboutManaColor`), as it did for sunburst. Three cards that count colors without saying converge to XMage are still missed: Chamber Sentry, Springmantle Cleric and Steel Exemplar.
