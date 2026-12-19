- `omp-kit land` now refuses to publish a candidate whose bead carries zero runnable acceptance boxes, before
  anything is committed. The refusal names `omp-kit verify --record '<command>'` as the way to get a box from a
  real run, so a hand-claimed bead with no acceptance can no longer land an unverifiable change.
- When the tracker refuses a status move on policy and the bead has no runnable box, the reported detail now
  names the missing acceptance and the same remedy instead of a bare `POLICY_VIOLATION`.
