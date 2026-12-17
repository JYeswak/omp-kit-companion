- The daily skill mine no longer seals the open UTC month on first sight: it records the
  observation as `open_month` with the exact tip it saw, re-scans that month when the tip
  moves, and skips a complete unchanged non-shallow tip instead of re-reading it. A cursor
  written by the shipped miner that already sealed the current month is reopened, and the
  month rollover captures the new month without counting anything twice.