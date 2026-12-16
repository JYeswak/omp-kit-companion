- Added: a daily `br-history-prune` service job runs `scripts/br_history_prune.py`, which walks the
  canonical `.beads/.br_history` directories under `~/Developer` and `~/checkouts` (deduplicated by
  device and inode so a checkout or symlink counts once) and runs br's own
  `history prune --keep 5 --max-bytes 134217728` in each. The receipt reports removed pairs and bytes
  and every directory still over budget; `--max-bytes` is always passed so the bound cannot silently
  vanish, and a directory holding protected, unrecorded or unreadable snapshot metadata is skipped
  (pinned br ignores the `protected` flag; unknown stays in use).
- Added: the write census declares a `beads-history` producer class (128 MiB held, 1 GiB volume) and
  learns wildcard rules (`*` matched with fnmatch) so one rule covers every repository.
- Added: `scripts/br_history_prune.py` ships in releases, with the test
  `tests/scripts/br_history_prune_test.py` planting a run without `--max-bytes` that must end over budget.
