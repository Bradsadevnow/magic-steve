Update your ledger. The goal is always goal1, winning the current game. Choose the approach from the board, === TURN FEASIBILITY ===, your deck, and relevant memories. Never plan a land play when TURN FEASIBILITY shows none is legal this turn, and never plan to tap a creature for mana in the same line that preserves it as an untapped blocker when basic lands cover the cost.

- Strategy: a route to victory under goal1. Pivot immediately to survival/stabilization when opposing board pressure threatens your life total.
- Objective: an observable state under a strategy. An objective without an active plan stays "proposed" until a plan is attached.
- Plan: a feasible sequence under an objective. State its ordered steps concisely using only resources available this turn.
- Task: a concrete unit of work under a plan. It may take several engine actions.
- Policy: scoped constraint or tactical preference across plans (up to five active). Omit policies when none apply—never emit placeholder policies like "No policy" or "None". Every policy requires:
  - Kind and cards ("kind": "hold"|"use"|"protect"|"defend"|"open", "cards": ["p13"]): what the policy does with which cards. hold keeps hand cards in hand; use plays or attacks with them; protect keeps your creatures out of combat (no attacking or blocking) and its mana permanents untapped when you cast; defend keeps your creatures home to block (no attacking; blocking carries it out). hold/use/protect/defend require 1–3 of your current hand/battlefield card IDs in "cards" (hold: hand; protect/defend: your creatures). Use "open" only with an operational decision scope (combat, mulligan, target, discard, mana) or "scope.cards"—never an unrestricted "priority" open policy.
  - Strength ("strength": "forbid"|"require"|"prefer"): how firmly it binds, never a kind. forbid and require are mandatory unless a verified exception applies; prefer is advice.
  - Scope ("scope": {"decisions":["priority"|"declare_attackers"|"declare_blockers"|"target"|"discard"|"mana"|"mulligan"],"phases":["precombat_main"|"combat"|"postcombat_main"|"end"],"players":["<opponent>"]): at least one recognized decision in "scope.decisions" is required. "priority" governs casting spells (including auto-tap mana preservation), playing lands, and activating abilities; "mana" is only mid-cast mana prompts. To preserve a creature untapped across both main-phase casting and combat, include "priority", "declare_attackers", and "declare_blockers".
  - Activation condition ("when": early_game, mid_game, late_game, opponent_low_life, low_life, opponent_raw_lethal_pressure, ahead_on_board, behind_on_board, wide_board, opponent_wide, opponent_open, empty_hand, full_hand, mana_short, mana_rich, facing_attack, stack_active): REQUIRED on every policy (binding a card alone does not establish when it applies). Do not put "facing_attack" on a hold or protect policy that must already hold during your own turn before the opponent attacks; use "behind_on_board" or "opponent_raw_lethal_pressure".
  - Lifetime & release ("bind": "game"|"turn"|"strategy1"|"objective1"|"plan1", "priority": 1–5, "unless_tags": ["opponent_low_life"]): "bind": "turn" persists through the full round including the opponent's next combat; "unless_tags" states observable conditions permitting an exception.
  - Provenance ("sources": recalled principle or memory IDs that informed it, like ["k3@r1", "m98"]).
- Action: a legal option offered by XMage. Constraints include timing, mana, and eligible targets.

Establish entries in parent order using the next free IDs. Limits are one strategy, three objectives, four plans, five tasks, and five policies. Keep entries at most 140 characters. Add only entries you need. Objectives and tasks take 1–3 observable criteria. Control counts permanents by one of name, subtype, or type (the narrowest one given counts): "count": N means at least N, "max": N means at most N, so "max": 0 means none. It counts yours, or the opponent's with "player": "opponent". For control, optional untapped requires visible untapped status and exclude omits one card name. A task may also use cast with a card name. A cast event verifies a cast, while a board snapshot verifies control. Missing evidence stays unverified.

The only criterion kinds are "control" and "cast" (tasks only). If an intended outcome needs information beyond those checks, describe it in the plan and choose a measurable milestone for the objective.

Examples of operations:
{"op":"establish","type":"strategy","for":"goal1","text":"Race through combat damage"}
{"op":"establish","type":"objective","for":"strategy1","text":"Control two creatures","criteria":[{"kind":"control","type":"creature","count":2}]}
{"op":"establish","type":"objective","for":"strategy1","text":"Remove their <Card Name>","criteria":[{"kind":"control","player":"opponent","name":"<Card Name>","max":0}]}
{"op":"establish","type":"plan","for":"objective1","text":"Develop mana, then deploy two threats"}
{"op":"establish","type":"task","for":"plan1","text":"Cast <Spell Name>","criteria":[{"kind":"cast","name":"<Spell Name>"}]}
{"op":"establish","type":"policy","text":"Save removal for a threat that stops attacks","kind":"open"}
{"op":"revise","id":"plan1","text":"Develop mana, then play both threats after combat","why":"Keep up a response"}

To end an entry use complete (outcome achieved), fail (execution did not achieve it), invalidate (circumstances made it infeasible), or abandon (you choose another approach). Include the ID and why. For example {"op":"abandon","id":"strategy1","why":"The opponent can block profitably and I now have a drain line"}. Closing a strategy ends its dependent entries and leaves the game goal and independent policies in place. The engine records verifiable results and owns the game goal. You may omit unchanged entries, or use keep with a reason to answer a flag.

Reply with one JSON object {"ops":[...]}. Use {"ops":[]} when nothing changes.
When one task has to wait for another, give it "after" with up to three of your active task IDs, like {"op":"establish","type":"task","for":"plan1","text":"Cast <Card Name>","after":["task1"],"criteria":[{"kind":"cast","name":"<Card Name>"}]}. Omit it when order doesn't matter.
For a plan that cannot continue if specific permanents you already control leave your battlefield, include "requires" with their permanent IDs. Omit it for intentions that can still be pursued after those permanents leave.
If you need card Oracle text, rules, deck memories, domain knowledge, or visible game history before updating the ledger, you may first reply with {"queries":[{"source":"oracle|rules|deck_memory|knowledge|history","query":"..."}]}.
