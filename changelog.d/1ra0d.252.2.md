### Changed

- `planStartGate` (PLANSTART1, `ompkit-1ra0d.252.2`): project add and goal
  delivery consume the same shared bound PLANVERDICT1 admission before any
  registration or send. A passing approved plan admits the intended scoped
  operation; a red, missing, stale, or mismatched admission refuses with
  `PLAN_GATE_RED` naming every failing metric (or every blocking reason when
  no metric failed), with zero mints, writes, or sends. Explicit owner pause
  and drop legs bypass the gate, and a failed or stale verdict preserves
  existing seats, edits, and pause/goal-less state.
- `expectedStartupSeats` / `validatePlanStartup` (PLANSTART1): the expected
  started seats derive from the approved configuration (worker count, profile,
  requested model), never from roster counts or a hardcoded census. Actual
  startup validates every seat's program/model identity against the server
  contract; the turn-on must start exactly the minted set (a substituted or
  hidden seat refuses `PROJECT_STARTUP_MISMATCH`). Missing, mismatched, or
  empty-for-an-expected-live-set evidence stays `UNKNOWN` or mismatched,
  never admitted.

Bead: ompkit-1ra0d.252.2
