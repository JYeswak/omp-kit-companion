### Added

- Blind seat launches now build their environment from an explicit allowlist instead of inheriting the parent process environment, so unlisted variables and credential-shaped names never reach a seat, its children, or tool shells. (`ompkit-wbeoi.14`)
