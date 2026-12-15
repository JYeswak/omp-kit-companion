### Fixed

- The full-suite judge claims each suite with an atomic `O_CREAT|O_EXCL` file instead of `mkdir`. On a checkout whose filesystem answers success to two concurrent `mkdir` calls for one path (an `ovnfs` NFS export), two pool workers ran one suite, the second shell marker hit `File exists` and `set -e` killed that worker, and the run ended "without complete evidence" with no cached log. The serial and parallel shell line sets and counts now match on every run.
- A full-suite timeout still publishes its incomplete evidence when cleanup of private metrics state answers `ENOTEMPTY`: the judge no longer aborts under `set -e` before it can print the timeout and the partial log path.
- `runtime-adapter --workdir` reads the owner's ppid, start time and command from libproc when the macOS suite fence cannot exec the setuid `/bin/ps`, so a fenced suite can still allocate an owned work root.
- The suite's live-service sentinel control accepts a dial after the child exits instead of racing a fixed 2 s accept deadline against suite startup under load.
