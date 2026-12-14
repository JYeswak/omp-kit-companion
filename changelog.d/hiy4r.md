### Fixed

- The kit's per-project PR CI default is matched by the repository identity its origin URL carries — `owner/repo`,
  or the bare repository name for an origin with no owner — instead of the string that happens to be there. The
  bootstrap entry for Clutter Free Spaces was keyed `clutterfreespaces.ios`, which is the folder the repository is
  cloned into, while its origin is `JYeswak/clutterfreespaces-ios`; the key matched nothing, every CFS land fell
  back to the fleet default `ci`, and CFS has no `ci`-named workflow, so its pull requests read pending forever.
  Matching is case-insensitive because an origin URL is typed by a person, and a folder name never matches.
- Two default keys that differ only in case are a visible refusal that names both, not a silent pick of whichever
  one won, so a duplicated entry cannot quietly decide which workflow gates a repository.
