### Fixed

- The full-suite judge claims each suite with an atomic `O_CREAT|O_EXCL` file instead of `mkdir`, so parallel workers on an NFS checkout where concurrent `mkdir` calls both succeed cannot run one suite twice and end the run without complete evidence.
- A full-suite timeout still publishes its incomplete evidence log when cleanup of private metrics state answers `ENOTEMPTY`.
- `runtime-adapter --workdir` proves the owner's start time, command and ancestry through libproc when the macOS suite fence cannot exec the setuid `/bin/ps`.
- The suite's live-service sentinel control accepts a dial after the child exits instead of racing a fixed accept deadline against suite startup under load.
