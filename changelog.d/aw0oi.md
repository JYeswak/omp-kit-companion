### Fixed
- **The plan gate resolves the kit root from the installed binary instead of the virtual `/$bunfs` path.**
  `planAdmissionGate` resolved its scorer config with `resolve(import.meta.dir, "..")`, which under a
  compiled release points at `/$bunfs/...` where `config/planning-score.toml` does not exist, so every
  configured repo refused with `SCORER_UNAVAILABLE`. The gate now uses `resolvePipelineKitRoot`: the
  `PIPELINE_KIT_ROOT` override still wins, a bundled (`/$bunfs`) run resolves through
  `releaseRoot(process.execPath)` (`<prefix>/releases/<version>`), and a source run keeps the
  `import.meta.dir` layout.

Bead: ompkit-aw0oi
