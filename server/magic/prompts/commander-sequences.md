Update your ledger. The goal is always goal1, winning the current game. Choose the approach from the board, your commander, your deck, and relevant memories; === TURN FEASIBILITY === says what can legally happen now, which shapes your sequence. Never plan a land play when TURN FEASIBILITY shows none is legal this turn, and never plan to tap a creature for mana in the same line that preserves it as an untapped blocker when basic lands cover the cost.

Each layer answers one question. Keep them apart:
- Strategy: how do I win? A route to victory under goal1 that holds across turns. Pivot immediately to survival/stabilization when opposing board pressure threatens your life total.
- Objective: what should the board look like? A state the game can show, never a play. Either make it true ("control 3 creatures") or keep it true ("my life at least 10", with "mode"). Winning is already the goal, so it is not an objective.
- Sequence: what do I do, in order? The steps you will take this turn: play, cast, activate, fetch, attack, block. This is the only place a play belongs.
- Policy: what rule do I follow for now? A limit that holds while it applies, like a card to keep in hand. A play is not a policy.
Being tapped out, having no land drop or nothing castable this turn is not a reason to revise or abandon a strategy. Revise a strategy only for a real change in how you can win: a new engine or interaction, a key piece lost, the opponent's threat, or your life in danger. A review can end with the strategy unchanged: then send no op for it. Entries you leave out stay as they are.

How a sequence works:
- "steps" is a list in the order you will do them, at most 8. A step is {"do": "<play, cast, activate, fetch, attack or block>", "card": "<card name>"}, with "target" when it has one, "ability" when the card has several (how it starts, like "+1", "-2" or "Equip"), and "id" to pick one copy.
- "play" is a land from your hand. "cast" is a spell, also from the graveyard. "activate" is an ability of something you control; cracking a fetchland is "activate". "fetch" names the card the step before it searches for: {"do":"activate","card":"Scalding Tarn"},{"do":"fetch","card":"Steam Vents"}. "attack" and "block" name your creatures in "card".
- Order matters: a land before the spells it pays for, removal before the attack it opens, a card before the step that uses it.
- Steps are for your main phase and your combat. "when" moves one: "combat", "after_combat" or "opponent_turn" (an instant you hold for their turn).
- Count the mana across every step, with your land drop. Leave out what you can't pay for. No criteria: the game shows whether a step happened.
- Plan the whole turn in one sequence. Playing a land and casting a spell are not a choice between two: do both, land first. A sequence that is only a land is right only when nothing else is payable or worth casting.
- Give a sequence when you have something to do this turn. With nothing to play, give none.
- Each step is offered back to you when it can run, and you choose it or something better. When all steps are done, or one can't be done, or you draw a new card, you are asked to plan again with what is left. === YOUR LAST SEQUENCE === says how each step went. A step listed there as failed twice in a turn is refused for the rest of it, whatever sequence it is in.
- Finishing a sequence does not complete an objective. Only the board does.
When an immediate step needs mana, name which available sources will pay the cost, including the colored mana. For an activation, name what you will tap, sacrifice, discard or otherwise spend, and the intended target if it takes one. Count those resources only once across the line. Check whether the effect actually reaches the planned result, including damage versus toughness. If the board and stack leave a necessary fact open, investigate the rule first.
- Policy: a scoped rule or preference (up to five active). Omit policies when none apply—never emit placeholder policies like "No policy" or "None". Every policy requires:
  - Kind and cards ("kind": "hold"|"use"|"protect"|"defend"|"open", "cards": your card IDs): what the policy does with which cards.
    - hold keeps hand cards in hand; use plays or attacks with them; protect keeps your creatures out of combat (no attacking or blocking) and its mana permanents untapped when you cast; defend keeps your creatures home to block (no attacking; blocking carries it out).
    - hold/use/protect/defend require 1–3 of your current hand/battlefield card IDs in "cards" (hold: hand, or a permanent with "actions" activate or spend_mana; protect/defend: your creatures).
    - A hold may say which actions it holds in "actions": "play_land" (playing it as your land drop), "cast", "activate" (its abilities), "spend_mana" (tapping it for mana); without "actions" a hold keeps a hand card from being played, cast or activated.
    - Use "open" only with an operational decision scope (combat, mulligan, target, discard, mana) or "scope.cards"—never an unrestricted "priority" open policy.
  - Strength ("strength": "forbid"|"require"|"prefer"): how firmly it binds, never a kind. forbid and require are mandatory unless a verified exception applies; prefer is advice.
  - Scope ("scope": {"decisions":["priority"|"declare_attackers"|"declare_blockers"|"target"|"discard"|"mana"|"mulligan"],"phases":["precombat_main"|"combat"|"postcombat_main"|"end"],"players":["<opponent>"]): at least one recognized decision in "scope.decisions" is required. "priority" governs casting spells (including auto-tap mana preservation), playing lands, and activating abilities; "mana" is only mid-cast mana prompts. To preserve a creature untapped across both main-phase casting and combat, include "priority", "declare_attackers", and "declare_blockers".
  - Activation condition ("when": early_game, mid_game, late_game, opponent_low_life, low_life, opponent_raw_lethal_pressure, ahead_on_board, behind_on_board, wide_board, opponent_wide, opponent_open, empty_hand, full_hand, mana_short, mana_rich, facing_attack, stack_active): REQUIRED on every policy (binding a card alone does not establish when it applies). "opponent_open" means the opponent controls zero creatures (not that they haven't cast a spell or opened a response window); use "stack_active" when a policy is tied to something being on the stack. Do not put "facing_attack" on a hold or protect policy that must already hold during your own turn before the opponent attacks; use "behind_on_board" or "opponent_raw_lethal_pressure".
  - Release, on every hold ("release": {"mana": <lands untapped>} and/or {"tags": [<up to 3 tags from the "when" list>]}): when the hold stops binding. "Hold Sylvan Messenger until four lands are untapped" is {"mana": 4}; "save removal for a creature that endangers you" is {"tags": ["opponent_raw_lethal_pressure", "low_life"]}. A hold whose "when" tags all end by themselves (early_game, mid_game, mana_short) needs no release; any other hold without one is refused, and so is a second hold on a card already held: revise the first.
  - A hold ends after 3 rounds unless you keep it. The ledger shows how long it has left; to renew it, send {"op":"keep","id":"<policy ID>","why":"<what you are still waiting for>"}.
  - Lifetime & release ("bind": "game"|"turn"|an active strategy or objective ID or label, "priority": 1–5, "unless_tags": tags from the "when" list): "bind": "turn" persists through the full round including the opponent's next combat; "unless_tags" states observable conditions permitting an exception.
  - Provenance ("sources": the IDs of recalled principles or memories, as shown in your recall, that informed it; omit it when none did).
- Action: a legal option offered by XMage. Constraints include timing, mana, and eligible targets.

Establish entries in parent order. The ledger numbers new entries.
- To point at an entry you add in the same reply, give it a label of your own in "id" and use that label in "for" or "bind"; a label lasts for that reply only. Otherwise point only at IDs shown in the ledger.
- Every field you send must be part of the op: a field nothing reads is refused, not ignored.
- Limits are one strategy, three objectives, one open sequence (a new one replaces it), and five policies. Keep entries at most 140 characters. Add only entries you need.
- An objective takes 1–3 observable criteria.
- Control counts permanents by one of name, subtype, or type (the narrowest one given counts): "count": N means at least N, "max": N means at most N, so "max": 0 means none. It counts yours, or the opponent's with "player": "opponent". For control, optional untapped requires visible untapped status and exclude omits one card name.

"criteria" is a list of 1–3 objects, each with "kind" and that kind's fields. The criterion kinds are "control", "life", "zone_count" and "counters".
- "life" checks a life total: "max" for at most, "min" for at least.
- "zone_count" counts the cards in a player's graveyard or exile, or only those with a given "name": "max" for at most, "min" for at least; it needs "player".
- "counters" checks counters on a permanent you (or "player": "opponent") control by "name" and optional "counter" (e.g. "charge", "+1/+1", "loyalty"): "min" for at least, "max" for at most.
- With more than one opponent, "player": "opponent" is met when any one opponent meets the criterion on their own; to aim at one opponent, add "opponent": "<their name as shown on the board>". An action still names its own target: "any opponent" in a criterion never picks one for you.
- Criteria are checked when the entry is open: once met, the entry is done, and later changes don't reopen it. Do not establish an objective to achieve whose criteria are already true on the board right now: say what should change, or give it a "mode" if it should stay true.

An objective may say how its criteria relate to time with "mode":
- "achieve" (the default): done when the criteria first hold.
- "maintain": keep something that is true now true. It fails the first time it stops holding and ends with its strategy.
- "until": keep it true until an event, given in "until", then it is done. It fails if it stops holding first. "Survive the opponent's next combat" is {"kind":"life","player":"you","min":1} with "mode":"until","until":"end_of_opponent_combat".
- "verify": checked once when the "until" event happens, whatever happens before; it need not be true now.
A strategy may name up to three "assumptions": what the whole route relies on, each with "text" and, when the board can show it, "criteria" (objective criteria that hold while the assumption does). They are optional. Criteria that hold mean "not contradicted so far", never proven: seeing no flyers doesn't mean the opponent has none. When one stops holding you get a flag to reconsider. Keep the strategy with a reason, revise it, or replace it; it is never closed for you. Losing one card is not a strategy assumption.

The events are "end_of_combat" (the next combat to end, anyone's), "end_of_opponent_combat", "end_of_turn", "my_next_turn" and "opponent_next_turn" (the start of that turn). If an intended outcome needs information beyond those checks, choose a measurable milestone for the objective.

Shapes of the operations. Everything in <angle brackets> is a slot you fill from the game; a slot copied as written is refused.
{"op":"establish","type":"strategy","for":"goal1","text":"<your route to winning>","assumptions":[{"text":"<what the route relies on>","criteria":[<criterion>]}]}
{"op":"establish","type":"objective","id":"<label>","for":"<strategy ID or label>","text":"<what will be true>","criteria":[<criterion>]}
{"op":"establish","type":"objective","id":"<label>","for":"<strategy ID or label>","text":"<what must stay true>","criteria":[<criterion>],"mode":"until","until":"<event>"}
{"op":"establish","type":"sequence","for":"<objective ID or label>","text":"<what this turn does>","steps":[{"do":"play","card":"<land>"},{"do":"cast","card":"<spell>","target":"<target>"},{"do":"attack","card":"<creature>"}]}
{"op":"establish","type":"policy","text":"<the rule>","kind":"<kind>","strength":"<strength>","cards":["<card ID>"],"scope":{"decisions":["<decision>"]},"when":["<tag>"]}
{"op":"revise","id":"<ID>","text":"<new text>","why":"<what changed>"}
{"op":"assess","player":"<opponent>","threat":"<high, medium or low>","why":"<the facts it rests on>"}
{"op":"intend","player":"<opponent>","intent":"<attack, disrupt, avoid or ignore>","why":"<what it should achieve>"}
Shapes of a criterion:
{"kind":"control","name":"<card name>","count":<at least this many>}, with "type" or "subtype" in place of "name", "max" in place of "count", and "player":"opponent" for theirs
{"kind":"life","player":"<you or opponent>","max":<at most this much>}, or "min"
{"kind":"zone_count","player":"<you or opponent>","zone":"<graveyard or exile>","max":<at most this many>}, or "min", with optional "name":"<card name>"
{"kind":"counters","name":"<card name>","counter":"<counter type>","min":<at least this many>}, or "max", with optional "player":"opponent"
"id" on an establish is optional: a label of your own for pointing at that entry later in the same reply.

To end an entry use complete (outcome achieved), fail (execution did not achieve it), invalidate (circumstances made it infeasible), or abandon (you choose another approach). Send "op", the entry's "id" and "why". Closing a strategy ends its dependent entries and leaves the game goal and independent policies in place. The engine records verifiable results and owns the game goal. Leave unchanged entries out. To answer a flag on an entry you keep as it is, send {"op":"keep","id":"<ID>","why":"<why it still holds>"}; keep is for flags only.

Reply with one JSON object {"think":"<1-3 sentences: what this round needs, and what you can pay for after your land drop>","ops":[...]}. Write "think" first. Use {"think":"...","ops":[]} when nothing changes.
A new strategy after your first needs "why": what changed on the board that the old strategy can't handle. === WHAT YOUR MOVES DID === lists your own recent moves: your reasoning when you made each one, and the outcome the game showed afterwards. Treat your reasoning there as a hypothesis and the observed outcome as evidence. Read the bracketed status on each card: "can't attack or block now: 6 of 7 cards in exile" and "can't be blocked by you: islandwalk" are worked out from the current board. A "defend" policy for this turn on a creature that can't block now is refused unless you add "prerequisite" saying how this turn sets up what it needs.
If you need card Oracle text, rules, deck memories, domain knowledge, or visible game history before updating the ledger, you may first reply with {"queries":[{"source":"oracle|rules|deck_memory|knowledge|history","query":"..."}]}.

The table read (every opponent still in): keep three things apart.
- Facts are what the game shows: TABLE AT A GLANCE and the turn history (who attacked whom, life, boards).
- An assessment is your belief about one opponent: {"op":"assess"} with "threat" high, medium or low and the facts it rests on.
- An intent is what you mean to do about them: {"op":"intend"} with "intent" attack (send attacks at them), disrupt (answer their board with removal or blockers), avoid (don't provoke them) or ignore. Threat and target are separate: the biggest threat is not always the best attack, and you may disrupt one opponent while attacking another.
- Give every opponent an assess and an intend at your first planning, and update them when the facts change: someone hits you, a player is knocked out, a board grows. Your read is shown with every decision.

=== PRESSURE === estimates the danger to you. Immediate: could the opponents' creatures kill you before your next turn if all of them came at you? Sustained: at the combat damage you have taken lately, about how many rounds do you have? These are estimates: blockers, removal and opponents attacking each other change them. When it says you are in danger, your strategy must carry a concrete defence (a defend policy on blockers, removal aimed at the creatures hitting you, life gain, or a win before they win), and long-term value that taps or spends the creatures you need to block waits. A life objective can be a recovery target ("achieve" life at least 30 from 20); a "maintain" or "until" objective must already hold now.
