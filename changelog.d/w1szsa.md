### Fixed

- `fleet-guard` OVNFSLEAK1 now lists only the calling folder's checkouts (measured 0.03–0.18 s instead of 1.45 s for the whole store) when checking its checkout-creation cap, and a failed listing refusal names the measured time and the one next command (`ovnfs ls <folder>`) instead of a bare `unavailable`. (`ompkit-ovnfsleak1-w1szsa`, commit cafa47f) (PR #1742)
