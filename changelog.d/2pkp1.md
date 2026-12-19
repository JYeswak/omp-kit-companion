- feat(status): `omp-kit project status` reports each seat's kit release evidence as `kit: { profile, linked, loaded, active, verdict, reason, pid, activationId, restart }` — the profile's plugin link, the release that seat's own process proved it loaded, and the release the stable kit binary activates (UPDATECLOSE1, ompkit-2pkp1).
- A seat is CURRENT only when its profile link and its live loaded receipt both name the active release: a link or a process start time is not load. A stale profile link or an older loaded release is STALE with the reason, and names the owned restart (`respawn_seat --interrupt --reload --resume-goal`), never a raw kill.
- Absent, superseded or prior-incarnation receipts are UNKNOWN and never CURRENT: the receipt must still bind the seat's journal device and inode, its newest activation record, and the live process incarnation.
- Read-only: status reads the existing link, load receipt and release proof. It never relinks, reloads or restarts a seat, and the existing `plugin_release` doctor scope is unchanged.

Bead: ompkit-2pkp1
