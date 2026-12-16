### br-history-prune: bounded .beads/.br_history retention (BRHIST1 ompkit-6o015)

- New daily service job `br-history-prune` (com.omp-kit.br-history-prune) runs `scripts/br_history_prune.py`,
  which walks the canonical `.beads/.br_history` directories under `~/Developer` and `~/checkouts`,
  deduplicated by device/inode so a checkout or symlink is counted once, and runs br's own
  `history prune --keep 5 --max-bytes 134217728` in each; the receipt reports removed pairs and bytes
  and every directory still over budget. `--max-bytes` is always passed so the bound cannot silently vanish.
- The write census declares a `beads-history` producer class (128 MiB held, 1 GiB volume) and learns wildcard
  rules (`*` matched with fnmatch) so one rule covers every repository.
- `scripts/br_history_prune.py` ships in releases and the test `tests/scripts/br_history_prune_test.py`
  plants a run without `--max-bytes` that must end over budget.
