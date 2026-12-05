---
status: current
---

# AGENTS.md — omp-kit

TypeScript (Bun) CLI that ships agent rules, skills, hooks and gates for OMP. Instructions for coding agents (and humans) working in this repository; `~/.agents/AGENTS.md` adds to this file.

**Mission:** read ROADMAP.md "Mission" before planning. Every open bead serves one pillar (`pillar:*` label).

## Working here

- Run one test file: `bun test ./tests/cli/<file>.test.ts`. Do not run the whole suite; the commit gate runs the affected tests (`sh scripts/commit-preflight.sh --files <paths> --tests affected`).
- `main` is the integration branch; `origin/main` is the published source of truth. Each worker creates an isolated checkout from the canonical repo with `ovnfs new --name <name> --rev origin/main`, edits there, and commits only its own changes inside that checkout (2026-11-27, AGENTS.md rule 5; audit F01). Preserve peers' uncommitted work; never adopt their hunks or use a private index on shared main as a substitute for an owned checkout.
- The lead integrates with `omp-kit land --checkout <name> --bead <id> --review auto --message "<msg> [test]" --apply --yes`. Under `~/.agents/AGENTS.md` rule 5 the change's author runs `omp-kit land` after a non-author reviews the exact diff ([docs/land.md](docs/land.md)). Publish only that way. If origin moves, recover with `omp-kit converge --repo <canonical-checkout> --json` per docs/land.md and stop on owner conflicts.
- Commit subjects end with `[test]`, `[selftest]`, `[live]` or `[pending]` and name an existing bead id. Each user-visible change adds `changelog.d/<id-without-prefix>.md`.
- Hooks refuse a commit that breaks a rule. Fix what they name; never bypass a hook.
- The [release controller's version-metadata commit](docs/release-procedure.md#7-release-route-and-version-order) is the sole documented exception to worker isolation. External contributors without integration access use a fork and a pull request ([CONTRIBUTING.md](CONTRIBUTING.md)).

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
