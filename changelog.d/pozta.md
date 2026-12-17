### Fixed

- `omp-kit verify` now writes the verify attempt id and the acceptance digest of the boxes it accepted into the
  bead's close reason, so a program can join one close to exactly one attempt and one accepted byte-set instead of
  reading a reason that named only the exporter and the replayed commands. A dry run, which allocates no attempt,
  names `attempt none (dry run)`.
- The pipeline's close station now passes `--family <verifier model family>` to `verify`, so a close it drives
  discloses the verifier's model family instead of reading `family: unknown`. The family drops the effort suffix,
  so `openai/gpt-6-luna:high` and `openai/gpt-6-luna` report as one family, matching the stats table's own grouping.
