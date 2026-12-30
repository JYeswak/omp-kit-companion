### Changed

- A local cut no longer needs the signing keychain to build: with the keychain locked and no password file it builds every platform, records a PREPARED artifact with its digests, and refuses only at the sign stage instead of refusing before anything was built.
- The sign stage is resumable: a run that finds the recorded unsigned digest restores it and, when a verified signature and an Accepted notarization readback for that exact digest already exist, reuses them without rebuilding or submitting to Apple again.
- Publication is dispatched only when the sign stage recorded a verified signature and an Accepted notarization readback for the exact bytes being published; a missing, foreign, mismatched or unverified record refuses with a named `SIGNATURE_RECORD_*` code. Every other publish-time check is unchanged.
