---
status: current
---

# AGENTS.md — omp-kit

TypeScript (Bun) CLI that ships agent rules, skills, hooks and gates for OMP. Instructions for coding agents (and humans) working in this repository; `~/.agents/AGENTS.md` adds to this file.

**Mission:** read ROADMAP.md "Mission" before planning. Every open bead serves one pillar (`pillar:*` label).

## Working here

- Run one test file: `bun test ./tests/cli/<file>.test.ts`. Do not run the whole suite. Commit preflight is staged-checks only (`sh scripts/commit-preflight.sh --files <paths>`); tests come from GitHub CI, or on purpose from Contabo via the optional remote-only `sh scripts/commit-preflight.sh --files <paths> --tests <files|affected>` (never local, no Studio fallback). Before land, `--tests affected` is recommended on Contabo only (threshold 80 files; above that GitHub on a throwaway branch; one line count/green or red/seconds; if no worker, openly not run).

- An isolated checkout (ovnfs) does not copy `node_modules`, and a bare `bun install` can be refused by the install guard when the shell cwd is not the checkout. From the checkout root run `sh scripts/checkout-deps.sh .` to install the frozen lockfile dependencies, then `npx tsc --noEmit` or `bun scripts/check-typecheck.ts`. The script validates `package.json`, `bun.lock` and the package name; a direct `bun install` outside an owned project is still refused.
- `main` is the integration branch; `origin/main` is the published source of truth. Each worker creates an isolated checkout from the canonical repo with `ovnfs new --name <name> --rev origin/main`, edits there, and commits only its own changes inside that checkout (2026-11-27, AGENTS.md rule 5; audit F01). Preserve peers' uncommitted work; never adopt their hunks or use a private index on shared main as a substitute for an owned checkout. The conveyor's builder does the same in its own `w1-<bead>-build-N` checkout.
- A bead moves through the conveyor (next section). When the conveyor cannot carry a bead, the hand land is break-glass and counts as a bypass: The lead integrates with `omp-kit land --checkout <name> --bead <id> --review auto --message "<msg> [test]" --apply --yes`. Under `~/.agents/AGENTS.md` rule 5 the change's author runs `omp-kit land` after a non-author reviews the exact diff ([docs/land.md](docs/land.md)). If origin moves, recover with `omp-kit converge --repo <canonical-checkout> --json` per docs/land.md and stop on owner conflicts.
- Commit subjects end with `[test]`, `[selftest]`, `[live]` or `[pending]` and name an existing bead id. Each user-visible change adds `changelog.d/<id-without-prefix>.md`.
- Hooks refuse a commit that breaks a rule. Fix what they name; never bypass a hook.
- The [release controller's version-metadata commit](docs/release-procedure.md#7-release-route-and-version-order) is the sole documented exception to worker isolation. External contributors without integration access use a fork and a pull request ([CONTRIBUTING.md](CONTRIBUTING.md)).

## The conveyor: how a bead moves here

A bead moves station to station by code, with a fresh role agent per station and one ledger per bead (J-2026-12-05-01, J-2026-12-15-07). From the repo root:

    omp-kit pipeline run --bead <id> --repo "$PWD" --parent "$(git rev-parse origin/main)" \
      --paths <path> [--paths <path>...] --result-dir "$PWD/var/pipeline" --board-channel omp-kit --json

- `--result-dir` must be absolute: a relative `var/pipeline` ends `BLOCKED:packet-invalid` ("packet needs an absolute result file path") before any spend (RESULTDIRABS1 `ompkit-sf1o0`).
- `--parent` is the exact `origin/main` commit. Local `main` runs ahead of it; never pass HEAD.
- `--paths` are the only paths the candidate may touch: include the test file that fails at the parent and `changelog.d/<id-without-prefix>.md`. A candidate that escapes them ends `BLOCKED:CANDIDATE_ESCAPES_PATHS`.
- Stations: admit (disk, load, agent cap, the bead's boxes, a Board reservation of the paths), build (a fresh builder in `~/checkouts/w1-<bead>-build-N`), review (a fresh reviewer from another lab), land, verify (a fresh non-author replays the boxes at the exact export), close.
- `var/pipeline/<bead>.json` and its `<bead>.<role>.result.json` files are the custody record; `omp-kit pipeline digest --result-dir "$PWD/var/pipeline"` prints every verdict.
- Admission reads the boxes first. Each box is ``- [ ] [a] [build] <plain words> `<command>` -> rc <N>`` with no other backtick span before the command, and one box starts `planted:` and proves the defect is caught (a run that fails at the parent; for a test module, `sh scripts/plant-parent.sh FILE ENVVAR -- CMD`). `omp-kit verify --record '<command>'` prints a box. A bead that breaks this ends `BLOCKED:needs-spec` in seconds.
- A box must prove the behavior, not the presence of a word: on 2026-12-17 two builders met string-presence boxes with one added line and left the stale text in place. For a document, assert that the old instruction is gone and that the new section has substance.

**Land route (J-2026-12-11-34).** Hosted PR CI must be green on the exact commit. Since kit 0.2.208 the land station does this itself: it runs `omp-kit pr open` for the reviewed candidate (pushing it to a `wip/` branch under the run's seat), waits up to 30 minutes for the pull request's checks (`PIPELINE_PR_CI_WAIT_S`), then lands. By hand, `omp-kit pr open --bead <id>` pushes the exact HEAD to `refs/heads/wip/$AGENT_NAME/<bead-slug>` and opens its pull request; `omp-kit land --exact-parent <sha> --apply --yes` then reads that pull request's CI and refuses `LAND_PR_CI_UNAVAILABLE`, `LAND_PR_CI_RED` or `LAND_PR_CI_PENDING` otherwise. The pre-push gate runs on that push: `40-omp-kit-fresh-gate` judges the exact pushed commit, so a candidate whose own tests fail is refused (`PR_PUSH_REFUSED`), and `30-omp-kit-on-main` accepts only the caller's own `wip/<agent>/<slug>` creation or fast-forward. A red `main` blocks the land, not this push.

| End state | Next move |
|---|---|
| `CLOSED` | Nothing; a closed run is never resumed or retried. |
| `BLOCKED:needs-spec` | Fix the bead's boxes or paths, then `--new-attempt`. |
| `BLOCKED:pr-open` | The station could not push or open the pull request. `PR_PUSH_REFUSED` carries the pre-push gate's reason: `WIP_BASE_NOT_ANCESTOR` when a new `wip/` branch does not contain the remote's current `main` (`scripts/pre-push-gate.sh`; fetch `main` and rebuild the candidate on it), a fresh-gate failure of the exact pushed commit, or a `wip/` ref that is not the seat's own `<agent>/<slug>` creation or fast-forward. `PR_HOOKS_UNAVAILABLE` means no pre-push gate is installed. A rebuilt candidate is a new commit and needs a fresh non-author review; then `--new-attempt`. By hand, a moved `main` also makes `land --exact-parent` refuse `LAND_EXACT_PARENT_CHANGED`. |
| `DEFERRED:pr-ci-pending`, `BLOCKED:pr-ci-pending` | The pull request's checks did not settle inside the wait: `omp-kit pipeline resume` once they finish. |
| `PARKED:pr-ci-red`, `BLOCKED:pr-ci-unavailable` | The checks failed or could not be read: read them on the pull request, fix the cause in a new candidate, never land around them. |
| `BLOCKED:land-1` | The land itself refused (a kit older than 0.2.208 also ends here when no pull request carries the candidate): read the refusal in the ledger and fix that cause. |
| `BLOCKED:ROLE_TIMEOUT`, `BLOCKED:ROLE_FAILED` | Read the role transcript, then one `--new-attempt` (a longer `--timeout-s` for a long build); a repeat re-routes the model and records why. |
| `BLOCKED:CANDIDATE_ESCAPES_PATHS` | One `--new-attempt`; a second hit means split or re-spec the paths. |
| `BLOCKED:packet-invalid` | Rerun with an absolute `--result-dir`; nothing was built. |
| `DEFERRED:*` (load, reservation, concurrency) | Nothing resumes it yet (the always-on dispatcher is not installed; `omp-kit pipeline serve --once` exists, and SERVEON1 `ompkit-fzkta` installs it as a service): once the cause clears, `omp-kit pipeline resume --bead <id> --result-dir "$PWD/var/pipeline"`. Never start a second run. A held path is released only by its holder. |
| `PARKED:budget-exhausted` | A person decides the budget. Read the parked candidate first: if it is complete, adopt it with `--new-attempt --reuse-candidate --reuse-sha <sha>` and a fresh review; otherwise make the bead smaller or re-route the model. |
| `PARKED:provider-refusal` | Re-route the model; a repeat files a countermeasure bead. |
| `BLOCKED:verify-*` | File the findings as a new bead; never rebuild the candidate. |
| The same class twice | `omp-kit pipeline andon stop --repeat --bead <id> --state <state> --class <class> --countermeasure <bead> --result-dir "$PWD/var/pipeline"`. |

**Bypass.** A hand `omp-kit land`, `ovnfs land`, `br close` or `br update --status` on the normal route is break-glass and the CEO tick counts it. Do each station's work yourself (a non-author review of the exact diff, the land route above, a non-author `omp-kit verify <bead> --export <sha>`), say on the bead why the conveyor could not carry it, and file the gap as an `ompkit` bead the same session with the refusal text (J-2026-12-14-11). The conveyor's map, including what it still lacks, is [docs/factory-floor-map.md](docs/factory-floor-map.md).

**Tracker.** Beads are tracked with `br`, prefix `ompkit`. In the maintainer's checkout `.beads` links to the private repository's tracker, so a fresh public clone has none.

## Honest work

- A process artifact (certificate, ledger, dashboard, matrix, meta-report, speculative check) is product only if running code branches on it; if only humans and status reports read it, it is process and needs the creation gate in `~/.agents/AGENTS.md` rule 9. Code written only to flip that answer is the pathology. Sole exception: a minimal integrity/recovery control (crash-recovery state, provenance snapshot) that prevents a named evidence-loss or corruption mode and is necessary and minimal.
- Truthful null results ("checked X, found no material increment") are successful outcomes. Unsupported claims are worse than silence.
- Metrics predeclare denominator and countermetric. Agreement between agents may raise confidence but is never independent evidence.
- Name these pathologies when they occur (gate self-weakening, proof-class inflation, golden regeneration, tolerance widening, suppression-pragma laundering, refusal farming, follow-up laundering); the names are the deterrent. The full catalog with countermeasures lives in the just-say-no-to-process-porn-and-ceremony skill.

## Cutover and tests

- Clean cutover: when a command or format changes, migrate every caller, test and document in the same change and remove the old path. No compatibility aliases or shims; one canonical implementation per concept. Code made obsolete by an approved cutover is removed in the same change.
- A permanent test catches a plausible user-visible bug (behavior, boundaries, invariants, errors), never wiring, copied constants or source text, and a test you add must fail against the parent commit's code.
- Synthetic-HOME evidence never stands in for real-machine behavior: if a claim is about an operator's machine, verify it on a realistic HOME (the real-HOME journey) and say which you ran.
- Test inventory: `tests/cli/*.test.ts` (CLI contracts, receipts, real OMP matcher G1–G3, selected packs, review and reduction); `tests/cli/installer.test.sh` (the versioned installer against a real archive); `scripts/ladder.sh` (manifest, harness gate and selftests, claim/readiness checkers, and the isolated live suite G4 against `tests/live/scenarios.json` with real OMP and a credential-free scripted model).

## Native first

Prefer what OMP and the platform already ship. Before adding anything, check whether OMP provides it natively (`omp --help`, `omp ttsr`, `omp plugin`/`omp install`, `omp config`); the kit adds only what OMP lacks and teaches the native path otherwise.

## Architecture

The kit is an installable companion for an existing OMP: a tested rule pack, a proof harness anyone can run on their own pack, and guidance for native OMP tooling. It does not install OMP or change profiles by implication; services run only by explicit operator opt-in (`omp-kit service`).

- `src/cli.ts`, `src/commands.ts`: one command registry drives parsing, help, schema, capabilities and completion.
- `src/test-runner.ts`, `scripts/ttsr-harness.ts`: fast G1–G3 through OMP's own TTSR matcher; `src/full-test-runner.ts` adds the isolated live ladder and the operator-file integrity check (`src/operator-snapshot.ts`).
- `src/mutations.ts`, `src/apply*.ts`, `src/repair.ts`, `src/audit.ts`: guarded writes with receipts and undo; `src/state-root.ts` guards the private state root.
- `src/kit-update.ts`, `src/kit-release.ts`, `installer/`, `scripts/package-release.*`: versioned native archives, install and kit-only update.
- `src/diagnostics.ts` and the `*-readiness.ts` modules: read-only doctor findings.
- `rules/`, `cases/cases.tsv`, generated `MANIFEST.tsv`, `tests/live/scenarios.json`: the shipped pack, its fire/near-miss corpus and live scenarios.

## Landing the Plane

A task is done at the stage its acceptance names. Report each stage on its own and never fold one into another:

1. **Accepted.** The change is on `main`, its exact tree has a full-suite PASS (`sh scripts/full-suite-verdict.sh --repo . --commit <sha> --judge-role main`), and someone other than the implementer re-ran its acceptance at that commit and cited the output.
2. **Published.** `scripts/release-local.sh`, invoked by autocut, cut a release containing the commit from a source SHA with successful GitHub CI and a main-role full-suite PASS (see [docs/release-signing.md](docs/release-signing.md)).
3. **Running.** The intended consumer loads and exercises that release. Run the installed CLI or exercise the loaded extension and record its result. A profile link, installer message or source test alone is not proof of running behavior.

Do not close early when acceptance requires rollout, and do not hold a source-only fix for an unrelated rollout either. New research or decision-gate work needs a named user who asked for it. This project is built in public: a change that moves an item's status updates [ROADMAP.md](ROADMAP.md) in the same commit.
