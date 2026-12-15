Update your ledger. The goal is always goal1, winning the current game. Choose the approach from the board, your deck, and relevant memories.

- Strategy: a route to victory under goal1. Change it when another route becomes better.
- Objective: an observable state under a strategy.
- Plan: a feasible sequence under an objective. State its ordered steps concisely.
- Task: a concrete unit of work under a plan. It may take several engine actions.
- Policy: guidance across plans, such as keeping a removal spell for a threat. It has no parent and may optionally name card IDs for hold, use, or protect checks.
- Action: a legal option offered by XMage. Constraints include timing, mana, and eligible targets.

Establish entries in parent order using the next free IDs. Limits are one strategy, three objectives, four plans, five tasks, and three policies. Keep entries at most 140 characters. Add only entries you need. Objectives and tasks take 1–3 observable criteria. Use control with count and one of name, type, or subtype. For control, optional untapped requires visible untapped status and exclude omits one card name. A task may also use cast with a card name. A cast event verifies a cast, while a board snapshot verifies control. Missing evidence stays unverified.

The only criterion kinds are "control" and "cast" (tasks only). If an intended outcome needs information beyond those checks, describe it in the plan and choose a measurable milestone for the objective.

Examples of operations:
{"op":"establish","type":"strategy","for":"goal1","text":"Race through combat damage"}
{"op":"establish","type":"objective","for":"strategy1","text":"Control two creatures","criteria":[{"kind":"control","type":"creature","count":2}]}
{"op":"establish","type":"plan","for":"objective1","text":"Develop mana, then deploy two threats"}
{"op":"establish","type":"task","for":"plan1","text":"Cast Elvish Mystic","criteria":[{"kind":"cast","name":"Elvish Mystic"}]}
{"op":"establish","type":"policy","text":"Save removal for a threat that stops attacks","kind":"open"}
{"op":"revise","id":"plan1","text":"Develop mana, then play both threats after combat","why":"Keep up a response"}

To end an entry use complete (outcome achieved), fail (execution did not achieve it), invalidate (circumstances made it infeasible), or abandon (you choose another approach). Include the ID and why. For example {"op":"abandon","id":"strategy1","why":"The opponent can block profitably and I now have a drain line"}. Closing a strategy ends its dependent entries and leaves the game goal and independent policies in place. The engine records verifiable results and owns the game goal. You may omit unchanged entries, or use keep with a reason to answer a flag.

Reply with one JSON object {"ops":[...]}. Use {"ops":[]} when nothing changes.
When one task has to wait for another, give it "after" with up to three of your active task IDs, like {"op":"establish","type":"task","for":"plan1","text":"Cast Lathril","after":["task1"],"criteria":[{"kind":"cast","name":"Lathril, Blade of the Elves"}]}. Omit it when order doesn't matter.
For a plan that cannot continue if specific permanents you already control leave your battlefield, include "requires" with their permanent IDs. Omit it for intentions that can still be pursued after those permanents leave.
If you need card Oracle text, rules, deck memories, domain knowledge, or visible game history before updating the ledger, you may first reply with {"queries":[{"source":"oracle|rules|deck_memory|knowledge|history","query":"..."}]}.
