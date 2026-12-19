### Added
- **`omp-kit tick` and `omp-kit loop` are the installed chief-loop entrypoints.**
  The CEO tick and learning loop used to run only as scripts below one seat's private
  skill checkout (15,864 skill-path invocations in 420 sessions/24 h). `tick run|report|prove|selftest`
  evaluates the chief's signals from state-dir probes with missing producers surfacing UNKNOWN
  (never green) and reports measured/unmeasured/malformed wins with lesson level and
  convert candidates from the wins ledger; `loop --contract|--check|--write|--prompt|--check-prompts`
  generates the learning contract from the installed tick and checks role prompts carry its
  pointer (newest version wins, one same-directory `inherit:` hop allowed, legacy marker
  accepted during migration). Neither verb reads or shells out to a private skill path, so both
  work from any directory. `scripts/chief/` ships the migrated cadence: a single-flight
  `tick-timer.sh`, a launchd template with `@...@` placeholders, and the old→new cutover map.
  README: tick/loop share one Command-reference row and nine description cells were condensed
  (wording only, no grammar change) to stay under the staged-readme S1-bytes ceiling.

Bead: ompkit-ey4i2.9
