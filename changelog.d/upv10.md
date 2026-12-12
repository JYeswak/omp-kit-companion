### Fixed

Report an unreachable or temporarily undersized release worker as retryable instead of toolchain drift. Missing or mismatched workers still stop qualification without a local fallback, while landing remains independent of qualification.
