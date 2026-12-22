# OPSMAP1 — One derived operations map: chain links, speeds and breaks

**Revision 2; 2026-12-22.** Mission `opsmap`. Revision 2 answers the ReviewOpsMapPlan objections: parent-bound witnesses on existing seams, the real land-tip-events and conveyor ledger sources, an export-mode doc check separated from live derivation, the station pre-mortem, CI registration at the real step, the manifest v2 contract with fixtures, ledger-shape fixtures, paired selectors and skills coverage.

## What it is

TARGET: One checked manifest (`docs/lifecycle.json`, version 2) plus a committed metrics snapshot (`docs/operations-map.metrics.json`) will generate `docs/operations-map.md` through `renderOperationsMapDoc(manifest, metrics)` in `src/lifecycle.ts`: a mermaid flowchart from the manifest links, a Speeds table, a Breaks table and the lifecycle gaps.
TARGET: `scripts/lifecycle-check.ts --operations-map-check` will re-render the document from the two committed inputs and exit 1 on drift; it reads committed files and works in an export with no `.git` and no untracked state.
TARGET: `scripts/lifecycle-check.ts --operations-map-derive` will read the land-tip-event ledger written by `recordLandTipEvent` at `<git-dir>/omp-kit/land-tip-events.jsonl` (src/land.ts:517-545) and the conveyor result directory classified by the same rules as `ledgerEndStates` (src/planning-stations.ts:76-107), write the snapshot and regenerate the document.

## Who uses it

TARGET: A lead deciding the bottleneck and an owner deciding expansion will read one map instead of joining the stale derived files dated Oct 20 (private repo) and the raw ledgers.
TARGET: An operator sees which link is slow or broken and which conveyor end state is unmapped.

## End state

TARGET: `docs/lifecycle.json` will carry version 2: per-row `links` (`to` a manifest phase, `via` an array of registry verbs or repo paths, `[]` marking an open gap) and top-level `speeds` and `breaks`; version 1 manifests stay accepted unchanged.
TARGET: `docs/operations-map.md` will be generated from `docs/lifecycle.json` and `docs/operations-map.metrics.json`; the snapshot holds `land_tip` and `conveyor`, each with its own `unknown` flag so an absent source does not erase the other source.
TARGET: `docs/operations-map.md` will be checked in CI beside the lifecycle manifest step at `.github/workflows/ci.yml:437` and `.github/workflows/ci-long.yml:458`.

```mermaid
flowchart LR
  D[discover] -->|intake| V[validate] -->|gap| P[plan]
  P -->|planning convert| B[build] -->|land| Ve[verify]
  Ve -->|verify| R[release] -->|scripts/release-local.sh| L[launch]
  L -->|milestone launch| O[operate] -->|service status| M[measure-value]
  M -->|gap| Rev[revenue] -->|gap| Learn[learn]
  Learn -->|mine, lessons add| D
```

## Constraints

TARGET: The derivation will stay deterministic (sorted output, no timestamps, no network) and an absent source prints `UNKNOWN` rather than 0, Enforcer: `scripts/lifecycle-check.ts --operations-map-derive`, negative test: `OPSMAP1 derive absent source UNKNOWN`.
TARGET: A version 2 manifest with a link or break naming an unknown phase will be refused by name, Enforcer: `validateLifecycleManifest` in `src/lifecycle.ts`, negative test: `OPSMAP1 manifest v2 links`.
TARGET: A version 1 manifest will keep its current validation result and gap list, Enforcer: existing `tests/cli/lifecycle.test.ts` suite, negative test: the version 1 fixture at `tests/cli/loop-close.test.ts:23`.
TARGET: The check mode will read only committed files so a clean export passes and a mutated document fails with `OPSMAP_DOC_DRIFT`, Enforcer: `scripts/lifecycle-check.ts --operations-map-check`, negative test: `OPSMAP1 check doc drift`.

## Gaps classified (measured 2026-12-22 from `docs/lifecycle.json:1`)

| Phase | Open facets |
|---|---|
| validate | verbs, doc, test, metric |
| release | verbs, metric |
| launch | metric |
| operate | metric |
| revenue | verbs, doc, test, metric |
| learn | metric |

Chain handoff gaps represented as `via: []`: validate to plan, measure-value to revenue, revenue to learn.

## Tests

| What | Why | How | Gate | Kill evidence |
|---|---|---|---|---|
| Manifest v2 accepts links/speeds/breaks and names an unknown phase | The parent validator rejects v2 outright and cannot see link defects | tdd (unit) | G1 `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` | Parent copy returns LIFECYCLE_MANIFEST_VERSION, the assertion names LIFECYCLE_LINK_UNKNOWN_PHASE |
| Renderer chain and map sections are deterministic | A timestamp or unsorted emit drifts every run | testing-golden-artifacts | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 render link chain$'` | Parent `renderLifecycleDoc` ignores links |
| Derive classifies ledger and event fixtures with fixed counts and medians | One state per ledger, dedupe and result-file exclusion change counts | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` | Parent CLI rejects `--operations-map-derive` with exit 2 |
| Absent source is UNKNOWN and keeps the other source | Missing dir would print 0 or erase event medians | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive absent source UNKNOWN$'` | Parent CLI rejects the flag with exit 2 |
| Clean-export check reports OPSMAP_DOC_DRIFT on a mutated document | The export has no .git, so a live derivation cannot run there | testing-metamorphic | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 check doc drift$'` | Parent CLI rejects `--operations-map-check` with exit 2 |
| CI step is registered beside the lifecycle check | A check outside CI drifts silently | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 gate ci registration$'` | Parent ci.yml lacks the step |

## Verbs

| Verb | Actor | Status |
|---|---|---|
| `bun scripts/lifecycle-check.ts --check` | gate | exists at `.github/workflows/ci.yml:437` |
| `bun scripts/lifecycle-check.ts --operations-map-check` | gate | proposed |
| `bun scripts/lifecycle-check.ts --operations-map-derive` | builder/operator | proposed |
| `omp-kit planning convert --plan docs/plans/opsmap/PLANOPSMAP_v1.md --mission opsmap --admit --tracker-root /Users/josh/Developer/omp-kit` | lead | exists |

## Station pre-mortem

Delivery route: hosted
Expected close rate: 17.00% -> 40.00%

| Work item | Station | Proof |
|---|---|---|
| manifest | build | control and planted boxes in tests/cli/lifecycle.test.ts |
| manifest | review | other-lab reviewer on exact candidate SHA |
| manifest | push/PR | sanctioned wip branch push with PR |
| manifest | CI | hosted fast-tests and lint on the PR head |
| manifest | land | omp-kit land --exact-parent with Bead trailer |
| manifest | verify | non-author omp-kit verify at landed SHA |
| manifest | close | verifier close after PASS replay |
| map-render | build | control and planted boxes in tests/cli/operations-map.test.ts |
| map-render | review | other-lab reviewer on exact candidate SHA |
| map-render | push/PR | sanctioned wip branch push with PR |
| map-render | CI | hosted fast-tests and lint on the PR head |
| map-render | land | omp-kit land --exact-parent with Bead trailer |
| map-render | verify | non-author omp-kit verify at landed SHA |
| map-render | close | verifier close after PASS replay |
| derive | build | control and planted boxes in tests/cli/operations-map.test.ts |
| derive | review | other-lab reviewer on exact candidate SHA |
| derive | push/PR | sanctioned wip branch push with PR |
| derive | CI | hosted fast-tests and lint on the PR head |
| derive | land | omp-kit land --exact-parent with Bead trailer |
| derive | verify | non-author omp-kit verify at landed SHA |
| derive | close | verifier close after PASS replay |
| gate | build | control and planted boxes in tests/cli/operations-map.test.ts |
| gate | review | other-lab reviewer on exact candidate SHA |
| gate | push/PR | sanctioned wip branch push with PR |
| gate | CI | hosted fast-tests and lint on the PR head |
| gate | land | omp-kit land --exact-parent with Bead trailer |
| gate | verify | non-author omp-kit verify at landed SHA |
| gate | close | verifier close after PASS replay |

| Station | Failure class | Evidence | Mitigation | Residual | Indicator | Owner | Revisit |
|---|---|---|---|---|---|---|---|
| build | BLOCKED:plan-gate | 20 of 100 sampled attempts in var/pipeline (2026-12-22) | — | plan-gate refusals before build admission | plan-gate count in the conveyor histogram | PeachLeopard | 2027-01-15 |
| build | BLOCKED:needs-spec | 15 of 100 sampled attempts in var/pipeline (2026-12-22) | — | spec defects refused at admission | needs-spec count in the conveyor histogram | TealPuma | 2027-01-15 |
| build | CANCELLED:operator | 13 of 100 sampled attempts in var/pipeline (2026-12-22) | — | operator cancellation of runs | cancelled operator count in the conveyor histogram | PeachLeopard | 2027-01-15 |

## Converter-ready items

```text
### manifest — Extend the lifecycle manifest with links, speeds and breaks facets
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: (none)
existing: ompkit-0oxx27.1
discovered-from: (none)
WHAT: TARGET: (a) Extend docs/lifecycle.json to version 2 with per-row `links` (to, via) and top-level `speeds` and `breaks`, accept version 1 and 2 in src/lifecycle.ts validateLifecycleManifest, validate link targets, via verbs or repo paths, speeds and breaks by name, render the link chain in renderLifecycleDoc and regenerate docs/lifecycle.md, cover with tests/cli/lifecycle.test.ts.
paths: src/lifecycle.ts docs/lifecycle.json docs/lifecycle.md tests/cli/lifecycle.test.ts changelog.d/
plant-parent: src/lifecycle.ts validateLifecycleManifest [a]
WHY: docs/lifecycle.json:1 holds version 1 phases and verbs but no edges, speeds or breaks; src/lifecycle.ts:121 rejects any version other than 1 today.
OUTPUT: lifecycle-manifest-v2
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 manifest v2 links: `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 manifest v2 links at parent: `sh scripts/plant-parent.sh src/lifecycle.ts LIFECYCLE_MODULE -- bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` -> rc 1
NO-CLAIM: Does not generate the operations map document.
```

```text
### map-render — Pure renderer for the operations map: mermaid chain, speeds and breaks
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: manifest
existing: ompkit-0oxx27.2
discovered-from: (none)
WHAT: TARGET: (a) Add OperationMetrics and renderOperationsMapDoc(manifest, metrics) to src/lifecycle.ts: frontmatter, generated marker, mermaid flowchart from manifest links, Speeds table, Breaks table with unmapped classes, gaps, keep renderLifecycleDoc link-chain output, cover determinism and sections with tests/cli/operations-map.test.ts.
paths: src/lifecycle.ts tests/cli/operations-map.test.ts changelog.d/
plant-parent: src/lifecycle.ts renderLifecycleDoc [a]
WHY: The chain sits in five stale prose files (docs/factory-floor-map.md:1 and private-repo plans) with no generated diagram; the renderer interface must exist before derive can call it.
OUTPUT: operations-map-renderer
INPUT: manifest/lifecycle-manifest-v2
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 render link chain: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 render link chain$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 render link chain at parent: `sh scripts/plant-parent.sh src/lifecycle.ts LIFECYCLE_MODULE -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 render link chain$'` -> rc 1
NO-CLAIM: Does not derive metrics or write the generated map document.
```

```text
### derive — Derive live speeds and breaks and own the generated operations map
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: map-render
existing: ompkit-0oxx27.3
discovered-from: (none)
WHAT: TARGET: (a) Add --operations-map-check and --operations-map-derive to scripts/lifecycle-check.ts: check renders docs/operations-map.md from docs/lifecycle.json plus docs/operations-map.metrics.json and exits 1 on OPSMAP_DOC_DRIFT, derive reads the git-dir event ledger (src/land.ts:517-545) and the result directory with the ledgerEndStates rules (export from src/planning-stations.ts), writes the snapshot and the document, cover with tests/cli/operations-map.test.ts.
paths: scripts/lifecycle-check.ts src/planning-stations.ts docs/operations-map.metrics.json docs/operations-map.md tests/cli/operations-map.test.ts changelog.d/
plant-parent: scripts/lifecycle-check.ts main [a]
WHY: The live event ledger is written by recordLandTipEvent under the git dir (src/land.ts:517-545) and the conveyor ledger sits at var/pipeline; an export has neither, so the doc check reads committed files.
OUTPUT: operations-map-metrics
INPUT: map-render/operations-map-renderer
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 derive fixture counts: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 derive fixture counts at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` -> rc 1
NO-CLAIM: Does not register a CI step.
```

```text
### gate — Register the operations-map check in the hosted CI gate
type: task
priority: 2
labels: mission:opsmap, opsmap
depends-on: derive
existing: ompkit-0oxx27.4
discovered-from: (none)
WHAT: TARGET: (a) Add a CI step beside the lifecycle manifest step in .github/workflows/ci.yml and .github/workflows/ci-long.yml running bun scripts/lifecycle-check.ts --operations-map-check, add a test in tests/cli/operations-map.test.ts that the step is registered and that the check exits 1 with OPSMAP_DOC_DRIFT on a mutated document in a clean fixture.
paths: .github/workflows/ci.yml .github/workflows/ci-long.yml tests/cli/operations-map.test.ts changelog.d/
plant-parent: .github/workflows/ci.yml lifecycle [a]
WHY: The lifecycle manifest check is registered at .github/workflows/ci.yml:437 and .github/workflows/ci-long.yml:458; a generator outside CI drifts silently.
OUTPUT: operations-map-gate
INPUT: derive/operations-map-metrics
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 gate ci registration: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 gate ci registration$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 gate ci registration at parent: `sh scripts/plant-parent.sh .github/workflows/ci.yml OPSMAP_CI -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 gate ci registration$'` -> rc 1
NO-CLAIM: Does not touch release qualification.
```

## Plan-miss ledger

- 2026-12-22: the map did not exist; `docs/lifecycle.json:1` had no edges; this plan is the repair for that miss.
- 2026-12-22: revision 1 was applied live before review by a non-author; revision 2 repairs the eleven ReviewOpsMapPlan objections and amends the four existing beads in place with no duplicate epic.
