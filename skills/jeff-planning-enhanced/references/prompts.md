# Pinned planning prompts

The three prompts that run the planning phase, verbatim from Jeffrey Emanuel's published guide (Part VI, "Take it with you", sheet 27: "All three are verbatim from my guide"). `omp-kit planning prompt blend|refine|polish` prints them from the installed kit.

Each prompt sits alone in one `text` fence, and the `sha256:` line above it is the SHA-256 of the exact bytes between the fences: no trailing newline added, none dropped. The verb recomputes that hash before it prints and refuses a prompt that no longer matches. To change a prompt, change the sheet's source first, then the fence and its `sha256:` line together; a fleet addition goes in its own fence after the pinned one, never inside it.

## blend

Use: to the lead, which wrote one of the plans (the plan's own author blends the competing plans).

sha256: 027becdf1193245dbdc90e08a665d049086b8b065a2dd1955bc0cadf1118ea10

```text
I asked 3 competing LLMs to do the exact same thing and they came up with pretty different plans which you can read below. I want you to REALLY carefully analyze their plans with an open mind and be intellectually honest about what they did that's better than your plan. Then I want you to come up with the best possible revisions to your plan (you should simply update your existing document for your original plan with the revisions) that artfully and skillfully blends the "best of all worlds" to create a true, ultimate, superior hybrid version of the plan that best achieves our stated goals and will work the best in real-world practice to solve the problems we are facing and our overarching goals while ensuring the extreme success of the enterprise as best as possible; you should provide me with a complete series of git-diff style changes to your original plan to turn it into the new, enhanced, much longer and detailed plan that integrates the best of all the plans with every good idea included (you don't need to mention which ideas came from which models in the final revised enhanced plan):
```

## refine

Use: to a different model in a fresh conversation, every round; the lead integrates what comes back.

sha256: 4996cb2431b32d17a30f671d462d3224fd0b169237f65811ae682f34bb00bfba

```text
Carefully review this entire plan for me and come up with your best revisions in terms of better architecture, new features, changed features, etc. to make it better, more robust/reliable, more performant, more compelling/useful, etc. For each proposed change, give me your detailed analysis and rationale/justification for why it would make the project better along with the git-diff style changes relative to the original markdown plan shown below: <PASTE YOUR EXISTING COMPLETE PLAN HERE>
```

## polish

Use: to the lead, at least eight to ten times, or until the round rule in the planning skill says stop.

sha256: f199ef3124788ef97554f2561ddc1a00a32105e8616f7ad08f7c1884f74194c0

```text
Reread AGENTS.md so it's still fresh in your mind. Check over each bead super carefully-- are you sure it makes sense? Is it optimal? Could we change anything to make the system work better for users? If so, revise the beads. It's a lot easier and faster to operate in "plan space" before we start implementing these things! DO NOT OVERSIMPLIFY THINGS! DO NOT LOSE ANY FEATURES OR FUNCTIONALITY! Also, make sure that as part of these beads, we include comprehensive unit tests and e2e test scripts with great, detailed logging so we can be sure that everything is working perfectly after implementation. Remember to ONLY use the `br` tool to create and modify the beads and to add the dependencies to beads. Use ultrathink.
```

Fleet addendum (not part of the pinned prompt; appended only by `--fleet`, after a blank line):

```text
Put each bead's tests and acceptance criteria in its acceptance field (`br create/update --acceptance-criteria`), not in the description; the description does not restate them.
```

## conversion

Jeffrey Emanuel's plan-to-beads conversion prompt, from the [Agentic Coding Flywheel Complete Guide](https://agent-flywheel.com/complete-guide) workflow. Elaborate the whole plan into self-contained items; on the fleet, replace the instruction to write beads with “write the fenced items below” and follow [Before beads, step 1](../SKILL.md#before-beads--the-fleets-plan-to-dag-recipe). Do not run a second bulk conversion.

```text
OK so now read ALL of [YOUR_PLAN_FILE].md; please take ALL of that and elaborate on it and use it to create a comprehensive and granular set of beads for all this with tasks, subtasks, and dependency structure overlaid, with detailed comments so that the whole thing is totally self-contained and self-documenting (including relevant background, reasoning/justification, considerations, etc.-- anything we'd want our "future self" to know about the goals and intentions and thought process and how it serves the over-arching goals of the project.). The beads should be so detailed that we never need to consult back to the original markdown plan document. Remember to ONLY use the `br` tool to create and modify the beads and add the dependencies. Use ultrathink.
```

## coverage

Jeffrey Emanuel's coverage prompt, from the [Agentic Coding Flywheel Complete Guide](https://agent-flywheel.com/complete-guide) workflow. Use this to review the existing graph, not to write it a second time.

```text
ok now I want you to go back over the entire long markdown plan document and verify that we truly have captured ALL features, functionality, requirements, detailed, rationale, etc from the plan document in our beads. Use ultrathink. Also make sure that you have really correctly overlaid the entire dependency structure in all its nuanced complexity across all the beads.
```

When unit or end-to-end coverage is unclear, ask once:

```text
Do we have full unit test coverage without using mocks/fake stuff? What about complete e2e integration test scripts with great, detailed logging? If not, then create a comprehensive and granular set of beads for all this with tasks, subtasks, and dependency structure overlaid with detailed comments.
```

Repair the plan and affected beads in place under [Before beads](../SKILL.md#before-beads--the-fleets-plan-to-dag-recipe).
