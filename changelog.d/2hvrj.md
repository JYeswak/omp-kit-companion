### Fixed
- **autocut: a published release that failed its post-publish verify is installed on the
  next tick.** A cut that published v0.2.215 and then failed the public-download probe
  (`curl 56`) left the release Latest but not installed; the next tick saw the published
  tag as its base, looked only for newer candidates, and waited forever while the
  installed kit stayed on the old version. The install step is now one shared function,
  and a run whose newest published tag is newer than the installed kit with nothing
  newer to cut downloads the three release assets, verifies SHA256SUMS and runs
  `omp-kit update --apply`, recording `INSTALLED_PUBLISHED`.

Bead: ompkit-2hvrj
