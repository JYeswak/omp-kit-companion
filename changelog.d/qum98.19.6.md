### Changed

- `release-local.sh` can now prepare a release beside CI instead of after it. `--prepare-only --handoff DIR`
  stages the unsigned packages for all three targets, the release notes and both rule proofs into an owned
  private directory while hosted CI and the main-role suite are still pending, then stops before sign, tag,
  draft and install. It never unlocks the signing keychain: a preparation that does not sign does not need it.
- A publishing run given `--handoff DIR` rechecks its own hosted-CI and main-role-verdict gates first, then
  consumes the staged bytes only when they are byte-identical — same source sha and tree, same version, same
  base tag, same rule-gate PASS, and every package, notes and proof digest matching the recorded identity.
  A changed package, a changed rule, a changed tag, or a handoff that cannot be read is refused by name and the
  run falls back to the cold build instead of using it.
- A denied CI is never admitted, not even for a preparation: a completed failure still dies `CI_NOT_GREEN`
  before anything is built, and the publishing path still refuses a pending CI and a missing main-role PASS
  exactly as before.
