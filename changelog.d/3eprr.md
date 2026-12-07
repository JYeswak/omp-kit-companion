### Fixed
- A verification box whose test runner ran no test (every test skipped, such as a filter that matches nothing under vitest or a file of only `test.skip` under bun) is no longer counted as passed. `verify` and the conveyor replay now refuse it with `VACUOUS_PASS` and the runner's summary line.
