### Fixed
- `omp-kit verify` replays no longer inherit the host's `PYTHONPATH`, `PYTHONSTARTUP`, `BUN_OPTIONS` or `PI_TOUCH_*` variables, so a box passes or fails on the exported code and not on which omp host launched verify; the replay log names the variables removed (ompkit-yczjr).
