### Added

- A single-issuer release lease (`src/release-lease.ts`): one small record per repository and release line, created
  with an exclusive open and holding the owner, its pid and process start, the start and expiry times, and a digest
  over every field. A second issuer that finds a live lease is refused with `RELEASE_LEASE_HELD`. A lease becomes
  claimable only when its expiry has passed or its owner is provably gone, and a stale record is claimed with one
  atomic rename, so two issuers can never both take it. A holder that lost its lease reports `RELEASE_LEASE_LOST` and
  rewrites nothing, so a live lease is never silently stolen or overwritten in either direction.
- A release controller entry (`src/release-controller.ts`) that holds that lease while it walks first-parent main
  newest first, picks the first commit hosted CI reports green and that is not already released, reads the stock
  version metadata for that source, runs exactly one main-role qualification, and only then signs and publishes. A
  failed qualification is refused as `RELEASE_BASE_RED` before anything is signed or published. Every step is an
  explicit argv template, so a fixture can stub it and no signing key, hosted CI or published release is touched.
- `tests/cli/autorelease.test.ts`: three fixture tests covering the select/qualify/sign/publish path plus the red-base
  refusal, the second-issuer refusal while a lease is held, and a control that the kit binary still reports its
  version. The supervised release service does not call the controller yet; wiring it in is the next slice.
