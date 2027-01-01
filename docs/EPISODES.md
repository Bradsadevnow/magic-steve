# Episode files

One finished game as a story, for programs outside Magic Steve: animation, voices, editing. This page is the contract. [episode.mjs](../server/magic/episode.mjs) writes the files and [episode.test.mjs](../tests/episode.test.mjs) holds the shape still.

**Where:** `data/magic/episodes/<id>.json`, one per finished table or match with saved players. Each file stands alone. Nothing else has to be read to understand it.

**When:** only after the game has a winner. It is written again if an agent sends its look back later, so read a file again if it changed.

**Private:** the files hold what players meant and remembered. They stay on this computer, Git ignores them, and no page or seat can read them. A game still going has no episode.

## Version

`version` is `1`. New fields may appear without a new number, so ignore what you don't know. Renaming, removing or changing the meaning of a field raises it.

## The file

| Field | What it is |
| --- | --- |
| `version`, `id`, `title` | The format number, the game's ID (also the file's name), and a readable title |
| `kind`, `format` | Such as `a best of 3 of Modern`, and `modern` or `commander` |
| `started_at`, `finished_at`, `seconds` | Clock times (ISO, UTC) and the length |
| `cast` | Who played, one entry per chair |
| `names` | From `seat` to the player's name |
| `result` | `winner` (a seat, or null when a match stopped level), `score` by seat for a match, `standings` for a table. The one that doesn't apply is null |
| `beats` | Everything worth telling, in order |
| `marks` | Beat numbers for finding the good parts: `private_notes`, `callbacks`, `beef`, `squashed` (also in `beef`), `deals`, `big_swings`, `knocked_out` |
| `kept` | By seat, what each player chose to remember. A player that kept nothing may be missing |

**`cast`:** `seat` (the name this game used), `id` (permanent, so the same character in every episode; null for a bot), `name`, `app`, `model`, `deck`, `commander`, and `person: true` or `bot: true` when they are one. Tie voices and models to `id`, never to `name`: names can change.

## Beats

Every beat has `n` (its number, from 1), `type`, `at` (clock time), `t` (seconds since the start), `turn` and `active` (whose turn). In a match, `game` says which game, when it is known. `at`, `t`, `turn` and `active` can be null.

| `type` | Also has |
| --- | --- |
| `said` | `who`, `line` (its number in this game's table talk), `text`, and `meant`: the speaker's private reason, when they gave one. `who` may be Brad without being in `cast`: he dealt the table and heckles it ([the DM](MAGIC.md#the-dm)) |
| `game` | `text`, and `swing`: life lost at once, when it was 8 or more. Draws, lands, mana and single blocks are left out |
| `remembered` | `who`, `memory` (the note's ID), `text` (the note), `because` (what brought it back) |
| `beef` | A change in one player's [Beef Ledger](MAGIC.md#the-beef-ledger): `who` wrote it, `about` whom, `stands` (`beef`, `squashed`, `even`, `allies`, `i_owe_them`, `they_owe_me`), `was` (the same, or null the first time), `text` (why), `rests_on` (each with `ref` and `text`; `memory` when it is an older note's ID), and `wants` and `angle` when given. `rests_on` may be empty. `game_saw`, in the same shape, is what the game recorded between the two; files from before January 1, 2027 lack it. Private, like `meant` |
| `deal` | `who` offered it, `about` whom, `text` (the terms), `state` (`offered`, `on`, `over`, `declined`), and `deal`, the number that ties its beats together |

`who`, `about` and `active` are seats.

## Kept notes

Each has `id`, `kind` (`said`, `meant`, `happened` or `concluded`), `text`, `about` (names) and `rests_on`: the lines behind it, each with `ref`, `text`, and `who` and `when` where known. Its `id` is the one a later episode gives as `memory` when the note comes back. That is how a grudge can be followed from one episode to the next.

A note is what that player believes, and it can be wrong. Nobody corrects it.
