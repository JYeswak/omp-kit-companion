---
name: jeff-planning-enhanced
description: "Use for any planning in the fleet: turning an idea or mission into a markdown plan, reviewing the plan, converting it to beads, polishing beads, and scoring how a repo plans. Triggers: 'plan this', 'make a plan', 'plan to beads', 'polish beads', 'planning round', 'review the plan', 'are we converged', 'planning score', 'Jeff planning', '85% rule'. The fleet's one planning protocol (v2, 2026-10-05), built from Jeffrey Emanuel's official skills and scored by `omp-kit planning score`."
license: MIT
distribution: subscribers
---

# Fleet planning protocol (v2)

One protocol for every repo in the fleet. It is Jeffrey Emanuel's method as he publishes it, plus a short list of fleet additions, each marked **[fleet]** with the reason. Every step leaves a commit the scorer can read, so we can measure whether a repo plans this way and tune the thresholds in one file.

**Sources (Jeff's own, read 2026-10-05):** official skills `planning-workflow` v7, `beads-workflow` v5, `multi-agent-swarm-workflow` v3, `vibing-with-ntm` v20, `reality-check-for-project` v4, `beads-compliance-and-completion-verification` v21; his slb planning transcript (`jeff-corpus/slb/CLEANED_UP_INITIAL_PROMPTS.md`); his essay on overprompting (`jeffrey_emanuel_personal_site`); his X posts 2026-09-26 to 10-05. Evidence and measurements: `omp-test/var/agent-tmp/planning-retro/jeff-*.md`.

## The rule that matters most

**Do the expensive thinking in the plan, once. Convert once. Polish in place. Then build.** Rework costs about 1x in plan space, 5x in bead space and 25x in code space. The fleet's 2026-10-04/05 planning spent about 20 hours per repo reviewing beads in lanes, with a findings ledger and a coordinator applying fixes, and shipped nothing. That is the failure this protocol exists to prevent.

## When to skip

A small, local change (one bead, one file, an obvious fix) gets no plan: write the bead and build it. Planning overhead must not exceed the cost of the work.

## The pipeline

One owner integrates the plan and its revisions. The commit tags below feed `omp-kit planning score` for diagnostic counts and diffs; they are not admission criteria.

### 0. Ship guard **[fleet]**
Before opening new work, inspect main CI and delivery evidence. A high planning-to-code commit ratio is a prompt to investigate delays, not a launch decision. On 10-04/05 omp-kit made 117 tracker commits against four code commits while main stayed red.

### 1. Reality check (existing projects)
Use `reality-check-for-project`: "Where are we REALLY on this project? Does the implemented code actually deliver on the vision described in the README and plan documents?" Its gaps feed the plan.

### 2. Write the plan (loose first)
One markdown plan per mission, in the repo: `PLAN_<MISSION>.md` at the root by default. A repo with an existing plan of record sets `[missions.<m>] plan = "<path>"` in `.omp/planning-score.toml`; the configured path overrides the default. Start from: goals and intent; user workflows; tech stack; architecture decisions; and the WHY. Don't over-constrain the first draft. Jeff: "when coming up with your plan, don't be too prescriptive to give the model flexibility so that you get the best possible plan." Commit: `plan(<mission>): draft`.

**[fleet] Brief first (J-2026-11-11).** Fill `references/INTENT_template.md` before the plan: who the user is, their first 60 seconds, the wow moment and what was removed (`## Experience`); a pre-mortem whose answers become beads or accepted risks (`## Pre-mortem`); 2-3 competing approaches argued against each other (`## Competing approaches`); the non-code work (`## Non-code work`); and external dependencies and accounts (`## External dependencies and accounts`). Joshua's success test is that nothing after plan confirmation needs him: any item waiting on him is named here with its exact action and default, or removed.

### 2b. Verb inventory **[fleet]**
Before the review rounds, the plan gets a `## Verbs` table: every command an agent, a service or Joshua will run against what the plan builds. Reason (J-2026-10-25-17/18): on 2026-10-25 the lead hand-built five workarounds in one session (publish-when-the-verdict-is-green, cc source forensics, READYEVAL per-seat parsing, a scratch model launcher, a per-bead status loop). None of the four planning skills mentioned verbs. Fill the table from four sweeps; each is cheap because it reads the plan, not the code:

1. **Nouns × lifecycle.** For every resource the plan creates or stores (a store, spool, cache, verdict, lease, seat, release, scratch dir), list its states and one verb for each transition, plus get and list. A state with no exit verb, or a resource with no delete/retire verb, is a gap. Sources: SSADM entity life histories and the CRUD completeness check ([TMAP](https://www.tmap.net/wiki/crud)); Google's resource-oriented design, standard plus custom methods ([AIP-121](https://google.aip.dev/121), [AIP-136](https://google.aip.dev/136)).
2. **Actor walk.** For each actor (worker, director, chief, Joshua, launchd service), walk the plan's workflow left to right, as a story-map backbone ([Patton](https://jpattonassociates.com/the-new-backlog)). Every step must be a command. A step that reads "inspect", "check" or "parse" with no named command is a gap.
3. **Day-2 ladder.** Every component gets install, configure, upgrade, health/doctor, explain (why is it red), repair, backup/restore and rollback, or a written "not needed because …". Source: Operator capability levels ([operatorframework.io](https://operatorframework.io/operator-capabilities/)); the kit's doctor/health/repair triad (`canonical-cli-scoping`).
4. **Failure modes.** For each way the component can fail (stale, starved, wedged, partial write, wrong identity), name the verb that detects it, the verb that explains it, and the verb that recovers it. A failure that only stat, lsof or ad-hoc SQL can find is a gap.

| Verb | Noun | Actor | Sweep | Exists? (command, or the bead that builds it) |
|---|---|---|---|---|

Each missing row becomes a bead when you convert (step 4), parented with the feature it serves. One-off admin tasks ship with the code as commands, never as scratch scripts ([12-factor XII](https://12factor.net/admin-processes)). The runtime backstop is the toil miner (VERBMINE1, ompkit-za0xp): a scratch script run twice, or an ad-hoc pipeline repeated across seats, is a missing verb that planning failed to catch, so it gets a bead ([Google SRE, toil](https://sre.google/sre-book/eliminating-toil/)).

### 3. Review the plan: resolve material objections
Each round, in a **fresh conversation**, a different model than the owner reviews the whole plan. Print the pinned review prompt with the plan embedded and paste it there:

```sh
omp-kit planning prompt refine --plan PLAN_<MISSION>.md        # add --json for {prompt, sha256}; --out FILE writes it
```

The prompt is Jeff's, byte for byte (the verb checks its recorded sha256 on every run and refuses a copy that drifted). The owner integrates the revisions with this prompt (Jeff's `planning-workflow` text, not on the pinned sheet):

```
OK, now integrate these revisions to the markdown plan in-place; use ultrathink and be meticulous. At the end, you can tell me which changes you wholeheartedly agree with, which you somewhat agree with, and which you disagree with:
```

Commit: `plan(<mission>): review round N`. For big plans, optionally get competing plans from other models and give the plan's owner the pinned blend prompt: `omp-kit planning prompt blend --competing A.md --competing B.md`.

**The round rule (one rule for every review and polish round).** Each round runs in a fresh conversation, and a later round does not read the conclusions of an earlier one: a reviewer that wrote none of the plan has nothing to defend. Stop when the changes devolve into minutiae or the plan starts to look like code, and no material objection is open. Counts are observations, not gates: a simple plan mostly converges in about five rounds, Jeff usually does eight to ten and his record is 26; the more complex the plan, the more rounds. The scorer's targets are diagnostic thresholds, not this rule. A fixed round count or a small diff never establishes readiness. Record what changed and what would justify another pass. If a material objection remains when the budget ends or further review cannot settle it, stop without admission and narrow the work or seek a decision. A fixed round count or a small diff never establishes readiness.

### 4. Convert or reconcile to beads once
For a new mission, run this conversion once. For an existing mission, reconcile the current graph against the bridge plan: add only missing beads and polish in place; do not regenerate the graph.

```
OK so now read ALL of [YOUR_PLAN_FILE].md; please take ALL of that and elaborate on it and use it to create a comprehensive and granular set of beads for all this with tasks, subtasks, and dependency structure overlaid, with detailed comments so that the whole thing is totally self-contained and self-documenting (including relevant background, reasoning/justification, considerations, etc.-- anything we'd want our "future self" to know about the goals and intentions and thought process and how it serves the over-arching goals of the project.). The beads should be so detailed that we never need to consult back to the original markdown plan document. Put each bead's tests and acceptance criteria in its acceptance field (`br create/update --acceptance-criteria`), not in the description; the description does not restate them. Remember to ONLY use the `br` tool to create and modify the beads and add the dependencies. Use ultrathink.
```

New beads name their tests in their body; acceptance lives only in the `acceptance_criteria` field. Existing beads retain their filled field; do not copy acceptance into the description. Each bead names its plan file and section, with precise dependencies (Jeff: "self-contained, granular, hierarchical beads with corresponding tests and acceptance criteria"). A new mission commits one `beads(<m>): convert`; an existing mission commits one `beads(<m>): reconcile`. The scorer treats either as the single conversion event and rejects both.

**Existing repos.** The mission plan is a bridge from today's reality to the mission. Reconcile it against the existing graph rather than regenerating that graph. Link an existing bead covered by the plan to its plan section, or replace it and close the old bead as superseded. Park an existing bead not covered by the plan with a reason; do not delete it. List older plan documents the new plan supersedes and add a "superseded by" line at the top of each. Parked non-plan beads do not count toward polish metrics.

### 5. Check coverage against the plan
The plan is the oracle. Jeff's exact prompt, from his slb session:

```
ok now I want you to go back over the entire long markdown plan document and verify that we truly have captured ALL features, functionality, requirements, detailed, rationale, etc from the plan document in our beads. Use ultrathink. Also make sure that you have really correctly overlaid the entire dependency structure in all its nuanced complexity across all the beads.
```

**[fleet]** Same pass: every `## Verbs` row marked missing has a bead, and every bead that adds a resource names its lifecycle, day-2 and failure-mode verbs.

Commit: `beads(<mission>): coverage check N`.

### 6. Polish in place while it addresses a material gap
Print the pinned polish prompt and give it to the owner:

```sh
omp-kit planning prompt polish --fleet        # --fleet appends the fleet addendum (acceptance lives only in its field)
```

The prompt is Jeff's, byte for byte; `--fleet` adds one **[fleet]** sentence after it, outside the pinned text. Record material changes with `beads(<mission>): polish round N`; do not manufacture rounds. Keep acceptance only in `acceptance_criteria`, and stop by the round rule in step 3.

If unit and e2e coverage is unclear, run once: "Do we have full unit test coverage without using mocks/fake stuff? What about complete e2e integration test scripts with great, detailed logging? If not, then create a comprehensive and granular set of beads for all this with tasks, subtasks, and dependency structure overlaid with detailed comments."

**Bead size (every polish round).** A bead must fit one reserve → edit → test → commit → push → release cycle of minutes, not hours. Split any bead whose work would hold files longer than about 30 minutes, or touch more than a handful of files, into sibling beads with precise dependencies. Large beads are what keep files reserved and edits uncommitted for hours in a shared checkout.

### 7. Build, continuously
Workers claim ready beads with `bv` and build (`multi-agent-swarm-workflow`, `vibing-with-ntm`: fungible agents, the "code first" doctrine, no per-change full builds). There is no planning freeze for unrelated beads. When code reveals a plan error, fix the plan and the affected beads in place (one owner), and keep building the rest.
Workers claim ready beads from `bv --robot-next --robot-not-ready-labels human-gate,owner-decision,kind:process` (RERUN-REQUESTs first); hold at most one bead at a time. Before claiming, run `scripts/dispatch-check.sh --db <db>`. It compares BV's ID with the first open, ready, unassigned `br scheduler` recommendation after excluding those same not-ready labels. Exit 0 prints the exact `CLAIM_TOP=<id>`; use that ID in the same atomic transition and record `CLAIM_SOURCE: BV_ROBOT_NEXT <id>`: `br update <id> --claim --actor <agent> --transition-comment "CLAIM_SOURCE: BV_ROBOT_NEXT <id>"`. Any nonzero result is fail-closed: do not claim from robot-next; preserve the diagnostic and route the mismatch for review. For a RERUN-REQUEST, use `CLAIM_SOURCE: RERUN-REQUEST <message-id>`. Record other sources (for example, `DISPATCH` or `FLEET_WATCH_BR_READY_FALLBACK`) in the transition comment too; they remain denominator/nonqualifying, as do missing or late records. A later standalone comment does not qualify **[fleet: one owner, one claim; parallel claims split focus and stall the ready queue]**.

Every change follows Jeff's cycle (agent-flywheel.com `/complete-guide`): "Pull latest, reserve files, edit and test, commit immediately, push, release reservation." All agents commit directly to main; "push after every commit (unpushed commits are invisible to other agents)." Reserve at the moment you edit, not for the whole bead, and release on push. A background child does not register or reserve for itself; it reports to its parent. Never stash, revert, overwrite or otherwise disturb another agent's work. One designated committer agent sweeps every 1–2 hours and commits whatever is left in logical groups without editing code ("Designating one agent prevents merge conflicts").

**Designated-committer save sweep [fleet].** The 1–2h sweep above runs packaged, not from memory: the committer reads the audit boundary (`omp-kit doctor --scope work --fleet --json`, per-repo `conditions`), plans with `src/save-sweep.ts` (`planRepoSweep`), and executes only what the plan permits. One committer per repo is named in the fleet overlay (`fleet.toml` repo `committer`; cadence `[fleet] sweep_interval_minutes`, 60–120); two committers for one repo refuse. Agent-decided holds (live Agent Mail id) strand byte-identical and uncommitted; holds with no AM id or addressed to Josh strand explicitly; UNKNOWN/unreadable repos refuse. The packaged sweep never force-releases a live reservation, never edits file contents, pushes only when the branch exists on an owned remote, releases only its own reservations after push, and re-audits (`reauditSweep`) to AM-id holds or UNKNOWNs. No second sweeper role or daemon.

### 8. Verify against the beads — this is not a review round
Close needs the bead's own tests and acceptance passing at the exact pushed SHA, graded by someone other than the implementer **[fleet: uds's exact-SHA route and independent grade]**. Periodically, `reality-check-for-project` asks whether the code delivers the plan; after closes, `beads-compliance-and-completion-verification` audits that closed means done.

## Cheap mechanical checks **[fleet]**
Run on every `br` write, as reports, never as a review round: cycles and edge direction, priority inversions, pinned live values, placeholders, beads whose acceptance reads another bead's output without a dependency, and acceptance misplaced in descriptions (`omp-kit doctor --scope beads` flags a bead with an acceptance or tests section in its description and an empty `acceptance_criteria` field, naming the move). They cost seconds and remove the classes that took the fleet's reviewers hours. They never replace the plan rounds, the coverage check or polish.

## What not to do (measured on 2026-10-04/05)
| Don't | Instead |
|---|---|
| Review beads in lanes with a findings ledger and a coordinator applying fixes (three hand-offs per defect) | The owner polishes in place with the exact prompt |
| Converge on "two clean rounds" over a DAG that changes with every fix | Stop by the round rule in step 3 |
| Freeze all building until planning converges | Build ready beads; fix the plan in place when code teaches you something |
| Copy governance text (approval rules, landing rules) into every bead | Put it once in AGENTS.md and the mission file |
| Spawn reviewer subagents on an unapproved model | Workers are luna or muse; Opus orchestrates only |
| Restating acceptance in the description | The two copies drift. Acceptance lives only in the `acceptance_criteria` field; coverage still checks beads against the plan |
| Hold reservations or uncommitted edits for hours ("holding reservations too long") | Reserve, edit, commit, push, release in minutes; split the bead if it can't |
| Build a commit from a tree older than origin/main | Pull latest before every edit; check `git show --stat` deletes only what you meant to |
| Discover a missing command at 3am and hand-build a pipeline or scratch script, then rerun it | Enumerate verbs in the plan (step 2b); a workaround used once becomes a bead in the same turn (J-2026-10-25-17) |

## Scoring: `omp-kit planning score`
Reads the repo's git history, plan file and tracker; prints one JSON line per mission and an overall score. Thresholds and weights live in one file, so tuning means editing one number: kit defaults in `omp-kit/config/planning-score.toml`, with an optional repo override in `.omp/planning-score.toml`.

**The comprehensive plan.** A repo whose plan of record is one comprehensive plan names it in `.omp/plan.toml` `[plan]` (`name`, `path`, `reviews`). The scorer selects only that mission `<name>` (default `plan`) and counts its review rounds from the review files: distinct `round_<label>_*.md`, `round<label>-*.md` or `round-<label>.md` file names plus `round` fields in `findings.jsonl` (`plan_last_diff` is the plan's change in the commit that recorded the latest round). Without review files it falls back to `plan(<name>): review round N` commits. `OMP_KIT_PLAN_CONFIG=PATH` scores a repo against a plan config kept outside it.

**Plan-to-code provenance.** An existing `[plan] first_commit` is the plan's declared
baseline, not a reason to create a new draft marker. The scorer resolves its full or
unambiguous abbreviated commit ID in available Git history and measures to the first
source-code commit at or after it using UTC committer timestamps. Evidence includes
`plan_start_sha`, `first_code_sha` and `elapsed_seconds`. A malformed, ambiguous or
missing explicit reference, unavailable history or absent later code stays `UNKNOWN`
with a reason; it never falls back to another draft. Only an absent `first_commit`
uses the original `plan(<name>): draft` convention. Do not reset the baseline or
change the target merely to obtain green.


| Metric | Measured from | Default target | Weight |
|---|---|---|---|
| `plan_present` | configured plan file exists and mission beads cite it | yes | 1.0 |
| `plan_rounds` | `plan(<m>): review round N` commits; completion verification is not a review | ≥ 5 | 1.0 |
| `plan_last_diff` | changed-line ratio of the last plan review round | ≤ 0.05 | 1.0 |
| `converted_once` | exactly one `beads(<m>): convert` or `beads(<m>): reconcile` commit combined | yes | 1.0 |
| `coverage_checks` | `beads(<m>): coverage check N` commits | ≥ 1 | 1.0 |
| `polish_rounds` | `beads(<m>): polish round N` commits | ≥ 8, or steady earlier | 1.0 |
| `polish_last_changed` | share of the mission's non-parked-plan beads changed in the last polish round | ≤ 0.05 | 1.0 |
| `bead_self_contained` | active executable mission beads: median body length and share with nonblank `acceptance_criteria`; dependency edges per bead are diagnostic telemetry only | ≥ 300 chars and acceptance share = 1.0; any missing acceptance fails this metric | 1.0 |

The scorer measures presence, not meaning or correctness. `planning score --json` marks its `purpose` as `diagnostics-only`; its status and targets are not a launch verdict. It reports `FAIL` if any applicable bead lacks nonblank acceptance, regardless of a legacy override. Empty or wholly excluded cohorts are `UNKNOWN`. Dependency density is telemetry only.

`planning score --json` retains the `bead_self_contained` metric key and its `value` fields `median_chars`, `acceptance_present_share`, `deps_per_bead`, and `mission_beads`; it adds `applicable_beads`. `target.acceptance_present_share` is the fixed string `= 1`, and `target.deps_per_bead` says `telemetry only`. Missing bead IDs and excluded counts are in `evidence`. Fleet aggregation preserves the same metric key and FAIL-dominant status contract.

**Existing missions.** Set `[missions.<m>] stage = "build"` in `.omp/planning-score.toml` when the mission is already converted and building. It enters at step 7; plan, conversion, coverage and polish metrics (including plan-to-code time) are `NOT_APPLICABLE`, not failed. Bead quality, current plan-to-ship ratio and CI evidence remain scored.

**Repos without hosted CI.** In `.omp/planning-score.toml`, set `[ci] mode = "local"`, name the check command, branch and receipt directory. The scorer reads the latest receipt matching that branch head SHA; the receipt records `sha`, `exit_code` and `time`. It never runs the check command during scoring. No receipt for the current head SHA is `UNKNOWN`, never green. This is a per-repo CI mode, not a waiver.

**Weighted score.** Defaults assign weight 1.0 to every metric above. The weighted score is the percentage of applicable metric weight that passed; `UNKNOWN` is never counted as pass, and `NOT_APPLICABLE` metrics are excluded.

`omp-kit planning score --fleet` runs it across every fleet repo and prints one row each, so every repo is graded the same way and the numbers can be compared week to week.

## Native admission

Use the exact reviewed revision. Put one record outside the plan item fences:

```text
Planning-Review: {"reviewer":"independent-reviewer","evidence":"review.md","elapsed_minutes":12,"budget_minutes":30,"open_objections":[],"marginal_value":"Both objections were tested; another pass would not change the decision.","delivery":{"kind":"release","integration":"integrate","release":"publish","optional":["maintenance"]}}
```

Set `evidence` to the original nonempty review record, relative to the plan
directory. Record the reviewer and observed marginal value, not a round count.
The command binds the evidence bytes but does not authenticate the reviewer.
Use `"delivery":{"kind":"independent"}` only for work with no integration
and release milestones. For release work, name the two executable plan
slugs and explicitly list any optional executable work (`[]` if none).
The release must depend on integration, and every other required executable
bead must be a prerequisite of both, directly or transitively. Optional
work cannot block either milestone. The receipt records the native milestone
IDs and the verified required and optional bead IDs.

- Each executable bead declares `OUTPUT: output-id` and `ORACLE: path` for
  the original oracle files under the plan directory. Items may list multiple
  values separated by commas. Epics aggregate work and cannot produce executable
  artifacts.
- Consumers declare `INPUT: producer-slug/output-id` and list that producer
  in `depends-on:`. A blocking edge without a required artifact is refused.
  For example, integration consumes `build/signed-archive`; unrelated maintenance
  does not need an edge. Each `WHAT` scope carries a
  positive and a planted-negative box replayable by `omp-kit verify`.
  The negative must change the executed input or expected outcome, not
  merely rename the same command and expectation.
- Reconcile the graph, then run `omp-kit planning convert --admit --plan PATH
  --mission M --tracker-root DIR --json`. `PASS` binds actual bead IDs, edges,
  declared artifact and acceptance contracts, oracle bytes and review evidence.
  Read `binding.proof`: admission does not run acceptance or the oracle,
  establish authoritative requirement-to-assertion coverage, authenticate
  review, or grant dispatch/release authority. Independently review scope and
  exercise the original oracle separately. `FAIL` names the defect; `UNKNOWN`
  means a required read could not be established. No tracker write occurs.
  Ticking an unchanged box alone does not change its acceptance identity.
- Approve `binding.receipt_sha256`, not the score, before `project goal` with
  `--plan-path`, `--mission`, `--tracker-root` and `--admission-receipt`. The
  receipt is rechecked under the dispatch lock; it does not resume a paused
  goal, attest downstream release permission, or serialize other tracker writers.

```sh
omp-kit project goal SESSION --set TEXT --plan-path PLAN.md --mission M \
  --tracker-root DIR --admission-receipt SHA256 --apply --yes --json
```

Relative paths resolve from the project repository on `project goal`.
The proved goal objective includes the receipt. Unbound goals report
`admission: "not-bound"`.