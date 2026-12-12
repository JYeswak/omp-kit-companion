### Fixed

- The installed pre-push hook checks new `wip/` branches against the destination's verified `main`, not against the repository root. It still refuses new machine-local paths and stops if the destination's `main` cannot be verified as an ancestor. This does not install hooks in private checkouts.
