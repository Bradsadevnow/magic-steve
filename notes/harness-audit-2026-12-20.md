# Harness audit: eight Commander games, December 19–20, 2026

The question is no longer whether Steve can play. It is whether the harness turns what he means into what happens. This audit goes through every refused move, retry, fallback, bridge action and refused planner operation in the eight finished autonomous Commander games, and gives each one a single responsible party. All game folders were read only.

- **Tool:** `node tools/harness-audit.mjs --games <ids> [--out report.md] [--json audit.json]`. The JSON keeps Steve's original output next to the harness's verdict for every incident. Rerun it on the next batch to compare.
- **Games:** Terra (gpt-5.6-terra) played 6 (3 wins); Gemma 4 12B played 2 (1 win). Decks were Eldrazi Unbound and World Shaper, against XMage's CPU with Elven Empire or Devour for Power.
- **Categories:** observation, reasoning, expression, validation, execution, consequence, continuity, plus `no_op` (a refusal that changed nothing) and `unknown`. A planner op refused only because an earlier op in the same reply was refused is a **cascade**. It is listed under its root and not counted: there were 49.
- **How categories were assigned:** by rules over the recorded error text. Each rule's reading was checked by hand on the recorded prompt or raw output before it was written down (the flying and intimidate cases, Bane's summoning sickness, the Temple payment, the escaped quotes). A rule is still a reading, so the rule name is kept on each incident.

## 1. Does the running bridge send `source_id`?

**Not yet in any recorded game.** The jar with the stack-source patch (`.bridge-build/mage-steve-bridge-6e69a2f98369383b.jar`) was built at 13:33 on December 20. The launcher's `.bridge-build/current` points at it. The bridge log (`C:/Users/bradl/dev/steve-bridge-game-19000.log`) stopped at 13:06, when the last game (`2026-12-20_17-55-48`) ended. No observation in any game folder contains `source_id`, and no bridge was running when I checked (only XMage on 17171). The next game will be the first on the patched jar. To confirm it, look for `source_id` on stack items in that game's `observations.jsonl`.

Until then, the **consequence** category can't really be measured from these records: the activation journal can't tell two identical activations apart. The 0 below means "not observable", not "none".

## 2. The headline

| | Terra (6 games) | Gemma 12B (2 games) |
| --- | --- | --- |
| Reasoning | 10 | 2 |
| Expression: the schema can't say it | 38 | 7 |
| Expression: format slips | 7 | 68 |
| Validation | 10 | 0 |
| Continuity | 1 | 22 |
| No-op | 12 | 1 |
| Unknown (bridge cancelled a cast) | 5 | 6 |

- **Terra knows what it wants; the schema often can't carry it.** 38 of its 45 expression failures are schema gaps: strict payment can't name a source (12), a defend or protect policy for a creature still in hand (8), a goal that is already true such as "survive the next combat" (7), "don't spend this permanent" with only a hold kind that means "keep in hand" (6), a plan placed straight under a strategy (3), and holding mana while naming the cards (2).
- **Gemma's planner failures are interface compatibility, not strategy.** 68 of its 75 are format slips. The biggest is 25 replies with backslash-escaped quotes (`"name\":\"Hearthhull…`) that Gemma writes itself: they appear in no prompt it was given. Then 4 decision replies where the "why" string was left open before the next key, misspelled card names (6, mostly "Hearthull"), invented criterion kinds (`hand`, `draw`, `pass_turn`), and invented tags. It has only 2 reasoning failures in two games.
- **Gemma's continuity count (22) is harmless.** It keeps sending `keep`, `revise` or `abandon` for entries that are already closed, or for an `obj1` that never existed. Nothing in the game changes. It is a sign it doesn't track the ledger's ids, not that a plan was lost.
- **Observation: 0 by rule, one by hand.** At `01-21 #102` the blockers prompt listed Blast Zone's activation as a choice and carried a targeting note that doesn't belong on a blockers prompt ("passing cancels the whole spell"). The harness then refused that pick. Everywhere else I checked, the information was in the prompt: flying and intimidate were on the attacker's line, and Bane was marked `SUMMONING SICK`.

## 3. What it cost in the games

| Cost | Count | Where | Category |
| --- | --- | --- | --- |
| A main-phase cast lost; the runtime passed instead | 5 | `17-45 #35, #49, #64` (three in Terra's 8-turn win), `12-19 23-42 #54`, `01-33 #73` | Expression (strict payment can't name Cinder Glade, Vernal Fen, Urza's Tower, Temple of the False God or floating mana), then the retry underpaid or was told "keep strict payment or pass" |
| A block or activation lost | 1 | `01-21 #102` | Validation |
| A land drop lost | 1 | `17-55 #181` (Gemma) | Expression: an unclosed "why" string, twice |
| A cast cancelled by the bridge | 11 | five in `16-26`, four in `02-05`, two in `17-55` | Unknown: whether the harness should have refused an unaffordable cast or the payment path failed |
| A refused block silently became no block | 5 | `01-33 #68`, `16-26 #195`, `17-21 #215, #240, #289` | Reasoning (blocking a flyer), plus an execution gap: the corrected block never reached the game. No block was the only legal answer each time, so it cost nothing *this* time |

## 4. Findings, most expensive first

1. **Strict payment throws casts away.** When strict payment can't name a source, Steve is told to leave the plan out. His retry often still names sources and underpays, and after two tries the runtime passes. Five casts were lost this way. The fix direction: when strict payment can't express the payment, use auto-tap for that cast instead of spending the retries.
2. **Gemma's format slips can be repaired deterministically.** Undoing the escaped quotes in `17-55` plan #13 recovers 5 ops where salvage keeps 1. The unclosed-"why" pattern (`... depends_on": [...]`) has one fixed shape. The retry hint makes it worse: `brokenOpHint` reads `"mid_game"` inside a `"when"` list as a key with no value, and blames a life criterion whenever the text says "life". Gemma was sent the wrong fix 7 times and repeated the escaped-quote break on 8 of 14 retries.
3. **Validation false positives.**
   - The atomic-task check refuses one action whose text mentions its cost, trigger or wait (5): "Tap eight lands and cast Darksteel Monolith", "Attack Mage with Bane; exile …".
   - A policy revise is refused because the stored policy still names a token that left (2). The error never says how to replace the card list, so the policy can't be repaired.
   - The blockers prompt lists an activation and then refuses it (1).
   - The Eldrazi Temple payment check pushed Steve to a mode that also couldn't pay. The cast was unaffordable before payment began (2).
4. **Schema gaps (decisions for Brad, not bugs).** Terra repeatedly wants three things the contract can't say:
   - "Leave this permanent unused or untapped."
   - "When this creature resolves, keep it home."
   - "Survive the next combat", a goal that is true now and must stay true.
5. **Evasion isn't pre-checked, and a refused block's retry is lost.** Menace is checked before the bridge; flying and intimidate are not. When the bridge refuses a block, the retry arrives after the step has moved on.
6. **Eleven bridge-cancelled casts are unexplained.** This needs the mana state at each decision and the bridge log: affordability (a harness check) or the payment path (execution).

Separately, Gemma's `17-55` plan #13 reply ends in about 3,800 characters of `1234567890…` after its op list closed. That is a runaway generation worth watching on its own.

## 5. Regression cases

`tests/harness-audit.test.mjs` replays inputs Steve really sent (from `tests/fixtures/harness-audit-cases.json`) through today's functions. Seven are `todo` tests that state what the harness should do. Each fails today with the recorded verdict, so each fix comes with its own proof:

| Case | Source | Today |
| --- | --- | --- |
| Escaped quotes repaired, all 5 ops kept | `17-55` plan #13 | 1 op kept |
| Retry hint names the real problem | `17-55` plan #9 | "mid_game has no value" |
| Unclosed "why" still read as `p120` | `17-55 #181` | parse error, land drop lost |
| Block onto a flyer refused before the bridge | `17-21 #215` | accepted |
| A listed blockers-prompt choice isn't refused | `01-21 #102` | refused |
| "Attack with Bane; exile …" is one action | `01-21` plan #29 | refused as two steps |
| Revise after a token left isn't refused for it | `17-45` plan #28 | refused for p145 |

**Not replayed:** the strict-payment fallback and the refused-block retry. Both happen in the game loop, so they need a scripted `playGame` case like the one in `tests/activation-transactions.test.mjs`.

## 6. Status (environment 56, same day)

Brad set the order: P0 `source_id`, strict payment, the block retry; P1 JSON repair, atomic tasks, stale policy cards; P2 policy and criterion expressiveness. P0 and P1 are built and replayed on these games ([MAGIC.md](../docs/MAGIC.md#harness-audit-fixes)). Six of the seven `todo` cases now pass as ordinary tests.

- **`source_id`:** each record now stamps `bridge_overlay`, and the tool's game table counts stack abilities with `source_id` (0/206 in `17-55`). It is verified live: 427 of 427 in benchmark game `2026-12-20_19-38-07` (Gemma, a 25–7 win). That game also had 6 decision replies and 7 planner replies repaired, and 0 runtime fallbacks.
- **A correction to section 3:** at `17-21 #289` a legal block did exist (Thought Vessel on the 14/17 Oblivion Sower), so not every lost block cost nothing. `01-33 #68` was refused for intimidate (Szarel has flying), which the harness still can't check. The new handling records it and tells Steve.
- **Still open:** the Blast Zone blockers prompt (`01-21 #102`, the last `todo`); the 11 bridge-cancelled casts; the strict-payment sources that stay unsupported (Urza's Tower, Temple of the False God, floating mana, and multi-ability lands paying generic mana); P2.

Next: run an autonomous batch on the patched bridge with memory still empty, and run this tool on it to compare against the tables below.

---

## Generated tables

Games: 8. Generated by `tools/harness-audit.mjs`; categories by rule, raw output kept in the JSON.

| Game | Model | Deck | Winner | Turns | Incidents |
| --- | --- | --- | --- | --- | --- |
| 2026-12-19_23-42-03_knowledge | gpt-5.6-terra | Eldrazi Unbound (C) | steve | 14 | 7 |
| 2026-12-20_01-21-54_knowledge | gpt-5.6-terra | Eldrazi Unbound (C) | opponent | 12 | 24 |
| 2026-12-20_01-33-36_knowledge | gpt-5.6-terra | World Shaper (BRG) | steve | 10 | 6 |
| 2026-12-20_02-05-40_knowledge | lmstudio-community/gemma-4-12B-it-GGUF | World Shaper (BRG) | steve | 12 | 67 |
| 2026-12-20_16-26-48_knowledge | gpt-5.6-terra | Eldrazi Unbound (C) | opponent | 12 | 16 |
| 2026-12-20_17-21-56_knowledge | gpt-5.6-terra | Eldrazi Unbound (C) | opponent | 16 | 13 |
| 2026-12-20_17-45-09_knowledge | gpt-5.6-terra | World Shaper (BRG) | steve | 8 | 17 |
| 2026-12-20_17-55-48_knowledge | lmstudio-community/gemma-4-12B-it-GGUF | World Shaper (BRG) | opponent | 13 | 39 |

### By responsibility

| Model | Games | observation | reasoning | expression | validation | execution | consequence | continuity | no_op | unknown |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-terra | 6 | 0 | 10 | 45 | 10 | 0 | 0 | 1 | 12 | 5 |
| lmstudio-community/gemma-4-12B-it-GGUF | 2 | 0 | 2 | 75 | 0 | 0 | 0 | 22 | 1 | 6 |

Cascaded planner refusals listed under their root and not counted: 49.

Secondary findings (gpt-5.6-terra): refused-block-retry-lost 5.
Secondary findings (lmstudio-community/gemma-4-12B-it-GGUF): misleading-retry-hint 7.

### Rules that fired

| Kind | Rule | Category | Count | Examples | Reading |
| --- | --- | --- | --- | --- | --- |
| plan | escaped-quotes | expression | 25 | 12-20_02-05 #7, 12-20_02-05 #7, 12-20_02-05 #10 | Escaped quotes (\") inside the reply, written by the model itself. |
| plan | already-closed-entry | continuity | 19 | 12-19_23-42 #18, 12-20_02-05 #4, 12-20_02-05 #8 | An op on an entry that is already closed. |
| move | strict-unsupported-source | expression | 12 | 12-19_23-42 #54, 12-20_01-33 #73, 12-20_01-33 #206 | Strict payment cannot name this source (two mana abilities, a conditional or board-dependent ability, or floating mana). |
| plan | manual-complete | no_op | 10 | 12-19_23-42 #18, 12-20_01-21 #19, 12-20_16-26 #2 | The engine closes it on evidence anyway. |
| plan | policy-names-future-creature | expression | 10 | 12-20_01-21 #23, 12-20_01-21 #25, 12-20_01-21 #27 | A defend or protect policy for a creature still in hand, or for a noncreature permanent. |
| plan | criterion-kind-or-shape | expression | 10 | 12-20_01-21 #33, 12-20_02-05 #15, 12-20_02-05 #16 | A criterion kind or field the contract does not have (hand, draw, pass_turn, player "Steve"). |
| plan | already-met | expression | 10 | 12-20_16-26 #18, 12-20_16-26 #19, 12-20_17-21 #24 | A goal already true (survive next combat, keep a creature) has no criterion that is still in the future. |
| bridge | bridge-mana_no_source | unknown | 9 | 12-20_02-05 #94, 12-20_02-05 #150, 12-20_02-05 #162 | The bridge cancelled a cast it could not pay. Whether the harness should have refused it first (affordability) or the payment path failed needs the mana state and bridge log. |
| plan | hold-on-battlefield | expression | 8 | 12-19_23-42 #13, 12-20_01-21 #9, 12-20_01-21 #21 | No policy kind says "leave this permanent unused or untapped". |
| plan | card-name | expression | 7 | 12-20_02-05 #6, 12-20_02-05 #12, 12-20_02-05 #19 | A misspelled name, or a type used as a name. |
| plan | requires-shape | expression | 5 | 12-19_23-42 #26, 12-20_02-05 #6, 12-20_02-05 #23 | Plan "requires" with names or more than three ids. |
| plan | atomic-task | validation | 5 | 12-20_01-21 #17, 12-20_01-21 #29, 12-20_01-33 #1 | Usually one action whose text names its cost, trigger or wait ("tap eight lands and cast", "attack with Bane; exile ..."). |
| move | illegal-block-evasion | reasoning | 5 | 12-20_01-33 #68, 12-20_16-26 #195, 12-20_17-21 #215 | Flying or intimidate was on the attacker's line in the prompt; the harness did not pre-check evasion, so the bridge refused it. |
| move | unclosed-string-before-key | expression | 4 | 12-20_02-05 #54, 12-20_02-05 #231, 12-20_17-55 #41 | The "why" string was left open before the next key ("... depends_on": [...]). |
| plan | cast-on-objective | expression | 4 | 12-20_02-05 #5, 12-20_02-05 #16, 12-20_17-21 #17 |  |
| plan | unknown-entry | continuity | 4 | 12-20_02-05 #8, 12-20_02-05 #9, 12-20_02-05 #14 | An id that never existed in the ledger. |
| plan | policy-shape | expression | 3 | 12-19_23-42 #24, 12-20_02-05 #12, 12-20_02-05 #24 |  |
| move | attacker-not-legal | reasoning | 3 | 12-20_01-21 #123, 12-20_02-05 #234, 12-20_16-26 #182 | He named an attacker XMage did not offer (summoning sick, or haste that had not applied). |
| plan | plan-under-strategy | expression | 3 | 12-20_01-21 #12, 12-20_17-45 #14, 12-20_17-45 #25 |  |
| plan | invented-tag | expression | 3 | 12-20_02-05 #16, 12-20_02-05 #24, 12-20_17-55 #9 | A "when" tag outside the list (land_short). |
| plan | broken-json | expression | 3 | 12-20_02-05 #18, 12-20_02-05 #19, 12-20_02-05 #20 |  |
| plan | text-too-long | expression | 3 | 12-20_02-05 #18, 12-20_02-05 #19, 12-20_17-55 #12 |  |
| plan | unread-field | expression | 3 | 12-20_02-05 #21, 12-20_17-55 #9, 12-20_17-55 #19 |  |
| plan | strategy-replace | expression | 2 | 12-19_23-42 #26, 12-20_01-21 #31 |  |
| move | menace | reasoning | 2 | 12-20_01-21 #133, 12-20_01-21 #183 | Caught by the harness before the bridge. |
| plan | open-names-cards | expression | 2 | 12-20_01-21 #21, 12-20_01-21 #34 | Holding mana while naming the cards it is for. |
| plan | parent-id | expression | 2 | 12-20_02-05 #1, 12-20_17-55 #1 |  |
| move | mana-mode-cannot-finish | validation | 2 | 12-20_16-26 #178, 12-20_16-26 #180 | The cast was already unaffordable when payment began; this check pushed him to a mode that could not pay either. |
| bridge | bridge-mana_pool_no_progress | unknown | 2 | 12-20_16-26 #179, 12-20_16-26 #181 | The bridge cancelled a cast it could not pay. Whether the harness should have refused it first (affordability) or the payment path failed needs the mana state and bridge log. |
| bridge | declined-empty-optional-target | no_op | 2 | 12-20_17-21 #191, 12-20_17-21 #200 | The bridge declined an optional target with no legal choice. |
| plan | revise-keeps-dead-card | validation | 2 | 12-20_17-45 #28, 12-20_17-45 #29 | A revise that drops a departed card is refused because the stored policy still names it. |
| move | activation-at-blockers | validation | 1 | 12-20_01-21 #102 | The blockers prompt listed an activation as a choice, then refused it. |
| plan | card-not-held | reasoning | 1 | 12-20_01-21 #28 |  |
| move | not-a-legal-choice | reasoning | 1 | 12-20_02-05 #142 | He picked an id outside the offered list. |
| plan | two-ops-one-entry | expression | 1 | 12-20_02-05 #7 |  |
| plan | fixed-goal | no_op | 1 | 12-20_02-05 #18 |  |

### What it cost in the game

- 12-19_23-42 #54 (T6): action lost: the runtime passed instead [strict-unsupported-source]
- 12-20_01-21 #102 (T9): action lost: the runtime passed instead [activation-at-blockers]
- 12-20_01-33 #68 (T6): retry superseded: no block was declared [illegal-block-evasion]
- 12-20_01-33 #73 (T6): action lost: the runtime passed instead [strict-unsupported-source]
- 12-20_02-05 #94 (T7): cast or activation cancelled [bridge-mana_no_source]
- 12-20_02-05 #150 (T8): cast or activation cancelled [bridge-mana_no_source]
- 12-20_02-05 #162 (T9): cast or activation cancelled [bridge-mana_no_source]
- 12-20_02-05 #217 (T11): cast or activation cancelled [bridge-mana_no_source]
- 12-20_16-26 #99 (T7): cast or activation cancelled [bridge-mana_no_source]
- 12-20_16-26 #179 (T10): cast or activation cancelled [bridge-mana_pool_no_progress]
- 12-20_16-26 #181 (T10): cast or activation cancelled [bridge-mana_pool_no_progress]
- 12-20_16-26 #195 (T11): retry superseded: no block was declared [illegal-block-evasion]
- 12-20_16-26 #195 (T11): cast or activation cancelled [bridge-mana_no_source]
- 12-20_16-26 #224 (T11): cast or activation cancelled [bridge-mana_no_source]
- 12-20_17-21 #215 (T13): retry superseded: no block was declared [illegal-block-evasion]
- 12-20_17-21 #240 (T14): retry superseded: no block was declared [illegal-block-evasion]
- 12-20_17-21 #289 (T16): retry superseded: no block was declared [illegal-block-evasion]
- 12-20_17-45 #35 (T4): action lost: the runtime passed instead [strict-unsupported-source]
- 12-20_17-45 #49 (T5): action lost: the runtime passed instead [strict-unsupported-source]
- 12-20_17-45 #64 (T6): action lost: the runtime passed instead [strict-unsupported-source]
- 12-20_17-55 #164 (T10): cast or activation cancelled [bridge-mana_no_source]
- 12-20_17-55 #176 (T11): cast or activation cancelled [bridge-mana_no_source]
- 12-20_17-55 #181 (T11): action lost: the runtime passed instead [unclosed-string-before-key]
