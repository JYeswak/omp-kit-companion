### Added

- The supervised release service: an hourly `release` job whose command runs the release controller
  (`src/release-controller.ts`) under the single-issuer release lease (`src/release-lease.ts`), so a second
  issuer refuses `RELEASE_LEASE_HELD` instead of cutting twice. Configure it with a `release` key in
  `fleet-watch.json` (the kit's own `service run release` command plus the target repo and the six command
  templates). Its run cap is 55 min, chosen over the measured qualification cost (four remote shards of
  ~150 files at ~250-265 s each) and still below the hourly cadence, and it is exempt from the load gate so a
  release issues on an ordinarily active fleet rather than waiting for a quiet window.
- `tests/cli/release-service.test.ts`: the release job renders its plist/unit with the release command, a
  second issuer is refused while the real lease is held (and the identical command cuts once when it is
  free), and the configured cap is at least the measured qualification cost.
