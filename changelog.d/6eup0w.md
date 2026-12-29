### Fixed

- Signed-consumer journey failures now retain masked e2e `out`, `log` and native event files (including the first TTSR-retry attempt), and the single TTSR-abort retry requires stdout or native trigger/stop evidence with no failed tool expectation, prints its signature, and never hides a tool that was not blocked (`ompkit-e2e-failure-evidence-6eup0w`).
