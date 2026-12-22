# OPSMAP1 revision 7 review

Reviewer: Muse/Glimmer (other lab), independent of author seat RoseSquirrel-w1 (DeepSeek). Commit reviewed: `b5b5a88bbaaf5b12ce9b35f9cf351effc4c51795` (verified `git rev-parse HEAD`). Files read: `docs/plans/opsmap/PLANOPSMAP_v1.md` (233 lines), `docs/plans/opsmap/ORACLES_OPSMAP_v1.md` (179 lines), `docs/plans/opsmap/skills.json`.

## What was checked

- Manifest v2 spec vs source: `src/lifecycle.ts:121-122` rejects any version other than 1, so the v2 validator codes (`LIFECYCLE_LINK_*`, `LIFECYCLE_SPEEDS_*`, `LIFECYCLE_BREAKS_*`) are genuinely new work; v1-preservation fixtures are named (`tests/cli/loop-close.test.ts:23`, `tests/cli/lifecycle.test.ts:46`).
- Land-tip ledger: `src/land.ts:536` `recordLandTipEvent`, append at `:545` to `<git-dir>/omp-kit/land-tip-events.jsonl` with `{version:1, at, ...event}`; plan's `src/land.ts:517-545` range covers it.
- Conveyor classification: `src/planning-stations.ts:12` `SAMPLE_LIMIT = 100`; `ledgerEndStates` at `:72-107` excludes `*.result.json`, sorts by mtime descending, dedupes `(bead, attempt)` first-wins, requires `repo` resolve to cwd, counts only CLOSED / BLOCKED:* / PARKED:* / CANCELLED:*, throws on unknown states — matching the oracle's fixture expectations (lower median `sorted[floor((n-1)/2)]`, nearest-rank p95, PUBLISHED-only durations, `[100,300,500,900]` → median 300, p95 900).
- Ledger shape: `src/bead-pipeline.ts:176-202` `PipelineLedger` with `v`, `bead`, `repo`, `attempt`, `state` as cited.
- CI registration: `.github/workflows/ci.yml:437` and `.github/workflows/ci-long.yml:458` both hold the lifecycle-check step with condition `matrix.suite == 'core' || matrix.suite == 'core-1'` and `run: bun scripts/lifecycle-check.ts --check`; the plan's exact-command, same-job, no-`continue-on-error`, echo/chaining negative specimens are all discriminating.
- Breaks census arithmetic: plan and oracle both enumerate 4 plan + 15 build + 2 verify = 21 concrete classes, CLOSED reported separately, `BLOCKED:mystery` in Unmapped, no wildcards; the 11 handoffs and 2 speed descriptors agree between plan, oracle, and the mermaid diagram (`flowchart LR`, gaps on validate→plan, measure-value→revenue, revenue→learn).
- Converter items: four beads, linear `depends-on` chain (none → manifest → map-render → derive → gate), acyclic; every item has a `plant-parent` witness naming a file present at the pinned parent (`src/lifecycle.ts`, `scripts/lifecycle-check.ts`, `.github/workflows/ci.yml`); paired control (`1 pass`) and planted (`rc 1`) selectors use identical `-t '^OPSMAP1 …$'` selectors.
- skills.json: `plan_sha256` matches the recomputed SHA-256 of `PLANOPSMAP_v1.md` (`494b8fb0…`); coverage entries use `covered_by` or a section-specific reason.
- No machine-specific absolute path is left unparameterised in the acceptance boxes: derive/check use `--root` / `--census-root` and `<fixture>` / `<source>` / `<output>` placeholders; the rehearsal uses the canonical-root phrasing.

## Verdict

APPROVE. The plan is implementable and testable exactly as written; no material contradiction between plan text, mermaid, manifest spec, oracle, or cited sources was found, and the rev-6 fixes (shipped-breaks fixture copying every file-backed `via` target including `scripts/release-local.sh`, eleven-handoff / two-speed assertions) are present in both plan and oracle.

## Marginal value

The plan turns an ad-hoc, stale multi-file chain description into one checked manifest (v2 links/speeds/breaks) plus a deterministic, export-safe derived document whose speeds (lower-median / nearest-rank p95 over PUBLISHED land-tip events) and breaks (21-class conveyor census) are independently oracled with planted parent failures — closing the "map cannot go stale" gap that motivated the mission.
