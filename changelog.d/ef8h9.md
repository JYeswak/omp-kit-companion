feat(doctor): a signal scope reads the fleet liveset and the kit-update receipts

SIGNALWIRE1 (ompkit-ef8h9). SHIPSIGNAL1 built the pipeline view and SEATVERSION1 made every kit-update receipt
name the seat that ran it and the version that seat measured, but nothing in production imported either, so
the view could not answer the question it exists for: no command could say which version a seat runs. Built
but not wired is never done.

The doctor gains an explicit `--scope signal`, for the same reason plugin_release is explicit - it reads the
newest published release to judge currency. Per live seat it reports the state, the activity and the version
that seat's own receipt says it measured, and a seat with no receipt is UNKNOWN rather than being handed the
machine's version. An unreadable liveset or state root is a named UNVERIFIED carrying which input failed,
never an empty table that reads like "no seats".

Measured on this Mac with .199 installed: `bun src/cli.ts doctor --scope signal --json` -> rc 0,
journal 0.2.199, one row per live seat, every one UNKNOWN with measured null, because no seat-tagged receipt
exists yet - which is exactly the unverified-seat problem the release objective has to close.

Also corrects SignalView.current's own comment, which read "Running seats whose bytes are not the journal's
release" while the field holds the seats whose bytes ARE the release. A verifier found it; it predates this
change and is fixed here rather than in a doc-only commit that would have invalidated an approval.

Bead: ompkit-ef8h9

Deploy-Step: omp-kit doctor --scope signal --json, on a machine with a seat-tagged receipt
