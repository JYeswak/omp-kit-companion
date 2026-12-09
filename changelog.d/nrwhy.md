- `omp-kit pipeline stats` now prints `streak: current=N best=M next=K`: consecutive terminal ledgers
  that closed with a verifier PASS, best run in the record, and the next milestone (20, 50, 100). A
  block, park or cancel between closes resets the current run.
- `renderStats()` returns the same summary as `streak`, so a script reads the ladder instead of keeping
  its own count.
