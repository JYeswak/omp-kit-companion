### Added

- **`ovnfs-reaper` service job**: hourly lockedRun job that runs the operator's `ovnfsReaper` argv
  (the ovnfs checkout reaper) through the stable Developer-ID launcher, so launchd's removable-volume
  grant applies; `omp-kit service install ovnfs-reaper` renders the stable launcher and
  `service run ovnfs-reaper`. Unconfigured until `ovnfsReaper: {argv, cwd}` is set in
  `fleet-watch.json` (OVNFSREAPSVC1, ompkit-km3iv6).
