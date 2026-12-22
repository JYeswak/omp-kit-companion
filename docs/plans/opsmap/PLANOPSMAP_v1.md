# OPSMAP1 — One derived operations map: chain links, speeds and breaks

**Revision 7; 2026-12-22.** Mission `opsmap`. Changes over revision 6 (ReviewOpsMapR6 findings): the shipped-breaks fixture copies every file-backed `via` target (including `scripts/release-local.sh:1`) into the output root so manifest validation passes; the same shipped test asserts the exact eleven handoffs and two speed descriptors and rejects a redirected link or changed speed source.

## What it is

TARGET: One checked manifest (`docs/lifecycle.json`, version 2) plus a committed metrics snapshot (`docs/operations-map.metrics.json`) will generate `docs/operations-map.md` through `renderOperationsMapDoc(manifest, metrics)` in `src/lifecycle.ts`: a mermaid flowchart from the manifest links, a Speeds table, a Breaks table and the lifecycle gaps.
TARGET: `scripts/lifecycle-check.ts --operations-map-check` will re-render the document from the two committed inputs and exit 1 on drift; it reads committed files and works in an export with no `.git` and no untracked state.
TARGET: `scripts/lifecycle-check.ts --operations-map-derive` will read the land-tip-event ledger written by `recordLandTipEvent` at `<git-dir>/omp-kit/land-tip-events.jsonl` (src/land.ts:517-545) and the conveyor result directory classified by the same rules as `ledgerEndStates` (src/planning-stations.ts:76-107), write the snapshot and regenerate the document.

## Who uses it

TARGET: A lead deciding the bottleneck and an owner deciding expansion will read one map instead of joining the stale derived files dated Oct 20 (private repo) and the raw ledgers.
TARGET: An operator sees which link is slow or broken and which conveyor end state is unmapped.

## End state

Manifest version 2 shapes (validated by `validateLifecycleManifest` in `src/lifecycle.ts`):

- `version`: 1 or 2; any other value returns `LIFECYCLE_MANIFEST_VERSION:`.
- per-row `links`: array of `{"to":"<phase>","via":["<registry verb or repo path>"]}`; a missing array returns `LIFECYCLE_LINK_MISSING:`, an unknown `to` returns `LIFECYCLE_LINK_UNKNOWN_PHASE:`, a `via` entry that is neither a registry verb nor an existing repo path returns `LIFECYCLE_LINK_VIA_UNRESOLVED:`; `via: []` is a declared gap.
- top-level `speeds`: array of `{"name","source","field","unit"}` with non-empty strings and unique names; missing returns `LIFECYCLE_SPEEDS_MISSING:`, a malformed or duplicate row returns `LIFECYCLE_SPEEDS_INVALID:`.
- top-level `breaks`: array of `{"class":"<conveyor end-state>","phase":"<phase>"}`; missing returns `LIFECYCLE_BREAKS_MISSING:`, an unknown phase returns `LIFECYCLE_BREAKS_UNKNOWN_PHASE:`, a malformed row returns `LIFECYCLE_BREAKS_INVALID:`.
- Version 1 manifests stay accepted with no new requirements, so `tests/cli/loop-close.test.ts:23` and `tests/cli/lifecycle.test.ts:46` fixtures keep passing.

TARGET: `docs/lifecycle.json` will carry the 11 phases with these links: discover->validate via intake; validate->plan via []; plan->build via planning convert; build->verify via land; verify->release via verify; release->launch via scripts/release-local.sh; launch->operate via milestone launch; operate->measure-value via value; measure-value->revenue via []; revenue->learn via []; learn->discover via mine and lessons add. Its `speeds` name `land_tip_elapsed` (source `git-dir:omp-kit/land-tip-events.jsonl`, field `elapsed_ms`, unit `ms`) and `conveyor_end_states` (source `dir:var/pipeline`, field `state`, unit `count`). Its `breaks` map the 2026-12-22 histogram classes by exact class string (no wildcards): BLOCKED:plan-gate, BLOCKED:needs-spec, BLOCKED:admit:preflight and BLOCKED:packet-over-budget to plan; BLOCKED:pr-open, BLOCKED:ROLE_NO_RESULT, BLOCKED:ROLE_TIMEOUT, BLOCKED:SECOND_REVIEW_STALE, BLOCKED:replay-fail, BLOCKED:replay-checkout, PARKED:pr-ci-red, BLOCKED:pr-ci-unavailable, CANCELLED:operator, BLOCKED:land--15, BLOCKED:reviewer-gate, BLOCKED:BUILDER_NOT_DONE, BLOCKED:CANDIDATE_ESCAPES_PATHS, BLOCKED:CANDIDATE_NOT_DESCENDANT and BLOCKED:pr-land-unverified to build; BLOCKED:verify-refused and BLOCKED:boxes-open to verify. CLOSED is the success state, reported separately and not a break; any end_states key not in `breaks` and not CLOSED is listed in the Unmapped table.

TARGET: `renderLifecycleDoc` will add a `## Links` section for version 2 (one line per row: `phase -> to: via entries or gap`) and regenerate `docs/lifecycle.md`; `renderOperationsMapDoc(manifest, metrics)` will emit frontmatter, the generated marker, a `flowchart LR` mermaid block with one node per phase and one edge per link labelled by `via` or `gap`, a Speeds table, a Breaks table with a mapped row per manifest break class and an Unmapped table listing any `end_states` class absent from `breaks`, and a Gaps list. Rendering is byte-identical to an expected literal held in the test (golden string, not a re-render) and contains no ISO date or time token.

Snapshot shape (`docs/operations-map.metrics.json`):

- `version`: 1; `land_tip`: `{source, unknown, event_count, by_event, elapsed_ms:{n, median, p95}}`; `conveyor`: `{source, unknown, sampled_attempts, end_states}`.
- `land_tip` aggregation: `by_event` counts every row of `<git-dir>/omp-kit/land-tip-events.jsonl` (`version:1, at, event, candidate, base, elapsed_ms`); `elapsed_ms` summarizes rows whose `event` is `PUBLISHED`, unit ms, with `median` the lower median `sorted[floor((n-1)/2)]` and `p95` the nearest-rank `sorted[ceil(0.95*n)-1]`, sorted ascending. An even-sized fixture of four durations `[100,300,500,900]` gives lower median 300, not the conventional 400.
- `conveyor` aggregation: the newest 100 terminal attempts (`SAMPLE_LIMIT` 100, src/planning-stations.ts:73-107) over `*.json` files excluding `*.result.json`, version 1 ledger shape, file name matching `<bead>.json` or `<bead>.attempt<N>.json`, `repo` resolving to the census root, duplicates of `(bead, attempt)` reduced to the newest mtime, terminal states CLOSED, BLOCKED:*, PARKED:*, CANCELLED:* counted.
- Each source has its own `unknown` flag: an absent land-tip file sets `land_tip.unknown` true and leaves `conveyor` computed, an absent result directory sets `conveyor.unknown` true and leaves `land_tip` computed, and an absent source prints `UNKNOWN` instead of 0.

```mermaid
flowchart LR
  D[discover] -->|intake| V[validate] -->|gap| P[plan]
  P -->|planning convert| B[build] -->|land| Ve[verify]
  Ve -->|verify| R[release] -->|scripts/release-local.sh| L[launch]
  L -->|milestone launch| O[operate] -->|value| M[measure-value]
  M -->|gap| Rev[revenue] -->|gap| Learn[learn]
  Learn -->|mine, lessons add| D
```

## Constraints

TARGET: The derivation will stay deterministic (sorted output, no timestamps, no network) and an absent source prints `UNKNOWN` rather than 0, Enforcer: `scripts/lifecycle-check.ts --operations-map-derive`, negative test: `OPSMAP1 derive absent source UNKNOWN`.
TARGET: A version 2 manifest with a link, speed or break defect will be refused by its named code, Enforcer: `validateLifecycleManifest` in `src/lifecycle.ts`, negative test: `OPSMAP1 manifest v2 links` and `OPSMAP1 manifest v2 facets`.
TARGET: A version 1 manifest will keep its current validation result and gap list, Enforcer: existing `tests/cli/lifecycle.test.ts` suite, negative test: the version 1 fixture at `tests/cli/loop-close.test.ts:23`.
TARGET: The check mode will read committed files and work in an export with no `.git`, Enforcer: `scripts/lifecycle-check.ts --operations-map-check`, negative test: `OPSMAP1 doc drift`.
TARGET: The CI step check will parse the active steps list in `.github/workflows/ci.yml` and `.github/workflows/ci-long.yml` and require an operations-map step in the same job as the lifecycle manifest step with the complete condition `matrix.suite == 'core' || matrix.suite == 'core-1'`, a trimmed `run` equal to exactly `bun scripts/lifecycle-check.ts --operations-map-check` and no `continue-on-error: true`, rejecting an echo prefix, a chained suffix, a core-only condition that drops `core-1` or a disabled step, and run the registered command against a matching fixture and a drifted fixture, Enforcer: the registered step, negative test: `OPSMAP1 gate ci registration`.

Rehearsal context (ledger_end_states reads `var/pipeline` under the process cwd and keeps ledgers whose `repo` resolves to that cwd, src/planning-stations.ts:95): run the convert dry-run and admission from the canonical companion root with the absolute plan path, for example `cd <companion root> && omp-kit planning convert --plan <checkout>/docs/plans/opsmap/PLANOPSMAP_v1.md --mission opsmap --dry-run --db <fresh dir> --json`. Derivation input and output: `--operations-map-derive --census-root <canonical companion root> [--events <path>] --root <checkout root>` reads the event ledger (recordLandTipEvent output under the census git dir, src/land.ts:517-545) and the ledger directory `<census root>/var/pipeline` (keeping ledgers whose `repo` resolves to the census root), then writes the snapshot and the document under `--root` (paths listed in the derive item); the test byte-compares the census root before and after. `--operations-map-check --root <root>` reads those two committed files. The observed baseline (17 CLOSED, 20 BLOCKED:plan-gate, 15 BLOCKED:needs-spec, 13 CANCELLED:operator out of 100 sampled terminal attempts) is a live measurement of `var/pipeline` on 2026-12-22 and is distinct from the export-mode `--operations-map-check` document check.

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
| Manifest v2 link validation names unknown phase, missing links and unresolved via | The parent validator rejects v2 outright and cannot see link defects | tdd (unit) | G1 `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` | Parent returns LIFECYCLE_MANIFEST_VERSION instead of LIFECYCLE_LINK_UNKNOWN_PHASE |
| Manifest v2 speed and break validation names invalid rows and unknown phases | Facet defects otherwise pass silently | tdd (unit) | G1 `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 facets$'` | Parent returns LIFECYCLE_MANIFEST_VERSION instead of LIFECYCLE_SPEEDS_INVALID / LIFECYCLE_BREAKS_UNKNOWN_PHASE |
| Link chain and map render match independent expected bytes | A clock or unsorted emit would change the golden | testing-golden-artifacts | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 render link chain$'` | Parent renderLifecycleDoc has no `## Links` section |
| Derive classifies ledger and event fixtures with fixed counts and lower median | One state per ledger, dedupe, result-file exclusion and lower median change counts | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` | Parent CLI rejects `--operations-map-derive` with exit 2 |
| Absent source is UNKNOWN and keeps the other source | A missing dir would print 0 or erase event medians | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive absent source UNKNOWN$'` | Parent CLI rejects `--operations-map-derive` with exit 2 |
| Clean-export check reports OPSMAP_DOC_DRIFT on a mutated document | The export has no .git, so a live derivation cannot run there | testing-metamorphic | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 doc drift$'` | Parent CLI rejects `--operations-map-check` with exit 2 |
| CI step is active in the same job and complete condition as the lifecycle check in both workflows with an exact run command and no continue-on-error, and runs on fixtures | A core-only, commented, disabled, echoed or chained step skips main pushes silently | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 gate ci registration$'` | Parent ci.yml has no active operations-map step; a mutation dropping core-1, adding echo or `|| true`, or setting continue-on-error passes without the assertion |
| Shipped manifest breaks map the complete 21-class census, its eleven handoffs and two speed descriptors, and the document renders every mapped class | A regenerated doc with a dropped or misrouted class, redirected link or changed speed source otherwise passes fixture checks | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 shipped breaks map$'` | Parent CLI rejects `--operations-map-derive` with exit 2; mutation deleting or moving a class, redirecting a link or changing a speed source fails the assertion; specimen copies every file-backed via target and uses 23 census ledgers via --census-root |
| Derivation reads a populated census root and writes into an output root seeded with the manifest only | A derivation that reads the checkout's empty ledgers produces a useless snapshot | tdd (unit) | G1 `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive census root split$'` | Parent CLI rejects `--operations-map-derive` with exit 2 |

## Verbs

| Verb | Actor | Status |
|---|---|---|
| `bun scripts/lifecycle-check.ts --check` | gate | exists at `.github/workflows/ci.yml:437` |
| `bun scripts/lifecycle-check.ts --operations-map-check` | gate | proposed |
| `bun scripts/lifecycle-check.ts --operations-map-derive` | builder/operator | proposed |
| `cd <companion root> && omp-kit planning convert --plan <checkout>/docs/plans/opsmap/PLANOPSMAP_v1.md --mission opsmap --admit --tracker-root <tracker root>` | lead | exists |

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
WHAT: TARGET: (a) Extend docs/lifecycle.json to version 2 with per-row links (to, via) and top-level speeds and breaks, accept version 1 and 2 in src/lifecycle.ts validateLifecycleManifest, validate link targets, via verbs or repo paths, speeds rows and breaks rows by name, cover with tests/cli/lifecycle.test.ts.
paths: src/lifecycle.ts docs/lifecycle.json tests/cli/lifecycle.test.ts changelog.d/
plant-parent: src/lifecycle.ts validateLifecycleManifest [a]
WHY: docs/lifecycle.json:1 holds version 1 phases and verbs but no edges, speeds or breaks; src/lifecycle.ts:121 rejects any version other than 1 today.
OUTPUT: lifecycle-manifest-v2
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 manifest v2 links: `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 manifest v2 links at parent: `sh scripts/plant-parent.sh src/lifecycle.ts LIFECYCLE_MODULE -- bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 links$'` -> rc 1
- [ ] [a] [build] control: OPSMAP1 manifest v2 facets: `bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 facets$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 manifest v2 facets at parent: `sh scripts/plant-parent.sh src/lifecycle.ts LIFECYCLE_MODULE -- bun test tests/cli/lifecycle.test.ts -t '^OPSMAP1 manifest v2 facets$'` -> rc 1
NO-CLAIM: Does not render the operations map document or the lifecycle link chain.
```

```text
### map-render — Pure renderer for the operations map: mermaid chain, speeds and breaks
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: manifest
existing: ompkit-0oxx27.2
discovered-from: (none)
WHAT: TARGET: (a) Add OperationMetrics and renderOperationsMapDoc(manifest, metrics) to src/lifecycle.ts, extend renderLifecycleDoc with the version 2 link chain, regenerate docs/lifecycle.md, cover independent expected bytes, no-time-token assertion, mapped and unmapped break rows with tests/cli/operations-map.test.ts.
paths: src/lifecycle.ts docs/lifecycle.md tests/cli/operations-map.test.ts changelog.d/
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
WHAT: TARGET: (a) Add --operations-map-check and --operations-map-derive to scripts/lifecycle-check.ts: check renders docs/operations-map.md from docs/lifecycle.json plus docs/operations-map.metrics.json and exits 1 on OPSMAP_DOC_DRIFT, derive reads the event ledger and the ledger directory under --census-root (src/land.ts:517-545, ledgerEndStates rules exported from src/planning-stations.ts) without writing there, writes the snapshot and the document under --root, cover census split, shipped breaks map and fixtures with tests/cli/operations-map.test.ts.
paths: scripts/lifecycle-check.ts src/planning-stations.ts docs/operations-map.metrics.json docs/operations-map.md tests/cli/operations-map.test.ts changelog.d/
plant-parent: scripts/lifecycle-check.ts main [a]
WHY: The live event ledger is written by recordLandTipEvent under the git dir (src/land.ts:517-545) and the conveyor ledger sits at var/pipeline; an export has neither, so the doc check reads committed files.
OUTPUT: operations-map-metrics
INPUT: map-render/operations-map-renderer
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: OPSMAP1 derive fixture counts: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 derive fixture counts at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive fixture counts$'` -> rc 1
- [ ] [a] [build] control: OPSMAP1 derive absent source UNKNOWN: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive absent source UNKNOWN$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 derive absent source UNKNOWN at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive absent source UNKNOWN$'` -> rc 1
- [ ] [a] [build] control: OPSMAP1 doc drift: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 doc drift$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 doc drift at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 doc drift$'` -> rc 1
- [ ] [a] [build] control: OPSMAP1 derive census root split: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive census root split$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 derive census root split at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 derive census root split$'` -> rc 1
- [ ] [a] [build] control: OPSMAP1 shipped breaks map: `bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 shipped breaks map$'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: OPSMAP1 shipped breaks map at parent: `sh scripts/plant-parent.sh scripts/lifecycle-check.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map.test.ts -t '^OPSMAP1 shipped breaks map$'` -> rc 1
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
WHAT: TARGET: (a) Add an active CI step in the same job as the lifecycle manifest step in .github/workflows/ci.yml and .github/workflows/ci-long.yml with trimmed run equal to bun scripts/lifecycle-check.ts --operations-map-check, condition matrix.suite == 'core' || matrix.suite == 'core-1' and no continue-on-error true, add a test in tests/cli/operations-map.test.ts that the same-job step command, exact condition and continue-on-error state pass in both workflows, reject echo, chained and continue-on-error specimens, and that the command exits 1 with OPSMAP_DOC_DRIFT on a mutated document in a matching fixture.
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

Planning-Review: {"author":"RoseSquirrel-w1","reviewer":"ReviewOpsMapR7","evidence":"REVIEW_r7_muse.md","elapsed_minutes":12,"budget_minutes":30,"open_objections":[],"marginal_value":"Turns a stale multi-file chain description into one checked v2 manifest plus a derived operations map with oracled speeds and breaks, closing the map-cannot-go-stale gap that motivated the mission; definition: independent is the fleet Planning-Review delivery kind token for a non-release review.","delivery":{"kind":"independent"}}
- 2026-12-22: revision 1 was applied live before review by a non-author; revision 2 repaired the eleven ReviewOpsMapPlan objections; revision 3 repaired the five ReviewOpsMapR2 objections; revision 4 repaired the four ReviewOpsMapR3 objections; revision 5 repaired the three ReviewOpsMapR4 findings; revision 6 repaired the four ReviewOpsMapR5 findings; revision 7 repairs the two ReviewOpsMapR6 findings and amends the four existing beads in place with no duplicate epic.
