### Fixed

- The pre-push, full-suite and commit gate exports are now built from the commit with root `var/` excluded plus only the gate's own `var/agent-tmp` scratch: a checkout's gitignored `var/` (bytecode caches, verdict caches, fixtures) can no longer travel into the export. A supplied or built export is validated before writes or workers against the producer's exact `var/agent-tmp` directory plus `.export-stamp` shape; copied checkout or prior-suite pycache, marked copies, and copied nonempty agent-tmp scratch are refused; suite runs keep bytecode caches in per-suite owned scratch.
