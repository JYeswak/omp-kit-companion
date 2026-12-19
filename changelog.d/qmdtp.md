### Fixed

- **fleet-guard: raw scratch allocators are refused before they create an unowned directory.** `mkdir`,
  `mktemp -d`, `tar` extraction (`-C`), `unzip -d`, and `cp`/`mv` destinations under `var/agent-tmp/` now judge
  the first scratch child with the existing `.owner` check: an owned directory admits, while a missing `.owner`
  refuses with the SCRATCHNEW1 message naming `omp-kit scratch new --label <x> --json`. Paths outside the
  scratch root are unchanged.
- **Known scope limits:** `gmkdir`, `install -d`, `rsync`, and computed `cd` destinations are not covered by
  this allocator extractor and keep their existing behavior.
- **Template-less `mktemp -d -p var/agent-tmp` and `--tmpdir=var/agent-tmp`:** the scratch-root directory itself
  now reaches the ownership guard, so an unowned root refuses with SCRATCHNEW1 instead of a generic allocator error.
  The acceptance is folded into the existing predicate on the same line, so the module stays at its parent line ceiling.

Bead: ompkit-qmdtp
