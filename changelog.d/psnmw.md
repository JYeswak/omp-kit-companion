- The daily skill mine no longer seals the open UTC month on first sight: it records the
  observation as `open_month` with the exact tip it saw, re-scans that month when the tip
  moves, and skips a complete unchanged non-shallow tip instead of re-reading it. A cursor
  written by the shipped miner that already sealed the current month is reopened, and the
  month rollover captures the new month without counting anything twice.
- The cursor now carries `cursor_version`. A shipped cursor without one is migrated once:
  its sealed months move to `pending_requeue`, and only months inside the run's window are
  re-read under the same per-run budget (SHA dedup keeps recorded chains). A later wider
  window re-reads a month that was outside the first window; the version is stamped only
  when nothing is left pending, so a window with no legacy month cannot burn the migration.
  A version this miner does not understand is refused (`unsupported cursor version`) rather
  than rewritten, so a v3 cursor is never silently re-sealed.
