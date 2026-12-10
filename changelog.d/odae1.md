### Fixed

- The lease file lives in the repository's git common dir, so lands from linked worktrees of one repo share the same lease instead of qualifying concurrently.
