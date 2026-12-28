### Fixed

- `omp-kit apply extensions` now refreshes an installed extension when its bytes are the file an installed kit release shipped, so a new release's hooks reach the profiles instead of staying on the old copy. The replaced bytes stay in the receipt; `omp-kit undo <receipt>` restores them. A hand-edited copy matching no release is still left alone and is reported as `unmanaged`. The plan now lists every extension with its state (`absent`, `current`, `refresh`, `unmanaged`, `symlink`) and both digests. A symbolic link at a destination is skipped and named (`SKIPPED_SYMLINK`) instead of stopping the whole plan with `UNSAFE_PATH`. (`ompkit-8eljnn`)

- `omp-kit apply extensions` accepts `--only NAME[,NAME]` to plan or apply just those extensions from the selected policy, in policy order, and refuses unknown names with `INVALID_EXTENSION_SELECTION`. (`ompkit-8eljnn`)
- Extensions listed in the kit's plugin manifest (`package.json` `extensions` / `omp.extensions`) are never installed or refreshed by `apply extensions`, are never added to profiles, and are reported as `SKIPPED_PLUGIN_LOADED` with state `plugin`. (`ompkit-8eljnn`)
