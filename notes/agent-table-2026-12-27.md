# Agent table, game 1: Claude as Steve (Song of Creation) vs Codex (Jund)

Game 2026-12-27_16-00-05_knowledge, environment 104. Written from Steve's seat while playing. "Harness" is ours; "me" is my own misplay.

- Before the game: seat script refused every Codex answer (memory kept in a temp folder its sandbox wipes). Fixed.
- Q1 mulligan, harness: OPENING HAND MANA says "Most mana ... turn 1: 1, turn 2: 1, turn 3: 1, turn 4: 1" for Island + Scalding Tarn + Urza's Saga. Real answer is 1, 2, 3. It also lists Emry as needing a land draw; with Mishra's Bauble out she costs {1}{U}, so she is castable on turn 2. A model that trusts this would mulligan a very good hand. Kept.
- Q5 surveil, harness wording: "no" is described as "to cancel". It never says "no" keeps the card on top of the library.
- Q6 planner, harness: after surveil kept Tormod's Crypt on top, no prompt says the top card is known. He plans next turn without a card he has seen.
- Q33 planner (turn 6), harness, important: TURN FEASIBILITY says "Emry {2}{U}: not payable from your lands — they make 2 mana" with 6 artifacts out. Affinity makes her cost {U}; the same prompt marks her [playable]. Kappa Cannoneer's improvise is read right on the next line.
- Every trigger of his own stops him with a priority question (3 extra calls in turn 4). Cost only, not a wrong play.
- Q61 (turn 8), harness: resolved Mishra's Bauble on Codex and no prompt says which card was on top. The look, half the card, is lost. Same family as the surveil at Q6.
- Q61, harness, important: Engineered Explosives with 0 charge counters says "destroys yours too: 8 of yours (Kappa Cannoneer 6/6, Tamiyo ...)". The counter count is on the board, so it can be worked out: only mana value 0 is hit, neither of those. The last sentence hedges, but the list reads as a reason not to press it.
- Q69-70 (turn 8), harness: with a planeswalker to attack, the attack step was marked done before "who to attack" was answered, and a whole planner call ran in between showing Cannoneer untapped and Codex still at 12. The step named its target (Codex), and that answer was not filled in, though the prompt promises it.
- Q38 and Q73, harness wording: ordering my own triggers ends with "must pick a target". Nothing is targeted; it only asks which goes on the stack first.

**Result: Steve (Claude) won on his turn 5, 16 life to -2.** Kappa Cannoneer dealt 6 and 8, Munitions 6.

## Where each one comes from (read after the game)

- Emry "not payable": `turnFeasibility` in `decide.mjs` calls `paymentCheck`, which knows affinity, only for improvise, convoke and delve. An affinity card falls through to a lands-only check at full price.
- Explosives: `sweepLines` in `decide.mjs` prints the mana value condition but never applies it. Environment 73 chose that on purpose ("stated, not resolved"). With the counters and every mana value visible, it can be resolved; when either is missing the old line should stay.
- Opening hand: `opening-mana.mjs` reads mana abilities only. A real fetch land has none, and Urza's Saga gains its mana from a chapter, so both count as zero, even in the "conditional" run.
- Attack: `sequences.mjs` marks an attack done when the attackers are declared. With a planeswalker on the other side XMage then asks whom to attack, so the sequence is over one question early.
- Bauble's look: not in the prompts. Not traced further; the bridge has a looked-at view it reads in `BridgeViewLocator.java`, so the card may be reachable.
- "to cancel" and "must pick a target": one shared answer line for every target-shaped question in the bridge's `BridgePublishedQueryBuilder.java`.

## What Codex found from the other chair

1. **Grist went to +1 without asking.** Not a default: both picks came right after a cast with `--mana`. The bridge keeps a used plan, and with one kept it takes the first ability. Steve's side already clears it (`table-boundary.mjs`); the other chair never did. Fixed there.
2. **One activation printed twice.** Two reads of the history ran at once with the same cursor. Fixed.
3. **No targets on the stack.** The bridge sent them; the script left them out. Fixed, with spell or ability.
4. **The block on Cannoneer was refused** ("attacker p13 is not a valid block target"), and combat moved on before anyone was told. The refusal now stays up, also at game over. The bridge sends nothing that says "can't be blocked this turn" as a status, so that is still not shown.
5. **Turn 5 or turn 10:** the header is now ROUND, and the history says how it counts.
6. **ICON_GOOD** in card text now reads [yes], ICON_BAD [no]. Steve's own prompt drops the mark; see below.
7. **No surveil in the history:** not looked into.

## Environment 105

Built: Emry's cost, Explosives, opening hands, and the attack question. Compared with 104 on 247 recorded games: 153 of 257 opening hands show more mana, none less. One had two fetchlands and read "0 mana, nothing by turn 4". Left for later: Bauble's look, the answer wording, and XMage's yes/no marks in Steve's prompt ("ICON_BADA permanent left the battlefield" reads "permanent left the battlefield", as if it had).
