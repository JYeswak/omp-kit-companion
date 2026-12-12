### Fixed

- The land gate now reads a repository-level remote action (`owner/repo@ref`, no third path segment) instead of ignoring it, and follows Git symlinks when it resolves a local action, refusing a link that points outside the repository. A mutable `owner/repo@main` and an edit behind a symlinked action both read `unavailable` instead of green.