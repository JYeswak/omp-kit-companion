### Fixed

- The pre-push, full-suite and commit gate exports are now built from the commit with root `var/` excluded plus only the gate's own `var/agent-tmp` scratch: a checkout's gitignored `var/` (bytecode caches, verdict caches, fixtures) can no longer travel into the export. A supplied or built export carrying any `var/` path that predates the export is refused, and suite runs refuse an archive whose `var/` predates its export stamp.
