- A claim release no longer fails because the tracker was slow. The guard verified a bead before parking it
  under its 3 s exec ceiling (`FLYWHEEL_EXEC_TIMEOUT_MS`), so at ordinary fleet load — a direct `br show`
  measured at 5.5 s — the release came back `PARTIAL_RELEASE_REFUSED: cannot verify <bead> before parking`
  while the bead was perfectly readable, and the seat stayed claimed (one bead per seat, so it could not take
  any other work). The release read now has its own deadline (`RELEASE_READ_TIMEOUT_MS`, 15 s), retries once,
  and refuses by name (`RELEASE_READ_TIMEOUT`) when it still gets no answer; a definite answer — not found,
  malformed record, non-zero exit — is never retried, so the retry cannot mask a real refusal.
  `tests/fleet-guard/release-timeout.test.ts` pins the retry, the named timeout, that nothing is written to
  the tracker when the read fails, and the no-retry mutant.
