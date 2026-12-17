### Fixed
- **land: the gate's quiet-window wait is capped at 300 s.** The land gate's
  `FRESH_GATE_QUIET_WAIT_S` was `deadline - 600` (1800 s by default), so under a
  busy fleet a land could sit fifteen minutes waiting for a quiet window while
  the judged budget excludes queue wait. The quiet window is admission, not
  measurement: it is now `Math.max(0, Math.min(300, deadline - 600))`, and a
  noisy host still fails the judged budget instead of being masked by waiting.

Bead: ompkit-1zrzj
