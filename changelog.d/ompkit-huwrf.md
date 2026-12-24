### Fixed

- A replaced landed line is no longer treated as a stale revert: pure deletion hunks that restore a pre-commit blob of the path still refuse, while a replacement with a new value passes when its Authored-On base is present, including a trailer block written directly after body prose.
- A fast-only land now prints `fast checks passed; tests run on GitHub in the background for <sha>`, states that the tests are running on GitHub for that commit, and never reports a bare green; the wording is a planted test that fails against the parent commit.
