### Fixed
- The release qualification reconciler tests now pin their fixture HOME to the repository's `scripts/test-role.json` versions and anchor the inline-suite plant on the current land guard, so `tests/cli/pre-push-release-verdict.test.ts` passes even after a host tool such as `rch` moves past its test-role pin.
