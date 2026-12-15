### Fixed

The pre-push gate extracted the tree it judges into `<repo>/var/agent-tmp`, which on an ovnfs checkout is an NFS
mount where the tracker cannot install a fresh database: `br sync --import-only` returns "Filesystem does not
support the atomic no-replace operation required to install a fresh database: Operation not supported (os error 45)".
Any change that transitively selected a test seeding a tracker went red inside the gate while passing in the same
checkout outside it, so the push was refused for a machine reason.

The gate now picks its extract root by probing the tracker's own first act and skips a root that refuses it, in the
order `OMP_KIT_GATE_SCRATCH_ROOT`, the repo's `var/agent-tmp`, then the system temp dir. Measured on a checkout that
refuses: the picker returns `/var/folders/.../T/omp-kit-gate`, and the same test passes from an extract there.

Bead: ompkit-y8tc8