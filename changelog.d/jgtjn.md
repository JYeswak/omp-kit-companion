- `omp-kit land --exact-parent` now takes the reviewed commit, not its base. Passing fresh `origin/main`
  itself used to fall through to the rebase path, which rebased the tip onto itself and refused with a
  range-diff line about the tip. When the given sha is the base, the command now resolves the single commit
  whose parent is that sha from `HEAD`, and if there is none it names the mistake instead of a range-diff
  entry.
  The rebase retry also now uses that resolved child instead of re-reading the raw flag, so a base shorthand
  cannot make a retry rebase the base itself.
