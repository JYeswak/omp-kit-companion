### Fixed

- The gate's exported tree is now built from the commit plus only the gate's own `var/agent-tmp` scratch: a checkout's gitignored `var/` (bytecode caches, verdict caches, fixtures) can no longer travel into the export. An export carrying any `var/` path that predates the export is refused, and suite runs refuse an archive whose `var/` predates its export stamp.
