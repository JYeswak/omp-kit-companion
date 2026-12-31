### Fixed

- A pipeline ledger left non-terminal by a driver that vanished (pid gone, or a reused pid with a different start time) is now recorded `DEFERRED:driver-lost`, and both `pipeline serve` ticks and `pipeline resume` resume it once while keeping the reviewed candidate and custody rules. (`ompkit-6riy6`)
