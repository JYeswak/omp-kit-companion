- **scratch reaper:** a tree whose owner is proven dead and whose open-file recheck is clear is now
  reclaimed even when the preview could not measure its size; the size stays reported as UNKNOWN and
  stays out of the totals, and `scratch apply` reports the reclaimed bytes it measured from the
  volume rather than from the plan's estimate (`ompkit-h3pto.1`).
