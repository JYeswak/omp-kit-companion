- A candidate whose parent is the current `origin/main` can be pushed again. The pre-push gate loads its
  regexploit scanner from the **base archive** (`PYTHONPATH="$gate_scripts/scripts" python3 -B -m
  regexploit-gate --base <base> --head <sha>`), and the scanner resolves every git call against its own
  module root — the archive tree, which has no `.git`. So `git diff <base> <head>` there failed with
  `Could not access '<base>'`, the scanner exited 2, and the push was refused before any judgment, even
  though the same candidate passed `scripts/fresh-gate.sh` by hand and `git diff` worked in the checkout
  that owned both commits. The scanner invocation now passes `GIT_DIR` (the checkout's git dir) and
  `GIT_WORK_TREE` (the checkout), while the module still loads from the base archive so a candidate cannot
  weaken the checker. `tests/cli/fresh-gate-base.test.ts` pins the unreadable-archive behaviour, the
  wired behaviour, the new-branch `--head`-only form, and the wiring itself.
