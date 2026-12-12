- **scratch reaper:** a stopped test or gate run no longer strands its owned scratch. `runtime-adapter.sh
  --workdir` records the run pid it is told (else its real parent) with a full process start and command,
  and `fresh-gate.sh` writes its work dir under `$XDG_STATE_HOME/omp-kit/gate-work` with the same complete
  owner record; the reaper now discovers those gate dirs and judges them by their own record. Live, unknown
  or still-open work is kept as before (`ompkit-h3pto.7`).
