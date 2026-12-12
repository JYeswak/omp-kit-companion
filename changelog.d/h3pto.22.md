### Fixed

- An interrupted `commit-preflight` no longer leaves its 0.2-1.3 GB test export behind. SIGTERM, SIGINT and SIGHUP stop the child sessions still writing into the export before the owned dir is released, so the removal actually completes; a kill that cannot be caught leaves a record the scratch reaper can prove dead.
- Every owned temp dir now records its creator's process start (and command), not only its pid, in all three kitlib languages. A reaper can tell a dead owner from a later process that reused its pid, instead of treating the directory as unprovable and skipping it.
