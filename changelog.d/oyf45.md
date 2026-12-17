### Fixed

- `omp-kit project status` no longer counts a retired Agent Mail name lookup as a per-pane coverage failure. Its
  binary answers exit 69 with `AGENT_MAIL_RETIRED`, which now reads as "no name source" instead of covering every
  live seat in `NAME_UNAVAILABLE` that no seat can clear. A real resolution failure still reports its error.
