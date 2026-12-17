### Fixed
- **skill-mine: the cass session page no longer outruns its deadline.** The daily
  `skill-mine` service timed out its cass source (`cass sessions --limit 5000`
  does not answer inside the 30 s call budget; measured 3-5 s at 1000) and
  exited 1 with the run DEGRADED. The page is 1000; the existing per-workspace
  merge still carries coverage past a full page.

Bead: ompkit-8pv4a
