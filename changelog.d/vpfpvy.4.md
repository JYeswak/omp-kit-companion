### Removed

- `pipeline` resource-fit admission no longer defers on OS load (`admit:load`): load1/ncpu remains an advisory measurement, while measured capacity, destination fit, independent slots and disk checks still decide admission.
- `tools update` and its `service run tool-update` tick no longer defer the daemon swap on high load (`DEFERRED_LOAD`): the binary, skill and swap complete at any load, with load1/ncpu still recorded on the receipt; load-scaled timeouts remain.
