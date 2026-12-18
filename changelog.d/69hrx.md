LOOPCLOSEBR1 (ompkit-69hrx): loop-close ran `br` without the kit-standard `--no-auto-import --no-auto-flush` (every other
kit caller passes them) at a fixed 60 s deadline; under tracker contention three br calls were stopped at that deadline
(rc -9 / rc -143) and the learning-loop service exited 1. `loopCloseBrArgv` now builds `br --no-auto-import
--no-auto-flush <verb> ... [--db PATH]` for every loop-close call, asserted by tests/cli/loop-close-br.test.ts.
