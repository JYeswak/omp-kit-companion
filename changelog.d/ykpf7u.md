### Fixed

- `omp-kit scratch plan` no longer degrades every row to a SKIP on a loaded host: the per-directory tree preview budget now adds the interpreter start-up it actually measured, instead of assuming a fixed 750 ms covers it. When a preview still runs out of time, one bounded retry asks for twice what the timed-out spawn consumed and keeps that larger budget for the rest of the plan, so sizes and the REAP/LIVE/QUARANTINE verdicts that depend on them survive load spikes. The entry and depth caps and the plan's 25 s headroom are unchanged.

Bead: ompkit-ykpf7u
