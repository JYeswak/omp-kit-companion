### Fixed

- A replaced landed line is no longer treated as a stale revert: pure deletion hunks that restore a pre-commit blob of the path still refuse, while a replacement with a new value passes when its Authored-On base is present, including a trailer block written directly after body prose.
