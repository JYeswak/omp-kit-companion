### Added
- **Release cuts refuse to publish an artifact that differs between hosts.**
  `scripts/release-local.sh` now runs the cross-host repro check after
  artifact staging and before the first tag or draft side effect. On a
  non-identical result or nonzero check exit it prints `REPRO_MISMATCH` and
  exits 4 without pushing a tag, creating a draft, or dispatching attest.
  `--dry-run` exits before the gate, unchanged.
- Tests override the check through `OMP_KIT_REPRO_CHECK_CMD`; the existing
  `REPROXM1-release` fixture stubs the command offline, proving both
  `REPRO_MISMATCH` and nonzero refusal with no publish calls, and that an
  `IDENTICAL` result proceeds through tag and draft as before.

Bead: ompkit-hyrqf2.3
