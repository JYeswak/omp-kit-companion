### Added

- `omp-kit apply extensions` accepts `--only NAME[,NAME]` to plan or apply just those extensions from the selected policy, in policy order, and refuses unknown names with `INVALID_EXTENSION_SELECTION`. (`ompkit-8eljnn`)
- Extensions listed in the kit's plugin manifest (`package.json` `extensions` / `omp.extensions`) are never installed or refreshed by `apply extensions`, are never added to profiles, and are reported as `SKIPPED_PLUGIN_LOADED` with state `plugin`. (`ompkit-8eljnn`)
