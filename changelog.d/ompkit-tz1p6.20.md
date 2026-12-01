### Fixed
- Verification now rejects acceptance boxes that attach a JSON or field assertion after a status result, instead of silently ignoring the assertion.
- Literal content-only edits to open beads now warn about assertion-like acceptance suffixes. Creates, active edits, activation, and verification refuse them rather than dropping the output obligation.
