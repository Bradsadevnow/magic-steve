# Handoff

Updated December 17, 2026. Resume in the **Magic Steve** checkout on branch `magic-steve`. Verify the Git root and preserve the working tree. Read [AGENTS.md](../AGENTS.md) and use the [documentation map](README.md) to find the owning guide.

## Next session

1. Use Jund exchange 60 as a fixed extraction input. It completed with zero proposals before the diagnostic report existed. Run extraction again with a reachable provider, then open **Workshop → Deck Memory → Extraction details** to review the latest attempt. The [Elven Empire Phase II calibration](COMMANDER-ROADMAP.md#phase-ii-calibration-game) is a separate recorded input.
2. Check citations with **Inspect decision #N** in Planner. Judge whether the recorded position supports the wording, and whether the lesson would change a future choice under stated conditions. Tune extraction on the same input before collecting fresh training games. [Calibration decision](DECISIONS.md#d-030-calibrate-extraction-before-measuring-learning-2026-12-16-status-accepted)
3. On a new match, verify a linked execution receipt in Planner and confirm an offered cast from exile through resolution. The existing Ragavan replay covers the offered choice and the scripted boundary covers submission.
4. Steve vs. Steven ran live once (2026-12-18_20-36-40, Jund over Dredge on turn 12, Steven at −1). Seating, the shared `match.id`, the bridge-log ending on port 19001 and the split Planner worked. Both seats recorded the wrong winner, fixed in environment 47. That game's `result.json` and Workshop recap still call it a loss. The second match (2026-12-18_21-12-41, environment 47) recorded the winner right on both seats; Steven flashed back Lava Dart 5 times and left 1 of 8 land drops unused. Steve won on one land after a one-land keep and passed Wooded Foothills three times with the land-drop line showing (Gemma's call, recorded). Next: one or two games with `MAGIC_MIN_TOKENS=8192` against the 4096 games, comparing cap hits, runaway latency and recoveries. [Steve vs. Steven](MAGIC.md#steve-vs-steven)
5. Watch how the planner pairs a task's `uses` with its criteria. In the first environment 34 game (2026-12-18_01-33-59, a win over Mardu Energy), "Use Wrenn and Six -1 targeting Mage" had the criterion "the opponent controls no creatures". That was met at #102, before he used the -1 at #110–112, so the task completed before its ability was used. If this repeats, have the planning prompt pair each `uses` ability with criteria that only its effect can satisfy.
6. Strict payment by mana ability (environment 49, 2026-12-19) is tested offline and its bridge behavior checked on a fixture table, but not yet in a real game. In the next game, look for accepted plans with rocks or nonbasic lands in **Mind & Scoring → WireSteve → Delegated payment**, and check that the cast after a strict one isn't cancelled. Multi-ability sources (shocklands) stay unsupported until XMage's ability-question order is observed for a generic pip. [Mana sources by ability](MAGIC.md#mana-sources-by-ability)
7. Upgrading attempt results beyond `unknown` needs the XMage bridge (`mtg-core`) to send stack ids, the chosen ability and targets, and to log resolutions, counters and fizzles.

## Current state

Last updated: 2026-12-19

The working tree has Modern and Commander environment 49 and legacy Table environment 32 (December 19: 49 judges strict payment sources by their mana abilities, accepts extra mana, and separates illegal plans from unsupported ones; December 18: 48 draws stack abilities as abilities, tells him when a cast he started was cancelled from inside, defaults holds by card type, and makes the Magic token floor a setting, `MAGIC_MIN_TOKENS`; 47 shows flashback as a cast from the graveyard with the spell's text, says when an offered land drop is unused and which of his holds names it, notes that dredge returns a card to hand, scopes hold policies by "actions" with land_drop evidence, and reads the winner right when both bridges report player_dead; 46 adds zone_count criteria, labels XMage's alternative-cost question with what his lands pay and records the result, and tells removal without "player" to add it; 45 says which cast mode his lands pay, records a suspend as a suspend, and reads the game's ending from the bridge log; 44 states the criteria shape, shows slot-only operation shapes and reads criteria keyed by kind; 43 cut every example from the planning prompt; 42 rewrote its examples with labels; 41 refuses ops with unread fields instead of dropping them and stops advertising speculative ids; 40 resolves reply-local labels and card-id "after" with failure isolation; 39 normalizes planner op aliases with provenance and flags duplicate tasks; 38 adds a life criterion, salvages broken planner ops with actionable retries, and names alternative casting modes; 37 keeps card identity in criteria and separates direct mana from fetch activations, from the first Gemma 12B game; 36 gives the shockland question its hand and mana facts and follows each payment to the next untap; 35 works out restrictions, land types and landwalk from the board, checks defend commitments, holds planning until a cast finishes, and asks a why for each new strategy; 34 adds ability tasks with exact-ability readiness and execution attempts; December 17: 33 shows Steve the task tracker, with optional deferral reasons and per-game task numbers; 32 lists what activate options can do, so Equip is visible; 31 shows exiled cards' costs and what X costs; 30 makes library searches name the cards that fit and refuse the rest; 29 is the planner contract, with strength separated from kind, control `max` and `player`, and a defend kind; 28 shows the cost and what's owed at payment steps; 27 brought exile with ids and rules). The checked-in base is `3431d93`. The Windows launcher uses port 3740 and defaults to GPT when configured. Set `STEVE_BRAIN=local` to use Unsloth. XMage uses port 17171 and the bridge normally uses 19000.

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
