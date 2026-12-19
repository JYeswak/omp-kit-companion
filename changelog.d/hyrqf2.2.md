### Added
- **`omp-kit repro check --artifact CMD --hosts HOST1,HOST2 [--json]`**: builds one
  commit's artifact on the first host locally from an exported tree and on every
  other host through `rch`, then compares every regular file under the build root
  (`.git` excluded) by relative path and SHA-256 bytes. All files equal exits 0
  with `result: IDENTICAL`, the file count, per-file hashes and one digest per
  host. Any missing or differing file exits 1 with `class: "REPRO_MISMATCH"`, the
  first differing file in sorted order, the first differing byte offset and both
  byte values (hex, or `missing` for an absent side).
- Both builds run with the same deterministic environment: `SOURCE_DATE_EPOCH`
  from the commit time, `TZ=UTC` and `LC_ALL=C`; the caller's `HOSTNAME`, `USER`,
  `HOME`, `TMPDIR` and locale never reach either build.
- `--repo`, `--commit` (default `HEAD`) and `--timeout-s` name the tree and the
  per-build deadline. The command refuses with an `UNRUN` envelope (nothing
  compared) when a build fails, times out, or `rch` returns no snapshot.
- Tests inject the host-runner seam so the check runs offline: `REPROXM1-planted`
  builds a file that embeds the host name and fails with `REPRO_MISMATCH` naming
  that file plus a differing byte, and `REPROXM1-control` builds identical bytes
  on both hosts and passes with file hashes while a `.git/HEAD` that differs is
  ignored.

Bead: ompkit-hyrqf2.2
