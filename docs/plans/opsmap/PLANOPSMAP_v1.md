# OPSMAP1 — One derived operations map: chain links, speeds and breaks

**Revision 1; 2026-12-22.** Mission `opsmap`.

## What it is

TARGET: A checked manifest (`docs/lifecycle.json` v2) and one pure renderer (`src/operations-map.ts`) will produce `docs/operations-map.md`: a mermaid flowchart of the chain from an idea to a learned product, a Speeds table from the land-tip events and conveyor ledgers, a Breaks table of conveyor end-states mapped onto their phase, and the lifecycle gaps.
TARGET: `scripts/operations-map.ts --check` will re-derive and exit 1 when the document differs, so the map cannot go stale.

## Who uses it

TARGET: A lead deciding the bottleneck and an owner deciding expansion will use one map instead of joining the older maps (`docs/factory-floor-map.md:1`, dated Dec) and the raw ledgers. An operator sees which link is slow or broken.

## End state

TARGET: `docs/lifecycle.json` will carry per phase its outgoing `links` (next phase plus the verb) and top-level `speeds` (named source paths and fields) and `breaks` (end-state class to phase).
TARGET: `docs/operations-map.md` will be generated from the manifest plus `docs/operations-map.metrics.json`, derived from `var/pipeline/*.json` ledgers and the file `~/.local/state/omp-kit/land-tip-events.jsonl` (absent source prints `UNKNOWN`).
TARGET: A drift check will fail when either input changes without a re-derive.

```mermaid
flowchart LR
  D[discover] -->|intake| V[validate] -->|planning score| P[plan] -->|planning convert| B[build]
  B -->|land| Ve[verify] -->|verify| R[release] -->|release-local| L[launch]
  L -->|milestone launch| O[operate] -->|service status| M[measure-value] -->|value| Rev[revenue]
  Rev --> Learn[learn] -->|mine, lessons add| D
```

## Constraints

TARGET: The derivation will be deterministic (sorted keys, no timestamps, no network) and an absent live source prints `UNKNOWN` rather than 0, enforced by scripts/operations-map.ts --check, negative test: P-OPSMAP-DERIVE-ABSENT.
TARGET: The derivation will read the state directory from the named path and emit `UNKNOWN` when absent, enforced by tests/cli/operations-map-derive.test.ts, negative test: P-OPSMAP-DERIVE-ABSENT.
TARGET: The contract of `scripts/lifecycle-check.ts` (`--check`, `--gap PHASE:FACET`) will stay as it is, enforced by tests/cli/lifecycle.test.ts, negative test: the lifecycle suite itself.

## Gaps classified (measured 2026-12-22 from `docs/lifecycle.json:1`)

| Phase | Open facets |
|---|---|
| validate | verbs, doc, test, metric |
| release | verbs, metric |
| launch | metric |
| operate | metric |
| revenue | verbs, doc, test, metric |
| learn | metric |

## Tests

| What | Why | How | Gate | Kill evidence |
|---|---|---|---|---|
| Manifest accepts links/speeds/breaks and rejects a row missing them | A manifest with no links renders an edgeless diagram | tdd (unit) | G1 `bun test tests/cli/lifecycle.test.ts` | Planted parent copy without v2 validation passes the v2 document |
| Renderer output is byte-identical on re-run | A timestamp or unsorted map drifts every run | testing-golden-artifacts | G1 | Planted parent renderer emits a timestamp |
| `--check` fails when a metrics source changes | A map that ignores a changed ledger is stale by construction | testing-metamorphic | G1 | Mutated fixture ledger with a new end-state fails check |
| Derivation emits `UNKNOWN` when a source is absent | A missing state dir would otherwise print a fake 0 | tdd (unit) | G1 | Parent derivation prints 0 for an absent source |

## Verbs

| Verb | Actor | Status |
|---|---|---|
| `bun scripts/operations-map.ts derive` | builder/operator | proposed |
| `bun scripts/operations-map.ts --check` | gate | proposed |
| `bun scripts/lifecycle-check.ts --check` | gate | exists (`scripts/lifecycle-check.ts:1`) |
| `bun test tests/cli/lifecycle.test.ts` | builder | exists (`tests/cli/lifecycle.test.ts:187`) |

## Converter-ready items

```text
### manifest — Extend the lifecycle manifest with links, speeds and breaks facets
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extend docs/lifecycle.json (v2) with per-row `links` (ordered next phase names plus the handoff verb) and top-level `speeds` (named source paths and fields) and `breaks` (conveyor end-state class to phase); validate both in validateLifecycleManifest; render the link chain in renderLifecycleDoc.
paths: src/lifecycle.ts, docs/lifecycle.json, docs/lifecycle.md, tests/cli/lifecycle.test.ts
plant-parent: src/lifecycle.ts validateLifecycleManifest [a]
WHY: docs/lifecycle.json:1 names phases and verbs but no edges between them and no speeds or breaks, so a derived map cannot be built from it.
OUTPUT: lifecycle-manifest-v2
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: Lifecycle manifest v2 specimen: `bun test tests/cli/lifecycle.test.ts` -> rc 0
- [ ] [a] [build] planted: Planted negative: parent copy without links validation: `sh scripts/plant-parent.sh src/lifecycle.ts LIFECYCLE_MODULE -- bun test tests/cli/lifecycle.test.ts -t 'OPSMAP1 manifest links'` -> rc 1
NO-CLAIM: Does not generate the operations map document.
```

```text
### map-render — Pure renderer for the operations map with mermaid chain, speeds and breaks
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: manifest
existing: (new)
discovered-from: (none)
WHAT: (a) Add renderOperationsMapDoc(manifest, metrics) to the new renderer module: frontmatter, generated marker, mermaid flowchart LR from the manifest links, Speeds table, Breaks table, Gaps table; cover with tests/cli/operations-map.test.ts and generate docs/operations-map.md.
paths: src/operations-map.ts, tests/cli/operations-map.test.ts, docs/operations-map.md
plant-parent: src/operations-map.ts renderOperationsMapDoc [a]
WHY: The chain is described in five stale prose files (docs/plan/lifecycle-map-2026-11-12.md:1) and no generated diagram exists.
OUTPUT: operations-map-doc
INPUT: manifest/lifecycle-manifest-v2
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: Operations map render specimen: `bun test tests/cli/operations-map.test.ts` -> rc 0
- [ ] [a] [build] planted: Planted negative: parent renderer omits links: `sh scripts/plant-parent.sh src/operations-map.ts OPSMAP_MODULE -- bun test tests/cli/operations-map.test.ts -t 'OPSMAP1 render links'` -> rc 1
NO-CLAIM: Does not derive metrics from live ledgers.
```

```text
### derive — Derive live speeds and breaks from land-tip events and conveyor ledgers
type: task
priority: 1
labels: mission:opsmap, opsmap
depends-on: map-render
existing: (new)
discovered-from: (none)
WHAT: TARGET: (a) Add scripts/operations-map.ts derive: end-state counts per class from var/pipeline/*.json ledgers, duration summaries from the land-tip-events file, output docs/operations-map.metrics.json; --check re-derives and exits 1 on drift; cover with tests/cli/operations-map-derive.test.ts.
paths: scripts/operations-map.ts, docs/operations-map.metrics.json, tests/cli/operations-map-derive.test.ts
plant-parent: scripts/operations-map.ts deriveMetrics [a]
WHY: Speeds and breaks change every day, so a hand-written table goes stale the next morning (387 ledger files in var/pipeline, measured 2026-12-22).
OUTPUT: operations-map-metrics
INPUT: map-render/operations-map-doc
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: Operations map derive specimen: `bun test tests/cli/operations-map-derive.test.ts` -> rc 0
- [ ] [a] [build] planted: Planted negative: parent derive reads cwd-relative and prints 0 when absent: `sh scripts/plant-parent.sh scripts/operations-map.ts OPSMAP_SCRIPT -- bun test tests/cli/operations-map-derive.test.ts -t 'OPSMAP1 absent source UNKNOWN'` -> rc 1
NO-CLAIM: Does not wire the gate.
```

```text
### gate — Wire the operations-map drift check into the repository gate
type: task
priority: 2
labels: mission:opsmap, opsmap
depends-on: derive
existing: (new)
discovered-from: (none)
WHAT: TARGET: (a) Add the operations-map --check step to scripts/fresh-gate.sh beside the lifecycle-check step and a test for a mutated metrics file in tests/cli/operations-map-derive.test.ts.
paths: scripts/fresh-gate.sh, tests/cli/operations-map-derive.test.ts
plant-parent: scripts/fresh-gate.sh main [a]
WHY: A generator outside a gate drifts silently; scripts/fresh-gate.sh:1 runs the current lifecycle check.
OUTPUT: operations-map-gate
INPUT: derive/operations-map-metrics
ORACLE: ORACLES_OPSMAP_v1.md
ACCEPTANCE:
- [ ] [a] [build] control: Operations map gate specimen: `bun test tests/cli/operations-map-derive.test.ts -t 'OPSMAP1 gate step'` -> rc 0
- [ ] [a] [build] planted: Planted negative: parent fresh-gate lacks operations-map check: `sh scripts/plant-parent.sh scripts/fresh-gate.sh OPSMAP_GATE -- bun test tests/cli/operations-map-derive.test.ts -t 'OPSMAP1 gate step'` -> rc 1
NO-CLAIM: Does not touch release qualification.
```

## Plan-miss ledger

- 2026-12-22: the map did not exist; `docs/plan/graph/SUMMARY.md:1` is dated Oct 20 and `docs/plan/as-built/SCHEMA.md:1` dated Oct 19; `docs/lifecycle.json:1` had no edges. This plan is the repair for that miss.
