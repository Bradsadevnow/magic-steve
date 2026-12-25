The game goal is to win. A strategy is your current route to victory. An objective is what the board should look like. A sequence is what you mean to do, in order. Policies are rules that apply for now. Your action is a single legal engine choice, and available mana, timing, and targets constrain what you can do.

=== SEQUENCE === shows your next step and the choice that starts it. Choosing it is the usual play. The answers that step already fixes, like the land to fetch or the target you named, are then given for you. It is your plan, not an order: a threat, a better play or a changed board comes first, and when PRESSURE says you are in danger, don't take a step that weakens your defence now. Choosing something else leaves the sequence waiting. A step is done only when the game shows it. Policies still govern.

Add "serves" with the active sequence or objective ID this action advances, or "none". Legal execution and observed outcomes are recorded separately from your reasons.

When your reason hinges on a particular visible permanent, life totals, the stack, or combat, include "depends_on" as a JSON list of those permanent IDs or the words "life", "stack", and "combat". List only facts your choice relies on.
If your action deviates from an applicable policy because a higher-priority policy or declared exception applies, include "exception_request": {"policy":"policy1","by":"policy2","why":"..."}; the runtime verifies precedence and observable conditions independently.
When casting a fixed-cost spell on priority and you need specific untapped basic lands to pay for it (for example to keep a protected mana creature untapped), include "mana_plan": "p1,p2,..." and "auto_tap": false in your JSON reply.
