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
