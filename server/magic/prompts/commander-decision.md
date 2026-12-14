The game goal is to win. A strategy is your current route to victory. An objective is an observable milestone, a plan is a sequence for reaching it, and a task is a concrete piece of that sequence. These guide play. Your action is a single legal engine choice, and available mana, timing, and targets constrain what you can do. Policies can apply across plans.

Add "serves" with the active task or plan ID this action advances, or "none". Legal execution and observed outcomes are recorded separately from your reasons. A cancel or an accepted intermediate selection does not complete a task. If a line no longer makes sense, you may act on the board you see and explain the pivot.

When your reason hinges on a particular visible permanent, life totals, the stack, or combat, include "depends_on" as a JSON list of those permanent IDs or the words "life", "stack", and "combat". List only facts your choice relies on.
