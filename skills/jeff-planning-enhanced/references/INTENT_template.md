# Intent — <mission>

Write this brief before planning starts. State what the finished thing is for and who it serves; leave the design open, because the plan decides that. Each open answer below becomes a plan section and, where it stays open, a bead or an accepted risk. If a block truly does not apply, write `none — <why>` rather than deleting it.

## Experience

<!-- The user's actual first contact with the finished thing, in their words. -->

- **Who:** the named user(s) and the seat each one acts from.
- **First 60 seconds:** what they do and see from opening it to the first useful result.
- **Wow moment:** the point where they trust it or say it was worth it.
- **What was removed:** the step, wait, field, approval, file or hand-off that no longer exists compared to today.

## Pre-mortem

<!-- Imagine it is six months after ship and it failed. List the 3-5 most likely causes. -->

For each cause: the earliest signal that would show it, and its disposition — either a **bead** (owner, acceptance) or an **accepted risk** (why accepted, who owns it, when it is revisited). An answer with no owner is not allowed.

| Failure cause | Earliest signal | Bead or accepted risk | Owner |
|---|---|---|---|

## Competing approaches

<!-- 2-3 genuinely different ways to get the outcome, argued against each other. -->

For each approach: a sketch, its main cost, its main risk, and what it optimizes for. Then argue them against each other: where each wins, why the chosen one wins for this mission, and what new evidence would reverse the choice.

## Non-code work

<!-- Work required for the outcome that is not source code. -->

Docs, migrations/backfills, runbooks, comms, training, design or assets, procurement, reviews, legal or privacy. For each item: owner, done-when, and whether it becomes a bead.

## External dependencies and accounts

<!-- Everything outside this repo that the outcome needs, and who holds the access. -->

Name each service, library, API, dataset or piece of hardware; the account, credential or access needed and who owns it; any quota, cost or contract; and the fallback if it is unavailable. List anything Joshua must do after plan confirmation with the exact action and its default. If nothing waits on him, say so and why.
