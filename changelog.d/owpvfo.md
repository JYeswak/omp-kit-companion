### Fixed
- **The chief can ask again mid-grill once Joshua records a grill-ready marker.**
  `CHIEFNOASK1` refused the blocking `ask` tool for the chief seat unconditionally, which
  kept the freeze protection but also froze the 16:53 grill follow-up. The guard now consults
  a recorded per-session grill-ready marker (`src/grill-ready.ts`): with a marker for that
  session the chief's ask is allowed through, without it the refusal stands. The extension
  also shapes the tool list at session start and on every turn (`getActiveTools` /
  `setActiveTools`), hiding `ask` from the chief-seat model without a marker and restoring it
  with one; the refusal stays the backstop when shaping is unavailable. Other seats and
  background agents are unaffected.

Bead: ompkit-grillready-owpvfo
