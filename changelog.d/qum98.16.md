### Fixed

- A release still publishes its verified archives and index when optional SPDX generation or attestation is unavailable; the exact missing subjects and failure are recorded as a typed `SPDX_BACKFILL_REQUIRED` obligation.
- `release_reuse.py spdx-backfill` verifies a previously published immutable release's source tag, archive/SPDX digests and signed SPDX predicates, writes an idempotent verified receipt, and refuses wrong subjects without writes.
