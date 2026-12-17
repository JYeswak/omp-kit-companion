### Fixed
- **release notes: a note for a PR merged since the last release can be added after the fact.**
  `release-notes check` refused any fragment naming a PR merged after the release floor but
  before the checked range's base, so a merged PR that missed its fragment could never be
  repaired: the push gate (live main..candidate) refused the retroactive note while the
  release range (last tag..HEAD) required it, leaving main's notes gate red. The check now
  collects PRs merged in floor..base (floor is the latest stable tag reachable from the base)
  and accepts fragment and CHANGELOG references to them; references older than the floor
  still fail.
