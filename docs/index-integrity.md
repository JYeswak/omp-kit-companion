---
status: current
---

# Git index integrity runbook

`omp-kit doctor --scope repo-index --project <repo> --json` (and the default doctor finding `index-integrity`) streams every index entry's blob id through `git cat-file --batch-check`. A missing blob is reported with its path and blob id, so a foreign or pruned index is named before a gate fails with a misleading downstream error.

## Repair a missing-blob index

1. Back up the corrupt index, never delete it: `cp <repo>/.git/index <scratch>/index-corrupt-backup-$(date +%s)`.
2. Rebuild the index from HEAD: `git -C <repo> read-tree HEAD`.
3. Re-run `omp-kit doctor --scope repo-index --project <repo> --json` and confirm `index-integrity` is `OK`.
4. Check `git -C <repo> status --short`; previously staged bytes reappear as ordinary unstaged changes and can be reviewed and restaged.
