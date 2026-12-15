- `omp-kit qualify --exact-parent SHA` is a read-only verb that runs the parent's own bounded admission gate on
  that exact pair and stops: no holds, no checkout, no publication lease and no push. It reports
  `data.qualification.outcome` (`qualified`, `red`, `unjudged`, `unqualified`, `unavailable` or `not-early`),
  the failing check names and the retained capsule log. A parent that ships no admission contract, or a parent the
  candidate is not hosted under, reports `not-early` and never starts the full gate.
- The bead pipeline now runs that qualification before a reviewer is spawned and before the short publication
  lease. A named RED returns the candidate to its builder without a review; a gate that produced no verdict
  (load, timeout, missing or inconsistent terminal, unreadable policy) defers as `DEFERRED:pre-review-gate-*`
  without spending a rework round or inferring a pass. The publication route still gates its own attempt, so no
  qualification proof crosses the boundary.
- Review still starts on the trusted parent RED for a driver that does not run the gate first, which
  `tests/pipeline/pre-review-gate.test.ts` pins as the planted negative.
