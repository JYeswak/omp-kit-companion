### Fixed
- The bead pipeline no longer throws away a finished verdict: a reviewer or verifier that wrote its valid result before the deadline but had not exited is accepted (the ledger records "wrote its result but did not exit"), and only a role that times out with no valid result still ends `BLOCKED:ROLE_TIMEOUT` (ompkit-ifyoy).
