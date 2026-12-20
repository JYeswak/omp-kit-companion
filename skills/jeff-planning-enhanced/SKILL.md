---
name: jeff-planning-enhanced
description: "Use for any planning in the fleet: turning an idea or mission into a markdown plan, reviewing the plan, converting it to beads, polishing beads, and scoring how a repo plans. Triggers: 'plan this', 'make a plan', 'plan to beads', 'polish beads', 'planning round', 'review the plan', 'are we converged', 'planning score', 'Jeff planning', '85% rule'. The fleet's one planning protocol (v2, 2026-10-05), built from Jeffrey Emanuel's official skills and scored by `omp-kit planning score`."
license: "paid sources; redistribution pending owner decision (config/credits/derived.json)"
distribution: subscribers
credit_author: "Jeffrey Emanuel (Dicklesworthstone)"
credit_source_url: "https://jeffreys-skills.md"
credit_paid_service_url: "https://jeffreys-skills.md"
---

# Fleet planning protocol (v2)

<!--
Credit (CREDIT1, J-2026-12-18-42). Source: Jeffrey Emanuel (Dicklesworthstone), his published
planning skills (planning-workflow, beads-workflow, multi-agent-swarm-workflow, vibing-with-ntm,
reality-check-for-project, beads-compliance-and-completion-verification) from JSM, his paid skill
library: https://jeffreys-skills.md — subscribe there for his originals. Those skills are distributed
to subscribers, so the license here is his, not MIT: the redistribution status of his text is a pending
owner decision, recorded in config/credits/derived.json. The additions marked [fleet] are this kit's
own. Do not present this protocol as our invention.
-->

> 2026-11-24 (J-2026-11-24-09; native CLI 2026-11-28): Agent Mail is retired. Use the local Board: `vb post`, `vb reply`, `vb read --mentions`, `vb read --by me`, `vb wait`, and `vb tasks` (skill `fleet-board`); file reservations move to `omp-kit reserve` once BOARDLIVE1-S4 installs. The Agent Mail wording in this file is the old text, kept for history.

One protocol for every repo in the fleet. It is Jeffrey Emanuel's method as he publishes it — his originals are a paid library at [jeffreys-skills.md](https://jeffreys-skills.md) — plus a short list of fleet additions, each marked **[fleet]** with the reason. Every step leaves a commit the scorer can read, so we can measure whether a repo plans this way and tune the thresholds in one file.

**Sources (Jeff's own, read 2026-10-05):** official skills `planning-workflow` v7, `beads-workflow` v5, `multi-agent-swarm-workflow` v3, `vibing-with-ntm` v20, `reality-check-for-project` v4, `beads-compliance-and-completion-verification` v21; his slb planning transcript (`jeff-corpus/slb/CLEANED_UP_INITIAL_PROMPTS.md`); his essay on overprompting (`jeffrey_emanuel_personal_site`); his X posts 2026-09-26 to 10-05. Evidence and measurements: `omp-test/var/agent-tmp/planning-retro/jeff-*.md`.

## Every agent: during planning and before beads (Joshua, 2026-12-18, J-2026-12-18-16)

This 12-step checklist is the fleet's operational checklist under the stamped planning bar (stamped 2026-12-18; 9 consensus rows + J2-J6). Both are read together; the full bar rows are in 'The planning bar' below. Sources: this protocol, Jeff's `planning-workflow` and `beads-workflow`, and the failures of 2026-12-18 cited inline. The planning tools existed but went unused in 16 of 17 missions (RoseSquirrel #183682): using them is the rule, not their existence.

**During planning**
1. **Start from what exists.** Read the code, the open beads, older plans and past sessions (`cass_search`). An adopted plan whose beads already exist is a starting state, not an unknown one (CrimsonHorizon's SELFDRIVE1 challenge: CFS would have been sent nothing).
2. **Kickoff:** what it is, who uses it, the end state, the constraints. `omp-kit planning kickoff check --file <plan dir>/KICKOFF.md` must pass.
3. **The plan lives in the repo.** It states the why, each user's workflow, every command an agent or person will run (the `## Verbs` table, step 2b), how each part fails and how that failure is detected and recovered, and what the substrate does when the beads run out (J-2026-12-18-13). An owner's approval of one choice is a step in the plan, not its end: on 2026-12-18 OrangeRiver stopped at Joshua's mock pick with no plan or beads after it (#183810).
3b. **Bake the applicable skills in early (Joshua, 2026-12-18, J-2026-12-18-46).** "we have a lot of skills that we should be baking early on into our plans - language best practices, schema processes, agent-ergonomics ... and more ... the skills will continue to evolve over time with new skills, etc. so this has to be a fast repeatable process with tooling." Before the first review round, list the skills whose job the plan touches: the language's best-practices skill (`rust-best-practices`, `typescript-best-practices`, `python-best-practices`), schemas (`schema-validator-duo`, `testing-schema-pinned-fixtures`), any CLI (`agent-ergonomics-and-intuitiveness-maximization-for-cli-tools`, `canonical-cli-scoping`, `shippable-cli-bar`), any installer (`installer-workmanship`), any front end or back end (`frontend-foundations`, `backend-foundations`), plus the two-machine byte-exact build (how-we-work section 2). For each one, its must-have items become acceptance boxes in the plan or carry a written reason they don't apply. PLANSKILLS1 (`ompkit-ilz0d2`): run `omp-kit planning skills --plan "$PLAN" --json` to write `skills.json` beside the plan. The planning process itself is versioned (PLANVERSION1 `ompkit-20flav`, J-2026-12-18-47): a change to these steps is a candidate version, kept only if it beats the current version on the fixed plan battery.
3c. **Design the tests in the plan, before any bead (Joshua, 2026-12-18, J-2026-12-18-50).** "if we know what we're testing, why and how our CI is going to be super user friendly and installable from the gates, i think it will save us a lot of time too." The plan has a `## Tests` table with one row per behaviour:
   - **What:** the behaviour.
   - **Why:** the defect or hazard it catches, so the row can be tested by a planted defect.
   - **How:** the technique, picked by the oracle question in this order.
     - Can we compute the expected output? Then `tdd` (unit, red first).
     - Does a reference implementation or spec exist? Then `testing-conformance-harnesses` (differential).
     - Are the output bytes stable? Then `testing-golden-artifacts`.
     - Do we know only relations between runs? Then `testing-metamorphic` (MRs scored F×I/C ≥ 2).
     - Are the inputs untrusted? Then `testing-fuzzing`.
     - Is it a real service or end to end? Then `testing-real-service-e2e-no-mocks`.
     - Is it a JSON contract? Then `testing-schema-pinned-fixtures`.
   - **Gate:** which rung of the `oracle-gates` ladder (G1..Gn, cheap to expensive) runs it, with its time budget.
   - **Kill evidence:** the planted mutant it must fail (`omp-kit test --mutants` where it applies).
   - **The How column must be executed, not named (2026-12-20, garrytan-lessons plan).** A row names a technique only when one of the item's acceptance boxes runs it: a `testing-fuzzing` row has a box that runs a seeded fuzz harness with a fixed seed list and iteration count, prints exec/s and failures, and was shown to fail on a planted defect. That plan labelled four rows `testing-fuzzing` from a keyword match and no box fuzzed; omp-kit's one fuzz script (`scripts/differential-fuzz.ts`) ran in no workflow. Every input an agent or user writes (tool payloads, plan and bead text, lesson rows, identity strings) is an untrusted boundary and gets a fuzz box with the strongest oracle available (`testing-fuzzing`, Oracle Hierarchy).
   - **Rules for every row:** deterministic and isolated from the start (`fix-flaky-tests`); an existing suite is audited first with `rationalize-and-upgrade-my-test-suite`; bead acceptance boxes are drawn from this table at convert (step 9). The gate ladder is declared once in the plan and installed into the repo's CI from that declaration (PLANTEST1 `ompkit-i1p0zd`), so a seat knows before building which command proves its bead, and a new repo gets working CI by installing the gates, not by hand.
3d. **Hold the frontier bar (Joshua, 2026-12-20, J-2026-12-19-24; the bar rows and checks that enforce it are PLANFRONTIER1 `ompkit-4s7p88`).** He wants omp-kit to be the system that turns an idea into shipped work through frontier governance and rule-based recursive learning, "with as little human intervention as possible", for himself and for anyone who installs it from GitHub. In his words: "plans need to regularly be asking - how is this approach deeply aligned with first principals - as close to the limits of reality set by physics - and using the wild progress that is happening every day in math, and agent breakthroughs", "the project started today should learn about the new stuff and adapt", and prompts must push agents "to think bigger and do better, and to not give up so easily - with guarded frameworks so they don't have to guess ... and the output is a process that feeds back into the system". So every plan does four things:
   - **Names the limit.** For each major part, it names the limit it works against (physical, information-theoretic, mathematical or economic), how far the current approach sits from it (a number where one can be measured or computed) and how the plan closes the gap.
   - **Applies current best methods,** dated and sourced: frontier-lab practice, Lean and formal proofs, and available math libraries and research skills. For fleet-only math resources, use the pod research seat (fleet).
   - **Lean is required, not optional (Joshua, 2026-12-20, J-2026-12-19-33, on the garrytan-lessons plan: "lean is not optional imo").** Every plan states its load-bearing invariants (a decision function, a gate, an identity binding, an idempotence or termination claim) as Lean 4 theorems, each checked by `lake build` on a rung of the plan's gate ladder and tied to the shipped code by a differential test that replays cases the Lean model decides. Load `lean-formal-feedback-loop` for the loop (Jeffrey Emanuel's skill, from jeffreys-skills.md; proof friction is evidence of a code defect). An item whose core has no stateable invariant says so with its reason; "Lean later" or "an optional Lean adapter" is not a disposition. Lean is a build and CI dependency, never a runtime one, so a stock install still works without it.
   - **Carries an as-of date.** At every review round it re-checks what is new through the pod research seat (fleet) and re-plans when a verified finding changes a choice.
   - **Its proof and test methods are state of the art as of its date (Joshua, 2026-12-20, J-2026-12-19-34: "i want to make sure our approaches to lean, fuzz, etc. are literally sota - make sure you know about best practices as of 12/19/26 for these approaches and that we're baking it in foundationally").** Before the plan's proof, fuzz and test design is frozen for review, run the research pair (`researcher`, then `research-verifier` from another lab) once per technique the plan uses: Lean and formal methods (and agent-assisted proving), fuzzing and property-based testing, and test adequacy (mutation testing, planted defects). Each brief names the plan items the answer decides. Every verified finding either changes the design or is recorded as rejected with its reason. Save the briefs with the plan and cite them in the Tests and Formal invariants sections. Repeat the check at each review round, and again whenever the plan's as-of date is more than a week old. A technique chosen from memory, with no dated brief behind it, is not a disposition.
   - **Asks more of every brief it hands an agent:** the bigger answer, and a second route before stopping, inside a framework that says how (house-form boxes, the evidence rules). The brief also names where the agent's output feeds back: a skill, rule, prompt or plan change.
   First applied: the Fable-versus-Astra duel on the garrytan-lessons plan, 2026-12-20.
3e. **A system is planned end to end, with a plan for every failure (Joshua, 2026-12-20, J-2026-12-19-30: "do we have the conveyor end to end mapped out - do we actually know what we're building and have a plan for every possible failure? if not, then we're not doing a good enough job planning - a repeated thing I'll keeep saying").** Before a system that runs work for the fleet is built or extended (the conveyor, a gate, a supervisor), its plan holds one station map and one failure table. The map names every station, its inputs, outputs and owner. The failure table has one row for each end state the system has actually produced, with its measured count from the run records, plus one row for each plausible failure not yet seen. Every row names its cause, prevention, detection, recovery, owner and a test that plants it. The plan also says which gates to merge or remove, and states one measured success line. Fixes come from that table, not as one-off beads. Measured case: the conveyor added stations and gates one bead at a time, and by 2026-12-20 only 22 of 357 runs had closed in 14 days (6%), none since 12-19; a plan gate added 12-17 refused every bead in a repo with no plan verdict, and 281 conveyor beads were open.
3f. **Every new bead asks "is there a plan for this?" (Joshua, 2026-12-20, J-2026-12-19-31: "if we have a failure and have to open a new bead, its because our plan wasn't good enough ... I don't want agents not allowed to create tasks but if we're building stuff it better damn have a versioned saved plan that is cutting edge and graded against the cutting edge rigor Jeffrey Emanuel puts in his projects comprehensive plans").** Creating a bead never stops for lack of a plan. Instead it records one answer from a short option list, and the tick counts the answers per pod. A bead that builds (code, gates, hooks or infra) links to a versioned plan in the repo, by plan file and revision sha, whose current grade passes a rubric drawn from Jeffrey Emanuel's comprehensive plans. A bead opened because something failed is a plan miss against the plan it falls under: fix the plan's failure table (3e), not only the bead. The prompt carries easy-button instructions (Joshua, same day: "they should have easy button instructions on how to get started with the planning process"): the one command that starts a plan for this work from the template, and the one that links an existing plan, so answering "no plan yet" costs one command, not a search. Readiness is checked at claim, not at creation (Joshua, 2026-12-20, J-2026-12-19-36: "agreed on claim not creation"): `br create` records the bead and reports its lint findings and the plan answer as advice; the readiness checks (prior art, planted negative, replayable acceptance, plan link) refuse when an agent claims the bead to build it and again at build admission. Creation refuses only a record the tracker cannot store safely (malformed, or carrying a secret). Measured before the change: the create lint refused 200 `br create` attempts in 3.02 days. Until the creation hook enforces this (PLANLINK1, being planned now), ask it of yourself at every `br create`, and start a plan with the protocol's step 2 (`references/INTENT_template.md`, then `PLAN_<MISSION>.md`).
4. **Big plans:** blind drafts from two or three labs, then blend them (step 3).
5. **Review rounds.** Each round is a fresh conversation with a model from a different lab than the author, given Jeff's exact review prompt (step 3). The owner integrates the revisions and records which they agree with, partly agree with and reject. Every load-bearing claim is checked against current docs, the code or a measured number. A planted defect stays sealed from reviewers until their findings are filed. A file posted as done is frozen by its hash; any later edit starts a new round (bar duel, 2026-12-18).
6. **Consumer challenge.** A seat from the project that will use the plan runs it against its real repo and answers "would this have worked last night?" (CrimsonHorizon, CHALLENGE-crimson.md).
7. **Stop** when material objections are resolved and further rounds find only small things: about 5 rounds for a simple plan, 8 to 10 for a big one. A round count or a small diff alone never makes a plan ready.

### Before beads — the fleet's plan-to-DAG recipe

**1. Write converter items in the reviewed plan, not tracker commands.** Use [Jeffrey Emanuel's conversion prompt](references/prompts.md#conversion) to elaborate the whole plan into self-contained items; replace its instruction to write beads with “write the fenced items below.” Each item starts immediately after its own literal ` ```text ` fence with `### slug — Title` (em dash; lowercase slug). `depends-on:` is mandatory even for a root: write `depends-on: (none)` and omit `INPUT:` for a root. Use priority `0`–`4`, type `task`, `feature`, `bug` or `epic`, and the exact `mission:M` label. A bug adds `## Steps to Reproduce`; an epic adds `## Success Criteria` and produces no executable output. For a new item write exactly `existing: (new)`; otherwise give its real native ID. Write `discovered-from: (none)` if there is no origin. For each required dependency list the local producer slug in `depends-on:` and `producer-slug/output-id` in `INPUT:`. Put informational outside IDs under `relates:`, not `depends-on:`.

```text
### render — Render the validated report
type: task
priority: 1
labels: mission:reports, reports
depends-on: validate
existing: (new)
discovered-from: (none)
WHAT: (a) Show the validated total and never substitute the raw total. Covers R2.
paths: src/render.py tests/test_render.py
plant-parent: src/render.py render_report [a]
WHY: Readers use the validated number to reconcile their report.
OUTPUT: rendered-report
INPUT: validate/validated-report
ORACLE: oracle/report-cases.json
ACCEPTANCE:
- [ ] [a] [build] control: Validated-total specimen: `python3 -m pytest -q tests/test_render.py::test_validated_total` -> rc 0
- [ ] [a] [build] planted: Planted negative: detect substituting the raw total: `python3 -m pytest -q tests/test_render.py::test_detects_raw_total_mutant` -> rc 0
NO-CLAIM: Does not publish reports.
```

Every executable item names at least one distinct `OUTPUT:` and a real nonempty original `ORACLE:` relative to the plan directory, outside the builder's write paths. Under `WHAT:` put separate repo-relative `paths:` and `plant-parent: path symbol [scope]` lines. The path and symbol must actually exist at the pinned parent; for a new file use the existing caller/seam whose observable behavior will change. Default to one product file, its test, and its fragment when required; explain atomic exceptions. For every lettered scope write a `control:` and a box beginning `planted: Planted negative:` — **both words** matter: the conveyor needs `planted:` first and the converter recognizes the phrase `planted negative` anywhere in the box. Use exactly one backticked command immediately followed by ASCII `->` and one verifier expectation such as `rc 0` or `2 pass 0 fail`; keep all explanatory prose before the command. The candidate must pass and the parent must fail the intended assertion, or use a causal parent-bound/in-tree mutant test. See companion `docs/admission-repair.md` §3 and `src/verify.ts`: no test matched, import failure, and bare nonzero exit are not witnesses.

Name the specimen in box prose rather than asserting current behavior. Known defect PLANCITETARGET1 (`ompkit-n8jywy`, D-F01) in `src/planning-cite.ts`: dry-run and `--admit` also scan box and `paths:` lines in `text` fences as prose, so `control: Accept a positive count:` can get `CITATION_MISSING`. `control: Positive-count specimen:` says the same thing without claiming it is already built. Keep the command and outcome; don't invent citations or weaken the box. Cite actual current facts and mark plans `TARGET:` or `HYPOTHESIS:`.

For code, run the same selected assertion on both trees: `sh scripts/plant-parent.sh src/module.ts MODULE_OVERRIDE -- bun test tests/module.test.ts -t '^rejects broken input$'` must report an assertion failure at the parent; the candidate command without the helper must pass and match a test. For docs/skills, a bare `rg -q` miss exits 1 but verify judges it `UNJUDGED`. Use `sh -c 'rg -q "<pattern>" <file> || { echo "not ok 1 - <rule> missing"; exit 1; }'` as the discriminator with candidate expectation `-> rc 0` (observed `DISCRIMINATING` on `ompkit-h5v4b7`). The `not ok` asserts what failed; missing setup is not a defect witness.

**Worked format, not approval:** in companion `var/agent-tmp/conveyor-plan/PLAN_CONVEYOR_v2.md:442–460`, `plan-check` declares `depends-on: oracle-lane, ompkit-23a46` and `OUTPUT: plan-check-receipt`; keep the artifact idea, but use `INPUT: oracle-lane/oracle-lane-receipt` for the local edge and separately reconcile the external ID. In `var/agent-tmp/planlink-plan/PLAN_PLANLINK_v2.md:350–371`, `readiness-cutover` declares `labels: kind:tooling, mission:planlink` and `OUTPUT: readiness-contract`; fix `existing: (none)` for new work, `Control.`/`Planted negative.` to `control:`/`planted:`, and move explanatory suffixes before the command. Both revisions can convert CLEAN even when their boxes are not admitted.

**2. Dry-run, then lint and check every projected bead for conveyor admission.** Set `PLAN`, `MISSION`, `REPO`, `TRACKER`, `ACTOR` and `PARENT` to the actual paths, slug, registered writer, and pinned `origin/main` SHA. Set `KIT` with the release check below. Allocate owned scratch via `omp-kit scratch new --label plan-convert --json`; set `SCRATCH` to `.data.dir`, retain the release capability privately, and use an unused child `db` per attempt. Run from the owning repo:

```sh
REPORT=$(omp-kit planning convert --plan "$PLAN" --mission "$MISSION" --dry-run --db "$SCRATCH/db" --json)
convert_rc=$?
printf 'convert_rc=%s\n%s\n' "$convert_rc" "$REPORT"
```

Require rc 0, `.data.overall == "CLEAN"`, exact item/edge counts and zero unparsed items, uncovered scopes or cycles. Read `beads_over_one_product_file` and justify exceptions. CLEAN checks projection and native template `br lint`, not the stricter box lint, conveyor grammar, tracker mapping, or executed acceptance. No installed admission-only conveyor verb exists yet (`PIPECHECK1 ompkit-dv2n6`); `verify --record` proposes one box, and `planning convert --admit` checks a different boundary.

Resolve the installed kit root first. A binary-only release (including 0.2.224) omits the TypeScript sources; set `KIT_SOURCE` to an absolute, unmodified companion source checkout at the installed tag, not mutable `main`. If neither source is available, stop before applying. The checker below uses the conveyor's exported box/path predicates; it skips epics and does not execute commands, start a run, or certify the separate parent-witness declaration.

```sh
KIT_BIN=$(realpath "$(command -v omp-kit)") || exit 1
KIT=$(dirname "$(dirname "$KIT_BIN")") || exit 1
if [ ! -f "$KIT/src/bead-pipeline.ts" ]; then
  VERSION=$(omp-kit --version) || exit 1
  VERSION=${VERSION#omp-kit }
  KIT=${KIT_SOURCE:?Set KIT_SOURCE to the checked-out companion release source}
  case "$KIT" in /*) ;; *) exit 1 ;; esac
  HEAD_SHA=$(git -C "$KIT" rev-parse --verify HEAD) || exit 1
  RELEASE_SHA=$(git -C "$KIT" rev-parse --verify "refs/tags/v$VERSION^{commit}") || exit 1
  [ "$HEAD_SHA" = "$RELEASE_SHA" ] || exit 1
  [ -z "$(git -C "$KIT" status --porcelain --untracked-files=no)" ] || exit 1
fi
test -f "$KIT/src/kitlib/readonly-br.ts" &&
test -f "$KIT/scripts/box-lint.ts" &&
test -f "$KIT/src/bead-pipeline.ts" || exit 1
printf '%s\n' "$REPORT" | bun -e '
const [, kit, repo, parent] = process.argv;
const {data} = await Bun.stdin.json();
if (data.overall !== "CLEAN" || !data.created_items.length) process.exit(1);
const {resolveRealBr} = await import(`${kit}/src/kitlib/readonly-br.ts`);
const br = resolveRealBr(process.env.PATH);
if (!br.ok) throw Error(br.reason);
const {judgeItem} = await import(`${kit}/scripts/box-lint.ts`);
const {readBeadFields, admissibility, acceptanceUncoveredAtParent} = await import(`${kit}/src/bead-pipeline.ts`);
process.chdir(data.db_dir);
const env = {...process.env, PIPELINE_BR: br.path, BEADS_DB: data.database_path, BEADS_DIR: `${data.db_dir}/.beads`};
for (const {id, slug} of data.created_items) {
  const row = Bun.spawnSync([br.path, "show", id, "--db", data.database_path, "--no-auto-import", "--no-auto-flush", "--json"]);
  if (row.exitCode !== 0) throw Error(`Cannot read isolated ${id}`);
  const issue = JSON.parse(row.stdout.toString())[0];
  if (issue.issue_type === "epic") continue;
  const boxLint = judgeItem({id, acceptance: issue.acceptance_criteria, baseline: null}, {admission: true});
  const fields = await readBeadFields(env, id, 10);
  const newPaths = await acceptanceUncoveredAtParent(env, repo, id, fields.paths, fields.acceptance.boxes, parent, 10);
  const verdict = admissibility({...fields, newPaths});
  console.log(JSON.stringify({slug, id, boxLint, ...verdict}));
  if (!boxLint.replayable || boxLint.refused.length || boxLint.legacy.length || !verdict.ok) process.exitCode = 1;
}' "$KIT" "$REPO" "$PARENT"
```

**3. Four checks → independent sign-off.** (1) Give an obscure item alone to a fresh agent; it can act without questions. (2) Check zero cycles and no unconsumed nonterminal deliverables; each edge carries a required artifact. (3) Sample decisions for the reason, not just the choice. (4) The last changes are small and no material objection remains. A non-author/non-admitter signs the exact versioned repo plan (file + SHA), evidence and disposition; reject stale or self-review. Outside all item fences record exactly one line, replacing the sample values:

```text
Planning-Review: {"author":"plan-author","reviewer":"independent-reviewer","evidence":"review.md","elapsed_minutes":12,"budget_minutes":30,"open_objections":[],"marginal_value":"No material objection remains; all changed items were checked.","delivery":{"kind":"independent"}}
```

Use `independent` only without integration/release milestones; otherwise set `delivery` to `{"kind":"release","integration":"integration-slug","release":"release-slug","optional":[]}`. Release depends on integration; both must transitively reach every other required executable item, and optional work cannot block either. Evidence is an original nonempty file beside the plan; bind the signed input without a self-referential SHA and freeze the final admitted bytes.

**4. Rehearse apply and admit in scratch, then apply once to the real tracker.** Create a separate fresh native tracker for all-new items. For a mixed graph rehearse against a verified isolated snapshot of the existing IDs and graph, never the live tracker.

```sh
REHEARSAL="$SCRATCH/rehearsal"
mkdir "$REHEARSAL"
(cd "$REHEARSAL" && br --db "$REHEARSAL/.beads/beads.db" init --prefix "$MISSION" --json)
omp-kit planning convert --plan "$PLAN" --mission "$MISSION" --apply --tracker-root "$REHEARSAL" --actor "$ACTOR" --yes --json
omp-kit planning convert --plan "$PLAN" --mission "$MISSION" --admit --tracker-root "$REHEARSAL" --actor "$ACTOR" --json
```

Expect all intended new items created (N of N on an all-new plan), zero unexpected foreign rows, exact reuse and dependency IDs, and a scratch admission verdict `PASS`. A fleet rehearsal (conveyor-plan R2) had dry-run CLEAN yet scratch apply rc 0/CLEAN with **0 created, 63 foreign**; box lint refused **157/157** boxes and scratch admit reported **451** diagnostics. Fix the plan and repeat the rehearsal in fresh scratch; never count scratch as a live write. After proof run the same `--apply` once with `--tracker-root "$TRACKER"`. Use the owning tracker's normal save route (`--apply` does not export JSONL); commit one `beads(<m>): convert` or `beads(<m>): reconcile`, not both.

**5. Check coverage and polish these beads in place.** Use Jeffrey Emanuel's [coverage prompt and unit/e2e question](references/prompts.md#coverage) for the plan-to-bead walk in both directions. Trace every requirement, decision, test, failure mode and missing `## Verbs` row to a bead; check that the dependency graph preserves the plan's intent. Keep the exact plan file, revision and item on each build bead. Repair omissions or stale links in place. Give a fresh reviewer `omp-kit planning prompt polish --plan "$PLAN" --fleet`; preserve features and stop when no material objection remains, not on a round quota. Split a bead that cannot fit one reserve → edit → test → commit → push → release cycle or would hold paths for more than about 30 minutes. Another lab does the final pass. Record substantive cycles with `beads(<m>): coverage check N` and `beads(<m>): polish round N`; run `br dep cycles --json` in the owning tracker and rerun the read-only conveyor box check on any edited bead. Changes to admitted scope, acceptance or edges require a repaired plan and refreshed independent evidence.

**6. Bind the native graph, then hand off.** `omp-kit planning convert --plan "$PLAN" --mission "$MISSION" --admit --tracker-root "$TRACKER" --actor "$ACTOR" --json`. Require admission verdict `PASS` and read `binding.proof`. Where configured, run `omp-kit planning score --repo "$REPO" --record --json` now to bind the current plan and graph for the conveyor; a diagnostic score alone never approves either. Obtain approval for `binding.receipt_sha256` before any plan-bound goal:
`omp-kit project goal SESSION --set TEXT --plan-path "$PLAN" --mission "$MISSION" --tracker-root "$TRACKER" --admission-receipt SHA256 --apply --yes --json`.
`project goal` resolves relative paths from the project repository; unbound goals report `admission: "not-bound"`. Ticking an unchanged box alone does not change its acceptance identity.
The receipt binds plan, native identity/edges and original evidence; it does not run acceptance, authenticate reviewers, waive claim/build checks, or resume a paused goal. Intake asks “is there a plan for this?” and records the answer; missing readiness does not forbid creating a safe record (J-2026-12-19-31/-36; PLANLINK1 is the implementation, not an installed flag). Before claim/build, require a passing versioned plan link, prior art, a causal plant and replayable acceptance. Recover failure-born work by fixing its plan as well as the bead. Use `br ready --json` and the checked route in `~/.agents/AGENTS.md` → The conveyor: `omp-kit pipeline run --bead ID --repo "$REPO" --parent "$PARENT" --paths PATH --result-dir "$REPO/var/pipeline" --json` (repeat `--paths`); or the permitted manual route, with exact-diff non-author review, the repo’s land route, a `Bead:` trailer, and non-author `omp-kit verify ID --export LANDED_SHA`. Never self-admit, select from a live `bv` database, or bypass a failed gate.

**When conversion refuses, fix the named class; don't switch to hand creation.**
- `MODE_REQUIRED`, `MODE_CONFLICT`, `INVALID_FLAG` (including missing actor/tracker/DB), `UNKNOWN_FLAG` or confirmation refusal: use exactly one mode and only its documented flags. `INVALID_MISSION`, `INVALID_ACTOR`, `PLAN_READ_FAILED`: correct the mission slug, literal actor, or regular readable plan path. A DB refusal requires a fresh real owned directory, outside `.beads`; `BR_REAL_SHIM_ONLY`/`BR_REAL_ABSENT` require official native `br` on PATH. A tracker refusal requires the intended real root with `.beads/beads.db`. Never retry a dry-run into a live DB.
- `NO_PLAN_ITEMS`, `NO_EXECUTABLE_ITEMS`, `UNPARSEABLE_BLOCK`, `DUPLICATE_IDENTIFIER`, `INVALID_LABEL`, `INVALID_TYPE`, `INVALID_PRIORITY`, `MISSING_BUG_REPRODUCTION`, `MISSING_EPIC_SUCCESS_CRITERIA`, `MISSION_LABEL_MISSING` or `MISSION_LABEL_CONFLICT`: fix the named fence or field. For `CITATION_MISSING`/`CITATION_UNRESOLVED`, cite real current facts or correct acceptance prose that asserts unbuilt behavior; for `TARGET_UNMARKED`/`TARGET_MARKED_FACT`, label target claims honestly. For `PLAN_CITATION_MALFORMED`, inspect the named read/parser error. For native init/create/dependency/lint/cycle/list errors, read each diagnostic before trying a fresh scratch DB.
- `ACCEPTANCE_MISSING`, `VAGUE_ACCEPTANCE`, `VACUOUS_PLANTED_NEGATIVE`, `ACCEPTANCE_SCOPE_UNCOVERED`: repair the named scope, command/outcome or causal control/plant pair and rerun the conveyor checker. `OUTPUT_CONTRACT_MISSING`, `ORACLE_MISSING`, `ORACLE_UNREADABLE`: supply distinct artifact IDs and readable, original nonempty oracle bytes. `DEPENDENCY_CYCLE`, `DUPLICATE_EDGE`, `DANGLING_DEPENDENCY`, `NONLOCAL_DEPENDENCY`, `REQUIRED_INPUT_UNRESOLVED`, `REQUIRED_INPUT_EDGE_MISSING`, `UNNECESSARY_DEPENDENCY`, `UNSUPPORTED_NATIVE_EDGE`, `PROJECTION_EDGE_MISMATCH`: repair the specific scoped producer/consumer relationship in plan and native graph, then recheck cycles.
- `REVIEW_INVALID`, `REVIEW_BUDGET_EXCEEDED`, `REVIEW_OBJECTIONS_OPEN`, `REVIEW_SELF_ADMIT`, `REVIEW_SELF_REVIEW`, `REVIEW_EVIDENCE_UNREADABLE`: resolve objections and obtain a real fresh independent record and evidence; do not relabel the reviewer or change the budget to get green. `DELIVERY_INVALID`, `DELIVERY_NODE_UNKNOWN`, `DELIVERY_OPTIONAL_BLOCKS`, `DELIVERY_REQUIRED_UNREACHABLE` (or release order failure): correct the explicit anchors and reachability.
- `FOREIGN_TARGET`, `PROJECTION_NOT_LANDED`, `PROJECTION_IDENTITY_MISMATCH`, `REUSED_CONTENT_MISMATCH` or `STALE_ACCEPTANCE`: read `br show ID --json` in the selected tracker; reconcile identity, parent, immutable/terminal targets and the approved boxes. `--amend-acceptance` is for an explicitly authorized amendment of a named existing target, not an automatic retry. If `apply_failure` reports a partial or ambiguous write, read back `apply_writes` and native IDs/edges before any repair; never rerun blind. `PLAN_GRAPH_UNREADABLE`, `TRACKER_UNREADABLE`, `TRACKER_READ_FAILED`, `BR_UNAVAILABLE`, `ADMISSION_INPUT_DRIFT`, or another UNKNOWN: restore the exact readable inputs/tools, stabilize the snapshot, rerun the read-only check, and keep build stopped without proof.

### Planning commands
- `omp-kit planning skills --plan PATH [--root DIR]... [--refresh] [--json]`
- `omp-kit planning score [--repo PATH] [--fleet] [--record] [--json]`
- `omp-kit planning convert --plan PATH --mission M (--dry-run --db DIR | --apply --tracker-root DIR --actor ACTOR | --admit --tracker-root DIR) [--json]` (`--dry-run` reports `beads_over_one_product_file`; `--admit` refuses `REVIEW_OBJECTIONS_OPEN`)
- `omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR [--json]`
- `omp-kit planning kickoff check --file PATH [--json]`
- `omp-kit planning prompt blend|refine|polish [--plan PATH] [--competing FILE ...] [--fleet] [--out FILE] [--json]`
- `omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH [--table] [--json]`

### The planning bar (stamped 2026-12-18)
Stamped 2026-12-18: 9 consensus rows + Joshua rows J2-J6 (J1 merged into row 8). Every plan is read against these rows (`planning score` checks the automated subset, the rest are manual review); the 12-step checklist above is the operational routine under them, not the bar itself.

1. **Executable acceptance, planted negative, frozen oracle.** Every executable bead has verifier-replayable acceptance boxes (command and expected outcome); every behaviour change has a control and a planted negative that fails at the parent for the named reason; the check is bound to where it is judged (a clean export, CI lane); the oracle exists before the build.
2. **Every load-bearing claim about the world resolves at a pinned revision and is true.** Every load-bearing statement about existing code, tools, trackers, data, dependencies or research carries a citation a third party can resolve at a pinned revision (path:line, commit, command + output + date, tracker id, link), quoted or hashed if mutable; statements about the target are marked HYPOTHESIS/OPEN, never FACT.
3. **The graph is an argument for execution order: contract on every edge, units sized to one cycle.** No cycles; every blocking edge names the contract that crosses it; the plan states ready-set width, longest chain, critical path; each unit owns disjoint paths and fits one conveyor cycle.
4. **A unit is self-contained for a fresh, cheaper agent.** A sampled fresh read-only agent, given only the unit and the repository manual, restates its purpose, files, contracts, checks and first three actions with zero blocking questions; restated checks equal the unit's; every named file exists or is declared new.
5. **Every "must" has an enforcer and a negative test.** Every normative sentence (must, never, always, only, required) names the mechanism that enforces it (the enforcer) and a test that fails without it (the negative test), or is labelled a convention with its reason; judgment words have an operational definition or a named judge.
6. **One whole-system plan before beads; nothing lost in either direction.** The plan covers the whole system before conversion; every requirement, decision and invariant has a stable id and at least one work item citing it; every work item cites its plan ids; conversion is by tool; the two-way coverage matrix has zero orphans or an explicit "no item because".
7. **No undispositioned unknowns; zero BLOCKS_PLAN.** Every unknown has exactly one disposition (blocks the plan — zero at admission; blocks a named unit; assumed with the observation that would overturn it; probe unit; human decision with question, recommendation, default, approver; out of scope); lint undecided markers ("decide later" and bare OPEN); required fields on every human decision; BLOCKS_PLAN = 0 at admission.
8. **The delivery route is covered against what the route has actually done (station pre-mortem; J1 merged here).** The plan lists every station its units pass (build, review, push/PR, CI, land, verify, release, install, live use, rollback); every failure class in the trailing conveyor record at a material rate has a row — evidence, and a mitigation that is an unblocked work item landing before the first feature unit, or a named residual (indicator, owner, revisit date); the expected close rate starts from the measured base rate; the join to the ledger's end-state histogram reports zero uncovered classes above threshold. The rule that a failed station is a planning failure is a process rule, not a plan-in-hand test.
9. **The plan says how it could be wrong and how to back out.** Every hypothesis, target and success measure names its metric, a data source that exists today (a command returning a number now), the baseline, threshold, sample size at which the comparison can tell the difference, and the decision it triggers; every milestone has a kill criterion; every behaviour change has an off switch, the exact rollback command, the trigger and a check that exercises it; compute power from the stated baseline and lift (a falsifier that cannot fire fails).

**J2. One product file per bead (J-2026-12-18-25).** A bead's default size is one product file plus its own test file and its own changelog.d fragment; a bead owning more files says why on the bead (the change must land atomically); prefer expand-contract; `omp-kit planning convert --dry-run` reports `beads_over_one_product_file` with the product files listed (a stated reason is examiner-read).
**J3. End state in the present tense plus an end-state visual (J-2026-12-18-33).** Every plan describes its finished end state in the present tense, as if built, and carries an end-state visual of it; `omp-kit planning score` checks for both (`plan_end_state` and `plan_end_state_visual`).
**J4. Planted-defect menu sealed until findings are filed (DEF-7, #182726).** The planted-defect menu is sealed until every reviewer has filed findings; the recorded planted copy's sha256 and its timestamp predate the findings file (or a read-receipt log shows it was unread before findings); the seal itself is checkable.
**J5. Successor trigger and next action (J-2026-12-18-13).** The plan names its successor trigger (what the substrate does when its beads run out) and the per-stage next action a seat is sent; both resolve to an allowed verb, or the plan names the bead that builds the trigger (no successor-trigger verb exists in 0.2.220: `omp-kit next` is read-only and `pipeline serve` is disabled); every owner action names its delivery mechanism, and "post a task to a busy seat" is not a delivery mechanism.
**J6. Hash-freeze at DONE; rounds ran.** A plan or ideas artifact is hash-frozen at the DONE post and a later change starts a new round; a plan counts as planned only when its rounds ran, not when the gate exists; today `planning-score` plan_rounds counts review rounds and has no freeze check (pmscw PLANPROV1 ROUNDS_NOT_FRESH is related).

## The rule that matters most

**Do the expensive thinking in the plan, once. Convert once. Polish in place. Then build.** Rework costs about 1x in plan space, 5x in bead space and 25x in code space. The fleet's 2026-10-04/05 planning spent about 20 hours per repo reviewing beads in lanes, with a findings ledger and a coordinator applying fixes, and shipped nothing. That is the failure this protocol exists to prevent.

## When to skip

An intake question or non-build task is not a reason to generate a plan or a DAG. For a small build, use the smallest qualifying reviewed, versioned plan slice rather than a whole new mission plan; don't skip the plan link at claim/build (J-2026-12-19-31/-36).

## The pipeline

One owner integrates the plan and its revisions. The commit tags below feed `omp-kit planning score` for diagnostic counts and diffs; they are not admission criteria.

- (2026-12-17, Joshua) **Deep planning is the gate before build, not a diagnostic.** The fleet
  agrees that no project gets build seats and no swarm keeps building while its plan of record is
  red: seats act as plan managers and PhD-grade reviewers, align on the plan, convert it to beads
  once, and only then launch through the conveyor. Planning admission is the mechanism — a plan
  whose `omp-kit planning score` is FAIL blocks seats and dispatch until it passes. Until the
  mechanism lands (PLANGATE1 `ompkit-1ra0d.252`, the build gate at `project add`/goal delivery,
  and PLANARC-OMPKIT1 `ompkit-1ra0d.254` taking the omp-kit plan through the arc), `planning score`
  stays diagnostic; follow Before beads for the checked claim/build route.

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

**Which models plan, 2026-12-18 (J-2026-12-18-07, -08).** Joshua: "when we have ample Claude and codex tokens we can spawn fable and astra on plans as well - using those models for a planning effort instead of a live worker is the best use of them." Spend the frontier models (Claude Fable via the Claude subscription, GPT Astra via the Codex subscription) on blind drafts and examiner rounds, not on live building. "Ample" is read from `omp usage --json` before each spawn: the model's own limit (`anthropic:7d:fable`, `openai-codex:primary`) `status: ok` with most of its window left; when it is exhausted (Codex was at 100% on 2026-12-18 until about 12-21), skip that model and say so in the round log. Fill the remaining lab slots, and every reviewer and grader slot, from the cheap library (J-2026-12-18-07, skill `cheaper-inference`): at about DeepSeek V4.1 Flash's cost or less there are models from Alibaba, Thinking Machines, Mistral, Meta and free ones that caught every planted defect in the 2026-12-18 bake-off, so "no second lab is healthy" is no longer a reason to plan single-lab. Fable and Astra cannot be reached with the omp pass API key during the pass's first month; run them through `omp` with the subscription profile.

**Stamp the bar before grading (Joshua, 2026-12-18, J-2026-12-18-10).** "what is the best plan in the world - what is the bar we're achieving - Jeff's plans are world class in my opinion - but how do we define in our ecosystem and from the best frontier research possible what the best plans look like - we stamp the bar - then we work with the crew on how we get there instead of asking them to grade what we've built." Before reviewers grade a plan, the criteria they grade against must be a stamped bar: defined from Jeff's own plans, frontier research and our measured failures (first done as a three-lab dueling-wizards round, omp-kit-companion `var/agent-tmp/planfirst.12683/bar/BRIEF.md`), with a pass/fail test per criterion, and approved by Joshua. Then the crew plans how its plans, tools and skills reach that bar. Grading a plan against an unstamped, ad-hoc rubric is the mistake this replaces.

**Archive question settled (Joshua, 2026-12-18, J-2026-12-18-16):** "we can archive Jeff-planning-enhanced unless its still relevant". It stays: it is the fleet's one planning protocol, five omp-kit sources (`planning-kickoff.ts`, `diagnostics.ts`, `commands.ts`, `apply-skills.ts`, `save-sweep.ts`) and five other skills (`accretive-cron-orchestration`, `jeff-swarm-ops`, `mission-anchor-init`, `omp-kit-chief`, `omp-kit-orchestration`) cite it, and Jeff's `planning-workflow` and `beads-workflow` are JSM supplier skills that a sync overwrites. Fleet rules for planning go here, never into those two.

**A plan ends in a self-running loop (Joshua, 2026-12-18, J-2026-12-18-13).** "ideas go into the agent ecosystem; demoable MVPs come out; then, if demand or budget decides, good custom software, quickly, with wow factor, safe and secure. The substrate, not a watcher, drives every project: plan, clear the plan, convert to beads, grade beads, build; when beads run out, find a new plan. An idle seat gets its next step from the kit, never stale text. No seat asks Joshua which bead to start." Every plan therefore names its successor loop: what the substrate does when its beads run out and the per-stage next action an idle seat is sent. A plan whose owner action is "post a task to a busy seat" has no delivery mechanism and is not complete.

**The bar is versioned (Joshua, 2026-12-18, J-2026-12-18-53).** A change to the planning bar or planning process ships only as a candidate version under PLANVERSION1 (`ompkit-20flav`): it must beat the current version on the fixed battery, and needs Joshua again only if it removes one of his rows; research and frontier lab practice can evolve it, because v1 is not a freeze.

### 4–7. Convert, check coverage, polish, and build

Use [Before beads](#before-beads--the-fleets-plan-to-dag-recipe). When superseding a plan, preserve the carry-over check: every item of the old plan is CARRIED (bead ID), BUILT (source), DROPPED (decision owner) or GAP (file or decide it). Verify each candidate gap against source before filing; a supersession stamp alone says nothing about whether work survived. Park valid out-of-mission records with a reason; don't delete them.

Do not freeze unrelated, already-admitted work. If implementation disproves a premise, one owner repairs the plan and affected beads in place; hold dependent work until the repaired scope is admitted. Jeffrey Emanuel's reserve → edit → test → commit → push → release cycle comes from the [Agentic Coding Flywheel Complete Guide](https://agent-flywheel.com/complete-guide). Use `omp-kit-guide` for the repo's save, reservation and committer rules; legacy direct-to-main sweeps and live `bv` claim examples are not fleet build routes.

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

See [Before beads](#before-beads--the-fleets-plan-to-dag-recipe), step 6.
