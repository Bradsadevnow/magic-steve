# Agent table, game 2: Claude as Steve (Song of Creation) vs Codex (Golgari Sacrifice)

Game 2026-12-27_16-30-43_knowledge, environment 105. Written from Steve's seat while playing. "Harness" is ours; "me" is my own misplay.

- Q2 mulligan, harness: Emry sits under "Needs a land draw (or more mana) first" though Tormod's Crypt and Engineered Explosives for 0 make her {U} on turn 2 from the one land in hand. The new "can cost less" note is there, but the line still says she needs a land. Free artifacts in hand could be counted.
- Q5 planner, harness: Pinnacle Emissary {1}{U}{R} reads "unpayable" on turn 1. Warp costs {U/R} and Island pays it; the decision prompt says so one question later, the planner's list doesn't. Turn 1 warp was the best play in the hand.
- Q10 and Q13, harness: Bauble's look still isn't shown (known, waits for the bridge).
- Q13 planner, harness: Emissary in exile is castable for {1}{U}{R}, but the planner's cost list covers the hand only.
- Q16, harness: the cast line for Engineered Explosives says it "destroys yours too". Casting it destroys nothing; only its ability does. Environment 105 fixed the ability line only.
- Q23, harness, important: Steam Vents' pay-2-life section says "castable only if it enters untapped: none" and "No additional currently known spells become castable by entering untapped". Pinnacle Emissary sat in exile, castable for {1}{U}{R} with exactly this land untapped, and was the next step of the active sequence. The check reads the hand only. Believing it costs the whole turn.
- Q21, me: a policy without scope.decisions was refused. The refusal said why, and a second planner call was needed.
- Round 3, me: Codex sacrificed Bagginses to cast Flare of Malice for free in response to my first artifact, so Emissary made one Drone instead of two. No harness fault; casting Explosives first would not have helped.
- Q46, harness: strict payment refuses {X} spells, so the pilot can't choose colours for Engineered Explosives. Sunburst counts colours, so the payment is the whole card. X = 2 may land with one counter or two, and nothing says which before X is announced. The spell was sent anyway after the plan was refused. Result: see the next entry.
- Q47, correction to Q46: the game does ask which colour a dual land makes, so blue + red was reachable. What's missing is smaller: the payment section doesn't mention sunburst, so "0" (blue again, one counter) and "1" (red, two counters) read as equal ("Keeps the spell payable" on both).
- Q63, harness: Phoenix Fleet Airship is a Vehicle and its power/toughness isn't printed anywhere on my side, so I can't tell what a crewed one hits for. Vehicles should show their size while uncrewed, and the pressure line counts them as 0.
- Q63, harness (small): the feasibility line suggests paying Emissary's generic mana with Breeding Pool {G}, my only green source, which would strand Haywire Mite's {G} ability offered three lines below.
- Q71, harness (small): a mana_plan on an activated ability (Haywire Mite's {G}) is refused with "Explicit mana payment requires a legal cast choice." The refusal is clear and costs one retry, but abilities can be colour-sensitive too.
- Q80, harness (small): a creature tapped for crew reads "[TAPPED, SUMMONING SICK: can still block]". It's tapped, so it can't block.
- Q88, me: an objective without criteria was refused, same shape as Q21. Both refusals were clear.

## Result

Steve won 16 to -5 on round 8. Codex ended with no hand and no creatures. Turning points: Emissary making Drones, Codex never having an untapped blocker before round 7, and Explosives at two counters killing its last creature (Bagginses, 5/5) at the end of its turn.

## Read after the game

- The other chair, fixed in 105: choosing among a card's abilities worked every time Codex picked without a mana plan (Airship's crew, Spymaster's Vault's second ability).
- The other chair, still open: on round 5 Codex picked Spymaster's Vault with mana_plan p5. No ability question came, the Vault ended up tapped, and the log shows no activation: the bridge took its mana ability. Steve's seat refuses a plan on anything but a cast; the guest seat sends it. It cost nothing here, because no creature had died that turn.
- Cause of Q23: landEntryLines (decide.mjs) loops over the hand only. Castable cards in exile are never looked at.

## Seen working from environment 105

- Explosives' ability line: "has 2 charge counters, so now it destroys only what has mana value 2: none of yours and 1 of Codex's".
- Emry's "can cost less" note on the opening hand.
- Not exercised: attacking with a planeswalker opposite (Codex had none), and fetchlands in the opening hand (none in either of mine).

## Proposed for environment 106, not built

1. Pay-life lands count spells castable from exile (Q23).
2. No "destroys yours too" on casting a card whose ability is the sweep (Q16).
3. Planner costs include warp and castable exiled cards (Q5, Q13).
4. The payment question names sunburst: which colour adds a counter (Q47).
5. Vehicles show power/toughness while uncrewed (Q63).
6. A tapped creature isn't "can still block" (Q80).
7. The guest seat refuses a mana plan on an ability, as Steve's does.

## Codex's report, checked

Checked against the game folder and the bridge source (1b8584bf), read only.

- **Vault tapped for mana, and Ghast's Treasure mode never offered: one cause, found in the code.** While the bridge holds a mana plan, even a used-up one, maybeAutoHandleGameChooseAbility (BridgeDecisionFlowService.java) answers every "choose an ability" question with the first option, unless the plan entry carries an ability index. Mode choices arrive as the same question. Vault was picked with a plan. Bagginses was cast with plan p74,p75, and Ghast's trigger came before any later pick cleared it; the log goes straight to "Select a creature an opponent controls". Environment 105's auto_tap: true only helps picks made without a plan. The Ghast half is inferred from the code and the order of prompts; no bridge log line was read.
- **The same hole is in Steve's seat.** table-boundary.mjs drops a kept plan at his next priority selection, so a trigger or mode choice that comes first is answered for him. A "choose one" spell cast with a mana plan would get its first mode. Not seen: this laptop's 248 game folders have 5 accepted casts with a mana plan by a rough count, none of a modal card. The desktop's later games weren't checked.
- **Phyrexian Tower's sacrifice ability not offered: true, by design of the bridge.** A permanent whose only playable abilities make mana is left out of the priority choices. That hides sacrifice outlets such as Tower from both seats, except while paying.
- **Thoughtseize shows only nonlands:** the choice list is what can be picked. The rest of the revealed hand isn't passed on. Same family as Bauble's look.
- **Airship's size only after crewing:** same as Q63 on my side.
- **No final combat for the other chair:** at game over, tools/seat.mjs prints only the result, not the last history.
- **Turn 7, me:** Codex calls holding the attack at 3 life my most questionable decision. The attack would have dealt 1 through correct blocks (Airship on a Drone, one creature on Emissary), but waiting gave Codex a turn in which it saw five new cards (its draw, one from Bagginses, three from the Vault).

Order for 106: the kept mana plan first (bridge: an ability or mode question with no index in the plan is asked, not answered), then the list above.

Built as environment 106 the same day. Left out: Phyrexian Tower's sacrifice, Bauble's look, and refusing a mana plan on an activated ability (no longer needed: the bridge asks which ability).
