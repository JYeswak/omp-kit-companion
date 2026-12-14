### Fixed

- The kit commit gate now runs in ovnfs checkouts. A checkout's private git dir has no hooks of its
  own, so git ran nothing and an id-less commit was accepted (measured: `git commit --allow-empty
  -F <"no bead here">` rc 0 in a fresh checkout, rc 1 in the canonical repo). The installer now
  provisions an entry plus the managed dispatcher per hook kind, and the dispatcher resolves the
  SOURCE repo's member directory at run time — the `$GIT_DIR` mirror when the source tracks its
  hooks, else the ordinary `hooks/hooks.d` chain — so a checkout always judges with the source's
  current members and never holds a copy that can drift. When the source cannot be resolved the
  dispatcher refuses with `HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED` instead of exiting 0.
- Source trust is decided by canonical path, not by string equality. A checkout recorded through a
  symlinked root — `/tmp` or `/var` on macOS, a symlinked home, a mount alias — compared git's
  resolved toplevel against the raw `ovnfs.source` and silently exited 0, which was fail-open on
  exactly the checkouts this gate protects (measured 2026-12-14: `TMPDIR=/var/folders/...` gave
  4 pass 3 fail before and 7 pass 0 fail after). Untrusted and relative sources still stay silent,
  and a trusted source with no resolvable mirror still refuses by name.
  Bead: ompkit-6mv1e.
