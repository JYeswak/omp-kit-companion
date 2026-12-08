### Fixed

- The full-suite verdict store now refuses a malformed `--tree` before any repository, judge or suite access, so `require-pass` (and `path`, `lookup`, `flakes`) with a non-hash tree reports `VERDICT_STORE_ERROR: tree must be a full Git tree hash` even when the `--repo`, `--judge-root` or `--suite-root` roots are missing, instead of dying in `repository_root` with a traceback. Covered by `tests/cli/full-suite-verdict-tree-first.test.sh`.
