### Fixed

- The pre-push, full-suite and commit gate exports are now built from the commit with root `var/` excluded plus only the gate's own `var/agent-tmp` scratch: a checkout's gitignored `var/` (bytecode caches, verdict caches, fixtures) can no longer travel into the export. A supplied or built export carrying any other `var/` path, including copied checkout pycache, is refused; suite runs accept `var/pycache` only after suite-hermetic's own clean ownership boundary, and concurrent workers initialize that shared cache atomically.
