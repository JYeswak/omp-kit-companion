### Fixed

- **`scripts/test-tiers.json` now covers every tracked test file.** The tier table includes all 995 tracked suite files; missing heavy tests are classified from the recorded release timings, and newly tracked files without a timing keep the conservative tier0 assignment. `tests/cli/test-tiers.test.ts` checks the table against the tracked suite from `git ls-files`, and an in-tree short-table plant proves a missing tracked test is refused with `MISSING_TIER`.

Bead: ompkit-8ev4gd
