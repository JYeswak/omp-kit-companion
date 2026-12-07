### Fixed
- Intake `PRIOR ART` verdicts on `br create` now probe the bead's repo directory (following leading `cd` segments, and the tracker beside an explicit `--db` file) instead of the session working directory, and every verdict names the absolute directory it probed.
