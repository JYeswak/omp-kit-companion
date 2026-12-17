### Fixed
- **land: only the exact gate completion line records a reusable PASS.** The recorder
  matched `FRESH-GATE: COMPLETION ` by a `complete` prefix, so an unknown token such as
  `complete-invalid ci=active` was accepted as a complete run (HIGH review finding
  RV0xl1a). It now matches the producer's whole grammar
  `^FRESH-GATE: COMPLETION complete ci=\S+$`; a deferred, tokenless or prefixed token
  writes no record.

Bead: ompkit-0xl1a
