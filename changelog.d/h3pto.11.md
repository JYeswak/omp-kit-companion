### Fixed
- **`cache-retain` reads live open-file evidence through the shared bounded-capture runner, so a
  cut-off capture is classified as truncation instead of an anonymous result.** The private adapter
  in `src/cache-retain.ts` dropped the `timedOut`/`truncated` flags its runner returned, so
  `takeLsofSnapshot` could not select its complete name-walk fallback and the run reported
  `CACHE_RETAIN_FAILED: CACHE_RETAIN_LIVENESS_UNAVAILABLE` where a retry was available. The adapter
  is now `scratch.ts`'s `defaultRunner` (one implementation owns the bounded-capture contract), the
  report names the sanitized failure class as a second entry
  (`CACHE_RETAIN_LIVENESS_REASON_LSOF_OUTPUT_TRUNCATED`) without printing file names, and the
  fail-closed rule is unchanged: incomplete evidence still removes nothing and stays `UNVERIFIED`.
- The readback failure class belongs to the invocation that performed the readback: a caller that
  supplies its own open-file observation stays `UNVERIFIED` without inheriting a previous run's
  reason token.

Bead: ompkit-h3pto.11
