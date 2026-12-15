### Fixed

- The kit commit gate decided whether an `ovnfs` checkout's source was trusted by comparing
  `git rev-parse --show-toplevel` against the raw `ovnfs.source` value. A checkout recorded through
  a symlinked root — `/tmp` or `/var` on macOS, a symlinked home, a mount alias — differs textually
  while naming the same directory, so the gate silently exited 0: fail-open on exactly the checkouts
  it exists to protect. Measured 2026-12-14: `TMPDIR=/var/folders/... bun test
  tests/cli/land-hookchain-provision.test.ts` gave 4 pass 3 fail before and 7 pass 0 fail after.
  Trust now compares canonical identities; untrusted and relative sources still stay silent, and a
  trusted source with no resolvable mirror still refuses with `HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED`.
  Bead: ompkit-6mv1e.
