### Fixed

- `src/stale-test.ts` imports affected-test selection from `src/affected-tests.ts` instead of `scripts/affected-tests.ts`; the script is now a CLI/re-export wrapper. Synthetic trees carrying `src` resolve stale-test without needing scripts.
- The live-tree affected-tests assertion uses fixtureDeadlineS(30) so two full-repo selector spawns are not killed by Bun's 5s default when verify runs under load.
