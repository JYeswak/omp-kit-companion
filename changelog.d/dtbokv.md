### Fixed
- **The fleet guard refuses the blocking ask tool in the chief seat.**
  The chief called the blocking `ask` tool and froze its pane for hours waiting on Joshua
  (~9 h on 2026-12-13, ~7.5 h on 2026-12-18); a skill line added after the first freeze did not
  prevent the second. The guard now refuses `ask` from the roster's chief seat with
  `CHIEF_NO_BLOCKING_ASK` and names the non-blocking route (a `decisions` task with effect,
  recommendation, default and deadline, the question in the chat reply, keep ticking). Other
  seats and background agents are unaffected, and there is no bypass flag.

Bead: ompkit-dtbokv
