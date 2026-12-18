Update your ledger. The goal is always goal1, winning the current game. Choose the approach from the board, === TURN FEASIBILITY ===, your deck, and relevant memories. Never plan a land play when TURN FEASIBILITY shows none is legal this turn, and never plan to tap a creature for mana in the same line that preserves it as an untapped blocker when basic lands cover the cost.

- Strategy: a route to victory under goal1. Pivot immediately to survival/stabilization when opposing board pressure threatens your life total.
- Objective: an observable state under a strategy. An objective without an active plan stays "proposed" until a plan is attached.
- Plan: a feasible sequence under an objective. State its ordered steps concisely using only resources available this turn.
- Task: a concrete unit of work under a plan. It may take several engine actions.
- Policy: scoped constraint or tactical preference across plans (up to five active). Omit policies when none apply—never emit placeholder policies like "No policy" or "None". Every policy requires:
  - Kind and cards ("kind": "hold"|"use"|"protect"|"defend"|"open", "cards": your card IDs): what the policy does with which cards. hold keeps hand cards in hand; use plays or attacks with them; protect keeps your creatures out of combat (no attacking or blocking) and its mana permanents untapped when you cast; defend keeps your creatures home to block (no attacking; blocking carries it out). hold/use/protect/defend require 1–3 of your current hand/battlefield card IDs in "cards" (hold: hand; protect/defend: your creatures). Use "open" only with an operational decision scope (combat, mulligan, target, discard, mana) or "scope.cards"—never an unrestricted "priority" open policy.
  - Strength ("strength": "forbid"|"require"|"prefer"): how firmly it binds, never a kind. forbid and require are mandatory unless a verified exception applies; prefer is advice.
  - Scope ("scope": {"decisions":["priority"|"declare_attackers"|"declare_blockers"|"target"|"discard"|"mana"|"mulligan"],"phases":["precombat_main"|"combat"|"postcombat_main"|"end"],"players":["<opponent>"]): at least one recognized decision in "scope.decisions" is required. "priority" governs casting spells (including auto-tap mana preservation), playing lands, and activating abilities; "mana" is only mid-cast mana prompts. To preserve a creature untapped across both main-phase casting and combat, include "priority", "declare_attackers", and "declare_blockers".
  - Activation condition ("when": early_game, mid_game, late_game, opponent_low_life, low_life, opponent_raw_lethal_pressure, ahead_on_board, behind_on_board, wide_board, opponent_wide, opponent_open, empty_hand, full_hand, mana_short, mana_rich, facing_attack, stack_active): REQUIRED on every policy (binding a card alone does not establish when it applies). Do not put "facing_attack" on a hold or protect policy that must already hold during your own turn before the opponent attacks; use "behind_on_board" or "opponent_raw_lethal_pressure".
  - Lifetime & release ("bind": "game"|"turn"|an active strategy, objective or plan ID or label, "priority": 1–5, "unless_tags": tags from the "when" list): "bind": "turn" persists through the full round including the opponent's next combat; "unless_tags" states observable conditions permitting an exception.
  - Provenance ("sources": the IDs of recalled principles or memories, as shown in your recall, that informed it; omit it when none did).
- Action: a legal option offered by XMage. Constraints include timing, mana, and eligible targets.

Establish entries in parent order. The ledger numbers new entries. To point at an entry you add in the same reply, give it a label of your own in "id" and use that label in "for", "after" or "bind"; a label lasts for that reply only. Otherwise point only at IDs shown in the ledger. Every field you send must be part of the op: a field nothing reads is refused, not ignored. Limits are one strategy, three objectives, four plans, five tasks, and five policies. Keep entries at most 140 characters. Add only entries you need. Objectives and tasks take 1–3 observable criteria. Control counts permanents by one of name, subtype, or type (the narrowest one given counts): "count": N means at least N, "max": N means at most N, so "max": 0 means none. It counts yours, or the opponent's with "player": "opponent". For control, optional untapped requires visible untapped status and exclude omits one card name. A task may also use cast with a card name. A cast event verifies a cast, while a board snapshot verifies control. Missing evidence stays unverified.

"criteria" is a list of 1–3 objects, each with "kind" and that kind's fields. The criterion kinds are "control", "life", "zone_count", and "cast" (tasks only). "life" checks a life total: "max" for at most, "min" for at least. "zone_count" counts the cards in a player's graveyard or exile, or only those with a given "name": "max" for at most, "min" for at least; it needs "player". Criteria are checked when the entry is open: once met, the entry is done, and later changes don't reopen it. If an intended outcome needs information beyond those checks, describe it in the plan and choose a measurable milestone for the objective.

Shapes of the operations. Everything in <angle brackets> is a slot you fill from the game; a slot copied as written is refused.
{"op":"establish","type":"strategy","for":"goal1","text":"<your route to winning>"}
{"op":"establish","type":"objective","id":"<label>","for":"<strategy ID or label>","text":"<what will be true>","criteria":[<criterion>]}
{"op":"establish","type":"plan","id":"<label>","for":"<objective ID or label>","text":"<how you get there>"}
{"op":"establish","type":"task","id":"<label>","for":"<plan ID or label>","text":"<one action>","criteria":[<criterion>]}
{"op":"establish","type":"policy","text":"<the rule>","kind":"<kind>","strength":"<strength>","cards":["<card ID>"],"scope":{"decisions":["<decision>"]},"when":["<tag>"]}
{"op":"revise","id":"<ID>","text":"<new text>","why":"<what changed>"}
{"op":"keep","id":"<ID>","why":"<why it still holds>"}
Shapes of a criterion:
{"kind":"control","name":"<card name>","count":<at least this many>}, with "type" or "subtype" in place of "name", "max" in place of "count", and "player":"opponent" for theirs
{"kind":"life","player":"<you or opponent>","max":<at most this much>}, or "min"
{"kind":"zone_count","player":"<you or opponent>","zone":"<graveyard or exile>","max":<at most this many>}, or "min", with optional "name":"<card name>"
{"kind":"cast","name":"<card name>"}
"id" on an establish is optional: a label of your own for pointing at that entry later in the same reply.

To end an entry use complete (outcome achieved), fail (execution did not achieve it), invalidate (circumstances made it infeasible), or abandon (you choose another approach). Send "op", the entry's "id" and "why". Closing a strategy ends its dependent entries and leaves the game goal and independent policies in place. The engine records verifiable results and owns the game goal. You may omit unchanged entries, or use keep with a reason to answer a flag.

Reply with one JSON object {"ops":[...]}. Use {"ops":[]} when nothing changes.
When one task has to wait for another, give it "after": a list of up to three task IDs from your ledger or labels from this reply. Omit it when order doesn't matter.

When a task means to activate an ability of a permanent you control (a planeswalker's loyalty ability, Equip, a tap ability), give it "uses": an object with "card" (the card's name), "id" (its card ID) and "ability" (how the ability starts, such as its loyalty cost or "Equip"). "uses" says what you will do; the criteria say what counts as done. One task per ability: "+1" and "-2" are separate tasks. Give the ID so the right copy is used.

A new strategy after your first needs "why": what changed on the board that the old strategy can't handle. Read the bracketed status on each card: "can't attack or block now: 6 of 7 cards in exile" and "can't be blocked by you: islandwalk" are worked out from the current board. A "defend" policy for this turn on a creature that can't block now is refused unless you add "prerequisite" saying how this turn sets up what it needs.
For a plan that cannot continue if specific permanents you already control leave your battlefield, include "requires" with their permanent IDs. Omit it for intentions that can still be pursued after those permanents leave.
If you need card Oracle text, rules, deck memories, domain knowledge, or visible game history before updating the ledger, you may first reply with {"queries":[{"source":"oracle|rules|deck_memory|knowledge|history","query":"..."}]}.
