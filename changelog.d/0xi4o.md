### Fixed
- **scratch-reaper: the scheduled run writes a one-line `scanComplete` record the CEO tick's jobs signal reads.**
  `applyScratch` now states whether the walk it planned this run finished (every row of the slice judged and
  acted on inside the deadline, no root unreadable for a reason other than an OS denial, which stays
  inspection-UNKNOWN). A non-JSON `service run scratch-reaper` prints `{"scanComplete":...,"job":"scratch-reaper",
  ...}` as one compact JSON line before the pretty result and keeps the key out of the pretty data, so the
  executive tick's backward line scan (`ceo_tick.py m_jobs`, `json.loads(line)`) parses the record instead of
  stopping on an unparsable pretty line. Before this the reaper log never carried a scanComplete record, so once
  the reaper exited 0 the jobs signal could not be measured and stayed UNKNOWN.

Bead: ompkit-0xi4o
