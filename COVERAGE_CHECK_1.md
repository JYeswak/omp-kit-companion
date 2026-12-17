# Coverage check 1 — PLAN_VISUALS.md §7 verbs and §8 steps against the bead graph

Mission: `visuals`. Tracker: `omp-kit-companion` (`.beads`), epic `ompkit-llvhy`.
Check ran 2026-12-17 after `beads(visuals): convert` created `ompkit-llvhy.1` … `ompkit-llvhy.15`.

## §8 steps → beads

| step | bead | depends on |
|---|---|---|
| 0 image-text attestation, or a formal deferral | `ompkit-llvhy.1` | — |
| 1 extractor schema v2 + visual-root coverage + provenance | `ompkit-llvhy.2` | — |
| 2 class taxonomy, reference inventory, **reference store verbs** | `ompkit-llvhy.3` | .2 |
| 3 gap matrix + archetype→class incidence | `ompkit-llvhy.4` | .3 |
| 4 spec v2 item contract, v1 admission, lifecycle verbs | `ompkit-llvhy.5` | .4 |
| 5 renderer and gate changes R34–R42, R44–R47, then verify verbs | `ompkit-llvhy.6` | .5 |
| 6 build hero_flow, figure_flow, four diagrams, two plates | `ompkit-llvhy.7` | .6 |
| 7 `site new` declarations and absent-visual fallbacks | `ompkit-llvhy.8` | .2, .7 |
| 8 `site score` against the pinned reference set | `ompkit-llvhy.9` | .2, .6 |
| 9 review receipts bound to harness identity | `ompkit-llvhy.10` | .6 |
| 10 migrate v1 content, rebuild BTP through the library | `ompkit-llvhy.11` | .7, .8, .9, .10 |
| 11 one integrator cold start + metrics emitters | `ompkit-llvhy.12` | .11 |
| 12 ten cold-start sites by ten agents | `ompkit-llvhy.13` | .12 |
| 13 day-2 ladder (doctor, diff) | `ompkit-llvhy.14` | .13 |
| 14 gated image-card admission | `ompkit-llvhy.15` | .1, .7 |

`br dep cycles` → "No dependency cycles detected."

## §7 verbs → the bead that ships them

| verb | bead |
|---|---|
| `site catalog [--json] [--class] [--status]` | shipped (`ompkit-llvhy` scope); `.5` extends it for v2 items |
| `site visual show/verify/render` | `.5` (show resolves v2 items), `.6` (verify, render per item) |
| `site visual add/update/deprecate/retire` | `.5` |
| `site spec show` / `site spec validate` | `.5` |
| `site extract` | `.2` (shipped as a script; `.2` gives it provenance, visual-root coverage and the pinned viewport set) |
| `site reference list/show/refresh/prune` | `.3` |
| `site reference register` | `.9` (the pinned set is registered when the scorer consumes it) |
| `site new` | shipped; `.8` adds declarations and fallbacks |
| `site migrate` | `.11` |
| `site render` / `site check --content --browser` | `.6` (digests, walk, R34–R47) |
| `site score --reference-set` | shipped as `site score`; `.9` adds the pinned-set gate |
| `site review record` / `site review show` | `.10` |
| `site report` | `.12` |
| `site selftest [--item]` | `.6` |
| `site doctor [--fix]` / `site diff` | `.14` |

## Gaps this check found, and what closes them

1. **`site reference register` is named by §8 step 8 and by §5's score bullet, but no bead lists it as its deliverable.** Assigned: `.9` (the scorer's pinned set) rather than a new bead — registering a set is the scorer's admission step, not a separate lifecycle.
2. **`site anchor`/jump verbs are deliberately absent**: the plan's `visual_count_band` and `focal` live in content, not in a URL, so no verb is missing.
3. **No bead owns `--unpinned`.** Assigned to `.9` with the pinned set; a flag is not its own bead.

## What was NOT checked here

The beads' acceptance commands were written from the plan, not executed; `omp-kit verify` replays them at close. The gap matrix (§8 step 3) may still revise the catalogue counts, so `.4`'s output can add items to `.5`/`.7`.
