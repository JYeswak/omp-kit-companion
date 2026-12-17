### Fixed
- **pysafe: the parent-death reaper has its own bound, and a bare fork child drops its pipe.**
  A fork-without-exec child (the detached `release-verdict-start.py` worker) inherited the
  write end of its caller's reaper pipe, so the reaper never saw EOF and never swept its
  registered sessions, and leaked workers held the remote-verdict lane. `pysafe.py` now
  gains `reaper_child_reset()` (the fork child closes the inherited registry pipe) and
  `REAPER_MAX_S` (the reaper stops and sweeps on its own bound even while stdin stays
  open); `release-verdict-start.py` calls the reset in its detached child.

Bead: ompkit-ryzi3
