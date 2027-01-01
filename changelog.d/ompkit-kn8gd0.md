### Fixed

- `src/stale-test.ts` imports affected-test selection from `src/affected-tests.ts` instead of `scripts/affected-tests.ts`; the script is now a CLI/re-export wrapper. Synthetic trees carrying `src` resolve stale-test without needing scripts.
