### Fixed
- Retrying `omp-kit scratch release ORIGINAL --bin … --now` can finish an interrupted retirement of the same scratch directory. It retains the stage if the original path was reused, the recorded identity changed, a process still uses the tree, or a required retained copy is no longer provable. Older stages without the exact retirement record remain held.
