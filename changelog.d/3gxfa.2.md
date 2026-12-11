### Fixed

- `omp-kit scratch plan` keeps a row for every discovered directory and resumes its walk across runs: an unreached dir is `SKIP / scratch-plan-unvisited` with an UNKNOWN size (never removable), the scan position is stored in the reaper cursor and resumes by name order, and `scanComplete` is true only on a pass that consumed the rest.
- A wide root is judged from one liveness census per run: a completed `lsof` snapshot decides holding (an incomplete one still falls back to the per-session probe), one `ps` table answers every incarnation probe (memoised on pid and start), and the per-dir tree walk is skipped inside the last tree budget. Measured on a 956-dir root: 624 judged per 25 s pass, up from 137, with the cursor covering the rest.
