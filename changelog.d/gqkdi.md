### Fixed
- **skill-mine: the primary cass session list may use half the cass share (60 s), not 30 s.** A
  cold `cass sessions --since 21d --json --limit 1000` on the current index measured 32.41 s; the
  30 s per-call cap killed a call that would finish, marked the cass source UNAVAILABLE and made
  the daily `skill-mine` job exit 1 (`ompkit-gqkdi`). Per-workspace merge calls keep 30 s.

Bead: ompkit-gqkdi
