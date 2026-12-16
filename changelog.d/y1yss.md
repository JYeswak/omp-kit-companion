- Fix: the target bead itself is excluded from the WIP held count. The real
  `br list --assignee <actor> --status in_progress` includes an in_progress target assigned to the
  actor, so counting it refused a reclaim of the seat's own bead at the limit — the exact case the
  md565 pitfalls forbid. A fourth distinct bead is unaffected: it is not in the list, so it still refuses.
- `tests/cli/wipclaim.test.ts` gains a reclaim case (3 held including the target, in_progress and assigned:
  no `SEAT_BUSY`, with `NOT_OPEN` still present) and a close case (close at the limit carries no `SEAT_BUSY`).
  The reclaim case fails against the parent preflight module (`NOT_OPEN` + `SEAT_BUSY`), proving it guards
  the exemption.
