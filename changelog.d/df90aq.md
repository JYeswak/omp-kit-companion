### Added

- **Seat goals arm through omp's native session-mode API instead of pane typing (NATIVEMODES1).**
  New `extensions/kit-session-modes.ts` transport `armSeatGoal` calls
  `ctx.sessionModes.set({ mode: "goal", action: "enter" | "resume", objective,
  tokenBudget })` and records the typed result (`ok`, `changed`, `state`, or
  the refusal code `busy` / `conflict` / `disabled` / `invalid_request`), so a
  seat with a held draft is armed without touching the draft and a refusal is
  never reported as delivered. `docs/native-surfaces.md` maps every kit paste
  path (goal arming, idle nudge, parked-seat wake, self-restart resume,
  upgrade notice) to its native surface with ADOPT / EXTEND / BUILD, and the
  `omp-native` skill carries the plan, goal and loop mode map.

Bead: ompkit-df90aq
