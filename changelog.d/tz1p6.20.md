### Fixed

- `omp-kit verify` now rejects grouped or otherwise non-integer named field values instead of comparing a prefix, and accepts dotted field names in replay boxes.
- `omp-kit verify` rejects malformed named-field expectations even when command output echoes the clause.
