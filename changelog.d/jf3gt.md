- `omp-kit pr open` now bounds its publication push by the same deadline as `omp-kit land`:
  `OMP_KIT_LAND_PUSH_DEADLINE_S` (integer, clamped 1..7200), default 2400 s. It previously used a bare 300 s,
  which sat only ~15% above the measured p95 of the pre-push hook chain (257.3 s) and far below its observed
  max (1543.6 s), so any candidate whose hook chain ran long was killed at the bound and could not be
  published at all. Measured 2026-12-14: three candidates died at 300.2-300.4 s while a docs-only candidate
  pushed in 7.35 s.
