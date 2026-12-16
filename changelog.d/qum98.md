- GATEMODELRATE1's native tool-attempt receipt test is no longer flaky at a 600 s window boundary. The test
  derived its source timestamp from the wall clock (`floor(now/600s)+1s`) while unbound native attempts bucket
  by the observed clock; when the suite crossed a boundary between the two, the unbound attempt landed in the
  next window and the unknown bucket split (`attempted=1/observed=1` instead of `attempted=null/observed=3`).
  `FlywheelGuardDeps` now exposes the existing `recordNativeToolAttempt({ now })` clock seam as an optional
  `clock`, and the test freezes it inside one bucket. Denominator and the four no-fallback claims are
  unchanged; no tolerance, default or gate relaxation.
  The fixture now also names the single 600 s window (`toHaveLength(1)`) and asserts each of the four
  attempts is present in it, so a split fails as a second window instead of passing by reading the newest
  bucket of a split.
