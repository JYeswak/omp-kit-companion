### Changed

- **A reservation now ends with the run that took it, and stale holds are visible.** `omp-kit reserve`
  records the grant time and the owning process (an incarnation of `process.ppid`, the process that ran
  omp-kit, the same caller pid `scratch use` records) in the hold's Board labels. Every read enforces both:
  a hold past its `until`, or one whose owning process is provably gone, is neither listed by
  `omp-kit reservations` nor counted as a conflict by `reserve`, `release` or the staged-path hook, so a
  run that blocked or crashed no longer holds a file until its lease runs out. A hold with no readable
  owner keeps blocking (fail closed), and a hold that ends this way is reported under `ended` with its
  owner's pid instead of vanishing silently.
- `omp-kit reservations --stale MINUTES` adds a census of every open hold older than the limit, each with
  owner, path and age in minutes (oldest first); a hold taken before this change has no recorded grant time
  and is never reported as stale. `--stale` cannot combine with `--check-staged`, and a limit that is not a
  whole number of minutes is refused as `STALE_LIMIT_INVALID`.
- The reservation liveness, ended-hold and census logic lives in `src/fleet-guard/reservation-owner.ts`;
  `src/fleet-guard/board-reservations.ts`, `src/cli.ts` and `src/commands.ts` stay at their parent line counts.

Bead: ompkit-i3s6g
