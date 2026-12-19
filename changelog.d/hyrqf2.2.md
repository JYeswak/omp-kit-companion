### Changed
- **The release cut refuses to publish a package that two machines build differently.**
  `scripts/release-local.sh` runs `omp-kit repro check` on the exact `SOURCE` commit
  after the rule gate and before any tag or draft (`OMP_KIT_REPRO_HOSTS`, default
  `<this host>,contabo-3`), seals `var/repro/live-receipt.json`, and dies with
  `REPRO_MISMATCH` and the differing file and byte off a non-zero result. There is no
  override.
