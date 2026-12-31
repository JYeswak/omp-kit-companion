### Added

- Added the Lean 4 OVNFS lifecycle custody model (`docs/plans/ovnfsleak/lean`), its pinned JSON vector schema and a 10,000-trace Lean/TypeScript differential test. The model proves the eight named lifecycle invariants; the test checks zero `sorry`/`admit`, named-theorem axiom dependencies, boundary fuzz seeds 11/29/47/83, four ordered crash boundaries with real fsync/atomic rename manifests, and the nine named T9 lifecycle defects with a surviving non-equivalent mutant refusal. (`ompkit-4ssfue.7`)
- Added the hosted `lifecycle-model` CI job for the Lean build and lifecycle-model test. (`ompkit-4ssfue.7`)
