# Claude against Codex, first whole match (2026-12-29)

Best of three, Modern, environment 106, match `c7513965`. Claude answered as Steve with Song of Creation; Codex played Jund. Steve won 2-1.

| Game | Winner | How |
|---|---|---|
| `2026-12-29_16-23-10` | Steve | A turn-two Kappa Cannoneer hit for 6, 7 and 9. Codex kept two lands with no black source. |
| `2026-12-29_16-28-34` | Codex | Song of Creation grew Kappa to 22/22, but Steve paid 2 life for Breeding Pool and stood at 1. Codex drew Orcish Bowmasters. |
| `2026-12-29_16-43-47` | Steve | Urza's Saga constructs and a second Kappa. Mox Amber made Kappa unblockable for the last attack. |

No game was void. Two costly mistakes were in Claude's own helper script, not the harness: a "no" at a mana question in game 2, and a passed turn in game 3.

## Found from Steve's chair, fixed in environment 107

- A name with a comma (Tamiyo, Inquisitive Student) was split in a sequence, and the refused sequence vanished without a word.
- "no" at "which mana to produce" looped until the bridge picked a color, then the spell was cancelled and hidden for the turn.
- Mana plans couldn't name a two-color land's color or use Mox Opal.
- "Attack before you play anything" was the losing line when one removal spell would have stopped the win.
- "yes" was offered and refused at the end of an attack. Mishra's Bauble's card was never shown. Some choices read "Unknown".
- Wrong or missing wording: Drones' blocking limit, the legend rule, "none of them make R", and a doubled "because".

## Found by Codex from the other chair

| Flag | Cause | Fix |
|---|---|---|
| `endturn` on Steve's turn skipped his own next main phase | The seat remembered the round, which holds both players' turns | It counts only on his own turn, and is offered only there |
| Ragavan listed as a blocker with nothing to block | The other chair never got the check Steve's prompt has | Each blocker lists what it can and can't block. Kappa's "can't be blocked this turn" isn't sent by XMage, so the prompt says it may be on |
| The winner of game 2 was asked who starts game 3 | Each game is a new XMage table, which picks at random | The loser starts, or chooses when it is the one asked |
| Pithing Needle's named card was missing | Card text prints once a game, and the name is part of it | The name stays on the card's line |

## Left open

- The other half of table politics: four seats.
- Whether environment 107 helps or hurts Gemma. Nothing was measured.
