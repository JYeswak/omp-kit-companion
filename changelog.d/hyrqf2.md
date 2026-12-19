### Added
- **`omp-kit repro check` proves a build is byte-identical across machines.** It builds
  the exact commit here and through `rch` on every other named host
  (`--hosts studio,contabo-3`), hashes every output file, and exits 0 only when all
  builds match. A mismatch is `REPRO_MISMATCH` and names the first differing file and
  byte offset with both values; `--receipt` seals the comparison for the bead.
  Both builds run in a fresh export of the commit with `SOURCE_DATE_EPOCH` set to the
  commit time, `LC_ALL`/`LANG`/`TZ` fixed, and `HOME`/`TMPDIR` inside the build tree, so
  a host, user, home path, clock or locale in a shipped file surfaces as a mismatch.
