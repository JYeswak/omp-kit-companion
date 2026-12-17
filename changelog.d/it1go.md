### Fixed

- Exact-parent land no longer refuses `LAND_CHECK_UNRUN candidate_source_incomplete`
  for candidates that track a symlink to a directory. The export comparison walks
  without descending into symlinks, so each link counts as the single blob
  `ls-tree` reports (`ompkit-it1go`).
