- The scratch reaper no longer fails its whole run because one quarantine directory cannot be read.
  A quarantine on an unmounted or permission-denied volume (ZestData is the live case) is now reported
  as an inspection UNKNOWN with per-root debt, so the census stays honestly incomplete instead of the
  run turning red; a real mutation failure still fails.
