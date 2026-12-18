### Fixed
- **pysafe: the reaper reset carries a planted-negative hook.** `reaper_child_reset()` now
  returns early when `PLANT_REAPER_RESET_NOOP=1`, so the contract test
  `ReaperResetTest.test_fork_child_reset_lets_the_callers_reaper_exit_promptly` can prove it
  reddens without the fix the same way `PLANT_SELECTOR_NOOP` does for the verify selector check.
  Unset or `0` keeps the real reset; the control run is unchanged.

Bead: ompkit-ryzi3