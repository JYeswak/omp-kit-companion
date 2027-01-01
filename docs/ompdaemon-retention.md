---
status: current
---

# OMP daemon services retention (OMPRUNRETENTION1)

`~/.omp/run/daemon/services/<shard>/<record>/` holds ephemeral `delivery-*` and
`teal-*` daemon delivery records. The OMP runtime owns the directory; this
contract is the kit-side declaration and check.

## Declaration

`config/ompdaemon-retention.json` (schema `ompdaemon-retention.v1`) declares one
row per owned services directory:

- `path`: `~/.omp/run/daemon/services`
- `retention_class`: `omp-run-daemon-service-delivery`
- `record_globs`: `delivery-*` and `teal-*`
- `max_age_days`: 90
- `max_bytes`: 1073741824 (1 GiB aggregate for the matched records)
- `owner_row`: surface, owner (`omp-runtime`) and this contract

The owner row is mandatory: a declaration without it refuses naming the
declaration path.

## Check and reaper

`python3 scripts/check-ompdaemon-retention.py` scans `services/<shard>/<record>`
for the declared globs and prints a receipt line naming `kept=<n> reaped=<n>`,
byte totals and the ceiling. It is a dry run by default: an over-age or
over-byte record planned for reap is a finding naming the record path until it
is reaped. `--reap` deletes exactly the planned records under the declared
root. `--config`, `--root` and `--now` exist for isolated tests.

`sh tests/cli/daemon-services-retention.test.sh` holds the planted controls:
a synthetic old delivery record above the ceiling and a missing owner row both
exit non-zero naming the offending path.
